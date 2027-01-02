"""Provision/revoke a native link-import capability and accept durable captures."""

from datetime import datetime, timedelta
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator
from sqlalchemy import String, cast, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import ClerkUser, get_current_user
from app.db import get_db
from app.grocery_sync import grocery_account_scope_id
from app.models.identity import AppUser
from app.models.recipe import ExtractionJob
from app.models.share_import import ShareImportCredential, ShareImportReceipt
from app.routers.extract import ExtractRequest, start_extraction_job
from app.share_credentials import SCOPE, TTL, get_share_credential, installation_hash, issue_token
from app.widget_credentials import utc_now

router = APIRouter(prefix="/api/share", tags=["share-import"])

MAX_SHARING_PHONES = 5


class CredentialRequest(BaseModel):
    installation_id: UUID
    location: str = Field(default="Guam", min_length=1, max_length=100)
    is_public: bool = False
    model_config = ConfigDict(extra="forbid")


class CredentialResponse(BaseModel):
    credential_id: UUID
    token: str
    account_scope_id: str
    expires_at: datetime
    location: str
    is_public: bool


class ImportRequest(BaseModel):
    capture_id: UUID
    url: str = Field(min_length=1, max_length=2048)
    # Older extensions omit these fields and retain their credential defaults.
    # New captures snapshot intent so a later preference change cannot publish
    # a previously private capture, or change its cost-estimate location.
    is_public: bool | None = None
    location: str | None = Field(default=None, min_length=1, max_length=100)
    # Sent only by the share card, after the person picked Public and tapped
    # Save. Older extensions published from a saved default without asking.
    public_confirmed: StrictBool = False
    model_config = ConfigDict(extra="forbid")

    @field_validator("url")
    @classmethod
    def validate_url(cls, value):
        value = value.strip()
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
        ):
            raise ValueError("A recipe http(s) link is required")
        return value


