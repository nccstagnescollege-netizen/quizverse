import uuid
import json
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any
from collections import defaultdict
import logging

from fastapi import HTTPException, status
from sqlalchemy.orm import Session
from sqlalchemy import func, or_

from backend.app.models.monitoring import (
    MediaExaminationRoom,
    MediaParticipantSession,
    MediaDeviceStatusEvent,
    StudentMonitoringConsent,
    ExaminationIncident,
    InvigilatorActivityLog,
    ExaminationAnnouncement,
)
from backend.app.models.examination import ExaminationAttempt
from backend.app.models.proctoring import ProctoringSession
from backend.app.models.quiz import Quiz
from backend.app.models.student import Student
from backend.app.models.auth_rbac import Admin
from backend.app.schemas.monitoring import (
    WebRTCSignalMessage,
    WebRTCSignalResponse,
    MediaFeedResponse,
    MediaParticipantSessionItem,
    TwoWayCommunicationResponse,
)
from backend.app.services.monitoring_service import LiveMonitoringService
from backend.app.core.redis import get_redis_client

logger = logging.getLogger("quizverse.live_media")

# Fast in-memory WebRTC signaling buffer: room_id -> peer_id -> [WebRTCSignalMessage]
# Bounded to 50 items per peer to prevent unbounded memory growth
_SIGNAL_BUFFER: Dict[str, Dict[str, List[Dict[str, Any]]]] = defaultdict(lambda: defaultdict(list))
_SIGNAL_TTL_SECONDS = 300


def _push_webrtc_signal(
    db: Session,
    quiz_id: uuid.UUID,
    target_session: MediaParticipantSession,
    sig_dict: Dict[str, Any],
) -> None:
    """Queue a WebRTC signal in Upstash Redis when configured, falling back to PostgreSQL."""
    redis_client = get_redis_client()
    if redis_client is not None:
        try:
            rkey = f"qv:webrtc:sig:{target_session.id}"
            pipe = redis_client.pipeline()
            pipe.rpush(rkey, json.dumps(sig_dict))
            pipe.ltrim(rkey, -100, -1)
            pipe.expire(rkey, _SIGNAL_TTL_SECONDS)
            pipe.execute()
            return
        except Exception as e:
            logger.debug(f"Redis signal push fallback to DB: {e}")

    db.add(
        MediaDeviceStatusEvent(
            session_id=target_session.id,
            quiz_id=quiz_id,
            attempt_id=target_session.attempt_id,
            event_type="WEBRTC_SIGNAL",
            new_status="PENDING",
            details=sig_dict,
            severity="info",
        )
    )


def _drain_webrtc_signals(db: Session, session: MediaParticipantSession) -> List[WebRTCSignalMessage]:
    """Drain queued WebRTC signals from Redis (if available) plus any pending DB fallback rows."""
    pending_models: List[WebRTCSignalMessage] = []

    redis_client = get_redis_client()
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
            logger.debug(f"Redis signal drain fallback to DB: {e}")

    pending_rows = (
        db.query(MediaDeviceStatusEvent)
        .filter(
            MediaDeviceStatusEvent.session_id == session.id,
            MediaDeviceStatusEvent.event_type == "WEBRTC_SIGNAL",
            MediaDeviceStatusEvent.new_status == "PENDING",
        )
        .order_by(MediaDeviceStatusEvent.created_at.asc())
        .limit(100)
        .all()
    )
    for row in pending_rows:
        if isinstance(row.details, dict):
            pending_models.append(WebRTCSignalMessage(**row.details))
        db.delete(row)

    return pending_models


