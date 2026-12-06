"""
Tests for Candidate & Invigilator Features:
1. Published Candidate Scorecard & Completion Certificate PDF generation + release gating.
2. On-demand Desktop Screen Sharing signaling & device_info tracking (desktop vs mobile camera-only).
"""

import uuid
import hashlib
from decimal import Decimal
from datetime import datetime, timezone, timedelta
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.app.models  # noqa: F401
from backend.app.core.database import Base, get_db
from backend.app.main import create_application
from backend.app.models.auth_rbac import Admin, AdminSession
from backend.app.models.academic import Institution, Subject, Unit, Chapter, Topic
from backend.app.models.quiz import Quiz, QuizConfiguration, QuizSection, QuizQuestion
from backend.app.models.student import Student, StudentProfile
from backend.app.models.registration import QuizParticipant
from backend.app.models.invitation import InvitationLink
from backend.app.models.examination import ExaminationAttempt
from backend.app.models.results import ExaminationResult
from backend.app.models.monitoring import ExaminationIncident
from backend.app.services.auth_service import hash_password, create_access_token
from backend.app.services.student_exam_service import StudentExamService
from backend.app.services.live_media_monitoring_service import LiveMediaMonitoringService
from backend.app.schemas.monitoring import WebRTCSignalMessage


TEST_DATABASE_URL = "sqlite:///:memory:"
test_engine = create_engine(
    TEST_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


app_instance = create_application()
app_instance.dependency_overrides[get_db] = override_get_db
client = TestClient(app_instance)


@pytest.fixture(scope="module")
def seeded_env():
    Base.metadata.create_all(bind=test_engine)
    db = TestingSessionLocal()
    suffix = uuid.uuid4().hex[:6]

    admin = Admin(
        id=uuid.uuid4(),
        email=f"admin_cand_{suffix}@quizverse.io",
        full_name="Test Proctor Admin",
        password_hash=hash_password("PassSecret123!"),
        is_super_admin=True,
        status="active",
    )
    db.add(admin)
    db.flush()

    admin_token, admin_jti, _ = create_access_token(admin)
    db.add(AdminSession(
        admin_id=admin.id,
        token_jti=admin_jti,
        expires_at=datetime.now(timezone.utc) + timedelta(days=1),
        is_revoked=False,
    ))

    inst = Institution(id=uuid.uuid4(), name="QuizVerse Academy", code=f"QVA_{suffix}", status="active")
    db.add(inst)
    db.flush()

    subj = Subject(
        id=uuid.uuid4(),
        institution_id=inst.id,
        subject_name="Systems Engineering",
        subject_code=f"SYS_{suffix}",
        status="active",
    )
    db.add(subj)
    db.flush()

    quiz = Quiz(
        id=uuid.uuid4(),
        title="Midterm Systems & Security Exam",
        slug=f"midterm-sys-{suffix}",
        subject_id=subj.id,
        created_by=admin.id,
        status="published",
        total_marks=Decimal("50.00"),
        duration_minutes=60,
    )
    db.add(quiz)
    db.flush()

    cfg = QuizConfiguration(
        id=uuid.uuid4(),
        quiz_id=quiz.id,
        result_release_policy="immediate",
        show_score_immediately=True,
    )
    db.add(cfg)
    db.flush()

    inv_token = f"tok-{suffix}"
    inv = InvitationLink(
        id=uuid.uuid4(),
        quiz_id=quiz.id,
        token_hash=hashlib.sha256(inv_token.encode("utf-8")).hexdigest(),
        name=f"Midterm Invite {suffix}",
        invitation_type="general",
        created_by=admin.id,
        status="active",
        expires_at=datetime.now(timezone.utc) + timedelta(days=7),
    )
    db.add(inv)
    db.flush()

    student = Student(
        id=uuid.uuid4(),
        full_name="Aarav Mehta & Co.",
        email=f"aarav_{suffix}@student.quizverse.io",
        status="active",
    )
    db.add(student)
    db.flush()
    db.add(StudentProfile(student_id=student.id, student_identifier=f"REGNUM-{suffix.upper()}"))

    participant = QuizParticipant(
        id=uuid.uuid4(),
        quiz_id=quiz.id,
        invitation_id=inv.id,
        student_id=student.id,
        registration_data={"full_name": "Aarav Mehta & Co."},
        status="approved",
        attempt_count=1,
    )
    db.add(participant)
    db.flush()

    reg_code = f"REG-{str(participant.id)[:8].upper()}"

    attempt = ExaminationAttempt(
        id=uuid.uuid4(),
        quiz_id=quiz.id,
        student_id=student.id,
        attempt_number=1,
        status="submitted",
        started_at=datetime.now(timezone.utc) - timedelta(minutes=30),
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
        deadline_at=datetime.now(timezone.utc) + timedelta(minutes=30),
        submitted_at=datetime.now(timezone.utc),
        is_immutable=True,
    )
    db.add(attempt)
    db.flush()

    result_row = ExaminationResult(
        id=uuid.uuid4(),
        attempt_id=attempt.id,
        quiz_id=quiz.id,
        student_id=student.id,
        score=Decimal("42.50"),
        maximum_marks=Decimal("50.00"),
        percentage=Decimal("85.00"),
        is_passed=True,
        total_correct=17,
        total_incorrect=2,
        total_unanswered=1,
        section_scores=[
            {
                "section_id": str(uuid.uuid4()),
                "title": "Section A & Core",
                "max_marks": "30.00",
                "obtained_marks": "26.50",
                "questions_count": 12,
                "attempted_count": 12,
            },
            {
                "section_id": str(uuid.uuid4()),
                "title": "Section B Architecture",
                "max_marks": "20.00",
                "obtained_marks": "16.00",
                "questions_count": 8,
                "attempted_count": 7,
            },
        ],
        evaluation_status="RESULT_PUBLISHED",
        is_approved=True,
        is_published=True,
    )
    db.add(result_row)
    db.commit()

    student_token = StudentExamService._create_session_token(
        student_id=student.id,
        attempt_id=attempt.id,
        quiz_id=quiz.id,
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
    )

    yield {
        "db": db,
        "admin": admin,
        "admin_token": admin_token,
        "quiz": quiz,
        "cfg": cfg,
        "inv_token": inv_token,
        "student": student,
        "attempt": attempt,
        "result": result_row,
        "reg_code": reg_code,
        "student_token": student_token,
    }
    db.close()


def test_01_scorecard_pdf_authenticated_and_public(seeded_env):
    env = seeded_env

    # 1. Authenticated download via student attempt token
    auth_res = client.get(
        f"/api/v1/student/attempts/{env['attempt'].id}/scorecard.pdf",
        headers={"Authorization": f"Bearer {env['student_token']}"},
    )
    assert auth_res.status_code == 200
    assert auth_res.headers["content-type"] == "application/pdf"
    assert "quizverse-scorecard-" in auth_res.headers.get("content-disposition", "")
    assert auth_res.content.startswith(b"%PDF-")
    assert len(auth_res.content) > 1500

    # 2. Public download via invitation token + registration code
    pub_res = client.get(
        f"/api/v1/student/exams/{env['inv_token']}/scorecard.pdf",
        params={"registration_code": env["reg_code"]},
    )
    assert pub_res.status_code == 200
    assert pub_res.headers["content-type"] == "application/pdf"
    assert pub_res.content.startswith(b"%PDF-")


def test_02_scorecard_pdf_respects_release_policy(seeded_env):
    env = seeded_env
    db = env["db"]

    # Temporarily restrict result release policy
    env["cfg"].result_release_policy = "never"
    env["result"].is_published = False
    env["result"].evaluation_status = "RESULT_READY"
    db.commit()

    try:
        res_auth = client.get(
            f"/api/v1/student/attempts/{env['attempt'].id}/scorecard.pdf",
            headers={"Authorization": f"Bearer {env['student_token']}"},
        )
        assert res_auth.status_code == 403

        res_pub = client.get(
            f"/api/v1/student/exams/{env['inv_token']}/scorecard.pdf",
            params={"registration_code": env["reg_code"]},
        )
        assert res_pub.status_code == 403
    finally:
        env["cfg"].result_release_policy = "immediate"
        env["result"].is_published = True
        env["result"].evaluation_status = "RESULT_PUBLISHED"
        db.commit()


def test_03_desktop_screen_share_signaling_and_mobile_camera_only(seeded_env):
    env = seeded_env
    db = env["db"]
    quiz = env["quiz"]
    admin = env["admin"]
    student = env["student"]

    # Initialize invigilator and desktop student media sessions
    inv_sess = LiveMediaMonitoringService.initialize_media_session(
        db=db,
        quiz_id=quiz.id,
        peer_id="admin-screen-peer",
        role="invigilator",
        admin_id=admin.id,
    )
    stu_sess = LiveMediaMonitoringService.initialize_media_session(
        db=db,
        quiz_id=quiz.id,
        peer_id="student-desktop-peer",
        role="student",
        candidate_id=student.id,
        attempt_id=env["attempt"].id,
        device_info={"device_platform": "desktop", "screen_share_supported": True, "screen_share_active": False},
    )

    # 1. Invigilator requests desktop screen share
    LiveMediaMonitoringService.exchange_webrtc_signals(
        db,
        inv_sess["session_token"],
        [
            WebRTCSignalMessage(
                type="screen_request",
                sender_peer_id="admin-screen-peer",
                target_peer_id="student-desktop-peer",
                metadata={"channel": "screen", "max_fps": 5, "max_bitrate_kbps": 200},
            )
        ],
    )

    drained = LiveMediaMonitoringService.exchange_webrtc_signals(db, stu_sess["session_token"], [])
    assert any(s.type == "screen_request" and s.metadata.get("channel") == "screen" for s in drained.signals)

    # 2. Desktop candidate starts optional screen share -> non-punitive event updates device_info
    before_inc = db.query(ExaminationIncident).filter(ExaminationIncident.quiz_id == quiz.id).count()
    LiveMediaMonitoringService.report_device_event(
        db=db,
        session_token=stu_sess["session_token"],
        event_type="SCREEN_SHARE_STARTED",
        new_status="Sharing",
        details={"device_platform": "desktop", "screen_share_supported": True, "max_fps": 5},
    )
    feed = LiveMediaMonitoringService.get_live_media_feed(db, quiz.id, admin)
    desktop_entry = next(p for p in feed.participants if p.peer_id == "student-desktop-peer")
    assert desktop_entry.device_info["screen_share_active"] is True
    assert desktop_entry.device_info["device_platform"] == "desktop"

    # 3. Candidate stops screen share or declines -> still non-punitive (0 incidents added)
    LiveMediaMonitoringService.report_device_event(
        db=db,
        session_token=stu_sess["session_token"],
        event_type="SCREEN_SHARE_STOPPED",
        new_status="Stopped",
    )
    after_inc = db.query(ExaminationIncident).filter(ExaminationIncident.quiz_id == quiz.id).count()
    assert after_inc == before_inc

    feed_after = LiveMediaMonitoringService.get_live_media_feed(db, quiz.id, admin)
    desktop_after = next(p for p in feed_after.participants if p.peer_id == "student-desktop-peer")
    assert desktop_after.device_info["screen_share_active"] is False

    # 4. Mobile session stays camera-only (screen_share_supported=False preserved in feed)
    mobile_sess = LiveMediaMonitoringService.initialize_media_session(
        db=db,
        quiz_id=quiz.id,
        peer_id="student-mobile-peer",
        role="student",
        candidate_id=uuid.uuid4(),
        device_info={"device_platform": "mobile", "screen_share_supported": False},
    )
    assert mobile_sess["peer_id"] == "student-mobile-peer"
    mobile_feed = LiveMediaMonitoringService.get_live_media_feed(db, quiz.id, admin)
    mob_entry = next(p for p in mobile_feed.participants if p.peer_id == "student-mobile-peer")
    assert mob_entry.device_info["device_platform"] == "mobile"
    assert mob_entry.device_info["screen_share_supported"] is False
