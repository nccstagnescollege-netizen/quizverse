import uuid
import re
import hashlib
import secrets
from io import BytesIO
from types import SimpleNamespace
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, Any, List, Tuple

import jwt
from fastapi import HTTPException, status
from sqlalchemy.orm import Session, joinedload
from sqlalchemy import func, or_, desc, cast, String

from backend.app.core.config import settings
from backend.app.services.exam_cache_service import (
    cache_invitation_meta,
    get_cached_effective_security_policy,
    get_cached_invitation_meta,
    get_cached_quiz_bundle,
    parse_cached_datetime,
    warm_quiz_exam_caches,
)
from backend.app.models.base import utc_now
from backend.app.models.invitation import InvitationLink
from backend.app.models.quiz import (
    Quiz,
    QuizConfiguration,
    QuizSection,
    QuizQuestion,
    QuizPublishedVersion,
)
from backend.app.models.student import Student, StudentProfile
from backend.app.models.registration import QuizParticipant
from backend.app.models.examination import (
    ExaminationAttempt,
    AttemptAnswer,
    AttemptEvent,
    AttemptSession,
)
from backend.app.models.results import ExaminationResult, QuestionEvaluation
from backend.app.services.evaluation_service import EvaluationService
from backend.app.schemas.student_exam import (
    StudentExamLandingResponse,
    StudentExamInstructionsResponse,
    StudentExamStartRequest,
    StudentExamStartResponse,
    StudentAttemptDetailResponse,
    StudentQuestionItemResponse,
    StudentQuestionOptionResponse,
    StudentSectionItemResponse,
    StudentSaveAnswerRequest,
    StudentSaveAnswerResponse,
    AnswerItemResponse,
    SingleAnswerUpdateRequest,
    BatchAnswerSaveRequest,
    BatchAnswerSaveResponse,
    StudentProgressResponse,
    ReviewFlagUpdateRequest,
    ReviewFlagUpdateResponse,
    StudentHeartbeatRequest,
    StudentHeartbeatResponse,
    StudentSubmitRequest,
    StudentReviewSummaryResponse,
    StudentSubmitResponse,
    StudentResultResponse,
)


def _ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _filter_invitation_by_token(query, token: str):
    token_str = str(token).strip() if token else ""
    token_hash = hashlib.sha256(token_str.encode("utf-8")).hexdigest()
    parsed_uuid = None
    try:
        parsed_uuid = uuid.UUID(token_str)
    except (ValueError, AttributeError):
        parsed_uuid = None

    if parsed_uuid:
        return query.filter(or_(InvitationLink.token_hash == token_hash, InvitationLink.id == parsed_uuid))
    return query.filter(InvitationLink.token_hash == token_hash)


def _resolve_invitation_or_quiz(db: Session, token: str, load_sections: bool = False):
    """
    Robustly resolves an InvitationLink from:
    1. Cryptographic token hash
    2. Invitation UUID
    3. Quiz UUID (auto-links to active invitation or provisions one)
    4. Quiz Slug (auto-links to active invitation or provisions one)
    """
    token_str = str(token).strip() if token else ""
    token_hash = hashlib.sha256(token_str.encode("utf-8")).hexdigest()
    parsed_uuid = None
    try:
        parsed_uuid = uuid.UUID(token_str)
    except (ValueError, AttributeError):
        parsed_uuid = None

    opts = [
        joinedload(InvitationLink.quiz).joinedload(Quiz.subject),
        joinedload(InvitationLink.quiz).joinedload(Quiz.configuration),
    ]
    if load_sections:
        opts.append(joinedload(InvitationLink.quiz).joinedload(Quiz.sections).joinedload(QuizSection.questions))

    base_query = db.query(InvitationLink).options(*opts)
    if parsed_uuid:
        inv = base_query.filter(or_(InvitationLink.token_hash == token_hash, InvitationLink.id == parsed_uuid)).first()
    else:
        inv = base_query.filter(InvitationLink.token_hash == token_hash).first()

    if inv:
        return inv

    # Fallback to Quiz UUID or Slug
    quiz_opts = [
        joinedload(Quiz.subject),
        joinedload(Quiz.configuration),
    ]
    if load_sections:
        quiz_opts.append(joinedload(Quiz.sections).joinedload(QuizSection.questions))

    quiz = None
    if parsed_uuid:
        quiz = db.query(Quiz).options(*quiz_opts).filter(Quiz.id == parsed_uuid).first()
    if not quiz and token_str:
        quiz = db.query(Quiz).options(*quiz_opts).filter(Quiz.slug == token_str).first()

    # Fallback: Candidate Registration Code (e.g. REG-390DF52D or REG-D280DB0A)
    if not quiz and token_str:
        clean_code = token_str.upper().replace("REG-", "").strip().lower()
        if len(clean_code) >= 4:
            # 1. Direct query on prefix of participant UUID
            matched_p = (
                db.query(QuizParticipant)
                .options(
                    joinedload(QuizParticipant.quiz).joinedload(Quiz.subject),
                    joinedload(QuizParticipant.quiz).joinedload(Quiz.configuration),
                )
                .filter(cast(QuizParticipant.id, String).ilike(f"{clean_code}%"))
                .first()
            )
            if matched_p and matched_p.quiz:
                quiz = matched_p.quiz
            else:
                # 2. In-memory check on loaded participants
                parts = db.query(QuizParticipant).options(
                    joinedload(QuizParticipant.quiz).joinedload(Quiz.subject),
                    joinedload(QuizParticipant.quiz).joinedload(Quiz.configuration),
                ).all()
                for p in parts:
                    p_hex = str(p.id).replace("-", "").lower()
                    p_str = str(p.id).lower()
                    if p_hex.startswith(clean_code) or p_str.startswith(clean_code):
                        quiz = p.quiz
                        break

    if quiz:
        if quiz.status == "draft":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"The examination '{quiz.title}' is currently saved as a Draft. Please publish the quiz in the Quiz Management dashboard before starting attempts."
            )
        active_inv = db.query(InvitationLink).options(*opts).filter(
            InvitationLink.quiz_id == quiz.id,
            InvitationLink.is_revoked == False,
        ).order_by(desc(InvitationLink.created_at)).first()

        if not active_inv:
            import secrets
            raw_tok = secrets.token_urlsafe(32)
            tok_hash = hashlib.sha256(raw_tok.encode("utf-8")).hexdigest()
            active_inv = InvitationLink(
                id=uuid.uuid4(),
                quiz_id=quiz.id,
                token_hash=tok_hash,
                name=f"{quiz.title} - Official Invitation",
                invitation_type="general",
                category="Regular",
                status="active",
                max_uses=1000,
                used_count=0,
                is_reusable=True,
            )
            db.add(active_inv)
            db.commit()
            db.refresh(active_inv)

        return active_inv

    return None


