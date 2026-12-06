"""
Async Non-Blocking Hot-Path Handlers (async def + asyncpg)
Moves the highest-frequency examination API endpoints off AnyIO's 40-thread pool onto
non-blocking asyncio + asyncpg queries when running against Supabase/PostgreSQL, while
seamlessly delegating to sync test sessions when `get_db` is overridden in pytest.
"""

from datetime import datetime, timezone
from decimal import Decimal
import json
from typing import Any, Dict, List, Optional, Union
import uuid

from fastapi import HTTPException, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, joinedload

from backend.app.core.logging import logger
from backend.app.core.redis import get_redis_client
from backend.app.models.examination import AttemptAnswer, AttemptEvent, ExaminationAttempt
from backend.app.models.monitoring import MediaDeviceStatusEvent, MediaParticipantSession, MonitoringAlert
from backend.app.models.proctoring import ProctoringEvent, ProctoringSession
from backend.app.models.quiz import QuizConfiguration, QuizQuestion
from backend.app.models.student import Student
from backend.app.schemas.monitoring import WebRTCSignalMessage, WebRTCSignalResponse
from backend.app.schemas.proctoring import ProctoringSessionResponse, ProctoringSignalBatchRequest
from backend.app.schemas.student_exam import (
    BatchAnswerSaveRequest,
    BatchAnswerSaveResponse,
    StudentHeartbeatRequest,
    StudentHeartbeatResponse,
    StudentSaveAnswerRequest,
    StudentSaveAnswerResponse,
)
from backend.app.services.exam_cache_service import get_cached_quiz_bundle
from backend.app.services.live_media_monitoring_service import _SIGNAL_TTL_SECONDS, LiveMediaMonitoringService
from backend.app.services.proctoring_service import AIProctoringService
from backend.app.services.student_exam_service import StudentExamService, _ensure_utc


async def heartbeat_hot(
    db: Union[AsyncSession, Session],
    attempt_id: uuid.UUID,
    session_student_id: uuid.UUID,
    req: StudentHeartbeatRequest,
) -> StudentHeartbeatResponse:
    """Async asyncpg implementation of `heartbeat` with sync fallback for test overrides."""
    if not isinstance(db, AsyncSession):
        return await run_in_threadpool(StudentExamService.heartbeat, db, attempt_id, session_student_id, req)

    res = await db.execute(select(ExaminationAttempt).where(ExaminationAttempt.id == attempt_id))
    attempt = res.scalar_one_or_none()
    if not attempt:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
    if attempt.student_id != session_student_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    now = datetime.now(timezone.utc)
    deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)

    if attempt.status == "in_progress" and deadline and now > deadline:
        attempt.status = "timed_out"
        attempt.submitted_at = deadline

    attempt.last_heartbeat_at = now
    await db.commit()

    remaining = max(0, int((deadline - now).total_seconds())) if (deadline and now <= deadline) else 0
    return StudentHeartbeatResponse(
        server_time=now,
        remaining_seconds=remaining,
        deadline_at=deadline,
        status=attempt.status,
        is_active_session=True,
    )


async def _load_quiz_validation_maps_async(
    db: AsyncSession,
    quiz_id: uuid.UUID,
) -> tuple[Dict[uuid.UUID, Dict[str, Any]], bool]:
    """
    Resolve question validation map `{question_id: {options_set, source_question_id}}` and
    `allow_answer_change` flag, preferring Redis cache before falling back to async SQL.
    """
    from backend.app.core.redis import cache_get

    cached = cache_get(f"quiz:bundle:{quiz_id}")
    if isinstance(cached, dict) and "questions" in cached:
        q_map: Dict[uuid.UUID, Dict[str, Any]] = {}
        for q in cached.get("questions") or []:
            try:
                qid = uuid.UUID(str(q["id"]))
                valid_opts = {str(o.get("id")) for o in (q.get("options") or []) if o.get("id")}
                q_map[qid] = {"valid_opts": valid_opts, "source_question_id": None}
            except Exception:
                continue
        cfg_dict = cached.get("cfg") or {}
        allow_change = bool(cfg_dict.get("allow_answer_change", True))
        return q_map, allow_change

    cfg_res = await db.execute(select(QuizConfiguration).where(QuizConfiguration.quiz_id == quiz_id))
    cfg = cfg_res.scalar_one_or_none()
    allow_change = bool(cfg.allow_answer_change) if cfg else True

    qq_res = await db.execute(select(QuizQuestion).where(QuizQuestion.quiz_id == quiz_id))
    q_map = {}
    for qq in qq_res.scalars().all():
        snap = qq.question_snapshot or {}
        valid_opts = {
            str(opt.get("id") or opt.get("option_id"))
            for opt in (snap.get("options") or [])
            if (opt.get("id") or opt.get("option_id"))
        }
        q_map[qq.id] = {"valid_opts": valid_opts, "source_question_id": qq.question_id}
    return q_map, allow_change


