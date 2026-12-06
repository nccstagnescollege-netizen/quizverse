"""Tests for fast startup schema-fingerprint guard (`startup_migration_guard.py`)."""

from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app.services import startup_migration_guard


@pytest.fixture()
def sqlite_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def test_startup_migrations_run_once_then_skip_on_wakeup(sqlite_session):
    calls = {"count": 0}

    def fake_migrations(_db):
        calls["count"] += 1
        return {"super_admin": "OK", "examination_schema": "OK"}

    with patch.object(startup_migration_guard, "run_all_schema_migrations", side_effect=fake_migrations):
        with patch.object(startup_migration_guard, "compute_schema_fingerprint", return_value="hash_v1"):
            # 1. Cold first boot runs migrations and persists hash
            res1 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert res1 == {"super_admin": "OK", "examination_schema": "OK"}
            assert calls["count"] == 1

            # 2. Render wake-up with same fingerprint skips in 1 query
            res2 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert res2["status"] == "SKIPPED_UP_TO_DATE"
            assert res2["schema_hash"] == "hash_v1"
            assert calls["count"] == 1

            # 3. Manual /health/migrate force=True always runs
            res3 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session, force=True)
            assert res3 == {"super_admin": "OK", "examination_schema": "OK"}
            assert calls["count"] == 2

        # 4. New deployment with changed schema fingerprint re-runs once
        with patch.object(startup_migration_guard, "compute_schema_fingerprint", return_value="hash_v2"):
            res4 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert res4 == {"super_admin": "OK", "examination_schema": "OK"}
            assert calls["count"] == 3

            res5 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert res5["status"] == "SKIPPED_UP_TO_DATE"
            assert res5["schema_hash"] == "hash_v2"
            assert calls["count"] == 3


def test_startup_migrations_do_not_persist_hash_on_error(sqlite_session):
    calls = {"count": 0}

    def failing_then_ok(_db):
        calls["count"] += 1
        if calls["count"] == 1:
            return {"super_admin": "OK", "monitoring_schema": "ERROR: connection reset"}
        return {"super_admin": "OK", "monitoring_schema": "OK"}

    with patch.object(startup_migration_guard, "run_all_schema_migrations", side_effect=failing_then_ok):
        with patch.object(startup_migration_guard, "compute_schema_fingerprint", return_value="hash_err"):
            res1 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert "ERROR" in res1["monitoring_schema"]
            assert calls["count"] == 1

            # Because first attempt errored, next startup must retry instead of skipping
            res2 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert res2 == {"super_admin": "OK", "monitoring_schema": "OK"}
            assert calls["count"] == 2

            res3 = startup_migration_guard.run_startup_migrations_if_needed(sqlite_session)
            assert res3["status"] == "SKIPPED_UP_TO_DATE"
            assert calls["count"] == 2


def test_compute_schema_fingerprint_uses_real_settings():
    fp1 = startup_migration_guard.compute_schema_fingerprint()
    fp2 = startup_migration_guard.compute_schema_fingerprint()
    assert isinstance(fp1, str)
    assert len(fp1) == 24
    assert fp1 == fp2
