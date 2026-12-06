"""
Automated tests for:
1. Namespace-versioned Redis admin route caching (`admin_cache_service.py`):
   - Cache hit on repeat calls
   - Scope isolation (`admin` vs `global` vs `auto`)
   - O(1) namespace invalidation (`INCR`) via `@redis_invalidate_after` (sync & async)
   - Payload size cap guard (> 256 KB skipped safely)
2. Auth session throttling & RBAC short-TTL Redis cache (`auth_service.py`, `rbac_service.py`):
   - `touch_session` throttles PostgreSQL `last_active_at` writes via Redis `SET ... NX EX 60`
   - `is_session_active` caches active status in Redis and purges immediately on revocation
   - `get_current_admin` serves warm RBAC/profile lookups from Redis with 0 SQL queries
   - Disabling or updating permissions invalidates `admin_rbac` immediately
"""

import asyncio
from datetime import datetime, timedelta, timezone
import json
import uuid
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import backend.app.models  # noqa: F401
from backend.app.core.database import Base
from backend.app.models.auth_rbac import Admin, AdminPermissionOverride, AdminRole, Permission, Role, RolePermission
from backend.app.services import admin_cache_service, auth_service, rbac_service


class InMemoryFakeRedis:
    """Minimal Redis mock supporting get/set/delete/incr/expire/exists with NX and EX."""

    def __init__(self):
        self.store = {}

    def get(self, key):
        return self.store.get(key)

    def set(self, key, value, ex=None, nx=False):
        if nx and key in self.store:
            return False
        self.store[key] = value
        return True

    def delete(self, *keys):
        removed = 0
        for k in keys:
            if k in self.store:
                del self.store[k]
                removed += 1
        return removed

    def incr(self, key):
        val = int(self.store.get(key, 0)) + 1
        self.store[key] = str(val)
        return val

    def expire(self, key, seconds):
        return key in self.store


def _patch_fake_redis(fake_redis: InMemoryFakeRedis):
    """Patch get_redis_client across core redis, admin_cache_service, auth_service, and rbac_service."""
    return (
        patch("backend.app.core.redis.get_redis_client", return_value=fake_redis),
        patch("backend.app.services.admin_cache_service.get_redis_client", return_value=fake_redis),
        patch("backend.app.services.auth_service.get_redis_client", return_value=fake_redis),
        patch("backend.app.services.rbac_service.get_redis_client", return_value=fake_redis),
    )


@pytest.fixture()
def sqlite_db():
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
        yield db, engine
    finally:
        db.close()


def test_admin_cache_namespace_invalidation_and_scope_isolation():
    fake = InMemoryFakeRedis()
    p1, p2, p3, p4 = _patch_fake_redis(fake)
    calls = {"count": 0}

    with p1, p2, p3, p4:

        @admin_cache_service.redis_cached_route("analytics", ttl_seconds=60, scope="auto")
        def get_metrics(period: str = "30d", current_admin=None):
            calls["count"] += 1
            return {"admin_id": str(current_admin.id), "period": period, "seq": calls["count"]}

        @admin_cache_service.redis_invalidate_after("analytics")
        async def mutate_metrics():
            return {"ok": True}

        super_admin = Admin(id=uuid.uuid4(), email="s@qv.io", full_name="Super", is_super_admin=True, status="active")
        user_a = Admin(id=uuid.uuid4(), email="a@qv.io", full_name="Admin A", is_super_admin=False, status="active")
        user_b = Admin(id=uuid.uuid4(), email="b@qv.io", full_name="Admin B", is_super_admin=False, status="active")

        # User A & User B must remain isolated under scope="auto"
        res_a1 = get_metrics(period="30d", current_admin=user_a)
        res_a2 = get_metrics(period="30d", current_admin=user_a)
        assert res_a1 == res_a2
        assert calls["count"] == 1

        res_b1 = get_metrics(period="30d", current_admin=user_b)
        assert res_b1["admin_id"] == str(user_b.id)
        assert calls["count"] == 2

        # Super admin uses shared "super" scope
        res_s1 = get_metrics(period="30d", current_admin=super_admin)
        res_s2 = get_metrics(period="30d", current_admin=super_admin)
        assert res_s1 == res_s2
        assert calls["count"] == 3

        # Async mutation bumps "analytics" namespace version so all scopes miss once and rebuild
        asyncio.run(mutate_metrics())
        res_a3 = get_metrics(period="30d", current_admin=user_a)
        assert res_a3["seq"] == 4
        assert calls["count"] == 4


def test_admin_cache_skips_oversized_payload():
    fake = InMemoryFakeRedis()
    p1, p2, p3, p4 = _patch_fake_redis(fake)
    calls = {"count": 0}

    with p1, p2, p3, p4:

        @admin_cache_service.redis_cached_route("questions", ttl_seconds=60, scope="global")
        def get_huge_list():
            calls["count"] += 1
            return {"blob": "x" * 300_000}

        get_huge_list()
        get_huge_list()
        assert calls["count"] == 2  # Never stored >256 KB payload


