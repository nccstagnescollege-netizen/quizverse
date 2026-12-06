import hashlib
import uuid
import time
from typing import Optional, Dict, Any, Tuple
from datetime import datetime, timedelta, timezone
import bcrypt
import jwt
from fastapi import HTTPException, Request, status
from sqlalchemy.orm import Session
from sqlalchemy import select, update
from backend.app.core.config import settings
from backend.app.core.logging import logger
from backend.app.core.redis import cache_delete, cache_get, cache_set, get_redis_client
from backend.app.models.auth_rbac import Admin, AdminSession
from backend.app.services.admin_cache_service import bump_cache_namespaces
from backend.app.services.audit_service import log_audit_event

_SESSION_CACHE_TTL_SECONDS = 30
_SESSION_TOUCH_THROTTLE_SECONDS = 60

def invalidate_session_cache(token_jti: Optional[str]) -> None:
    """Immediately purge cached session status and touch-throttle keys from Redis."""
    if not token_jti:
        return
    cache_delete(f"qv:sess_active:{token_jti}")
    cache_delete(f"qv:sess_touch:{token_jti}")

# In-memory fallback rate-limit stores (used only when Redis is unconfigured/unreachable)
_FAILED_ATTEMPTS: Dict[str, list] = {}
_PUBLIC_RATE_LIMITS: Dict[str, list] = {}
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_WINDOW_SECONDS = 900  # 15 minutes


def get_client_ip(request: Optional[Request]) -> str:
    """Resolve real client IP behind Render / reverse proxies (X-Forwarded-For first hop)."""
    if request is None:
        return "unknown"
    forwarded_for = request.headers.get("x-forwarded-for") if hasattr(request, "headers") else None
    if forwarded_for:
        first_hop = forwarded_for.split(",")[0].strip()
        if first_hop:
            return first_hop
    real_ip = request.headers.get("x-real-ip") if hasattr(request, "headers") else None
    if real_ip and real_ip.strip():
        return real_ip.strip()
    return request.client.host if request.client else "unknown"


def _rate_limit_redis_key(scope: str, key: str) -> str:
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:32]
    return f"qv:rl:{scope}:{digest}"


def _incr_redis_counter(redis_key: str, window_seconds: int) -> Optional[int]:
    """Increment a fixed-window counter in Redis with TTL safety, or return None on fallback."""
    client = get_redis_client()
    if not client:
        return None
    try:
        count = int(client.incr(redis_key))
        if count == 1 or client.ttl(redis_key) == -1:
            client.expire(redis_key, window_seconds)
        return count
    except Exception as e:
        logger.debug(f"Redis rate-limit counter fallback for '{redis_key}': {e}")
        return None


def enforce_public_rate_limit(
    scope: str,
    identifier: str,
    max_requests: int = 30,
    window_seconds: int = 60,
    detail: str = "Too many requests. Please slow down and try again shortly.",
) -> None:
    """
    Shared fixed-window rate limiter backed by Upstash Redis (falling back to RAM if unconfigured).
    Raises HTTP 429 Too Many Requests when threshold is exceeded.
    """
    rkey = _rate_limit_redis_key(scope, identifier)
    count = _incr_redis_counter(rkey, window_seconds)
    if count is not None:
        if count > max_requests:
            logger.warning(f"Public rate limit exceeded for scope [{scope}] identifier [{identifier}].")
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=detail,
            )
        return

    now = time.time()
    mem_key = f"{scope}:{identifier}"
    hits = [t for t in _PUBLIC_RATE_LIMITS.get(mem_key, []) if now - t < window_seconds]
    hits.append(now)
    _PUBLIC_RATE_LIMITS[mem_key] = hits
    if len(hits) > max_requests:
        logger.warning(f"Public rate limit exceeded (memory fallback) for scope [{scope}].")
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=detail,
        )