def _compute_answer_status(has_content: bool, is_flagged: bool) -> str:
    if has_content and is_flagged:
        return "ANSWERED_AND_MARKED"
    if has_content:
        return "ANSWERED"
    if is_flagged:
        return "MARKED_FOR_REVIEW"
    return "NOT_ANSWERED"


async def _apply_answer_op_async(
    db: AsyncSession,
    attempt: ExaminationAttempt,
    req: StudentSaveAnswerRequest,
    q_map: Dict[uuid.UUID, Dict[str, Any]],
    allow_answer_change: bool,
    existing_by_qid: Dict[uuid.UUID, AttemptAnswer],
    now: datetime,
) -> StudentSaveAnswerResponse:
    q_meta = q_map.get(req.quiz_question_id)
    if not q_meta:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Question does not belong to this examination.",
        )

    valid_opts = q_meta["valid_opts"]
    if req.selected_option_ids:
        for opt_id in req.selected_option_ids:
            if valid_opts and str(opt_id) not in valid_opts:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid option selection '{opt_id}' for question.",
                )

    if req.text_response and len(req.text_response) > 5000:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Text response exceeds maximum character limit.",
        )

    existing = existing_by_qid.get(req.quiz_question_id)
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

    if existing and req.version is not None and req.version < existing.version:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Conflict: Client answer version ({req.version}) is older than server version ({existing.version}).",
        )

    if existing and not allow_answer_change:
        has_prev = bool(existing.selected_option_ids or (existing.text_response and existing.text_response.strip()))
        if has_prev:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Answer modification is restricted for this examination.",
            )

    if existing:
        if req.selected_option_ids is not None or req.text_response is not None:
            existing.selected_option_ids = req.selected_option_ids
            existing.text_response = req.text_response
        if req.is_flagged_for_review is not None:
            existing.is_flagged_for_review = req.is_flagged_for_review
        existing.version += 1
        existing.idempotency_key = req.idempotency_key
        existing.client_timestamp = req.client_timestamp
        existing.time_spent_seconds = (existing.time_spent_seconds or 0) + (req.time_spent_seconds or 0)
        existing.answered_at = now
        has_content = bool(existing.selected_option_ids or (existing.text_response and existing.text_response.strip()))
        existing.answer_status = _compute_answer_status(has_content, existing.is_flagged_for_review)

        db.add(
            AttemptEvent(
                attempt_id=attempt.id,
                event_type="ANSWER_UPDATED",
                event_metadata={"quiz_question_id": str(req.quiz_question_id), "version": existing.version},
                actor_type="student",
                occurred_at=now,
            )
        )
        target = existing
    else:
        has_content = bool(req.selected_option_ids or (req.text_response and req.text_response.strip()))
        flag = req.is_flagged_for_review if req.is_flagged_for_review is not None else False
        target = AttemptAnswer(
            id=uuid.uuid4(),
            attempt_id=attempt.id,
            quiz_question_id=req.quiz_question_id,
            selected_option_ids=req.selected_option_ids,
            text_response=req.text_response,
            is_flagged_for_review=flag,
            version=1,
            idempotency_key=req.idempotency_key,
            answer_status=_compute_answer_status(has_content, flag),
            client_timestamp=req.client_timestamp,
            source_question_id=q_meta["source_question_id"],
            time_spent_seconds=req.time_spent_seconds,
            answered_at=now,
        )
        db.add(target)
        existing_by_qid[req.quiz_question_id] = target
        db.add(
            AttemptEvent(
                attempt_id=attempt.id,
                event_type="ANSWER_SAVED",
                event_metadata={"quiz_question_id": str(req.quiz_question_id), "version": 1},
                actor_type="student",
                occurred_at=now,
            )
        )

    return StudentSaveAnswerResponse(
        success=True,
        quiz_question_id=req.quiz_question_id,
        saved_at=now,
        is_answered=bool(target.selected_option_ids or (target.text_response and target.text_response.strip())),
        is_flagged_for_review=target.is_flagged_for_review,
        answer_id=target.id,
        version=target.version,
        answer_status=target.answer_status,
    )


