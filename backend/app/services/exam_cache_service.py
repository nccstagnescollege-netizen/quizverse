"""
QUIZVERSE Exam & Security Policy Redis Cache Service
Eliminates repeated PostgreSQL reads during concurrent exam launches ("Exam Start Spike")
by caching sanitized, shared per-quiz payloads (metadata, configuration, sections,
answer-stripped question items, latest published version ID) and security policies in Redis.

Strict invariants:
- NEVER stores per-student answers, attempt state, or PII.
- NEVER stores correct answer keys (`is_correct`) or private explanations.
- Gracefully falls back to direct PostgreSQL queries when Redis is unconfigured or unavailable.
"""

from datetime import datetime, timezone
import hashlib
from types import SimpleNamespace
from typing import Any, Dict, List, Optional
import uuid

from sqlalchemy.orm import Session, joinedload

from backend.app.core.logging import logger
from backend.app.core.redis import cache_delete, cache_get, cache_set
from backend.app.models.quiz import Quiz, QuizPublishedVersion, QuizQuestion, QuizSection
from backend.app.models.security_audit import ExaminationSecurityPolicy

QUIZ_BUNDLE_CACHE_TTL_SECONDS = 600  # 10 minutes
SECURITY_POLICY_CACHE_TTL_SECONDS = 600  # 10 minutes
INVITATION_CACHE_TTL_SECONDS = 300  # 5 minutes


def _quiz_bundle_key(quiz_id: uuid.UUID) -> str:
    return f"quiz:bundle:{quiz_id}"


def _security_policy_key(quiz_id: Optional[uuid.UUID]) -> str:
    return f"quiz:sec_policy:{quiz_id}" if quiz_id else "quiz:sec_policy:default"


def _invitation_meta_key(token: str) -> str:
    digest = hashlib.sha256(str(token).strip().encode("utf-8")).hexdigest()
    return f"quiz:invite:{digest}"


def _quiz_invite_tokens_key(quiz_id: uuid.UUID) -> str:
    return f"quiz:invite_tokens:{quiz_id}"


