"""
Tests for Upstash Redis Exam & Security Policy Caching (`exam_cache_service.py`):
1. Populates quiz bundle & security policy into Redis on cache miss.
2. Strips answer keys (`is_correct`) and explanations from cached payloads.
3. Serves subsequent `get_exam_instructions`, `start_or_resume_exam`, and `get_attempt_questions`
   calls from Redis cache without rebuilding from PostgreSQL.
4. Invalidates Redis keys when quiz configuration, recording settings, quiz content,
   publishing status, or security policy changes.
"""

from datetime import datetime, timedelta, timezone
import uuid
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.app.models  # noqa: F401
from backend.app.core.database import Base
from backend.app.models.auth_rbac import Admin
from backend.app.models.invitation import InvitationLink
from backend.app.models.quiz import Quiz, QuizConfiguration, QuizPublishedVersion, QuizQuestion, QuizSection
from backend.app.models.registration import QuizParticipant
from backend.app.models.security_audit import ExaminationSecurityPolicy
from backend.app.models.student import Student
from backend.app.schemas.quiz_publishing import QuizConfigurationUpdateRequest
from backend.app.schemas.recording import QuizRecordingSettingsUpdateRequest
from backend.app.schemas.security import SecurityPolicyCreateRequest
from backend.app.schemas.student_exam import StudentExamStartRequest
from backend.app.services import exam_cache_service
from backend.app.services.auth_service import hash_password
from backend.app.services.quiz_publishing_service import update_quiz_configuration
from backend.app.services.recording_service import RecordingService
from backend.app.services.security_service import SecurityService
from backend.app.services.student_exam_service import StudentExamService


@pytest.fixture()
def db_and_quiz():
    for table in Base.metadata.tables.values():
        for col in table.columns:
            if col.server_default is not None:
                sd = str(col.server_default.arg).lower()
                if "gen_random_uuid" in sd or "uuid_generate" in sd or "now()" in sd:
                    col.server_default = None

    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()

    try:
        now = datetime.now(timezone.utc)
        admin = Admin(
            id=uuid.uuid4(),
            email="cache.admin@quizverse.io",
            full_name="Cache Admin",
            password_hash=hash_password("Pass!123"),
            is_super_admin=True,
            status="active",
        )
        db.add(admin)

        quiz = Quiz(
            id=uuid.uuid4(),
            title="Redis Cached Exam",
            slug=f"redis-cached-{uuid.uuid4().hex[:6]}",
            created_by=admin.id,
            duration_minutes=45,
            total_marks=2.0,
            status="published",
            is_draft=False,
        )
        db.add(quiz)
        db.flush()

        cfg = QuizConfiguration(
            id=uuid.uuid4(),
            quiz_id=quiz.id,
            max_attempts=3,
            navigation_mode="free",
        )
        db.add(cfg)

        sec = QuizSection(
            id=uuid.uuid4(),
            quiz_id=quiz.id,
            title="Part A",
            section_order=1,
            total_questions_count=1,
            section_total_marks=2.0,
        )
        db.add(sec)
        db.flush()

        opt_a = str(uuid.uuid4())
        opt_b = str(uuid.uuid4())
        qq = QuizQuestion(
            id=uuid.uuid4(),
            quiz_id=quiz.id,
            section_id=sec.id,
            question_order=1,
            marks=2.0,
            negative_marks=0.0,
            question_snapshot={
                "question_type": "single_choice",
                "question_text": "2 + 2 = ?",
                "explanation": "Basic arithmetic secret explanation",
                "options": [
                    {"id": opt_a, "text": "4", "is_correct": True},
                    {"id": opt_b, "text": "5", "is_correct": False},
                ],
            },
        )
        db.add(qq)

        pub = QuizPublishedVersion(
            id=uuid.uuid4(),
            quiz_id=quiz.id,
            version_number=1,
            published_by=admin.id,
            published_at=now,
            snapshot_data={"quiz_id": str(quiz.id)},
        )
        db.add(pub)

        policy = ExaminationSecurityPolicy(
            id=uuid.uuid4(),
            quiz_id=quiz.id,
            policy_scope="quiz",
            randomize_question_order=True,
            randomize_option_order=True,
            enable_watermark=False,
        )
        db.add(policy)

        inv = InvitationLink(
            id=uuid.uuid4(),
            quiz_id=quiz.id,
            token_hash="unused",
            name="Main Invite",
            invitation_type="general",
            status="active",
        )
        db.add(inv)

        s1 = Student(id=uuid.uuid4(), full_name="Student One", email="s1@quizverse.io", status="active")
        s2 = Student(id=uuid.uuid4(), full_name="Student Two", email="s2@quizverse.io", status="active")
        db.add_all([s1, s2])
        db.flush()

        p1 = QuizParticipant(id=uuid.uuid4(), quiz_id=quiz.id, student_id=s1.id, status="approved", registration_data={})
        p2 = QuizParticipant(id=uuid.uuid4(), quiz_id=quiz.id, student_id=s2.id, status="approved", registration_data={})
        db.add_all([p1, p2])
        db.commit()

        yield {"db": db, "admin": admin, "quiz": quiz, "s1": s1, "s2": s2}
    finally:
        db.close()
        Base.metadata.drop_all(bind=engine)