async def _validate_attempt_writable_async(
    db: AsyncSession,
    attempt_id: uuid.UUID,
    session_student_id: uuid.UUID,
    now: datetime,
) -> ExaminationAttempt:
    res = await db.execute(select(ExaminationAttempt).where(ExaminationAttempt.id == attempt_id))
    attempt = res.scalar_one_or_none()
    if not attempt:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attempt not found")
    if attempt.student_id != session_student_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    if attempt.is_immutable or attempt.status == "submitted":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Examination attempt is finalized and immutable. Answers cannot be modified.",
        )
    deadline = _ensure_utc(attempt.deadline_at or attempt.expires_at)
    if attempt.status != "in_progress" or (deadline and now > deadline):
        attempt.status = "timed_out"
        attempt.submitted_at = deadline or now
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Examination attempt is no longer active or time has expired",
        )
    return attempt


async def save_attempt_answer_hot(
    db: Union[AsyncSession, Session],
    attempt_id: uuid.UUID,
    session_student_id: uuid.UUID,
    req: StudentSaveAnswerRequest,
) -> StudentSaveAnswerResponse:
    """Async asyncpg implementation of `save_attempt_answer`."""
    if not isinstance(db, AsyncSession):
        return await run_in_threadpool(StudentExamService.save_attempt_answer, db, attempt_id, session_student_id, req)

    now = datetime.now(timezone.utc)
    attempt = await _validate_attempt_writable_async(db, attempt_id, session_student_id, now)
    q_map, allow_change = await _load_quiz_validation_maps_async(db, attempt.quiz_id)

    ans_res = await db.execute(
        select(AttemptAnswer).where(
            AttemptAnswer.attempt_id == attempt.id,
            AttemptAnswer.quiz_question_id == req.quiz_question_id,
        )
    )
    existing = ans_res.scalar_one_or_none()
    existing_by_qid = {req.quiz_question_id: existing} if existing else {}

    resp = await _apply_answer_op_async(db, attempt, req, q_map, allow_change, existing_by_qid, now)
    attempt.last_heartbeat_at = now
    await db.commit()
    return resp


async def batch_save_attempt_answers_hot(
    db: Union[AsyncSession, Session],
    attempt_id: uuid.UUID,
    session_student_id: uuid.UUID,
    req: BatchAnswerSaveRequest,
) -> BatchAnswerSaveResponse:
    """Async asyncpg batch answer save executing all operations in ONE transaction."""
    if not isinstance(db, AsyncSession):
        return await run_in_threadpool(StudentExamService.batch_save_attempt_answers, db, attempt_id, session_student_id, req)

    now = datetime.now(timezone.utc)
    attempt = await _validate_attempt_writable_async(db, attempt_id, session_student_id, now)
    q_map, allow_change = await _load_quiz_validation_maps_async(db, attempt.quiz_id)

    q_ids = [op.quiz_question_id for op in req.operations]
    existing_by_qid: Dict[uuid.UUID, AttemptAnswer] = {}
    if q_ids:
        ans_res = await db.execute(
            select(AttemptAnswer).where(
                AttemptAnswer.attempt_id == attempt.id,
                AttemptAnswer.quiz_question_id.in_(q_ids),
            )
        )
        for a in ans_res.scalars().all():
            existing_by_qid[a.quiz_question_id] = a

    saved_list: List[StudentSaveAnswerResponse] = []
    for op in req.operations:
        res_item = await _apply_answer_op_async(db, attempt, op, q_map, allow_change, existing_by_qid, now)
        saved_list.append(res_item)

    attempt.last_heartbeat_at = now
    await db.commit()

    return BatchAnswerSaveResponse(
        success=True,
        total_processed=len(saved_list),
        saved_answers=saved_list,
        server_time=now,
    )