class StudentExamService:

    @staticmethod
    def _create_session_token(
        student_id: uuid.UUID,
        attempt_id: uuid.UUID,
        quiz_id: uuid.UUID,
        expires_at: datetime,
        session_id: Optional[uuid.UUID] = None,
    ) -> str:
        """Create a cryptographically signed JWT for the active candidate examination attempt."""
        payload = {
            "sub": str(student_id),
            "attempt_id": str(attempt_id),
            "quiz_id": str(quiz_id),
            "session_id": str(session_id) if session_id else str(uuid.uuid4()),
            "iat": datetime.now(timezone.utc),
            "exp": expires_at + timedelta(hours=2),  # Valid through examination window + buffer
            "type": "student_exam_session",
        }
        return jwt.encode(payload, settings.effective_jwt_secret, algorithm=settings.JWT_ALGORITHM)

    @staticmethod
    def _evaluate_objective_scoring(db: Session, attempt: ExaminationAttempt, calculated_at: datetime):
        """Internal helper: Computes objective question scores and records ExaminationResult via EvaluationService."""
        EvaluationService.run_evaluation(db, attempt.id)

    @staticmethod
    def _auto_expire_and_submit_attempt(
        db: Session,
        attempt: ExaminationAttempt,
        commit: bool = True,
    ) -> ExaminationAttempt:
        """
        Server-side authoritative expiry finalization:
        - Freezes the attempt (is_immutable = True)
        - Finalizes status to 'submitted'
        - Sets submission_reason to 'TIME_EXPIRED'
        - Sets submission_source to 'server_deadline'
        - Computes preliminary objective evaluation
        - Increments participant attempt count
        - Logs audit event DEADLINE_EXPIRED
        """
        if attempt.status == "submitted":
            return attempt

        now = datetime.now(timezone.utc)
        effective_sub_time = _ensure_utc(attempt.deadline_at or attempt.expires_at) or now
        attempt.status = "submitted"
        attempt.submitted_at = effective_sub_time
        attempt.submission_reason = "TIME_EXPIRED"
        attempt.submission_source = "server_deadline"
        attempt.is_immutable = True

        # Increment participant count
        participant = db.query(QuizParticipant).filter(
            QuizParticipant.quiz_id == attempt.quiz_id,
            QuizParticipant.student_id == attempt.student_id,
        ).first()
        if participant:
            participant.attempt_count += 1

        # Evaluate objective scoring
        StudentExamService._evaluate_objective_scoring(db, attempt, now)

        # Audit event
        event = AttemptEvent(
            attempt_id=attempt.id,
            event_type="DEADLINE_EXPIRED",
            event_metadata={"reason": "TIME_EXPIRED", "expired_at": effective_sub_time.isoformat()},
            actor_type="system",
            occurred_at=now,
        )
        db.add(event)

        if commit:
            db.commit()
            db.refresh(attempt)
        return attempt

    @staticmethod
    def verify_session_token(token: str) -> Dict[str, Any]:
        """Verify the candidate's exam session JWT."""
        try:
            payload = jwt.decode(token, settings.effective_jwt_secret, algorithms=[settings.JWT_ALGORITHM])
            if payload.get("type") != "student_exam_session":
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid session token type")
            return payload
        except jwt.ExpiredSignatureError:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Examination session has expired")
        except jwt.InvalidTokenError:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid examination session credentials")

    @staticmethod
    def _resolve_exam_entry(db: Session, token: str, not_found_detail: str = "Invalid invitation token"):
        """Resolve invitation, cached quiz bundle, metadata, config, and quiz_id via Redis first."""
        inv = get_cached_invitation_meta(token)
        bundle = get_cached_quiz_bundle(db, inv.quiz_id) if inv else None
        if inv and bundle:
            quiz_meta = bundle["quiz"]
            cfg_dict = bundle.get("cfg")
            cfg = SimpleNamespace(**cfg_dict) if isinstance(cfg_dict, dict) else None
            return inv, bundle, quiz_meta, cfg, uuid.UUID(quiz_meta["id"])

        inv_db = _resolve_invitation_or_quiz(db, token, load_sections=False)
        if not inv_db or not inv_db.quiz:
            if token and token.upper().startswith("REG-") and "invitation" in not_found_detail:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Candidate registration code '{token}' was not found. Please verify your registration code or complete exam registration.",
                )
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=not_found_detail)

        if inv_db.is_revoked:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This examination invitation has been revoked")

        quiz_db = inv_db.quiz
        cache_invitation_meta(token, inv_db)
        bundle = warm_quiz_exam_caches(db, quiz_db.id) or {}
        quiz_meta = bundle.get("quiz") or {
            "id": str(quiz_db.id),
            "title": quiz_db.title,
            "status": quiz_db.status,
            "description": quiz_db.description,
            "instructions": quiz_db.instructions,
            "duration_minutes": int(quiz_db.duration_minutes or 60),
            "total_marks": float(quiz_db.total_marks or 0.0),
            "subject_name": quiz_db.subject.subject_name if quiz_db.subject else None,
        }
        cfg_dict = bundle.get("cfg")
        cfg = SimpleNamespace(**cfg_dict) if isinstance(cfg_dict, dict) else quiz_db.configuration
        return inv_db, bundle, quiz_meta, cfg, quiz_db.id

    @staticmethod
    def _find_participant_by_reg_code(
        db: Session, quiz_id_val: uuid.UUID, registration_code: str
    ) -> Tuple[Optional[QuizParticipant], Optional[Student]]:
        """Look up a registered participant by REG-XXXX code or UUID using prefix match first."""
        code_clean = registration_code.strip().upper()
        pure_code = code_clean.replace("REG-", "").strip().lower()
        if pure_code:
            matched = db.query(QuizParticipant).options(
                joinedload(QuizParticipant.student).joinedload(Student.profile)
            ).filter(
                QuizParticipant.quiz_id == quiz_id_val,
                cast(QuizParticipant.id, String).ilike(f"{pure_code}%"),
            ).first()
            if matched:
                return matched, matched.student

        all_parts = db.query(QuizParticipant).options(
            joinedload(QuizParticipant.student).joinedload(Student.profile)
        ).filter(QuizParticipant.quiz_id == quiz_id_val).all()
        for p in all_parts:
            p_hex = str(p.id).replace("-", "").lower()
            p_str = str(p.id).lower()
            expected_code = f"REG-{str(p.id)[:8].upper()}"
            if (
                expected_code == code_clean
                or str(p.id).upper() == code_clean
                or (pure_code and (p_str.startswith(pure_code) or p_hex.startswith(pure_code)))
            ):
                return p, p.student
        return None, None

    @staticmethod
    def get_exam_landing_details(
        db: Session,
        token: str,
        registration_code: Optional[str] = None,
        email: Optional[str] = None,
    ) -> StudentExamLandingResponse:
        """
        Public / candidate entrypoint:
        Fetches examination metadata, verifies invitation and schedule eligibility,
        and determines allowed actions based on registration and attempt status.
        Preloads quiz metadata, sections, sanitized questions, and security policy in Redis.
        """
        if not registration_code and token and token.upper().startswith("REG-"):
            registration_code = token.upper()

        now = datetime.now(timezone.utc)
        inv, bundle, quiz_meta, cfg, quiz_id_val = StudentExamService._resolve_exam_entry(
            db, token, not_found_detail="Invalid examination invitation token"
        )
        if inv.is_revoked:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="This examination invitation has been revoked")

        if quiz_meta.get("status") not in ["published", "scheduled", "in_progress"]:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="This examination is currently not open")

        # Calculate availability status from cached schedule timestamps
        availability_status = "available"
        start_t = parse_cached_datetime(getattr(cfg, "start_time", None)) if cfg else None
        end_t = parse_cached_datetime(getattr(cfg, "end_time", None)) if cfg else None
        grace_mins = int(getattr(cfg, "grace_period_minutes", 5) or 0) if cfg else 5
        if inv.expires_at and _ensure_utc(inv.expires_at) < now:
            availability_status = "expired"
        elif start_t and start_t > now:
            availability_status = "scheduled"
        elif end_t:
            end_limit = end_t + timedelta(minutes=grace_mins)
            if now > end_limit:
                availability_status = "expired"

        sections_data = bundle.get("sections") or []
        questions_data = bundle.get("questions") or []
        total_questions = (
            sum(int(s.get("total_questions_count") or 0) for s in sections_data)
            if sections_data
            else len(questions_data)
        )

        requires_registration = bool(getattr(cfg, "registration_required", False) if cfg else False) or (inv.invitation_type != "general")

        participant: Optional[QuizParticipant] = None
        student: Optional[Student] = None

        if registration_code:
            participant, student = StudentExamService._find_participant_by_reg_code(
                db, quiz_id_val, registration_code
            )
        elif email:
            student = db.query(Student).options(joinedload(Student.profile)).filter(
                func.lower(Student.email) == email.strip().lower()
            ).first()
            if student:
                participant = db.query(QuizParticipant).filter(
                    QuizParticipant.quiz_id == quiz_id_val,
                    QuizParticipant.student_id == student.id,
                ).first()

        is_registered = participant is not None
        participant_status = participant.status if participant else None

        # Check existing attempts
        can_start = False
        can_resume = False
        active_attempt_id = None
        attempts_used = 0
        max_attempts = cfg.max_attempts if cfg else 1

        if student:
            existing_attempts = db.query(ExaminationAttempt).filter(
                ExaminationAttempt.quiz_id == quiz_id_val,
                ExaminationAttempt.student_id == student.id,
            ).order_by(ExaminationAttempt.attempt_number.desc()).all()

            attempts_used = len(existing_attempts)

            # Check if active attempt can be resumed
            for att in existing_attempts:
                if att.status == "in_progress":
                    if _ensure_utc(att.expires_at) > now:
                        can_resume = True
                        active_attempt_id = att.id
                        availability_status = "active"
                        break
                    else:
                        # Auto-expire
                        att.status = "timed_out"
                        att.submitted_at = att.expires_at
                        db.commit()

            if not can_resume:
                if attempts_used >= max_attempts:
                    availability_status = "completed"
                else:
                    if availability_status == "available":
                        # Candidate can start if approved
                        if participant and participant.status == "approved":
                            can_start = True

        allowed_actions = []
        if not is_registered and requires_registration:
            allowed_actions.append("register")
        if can_resume:
            allowed_actions.extend(["resume", "view_instructions"])
        elif can_start:
            allowed_actions.extend(["start", "view_instructions"])
        elif availability_status == "completed":
            allowed_actions.append("view_result")
        else:
            allowed_actions.append("view_instructions")

        candidate_info = None
        if student:
            reg_num = student.profile.student_identifier if student.profile else None
            candidate_info = {
                "id": str(student.id),
                "name": student.full_name,
                "email": student.email,
                "register_number": reg_num,
                "registration_code": f"REG-{str(participant.id)[:8].upper()}" if participant else None,
            }

        return StudentExamLandingResponse(
            quiz_id=quiz_id_val,
            quiz_title=quiz_meta.get("title") or "Examination",
            subject_name=quiz_meta.get("subject_name"),
            description=quiz_meta.get("description"),
            instructions=quiz_meta.get("instructions"),
            total_marks=float(quiz_meta.get("total_marks") or 0.0),
            total_questions=total_questions,
            total_sections=len(sections_data),
            duration_minutes=int(quiz_meta.get("duration_minutes") or 60),
            start_time=start_t,
            end_time=end_t,
            timezone=inv.timezone,
            max_attempts=max_attempts,
            attempts_used=attempts_used,
            availability_status=availability_status,
            requires_registration=requires_registration,
            is_registered=is_registered,
            participant_status=participant_status,
            can_start=can_start,
            can_resume=can_resume,
            active_attempt_id=active_attempt_id,
            candidate=candidate_info,
            allowed_actions=allowed_actions,
            proctoring_policy={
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
                "risk_critical_threshold": int(getattr(cfg, "risk_critical_threshold", 80)),
                "human_review_required": bool(getattr(cfg, "human_review_required", True)),
                "recording_enabled": bool(getattr(cfg, "recording_enabled", False)),
                "recording_storage_enabled": bool(getattr(cfg, "recording_storage_enabled", False)),
                "webcam_recording_enabled": bool(getattr(cfg, "webcam_recording_enabled", False)),
                "microphone_recording_enabled": bool(getattr(cfg, "microphone_recording_enabled", False)),
                "recording_quality": getattr(cfg, "recording_quality", "standard") or "standard",
                "recording_retention_days": int(getattr(cfg, "recording_retention_days", 30) or 30),
            } if cfg else None,
            security_policy={
                "enforce_fullscreen": bool(getattr(cfg, "enforce_fullscreen", False)),
                "watermark_enabled": bool(getattr(cfg, "watermark_enabled", False)),
                "require_native_app": bool(getattr(cfg, "require_native_app", False)),
            } if cfg else None,
        )

    @staticmethod
    def get_exam_instructions(db: Session, token: str) -> StudentExamInstructionsResponse:
        """
        Retrieves detailed instructions, rules, section breakdown, and selection guidelines
        configured for the examination (from Redis when warm).
        """
        _, bundle, quiz_meta, cfg, quiz_id_val = StudentExamService._resolve_exam_entry(
            db, token, not_found_detail="Invalid invitation token"
        )
        sections = bundle.get("sections") or []
        questions_data = bundle.get("questions") or []

        sections_summary = []
        selection_rules_notices = []

        for s in sections:
            q_count = int(s.get("total_questions_count") or 0)
            summary = {
                "id": s["id"],
                "title": s["title"],
                "question_count": q_count,
                "marks": float(s.get("section_total_marks") or 0.0),
                "selection_rule": s.get("selection_rule"),
                "required_question_count": s.get("required_question_count"),
            }
            sections_summary.append(summary)

            if s.get("selection_rule") == "answer_n_of_m" and s.get("required_question_count"):
                selection_rules_notices.append(
                    f"{s['title']}: Answer any {s['required_question_count']} out of {q_count} questions."
                )

        rules = [
            "Ensure a stable internet connection before beginning the examination.",
            "Once you begin, the countdown timer cannot be paused.",
            "Do not switch tabs, minimize the browser window, or exit fullscreen mode. Activity is logged.",
            "Answers can be marked for review and revisited prior to final submission where allowed.",
            "If disconnected, you may rejoin the session within the remaining examination time.",
            "When the timer reaches zero, the examination will automatically submit all saved answers.",
        ]

        if cfg:
            if not cfg.allow_previous_nav:
                rules.append("Sequential navigation is enforced: you cannot return to previously visited questions.")
            if not cfg.allow_answer_change:
                rules.append("Answers cannot be modified once selected.")

        sec_policy = get_cached_effective_security_policy(db, quiz_id_val)
        sec_notice = {
            "track_tab_switch": sec_policy.track_tab_switch,
            "track_focus_loss": sec_policy.track_focus_loss,
            "require_fullscreen": sec_policy.require_fullscreen,
            "track_fullscreen_exit": sec_policy.track_fullscreen_exit,
            "block_copy_paste": sec_policy.block_copy_paste,
            "track_copy_paste": sec_policy.track_copy_paste,
            "block_context_menu": sec_policy.block_context_menu,
            "enable_watermark": sec_policy.enable_watermark,
            "student_acknowledgement_required": sec_policy.student_acknowledgement_required,
            "notice_text": sec_policy.student_notice_text or (
                "Academic integrity monitoring is enabled for this examination. "
                "The system logs tab switches, window focus changes, and full-screen exits. "
                "Clipboard actions may be restricted. No personal files or cameras are monitored."
            ),
        }

        total_questions_count = (
            sum(int(s.get("total_questions_count") or 0) for s in sections)
            if sections
            else len(questions_data)
        )

        return StudentExamInstructionsResponse(
            quiz_title=quiz_meta.get("title") or "Examination",
            subject_name=quiz_meta.get("subject_name"),
            duration_minutes=int(quiz_meta.get("duration_minutes") or 60),
            total_marks=float(quiz_meta.get("total_marks") or 0.0),
            total_questions=total_questions_count,
            total_sections=len(sections),
            max_attempts=cfg.max_attempts if cfg else 1,
            instructions=quiz_meta.get("instructions"),
            sections_summary=sections_summary,
            rules=rules,
            selection_rules_notice=" | ".join(selection_rules_notices) if selection_rules_notices else None,
            allow_previous_nav=cfg.allow_previous_nav if cfg else True,
            allow_answer_change=cfg.allow_answer_change if cfg else True,
            allow_mark_for_review=cfg.allow_mark_for_review if cfg else True,
            navigation_mode=cfg.navigation_mode if cfg else "free",
            security_notice=sec_notice,
            monitoring_required=sec_policy.student_acknowledgement_required,
        )

    @staticmethod
    def start_or_resume_exam(
        db: Session,
        token: str,
        req: StudentExamStartRequest,
        client_ip: Optional[str] = None,
        user_agent: Optional[str] = None,
    ) -> StudentExamStartResponse:
        """
        Authoritative start & resume handler:
        - Validates invitation & schedule
        - Verifies candidate registration and approval
        - Resumes active attempt if one is running
        - Creates a new attempt if within max_attempts
        - Generates signed JWT session token
        """
        if not req.registration_code and token and token.upper().startswith("REG-"):
            req.registration_code = token.upper()

        inv, bundle, quiz_meta, cfg, quiz_id_val = StudentExamService._resolve_exam_entry(
            db, token, not_found_detail="Invalid invitation token"
        )
        if inv.is_revoked:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invitation link has been revoked")

        now = datetime.now(timezone.utc)

        # Schedule check
        start_t = parse_cached_datetime(getattr(cfg, "start_time", None)) if cfg else None
        end_t = parse_cached_datetime(getattr(cfg, "end_time", None)) if cfg else None
        grace_mins = int(getattr(cfg, "grace_period_minutes", 5) or 0) if cfg else 5
        if start_t and start_t > now:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Examination has not started yet")
        if end_t:
            end_limit = end_t + timedelta(minutes=grace_mins)
            if now > end_limit:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Examination window has closed")

        # Resolve candidate
        participant: Optional[QuizParticipant] = None
        student: Optional[Student] = None

        if req.registration_code:
            participant, student = StudentExamService._find_participant_by_reg_code(
                db, quiz_id_val, req.registration_code
            )
        elif req.email:
            student = db.query(Student).options(joinedload(Student.profile)).filter(
                func.lower(Student.email) == req.email.strip().lower()
            ).first()
            if student:
                participant = db.query(QuizParticipant).filter(
                    QuizParticipant.quiz_id == quiz_id_val,
                    QuizParticipant.student_id == student.id,
                ).first()
        elif req.student_identifier:
            prof = db.query(StudentProfile).options(joinedload(StudentProfile.student)).filter(
                StudentProfile.student_identifier == req.student_identifier.strip()
            ).first()
            if prof:
                student = prof.student
                participant = db.query(QuizParticipant).filter(
                    QuizParticipant.quiz_id == quiz_id_val,
                    QuizParticipant.student_id == student.id,
                ).first()

        if not student or not participant:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Candidate registration not found. Please register for this examination before entering."
            )

        if participant.status == "pending_approval":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Your registration is awaiting administrator approval. You cannot start the exam yet."
            )
        if participant.status in ["rejected", "revoked"]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Your examination registration has been rejected or revoked."
            )

        # Check for active in-progress attempt to resume
        active_attempt = db.query(ExaminationAttempt).filter(
            ExaminationAttempt.quiz_id == quiz_id_val,
            ExaminationAttempt.student_id == student.id,
            ExaminationAttempt.status == "in_progress",
        ).first()

        if active_attempt:
            act_deadline = _ensure_utc(active_attempt.deadline_at or active_attempt.expires_at)
            if act_deadline > now:
                remaining = max(0, int((act_deadline - now).total_seconds()))
                session_id = uuid.uuid4()
                session_token = StudentExamService._create_session_token(
                    student_id=student.id,
                    attempt_id=active_attempt.id,
                    quiz_id=quiz_id_val,
                    expires_at=act_deadline,
                    session_id=session_id,
                )
                active_attempt.active_session_token = str(session_id)
                active_attempt.last_heartbeat_at = now

                # Register active session
                sess_record = AttemptSession(
                    attempt_id=active_attempt.id,
                    session_token_hash=hashlib.sha256(str(session_id).encode("utf-8")).hexdigest(),
                    device_info=user_agent,
                    ip_address=client_ip,
                    is_active=True,
                )
                db.add(sess_record)

                # Record resumption event
                res_event = AttemptEvent(
                    attempt_id=active_attempt.id,
                    event_type="ATTEMPT_RESUMED",
                    event_metadata={"client_ip": client_ip, "user_agent": user_agent},
                    actor_type="student",
                    occurred_at=now,
                )
                db.add(res_event)
                db.commit()

                return StudentExamStartResponse(
                    attempt_id=active_attempt.id,
                    session_token=session_token,
                    quiz_id=quiz_id_val,
                    student_name=student.full_name,
                    student_identifier=student.profile.student_identifier if student.profile else None,
                    attempt_number=active_attempt.attempt_number,
                    started_at=_ensure_utc(active_attempt.started_at),
                    expires_at=act_deadline,
                    remaining_seconds=remaining,
                    is_resumed=True,
                    status=active_attempt.status,
                )
            else:
                StudentExamService._auto_expire_and_submit_attempt(db, active_attempt, commit=True)

        # Check maximum attempts
        max_attempts = cfg.max_attempts if cfg else 1
        past_attempts_count = db.query(func.count(ExaminationAttempt.id)).filter(
            ExaminationAttempt.quiz_id == quiz_id_val,
            ExaminationAttempt.student_id == student.id,
        ).scalar() or 0

        if past_attempts_count >= max_attempts:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="You have already reached the maximum allowed attempts for this examination."
            )

        # Calculate expiration deadline
        duration_mins = int(quiz_meta.get("duration_minutes") or 60)
        duration_seconds = duration_mins * 60
        expires_at = now + timedelta(seconds=duration_seconds)
        if end_t:
            end_limit = end_t + timedelta(minutes=grace_mins)
            if expires_at > end_limit:
                expires_at = end_limit

        latest_pub_id_str = bundle.get("latest_published_version_id")
        pub_version_id = uuid.UUID(latest_pub_id_str) if latest_pub_id_str else None

        session_id = uuid.uuid4()

        # Phase 14 Question and Option Randomization Engine (using cached quiz bundle)
        policy = get_cached_effective_security_policy(db, quiz_id_val)
        seed_hex = secrets.token_hex(16)
        pres_order = None

        if policy.randomize_question_order or policy.randomize_option_order:
            import random
            cached_questions = bundle.get("questions") or []

            question_order_list = []
            if policy.randomize_question_order:
                by_sec: Dict[Any, List[str]] = {}
                for q_item in cached_questions:
                    sec_key = q_item.get("section_id") or "default"
                    by_sec.setdefault(sec_key, []).append(str(q_item["id"]))
                for sec_key, q_ids in by_sec.items():
                    rng = random.Random(f"{seed_hex}_{sec_key}")
                    shuffled = list(q_ids)
                    rng.shuffle(shuffled)
                    question_order_list.extend(shuffled)
            else:
                question_order_list = [str(q_item["id"]) for q_item in cached_questions]

            option_order_dict = {}
            for q_item in cached_questions:
                qid_str = str(q_item["id"])
                q_type = q_item.get("question_type") or ""
                raw_options = q_item.get("options") or []
                opt_ids = [str(o.get("id")) for o in raw_options if o.get("id")]

                if policy.randomize_option_order and q_type not in ["true_false", "short_answer"] and len(opt_ids) > 1:
                    rng_opt = random.Random(f"{seed_hex}_{qid_str}")
                    shuffled_opts = list(opt_ids)
                    rng_opt.shuffle(shuffled_opts)
                    option_order_dict[qid_str] = shuffled_opts
                else:
                    option_order_dict[qid_str] = opt_ids

            pres_order = {
                "question_order": question_order_list,
                "option_order": option_order_dict,
            }

        new_attempt = ExaminationAttempt(
            quiz_id=quiz_id_val,
            student_id=student.id,
            attempt_number=past_attempts_count + 1,
            status="in_progress",
            started_at=now,
            expires_at=expires_at,
            deadline_at=expires_at,
            duration_seconds=duration_seconds,
            extra_time_seconds=0,
            published_quiz_version_id=pub_version_id,
            presentation_seed=seed_hex,
            question_presentation_order=pres_order,
            active_session_token=str(session_id),
            last_heartbeat_at=now,
            is_immutable=False,
            time_spent_seconds=0,
            ip_address=client_ip,
            user_agent=user_agent,
        )
        db.add(new_attempt)
        db.flush()

        # Record initial session
        sess_record = AttemptSession(
            attempt_id=new_attempt.id,
            session_token_hash=hashlib.sha256(str(session_id).encode("utf-8")).hexdigest(),
            device_info=user_agent,
            ip_address=client_ip,
            is_active=True,
        )
        db.add(sess_record)

        # Record attempt lifecycle audit events
        ev_created = AttemptEvent(
            attempt_id=new_attempt.id,
            event_type="ATTEMPT_CREATED",
            event_metadata={"attempt_number": new_attempt.attempt_number, "published_version_id": str(pub_version_id) if pub_version_id else None},
            actor_type="student",
            occurred_at=now,
        )
        ev_started = AttemptEvent(
            attempt_id=new_attempt.id,
            event_type="ATTEMPT_STARTED",
            event_metadata={"deadline": expires_at.isoformat(), "duration_seconds": duration_seconds},
            actor_type="student",
            occurred_at=now,
        )
        db.add_all([ev_created, ev_started])
        db.commit()
        db.refresh(new_attempt)

        session_token = StudentExamService._create_session_token(
            student_id=student.id,
            attempt_id=new_attempt.id,
            quiz_id=quiz_id_val,
            expires_at=_ensure_utc(new_attempt.expires_at),
            session_id=session_id,
        )

        remaining = max(0, int((_ensure_utc(new_attempt.expires_at) - now).total_seconds()))
        return StudentExamStartResponse(
            attempt_id=new_attempt.id,
            session_token=session_token,
            quiz_id=quiz_id_val,
            student_name=student.full_name,
            student_identifier=student.profile.student_identifier if student.profile else None,
            attempt_number=new_attempt.attempt_number,
            started_at=_ensure_utc(new_attempt.started_at),
            expires_at=_ensure_utc(new_attempt.expires_at),
            remaining_seconds=remaining,
            is_resumed=False,
            status=new_attempt.status,
        )

    @staticmethod
    def get_attempt_questions(db: Session, attempt_id: uuid.UUID, session_student_id: uuid.UUID) -> StudentAttemptDetailResponse:
        """
        Retrieves full question set and existing answers for an active attempt.
        Uses Upstash Redis cache for shared quiz metadata, sections, questions, and security policy.
        CRITICAL SECURITY REQUIREMENT: Filters out correct answers, keys, and private explanations!
        """
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.student).joinedload(Student.profile),
            joinedload(ExaminationAttempt.answers),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Examination attempt not found")

        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to this attempt")

        # Once an attempt is submitted, concluded, or immutable, returning to the exam hall is strictly prohibited
        if attempt.is_immutable or attempt.status in ["submitted", "completed", "evaluated", "timed_out"]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This examination attempt has already been submitted and concluded. Returning to the exam hall is not permitted."
            )

        now = datetime.now(timezone.utc)
        expires_at = _ensure_utc(attempt.expires_at)

        # Auto-timeout check
        if attempt.status == "in_progress" and now > expires_at:
            attempt.status = "timed_out"
            attempt.submitted_at = expires_at
            db.commit()

        bundle = get_cached_quiz_bundle(db, attempt.quiz_id)
        if not bundle:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Examination quiz bundle not found")

        quiz_meta = bundle["quiz"]
        cfg_dict = bundle.get("cfg")
        cfg = SimpleNamespace(**cfg_dict) if isinstance(cfg_dict, dict) else None
        quiz_id_val = uuid.UUID(quiz_meta["id"])

        # Sections from Redis cache
        section_responses = [
            StudentSectionItemResponse(
                id=uuid.UUID(s["id"]),
                title=s["title"],
                description=s.get("description"),
                instructions=s.get("instructions"),
                section_order=s["section_order"],
                selection_rule=s.get("selection_rule") or "all_compulsory",
                required_question_count=s.get("required_question_count"),
                total_questions_count=int(s.get("total_questions_count") or 0),
                section_total_marks=float(s.get("section_total_marks") or 0.0),
            )
            for s in (bundle.get("sections") or [])
        ]

        # Questions: Sanitized & pre-stripped in cached bundle; apply per-attempt presentation order
        question_responses = []

        pres = attempt.question_presentation_order or {}
        frozen_q_order = pres.get("question_order") or []
        frozen_opt_order = pres.get("option_order") or {}
        cached_questions = list(bundle.get("questions") or [])

        if frozen_q_order:
            q_order_map = {qid_str: idx for idx, qid_str in enumerate(frozen_q_order)}
            cached_questions.sort(key=lambda q: q_order_map.get(str(q["id"]), 999999))

        for qq in cached_questions:
            raw_options = list(qq.get("options") or [])
            qq_id_str = str(qq["id"])
            if frozen_opt_order and qq_id_str in frozen_opt_order:
                opt_order_map = {opt_id_str: idx for idx, opt_id_str in enumerate(frozen_opt_order[qq_id_str])}
                raw_options.sort(key=lambda o: opt_order_map.get(str(o.get("id") or ""), 999999))

            sanitized_options = [
                StudentQuestionOptionResponse(
                    id=str(opt.get("id") or ""),
                    text=opt.get("text") or "",
                    order=idx,
                    image_url=opt.get("image_url"),
                )
                for idx, opt in enumerate(raw_options, start=1)
            ]

            q_resp = StudentQuestionItemResponse(
                id=uuid.UUID(qq_id_str),
                section_id=uuid.UUID(qq["section_id"]) if qq.get("section_id") else None,
                question_order=qq["question_order"],
                question_type=qq.get("question_type") or "single_choice",
                question_text=qq.get("question_text") or "",
                marks=float(qq.get("marks") or 1.0),
                negative_marks=float(qq.get("negative_marks") or 0.0),
                is_compulsory=bool(qq.get("is_compulsory", True)),
                code_language=qq.get("code_language"),
                is_mathematical=bool(qq.get("is_mathematical", False)),
                attachments=qq.get("attachments"),
                options=sanitized_options if sanitized_options else None,
            )
            question_responses.append(q_resp)

        # Existing saved answers mapping
        answers_dict = {}
        for ans in attempt.answers:
            answers_dict[str(ans.quiz_question_id)] = {
                "selected_option_ids": ans.selected_option_ids or [],
                "text_response": ans.text_response or "",
                "is_flagged_for_review": ans.is_flagged_for_review,
                "time_spent_seconds": ans.time_spent_seconds,
                "answered_at": ans.answered_at.isoformat() if ans.answered_at else None,
            }

        remaining = max(0, int((expires_at - now).total_seconds())) if attempt.status == "in_progress" else 0

        # Phase 14 & Phase 23 Security Policy (cached) & Dynamic Watermark (per-student)
        from backend.app.services.security_service import SecurityService, _mask_identifier
        sec_policy = get_cached_effective_security_policy(db, quiz_id_val)
        wm_session = None
        watermark_str = None
        watermark_enabled = bool(sec_policy.enable_watermark or (cfg.watermark_enabled if cfg else False))
        if watermark_enabled and attempt.student:
            wm_session = SecurityService.generate_or_get_watermark_session(db, attempt)
            stud = attempt.student
            masked_code = _mask_identifier(stud.profile.student_identifier if stud.profile else None)
            att_slug = str(attempt.id)[:8].upper()
            if getattr(sec_policy, "watermark_pattern", None) and "{student_name}" in sec_policy.watermark_pattern:
                watermark_str = sec_policy.watermark_pattern.format(
                    student_name=stud.full_name,
                    masked_reg=masked_code,
                    attempt_id=att_slug,
                )
            else:
                watermark_str = wm_session.watermark_text

        policy_dict = {
            "track_tab_switch": sec_policy.track_tab_switch,
            "track_focus_loss": sec_policy.track_focus_loss,
            "require_fullscreen": sec_policy.require_fullscreen or (cfg.enforce_fullscreen if cfg else False),
            "track_fullscreen_exit": sec_policy.track_fullscreen_exit,
            "block_copy_paste": sec_policy.block_copy_paste or (cfg.disable_copy if cfg else False),
            "track_copy_paste": sec_policy.track_copy_paste,
            "block_context_menu": sec_policy.block_context_menu or (cfg.disable_context_menu if cfg else True),
            "track_page_reload": sec_policy.track_page_reload,
            "enable_watermark": watermark_enabled,
            "max_tab_switches_warning": sec_policy.max_tab_switches_warning,
            "max_tab_switches_critical": sec_policy.max_tab_switches_critical,
            "max_focus_losses_warning": sec_policy.max_focus_losses_warning,
            "max_fullscreen_exits_warning": sec_policy.max_fullscreen_exits_warning,
            # Phase 22 Advanced Browser Lockdown Settings
            "fullscreen_exit_policy": getattr(cfg, "fullscreen_exit_policy", getattr(sec_policy, "fullscreen_exit_policy", "warning_only")),
            "max_focus_loss_count": getattr(cfg, "max_focus_loss_count", getattr(sec_policy, "max_focus_loss_count", 5)),
            "disable_copy": getattr(cfg, "disable_copy", getattr(sec_policy, "disable_copy", True)),
            "disable_paste": getattr(cfg, "disable_paste", getattr(sec_policy, "disable_paste", True)),
            "disable_context_menu": getattr(cfg, "disable_context_menu", getattr(sec_policy, "disable_context_menu", True)),
            "print_restrictions": getattr(cfg, "print_restrictions", getattr(sec_policy, "print_restrictions", True)),
            "navigation_warning": getattr(cfg, "navigation_warning", getattr(sec_policy, "navigation_warning", True)),
            "network_interruption_policy": getattr(cfg, "network_interruption_policy", getattr(sec_policy, "network_interruption_policy", "buffer_and_resume")),
            "require_invigilator_review": getattr(cfg, "require_invigilator_review", getattr(sec_policy, "require_invigilator_review", True)),
            # Phase 23 Screenshot, Screen Recording & Dynamic Watermark Settings
            "watermark_code": wm_session.watermark_code if wm_session else None,
            "watermark_opacity": float(getattr(cfg, "watermark_opacity", getattr(sec_policy, "watermark_opacity", 0.06))),
            "watermark_font_size": int(getattr(cfg, "watermark_font_size", getattr(sec_policy, "watermark_font_size", 12))),
            "watermark_rotation_deg": int(getattr(cfg, "watermark_rotation_deg", getattr(sec_policy, "watermark_rotation_deg", -25))),
            "watermark_spacing_px": int(getattr(cfg, "watermark_spacing_px", getattr(sec_policy, "watermark_spacing_px", 140))),
            "watermark_update_interval_sec": int(getattr(cfg, "watermark_update_interval_sec", getattr(sec_policy, "watermark_update_interval_sec", 30))),
            "block_screen_capture_api": bool(getattr(cfg, "block_screen_capture_api", getattr(sec_policy, "block_screen_capture_api", True))),
            "track_screenshot_signals": bool(getattr(cfg, "track_screenshot_signals", getattr(sec_policy, "track_screenshot_signals", True))),
            "track_screen_recording_signals": bool(getattr(cfg, "track_screen_recording_signals", getattr(sec_policy, "track_screen_recording_signals", True))),
            # Phase 24 Mobile Security Settings
            "require_native_app": bool(getattr(cfg, "require_native_app", False)),
            "android_secure_mode": bool(getattr(cfg, "android_secure_mode", True)),
            "ios_secure_mode": bool(getattr(cfg, "ios_secure_mode", True)),
            "require_kiosk_mode": bool(getattr(cfg, "require_kiosk_mode", False)),
            "min_android_version": int(getattr(cfg, "min_android_version", 26)),
            "min_ios_version": str(getattr(cfg, "min_ios_version", "15.0")),
            "mobile_interruption_policy": str(getattr(cfg, "mobile_interruption_policy", "allow_with_event")),
            "allow_device_recovery": bool(getattr(cfg, "allow_device_recovery", True)),
            "block_rooted_devices": bool(getattr(cfg, "block_rooted_devices", False)),
            # Phase 26 Advanced AI Proctoring Settings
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
        }

        proctoring_dict = {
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
        } if cfg else None

        return StudentAttemptDetailResponse(
            attempt_id=attempt.id,
            quiz_id=quiz_id_val,
            quiz_title=quiz_meta["title"],
            subject_name=quiz_meta.get("subject_name"),
            student_name=attempt.student.full_name,
            student_identifier=attempt.student.profile.student_identifier if attempt.student.profile else None,
            status=attempt.status,
            started_at=_ensure_utc(attempt.started_at),
            expires_at=expires_at,
            remaining_seconds=remaining,
            server_time=now,
            navigation_mode=cfg.navigation_mode if cfg else "free",
            allow_previous_nav=cfg.allow_previous_nav if cfg else True,
            allow_answer_change=cfg.allow_answer_change if cfg else True,
            allow_mark_for_review=cfg.allow_mark_for_review if cfg else True,
            show_question_palette=cfg.show_question_palette if cfg else True,
            sections=section_responses,
            questions=question_responses,
            answers=answers_dict,
            watermark_text=watermark_str,
            security_policy=policy_dict,
            proctoring_policy=proctoring_dict,
            monitoring_acknowledged=attempt.monitoring_acknowledged_at is not None,
        )

    @staticmethod
    def save_attempt_answer(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
        req: StudentSaveAnswerRequest,
    ) -> StudentSaveAnswerResponse:
        """
        Saves or updates a candidate's response for a specific question.
        Enforces active status, server deadline, option validation, and optimistic concurrency.
        """
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.configuration),
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.quiz_questions),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        if attempt.is_immutable or attempt.status == "submitted":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Examination attempt is finalized and immutable. Answers cannot be modified."
            )

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        if attempt.status != "in_progress" or now > deadline:
            StudentExamService._auto_expire_and_submit_attempt(db, attempt, commit=True)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Examination attempt is no longer active or time has expired"
            )

        quiz = attempt.quiz
        cfg = quiz.configuration

        # Validate that the question belongs to this quiz
        qq = next((q for q in quiz.quiz_questions if q.id == req.quiz_question_id), None)
        if not qq:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Question does not belong to this examination."
            )

        snap = qq.question_snapshot or {}
        valid_opts = {str(opt.get("id") or opt.get("option_id")) for opt in (snap.get("options") or [])}
        if req.selected_option_ids:
            for opt_id in req.selected_option_ids:
                if valid_opts and str(opt_id) not in valid_opts:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Invalid option selection '{opt_id}' for question."
                    )

        if req.text_response and len(req.text_response) > 5000:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Text response exceeds maximum character limit."
            )

        existing = db.query(AttemptAnswer).filter(
            AttemptAnswer.attempt_id == attempt.id,
            AttemptAnswer.quiz_question_id == req.quiz_question_id,
        ).first()

        # Idempotent retry detection
        if existing and req.idempotency_key and existing.idempotency_key == req.idempotency_key:
            has_ans = bool(existing.selected_option_ids or (existing.text_response and existing.text_response.strip()))
            return StudentSaveAnswerResponse(
                success=True,
                quiz_question_id=req.quiz_question_id,
                saved_at=existing.answered_at,
                is_answered=has_ans,
                is_flagged_for_review=existing.is_flagged_for_review,
                answer_id=existing.id,
                version=existing.version,
                answer_status=existing.answer_status,
            )

        # Optimistic concurrency control check
        if existing and req.version is not None and req.version < existing.version:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Conflict: Client answer version ({req.version}) is older than server version ({existing.version})."
            )

        if existing and cfg and not cfg.allow_answer_change:
            has_prev = bool(existing.selected_option_ids or (existing.text_response and existing.text_response.strip()))
            if has_prev:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Answer modification is restricted for this examination."
                )

        target_record = existing
        if existing:
            if req.selected_option_ids is not None or req.text_response is not None:
                existing.selected_option_ids = req.selected_option_ids
                existing.text_response = req.text_response
            if req.is_flagged_for_review is not None:
                existing.is_flagged_for_review = req.is_flagged_for_review
            existing.version += 1
            existing.idempotency_key = req.idempotency_key
            existing.client_timestamp = req.client_timestamp
            existing.time_spent_seconds = existing.time_spent_seconds + req.time_spent_seconds
            existing.answered_at = now

            has_content = bool(existing.selected_option_ids or (existing.text_response and existing.text_response.strip()))
            if has_content and existing.is_flagged_for_review:
                existing.answer_status = "ANSWERED_AND_MARKED"
            elif has_content:
                existing.answer_status = "ANSWERED"
            elif existing.is_flagged_for_review:
                existing.answer_status = "MARKED_FOR_REVIEW"
            else:
                existing.answer_status = "NOT_ANSWERED"

            # Event logging
            db.add(AttemptEvent(
                attempt_id=attempt.id,
                event_type="ANSWER_UPDATED",
                event_metadata={"quiz_question_id": str(req.quiz_question_id), "version": existing.version},
                actor_type="student",
                occurred_at=now,
            ))
        else:
            has_content = bool(req.selected_option_ids or (req.text_response and req.text_response.strip()))
            flag = req.is_flagged_for_review if req.is_flagged_for_review is not None else False
            if has_content and flag:
                status_str = "ANSWERED_AND_MARKED"
            elif has_content:
                status_str = "ANSWERED"
            elif flag:
                status_str = "MARKED_FOR_REVIEW"
            else:
                status_str = "NOT_ANSWERED"

            new_ans = AttemptAnswer(
                attempt_id=attempt.id,
                quiz_question_id=req.quiz_question_id,
                selected_option_ids=req.selected_option_ids,
                text_response=req.text_response,
                is_flagged_for_review=flag,
                version=1,
                idempotency_key=req.idempotency_key,
                answer_status=status_str,
                client_timestamp=req.client_timestamp,
                source_question_id=qq.question_id,
                time_spent_seconds=req.time_spent_seconds,
                answered_at=now,
            )
            db.add(new_ans)
            target_record = new_ans

            db.add(AttemptEvent(
                attempt_id=attempt.id,
                event_type="ANSWER_SAVED",
                event_metadata={"quiz_question_id": str(req.quiz_question_id), "version": 1},
                actor_type="student",
                occurred_at=now,
            ))

        attempt.time_spent_seconds = attempt.time_spent_seconds + req.time_spent_seconds
        attempt.last_heartbeat_at = now
        db.commit()
        db.refresh(target_record)

        is_ans = bool(target_record.selected_option_ids or (target_record.text_response and target_record.text_response.strip()))
        return StudentSaveAnswerResponse(
            success=True,
            quiz_question_id=req.quiz_question_id,
            saved_at=target_record.answered_at,
            is_answered=is_ans,
            is_flagged_for_review=target_record.is_flagged_for_review,
            answer_id=target_record.id,
            version=target_record.version,
            answer_status=target_record.answer_status,
        )

    @staticmethod
    def update_answer_by_id(
        db: Session,
        attempt_id: uuid.UUID,
        answer_id: uuid.UUID,
        session_student_id: uuid.UUID,
        req: SingleAnswerUpdateRequest,
    ) -> AnswerItemResponse:
        """PATCH handler for a specific answer record by answer_id."""
        attempt = db.query(ExaminationAttempt).filter(ExaminationAttempt.id == attempt_id).first()
        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
        if attempt.is_immutable or attempt.status == "submitted":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Attempt is finalized.")

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        if attempt.status != "in_progress" or now > deadline:
            StudentExamService._auto_expire_and_submit_attempt(db, attempt, commit=True)
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Deadline expired.")

        ans = db.query(AttemptAnswer).filter(
            AttemptAnswer.id == answer_id,
            AttemptAnswer.attempt_id == attempt.id,
        ).first()
        if not ans:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Answer not found.")

        if req.version is not None and req.version < ans.version:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Conflict: Version {req.version} is stale.")

        if req.selected_option_ids is not None:
            ans.selected_option_ids = req.selected_option_ids
        if req.text_response is not None:
            ans.text_response = req.text_response
        if req.is_flagged_for_review is not None:
            ans.is_flagged_for_review = req.is_flagged_for_review
        ans.version += 1
        ans.time_spent_seconds += req.time_spent_seconds
        ans.answered_at = now

        has_content = bool(ans.selected_option_ids or (ans.text_response and ans.text_response.strip()))
        if has_content and ans.is_flagged_for_review:
            ans.answer_status = "ANSWERED_AND_MARKED"
        elif has_content:
            ans.answer_status = "ANSWERED"
        elif ans.is_flagged_for_review:
            ans.answer_status = "MARKED_FOR_REVIEW"
        else:
            ans.answer_status = "NOT_ANSWERED"

        db.add(AttemptEvent(
            attempt_id=attempt.id,
            event_type="ANSWER_UPDATED",
            event_metadata={"answer_id": str(ans.id), "version": ans.version},
            actor_type="student",
            occurred_at=now,
        ))
        attempt.last_heartbeat_at = now
        db.commit()
        db.refresh(ans)

        return AnswerItemResponse(
            id=ans.id,
            attempt_id=ans.attempt_id,
            quiz_question_id=ans.quiz_question_id,
            selected_option_ids=ans.selected_option_ids,
            text_response=ans.text_response,
            is_flagged_for_review=ans.is_flagged_for_review,
            version=ans.version,
            answer_status=ans.answer_status,
            time_spent_seconds=ans.time_spent_seconds,
            answered_at=ans.answered_at,
        )

    @staticmethod
    def delete_answer_by_id(
        db: Session,
        attempt_id: uuid.UUID,
        answer_id: uuid.UUID,
        session_student_id: uuid.UUID,
    ) -> Dict[str, Any]:
        """Clears an answer's selected options or text response without clearing the review marker."""
        attempt = db.query(ExaminationAttempt).filter(ExaminationAttempt.id == attempt_id).first()
        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
        if attempt.is_immutable or attempt.status == "submitted":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Attempt is finalized.")

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        if attempt.status != "in_progress" or now > deadline:
            StudentExamService._auto_expire_and_submit_attempt(db, attempt, commit=True)
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Deadline expired.")

        ans = db.query(AttemptAnswer).filter(
            AttemptAnswer.id == answer_id,
            AttemptAnswer.attempt_id == attempt.id,
        ).first()
        if not ans:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Answer not found.")

        ans.selected_option_ids = None
        ans.text_response = None
        ans.version += 1
        ans.answer_status = "MARKED_FOR_REVIEW" if ans.is_flagged_for_review else "NOT_ANSWERED"
        ans.answered_at = now

        db.add(AttemptEvent(
            attempt_id=attempt.id,
            event_type="ANSWER_CLEARED",
            event_metadata={"answer_id": str(ans.id), "quiz_question_id": str(ans.quiz_question_id)},
            actor_type="student",
            occurred_at=now,
        ))
        attempt.last_heartbeat_at = now
        db.commit()

        return {
            "success": True,
            "answer_id": str(ans.id),
            "quiz_question_id": str(ans.quiz_question_id),
            "version": ans.version,
            "answer_status": ans.answer_status,
        }

    @staticmethod
    def batch_save_attempt_answers(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
        req: BatchAnswerSaveRequest,
    ) -> BatchAnswerSaveResponse:
        """Processes a batch of answer synchronization operations atomically in one transaction."""
        saved_list = []
        for op in req.operations:
            res = StudentExamService.save_attempt_answer(
                db=db,
                attempt_id=attempt_id,
                session_student_id=session_student_id,
                req=op,
            )
            saved_list.append(res)

        return BatchAnswerSaveResponse(
            success=True,
            total_processed=len(saved_list),
            saved_answers=saved_list,
            server_time=datetime.now(timezone.utc),
        )

    @staticmethod
    def get_attempt_answers(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
    ) -> List[AnswerItemResponse]:
        """Retrieves all persisted answers for the active attempt."""
        attempt = db.query(ExaminationAttempt).filter(ExaminationAttempt.id == attempt_id).first()
        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        answers = db.query(AttemptAnswer).filter(AttemptAnswer.attempt_id == attempt.id).all()
        return [
            AnswerItemResponse(
                id=a.id,
                attempt_id=a.attempt_id,
                quiz_question_id=a.quiz_question_id,
                selected_option_ids=a.selected_option_ids,
                text_response=a.text_response,
                is_flagged_for_review=a.is_flagged_for_review,
                version=a.version,
                answer_status=a.answer_status,
                time_spent_seconds=a.time_spent_seconds,
                answered_at=a.answered_at,
            )
            for a in answers
        ]

    @staticmethod
    def toggle_review_flag(
        db: Session,
        attempt_id: uuid.UUID,
        question_id: uuid.UUID,
        session_student_id: uuid.UUID,
        req: ReviewFlagUpdateRequest,
    ) -> ReviewFlagUpdateResponse:
        """Persistently marks or unmarks a question for review without altering the answer."""
        attempt = db.query(ExaminationAttempt).filter(ExaminationAttempt.id == attempt_id).first()
        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
        if attempt.is_immutable or attempt.status == "submitted":
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Attempt is finalized.")

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        if attempt.status != "in_progress" or now > deadline:
            StudentExamService._auto_expire_and_submit_attempt(db, attempt, commit=True)
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Deadline expired.")

        existing = db.query(AttemptAnswer).filter(
            AttemptAnswer.attempt_id == attempt.id,
            AttemptAnswer.quiz_question_id == question_id,
        ).first()

        if existing:
            existing.is_flagged_for_review = req.is_flagged_for_review
            existing.version += 1
            has_content = bool(existing.selected_option_ids or (existing.text_response and existing.text_response.strip()))
            if has_content and existing.is_flagged_for_review:
                existing.answer_status = "ANSWERED_AND_MARKED"
            elif has_content:
                existing.answer_status = "ANSWERED"
            elif existing.is_flagged_for_review:
                existing.answer_status = "MARKED_FOR_REVIEW"
            else:
                existing.answer_status = "NOT_ANSWERED"
        else:
            status_str = "MARKED_FOR_REVIEW" if req.is_flagged_for_review else "NOT_ANSWERED"
            new_ans = AttemptAnswer(
                attempt_id=attempt.id,
                quiz_question_id=question_id,
                is_flagged_for_review=req.is_flagged_for_review,
                answer_status=status_str,
                version=1,
                time_spent_seconds=0,
                answered_at=now,
            )
            db.add(new_ans)

        db.add(AttemptEvent(
            attempt_id=attempt.id,
            event_type="QUESTION_MARKED_REVIEW",
            event_metadata={"quiz_question_id": str(question_id), "is_flagged": req.is_flagged_for_review},
            actor_type="student",
            occurred_at=now,
        ))
        attempt.last_heartbeat_at = now
        db.commit()

        return ReviewFlagUpdateResponse(
            success=True,
            quiz_question_id=question_id,
            is_flagged_for_review=req.is_flagged_for_review,
            updated_at=now,
        )

    @staticmethod
    def get_attempt_progress(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
    ) -> StudentProgressResponse:
        """Calculates server-authoritative progress, answered statistics, and section requirements."""
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.sections).joinedload(QuizSection.questions),
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.quiz_questions),
            joinedload(ExaminationAttempt.answers),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt or attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        if attempt.is_immutable or attempt.status in ["submitted", "completed", "evaluated", "timed_out"]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This examination attempt has already been submitted and concluded. Review is unavailable."
            )

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        is_expired = now > deadline

        if is_expired and attempt.status == "in_progress":
            StudentExamService._auto_expire_and_submit_attempt(db, attempt, commit=True)

        quiz = attempt.quiz
        sections = sorted(quiz.sections, key=lambda s: s.section_order) if quiz.sections else []

        answered_map = {}
        flagged_map = {}
        for a in attempt.answers:
            has_ans = bool(a.selected_option_ids or (a.text_response and a.text_response.strip()))
            answered_map[a.quiz_question_id] = has_ans
            flagged_map[a.quiz_question_id] = a.is_flagged_for_review

        total_questions = len(quiz.quiz_questions)
        total_answered = sum(1 for is_ans in answered_map.values() if is_ans)
        total_marked = sum(1 for is_flag in flagged_map.values() if is_flag)
        total_unanswered = max(0, total_questions - total_answered)
        remaining = max(0, int((deadline - now).total_seconds())) if not is_expired else 0

        sections_prog = []
        if sections:
            for s in sections:
                sqs = s.questions or []
                stot = len(sqs)
                sans = sum(1 for q in sqs if answered_map.get(q.id))
                smark = sum(1 for q in sqs if flagged_map.get(q.id))
                sunans = max(0, stot - sans)
                is_sat = True
                if s.selection_rule == "all_compulsory":
                    is_sat = (sunans == 0)
                elif s.selection_rule == "answer_n_of_m" and s.required_question_count:
                    is_sat = (sans >= s.required_question_count)
                sections_prog.append({
                    "section_id": str(s.id),
                    "title": s.title,
                    "total": stot,
                    "answered": sans,
                    "unanswered": sunans,
                    "marked": smark,
                    "selection_rule": s.selection_rule,
                    "required_count": s.required_question_count,
                    "is_satisfied": is_sat,
                })

        return StudentProgressResponse(
            attempt_id=attempt.id,
            total_questions=total_questions,
            answered_count=total_answered,
            unanswered_count=total_unanswered,
            marked_for_review_count=total_marked,
            remaining_seconds=remaining,
            deadline_at=deadline,
            status=attempt.status,
            is_expired=is_expired,
            sections_progress=sections_prog,
        )

    @staticmethod
    def heartbeat(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
        req: StudentHeartbeatRequest,
    ) -> StudentHeartbeatResponse:
        """Heartbeat to track session liveness, sync timer, and detect expiry."""
        attempt = db.query(ExaminationAttempt).filter(ExaminationAttempt.id == attempt_id).first()
        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        if attempt.status == "in_progress" and now > deadline:
            StudentExamService._auto_expire_and_submit_attempt(db, attempt, commit=True)

        attempt.last_heartbeat_at = now
        db.commit()

        remaining = max(0, int((deadline - now).total_seconds())) if now <= deadline else 0
        return StudentHeartbeatResponse(
            server_time=now,
            remaining_seconds=remaining,
            deadline_at=deadline,
            status=attempt.status,
            is_active_session=True,
        )

    @staticmethod
    def record_attempt_event(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
        event_type: str,
        metadata: Optional[Dict[str, Any]] = None,
    ):
        """Records telemetry / proctoring events during the examination session."""
        attempt = db.query(ExaminationAttempt).filter(ExaminationAttempt.id == attempt_id).first()
        if not attempt or attempt.student_id != session_student_id:
            return

        event = AttemptEvent(
            attempt_id=attempt.id,
            event_type=event_type,
            event_metadata=metadata or {},
            occurred_at=datetime.now(timezone.utc),
        )
        db.add(event)
        db.commit()

    @staticmethod
    def get_attempt_review_summary(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
    ) -> StudentReviewSummaryResponse:
        """
        Computes section-wise completion, optional vs mandatory requirements,
        answered counts, and flagged review items prior to final submission.
        """
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.sections).joinedload(QuizSection.questions),
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.quiz_questions),
            joinedload(ExaminationAttempt.answers),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt or attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        if attempt.is_immutable or attempt.status in ["submitted", "completed", "evaluated", "timed_out"]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This examination attempt has already been submitted and concluded. Review is unavailable."
            )

        quiz = attempt.quiz
        sections = sorted(quiz.sections, key=lambda s: s.section_order) if quiz.sections else []
        all_qq = {qq.id: qq for qq in quiz.quiz_questions}

        answered_map = {}
        flagged_map = {}
        for a in attempt.answers:
            is_ans = bool(a.selected_option_ids or (a.text_response and a.text_response.strip()))
            answered_map[a.quiz_question_id] = is_ans
            flagged_map[a.quiz_question_id] = a.is_flagged_for_review

        total_questions = len(quiz.quiz_questions)
        total_answered = sum(1 for is_ans in answered_map.values() if is_ans)
        total_marked = sum(1 for is_flag in flagged_map.values() if is_flag)
        total_unanswered = max(0, total_questions - total_answered)

        sections_breakdown = []
        mandatory_unanswered = []

        if sections:
            for s in sections:
                s_questions = s.questions or []
                s_total = len(s_questions)
                s_answered = sum(1 for q in s_questions if answered_map.get(q.id))
                s_marked = sum(1 for q in s_questions if flagged_map.get(q.id))
                s_unanswered = max(0, s_total - s_answered)

                is_satisfied = True
                if s.selection_rule == "all_compulsory":
                    is_satisfied = (s_unanswered == 0)
                    for q in s_questions:
                        if not answered_map.get(q.id):
                            mandatory_unanswered.append({
                                "question_id": str(q.id),
                                "order": q.question_order,
                                "section_title": s.title,
                            })
                elif s.selection_rule == "answer_n_of_m" and s.required_question_count:
                    is_satisfied = (s_answered >= s.required_question_count)

                sections_breakdown.append({
                    "section_id": str(s.id),
                    "title": s.title,
                    "total": s_total,
                    "answered": s_answered,
                    "unanswered": s_unanswered,
                    "marked": s_marked,
                    "selection_rule": s.selection_rule,
                    "required_question_count": s.required_question_count,
                    "is_satisfied": is_satisfied,
                })
        else:
            for qq in quiz.quiz_questions:
                if qq.is_compulsory and not answered_map.get(qq.id):
                    mandatory_unanswered.append({
                        "question_id": str(qq.id),
                        "order": qq.question_order,
                        "section_title": "General",
                    })

        return StudentReviewSummaryResponse(
            total_questions=total_questions,
            answered_count=total_answered,
            unanswered_count=total_unanswered,
            marked_for_review_count=total_marked,
            sections=sections_breakdown,
            mandatory_unanswered=mandatory_unanswered,
            can_submit=True,
        )

    @staticmethod
    def submit_attempt(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
        req: Optional[StudentSubmitRequest] = None,
    ) -> StudentSubmitResponse:
        """
        Finalizes candidate submission:
        - Sets attempt status = 'submitted'
        - Increments participant attempt_count
        - Computes preliminary evaluation if automatic scoring is configured
        """
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.configuration),
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.quiz_questions),
            joinedload(ExaminationAttempt.answers),
            joinedload(ExaminationAttempt.student),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        # Idempotent response if already submitted
        if attempt.status == "submitted" or attempt.is_immutable:
            return StudentSubmitResponse(
                success=True,
                submitted_at=_ensure_utc(attempt.submitted_at) or datetime.now(timezone.utc),
                message="Examination has already been submitted.",
                status="submitted",
            )

        now = datetime.now(timezone.utc)
        deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
        if now > deadline:
            submission_reason = "TIME_EXPIRED"
            submission_source = "server_deadline"
        else:
            submission_reason = (req.submission_reason if req and req.submission_reason else "STUDENT_SUBMITTED")
            submission_source = "web_client"

        attempt.status = "submitted"
        attempt.submitted_at = now
        attempt.submission_reason = submission_reason
        attempt.submission_source = submission_source
        attempt.is_immutable = True

        # Update participant attempt count
        participant = db.query(QuizParticipant).filter(
            QuizParticipant.quiz_id == attempt.quiz_id,
            QuizParticipant.student_id == attempt.student_id,
        ).first()
        if participant:
            participant.attempt_count += 1

        # Authoritative scoring evaluation via Phase 15 Evaluation Engine
        EvaluationService.run_evaluation(db, attempt.id)

        db.add(AttemptEvent(
            attempt_id=attempt.id,
            event_type="SUBMISSION_COMPLETED",
            event_metadata={"reason": submission_reason, "source": submission_source},
            actor_type="student",
            occurred_at=now,
        ))

        db.commit()

        return StudentSubmitResponse(
            success=True,
            submitted_at=now,
            message="Your examination has been submitted successfully.",
            status="submitted",
        )

    @staticmethod
    def process_expired_attempts(db: Session) -> int:
        """
        Proactive worker / scheduler helper:
        Finds all active in_progress attempts whose deadline has passed and finalizes them safely.
        """
        now = datetime.now(timezone.utc)
        expired_attempts = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.configuration),
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.quiz_questions),
            joinedload(ExaminationAttempt.answers),
        ).filter(
            ExaminationAttempt.status == "in_progress",
            or_(
                ExaminationAttempt.deadline_at <= now,
                ExaminationAttempt.expires_at <= now,
            )
        ).all()

        count = 0
        for att in expired_attempts:
            StudentExamService._auto_expire_and_submit_attempt(db, att, commit=False)
            count += 1

        if count > 0:
            db.commit()
        return count

    @staticmethod
    def _build_result_response(quiz: Quiz, cfg: Optional[QuizConfiguration], attempt: ExaminationAttempt) -> StudentResultResponse:
        now = datetime.now(timezone.utc)
        policy = cfg.result_release_policy if cfg else "immediate"
        show_score_cfg = bool(cfg.show_score_immediately) if cfg else True
        res = attempt.result

        is_released = False
        message = "Results are not yet available for this examination."

        eval_ready = bool(res and res.evaluation_status in ["RESULT_READY", "APPROVED", "RESULT_PUBLISHED"])

        if not res:
            is_released = False
            message = "Your examination has been submitted. Evaluation is currently in progress."
        elif policy == "never":
            is_released = False
            message = "Examination submitted. Result viewing is not enabled for this session."
        elif res.is_published or res.evaluation_status == "RESULT_PUBLISHED":
            is_released = True
            message = "Official examination results have been published."
        elif not show_score_cfg:
            is_released = False
            message = "Examination submitted. Your score will be available once published by the administrator."
        elif policy == "immediate":
            if eval_ready:
                is_released = True
                message = "Examination evaluation completed."
            else:
                is_released = False
                message = "Your examination has been submitted. Some answers require manual grading; your final result will be available after evaluation."
        elif policy == "after_close":
            if cfg and cfg.end_time and now > _ensure_utc(cfg.end_time) and eval_ready:
                is_released = True
                message = "Examination window has closed. Results are now available."
            else:
                message = "Results will be published after the examination window closes."
        elif policy == "after_manual_eval":
            if eval_ready:
                is_released = True
                message = "Manual evaluation completed. Results are now available."
            else:
                message = "Results will be released after manual evaluation is completed."
        elif policy in ["after_admin_approval", "after_approval"]:
            if res.is_approved or res.evaluation_status in ["APPROVED", "RESULT_PUBLISHED"]:
                is_released = True
                message = "Results approved and released by the administrator."
            else:
                message = "Results will be released after administrator verification and approval."

        if not is_released or not res:
            return StudentResultResponse(
                is_released=False,
                message=message,
                quiz_title=quiz.title,
                student_name=attempt.student.full_name,
                student_identifier=attempt.student.profile.student_identifier if attempt.student.profile else None,
                submission_status=attempt.status,
            )

        return StudentResultResponse(
            is_released=True,
            message=message,
            quiz_title=quiz.title,
            student_name=attempt.student.full_name,
            student_identifier=attempt.student.profile.student_identifier if attempt.student.profile else None,
            score=float(res.score or 0.0),
            total_marks=float(quiz.total_marks or 100.0),
            percentage=float(res.percentage or 0.0),
            is_passed=bool(res.is_passed),
            submission_status=attempt.status,
            total_correct=res.total_correct,
            total_incorrect=res.total_incorrect,
            total_unanswered=res.total_unanswered,
            sections_breakdown=res.section_scores,
        )

    @staticmethod
    def get_attempt_result(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
    ) -> StudentResultResponse:
        """
        Retrieves result if permitted according to Phase 10 visibility settings.
        PROTECTION: Never exposes answer keys or explanations when restricted!
        """
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.configuration),
            joinedload(ExaminationAttempt.student).joinedload(Student.profile),
            joinedload(ExaminationAttempt.result),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        return StudentExamService._build_result_response(attempt.quiz, attempt.quiz.configuration, attempt)

    @staticmethod
    def _resolve_candidate_attempt_for_result(
        db: Session,
        token: str,
        registration_code: Optional[str] = None,
        email: Optional[str] = None,
        student_identifier: Optional[str] = None,
    ) -> ExaminationAttempt:
        if not registration_code and token and token.upper().startswith("REG-"):
            registration_code = token.upper()

        inv = _resolve_invitation_or_quiz(db, token, load_sections=False)
        if not inv or not inv.quiz:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invalid invitation token")

        quiz = inv.quiz

        # Resolve student candidate
        student: Optional[Student] = None
        if registration_code:
            code_clean = registration_code.strip().upper()
            pure_code = code_clean.replace("REG-", "").strip().lower()
            all_parts = (
                db.query(QuizParticipant)
                .options(joinedload(QuizParticipant.student).joinedload(Student.profile))
                .filter(QuizParticipant.quiz_id == quiz.id)
                .all()
            )
            for p in all_parts:
                p_hex = str(p.id).replace("-", "").lower()
                p_str = str(p.id).lower()
                expected_code = f"REG-{str(p.id)[:8].upper()}"
                if (
                    expected_code == code_clean
                    or str(p.id).upper() == code_clean
                    or p_str.startswith(pure_code)
                    or p_hex.startswith(pure_code)
                ):
                    student = p.student
                    break
        elif email:
            student = db.query(Student).filter(func.lower(Student.email) == email.strip().lower()).first()
        elif student_identifier:
            prof = db.query(StudentProfile).filter(StudentProfile.student_identifier == student_identifier.strip()).first()
            if prof:
                student = prof.student

        if not student:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Candidate record not found. Please provide a valid registration code."
            )

        # Locate completed or submitted attempt for this student
        attempt = (
            db.query(ExaminationAttempt)
            .options(
                joinedload(ExaminationAttempt.quiz).joinedload(Quiz.configuration),
                joinedload(ExaminationAttempt.quiz).joinedload(Quiz.subject),
                joinedload(ExaminationAttempt.student).joinedload(Student.profile),
                joinedload(ExaminationAttempt.result),
            )
            .filter(
                ExaminationAttempt.quiz_id == quiz.id,
                ExaminationAttempt.student_id == student.id,
            )
            .order_by(ExaminationAttempt.attempt_number.desc())
            .first()
        )

        if not attempt:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No examination attempt found for this candidate."
            )

        # Proactively evaluate scoring if attempt is concluded/submitted but has no result record yet
        if not attempt.result:
            try:
                EvaluationService.run_evaluation(db, attempt.id)
                db.commit()
                db.refresh(attempt)
            except Exception as eval_err:
                logger.warning(f"On-demand evaluation warning for attempt {attempt.id}: {eval_err}")

        return attempt

    @staticmethod
    def get_exam_result_by_candidate(
        db: Session,
        token: str,
        registration_code: Optional[str] = None,
        email: Optional[str] = None,
        student_identifier: Optional[str] = None,
    ) -> StudentResultResponse:
        """
        Retrieves the finalized examination result scorecard for a candidate identified
        by their registration code, roll number, or email without requiring an ephemeral in-exam JWT.
        """
        attempt = StudentExamService._resolve_candidate_attempt_for_result(
            db=db,
            token=token,
            registration_code=registration_code,
            email=email,
            student_identifier=student_identifier,
        )
        return StudentExamService._build_result_response(attempt.quiz, attempt.quiz.configuration, attempt)

    @staticmethod
    def _render_scorecard_pdf_bytes(
        quiz: Quiz,
        attempt: ExaminationAttempt,
        res_data: StudentResultResponse,
    ) -> Tuple[bytes, str]:
        """Generates an institutional A4 PDF Scorecard & Completion Certificate with QR verification."""
        from xml.sax.saxutils import escape
        from reportlab.lib.pagesizes import A4
        from reportlab.lib import colors
        from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image as RLImage
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT

        buf = BytesIO()
        doc = SimpleDocTemplate(
            buf,
            pagesize=A4,
            rightMargin=36,
            leftMargin=36,
            topMargin=32,
            bottomMargin=32,
        )
        styles = getSampleStyleSheet()

        cert_id = f"QV-CERT-{str(attempt.id)[:8].upper()}"
        issued_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        submitted_dt = _ensure_utc(attempt.submitted_at)
        submitted_str = submitted_dt.strftime("%Y-%m-%d %H:%M UTC") if submitted_dt else "Recorded"
        subject_name = quiz.subject.subject_name if getattr(quiz, "subject", None) else "General Assessment"
        passed = bool(res_data.is_passed)
        status_label = "PASSED & CERTIFIED" if passed else "COMPLETED"
        accent_hex = "#059669" if passed else "#0284c7"

        banner_title = ParagraphStyle(
            "CertBannerTitle",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=16,
            leading=20,
            textColor=colors.white,
        )
        banner_sub = ParagraphStyle(
            "CertBannerSub",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=9,
            leading=12,
            textColor=colors.HexColor("#cbd5e1"),
        )
        badge_style = ParagraphStyle(
            "CertBadge",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=9,
            leading=12,
            alignment=TA_RIGHT,
            textColor=colors.HexColor("#6ee7b7" if passed else "#7dd3fc"),
        )
        label_style = ParagraphStyle(
            "FieldLabel",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.5,
            leading=11,
            textColor=colors.HexColor("#64748b"),
        )
        value_style = ParagraphStyle(
            "FieldValue",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=10,
            leading=13,
            textColor=colors.HexColor("#0f172a"),
        )
        score_big_style = ParagraphStyle(
            "ScoreBig",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=24,
            leading=28,
            alignment=TA_CENTER,
            textColor=colors.HexColor("#0f172a"),
        )
        score_sub_style = ParagraphStyle(
            "ScoreSub",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=11,
            leading=15,
            alignment=TA_CENTER,
            textColor=colors.HexColor(accent_hex),
        )
        sec_hdr_style = ParagraphStyle(
            "SecHdr",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=10,
            leading=14,
            textColor=colors.HexColor("#0f172a"),
        )
        tbl_hdr_style = ParagraphStyle(
            "TblHdr",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8.5,
            leading=11,
            textColor=colors.white,
        )
        tbl_cell_style = ParagraphStyle(
            "TblCell",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=9,
            leading=12,
            textColor=colors.HexColor("#1e293b"),
        )
        foot_style = ParagraphStyle(
            "FootMeta",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=8,
            leading=11,
            textColor=colors.HexColor("#475569"),
        )

        story: List[Any] = []

        # 1. Header Banner
        banner_tbl = Table(
            [[
                [
                    Paragraph("QUIZVERSE", banner_title),
                    Paragraph("OFFICIAL EXAMINATION SCORECARD &amp; COMPLETION CERTIFICATE", banner_sub),
                ],
                Paragraph(f"{escape(status_label)}<br/>{escape(cert_id)}", badge_style),
            ]],
            colWidths=[350, 173],
        )
        banner_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#0f172a")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 16),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 16),
            ("LEFTPADDING", (0, 0), (-1, -1), 16),
            ("RIGHTPADDING", (0, 0), (-1, -1), 16),
            ("LINEBELOW", (0, 0), (-1, -1), 3, colors.HexColor(accent_hex)),
        ]))
        story.append(banner_tbl)
        story.append(Spacer(1, 16))

        # 2. Candidate & Examination Metadata
        meta_tbl = Table(
            [
                [
                    Paragraph("CANDIDATE NAME", label_style),
                    Paragraph("REGISTER / ID NUMBER", label_style),
                ],
                [
                    Paragraph(escape(res_data.student_name or "Candidate"), value_style),
                    Paragraph(escape(res_data.student_identifier or "Verified Candidate"), value_style),
                ],
                [
                    Paragraph("EXAMINATION TITLE", label_style),
                    Paragraph("SUBJECT / PROGRAMME", label_style),
                ],
                [
                    Paragraph(escape(res_data.quiz_title or quiz.title), value_style),
                    Paragraph(escape(subject_name), value_style),
                ],
                [
                    Paragraph("SUBMITTED TIMESTAMP", label_style),
                    Paragraph("CERTIFICATE REF &amp; ATTEMPT", label_style),
                ],
                [
                    Paragraph(escape(submitted_str), value_style),
                    Paragraph(escape(f"{cert_id} (Attempt #{attempt.attempt_number or 1})"), value_style),
                ],
            ],
            colWidths=[261, 262],
        )
        meta_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
            ("BOX", (0, 0), (-1, -1), 0.75, colors.HexColor("#cbd5e1")),
            ("LINEABOVE", (0, 2), (-1, 2), 0.5, colors.HexColor("#e2e8f0")),
            ("LINEABOVE", (0, 4), (-1, 4), 0.5, colors.HexColor("#e2e8f0")),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("LEFTPADDING", (0, 0), (-1, -1), 12),
            ("RIGHTPADDING", (0, 0), (-1, -1), 12),
        ]))
        story.append(meta_tbl)
        story.append(Spacer(1, 16))

        # 3. Highlighted Score & Accuracy Summary Card
        score_val = float(res_data.score or 0.0)
        total_val = float(res_data.total_marks or 100.0)
        pct_val = float(res_data.percentage or 0.0)
        outcome_text = "PASSED" if passed else "NEEDS IMPROVEMENT"

        score_box = Table(
            [
                [Paragraph("FINAL EVALUATION SCORE &amp; GRADE SUMMARY", ParagraphStyle("ScoreCap", parent=label_style, alignment=TA_CENTER))],
                [Paragraph(f"{score_val:.2f} / {total_val:.2f}", score_big_style)],
                [Paragraph(f"{pct_val:.2f}% &nbsp;&bull;&nbsp; {escape(outcome_text)}", score_sub_style)],
            ],
            colWidths=[523],
        )
        score_box.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f0fdf4" if passed else "#f8fafc")),
            ("BOX", (0, 0), (-1, -1), 1.25, colors.HexColor(accent_hex)),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.append(score_box)
        story.append(Spacer(1, 14))

        # 4. Objective Question Summary
        breakdown_tbl = Table(
            [
                [
                    Paragraph("Correct Answers", ParagraphStyle("BH1", parent=tbl_hdr_style, alignment=TA_CENTER)),
                    Paragraph("Incorrect Answers", ParagraphStyle("BH2", parent=tbl_hdr_style, alignment=TA_CENTER)),
                    Paragraph("Unanswered Questions", ParagraphStyle("BH3", parent=tbl_hdr_style, alignment=TA_CENTER)),
                ],
                [
                    Paragraph(str(res_data.total_correct if res_data.total_correct is not None else "-"), ParagraphStyle("BV1", parent=value_style, alignment=TA_CENTER, textColor=colors.HexColor("#059669"))),
                    Paragraph(str(res_data.total_incorrect if res_data.total_incorrect is not None else "-"), ParagraphStyle("BV2", parent=value_style, alignment=TA_CENTER, textColor=colors.HexColor("#e11d48"))),
                    Paragraph(str(res_data.total_unanswered if res_data.total_unanswered is not None else "-"), ParagraphStyle("BV3", parent=value_style, alignment=TA_CENTER, textColor=colors.HexColor("#475569"))),
                ],
            ],
            colWidths=[174, 174, 175],
        )
        breakdown_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
            ("BACKGROUND", (0, 1), (-1, 1), colors.white),
            ("GRID", (0, 0), (-1, -1), 0.6, colors.HexColor("#cbd5e1")),
            ("TOPPADDING", (0, 0), (-1, -1), 7),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ]))
        story.append(breakdown_tbl)

        # 5. Section-Wise Performance (if present)
        if res_data.sections_breakdown and isinstance(res_data.sections_breakdown, list):
            story.append(Spacer(1, 16))
            story.append(Paragraph("SECTION-WISE PERFORMANCE BREAKDOWN", sec_hdr_style))
            story.append(Spacer(1, 6))
            sec_rows = [[
                Paragraph("Section", tbl_hdr_style),
                Paragraph("Attempted", ParagraphStyle("SH2", parent=tbl_hdr_style, alignment=TA_CENTER)),
                Paragraph("Obtained Marks", ParagraphStyle("SH3", parent=tbl_hdr_style, alignment=TA_RIGHT)),
                Paragraph("Max Marks", ParagraphStyle("SH4", parent=tbl_hdr_style, alignment=TA_RIGHT)),
            ]]
            for sec in res_data.sections_breakdown:
                if not isinstance(sec, dict):
                    continue
                s_title = str(sec.get("title") or sec.get("section_title") or "Section")
                s_att = f"{sec.get('attempted_count', '-')}/{sec.get('questions_count', '-')}"
                s_obt = str(sec.get("obtained_marks", "0"))
                s_max = str(sec.get("max_marks", "0"))
                sec_rows.append([
                    Paragraph(escape(s_title), tbl_cell_style),
                    Paragraph(escape(s_att), ParagraphStyle("SC2", parent=tbl_cell_style, alignment=TA_CENTER)),
                    Paragraph(escape(s_obt), ParagraphStyle("SC3", parent=tbl_cell_style, alignment=TA_RIGHT)),
                    Paragraph(escape(s_max), ParagraphStyle("SC4", parent=tbl_cell_style, alignment=TA_RIGHT)),
                ])
            if len(sec_rows) > 1:
                sec_tbl = Table(sec_rows, colWidths=[253, 90, 90, 90], repeatRows=1)
                sec_tbl.setStyle(TableStyle([
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#334155")),
                    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#cbd5e1")),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                ]))
                story.append(sec_tbl)

        # 6. Cryptographic Attestation & QR Code Verification Footer
        story.append(Spacer(1, 22))
        digest = hashlib.sha256(
            f"{attempt.id}|{quiz.id}|{res_data.student_name}|{score_val:.2f}|{total_val:.2f}".encode("utf-8")
        ).hexdigest()[:16].upper()

        qr_flowable: Any = Paragraph("", foot_style)
        try:
            import qrcode
            qr_payload = (
                f"QUIZVERSE|{cert_id}|SIG:{digest}|CAND:{res_data.student_name or ''}|"
                f"EXAM:{res_data.quiz_title or quiz.title}|SCORE:{score_val:.2f}/{total_val:.2f} ({pct_val:.2f}%)"
            )
            qr_img = qrcode.make(qr_payload)
            qr_buf = BytesIO()
            qr_img.save(qr_buf, format="PNG")
            qr_buf.seek(0)
            qr_flowable = RLImage(qr_buf, width=64, height=64)
        except Exception:
            pass

        attest_text = (
            f"<b>Official Verification &amp; Completion Attestation</b><br/>"
            f"This scorecard and certificate was generated from published server evaluation records on "
            f"<b>{escape(issued_at)}</b>.<br/>"
            f"Certificate Ref: <b>{escape(cert_id)}</b> &nbsp;|&nbsp; Checksum: <b>{escape(digest)}</b>"
        )
        foot_tbl = Table(
            [[Paragraph(attest_text, foot_style), qr_flowable]],
            colWidths=[445, 78],
        )
        foot_tbl.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
            ("BOX", (0, 0), (-1, -1), 0.75, colors.HexColor("#cbd5e1")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("ALIGN", (1, 0), (1, 0), "CENTER"),
            ("TOPPADDING", (0, 0), (-1, -1), 8),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
            ("LEFTPADDING", (0, 0), (-1, -1), 10),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.append(foot_tbl)

        doc.build(story)
        safe_slug = re.sub(r"[^A-Za-z0-9._-]+", "-", (res_data.quiz_title or quiz.title or "examination")).strip("-").lower() or "examination"
        filename = f"quizverse-scorecard-{safe_slug[:40]}-{str(attempt.id)[:8].lower()}.pdf"
        return buf.getvalue(), filename

    @staticmethod
    def generate_attempt_scorecard_pdf(
        db: Session,
        attempt_id: uuid.UUID,
        session_student_id: uuid.UUID,
    ) -> Tuple[bytes, str]:
        attempt = db.query(ExaminationAttempt).options(
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.configuration),
            joinedload(ExaminationAttempt.quiz).joinedload(Quiz.subject),
            joinedload(ExaminationAttempt.student).joinedload(Student.profile),
            joinedload(ExaminationAttempt.result),
        ).filter(ExaminationAttempt.id == attempt_id).first()

        if not attempt:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
        if attempt.student_id != session_student_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

        res_data = StudentExamService._build_result_response(attempt.quiz, attempt.quiz.configuration, attempt)
        if not res_data.is_released:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=res_data.message)

        return StudentExamService._render_scorecard_pdf_bytes(attempt.quiz, attempt, res_data)

    @staticmethod
    def generate_public_scorecard_pdf(
        db: Session,
        token: str,
        registration_code: Optional[str] = None,
        email: Optional[str] = None,
        student_identifier: Optional[str] = None,
    ) -> Tuple[bytes, str]:
        attempt = StudentExamService._resolve_candidate_attempt_for_result(
            db=db,
            token=token,
            registration_code=registration_code,
            email=email,
            student_identifier=student_identifier,
        )
        res_data = StudentExamService._build_result_response(attempt.quiz, attempt.quiz.configuration, attempt)
        if not res_data.is_released:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=res_data.message)

        return StudentExamService._render_scorecard_pdf_bytes(attempt.quiz, attempt, res_data)