def test_quiz_bundle_and_policy_cached_and_invalidated(db_and_quiz):
    db = db_and_quiz["db"]
    admin = db_and_quiz["admin"]
    quiz = db_and_quiz["quiz"]
    s1 = db_and_quiz["s1"]
    s2 = db_and_quiz["s2"]

    store = {}

    def fake_get(key):
        return store.get(key)

    def fake_set(key, val, ttl_seconds=300):
        store[key] = val
        return True

    def fake_del(key):
        store.pop(key, None)
        return True

    with (
        patch.object(exam_cache_service, "cache_get", side_effect=fake_get),
        patch.object(exam_cache_service, "cache_set", side_effect=fake_set),
        patch.object(exam_cache_service, "cache_delete", side_effect=fake_del),
    ):
        # 1. Cold start: landing populates invitation, quiz bundle (with questions), and security policy in Redis
        details = StudentExamService.get_exam_landing_details(db, str(quiz.id), email=s1.email)
        assert details.total_questions == 1
        assert details.total_sections == 1

        bundle_key = f"quiz:bundle:{quiz.id}"
        sec_key = f"quiz:sec_policy:{quiz.id}"
        invite_key = exam_cache_service._invitation_meta_key(str(quiz.id))
        assert bundle_key in store
        assert sec_key in store
        assert invite_key in store
        cached_q = store[bundle_key]["questions"][0]
        assert "explanation" not in str(cached_q).lower()
        assert "is_correct" not in str(cached_q)

        # 2. Subsequent hot paths hit Redis instead of rebuilding from DB
        with (
            patch.object(
                exam_cache_service,
                "build_quiz_bundle_from_db",
                side_effect=AssertionError("DB rebuild should not run on Redis cache hit"),
            ),
            patch(
                "backend.app.services.student_exam_service._resolve_invitation_or_quiz",
                side_effect=AssertionError("Invitation SQL resolution should not run on Redis cache hit"),
            ),
        ):
            cached_details = StudentExamService.get_exam_landing_details(db, str(quiz.id), email=s2.email)
            assert cached_details.quiz_title == quiz.title
            assert cached_details.total_questions == 1
            instr = StudentExamService.get_exam_instructions(db, str(quiz.id))
            assert instr.total_questions == 1
            assert sec_key in store

            start_1 = StudentExamService.start_or_resume_exam(
                db, str(quiz.id), StudentExamStartRequest(email=s1.email)
            )
            start_2 = StudentExamService.start_or_resume_exam(
                db, str(quiz.id), StudentExamStartRequest(email=s2.email)
            )
            q_1 = StudentExamService.get_attempt_questions(db, start_1.attempt_id, s1.id)
            q_2 = StudentExamService.get_attempt_questions(db, start_2.attempt_id, s2.id)

            assert len(q_1.questions) == 1
            assert len(q_2.questions) == 1
            assert q_1.questions[0].question_text == "2 + 2 = ?"
            assert [o.text for o in (q_1.questions[0].options or [])] in (["4", "5"], ["5", "4"])

        # 3. Admin edits invalidate the relevant Redis keys
        update_quiz_configuration(
            db,
            quiz.id,
            QuizConfigurationUpdateRequest(max_attempts=5),
            admin,
        )
        assert bundle_key not in store

        # Re-populate bundle then invalidate via recording settings update
        exam_cache_service.get_cached_quiz_bundle(db, quiz.id)
        # Re-publish status for bundle cache test
        quiz.status = "published"
        db.commit()
        exam_cache_service.get_cached_quiz_bundle(db, quiz.id)
        assert bundle_key in store
        RecordingService.update_quiz_recording_settings(
            db=db,
            quiz_id=quiz.id,
            req=QuizRecordingSettingsUpdateRequest(recording_storage_enabled=False),
            admin=admin,
        )
        assert bundle_key not in store

        # Security policy save invalidates sec policy key
        sec_key = f"quiz:sec_policy:{quiz.id}"
        assert sec_key not in store  # already cleared by update_quiz_configuration
        exam_cache_service.get_cached_effective_security_policy(db, quiz.id)
        assert sec_key in store
        SecurityService.save_quiz_policy(
            db=db,
            admin=admin,
            quiz_id=quiz.id,
            req=SecurityPolicyCreateRequest(track_tab_switch=True),
        )
        assert sec_key not in store
