"""
QUIZVERSE: Pre-flight Consent & Device Preparation Tests
Verifies that candidate pre-flight checks (camera/microphone consent, device readiness)
succeed cleanly with raw invitation tokens and unauthenticated guest sessions
without throwing 401 Unauthorized or 500 errors.
"""

import uuid
import pytest
from datetime import datetime, timezone
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.core.database import Base, get_db
from backend.app.main import app
from backend.app.models.auth_rbac import Admin
from backend.app.models.academic import Institution, Programme, Subject, Semester
from backend.app.models.quiz import Quiz

SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"
engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

client = TestClient(app)


@pytest.fixture(scope="module")
def setup_db():
    import backend.app.models
    for table in Base.metadata.tables.values():
        for col in table.columns:
            if col.server_default is not None:
                sd_str = str(col.server_default.arg).lower()
                if "gen_random_uuid" in sd_str or "uuid_generate" in sd_str or "now()" in sd_str:
                    col.server_default = None

    Base.metadata.create_all(bind=engine)
    db = TestingSessionLocal()

    # Create dummy admin and quiz
    admin = Admin(
        id=uuid.uuid4(),
        email="test_admin@quizverse.io",
        full_name="Admin Test",
        password_hash="dummy",
        status="active",
        is_super_admin=True,
    )
    db.add(admin)
    db.commit()

    inst = Institution(id=uuid.uuid4(), name="Test Inst", code="TI")
    prog = Programme(id=uuid.uuid4(), institution_id=inst.id, name="BS CS", code="BSCS")
    sem = Semester(id=uuid.uuid4(), programme_id=prog.id, semester_number=1, semester_name="Semester I")
    subj = Subject(id=uuid.uuid4(), institution_id=inst.id, subject_name="Algorithms", subject_code="ALG101")
    db.add_all([inst, prog, sem, subj])
    db.flush()

    quiz = Quiz(
        id=uuid.uuid4(),
        title="Preflight Test Quiz",
        slug="preflight-test-quiz",
        institution_id=inst.id,
        programme_id=prog.id,
        semester_id=sem.id,
        subject_id=subj.id,
        status="published",
        is_draft=False,
        total_marks=50,
        created_by=admin.id,
    )
    db.add(quiz)
    db.commit()

    try:
        yield {
            "db": db,
            "quiz": quiz,
            "admin": admin,
        }
    finally:
        app.dependency_overrides.pop(get_db, None)
        db.close()
        Base.metadata.drop_all(bind=engine)


def test_monitoring_consent_preflight_guest(setup_db):
    """
    Candidate hits /api/v1/monitoring/examinations/{quiz_id}/consent
    with a raw landing UUID token before authentication.
    Should return 200 OK with pre-flight acknowledgment instead of 401.
    """
    app.dependency_overrides[get_db] = lambda: setup_db["db"]
    quiz_id = str(setup_db["quiz"].id)
    raw_landing_token = str(uuid.uuid4())

    response = client.post(
        f"/api/v1/monitoring/examinations/{quiz_id}/consent",
        headers={"Authorization": f"Bearer {raw_landing_token}"},
        json={
            "consent_version": "v1.0",
            "webcam_acknowledged": True,
            "microphone_acknowledged": True,
            "recording_acknowledged": False,
        },
    )

    assert response.status_code == 200, f"Expected 200 OK, got {response.status_code}: {response.text}"
    json_resp = response.json()
    data = json_resp.get("data", json_resp)
    assert data["webcam_acknowledged"] is True
    assert data["microphone_acknowledged"] is True


def test_interruption_device_preparation_preflight_guest(setup_db):
    """
    Candidate hits /api/v1/interruption/device-preparation
    with a raw landing UUID token during device verification checklist.
    Should return 200 OK with platform guidelines instead of 401.
    """
    app.dependency_overrides[get_db] = lambda: setup_db["db"]
    quiz_id = setup_db["quiz"].id
    raw_landing_token = str(uuid.uuid4())

    response = client.post(
        "/api/v1/interruption/device-preparation",
        headers={"Authorization": f"Bearer {raw_landing_token}"},
        json={
            "quiz_id": str(quiz_id),
            "os_platform": "windows",
            "battery_level": 85,
            "is_charging": True,
            "network_type": "wifi",
            "dnd_acknowledged": True,
            "notifications_muted_acknowledged": True,
        },
    )

    assert response.status_code == 200, f"Expected 200 OK, got {response.status_code}: {response.text}"
    json_resp = response.json()
    data = json_resp.get("data", json_resp)
    assert data["success"] is True
    assert data["can_proceed"] is True
    assert len(data["recommendations"]) > 0


def test_media_session_preflight_candidate_no_fk_error(setup_db):
    """
    Candidate initializes media-session during pre-flight with a raw UUID token
    that is not yet linked to a persisted Student record.
    Should succeed cleanly without FK errors (candidate_id=None).
    """
    app.dependency_overrides[get_db] = lambda: setup_db["db"]
    quiz_id = str(setup_db["quiz"].id)
    raw_landing_token = str(uuid.uuid4())

    response = client.post(
        f"/api/v1/monitoring/examinations/{quiz_id}/media-session",
        headers={"Authorization": f"Bearer {raw_landing_token}"},
        json={
            "peer_id": f"peer-preflight-{uuid.uuid4().hex[:8]}",
            "role": "student",
            "camera_status": "Connected",
            "microphone_status": "Connected",
        },
    )
    assert response.status_code == 200, f"Expected 200 OK, got {response.status_code}: {response.text}"
    data = response.json()
    assert data["session_token"]
    assert data["peer_id"].startswith("peer-preflight-")


def test_media_session_invigilator_requires_valid_admin(setup_db):
    """
    Invigilator media-session initialization succeeds with valid admin JWT
    and strictly rejects arbitrary UUID tokens (401).
    """
    from backend.app.services.auth_service import create_access_token, create_session
    from datetime import timedelta

    app.dependency_overrides[get_db] = lambda: setup_db["db"]
    quiz_id = str(setup_db["quiz"].id)
    admin = setup_db["admin"]

    # 1. Invalid token for invigilator -> 401
    bad_resp = client.post(
        f"/api/v1/monitoring/examinations/{quiz_id}/media-session",
        headers={"Authorization": f"Bearer {uuid.uuid4()}"},
        json={"peer_id": "invig-bad", "role": "invigilator"},
    )
    assert bad_resp.status_code == 401

    # 2. Valid admin JWT -> 200
    token_str, jti, _ = create_access_token(admin)
    create_session(setup_db["db"], admin_id=admin.id, token_jti=jti, expires_at=datetime.now(timezone.utc) + timedelta(hours=1))
    good_resp = client.post(
        f"/api/v1/monitoring/examinations/{quiz_id}/media-session",
        headers={"Authorization": f"Bearer {token_str}"},
        json={"peer_id": f"invig-peer-{uuid.uuid4().hex[:6]}", "role": "invigilator"},
    )
    assert good_resp.status_code == 200, f"Expected 200 OK, got {good_resp.status_code}: {good_resp.text}"
    assert good_resp.json()["session_token"]
