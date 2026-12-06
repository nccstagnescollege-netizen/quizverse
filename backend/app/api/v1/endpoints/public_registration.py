from typing import Optional, Dict, Any
from fastapi import APIRouter, Depends, Request, Path, status
from sqlalchemy.orm import Session

from backend.app.core.database import get_db
from backend.app.services.student_registration_service import StudentRegistrationService
from backend.app.services.admin_cache_service import redis_invalidate_after
from backend.app.services.auth_service import enforce_public_rate_limit, get_client_ip
from backend.app.schemas.invitation import (
    PublicInvitationValidationResponse,
    PublicRegistrationSubmitRequest,
    PublicRegistrationReceiptResponse,
)

router = APIRouter()


@router.get("/invitations/{token}/validate", response_model=PublicInvitationValidationResponse)
def validate_invitation_token(
    request: Request,
    token: str = Path(..., description="Cryptographically secure invitation token"),
    db: Session = Depends(get_db),
):
    """
    Public student entry point:
    Validates token hash against the database, checks active/expired/revoked/exhausted states,
    and returns registration form schema and basic quiz instructions.
    Does NOT leak internal student information.
    """
    client_ip = get_client_ip(request)
    enforce_public_rate_limit(
        scope="public_invite_validate",
        identifier=client_ip,
        max_requests=60,
        window_seconds=60,
        detail="Too many invitation validation requests. Please wait a minute and try again.",
    )
    return StudentRegistrationService.validate_public_token(db, token)


@router.post("/invitations/{token}/register", response_model=PublicRegistrationReceiptResponse, status_code=status.HTTP_201_CREATED)
@redis_invalidate_after("participants", "invitations", "dashboard")
def register_candidate_with_token(
    token: str = Path(..., description="Cryptographically secure invitation token"),
    req: PublicRegistrationSubmitRequest = ...,
    request: Request = None,
    db: Session = Depends(get_db),
):
    """
    Public candidate registration submission:
    - Atomically verifies token and quota capacity.
    - Validates required built-in and custom fields.
    - Prevents duplicate registration.
    - Upserts candidate and enrolls participant.
    - Logs usage attempt.
    - Returns registration confirmation receipt.
    """
    client_ip = get_client_ip(request)
    user_agent = request.headers.get("user-agent") if request else None
    enforce_public_rate_limit(
        scope="public_invite_register",
        identifier=f"{client_ip}:{token[:12]}",
        max_requests=20,
        window_seconds=60,
        detail="Too many registration attempts from this network. Please wait a minute and try again.",
    )

    return StudentRegistrationService.register_candidate(
        db=db,
        token=token,
        form_data=req.form_data,
        client_ip=client_ip,
        user_agent=user_agent,
    )