def hash_password(password: str) -> str:
    """Hash plaintext password using bcrypt with standard salt rounds."""
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password.encode("utf-8"), salt).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Safely verify plaintext password against hashed password."""
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except Exception as e:
        logger.warning(f"Password verification encountered error: {e}")
        return False


def check_rate_limit(key: str) -> None:
    """
    Check if an IP or email is currently rate-limited due to excessive failed attempts.
    Reads persistent counters from Upstash Redis (surviving Render restarts/wake-ups),
    with automatic in-memory fallback when Redis is unconfigured.
    """
    rkey = _rate_limit_redis_key("login", key)
    client = get_redis_client()
    if client:
        try:
            raw = client.get(rkey)
            if raw is not None and int(raw) >= MAX_FAILED_ATTEMPTS:
                logger.warning(f"Redis rate limit triggered for key [{key}]. Too many failed login attempts.")
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many failed login attempts. Account temporarily locked for 15 minutes. Please try again later.",
                )
            return
        except HTTPException:
            raise
        except Exception as e:
            logger.debug(f"Redis check_rate_limit fallback for key [{key}]: {e}")

    now = time.time()
    attempts = _FAILED_ATTEMPTS.get(key, [])
    valid_attempts = [t for t in attempts if now - t < LOCKOUT_WINDOW_SECONDS]
    _FAILED_ATTEMPTS[key] = valid_attempts

    if len(valid_attempts) >= MAX_FAILED_ATTEMPTS:
        logger.warning(f"Rate limit triggered for key [{key}]. Too many failed login attempts.")
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed login attempts. Account temporarily locked for 15 minutes. Please try again later.",
        )


def record_failed_attempt(key: str) -> None:
    """Record a failed login attempt in Redis (or in-memory fallback) for brute-force lockout."""
    rkey = _rate_limit_redis_key("login", key)
    if _incr_redis_counter(rkey, LOCKOUT_WINDOW_SECONDS) is not None:
        return

    now = time.time()
    if key not in _FAILED_ATTEMPTS:
        _FAILED_ATTEMPTS[key] = []
    _FAILED_ATTEMPTS[key].append(now)


def clear_failed_attempts(key: str) -> None:
    """Clear failed attempts in Redis and memory upon successful login."""
    rkey = _rate_limit_redis_key("login", key)
    cache_delete(rkey)
    if key in _FAILED_ATTEMPTS:
        del _FAILED_ATTEMPTS[key]


def create_access_token(
    admin: Admin,
    expires_delta: Optional[timedelta] = None,
    extra_claims: Optional[Dict[str, Any]] = None,
) -> Tuple[str, str, int]:
    """
    Generate a signed JWT access token for an administrator.
    Returns: (token_str, jti, expires_in_seconds)
    """
    jti = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    delta = expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    expire = now + delta
    expires_in = int(delta.total_seconds())

    payload = {
        "sub": str(admin.id),
        "admin_id": str(admin.id),
        "email": admin.email,
        "is_super_admin": admin.is_super_admin,
        "jti": jti,
        "iss": "quizverse-auth",
        "aud": "quizverse-api",
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }

    if extra_claims:
        payload.update(extra_claims)

    token = jwt.encode(
        payload,
        settings.effective_jwt_secret,
        algorithm=settings.JWT_ALGORITHM,
    )
    return token, jti, expires_in


def decode_token(token: str) -> Dict[str, Any]:
    """
    Decode and validate a JWT access token using the effective secret.
    Validates expiration, format, and cryptographic signature.
    """
    try:
        # PyJWT validates exp, iat by default
        payload = jwt.decode(
            token,
            settings.effective_jwt_secret,
            algorithms=[settings.JWT_ALGORITHM],
            options={"verify_aud": False},  # Allow Supabase / custom audiences flexibly
        )
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has expired. Please authenticate again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid or corrupted authentication token: {str(e)}",
            headers={"WWW-Authenticate": "Bearer"},
        )


def verify_access_token(token: str) -> Dict[str, Any]:
    """
    Decode and validate an access token. Alias for decode_token.
    """
    return decode_token(token)


def create_session(
    db: Session,
    admin_id: uuid.UUID,
    token_jti: str,
    expires_at: datetime,
    ip_address: Optional[str] = None,
    user_agent: Optional[str] = None,
) -> AdminSession:
    """Store an active session entry in admin_sessions."""
    session = AdminSession(
        id=uuid.uuid4(),
        admin_id=admin_id,
        token_jti=token_jti,
        ip_address=ip_address,
        user_agent=user_agent,
        is_revoked=False,
        expires_at=expires_at,
        created_at=datetime.now(timezone.utc),
        last_active_at=datetime.now(timezone.utc),
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return session


def is_session_active(db: Session, token_jti: str) -> bool:
    """
    Verify whether a session with the given JTI is active and not revoked.
    Uses a short-TTL (30s) Redis lookup when available to avoid per-request DB reads,
    and explicitly purges cached entries on logout/revocation.
    """
    cache_key = f"qv:sess_active:{token_jti}"
    now = datetime.now(timezone.utc)
    cached = cache_get(cache_key)
    if isinstance(cached, dict):
        if not cached.get("active"):
            return False
        exp_raw = cached.get("exp")
        if exp_raw:
            try:
                exp_dt = datetime.fromisoformat(exp_raw)
                if exp_dt.tzinfo is None:
                    exp_dt = exp_dt.replace(tzinfo=timezone.utc)
                return exp_dt >= now
            except Exception:
                pass

    session = db.query(AdminSession).filter(AdminSession.token_jti == token_jti).first()
    if not session:
        return False
    if session.is_revoked:
        cache_set(cache_key, {"active": False}, ttl_seconds=_SESSION_CACHE_TTL_SECONDS)
        return False
    # Ensure timezone comparison works cleanly
    expires_at = session.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=timezone.utc)
    if expires_at < now:
        cache_delete(cache_key)
        return False

    remaining = max(1, int((expires_at - now).total_seconds()))
    cache_set(
        cache_key,
        {"active": True, "exp": expires_at.isoformat()},
        ttl_seconds=min(_SESSION_CACHE_TTL_SECONDS, remaining),
    )
    return True


def touch_session(db: Session, token_jti: str) -> None:
    """
    Update last_active_at on active session, throttled via Redis to at most
    once every 60 seconds per active token_jti so GET traffic does not write to PostgreSQL.
    """
    client = get_redis_client()
    if client:
        try:
            acquired = client.set(
                f"qv:sess_touch:{token_jti}",
                "1",
                ex=_SESSION_TOUCH_THROTTLE_SECONDS,
                nx=True,
            )
            if not acquired:
                return
        except Exception:
            pass

    db.execute(
        update(AdminSession)
        .where(AdminSession.token_jti == token_jti)
        .values(last_active_at=datetime.now(timezone.utc))
    )
    db.commit()


def revoke_session(db: Session, token_jti: str, admin_id: Optional[uuid.UUID] = None) -> bool:
    """Revoke a single session by JTI."""
    session = db.query(AdminSession).filter(AdminSession.token_jti == token_jti).first()
    if session:
        session.is_revoked = True
        db.commit()
        invalidate_session_cache(token_jti)
        bump_cache_namespaces("admin_rbac", "auth_profile")
        log_audit_event(
            db,
            admin_id=admin_id or session.admin_id,
            action="admin.session_revoked",
            entity_type="admin_session",
            entity_id=str(session.id),
            details={"token_jti": token_jti},
        )
        return True
    invalidate_session_cache(token_jti)
    return False


def revoke_all_admin_sessions(db: Session, admin_id: uuid.UUID, revoking_admin_id: Optional[uuid.UUID] = None) -> int:
    """
    Immediately invalidate all active sessions for a target admin.
    Used when an admin is disabled, privileges are revoked, or an active session is manually killed.
    """
    result = db.query(AdminSession).filter(
        AdminSession.admin_id == admin_id,
        AdminSession.is_revoked == False,
    ).all()

    count = 0
    jtis = []
    for sess in result:
        sess.is_revoked = True
        jtis.append(sess.token_jti)
        count += 1
    db.commit()

    for jti in jtis:
        invalidate_session_cache(jti)
    bump_cache_namespaces("admin_rbac", "auth_profile")

    log_audit_event(
        db,
        admin_id=revoking_admin_id or admin_id,
        action="admin.all_sessions_revoked",
        entity_type="admin",
        entity_id=str(admin_id),
        details={"revoked_count": count},
    )
    return count