def test_touch_session_throttle_and_session_revocation(sqlite_db):
    db, engine = sqlite_db
    fake = InMemoryFakeRedis()
    p1, p2, p3, p4 = _patch_fake_redis(fake)

    admin = Admin(
        id=uuid.uuid4(),
        email="sess.admin@quizverse.io",
        full_name="Session Admin",
        password_hash=auth_service.hash_password("Pass!123"),
        is_super_admin=False,
        status="active",
    )
    db.add(admin)
    db.commit()

    token_str, jti, _ = auth_service.create_access_token(admin)
    auth_service.create_session(
        db,
        admin_id=admin.id,
        token_jti=jti,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    )

    sql_log = []

    def before_cursor(conn, cursor, statement, parameters, context, executemany):
        sql_log.append(statement)

    event.listen(engine, "before_cursor_execute", before_cursor)
    try:
        with p1, p2, p3, p4:
            # First active check + touch hits DB once each
            assert auth_service.is_session_active(db, jti) is True
            auth_service.touch_session(db, jti)
            first_queries = len(sql_log)
            assert first_queries >= 2

            sql_log.clear()
            # Subsequent checks within 30s/60s window execute ZERO SQL queries
            for _ in range(5):
                assert auth_service.is_session_active(db, jti) is True
                auth_service.touch_session(db, jti)
            assert len(sql_log) == 0

            # Revoking purges cached session immediately
            assert auth_service.revoke_session(db, jti, admin.id) is True
            sql_log.clear()
            assert auth_service.is_session_active(db, jti) is False
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor)


def test_get_current_admin_rbac_redis_cache_zero_sql_and_invalidation(sqlite_db):
    db, engine = sqlite_db
    fake = InMemoryFakeRedis()
    p1, p2, p3, p4 = _patch_fake_redis(fake)

    perm_view = Permission(id=uuid.uuid4(), permission_name="question.view")
    perm_edit = Permission(id=uuid.uuid4(), permission_name="question.edit")
    role = Role(id=uuid.uuid4(), role_name="reviewer")
    admin = Admin(
        id=uuid.uuid4(),
        email="rbac.admin@quizverse.io",
        full_name="RBAC Admin",
        password_hash=auth_service.hash_password("Pass!123"),
        is_super_admin=False,
        status="active",
    )
    db.add_all([perm_view, perm_edit, role, admin])
    db.flush()
    db.add(RolePermission(role_id=role.id, permission_id=perm_view.id))
    db.add(AdminRole(admin_id=admin.id, role_id=role.id))
    db.commit()

    token_str, jti, _ = auth_service.create_access_token(admin)
    auth_service.create_session(
        db,
        admin_id=admin.id,
        token_jti=jti,
        expires_at=datetime.now(timezone.utc) + timedelta(hours=1),
    )
    creds = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token_str)

    sql_log = []

    def before_cursor(conn, cursor, statement, parameters, context, executemany):
        sql_log.append(statement)

    event.listen(engine, "before_cursor_execute", before_cursor)
    try:
        with p1, p2, p3, p4:
            # 1. Cold call populates Redis session + RBAC snapshot
            resolved_1 = asyncio.run(rbac_service.get_current_admin(credentials=creds, db=db))
            assert "question.view" in resolved_1._effective_permissions
            assert rbac_service.has_permission(db, resolved_1, "question.view") is True
            assert rbac_service.has_permission(db, resolved_1, "question.edit") is False

            # 2. Warm call executes ZERO SQL statements
            sql_log.clear()
            resolved_2 = asyncio.run(rbac_service.get_current_admin(credentials=creds, db=db))
            assert resolved_2.id == admin.id
            assert resolved_2._cached_role_names == ["reviewer"]
            assert "question.view" in resolved_2._effective_permissions
            assert len(sql_log) == 0

            # 3. Grant permission override + bump admin_rbac namespace -> picks up live permissions
            db.add(
                AdminPermissionOverride(
                    id=uuid.uuid4(),
                    admin_id=admin.id,
                    permission_id=perm_edit.id,
                    is_granted=True,
                )
            )
            db.commit()
            admin_cache_service.bump_cache_namespaces("admin_rbac", "auth_profile")

            resolved_3 = asyncio.run(rbac_service.get_current_admin(credentials=creds, db=db))
            assert "question.edit" in resolved_3._effective_permissions

            # 4. Disable admin + bump namespace -> immediately raises 403
            live_admin = db.query(Admin).filter(Admin.id == admin.id).first()
            live_admin.status = "disabled"
            db.commit()
            admin_cache_service.bump_cache_namespaces("admin_rbac", "auth_profile")

            with pytest.raises(HTTPException) as exc_info:
                asyncio.run(rbac_service.get_current_admin(credentials=creds, db=db))
            assert exc_info.value.status_code == 403
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor)