async def exchange_webrtc_signals_hot(
    db: Union[AsyncSession, Session],
    session_token: str,
    incoming_signals: List[WebRTCSignalMessage],
) -> WebRTCSignalResponse:
    """Async asyncpg + Redis implementation of `exchange_webrtc_signals`."""
    if not isinstance(db, AsyncSession):
        return await run_in_threadpool(
            LiveMediaMonitoringService.exchange_webrtc_signals, db, session_token, incoming_signals
        )

    sess_res = await db.execute(
        select(MediaParticipantSession).where(
            MediaParticipantSession.session_token == session_token,
            MediaParticipantSession.is_active == True,
        )
    )
    session = sess_res.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired media session token.")

    now = datetime.now(timezone.utc)
    hb = _ensure_utc(session.last_heartbeat_at)
    if not hb or (now - hb).total_seconds() >= 8 or incoming_signals:
        session.last_heartbeat_at = now

    sender_peer_id = session.peer_id
    redis_client = get_redis_client()
    delivered_count = 0

    if incoming_signals:
        peers_res = await db.execute(
            select(MediaParticipantSession).where(
                MediaParticipantSession.room_id == session.room_id,
                MediaParticipantSession.is_active == True,
                MediaParticipantSession.peer_id != sender_peer_id,
            )
        )
        peer_sessions = {p.peer_id: p for p in peers_res.scalars().all() if p.peer_id}

        for sig in incoming_signals:
            sig_dict = sig.model_dump()
            sig_dict["sender_peer_id"] = sender_peer_id
            target = sig.target_peer_id
            targets = (
                [peer_sessions[target]]
                if (target and target in peer_sessions)
                else ([] if target else list(peer_sessions.values()))
            )
            for target_sess in targets:
                pushed_redis = False
                if redis_client is not None:
                    try:
                        rkey = f"qv:webrtc:sig:{target_sess.id}"
                        pipe = redis_client.pipeline()
                        pipe.rpush(rkey, json.dumps(sig_dict))
                        pipe.ltrim(rkey, -100, -1)
                        pipe.expire(rkey, _SIGNAL_TTL_SECONDS)
                        pipe.execute()
                        pushed_redis = True
                    except Exception as e:
                        logger.debug(f"Async WebRTC Redis push fallback: {e}")

                if not pushed_redis:
                    db.add(
                        MediaDeviceStatusEvent(
                            session_id=target_sess.id,
                            quiz_id=session.quiz_id,
                            attempt_id=target_sess.attempt_id,
                            event_type="WEBRTC_SIGNAL",
                            new_status="PENDING",
                            details=sig_dict,
                            severity="info",
                        )
                    )
                delivered_count += 1

    pending_models: List[WebRTCSignalMessage] = []
    if redis_client is not None:
        try:
            rkey = f"qv:webrtc:sig:{session.id}"
            pipe = redis_client.pipeline()
            pipe.lrange(rkey, 0, 99)
            pipe.ltrim(rkey, 100, -1)
            raw_items, _ = pipe.execute()
            for raw in raw_items or []:
                try:
                    data = json.loads(raw.decode("utf-8") if isinstance(raw, bytes) else raw)
                    if isinstance(data, dict):
                        pending_models.append(WebRTCSignalMessage(**data))
                except Exception:
                    continue
        except Exception as e:
            logger.debug(f"Async WebRTC Redis drain fallback: {e}")

    pending_rows_res = await db.execute(
        select(MediaDeviceStatusEvent)
        .where(
            MediaDeviceStatusEvent.session_id == session.id,
            MediaDeviceStatusEvent.event_type == "WEBRTC_SIGNAL",
            MediaDeviceStatusEvent.new_status == "PENDING",
        )
        .order_by(MediaDeviceStatusEvent.occurred_at.asc())
        .limit(100)
    )
    for row in pending_rows_res.scalars().all():
        if isinstance(row.details, dict):
            try:
                pending_models.append(WebRTCSignalMessage(**row.details))
            except Exception:
                pass
        row.new_status = "DELIVERED"

    await db.commit()
    return WebRTCSignalResponse(success=True, delivered_count=delivered_count, signals=pending_models)