class LiveMediaMonitoringService:

    @staticmethod
    def get_or_create_media_room(
        db: Session,
        quiz_id: uuid.UUID,
        admin: Optional[Admin] = None,
    ) -> MediaExaminationRoom:
        """
        Retrieves or initializes the media examination room for the given quiz.
        Enforces RBAC scoping if an admin is provided.
        """
        quiz = db.query(Quiz).filter(Quiz.id == quiz_id).first()
        if not quiz:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Examination with ID {quiz_id} not found."
            )

        if admin:
            # Scoped check
            LiveMonitoringService.check_monitoring_access(db, admin, quiz_id)

        room = db.query(MediaExaminationRoom).filter(MediaExaminationRoom.quiz_id == quiz_id).first()
        if not room:
            room = MediaExaminationRoom(
                quiz_id=quiz_id,
                is_active=True,
                audio_broadcast_allowed=False,
                recording_enabled=False,  # strictly false by default
                recording_policy_disclosed=True,
                max_participants=100,
            )
            db.add(room)
            db.commit()
            db.refresh(room)

        return room

    @staticmethod
    def initialize_media_session(
        db: Session,
        quiz_id: uuid.UUID,
        peer_id: str,
        role: str = "student",
        candidate_id: Optional[uuid.UUID] = None,
        admin_id: Optional[uuid.UUID] = None,
        attempt_id: Optional[uuid.UUID] = None,
        device_info: Optional[Dict[str, Any]] = None,
        camera_status: str = "Connected",
        microphone_status: str = "Connected",
    ) -> Dict[str, Any]:
        """
        Initializes an authenticated WebRTC media session for a student or invigilator.
        """
        room = LiveMediaMonitoringService.get_or_create_media_room(db, quiz_id)

        # Deactivate duplicate active sessions for the same candidate (single active student card per room),
        # while scoping admin/invigilator sessions by peer_id so multiple open monitor tabs don't 401 each other.
        query = db.query(MediaParticipantSession).filter(
            MediaParticipantSession.room_id == room.id,
            MediaParticipantSession.is_active == True,
        )
        if candidate_id:
            query = query.filter(MediaParticipantSession.candidate_id == candidate_id)
        elif admin_id:
            query = query.filter(
                MediaParticipantSession.admin_id == admin_id,
                MediaParticipantSession.peer_id == peer_id,
            )
        else:
            query = query.filter(MediaParticipantSession.peer_id == peer_id)
        
        existing = query.all()
        for sess in existing:
            sess.is_active = False

        session_token = uuid.uuid4().hex

        stream_status = "LIVE" if (role != "student" or camera_status == "Connected" or microphone_status == "Connected") else "ONLINE"

        new_session = MediaParticipantSession(
            room_id=room.id,
            quiz_id=quiz_id,
            candidate_id=candidate_id,
            admin_id=admin_id,
            attempt_id=attempt_id,
            session_token=session_token,
            peer_id=peer_id,
            role=role,
            camera_status=camera_status,
            microphone_status=microphone_status,
            stream_status=stream_status,
            audio_level="no_input",
            network_quality="GOOD",
            device_info=device_info,
            is_active=True,
            is_pinned=False,
            is_audio_listened=False,
            last_heartbeat_at=datetime.now(timezone.utc),
        )
        db.add(new_session)

        # Keep ProctoringSession hardware telemetry aligned if an active session exists
        if role in ("student", "candidate") and (attempt_id or candidate_id):
            proct_q = db.query(ProctoringSession).filter(ProctoringSession.quiz_id == quiz_id)
            if attempt_id:
                proct_q = proct_q.filter(ProctoringSession.attempt_id == attempt_id)
            else:
                proct_q = proct_q.filter(ProctoringSession.student_id == candidate_id)
            proct_sess = proct_q.first()
            if proct_sess:
                proct_sess.camera_status = "granted" if camera_status == "Connected" else camera_status.lower()
                proct_sess.microphone_status = "granted" if microphone_status == "Connected" else microphone_status.lower()
                proct_sess.last_heartbeat_at = datetime.now(timezone.utc)

        db.flush()

        # Store outgoing signals as append-only MediaDeviceStatusEvent rows ("WEBRTC_SIGNAL")
        # to eliminate JSON read-modify-write overwrite races across concurrent signal polls.
        # Ignore stale invigilator tabs without a heartbeat in the last 90s so mobile
        # candidates don't negotiate extra WebRTC offers/relays with closed tabs.
        invig_fresh_cutoff = datetime.now(timezone.utc) - timedelta(seconds=90)
        other_active_sessions = (
            db.query(MediaParticipantSession)
            .filter(
                MediaParticipantSession.room_id == room.id,
                MediaParticipantSession.is_active == True,
                MediaParticipantSession.peer_id != peer_id,
            )
            .all()
        )
        join_signal = {
            "type": "join",
            "sender_peer_id": peer_id,
            "target_peer_id": None,
            "metadata": {
                "role": role,
                "candidate_id": str(candidate_id) if candidate_id else None,
                "camera_status": camera_status,
                "microphone_status": microphone_status,
            }
        }
        seen_peers = set()
        for other in other_active_sessions:
            if not other.peer_id or other.peer_id in seen_peers:
                continue
            if other.role in ("invigilator", "admin") and other.last_heartbeat_at:
                hb = other.last_heartbeat_at
                if hb.tzinfo is None:
                    hb = hb.replace(tzinfo=timezone.utc)
                if hb < invig_fresh_cutoff:
                    continue
            seen_peers.add(other.peer_id)
            _push_webrtc_signal(db, room.quiz_id, other, join_signal)

            if role in ("student", "candidate") and other.role in ("invigilator", "admin"):
                _push_webrtc_signal(
                    db,
                    room.quiz_id,
                    new_session,
                    {
                        "type": "join",
                        "sender_peer_id": other.peer_id,
                        "target_peer_id": peer_id,
                        "metadata": {"role": "invigilator"},
                    },
                )

        db.commit()
        db.refresh(new_session)

        return {
            "room_id": room.id,
            "session_id": new_session.id,
            "session_token": session_token,
            "peer_id": peer_id,
            "recording_enabled": room.recording_enabled,
            "audio_broadcast_allowed": room.audio_broadcast_allowed,
        }

    @staticmethod
    def exchange_webrtc_signals(
        db: Session,
        session_token: str,
        incoming_signals: List[WebRTCSignalMessage],
    ) -> WebRTCSignalResponse:
        """
        Exchanges SDP offers, answers, and ICE candidates between candidate and invigilator peers.
        Also returns any signals buffered for this peer.
        """
        session = db.query(MediaParticipantSession).filter(
            MediaParticipantSession.session_token == session_token,
            MediaParticipantSession.is_active == True,
        ).first()

        if not session:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired media session token."
            )

        now = datetime.now(timezone.utc)
        hb = session.last_heartbeat_at
        if hb and hb.tzinfo is None:
            hb = hb.replace(tzinfo=timezone.utc)
        # Throttle frequent heartbeat column updates during rapid ICE handshakes
        if not hb or (now - hb).total_seconds() >= 8 or incoming_signals:
            session.last_heartbeat_at = now
        sender_peer_id = session.peer_id

        delivered_count = 0
        if incoming_signals:
            active_others = (
                db.query(MediaParticipantSession)
                .filter(
                    MediaParticipantSession.room_id == session.room_id,
                    MediaParticipantSession.is_active == True,
                    MediaParticipantSession.peer_id != sender_peer_id,
                )
                .all()
            )
            peer_sessions: Dict[str, MediaParticipantSession] = {
                p.peer_id: p for p in active_others if p.peer_id
            }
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
                    _push_webrtc_signal(db, session.quiz_id, target_sess, sig_dict)
                    delivered_count += 1

        pending_models = _drain_webrtc_signals(db, session)
        db.commit()

        return WebRTCSignalResponse(
            success=True,
            delivered_count=delivered_count,
            signals=pending_models,
        )

    @staticmethod
    def report_device_event(
        db: Session,
        session_token: str,
        event_type: str,
        new_status: str,
        previous_status: Optional[str] = None,
        details: Optional[Dict[str, Any]] = None,
        severity: str = "info",
    ) -> MediaDeviceStatusEvent:
        """
        Logs a device status change (e.g. camera disconnected, track ended, microphone mute).
        Updates the participant session state and automatically registers an incident if required.
        """
        session = db.query(MediaParticipantSession).filter(
            MediaParticipantSession.session_token == session_token,
            MediaParticipantSession.is_active == True,
        ).first()

        if not session:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Media session not found or inactive."
            )

        prev_stat = previous_status
        if event_type in ("CAMERA_DISCONNECTED", "CAMERA_TRACK_ENDED", "CAMERA_REVOKED"):
            prev_stat = prev_stat or session.camera_status
            session.camera_status = new_status
            if new_status in ("Disconnected", "Permission denied", "Device unavailable"):
                session.stream_status = "INTERRUPTED"
                severity = "warning"
            elif new_status == "Connected":
                session.stream_status = "LIVE"
        elif event_type in ("MICROPHONE_DISCONNECTED", "MICROPHONE_TRACK_ENDED", "MICROPHONE_REVOKED"):
            prev_stat = prev_stat or session.microphone_status
            session.microphone_status = new_status
            if new_status in ("Disconnected", "Permission denied", "Device unavailable"):
                severity = "warning"
        elif event_type == "STREAM_RECOVERED":
            session.camera_status = "Connected"
            session.microphone_status = "Connected"
            session.stream_status = "LIVE"
            severity = "info"
        elif event_type == "AUDIO_LEVEL_CHANGE":
            session.audio_level = new_status
        elif event_type in ("SCREEN_SHARE_STARTED", "SCREEN_SHARE_STOPPED", "SCREEN_SHARE_DECLINED"):
            current_info = dict(session.device_info) if isinstance(session.device_info, dict) else {}
            prev_stat = prev_stat or ("Sharing" if current_info.get("screen_share_active") else "Idle")
            current_info["screen_share_active"] = event_type == "SCREEN_SHARE_STARTED"
            current_info["screen_share_status"] = new_status
            if details and isinstance(details, dict):
                if "device_platform" in details:
                    current_info["device_platform"] = details["device_platform"]
                if "screen_share_supported" in details:
                    current_info["screen_share_supported"] = bool(details["screen_share_supported"])
            session.device_info = current_info
            if event_type == "SCREEN_SHARE_DECLINED":
                severity = "info"

        session.last_heartbeat_at = datetime.now(timezone.utc)

        event = MediaDeviceStatusEvent(
            session_id=session.id,
            quiz_id=session.quiz_id,
            attempt_id=session.attempt_id,
            event_type=event_type,
            previous_status=prev_stat,
            new_status=new_status,
            details=details,
            severity=severity,
        )
        db.add(event)

        # If critical disconnection, create a non-punitive incident for invigilator review
        if severity in ("warning", "critical") and event_type in (
            "CAMERA_DISCONNECTED", "CAMERA_REVOKED", "MICROPHONE_DISCONNECTED", "MICROPHONE_REVOKED"
        ):
            inc_code = f"INC-MEDIA-{datetime.now(timezone.utc).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
            incident = ExaminationIncident(
                incident_code=inc_code,
                quiz_id=session.quiz_id,
                student_id=session.candidate_id,
                attempt_id=session.attempt_id,
                category="security_concern",
                severity="medium",
                severity_level=2,
                event_source="SERVER_VERIFIED",
                recovery_state="ACTIVE_INTERRUPTED",
                status="OPEN",
                title=f"Media Device Alert: {event_type.replace('_', ' ').title()}",
                description=(
                    f"Candidate media stream reported {event_type}. "
                    f"Camera status: {session.camera_status}, Microphone status: {session.microphone_status}. "
                    "Technical interruptions are non-punitive and pending candidate recovery."
                ),
                interruption_metadata=details,
            )
            db.add(incident)

        db.commit()
        db.refresh(event)
        return event

    @staticmethod
    def record_student_consent(
        db: Session,
        quiz_id: uuid.UUID,
        student_id: uuid.UUID,
        attempt_id: Optional[uuid.UUID] = None,
        consent_version: str = "v1.0",
        webcam_acknowledged: bool = True,
        microphone_acknowledged: bool = True,
        recording_acknowledged: bool = False,
        ip_address: Optional[str] = None,
        user_agent: Optional[str] = None,
    ) -> StudentMonitoringConsent:
        """
        Stores student acknowledgment and consent for authorized camera and microphone proctoring.
        Confirms recording is disabled unless separately authorized and disclosed.
        """
        consent = StudentMonitoringConsent(
            quiz_id=quiz_id,
            student_id=student_id,
            attempt_id=attempt_id,
            consent_version=consent_version,
            webcam_acknowledged=webcam_acknowledged,
            microphone_acknowledged=microphone_acknowledged,
            recording_acknowledged=recording_acknowledged,
            ip_address=ip_address,
            user_agent=user_agent,
            consented_at=datetime.now(timezone.utc),
        )
        db.add(consent)
        db.commit()
        db.refresh(consent)
        return consent

    @staticmethod
    def get_live_media_feed(
        db: Session,
        quiz_id: uuid.UUID,
        admin: Admin,
    ) -> MediaFeedResponse:
        """
        Returns real-time telemetry of all connected student camera and audio feeds.
        Marks stale sessions as Disconnected if no heartbeat in 45 seconds.
        """
        room = LiveMediaMonitoringService.get_or_create_media_room(db, quiz_id, admin)

        threshold = datetime.now(timezone.utc) - timedelta(seconds=45)
        now = datetime.now(timezone.utc)

        sessions = (
            db.query(MediaParticipantSession)
            .filter(
                MediaParticipantSession.room_id == room.id,
                MediaParticipantSession.role == "student",
                MediaParticipantSession.is_active == True,
            )
            .all()
        )

        connected_cameras = 0
        connected_microphones = 0
        active_listened_id: Optional[str] = None
        participant_items: List[MediaParticipantSessionItem] = []
        represented_student_ids = set()
        represented_attempt_ids = set()
        needs_commit = False

        # Batch fetch student metadata cleanly to avoid N+1 DB queries
        session_student_ids = {s.candidate_id for s in sessions if s.candidate_id}

        active_attempts = (
            db.query(ExaminationAttempt)
            .filter(
                ExaminationAttempt.quiz_id == quiz_id,
                ExaminationAttempt.status.in_(["in_progress", "ACTIVE", "STARTED"]),
            )
            .all()
        )
        attempt_student_ids = {a.student_id for a in active_attempts if a.student_id}
        all_student_ids = session_student_ids | attempt_student_ids
        student_map: Dict[uuid.UUID, Student] = {}
        if all_student_ids:
            for stu in db.query(Student).filter(Student.id.in_(all_student_ids)).all():
                student_map[stu.id] = stu

        for s in sessions:
            if s.candidate_id:
                represented_student_ids.add(s.candidate_id)
            if s.attempt_id:
                represented_attempt_ids.add(s.attempt_id)

            # Check staleness
            hb = s.last_heartbeat_at
            if hb and hb.tzinfo is None:
                hb = hb.replace(tzinfo=timezone.utc)

            if hb and hb < threshold and s.stream_status != "OFFLINE":
                s.stream_status = "OFFLINE"
                s.camera_status = "Disconnected"
                s.microphone_status = "Disconnected"
                s.network_quality = "CRITICAL"
                needs_commit = True

            if s.camera_status == "Connected":
                connected_cameras += 1
            if s.microphone_status == "Connected":
                connected_microphones += 1
            if s.is_audio_listened:
                active_listened_id = str(s.candidate_id) if s.candidate_id else None

            # Student details
            cand_name = "Candidate"
            cand_email = None
            if s.candidate_id and s.candidate_id in student_map:
                student = student_map[s.candidate_id]
                cand_name = getattr(student, "full_name", None) or getattr(student, "name", None) or f"Candidate {str(student.id)[:8]}"
                cand_email = student.email

            participant_items.append(
                MediaParticipantSessionItem(
                    id=s.id,
                    room_id=s.room_id,
                    quiz_id=s.quiz_id,
                    candidate_id=s.candidate_id,
                    candidate_name=cand_name,
                    candidate_email=cand_email,
                    attempt_id=s.attempt_id,
                    session_token=s.session_token or "",
                    peer_id=s.peer_id or str(s.id),
                    role=s.role or "student",
                    camera_status=s.camera_status or "Disconnected",
                    microphone_status=s.microphone_status or "Disconnected",
                    stream_status=s.stream_status or "LIVE",
                    audio_level=s.audio_level or "no_input",
                    network_quality=s.network_quality or "GOOD",
                    device_info=({k: v for k, v in s.device_info.items() if k != "_webrtc_signals"} or None) if isinstance(s.device_info, dict) else s.device_info,
                    is_active=bool(s.is_active),
                    is_pinned=bool(s.is_pinned),
                    is_audio_listened=bool(s.is_audio_listened),
                    last_heartbeat_at=hb or now,
                    created_at=s.created_at or now,
                )
            )

        # Also include online/in-progress examination attempts whose media session has not registered yet
        unrepresented_att_ids = [
            a.id for a in active_attempts
            if a.id not in represented_attempt_ids and a.student_id not in represented_student_ids
        ]
        proct_map: Dict[uuid.UUID, ProctoringSession] = {}
        if unrepresented_att_ids:
            proct_rows = db.query(ProctoringSession).filter(ProctoringSession.attempt_id.in_(unrepresented_att_ids)).all()
            proct_map = {p.attempt_id: p for p in proct_rows}

        for att in active_attempts:
            if att.id in represented_attempt_ids or att.student_id in represented_student_ids:
                continue
            represented_attempt_ids.add(att.id)
            if att.student_id:
                represented_student_ids.add(att.student_id)

            hb_at = att.last_heartbeat_at or att.started_at or att.created_at or now
            if hb_at.tzinfo is None:
                hb_at = hb_at.replace(tzinfo=timezone.utc)
            diff_sec = (now - hb_at).total_seconds()

            proct = proct_map.get(att.id)
            cam_raw = (getattr(proct, "camera_status", None) or "").lower()
            mic_raw = (getattr(proct, "microphone_status", None) or "").lower()

            cam_status = "Connected" if cam_raw in ("connected", "active", "ready", "granted") else "Disconnected"
            mic_status = "Connected" if mic_raw in ("connected", "active", "ready", "granted") else "Disconnected"
            if cam_status == "Connected":
                connected_cameras += 1
            if mic_status == "Connected":
                connected_microphones += 1

            if diff_sec <= 90:
                stream_status = "LIVE" if cam_status == "Connected" else "ONLINE"
                net_quality = "GOOD"
            else:
                stream_status = "OFFLINE"
                net_quality = "CRITICAL"

            cand_name = "Candidate"
            cand_email = None
            if att.student_id and att.student_id in student_map:
                student = student_map[att.student_id]
                cand_name = getattr(student, "full_name", None) or getattr(student, "name", None) or f"Candidate {str(student.id)[:8]}"
                cand_email = student.email

            participant_items.append(
                MediaParticipantSessionItem(
                    id=att.id,
                    room_id=room.id,
                    quiz_id=room.quiz_id,
                    candidate_id=att.student_id,
                    candidate_name=cand_name,
                    candidate_email=cand_email,
                    attempt_id=att.id,
                    session_token="",
                    peer_id=f"attempt-{att.id}",
                    role="student",
                    camera_status=cam_status,
                    microphone_status=mic_status,
                    stream_status=stream_status,
                    audio_level="no_input",
                    network_quality=net_quality,
                    device_info=None,
                    is_active=True,
                    is_pinned=False,
                    is_audio_listened=False,
                    last_heartbeat_at=hb_at,
                    created_at=att.started_at or now,
                )
            )

        if needs_commit:
            db.commit()

        return MediaFeedResponse(
            quiz_id=room.quiz_id,
            room_id=room.id,
            recording_enabled=room.recording_enabled,
            total_active_participants=len(participant_items),
            connected_cameras=connected_cameras,
            connected_microphones=connected_microphones,
            active_audio_listening_student_id=active_listened_id,
            participants=participant_items,
        )

    @staticmethod
    def set_audio_listening_target(
        db: Session,
        quiz_id: uuid.UUID,
        admin: Admin,
        student_id: uuid.UUID,
        listen: bool = True,
    ) -> Dict[str, Any]:
        """
        Strict Individual Audio Listening:
        When listen=True, activates audio monitoring ONLY for this student and clears all others.
        Never mixes multiple students' audio streams simultaneously.
        """
        room = LiveMediaMonitoringService.get_or_create_media_room(db, quiz_id, admin)

        # Clear audio listening on ALL sessions in this room first
        db.query(MediaParticipantSession).filter(
            MediaParticipantSession.room_id == room.id,
        ).update({"is_audio_listened": False})

        target_session = None
        if listen:
            target_session = db.query(MediaParticipantSession).filter(
                MediaParticipantSession.room_id == room.id,
                MediaParticipantSession.candidate_id == student_id,
                MediaParticipantSession.is_active == True,
            ).first()
            if target_session:
                target_session.is_audio_listened = True

        # Log invigilator action
        action_name = "LISTENED_AUDIO" if listen else "STOPPED_AUDIO_LISTENING"
        log = InvigilatorActivityLog(
            invigilator_id=admin.id,
            quiz_id=quiz_id,
            action=action_name,
            details={
                "target_student_id": str(student_id),
                "listen": listen,
                "session_id": str(target_session.id) if target_session else None,
            }
        )
        db.add(log)
        db.commit()

        return {
            "success": True,
            "target_student_id": str(student_id),
            "is_audio_listened": listen and bool(target_session),
            "message": f"Audio monitoring {'activated' if listen else 'stopped'} for student.",
        }

    @staticmethod
    def send_two_way_communication(
        db: Session,
        quiz_id: uuid.UUID,
        admin: Admin,
        student_id: uuid.UUID,
        comm_type: str,
        message: str,
    ) -> TwoWayCommunicationResponse:
        """
        Sends an authorized two-way invigilator instruction, warning, or device verification request.
        """
        room = LiveMediaMonitoringService.get_or_create_media_room(db, quiz_id, admin)

        announcement = ExaminationAnnouncement(
            quiz_id=quiz_id,
            sender_id=admin.id,
            title=f"Invigilator {comm_type.replace('_', ' ').title()}",
            message=message,
            announcement_type="technical_notice" if "camera" in comm_type or "mic" in comm_type else "warning",
            target_scope="selected_participants",
            target_participant_ids=[str(student_id)],
            requires_acknowledgement=True,
        )
        db.add(announcement)

        # Log activity
        log = InvigilatorActivityLog(
            invigilator_id=admin.id,
            quiz_id=quiz_id,
            action="SENT_DIRECT_COMMUNICATION",
            details={
                "target_student_id": str(student_id),
                "comm_type": comm_type,
                "message": message,
            }
        )
        db.add(log)
        db.commit()

        return TwoWayCommunicationResponse(
            success=True,
            recipient_id=student_id,
            comm_type=comm_type,
            message=message,
            delivered_at=datetime.now(timezone.utc),
        )
