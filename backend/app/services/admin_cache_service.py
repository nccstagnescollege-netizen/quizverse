"""
QUIZVERSE Admin & Dashboard Redis Cache Service
Eliminates repeated heavy PostgreSQL aggregations across admin pages using
namespace-versioned Redis keys with short TTLs and O(1) write invalidation.

Design invariants (Upstash Redis Free Tier safe):
- Every key has an explicit short-to-medium TTL (30s-300s).
- Payloads above 256 KB are skipped so large exports/lists never exhaust RAM.
- Write endpoints bump namespace version via INCR (no slow SCAN/KEYS calls).
- Gracefully falls back to direct PostgreSQL queries when Redis is unconfigured.
"""

import asyncio
import functools
import hashlib
import inspect
import json
from typing import Any, Callable, Dict, Optional

from fastapi import Request, Response
from fastapi.encoders import jsonable_encoder
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from backend.app.core.logging import logger
from backend.app.core.redis import cache_get, cache_set, get_redis_client
from backend.app.models.auth_rbac import Admin

_NAMESPACE_VERSION_TTL_SECONDS = 86400  # 24h ceiling so version keys never pile up
_MAX_CACHED_PAYLOAD_BYTES = 262_144  # 256 KB safety limit per cached response


def get_namespace_version(namespace: str) -> int:
    """Return the active monotonically increasing version number for a cache namespace."""
    client = get_redis_client()
    if not client:
        return 1
    ver_key = f"qv:ns:{namespace}:v"
    try:
        raw = client.get(ver_key)
        if raw is not None:
            return int(raw)
        client.set(ver_key, "1", ex=_NAMESPACE_VERSION_TTL_SECONDS, nx=True)
        return 1
    except Exception as e:
        logger.debug(f"Redis get_namespace_version fallback for '{namespace}': {e}")
        return 1


def bump_cache_namespaces(*namespaces: str) -> None:
    """
    Invalidate one or more cache namespaces in O(1) by incrementing their version counters.
    Previously cached keys become unreachable immediately and expire naturally via TTL.
    """
    if not namespaces:
        return
    client = get_redis_client()
    if not client:
        return
    for ns in set(namespaces):
        ver_key = f"qv:ns:{ns}:v"
        try:
            client.incr(ver_key)
            client.expire(ver_key, _NAMESPACE_VERSION_TTL_SECONDS)
        except Exception as e:
            logger.debug(f"Redis bump_cache_namespaces failed for '{ns}': {e}")


def _extract_admin(kwargs: Dict[str, Any]) -> Optional[Admin]:
    admin = kwargs.get("current_admin") or kwargs.get("admin")
    if isinstance(admin, Admin):
        return admin
    for v in kwargs.values():
        if isinstance(v, Admin):
            return v
    return None


def _resolve_scope_identifier(scope: str, kwargs: Dict[str, Any]) -> str:
    admin = _extract_admin(kwargs)
    if scope == "global":
        return "global"
    if scope == "admin":
        return f"admin:{admin.id}" if admin is not None else "anon"
    # "auto": super-admins share one global cache, scoped admins get per-admin isolation
    if admin is not None:
        return "super" if getattr(admin, "is_super_admin", False) else f"admin:{admin.id}"
    return "global"


def _serialize_route_params(kwargs: Dict[str, Any]) -> str:
    """Deterministically serialize query/path/filter arguments into a short SHA-256 digest."""
    skip_keys = {"db", "current_admin", "admin", "request", "response", "background_tasks"}
    filtered: Dict[str, Any] = {}
    for k, v in sorted(kwargs.items()):
        if k in skip_keys:
            continue
        if isinstance(v, (Session, AsyncSession, Request, Response, Admin)):
            continue
        filtered[k] = jsonable_encoder(v)
    if not filtered:
        return "default"
    canonical = json.dumps(filtered, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:20]


def _build_route_cache_key(
    namespace: str,
    scope: str,
    func_name: str,
    kwargs: Dict[str, Any],
) -> Optional[str]:
    client = get_redis_client()
    if not client:
        return None
    ver = get_namespace_version(namespace)
    scope_id = _resolve_scope_identifier(scope, kwargs)
    params_hash = _serialize_route_params(kwargs)
    return f"qv:adm:{namespace}:v{ver}:{scope_id}:{func_name}:{params_hash}"


def _write_cached_payload(key: str, result: Any, ttl_seconds: int) -> None:
    try:
        encoded = jsonable_encoder(result)
        serialized = json.dumps(encoded, separators=(",", ":"), default=str)
        if len(serialized.encode("utf-8")) > _MAX_CACHED_PAYLOAD_BYTES:
            return
        cache_set(key, encoded, ttl_seconds=ttl_seconds)
    except Exception as e:
        logger.debug(f"Redis write cache skipped for key '{key}': {e}")


def redis_cached_route(
    namespace: str,
    ttl_seconds: int = 60,
    scope: str = "auto",
) -> Callable:
    """
    Decorator for FastAPI GET endpoints that caches JSON responses in Redis.
    Placed BELOW `@router.get(...)` so FastAPI's DI and RBAC guards run before cache lookup.
    Supports both synchronous `def` and asynchronous `async def` handlers cleanly.
    """

    def decorator(func: Callable) -> Callable:
        if asyncio.iscoroutinefunction(func):

            @functools.wraps(func)
            async def async_wrapper(*args: Any, **kwargs: Any) -> Any:
                key = _build_route_cache_key(namespace, scope, func.__name__, kwargs)
                if key:
                    cached = cache_get(key)
                    if cached is not None:
                        return cached
                result = await func(*args, **kwargs)
                if key and result is not None:
                    _write_cached_payload(key, result, ttl_seconds)
                return result

            return async_wrapper

        @functools.wraps(func)
        def sync_wrapper(*args: Any, **kwargs: Any) -> Any:
            key = _build_route_cache_key(namespace, scope, func.__name__, kwargs)
            if key:
                cached = cache_get(key)
                if cached is not None:
                    return cached
            result = func(*args, **kwargs)
            if key and result is not None:
                _write_cached_payload(key, result, ttl_seconds)
            return result

        return sync_wrapper

    return decorator


def redis_invalidate_after(*namespaces: str) -> Callable:
    """
    Decorator for FastAPI mutation endpoints (`POST`/`PUT`/`PATCH`/`DELETE`) that bumps
    the specified cache namespaces in Redis immediately after a successful response.
    """

    def decorator(func: Callable) -> Callable:
        if asyncio.iscoroutinefunction(func):

            @functools.wraps(func)
            async def async_wrapper(*args: Any, **kwargs: Any) -> Any:
                result = await func(*args, **kwargs)
                bump_cache_namespaces(*namespaces)
                return result

            return async_wrapper

        @functools.wraps(func)
        def sync_wrapper(*args: Any, **kwargs: Any) -> Any:
            result = func(*args, **kwargs)
            bump_cache_namespaces(*namespaces)
            return result

        return sync_wrapper

    return decorator