async def record_proctoring_signal_batch_hot(
    db: Union[AsyncSession, Session],
    session_id: uuid.UUID,
    req: ProctoringSignalBatchRequest,
) -> ProctoringSessionResponse:
    """Async asyncpg implementation of `AIProctoringService.record_signal_batch`."""
    if not isinstance(db, AsyncSession):
        return await run_in_threadpool(AIProctoringService.record_signal_batch, db, session_id, req)

    sess_res = await db.execute(select(ProctoringSession).where(ProctoringSession.id == session_id))
    session = sess_res.scalar_one_or_none()
    if not session:
        raise HTTPException(status_code=404, detail="Proctoring session not found")

    now = datetime.now(timezone.utc)
    session.last_heartbeat_at = now
    if req.face_presence_state:
        session.face_presence_state = req.face_presence_state
    if req.head_position_state:
        session.head_position_state = req.head_position_state
    if req.multiple_faces_detected is not None:
        session.multiple_faces_detected = req.multiple_faces_detected
    if req.audio_level_state:
        session.audio_level_state = req.audio_level_state
    if req.lighting_condition:
        session.lighting_condition = req.lighting_condition

    new_event_count = 0
    for sig in req.signals:
        ev = ProctoringEvent(
            id=uuid.uuid4(),
            session_id=session.id,
            attempt_id=session.attempt_id,
            quiz_id=session.quiz_id,
            student_id=session.student_id,
            event_type=sig.event_type.upper(),
            severity=(sig.severity or "LOW").upper(),
            confidence_score=Decimal(str(round(sig.confidence_score or 0.85, 3))),
            duration_seconds=sig.duration_seconds or 0,
            details=sig.details or {},
            occurred_at=_ensure_utc(sig.occurred_at) or now,
            created_at=now,
        )
        db.add(ev)
        new_event_count += 1

        if ev.event_type in ["FACE_ABSENT", "FACE_TEMPORARILY_ABSENT", "FACE_OUT_OF_BOUNDS"]:
            session.total_face_absent_count += 1
        elif ev.event_type in ["MULTIPLE_FACES", "MULTIPLE_PERSONS_DETECTED"]:
            session.total_multiple_face_count += 1
        elif ev.event_type in ["HEAD_POSE_ANOMALY", "HEAD_TURNED_AWAY", "SIGNIFICANT_HEAD_MOVEMENT"]:
            session.total_head_movement_count += 1
        elif ev.event_type in ["AUDIO_ELEVATED", "SPEECH_DETECTED", "AUDIO_ANOMALY"]:
            session.total_audio_anomaly_count += 1

    session.total_proctoring_events += new_event_count

    att_events_res = await db.execute(select(AttemptEvent).where(AttemptEvent.attempt_id == session.attempt_id))
    AIProctoringService._apply_risk_score_from_events(session, list(att_events_res.scalars().all()))

    if session.ai_risk_level in ["HIGH", "CRITICAL"] and session.review_status == "NOT_REQUIRED":
        session.review_status = "PENDING"
        alert_res = await db.execute(
            select(MonitoringAlert).where(
                MonitoringAlert.quiz_id == session.quiz_id,
                MonitoringAlert.student_id == session.student_id,
                MonitoringAlert.alert_type == "PROCTORING_RISK_SPIKE",
                MonitoringAlert.is_resolved == False,
            )
        )
        if not alert_res.scalar_one_or_none():
            db.add(
                MonitoringAlert(
                    id=uuid.uuid4(),
                    quiz_id=session.quiz_id,
                    student_id=session.student_id,
                    attempt_id=session.attempt_id,
                    alert_type="PROCTORING_RISK_SPIKE",
                    priority="HIGH" if session.ai_risk_level == "HIGH" else "CRITICAL",
                    title=f"AI Proctoring Review: {session.ai_classification}",
                    details={
                        "risk_score": float(session.ai_risk_score),
                        "risk_level": session.ai_risk_level,
                        "classification": session.ai_classification,
                        "risk_factors": session.risk_factors or [],
                    },
                )
            )

    await db.commit()
    await db.refresh(session)

    stud_res = await db.execute(
        select(Student).options(joinedload(Student.profile)).where(Student.id == session.student_id)
    )
    student = stud_res.scalar_one_or_none()
    reg_num = getattr(student, "register_number", None)
    if not reg_num and student and student.profile:
        reg_num = getattr(student.profile, "student_identifier", getattr(student.profile, "register_number", None))

    return ProctoringSessionResponse(
        id=session.id,
        attempt_id=session.attempt_id,
        quiz_id=session.quiz_id,
        student_id=session.student_id,
        student_name=student.full_name if student else "Candidate",
        register_number=reg_num,
        status=session.status,
        camera_status=session.camera_status,
        microphone_status=session.microphone_status,
        lighting_condition=session.lighting_condition,
        is_accommodated_exempt=session.is_accommodated_exempt,
        face_presence_state=session.face_presence_state,
        head_position_state=session.head_position_state,
        multiple_faces_detected=session.multiple_faces_detected,
        audio_level_state=session.audio_level_state,
        total_face_absent_count=session.total_face_absent_count,
        total_multiple_face_count=session.total_multiple_face_count,
        total_head_movement_count=session.total_head_movement_count,
        total_audio_anomaly_count=session.total_audio_anomaly_count,
        total_proctoring_events=session.total_proctoring_events,
        ai_risk_score=float(session.ai_risk_score or 0.0),
        ai_risk_level=session.ai_risk_level,
        ai_classification=session.ai_classification,
        ai_confidence=float(session.ai_confidence or 0.90),
        risk_factors=session.risk_factors or [],
        review_status=session.review_status,
        reviewer_decision=session.reviewer_decision,
        reviewer_notes=session.reviewer_notes,
        reviewed_at=_ensure_utc(session.reviewed_at),
        recording_consent_given=session.recording_consent_given,
        started_at=_ensure_utc(session.started_at),
        last_heartbeat_at=_ensure_utc(session.last_heartbeat_at),
    )