@router.post("/credentials", response_model=CredentialResponse, status_code=201)
async def provision(
    request: CredentialRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    if await db.scalar(select(AppUser.id).where(AppUser.id == user.id).with_for_update()) is None:
        raise HTTPException(404, "Account not found")
    now = utc_now()
    await db.execute(
        delete(ShareImportCredential).where(
            ShareImportCredential.app_user_id == user.id, ShareImportCredential.expires_at <= now
        )
    )
    digest = installation_hash(request.installation_id)
    credential = await db.scalar(
        select(ShareImportCredential)
        .where(
            ShareImportCredential.app_user_id == user.id,
            ShareImportCredential.installation_hash == digest,
        )
        .with_for_update()
    )
    if credential is None or credential.revoked_at is not None:
        # A new phone takes the place of the one used longest ago. That phone keeps any link
        # shared to it, and finishes it when the app is next opened.
        active = await db.scalars(
            select(ShareImportCredential)
            .where(
                ShareImportCredential.app_user_id == user.id,
                ShareImportCredential.revoked_at.is_(None),
            )
            .order_by(ShareImportCredential.issued_at.desc(), ShareImportCredential.id)
            .with_for_update()
        )
        for oldest in active.all()[MAX_SHARING_PHONES - 1 :]:
            oldest.revoked_at = now
    if credential is None:
        credential = ShareImportCredential(
            id=uuid4(), app_user_id=user.id, installation_hash=digest
        )
        db.add(credential)
    token, credential.token_hash = issue_token(credential.id)
    credential.scope = SCOPE
    credential.location = request.location
    # A credential never publishes by default; each capture chooses.
    credential.is_public = False
    credential.display_name = user.recipe_display_name[:200]
    credential.issued_at = now
    credential.expires_at = now + TTL
    credential.revoked_at = None
    await db.commit()
    response.headers["Cache-Control"] = "no-store"
    return CredentialResponse(
        credential_id=credential.id,
        token=token,
        account_scope_id=grocery_account_scope_id(user.id),
        expires_at=credential.expires_at,
        location=credential.location,
        is_public=credential.is_public,
    )


@router.delete("/session", status_code=204)
async def revoke(
    db: AsyncSession = Depends(get_db),
    credential: ShareImportCredential = Depends(get_share_credential),
):
    credential.revoked_at = utc_now()
    await db.commit()
    return Response(status_code=204)


@router.post("/imports", status_code=202)
async def submit(
    request: ImportRequest,
    db: AsyncSession = Depends(get_db),
    credential: ShareImportCredential = Depends(get_share_credential),
):
    existing = await db.get(ShareImportReceipt, (credential.app_user_id, request.capture_id))
    if existing:
        if existing.url != request.url:
            raise HTTPException(409, "Capture ID was already used for another link")
        return {
            "capture_id": str(request.capture_id),
            "job_id": str(existing.job_id) if existing.job_id else None,
            "recipe_id": str(existing.recipe_id) if existing.recipe_id else None,
            "replayed": True,
        }
    is_public = credential.is_public if request.is_public is None else request.is_public
    if is_public and not (request.is_public and request.public_confirmed):
        # Narrow already-issued legacy credentials too; disclosure acceptance
        # alone never authorizes publishing a different captured recipe.
        # start_extraction_job still requires the current disclosure.
        raise HTTPException(403, "Open Håfa to confirm making this recipe public")
    # Enqueue commits the job before its receipt. Count both durable records,
    # deduplicated by capture, while the account lock still serializes intake.
    # A crash in that gap must neither free budget nor block replay recovery.
    job_key = f"share:{request.capture_id}"
    recovering_job = await db.scalar(
        select(ExtractionJob.id).where(
            ExtractionJob.user_id == credential.app_user_id,
            ExtractionJob.idempotency_key == job_key,
        )
    )
    cutoff = utc_now() - timedelta(hours=1)
    recent_captures = select(cast(ShareImportReceipt.capture_id, String)).where(
            ShareImportReceipt.app_user_id == credential.app_user_id,
            ShareImportReceipt.created_at >= cutoff,
    ).union(
        select(func.substr(ExtractionJob.idempotency_key, 7)).where(
            ExtractionJob.user_id == credential.app_user_id,
            ExtractionJob.idempotency_key.like("share:%"),
            ExtractionJob.created_at >= cutoff,
        )
    )
    recent_count = await db.scalar(select(func.count()).select_from(recent_captures.subquery()))
    if recent_count >= 30 and recovering_job is None:
        raise HTTPException(
            429, "Sharing limit reached; try again later", headers={"Retry-After": "3600"}
        )
    credential_id = credential.id
    actor = ClerkUser(
        id=credential.app_user_id,
        clerk_user_id="share-extension",
        clerk_issuer="share-extension",
        clerk_environment="share-extension",
        first_name=credential.display_name,
    )
    result = await start_extraction_job(
        ExtractRequest(
            url=request.url,
            location=credential.location if request.location is None else request.location,
            is_public=is_public,
        ),
        idempotency_key=job_key,
        db=db,
        user=actor,
    )
    # The domain enqueue commits before returning. Reacquire the stable-user
    # lock for the receipt transaction; account deletion/revocation serialize.
    owner = await db.scalar(
        select(AppUser.id).where(AppUser.id == credential.app_user_id).with_for_update()
    )
    if owner is None:
        raise HTTPException(401, "Account no longer available")
    receipt = await db.get(ShareImportReceipt, (credential.app_user_id, request.capture_id))
    if receipt is None:
        db.add(
            ShareImportReceipt(
                app_user_id=credential.app_user_id,
                capture_id=request.capture_id,
                url=request.url,
                job_id=UUID(result["job_id"]) if result.get("job_id") else None,
                recipe_id=UUID(result["recipe_id"]) if result.get("recipe_id") else None,
            )
        )
    elif receipt.url != request.url:
        raise HTTPException(409, "Capture ID was already used for another link")
    # Sharing from a phone counts as using it, so it isn't the next one replaced.
    now = utc_now()
    await db.execute(
        update(ShareImportCredential)
        .where(
            ShareImportCredential.id == credential_id,
            ShareImportCredential.revoked_at.is_(None),
            ShareImportCredential.expires_at > now,
        )
        .values(issued_at=now)
    )
    await db.commit()
    return {
        "capture_id": str(request.capture_id),
        "job_id": result.get("job_id"),
        "recipe_id": result.get("recipe_id"),
        "replayed": False,
    }