def parse_cached_datetime(value: Optional[Any]) -> Optional[datetime]:
    """Parse an ISO-8601 string or datetime into a UTC-aware datetime."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    if isinstance(value, str):
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
            return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
        except ValueError:
            return None
    return None


def _serialize_cfg(cfg: Any) -> Optional[Dict[str, Any]]:
    if not cfg:
        return None
    return {
        "start_time": cfg.start_time.isoformat() if cfg.start_time else None,
        "end_time": cfg.end_time.isoformat() if cfg.end_time else None,
        "grace_period_minutes": int(getattr(cfg, "grace_period_minutes", 5) or 0),
        "max_attempts": int(getattr(cfg, "max_attempts", 1) or 1),
        "registration_required": bool(getattr(cfg, "registration_required", False)),
        "navigation_mode": getattr(cfg, "navigation_mode", "free") or "free",
        "allow_previous_nav": bool(getattr(cfg, "allow_previous_nav", True)),
        "allow_answer_change": bool(getattr(cfg, "allow_answer_change", True)),
        "allow_mark_for_review": bool(getattr(cfg, "allow_mark_for_review", True)),
        "show_question_palette": bool(getattr(cfg, "show_question_palette", True)),
        "enforce_fullscreen": bool(getattr(cfg, "enforce_fullscreen", False)),
        "watermark_enabled": bool(getattr(cfg, "watermark_enabled", False)),
        # Phase 22 browser lockdown
        "fullscreen_exit_policy": getattr(cfg, "fullscreen_exit_policy", "warning_only"),
        "max_focus_loss_count": int(getattr(cfg, "max_focus_loss_count", 5)),
        "disable_copy": bool(getattr(cfg, "disable_copy", True)),
        "disable_paste": bool(getattr(cfg, "disable_paste", True)),
        "disable_context_menu": bool(getattr(cfg, "disable_context_menu", True)),
        "print_restrictions": bool(getattr(cfg, "print_restrictions", True)),
        "navigation_warning": bool(getattr(cfg, "navigation_warning", True)),
        "network_interruption_policy": getattr(cfg, "network_interruption_policy", "buffer_and_resume"),
        "require_invigilator_review": bool(getattr(cfg, "require_invigilator_review", True)),
        # Phase 23 watermark & capture controls
        "watermark_opacity": float(getattr(cfg, "watermark_opacity", 0.06)),
        "watermark_font_size": int(getattr(cfg, "watermark_font_size", 12)),
        "watermark_rotation_deg": int(getattr(cfg, "watermark_rotation_deg", -25)),
        "watermark_spacing_px": int(getattr(cfg, "watermark_spacing_px", 140)),
        "watermark_update_interval_sec": int(getattr(cfg, "watermark_update_interval_sec", 30)),
        "block_screen_capture_api": bool(getattr(cfg, "block_screen_capture_api", True)),
        "track_screenshot_signals": bool(getattr(cfg, "track_screenshot_signals", True)),
        "track_screen_recording_signals": bool(getattr(cfg, "track_screen_recording_signals", True)),
        # Phase 24 mobile security
        "require_native_app": bool(getattr(cfg, "require_native_app", False)),
        "android_secure_mode": bool(getattr(cfg, "android_secure_mode", True)),
        "ios_secure_mode": bool(getattr(cfg, "ios_secure_mode", True)),
        "require_kiosk_mode": bool(getattr(cfg, "require_kiosk_mode", False)),
        "min_android_version": int(getattr(cfg, "min_android_version", 26)),
        "min_ios_version": str(getattr(cfg, "min_ios_version", "15.0")),
        "mobile_interruption_policy": str(getattr(cfg, "mobile_interruption_policy", "allow_with_event")),
        "allow_device_recovery": bool(getattr(cfg, "allow_device_recovery", True)),
        "block_rooted_devices": bool(getattr(cfg, "block_rooted_devices", False)),
        # Phase 26 AI proctoring + Phase 32 recording
        "webcam_monitoring_enabled": bool(getattr(cfg, "webcam_monitoring_enabled", False)),
        "microphone_monitoring_enabled": bool(getattr(cfg, "microphone_monitoring_enabled", False)),
        "screen_share_enabled": bool(getattr(cfg, "screen_share_enabled", False)),
        "face_presence_detection": bool(getattr(cfg, "face_presence_detection", False)),
        "multiple_person_detection": bool(getattr(cfg, "multiple_person_detection", False)),
        "head_position_detection": bool(getattr(cfg, "head_position_detection", False)),
        "audio_anomaly_detection": bool(getattr(cfg, "audio_anomaly_detection", False)),
        "proctoring_mandatory": bool(getattr(cfg, "proctoring_mandatory", False)),
        "webcam_permission_required": bool(getattr(cfg, "webcam_permission_required", False)),
        "microphone_permission_required": bool(getattr(cfg, "microphone_permission_required", False)),
        "monitoring_interval_seconds": int(getattr(cfg, "monitoring_interval_seconds", 15)),
        "risk_warning_threshold": int(getattr(cfg, "risk_warning_threshold", 50)),
        "risk_critical_threshold": int(getattr(cfg, "risk_critical_threshold", 80)),
        "human_review_required": bool(getattr(cfg, "human_review_required", True)),
        "recording_enabled": bool(getattr(cfg, "recording_enabled", False)),
        "recording_storage_enabled": bool(getattr(cfg, "recording_storage_enabled", False)),
        "webcam_recording_enabled": bool(getattr(cfg, "webcam_recording_enabled", False)),
        "microphone_recording_enabled": bool(getattr(cfg, "microphone_recording_enabled", False)),
        "recording_quality": getattr(cfg, "recording_quality", "standard") or "standard",
        "recording_retention_days": int(getattr(cfg, "recording_retention_days", 30) or 30),
    }


def _serialize_policy(policy: ExaminationSecurityPolicy) -> Dict[str, Any]:
    return {
        "track_tab_switch": bool(policy.track_tab_switch),
        "track_focus_loss": bool(policy.track_focus_loss),
        "require_fullscreen": bool(policy.require_fullscreen),
        "track_fullscreen_exit": bool(policy.track_fullscreen_exit),
        "block_copy_paste": bool(policy.block_copy_paste),
        "track_copy_paste": bool(policy.track_copy_paste),
        "block_context_menu": bool(policy.block_context_menu),
        "track_page_reload": bool(policy.track_page_reload),
        "enable_watermark": bool(policy.enable_watermark),
        "watermark_pattern": policy.watermark_pattern,
        "max_tab_switches_warning": int(policy.max_tab_switches_warning),
        "max_tab_switches_critical": int(policy.max_tab_switches_critical),
        "max_focus_losses_warning": int(policy.max_focus_losses_warning),
        "max_fullscreen_exits_warning": int(policy.max_fullscreen_exits_warning),
        "single_session_enforced": bool(policy.single_session_enforced),
        "allow_session_recovery": bool(policy.allow_session_recovery),
        "randomize_question_order": bool(policy.randomize_question_order),
        "randomize_option_order": bool(policy.randomize_option_order),
        "student_notice_text": policy.student_notice_text,
        "student_acknowledgement_required": bool(policy.student_acknowledgement_required),
    }


def build_quiz_bundle_from_db(db: Session, quiz_id: uuid.UUID) -> Optional[Dict[str, Any]]:
    """Query PostgreSQL cleanly (no Cartesian multi-collection joins) and assemble an answer-stripped cacheable bundle."""
    quiz = (
        db.query(Quiz)
        .options(
            joinedload(Quiz.subject),
            joinedload(Quiz.configuration),
        )
        .filter(Quiz.id == quiz_id)
        .first()
    )
    if not quiz:
        return None

    pub_version = (
        db.query(QuizPublishedVersion.id)
        .filter(QuizPublishedVersion.quiz_id == quiz.id)
        .order_by(QuizPublishedVersion.version_number.desc())
        .first()
    )

    sections = (
        db.query(QuizSection)
        .filter(QuizSection.quiz_id == quiz.id)
        .order_by(QuizSection.section_order)
        .all()
    )

    ordered_questions = (
        db.query(QuizQuestion)
        .filter(QuizQuestion.quiz_id == quiz.id)
        .order_by(QuizQuestion.section_id, QuizQuestion.question_order)
        .all()
    )

    section_question_counts: Dict[uuid.UUID, int] = {}
    for qq in ordered_questions:
        if qq.section_id:
            section_question_counts[qq.section_id] = section_question_counts.get(qq.section_id, 0) + 1

    serialized_sections: List[Dict[str, Any]] = [
        {
            "id": str(s.id),
            "title": s.title,
            "description": s.description,
            "instructions": s.instructions,
            "section_order": s.section_order,
            "selection_rule": s.selection_rule,
            "required_question_count": s.required_question_count,
            "total_questions_count": section_question_counts.get(s.id, int(s.total_questions_count or 0)),
            "section_total_marks": float(s.section_total_marks or 0.0),
        }
        for s in sections
    ]

    ordered_questions = sorted(
        ordered_questions,
        key=lambda q: (q.section_id or uuid.UUID(int=0), q.question_order),
    )
    serialized_questions: List[Dict[str, Any]] = []
    for qq in ordered_questions:
        snap = qq.question_snapshot or {}
        # Strip answer keys (`is_correct`) and private `explanation` before caching
        sanitized_options = [
            {
                "id": str(opt.get("id") or opt.get("option_id") or ""),
                "text": opt.get("text") or opt.get("option_text") or "",
                "image_url": opt.get("image_url") or opt.get("option_image_path"),
            }
            for opt in (snap.get("options") or [])
        ]
        serialized_questions.append(
            {
                "id": str(qq.id),
                "section_id": str(qq.section_id) if qq.section_id else None,
                "question_order": qq.question_order,
                "question_type": snap.get("question_type") or "single_choice",
                "question_text": snap.get("question_text") or "",
                "marks": float(qq.marks or snap.get("marks") or 1.0),
                "negative_marks": float(qq.negative_marks or snap.get("negative_marks") or 0.0),
                "is_compulsory": bool(qq.is_compulsory),
                "code_language": snap.get("code_language"),
                "is_mathematical": bool(snap.get("is_mathematical", False)),
                "attachments": snap.get("attachments"),
                "options": sanitized_options,
            }
        )

    return {
        "quiz": {
            "id": str(quiz.id),
            "title": quiz.title,
            "slug": quiz.slug,
            "status": quiz.status,
            "description": quiz.description,
            "instructions": quiz.instructions,
            "duration_minutes": int(quiz.duration_minutes or 60),
            "total_marks": float(quiz.total_marks or 0.0),
            "subject_name": quiz.subject.subject_name if quiz.subject else None,
        },
        "cfg": _serialize_cfg(quiz.configuration),
        "sections": serialized_sections,
        "questions": serialized_questions,
        "latest_published_version_id": str(pub_version[0]) if pub_version else None,
    }


def get_cached_invitation_meta(token: str) -> Optional[SimpleNamespace]:
    """Return cached invitation metadata (id, quiz_id, type, timezone, expires_at) from Redis."""
    if not token or not str(token).strip():
        return None
    cached = cache_get(_invitation_meta_key(token))
    if not isinstance(cached, dict) or not cached.get("quiz_id"):
        return None
    return SimpleNamespace(
        id=uuid.UUID(cached["id"]),
        quiz_id=uuid.UUID(cached["quiz_id"]),
        invitation_type=cached.get("invitation_type") or "general",
        timezone=cached.get("timezone"),
        expires_at=parse_cached_datetime(cached.get("expires_at")),
        is_revoked=bool(cached.get("is_revoked", False)),
    )


def cache_invitation_meta(token: str, inv: Any) -> None:
    """Store lightweight invitation -> quiz_id metadata in Redis for fast landing & instructions."""
    if not token or not str(token).strip() or not inv or getattr(inv, "is_revoked", False):
        return
    try:
        key = _invitation_meta_key(token)
        payload = {
            "id": str(inv.id),
            "quiz_id": str(inv.quiz_id),
            "invitation_type": getattr(inv, "invitation_type", None) or "general",
            "timezone": getattr(inv, "timezone", None),
            "expires_at": inv.expires_at.isoformat() if getattr(inv, "expires_at", None) else None,
            "is_revoked": bool(getattr(inv, "is_revoked", False)),
        }
        if cache_set(key, payload, ttl_seconds=INVITATION_CACHE_TTL_SECONDS):
            idx_key = _quiz_invite_tokens_key(inv.quiz_id)
            existing = cache_get(idx_key)
            keys = list(existing) if isinstance(existing, list) else []
            if key not in keys:
                keys = (keys + [key])[-25:]
                cache_set(idx_key, keys, ttl_seconds=INVITATION_CACHE_TTL_SECONDS)
    except Exception as e:
        logger.debug(f"Invitation cache write skipped: {e}")


def get_cached_quiz_bundle(db: Session, quiz_id: uuid.UUID) -> Optional[Dict[str, Any]]:
    """Return cached quiz bundle from Upstash Redis or populate it cleanly from PostgreSQL."""
    key = _quiz_bundle_key(quiz_id)
    cached = cache_get(key)
    if isinstance(cached, dict) and "quiz" in cached and "questions" in cached:
        return cached

    bundle = build_quiz_bundle_from_db(db, quiz_id)
    if bundle and bundle["quiz"].get("status") in ("published", "scheduled", "in_progress"):
        cache_set(key, bundle, ttl_seconds=QUIZ_BUNDLE_CACHE_TTL_SECONDS)
    return bundle


def warm_quiz_exam_caches(db: Session, quiz_id: uuid.UUID) -> Optional[Dict[str, Any]]:
    """Preload sanitized quiz bundle (metadata, config, sections, questions) & security policy into Redis."""
    bundle = get_cached_quiz_bundle(db, quiz_id)
    try:
        get_cached_effective_security_policy(db, quiz_id)
    except Exception as e:
        logger.debug(f"Security policy prewarm skipped for {quiz_id}: {e}")
    return bundle


def get_cached_effective_security_policy(db: Session, quiz_id: Optional[uuid.UUID] = None) -> SimpleNamespace:
    """Return effective security policy attributes backed by Redis cache with safe DB fallback."""
    if quiz_id:
        quiz_key = _security_policy_key(quiz_id)
        cached_override = cache_get(quiz_key)
        if isinstance(cached_override, dict):
            if cached_override.get("has_override") and isinstance(cached_override.get("policy"), dict):
                return SimpleNamespace(**cached_override["policy"])
            if cached_override.get("has_override") is False:
                return get_cached_effective_security_policy(db, quiz_id=None)

        policy = (
            db.query(ExaminationSecurityPolicy)
            .filter(ExaminationSecurityPolicy.quiz_id == quiz_id)
            .first()
        )
        if policy:
            payload = {"has_override": True, "policy": _serialize_policy(policy)}
            cache_set(quiz_key, payload, ttl_seconds=SECURITY_POLICY_CACHE_TTL_SECONDS)
            return SimpleNamespace(**payload["policy"])

        cache_set(quiz_key, {"has_override": False}, ttl_seconds=SECURITY_POLICY_CACHE_TTL_SECONDS)

    default_key = _security_policy_key(None)
    cached_default = cache_get(default_key)
    if isinstance(cached_default, dict) and "track_tab_switch" in cached_default:
        return SimpleNamespace(**cached_default)

    from backend.app.services.security_service import SecurityService

    default_policy = SecurityService.get_platform_default_policy(db)
    serialized = _serialize_policy(default_policy)
    cache_set(default_key, serialized, ttl_seconds=SECURITY_POLICY_CACHE_TTL_SECONDS)
    return SimpleNamespace(**serialized)


def invalidate_quiz_cache(quiz_id: Optional[uuid.UUID]) -> None:
    """Evict cached quiz bundle, security policy override, and invitation entries after admin writes."""
    if not quiz_id:
        return
    try:
        cache_delete(_quiz_bundle_key(quiz_id))
        cache_delete(_security_policy_key(quiz_id))
        idx_key = _quiz_invite_tokens_key(quiz_id)
        invite_keys = cache_get(idx_key)
        if isinstance(invite_keys, list):
            for ik in invite_keys:
                if isinstance(ik, str):
                    cache_delete(ik)
        cache_delete(idx_key)
    except Exception as e:
        logger.debug(f"Quiz cache invalidation skipped for {quiz_id}: {e}")


def invalidate_security_policy_cache(quiz_id: Optional[uuid.UUID]) -> None:
    """Evict cached quiz override or platform default security policy after save."""
    try:
        cache_delete(_security_policy_key(quiz_id))
    except Exception as e:
        logger.debug(f"Security policy cache invalidation skipped for {quiz_id}: {e}")
