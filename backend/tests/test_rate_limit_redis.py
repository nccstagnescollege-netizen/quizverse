"""Tests for Redis-backed login & public registration rate limiting (`auth_service.py`)."""

from unittest.mock import patch

from fastapi import HTTPException
from starlette.requests import Request
import pytest

from backend.app.services import auth_service


class FakeRedisWithTTL:
    def __init__(self):
        self.store = {}
        self.ttls = {}

    def get(self, key):
        return self.store.get(key)

    def incr(self, key):
        val = int(self.store.get(key, 0)) + 1
        self.store[key] = str(val)
        return val

    def ttl(self, key):
        if key not in self.store:
            return -2
        return self.ttls.get(key, -1)

    def expire(self, key, seconds):
        if key in self.store:
            self.ttls[key] = seconds
            return True
        return False

    def delete(self, *keys):
        removed = 0
        for k in keys:
            if k in self.store:
                del self.store[k]
                self.ttls.pop(k, None)
                removed += 1
        return removed


def test_login_rate_limit_persists_in_redis_and_clears_on_success():
    fake = FakeRedisWithTTL()
    key = "203.0.113.10:admin@quizverse.io"

    with patch("backend.app.services.auth_service.get_redis_client", return_value=fake), patch(
        "backend.app.core.redis.get_redis_client", return_value=fake
    ):
        auth_service.clear_failed_attempts(key)
        for _ in range(auth_service.MAX_FAILED_ATTEMPTS):
            auth_service.check_rate_limit(key)
            auth_service.record_failed_attempt(key)

        # Verify TTL was set to 900s in Redis
        rkey = auth_service._rate_limit_redis_key("login", key)
        assert fake.ttls[rkey] == auth_service.LOCKOUT_WINDOW_SECONDS

        # Simulate backend restart / cleared RAM -> still blocked because counter is in Redis!
        auth_service._FAILED_ATTEMPTS.clear()
        with pytest.raises(HTTPException) as exc:
            auth_service.check_rate_limit(key)
        assert exc.value.status_code == 429

        # Successful login clears lockout immediately
        auth_service.clear_failed_attempts(key)
        auth_service.check_rate_limit(key)


def test_public_rate_limit_blocks_after_threshold():
    fake = FakeRedisWithTTL()
    with patch("backend.app.services.auth_service.get_redis_client", return_value=fake):
        for _ in range(3):
            auth_service.enforce_public_rate_limit(
                scope="public_invite_register",
                identifier="198.51.100.5:tok",
                max_requests=3,
                window_seconds=60,
            )
        with pytest.raises(HTTPException) as exc:
            auth_service.enforce_public_rate_limit(
                scope="public_invite_register",
                identifier="198.51.100.5:tok",
                max_requests=3,
                window_seconds=60,
            )
        assert exc.value.status_code == 429


def test_get_client_ip_prefers_x_forwarded_for():
    scope = {
        "type": "http",
        "headers": [(b"x-forwarded-for", b"198.51.100.42, 10.0.0.1")],
        "client": ("10.0.0.1", 12345),
    }
    req = Request(scope)
    assert auth_service.get_client_ip(req) == "198.51.100.42"
