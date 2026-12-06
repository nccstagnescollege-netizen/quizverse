import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session
from backend.app.core.database import get_db
from backend.app.models.auth_rbac import Admin, AdminSession, Role, AdminRole
from backend.app.schemas.auth import (
    LoginRequest,
    TokenResponse,
    AdminProfileResponse,
    ChangePasswordRequest,
    ChangePasswordResponse,
)
from backend.app.services.auth_service import (
    hash_password,
    verify_password,
    create_access_token,
    create_session,
    revoke_session,
    invalidate_session_cache,
    check_rate_limit,
    record_failed_attempt,
    clear_failed_attempts,
    decode_token,
)
from backend.app.services.rbac_service import get_current_admin, get_admin_effective_permissions
from backend.app.services.audit_service import log_audit_event
from backend.app.services.admin_cache_service import redis_cached_route, redis_invalidate_after
from backend.app.core.config import settings

router = APIRouter()


@router.post("/login", response_model=TokenResponse, summary="Administrator authentication")
async def login(
    request: Request,
    payload: LoginRequest,
    db: Session = Depends(get_db),
):
    """
    Authenticate an administrator with email and password.
    Enforces brute-force rate-limiting, session tracking, and audit logging.
    """
    client_ip = request.client.host if request.client else "unknown"
    rate_limit_key = f"{client_ip}:{payload.email.lower()}"

    # 1. Rate Limiting Check
    check_rate_limit(rate_limit_key)

    # 2. Admin Lookup
    admin = db.query(Admin).filter(Admin.email == payload.email.lower()).first()
    if admin and not admin.password_hash:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account uses external Supabase authentication provider.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if not admin or not admin.password_hash or not verify_password(payload.password, admin.password_hash):
        record_failed_attempt(rate_limit_key)
        # Log security audit for failed login attempt
        log_audit_event(
            db,
            admin_id=admin.id if admin else None,
            action="admin.login_failed",
            entity_type="admin",
            entity_id=str(admin.id) if admin else payload.email,
            details={"ip_address": client_ip, "reason": "Invalid credentials"},
            ip_address=client_ip,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # 3. Check Account Status
    if admin.status != "active":
        log_audit_event(
            db,
            admin_id=admin.id,
            action="admin.login_rejected_disabled",
            entity_type="admin",
            entity_id=str(admin.id),
            details={"ip_address": client_ip, "status": admin.status},
            ip_address=client_ip,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Administrator account is {admin.status}. Please contact the Super Administrator.",
        )

    # 4. Successful Authentication: clear rate limit counter
    clear_failed_attempts(rate_limit_key)

    # 5. Create JWT Access Token and Server-Side Session
    user_agent = request.headers.get("user-agent")
    token_str, jti, expires_in = create_access_token(admin)
    expires_at = datetime.now(timezone.utc) + (
        settings.ACCESS_TOKEN_EXPIRE_MINUTES and __import__("datetime").timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    )

    create_session(
        db,
        admin_id=admin.id,
        token_jti=jti,
        expires_at=expires_at,
        ip_address=client_ip,
        user_agent=user_agent,
    )

    # 6. Update last_login_at
    admin.last_login_at = datetime.now(timezone.utc)
    db.commit()

    # 7. Audit log
    log_audit_event(
        db,
        admin_id=admin.id,
        action="admin.login_success",
        entity_type="admin",
        entity_id=str(admin.id),
        details={"ip_address": client_ip, "token_jti": jti},
        ip_address=client_ip,
    )

    # 8. Resolve roles & permissions
    roles = [r.role_name for r in admin.roles] if admin.roles else []
    permissions = sorted(list(get_admin_effective_permissions(db, admin)))

    user_profile = AdminProfileResponse(
        id=admin.id,
        email=admin.email,
        full_name=admin.full_name,
        status=admin.status,
        is_super_admin=admin.is_super_admin,
        roles=roles,
        permissions=permissions,
        last_login_at=admin.last_login_at,
        created_at=admin.created_at,
    )

    return TokenResponse(
        access_token=token_str,
        token_type="bearer",
        expires_in=expires_in,
        jti=jti,
        user=user_profile,
    )


@router.post("/logout", summary="Administrator logout & session invalidation")
@redis_invalidate_after("auth_profile", "admin_rbac")
async def logout(
    request: Request,
    current_admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """
    Log out the current administrator, revoking their active session token immediately.
    """
    auth_header = request.headers.get("authorization", "")
    token = auth_header.replace("Bearer ", "").strip()
    client_ip = request.client.host if request.client else "unknown"

    try:
        payload = decode_token(token)
        jti = payload.get("jti")
        if jti:
            revoke_session(db, jti, current_admin.id)
    except Exception:
        pass

    log_audit_event(
        db,
        admin_id=current_admin.id,
        action="admin.logout",
        entity_type="admin",
        entity_id=str(current_admin.id),
        details={"ip_address": client_ip},
        ip_address=client_ip,
    )

    return {"success": True, "message": "Successfully logged out and session revoked."}


@router.get("/me", response_model=AdminProfileResponse, summary="Get current administrator profile")
@redis_cached_route("auth_profile", ttl_seconds=120, scope="admin")
async def get_me(
    current_admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """
    Retrieve authenticated administrator details, including roles and resolved permissions.
    """
    cached_roles = getattr(current_admin, "_cached_role_names", None)
    roles = cached_roles if cached_roles is not None else (
        [r.role_name for r in current_admin.roles] if current_admin.roles else []
    )
    cached_perms = getattr(current_admin, "_effective_permissions", None)
    permissions = sorted(
        list(cached_perms if cached_perms is not None else get_admin_effective_permissions(db, current_admin))
    )

    return AdminProfileResponse(
        id=current_admin.id,
        email=current_admin.email,
        full_name=current_admin.full_name,
        status=current_admin.status,
        is_super_admin=current_admin.is_super_admin,
        roles=roles,
        permissions=permissions,
        last_login_at=current_admin.last_login_at,
        created_at=current_admin.created_at,
    )


@router.post(
    "/change-password",
    response_model=ChangePasswordResponse,
    summary="Change current administrator password",
)
@redis_invalidate_after("auth_profile", "admin_rbac")
async def change_own_password(
    request: Request,
    payload: ChangePasswordRequest,
    current_admin: Admin = Depends(get_current_admin),
    db: Session = Depends(get_db),
):
    """
    Allows any authenticated administrator (User Admin or Super Admin) to update
    their own password after verifying their current password, revoking other active sessions.
    """
    client_ip = request.client.host if request.client else "unknown"

    if getattr(current_admin, "_from_rbac_cache", False):
        live_admin = db.query(Admin).filter(Admin.id == current_admin.id).first()
        if not live_admin:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Administrator account not found.",
            )
        current_admin = live_admin

    if not current_admin.password_hash:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Account uses an external authentication provider; password cannot be changed locally.",
        )

    if not verify_password(payload.current_password, current_admin.password_hash):
        log_audit_event(
            db,
            admin_id=current_admin.id,
            action="admin.password_change_failed",
            entity_type="admin",
            entity_id=str(current_admin.id),
            details={"ip_address": client_ip, "reason": "Incorrect current password"},
            ip_address=client_ip,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    if payload.new_password == payload.current_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from your current password.",
        )

    current_jti = None
    try:
        raw_token = request.headers.get("authorization", "").replace("Bearer ", "").strip()
        if raw_token:
            current_jti = decode_token(raw_token).get("jti")
    except Exception:
        current_jti = None

    current_admin.password_hash = hash_password(payload.new_password)
    current_admin.updated_at = datetime.now(timezone.utc)

    other_sessions_query = db.query(AdminSession).filter(
        AdminSession.admin_id == current_admin.id,
        AdminSession.is_revoked == False,
    )
    if current_jti:
        other_sessions_query = other_sessions_query.filter(AdminSession.token_jti != current_jti)

    other_sessions = other_sessions_query.all()
    for sess in other_sessions:
        sess.is_revoked = True

    db.commit()

    for sess in other_sessions:
        invalidate_session_cache(sess.token_jti)

    log_audit_event(
        db,
        admin_id=current_admin.id,
        action="admin.password_changed",
        entity_type="admin",
        entity_id=str(current_admin.id),
        details={"ip_address": client_ip, "revoked_other_sessions": len(other_sessions)},
        ip_address=client_ip,
    )

    return ChangePasswordResponse(
        success=True,
        message="Password updated successfully.",
        revoked_other_sessions=len(other_sessions),
    )
