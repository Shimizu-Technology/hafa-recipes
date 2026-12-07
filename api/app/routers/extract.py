"""Recipe extraction API endpoints."""

import base64
import re
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.ai_governance import ai_request_context
from app.auth import ClerkUser, get_current_user
from app.config import get_settings
from app.cover_jobs import cover_job_worker, enqueue_cover_job
from app.database_invariants import next_recipe_version_number
from app.db import get_db
from app.extraction_quota import consume_extraction_quota, refund_extraction_quota
from app.image_validation import ImageValidationError, validate_image_bytes
from app.job_worker import (
    ACTIVE_JOB_STATUSES,
    job_worker,
    should_retry_extraction_error,
)
from app.media_lifecycle import acquire_recipe_media_lock
from app.models.recipe import ExtractionJob, Recipe, RecipeVersion
from app.publishing import (
    PublishingDisclosureRequired,
    require_current_publishing_disclosure,
)
from app.recipe_derived_data import mark_fresh
from app.recipe_review import (
    ReviewAssessment,
    apply_recipe_review,
    assess_recipe_review,
    require_recipe_publishable,
    review_response_fields,
)
from app.recipe_visibility import new_recipe_is_public
from app.services import recipe_extractor, storage_service, video_service
from app.services.extractor import ExtractionProgress
from app.services.llm_client import ImageClassificationResult, llm_service
from app.services.nutrition import enrich_nutrition
from app.source_urls import canonicalize_source

MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024
MAX_OCR_TOTAL_BYTES = 40 * 1024 * 1024
MAX_PASTED_RECIPE_CHARS = 50_000
settings = get_settings()


class ExtractionJobCancelled(Exception):
    """Stop work when the persisted job has reached cancelled state."""


def _reextraction_review_failure(
    review: ReviewAssessment,
) -> tuple[str, str] | None:
    """Return a deterministic terminal error for unsafe replacement content."""

    if review.state == "source_incomplete":
        return (
            "SOURCE_INCOMPLETE",
            "The source did not contain enough recipe detail to replace your saved recipe.",
        )
    return None


def _normalized_idempotency_key(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized:
        raise HTTPException(status_code=400, detail="Idempotency-Key cannot be blank")
    return normalized


async def _commit_external_recipe(
    db: AsyncSession,
    recipe: Recipe,
    *,
    cover_result=None,
) -> tuple[Recipe, bool]:
    """Commit one external recipe or return the winner of a concurrent insert."""

    db.add(recipe)
    try:
        if cover_result is not None:
            await db.flush()
            enqueue_cover_job(db, recipe, cover_result)
        await db.commit()
        await db.refresh(recipe)
        cover_job_worker.wake()
        return recipe, False
    except IntegrityError:
        await db.rollback()
        existing = None
        if recipe.canonical_source_key:
            existing = await db.scalar(
                select(Recipe).where(
                    Recipe.user_id == recipe.user_id,
                    Recipe.canonical_source_key == recipe.canonical_source_key,
                )
            )
        if existing:
            return existing, True
        raise HTTPException(
            status_code=409,
            detail="The account changed while saving. Please sign in again and retry.",
        ) from None


def _without_external_thumbnail(extracted: dict | None) -> dict:
    """Copy extracted recipe data without retaining a short-lived source URL."""

    copied = dict(extracted or {})
    media = copied.get("media")
    if isinstance(media, dict):
        copied["media"] = dict(media)
        copied["media"].pop("thumbnail", None)
    return copied


def _with_thumbnail(extracted: dict | None, thumbnail_url: str) -> dict:
    """Return copied recipe data with its durable thumbnail URL synchronized."""

    copied = dict(extracted or {})
    media = copied.get("media")
    copied["media"] = dict(media) if isinstance(media, dict) else {}
    copied["media"]["thumbnail"] = thumbnail_url
    return copied


async def _upload_video_thumbnail(
    *,
    source_url: str,
    candidate_url: str | None,
    recipe_id: str,
) -> str | None:
    """Persist a video image, refreshing stale metadata before using a frame."""

    if not storage_service.is_enabled:
        print("⚠️ S3 not configured, skipping thumbnail recovery")
        return None

    if candidate_url:
        uploaded = await storage_service.upload_thumbnail_from_url(
            candidate_url,
            recipe_id,
        )
        if uploaded:
            return uploaded

    refreshed = await video_service.get_video_metadata_ytdlp(source_url)
    refreshed_url = refreshed.thumbnail
    if refreshed_url and refreshed_url != candidate_url:
        print("🔄 Retrying thumbnail with refreshed video metadata")
        uploaded = await storage_service.upload_thumbnail_from_url(
            refreshed_url,
            recipe_id,
        )
        if uploaded:
            return uploaded

    print("🎞️ Recovering thumbnail from a video frame")
    frame = await video_service.extract_thumbnail_frame(source_url)
    if not frame.success or not frame.image_data:
        print(f"⚠️ Thumbnail frame recovery unavailable: {frame.error_code}")
        return None
    return await storage_service.upload_thumbnail_from_bytes(
        frame.image_data,
        recipe_id,
        frame.content_type,
    )


def _validate_idempotent_job(
    job: ExtractionJob,
    *,
    job_kind: str,
    url: str,
    location: str,
    notes: str,
    is_public: bool,
    display_name: str | None = None,
    target_recipe_id: UUID | None = None,
) -> None:
    """Reject reuse of an idempotency key for a different operation."""
    if not _job_payload_matches(
        job,
        job_kind=job_kind,
        url=url,
        location=location,
        notes=notes,
        is_public=is_public,
        display_name=display_name,
        target_recipe_id=target_recipe_id,
    ):
        raise HTTPException(
            status_code=409,
            detail="Idempotency-Key was already used for a different request",
        )


def _job_payload_matches(
    job: ExtractionJob,
    *,
    job_kind: str,
    url: str,
    location: str,
    notes: str,
    is_public: bool,
    display_name: str | None = None,
    target_recipe_id: UUID | None = None,
) -> bool:
    """Compare the persisted request fields that affect extraction output."""
    return (
        job.job_kind == job_kind
        and job.url == url
        and job.location == location
        and job.notes == notes
        and job.requested_is_public == is_public
        and (display_name is None or job.requested_display_name == display_name)
        and job.target_recipe_id == target_recipe_id
    )


def _require_matching_active_job(
    job: ExtractionJob,
    *,
    job_kind: str,
    url: str,
    location: str,
    notes: str,
    is_public: bool,
    display_name: str | None = None,
    target_recipe_id: UUID | None = None,
) -> None:
    if not _job_payload_matches(
        job,
        job_kind=job_kind,
        url=url,
        location=location,
        notes=notes,
        is_public=is_public,
        display_name=display_name,
        target_recipe_id=target_recipe_id,
    ):
        raise HTTPException(
            status_code=409,
            detail=(
                "An extraction for this source is already running with different options. "
                "Cancel it before starting another."
            ),
        )


# Recipe.total_minutes is a 32-bit Integer column, and int() refuses very long digit strings.
MAX_TOTAL_MINUTES = 2_147_483_647


def _minutes_amount(digits: str) -> int:
    """Read a run of digits; anything too long to fit the column counts as out of range."""
    return int(digits) if len(digits) <= 10 else MAX_TOTAL_MINUTES + 1


def _parse_time_to_minutes(time_str: str) -> Optional[int]:
    """Parse time string like '30 minutes', '1 hour', '1h 30m' to minutes."""
    if not time_str:
        return None
    
    time_str = time_str.lower().strip()
    total_minutes = 0
    
    hours_match = re.search(r'(?<!\d)(\d+)\s*(?:hours?|hrs?|h)', time_str)
    if hours_match:
        total_minutes += _minutes_amount(hours_match.group(1)) * 60
    
    mins_match = re.search(r'(?<!\d)(\d+)\s*(?:minutes?|mins?|m(?!onth))', time_str)
    if mins_match:
        total_minutes += _minutes_amount(mins_match.group(1))
    
    if total_minutes == 0:
        num_match = re.search(r'(\d+)', time_str)
        if num_match:
            total_minutes = _minutes_amount(num_match.group(1))
    
    return total_minutes if 0 < total_minutes <= MAX_TOTAL_MINUTES else None


def _compute_total_minutes(extracted: dict) -> Optional[int]:
    """Compute total_minutes from extracted recipe data for SQL filtering."""
    if not extracted:
        return None
    
    times = extracted.get("times") or {}
    total_time = times.get("total") or extracted.get("total_time")
    
    if total_time:
        return _parse_time_to_minutes(str(total_time))
    
    return None


def _generate_reextract_change_summary(old_extracted: dict, new_extracted: dict) -> str:
    """Generate a detailed change summary for re-extraction."""
    if not old_extracted or not new_extracted:
        return "Re-extracted with AI"
    
    changes = []
    
    # Compare title
    old_title = old_extracted.get("title", "")
    new_title = new_extracted.get("title", "")
    if old_title != new_title:
        old_short = old_title[:30] + "..." if len(old_title) > 30 else old_title
        new_short = new_title[:30] + "..." if len(new_title) > 30 else new_title
        changes.append(f'Title: "{old_short}" → "{new_short}"')
    
    # Compare servings
    old_servings = old_extracted.get("servings")
    new_servings = new_extracted.get("servings")
    if old_servings != new_servings:
        changes.append(f"Servings: {old_servings or 'none'} → {new_servings or 'none'}")
    
    # Compare ingredients in detail
    old_ingredients = old_extracted.get("ingredients", [])
    new_ingredients = new_extracted.get("ingredients", [])
    if old_ingredients != new_ingredients:
        ing_changes = _compare_ingredients_detail(old_ingredients, new_ingredients)
        changes.extend(ing_changes)
    
    # Compare steps in detail
    old_steps = old_extracted.get("steps", [])
    new_steps = new_extracted.get("steps", [])
    if old_steps != new_steps:
        step_changes = _compare_steps_detail(old_steps, new_steps)
        changes.extend(step_changes)
    
    # Compare times
    old_times = old_extracted.get("times") or {}
    new_times = new_extracted.get("times") or {}
    if old_times != new_times:
        time_changes = []
        for key, label in [("prep", "prep"), ("cook", "cook"), ("total", "total")]:
            if old_times.get(key) != new_times.get(key):
                time_changes.append(label)
        if time_changes:
            changes.append(f"Times: {', '.join(time_changes)}")
    
    # Compare nutrition
    old_nutrition = old_extracted.get("nutrition", {}).get("perServing", {})
    new_nutrition = new_extracted.get("nutrition", {}).get("perServing", {})
    if old_nutrition != new_nutrition:
        changes.append("Updated nutrition info")
    
    if not changes:
        return "Re-extracted with AI (no significant changes)"
    
    # Limit to 6 changes to avoid overly long summaries
    if len(changes) > 6:
        return "Re-extracted with AI:\n" + "\n".join(changes[:6]) + f"\n... and {len(changes) - 6} more"
    
    return "Re-extracted with AI:\n" + "\n".join(changes)


def _compare_ingredients_detail(old_ingredients: list, new_ingredients: list) -> list:
    """Compare ingredient lists and return detailed changes."""
    changes = []
    
    # Build lookup by name for comparison
    old_by_name = {ing.get("name", "").lower(): ing for ing in old_ingredients}
    new_by_name = {ing.get("name", "").lower(): ing for ing in new_ingredients}
    
    old_names = set(old_by_name.keys())
    new_names = set(new_by_name.keys())
    
    # Find added ingredients
    added = new_names - old_names
    if added:
        if len(added) <= 2:
            for name in list(added)[:2]:
                for ing in new_ingredients:
                    if ing.get("name", "").lower() == name:
                        changes.append(f"Added: {ing.get('name')}")
                        break
        else:
            changes.append(f"Added {len(added)} ingredients")
    
    # Find removed ingredients
    removed = old_names - new_names
    if removed:
        if len(removed) <= 2:
            for name in list(removed)[:2]:
                for ing in old_ingredients:
                    if ing.get("name", "").lower() == name:
                        changes.append(f"Removed: {ing.get('name')}")
                        break
        else:
            changes.append(f"Removed {len(removed)} ingredients")
    
    # Find modified ingredients
    common = old_names & new_names
    modified = []
    for name in common:
        old_ing = old_by_name[name]
        new_ing = new_by_name[name]
        if old_ing != new_ing:
            for ing in new_ingredients:
                if ing.get("name", "").lower() == name:
                    modified.append(ing.get("name"))
                    break
    
    if modified:
        if len(modified) <= 2:
            for name in modified[:2]:
                changes.append(f"Modified: {name}")
        else:
            changes.append(f"Modified {len(modified)} ingredients")
    
    return changes


def _compare_steps_detail(old_steps: list, new_steps: list) -> list:
    """Compare step lists and return detailed changes."""
    changes = []
    
    old_count = len(old_steps)
    new_count = len(new_steps)
    
    if new_count > old_count:
        changes.append(f"Added {new_count - old_count} step(s)")
    elif new_count < old_count:
        changes.append(f"Removed {old_count - new_count} step(s)")
    
    # Check for modified steps
    min_count = min(old_count, new_count)
    modified_steps = []
    for i in range(min_count):
        if old_steps[i] != new_steps[i]:
            modified_steps.append(i + 1)
    
    if modified_steps:
        if len(modified_steps) <= 3:
            changes.append(f"Modified step(s): {', '.join(map(str, modified_steps))}")
        else:
            changes.append(f"Modified {len(modified_steps)} steps")
    
    return changes
router = APIRouter(prefix="/api", tags=["extraction"])


async def _user_can_access_job(db: AsyncSession, job: ExtractionJob | None, user: ClerkUser) -> bool:
    """Return True when a job belongs to the user.

    Legacy jobs created before migration 015 have a NULL user_id. To avoid stranding
    in-flight clients during deploy, claim those unowned jobs on the first
    authenticated poll/cancel. If the job already links to a recipe, only the
    recipe owner may claim it.
    """
    if not job:
        return False

    if job.user_id == user.id:
        return True

    if job.user_id is not None:
        return False

    if job.recipe_id:
        recipe_result = await db.execute(select(Recipe.user_id).where(Recipe.id == job.recipe_id))
        recipe_user_id = recipe_result.scalar_one_or_none()
        if recipe_user_id and recipe_user_id != user.id:
            return False

    claim_result = await db.execute(
        update(ExtractionJob)
        .where(
            ExtractionJob.id == job.id,
            ExtractionJob.user_id.is_(None),
        )
        .values(user_id=user.id, updated_at=datetime.utcnow())
        .returning(ExtractionJob.id)
    )

    if not claim_result.scalar_one_or_none():
        await db.rollback()
        return False

    await db.commit()
    await db.refresh(job)
    return job.user_id == user.id


# Request/Response models
class ExtractRequest(BaseModel):
    """Request to extract a recipe from URL."""
    url: str = Field(min_length=1, max_length=2_048)
    location: str = Field(default="Guam", min_length=1, max_length=100)
    notes: str = Field(default="", max_length=4_000)
    quick_check: bool = False  # If true, only check for existing
    # Omitted: the account's default for new recipes applies (public unless they chose private).
    is_public: bool | None = None


class ExtractResponse(BaseModel):
    """Response from extraction."""
    id: UUID
    recipe: dict
    is_existing: bool = False


class JobStatusResponse(BaseModel):
    """Status of an extraction job."""
    id: UUID
    url: str
    job_kind: Literal["extract", "reextract"] = "extract"
    location: str
    notes: str
    requested_is_public: bool = False
    status: Literal["queued", "claimed", "processing", "completed", "failed", "cancelled", "expired"]
    progress: int
    current_step: str
    message: str
    recipe_id: Optional[UUID] = None
    error_message: Optional[str] = None
    error_code: Optional[str] = None
    attempt_count: int = 0
    max_attempts: int = 3
    next_attempt_at: Optional[datetime] = None
    low_confidence: bool = False  # True if extraction quality is uncertain
    confidence_warning: Optional[str] = None  # Warning message for user
    can_save_draft: bool = False
    review_state: Optional[Literal["source_incomplete", "needs_review", "ready"]] = None
    review_summary: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    completed_at: Optional[datetime] = None


@router.post("/extract", response_model=ExtractResponse)
async def extract_recipe(
    request: ExtractRequest,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Extract a recipe from a video URL.
    
    Supports TikTok, YouTube, and Instagram videos.
    
    If the user already has a recipe with this URL, returns the existing recipe.
    """
    original_url = request.url.strip()
    url = await video_service.normalize_url(original_url)
    canonical_source = canonicalize_source(url)
    url = canonical_source.url
    
    # Check for existing recipe FROM THIS USER
    result = await db.execute(
        select(Recipe)
        .where(
            Recipe.user_id == user.id,
            or_(
                Recipe.canonical_source_key == canonical_source.key
                if canonical_source.key
                else Recipe.source_url == url,
                Recipe.source_url.in_({original_url, url}),
            ),
        )
        .order_by(Recipe.canonical_source_key.is_(None), Recipe.created_at)
        .limit(1)
    )
    existing = result.scalar_one_or_none()
    
    if existing:
        return ExtractResponse(
            id=existing.id,
            recipe=existing.extracted,
            is_existing=True
        )
    
    # Quick check mode - just return not found
    if request.quick_check:
        raise HTTPException(
            status_code=404,
            detail="Recipe not found"
        )

    request = request.model_copy(update={"is_public": await new_recipe_is_public(db, user.id, request.is_public)})
    if request.is_public:
        # Refuse before spending quota or extraction time, as /extract/async does. The save
        # below checks again under the account lock; release it while the extraction runs.
        await require_current_publishing_disclosure(db, user.id)
        await db.commit()

    await consume_extraction_quota(user)

    # Detect platform
    platform = video_service.detect_platform(url)
    
    if platform == "web":
        # Website extraction (recipe blogs, etc.)
        from app.services.website import website_service
        
        extraction_result = await website_service.extract(
            url=url,
            location=request.location,
            notes=request.notes
        )
        
        if not extraction_result.success:
            # Website service already provides friendly error messages
            raise HTTPException(
                status_code=400 if extraction_result.error_type == "invalid_url" else 500,
                detail=extraction_result.error or "We couldn't extract a recipe from this website.",
            )
        
        extracted_recipe = mark_fresh(
            extraction_result.recipe,
            "nutrition",
            "cost",
            "tags",
            "times",
            source="ai_extraction",
        )
        extracted_recipe = await enrich_nutrition(extracted_recipe, user_id=user.id,
            preserve_source=extraction_result.extraction_method == "website-jsonld")
        # Save to database
        new_recipe = Recipe(
            source_url=url,
            canonical_source_key=canonical_source.key,
            source_type="website",
            raw_text=extraction_result.raw_text,
            extracted=extracted_recipe,
            thumbnail_url=extraction_result.thumbnail_url,
            extraction_method=extraction_result.extraction_method,
            extraction_quality=extraction_result.extraction_quality,
            has_audio_transcript=False,
            user_id=user.id,
            extractor_display_name=user.recipe_display_name,
            is_public=request.is_public,
            total_minutes=_compute_total_minutes(extracted_recipe),
        )
        apply_recipe_review(new_recipe, extracted_recipe)
        if new_recipe.is_public:
            require_recipe_publishable(new_recipe)
            await require_current_publishing_disclosure(db, user.id)
        
        new_recipe, raced_existing = await _commit_external_recipe(db, new_recipe)
        if raced_existing:
            return ExtractResponse(
                id=new_recipe.id,
                recipe=new_recipe.extracted,
                is_existing=True,
            )
        
        # Upload thumbnail to S3 for permanent storage
        if extraction_result.thumbnail_url:
            s3_url = await storage_service.upload_thumbnail_from_url(
                extraction_result.thumbnail_url,
                str(new_recipe.id)
            )
            if s3_url:
                new_recipe.thumbnail_url = s3_url
                if new_recipe.extracted and "media" in new_recipe.extracted:
                    new_recipe.extracted["media"]["thumbnail"] = s3_url
                await db.commit()
                await db.refresh(new_recipe)
        
        return ExtractResponse(
            id=new_recipe.id,
            recipe=new_recipe.extracted,
            is_existing=False
        )
    
    # Video extraction (TikTok, YouTube, Instagram)
    extraction_result = await recipe_extractor.extract(
        url=url,
        location=request.location,
        notes=request.notes
    )
    
    if not extraction_result.success:
        # Use friendly error if available
        error_detail = extraction_result.friendly_error or extraction_result.error or "Extraction failed"
        raise HTTPException(
            status_code=500,
            detail=error_detail
        )
    
    extracted_recipe = _without_external_thumbnail(
        mark_fresh(
            extraction_result.recipe,
            "nutrition",
            "cost",
            "tags",
            "times",
            source="ai_extraction",
        )
    )
    extracted_recipe = await enrich_nutrition(extracted_recipe, user_id=user.id)
    # Save to database with user_id and display name
    new_recipe = Recipe(
        source_url=url,
        canonical_source_key=canonical_source.key,
        source_type=platform,
        raw_text=extraction_result.raw_text,
        extracted=extracted_recipe,
        thumbnail_url=None,
        extraction_method=extraction_result.extraction_method,
        extraction_quality=extraction_result.extraction_quality,
        has_audio_transcript=extraction_result.has_audio_transcript,
        user_id=user.id,  # Assign to current user
        extractor_display_name=user.recipe_display_name,  # Store display name for attribution
        is_public=request.is_public,
        total_minutes=_compute_total_minutes(extracted_recipe),
    )
    apply_recipe_review(
        new_recipe,
        extracted_recipe,
        source_evidence=extraction_result.source_evidence,
    )
    if new_recipe.is_public:
        require_recipe_publishable(new_recipe)
        await require_current_publishing_disclosure(db, user.id)
    
    new_recipe, raced_existing = await _commit_external_recipe(db, new_recipe, cover_result=extraction_result)
    if raced_existing:
        return ExtractResponse(
            id=new_recipe.id,
            recipe=new_recipe.extracted,
            is_existing=True,
        )
    
    # Only app-owned URLs are durable enough to save as recipe images.
    if (new_recipe.extracted.get("media") or {}).get("coverSelection"):
        return ExtractResponse(id=new_recipe.id, recipe=new_recipe.extracted, is_existing=False)
    s3_url = await _upload_video_thumbnail(
        source_url=url,
        candidate_url=extraction_result.thumbnail_url,
        recipe_id=str(new_recipe.id),
    )
    if s3_url:
        new_recipe.thumbnail_url = s3_url
        new_recipe.extracted = _with_thumbnail(new_recipe.extracted, s3_url)
        flag_modified(new_recipe, "extracted")
        await db.commit()
        await db.refresh(new_recipe)
    
    return ExtractResponse(
        id=new_recipe.id,
        recipe=new_recipe.extracted,
        is_existing=False
    )


@router.post("/extract/async")
async def start_extraction_job(
    request: ExtractRequest,
    idempotency_key: Annotated[
        str | None,
        Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ] = None,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Start an async extraction job.
    
    Returns immediately with a job ID that can be polled for status.
    URLs are normalized (e.g., TikTok short URLs resolved) before storing.
    """
    from app.services.video import VideoService
    
    request = request.model_copy(update={"is_public": await new_recipe_is_public(db, user.id, request.is_public)})
    original_url = request.url.strip()
    idempotency_key = _normalized_idempotency_key(idempotency_key)

    if request.is_public:
        await require_current_publishing_disclosure(db, user.id)
    
    # Normalize the URL (resolve TikTok short URLs, etc.)
    url = await VideoService.normalize_url(original_url)
    canonical_source = canonicalize_source(url)
    url = canonical_source.url
    print(f"📎 Normalized URL: {original_url} → {url}")

    if idempotency_key:
        idempotent_result = await db.execute(
            select(ExtractionJob).where(
                ExtractionJob.user_id == user.id,
                ExtractionJob.idempotency_key == idempotency_key,
            )
        )
        idempotent_job = idempotent_result.scalar_one_or_none()
        if idempotent_job:
            _validate_idempotent_job(
                idempotent_job,
                job_kind="extract",
                url=url,
                location=request.location,
                notes=request.notes,
                is_public=request.is_public,
                display_name=user.recipe_display_name,
            )
            return {
                "job_id": str(idempotent_job.id),
                "status": idempotent_job.status,
                "recipe_id": str(idempotent_job.recipe_id) if idempotent_job.recipe_id else None,
                "is_existing": True,
            }
    
    # Check for existing recipe FROM THIS USER (check both original and normalized)
    result = await db.execute(
        select(Recipe)
        .where(
            Recipe.user_id == user.id,
            or_(
                Recipe.canonical_source_key == canonical_source.key
                if canonical_source.key
                else Recipe.source_url == url,
                Recipe.source_url.in_({original_url, url}),
            ),
        )
        .order_by(Recipe.canonical_source_key.is_(None), Recipe.created_at)
        .limit(1)
    )
    existing = result.scalar_one_or_none()
    
    if existing:
        return {
            "job_id": None,
            "status": "completed",
            "recipe_id": str(existing.id),
            "is_existing": True
        }
    
    # Check for an existing extraction job for this URL from this user
    job_result = await db.execute(
        select(ExtractionJob)
        .where(
            or_(ExtractionJob.url == original_url, ExtractionJob.url == url),
            ExtractionJob.user_id == user.id,
            ExtractionJob.job_kind == "extract",
        )
        .order_by(ExtractionJob.created_at.desc())
        .limit(1)
    )
    existing_job = job_result.scalar_one_or_none()
    
    if existing_job:
        if existing_job.status in ACTIVE_JOB_STATUSES:
            _require_matching_active_job(
                existing_job,
                job_kind="extract",
                url=url,
                location=request.location,
                notes=request.notes,
                is_public=request.is_public,
                display_name=user.recipe_display_name,
            )
            return {
                "job_id": str(existing_job.id),
                "status": existing_job.status,
                "message": "Extraction already in progress"
            }
    
    quota_token = await consume_extraction_quota(user)

    # Create new job record
    job_id = uuid4()
    
    # Store job in database
    job = ExtractionJob(
        id=job_id,
        url=url,
        user_id=user.id,
        location=request.location,
        notes=request.notes,
        status="queued",
        job_kind="extract",
        requested_is_public=request.is_public,
        requested_display_name=user.recipe_display_name,
        idempotency_key=idempotency_key,
        progress=0,
        current_step="queued",
        message="Queued for extraction",
        max_attempts=settings.job_max_attempts,
        next_attempt_at=datetime.now(timezone.utc),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.job_expiry_hours),
    )

    try:
        db.add(job)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        # A concurrent request already admitted this work; this one is a replay.
        await refund_extraction_quota(user, quota_token)
        if idempotency_key:
            idempotent_result = await db.execute(
                select(ExtractionJob).where(
                    ExtractionJob.user_id == user.id,
                    ExtractionJob.idempotency_key == idempotency_key,
                )
            )
            idempotent_job = idempotent_result.scalar_one_or_none()
            if idempotent_job:
                _validate_idempotent_job(
                    idempotent_job,
                    job_kind="extract",
                    url=url,
                    location=request.location,
                    notes=request.notes,
                    is_public=request.is_public,
                    display_name=user.recipe_display_name,
                )
                return {
                    "job_id": str(idempotent_job.id),
                    "status": idempotent_job.status,
                    "recipe_id": (
                        str(idempotent_job.recipe_id) if idempotent_job.recipe_id else None
                    ),
                    "is_existing": True,
                }
        race_result = await db.execute(
            select(ExtractionJob)
            .where(
                ExtractionJob.user_id == user.id,
                ExtractionJob.url == url,
                ExtractionJob.job_kind == "extract",
                ExtractionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
            )
            .order_by(ExtractionJob.created_at.desc())
            .limit(1)
        )
        raced_job = race_result.scalar_one_or_none()
        if not raced_job:
            raise
        _require_matching_active_job(
            raced_job,
            job_kind="extract",
            url=url,
            location=request.location,
            notes=request.notes,
            is_public=request.is_public,
            display_name=user.recipe_display_name,
        )
        return {
            "job_id": str(raced_job.id),
            "status": raced_job.status,
            "message": "Extraction already in progress",
        }

    job_worker.wake()
    
    return {
        "job_id": str(job_id),
        "status": "queued",
        "message": "Extraction queued"
    }


async def run_extraction_job(
    job_id: str,
    url: str,
    location: str,
    notes: str,
    user_id: str,  # User ID for the recipe
    user_display_name: str = "A Håfa cook",  # Display name for attribution
    is_public: bool = False,  # Private unless the user explicitly publishes it
    lease_token: str | None = None,
):
    """Background task to run extraction."""
    from app.db.database import AsyncSessionLocal
    
    async with AsyncSessionLocal() as db:
        try:
            # Update progress callback
            async def update_progress(progress):
                job_result = await db.execute(
                    select(ExtractionJob)
                    .where(
                        ExtractionJob.id == job_id,
                        ExtractionJob.lease_token == lease_token,
                    )
                    .execution_options(populate_existing=True)
                )
                job = job_result.scalar_one_or_none()
                if not job or job.status == "cancelled":
                    raise ExtractionJobCancelled
                job.progress = progress.progress
                job.current_step = progress.step
                job.message = progress.message
                job.heartbeat_at = datetime.now(timezone.utc)
                job.leased_until = datetime.now(timezone.utc) + timedelta(
                    seconds=settings.job_lease_seconds
                )
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
            
            # Detect platform and run appropriate extraction
            platform = video_service.detect_platform(url)
            
            if platform == "web":
                # Website extraction
                from app.services.website import website_service
                
                await update_progress(ExtractionProgress(
                    step="fetching",
                    progress=20,
                    message="Fetching webpage..."
                ))
                
                result = await website_service.extract(
                    url=url,
                    location=location,
                    notes=notes
                )
                platform = "website"  # Use "website" as source_type
            else:
                # Video extraction (TikTok, YouTube, Instagram)
                result = await recipe_extractor.extract(
                    url=url,
                    location=location,
                    notes=notes,
                    progress_callback=update_progress
                )
            
            # Get job record
            job_result = await db.execute(
                select(ExtractionJob)
                .where(
                    ExtractionJob.id == job_id,
                    ExtractionJob.lease_token == lease_token,
                )
                .execution_options(populate_existing=True)
            )
            job = job_result.scalar_one_or_none()
            
            if not job:
                print(f"❌ Job {job_id} not found")
                return
            
            # Check if job was cancelled before saving (early check)
            if job.status == "cancelled":
                print(f"🚫 Job {job_id} was cancelled - not saving recipe")
                return
            
            if result.success:
                # CRITICAL: Re-check cancellation status with FRESH data before saving
                # This prevents race condition where cancel comes in during extraction
                # Use a new query with execution_options to get fresh data from DB
                fresh_job_result = await db.execute(
                    select(ExtractionJob)
                    .where(
                        ExtractionJob.id == job_id,
                        ExtractionJob.lease_token == lease_token,
                    )
                    .execution_options(populate_existing=True)
                )
                job = fresh_job_result.scalar_one_or_none()
                
                if not job or job.status == "cancelled":
                    print(f"🚫 Job {job_id} was cancelled during extraction - not saving recipe")
                    return
                
                # Add confidence info to extracted JSON if low confidence
                extracted_data = result.recipe.copy() if result.recipe else {}
                if result.low_confidence:
                    extracted_data['lowConfidence'] = True
                    extracted_data['confidenceWarning'] = result.confidence_warning
                extracted_data = mark_fresh(
                    extracted_data,
                    "nutrition",
                    "cost",
                    "tags",
                    "times",
                    source="ai_extraction",
                )
                extracted_data = await enrich_nutrition(extracted_data, user_id=user_id,
                    preserve_source=result.extraction_method == "website-jsonld")
                job = (await db.execute(select(ExtractionJob).where(
                    ExtractionJob.id == job_id, ExtractionJob.lease_token == lease_token
                ).execution_options(populate_existing=True))).scalar_one_or_none()
                if not job or job.status == "cancelled":
                    return
                if platform != "website":
                    extracted_data = _without_external_thumbnail(extracted_data)
                
                # Keep a copy of extracted_data before any DB operations
                # This protects against session state issues
                saved_extracted = dict(extracted_data)
                
                # Save recipe WITH USER ID and display name
                canonical_source_key = canonicalize_source(url).key
                new_recipe = Recipe(
                    source_url=url,
                    canonical_source_key=canonical_source_key,
                    source_type=platform,
                    raw_text=result.raw_text,
                    extracted=extracted_data,
                    thumbnail_url=(result.thumbnail_url if platform == "website" else None),
                    extraction_method=result.extraction_method,
                    extraction_quality=result.extraction_quality,
                    has_audio_transcript=result.has_audio_transcript,
                    user_id=user_id,  # Assign to user
                    extractor_display_name=user_display_name,  # Store display name
                    is_public=is_public,
                    total_minutes=_compute_total_minutes(extracted_data),
                )
                review = apply_recipe_review(
                    new_recipe,
                    extracted_data,
                    source_evidence=getattr(result, "source_evidence", None),
                )
                if new_recipe.is_public:
                    require_recipe_publishable(new_recipe)
                    await require_current_publishing_disclosure(db, user_id)
                extracted_data = dict(new_recipe.extracted)
                saved_extracted = dict(extracted_data)
                db.add(new_recipe)
                try:
                    await db.flush()
                except IntegrityError:
                    await db.rollback()
                    existing_recipe = None
                    if canonical_source_key:
                        existing_recipe = await db.scalar(
                            select(Recipe).where(
                                Recipe.user_id == user_id,
                                Recipe.canonical_source_key == canonical_source_key,
                            )
                        )
                    raced_job = await db.scalar(
                        select(ExtractionJob)
                        .where(
                            ExtractionJob.id == job_id,
                            ExtractionJob.lease_token == lease_token,
                        )
                        .with_for_update()
                    )
                    if not existing_recipe or not raced_job:
                        raise
                    raced_job.recipe_id = existing_recipe.id
                    raced_job.status = "completed"
                    raced_job.progress = 100
                    raced_job.current_step = "complete"
                    raced_job.message = "Recipe was already in your collection"
                    raced_job.completed_at = datetime.now(timezone.utc)
                    raced_job.lease_token = None
                    raced_job.leased_until = None
                    await db.commit()
                    return
                # Commit the recipe and durable job link atomically. If the
                # process exits afterward, stale recovery completes this job
                # instead of creating a duplicate recipe.
                job.recipe_id = new_recipe.id
                cover_job = enqueue_cover_job(db, new_recipe, result, parent_job_id=job.id)
                await db.commit()
                cover_job_worker.wake()
                await db.refresh(new_recipe)
                
                # Check AGAIN after commit - if cancelled during save, delete the recipe
                post_save_job_result = await db.execute(
                    select(ExtractionJob)
                    .where(ExtractionJob.id == job_id)
                    .execution_options(populate_existing=True)
                )
                job = post_save_job_result.scalar_one_or_none()
                if job and job.status == "cancelled":
                    print(f"🚫 Job {job_id} was cancelled during save - deleting recipe {new_recipe.id}")
                    await db.execute(delete(ExtractionJob).where(ExtractionJob.job_kind == "cover", ExtractionJob.target_recipe_id == new_recipe.id))
                    await db.delete(new_recipe)
                    job.recipe_id = None
                    await db.commit()
                    return
                if not job or job.lease_token != lease_token:
                    # Another worker owns this lease now. It will observe the
                    # durable recipe link and complete without duplicating it.
                    return
                
                # Upload thumbnail to S3 for permanent storage. Video platform
                # URLs are never retained because their CDN signatures expire.
                if cover_job is None and (result.thumbnail_url or platform != "website"):
                    await update_progress(ExtractionProgress(
                        step="saving",
                        progress=85,
                        message="Saving thumbnail..."
                    ))
                    if platform == "website":
                        s3_url = await storage_service.upload_thumbnail_from_url(
                            result.thumbnail_url,
                            str(new_recipe.id),
                        )
                    else:
                        s3_url = await _upload_video_thumbnail(
                            source_url=url,
                            candidate_url=result.thumbnail_url,
                            recipe_id=str(new_recipe.id),
                        )
                    if s3_url:
                        # Update recipe with S3 URL using saved_extracted to preserve lowConfidence
                        new_recipe.thumbnail_url = s3_url
                        saved_extracted = _with_thumbnail(saved_extracted, s3_url)
                        new_recipe.extracted = saved_extracted
                        flag_modified(new_recipe, 'extracted')
                        await db.commit()
                
                # Update job as completed (only NOW, after everything is done)
                # Set completion message based on confidence
                if review.state != "ready":
                    completion_msg = "Recipe saved. Some details may need a quick check."
                else:
                    completion_msg = "Recipe extracted successfully!"
                
                await update_progress(ExtractionProgress(
                    step="complete",
                    progress=100,
                    message=completion_msg
                ))

                terminal_job_result = await db.execute(
                    select(ExtractionJob)
                    .where(
                        ExtractionJob.id == job_id,
                        ExtractionJob.lease_token == lease_token,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                job = terminal_job_result.scalar_one_or_none()
                if not job:
                    raise ExtractionJobCancelled

                job.status = "completed"
                job.progress = 100
                job.current_step = "complete"
                job.message = completion_msg
                job.recipe_id = new_recipe.id
                job.completed_at = datetime.now(timezone.utc)
                job.low_confidence = review.state != "ready"
                job.confidence_warning = review.summary if review.state != "ready" else None
                job.lease_token = None
                job.leased_until = None
            else:
                # Use friendly error if available, otherwise raw error
                friendly_msg = result.friendly_error or result.error or "Extraction failed"
                job.error_message = friendly_msg  # Show friendly message to user
                error_code = result.error_code or "EXTRACTION_FAILED"
                job.error_code = error_code
                if should_retry_extraction_error(error_code):
                    await db.commit()
                    await job_worker.retry_or_fail(
                        job_id,
                        error_code,
                        expected_lease_token=lease_token,
                    )
                    return
                job.status = "failed"
                job.current_step = "error"
                job.message = friendly_msg
                job.completed_at = datetime.now(timezone.utc)
                job.lease_token = None
                job.leased_until = None
            
            job.updated_at = datetime.utcnow()
            await db.commit()
            
        except ExtractionJobCancelled:
            await db.rollback()
            cancelled_result = await db.execute(
                select(ExtractionJob).where(ExtractionJob.id == job_id).with_for_update()
            )
            cancelled_job = cancelled_result.scalar_one_or_none()
            if cancelled_job and cancelled_job.status == "cancelled" and cancelled_job.recipe_id:
                recipe_result = await db.execute(
                    select(Recipe).where(Recipe.id == cancelled_job.recipe_id)
                )
                cancelled_recipe = recipe_result.scalar_one_or_none()
                cancelled_job.recipe_id = None
                await db.flush()
                if cancelled_recipe:
                    await db.execute(delete(ExtractionJob).where(ExtractionJob.job_kind == "cover", ExtractionJob.target_recipe_id == cancelled_recipe.id))
                    await db.delete(cancelled_recipe)
                await db.commit()
        except PublishingDisclosureRequired:
            await db.rollback()
            raise
        except Exception as e:
            await db.rollback()
            print(f"❌ Extraction job {job_id} failed: {type(e).__name__}")
            await job_worker.retry_or_fail(
                job_id,
                type(e).__name__,
                expected_lease_token=lease_token,
            )


def _job_status_response(
    job: ExtractionJob,
    linked_recipe: Recipe | None = None,
) -> JobStatusResponse:
    """Build the shared owner-only job contract used by status and inbox views."""

    review_fields = (
        review_response_fields(linked_recipe, include_evidence=False)
        if linked_recipe
        else {}
    )
    return JobStatusResponse(
        id=job.id,
        url=job.url,
        job_kind=job.job_kind,
        location=job.location,
        notes=job.notes,
        requested_is_public=job.requested_is_public,
        status=job.status,
        progress=job.progress,
        current_step=job.current_step,
        message=job.message,
        recipe_id=job.recipe_id,
        error_message=job.error_message,
        error_code=job.error_code,
        attempt_count=job.attempt_count,
        max_attempts=job.max_attempts,
        next_attempt_at=job.next_attempt_at,
        low_confidence=job.low_confidence or False,
        confidence_warning=job.confidence_warning,
        can_save_draft=(
            job.job_kind == "extract"
            and job.status in {"failed", "expired"}
            and job.recipe_id is None
        ),
        review_state=review_fields.get("review_state"),
        review_summary=review_fields.get("review_summary"),
        created_at=job.created_at,
        updated_at=job.updated_at,
        completed_at=job.completed_at,
    )


@router.get("/jobs", response_model=list[JobStatusResponse])
async def list_extraction_jobs(
    limit: Annotated[int, Query(ge=1, le=20)] = 8,
    active_only: bool = False,
    include_cancelled: bool = True,
    job_kind: Optional[Literal["extract", "reextract"]] = None,
    idempotency_key: Annotated[str | None, Query(min_length=1, max_length=128)] = None,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """List the signed-in user's newest jobs for recovery and recent activity."""

    filters = [ExtractionJob.user_id == user.id, ExtractionJob.job_kind.in_(("extract", "reextract"))]
    if idempotency_key is not None:
        filters.append(ExtractionJob.idempotency_key == idempotency_key)
    if active_only:
        filters.append(ExtractionJob.status.in_(ACTIVE_JOB_STATUSES))
    elif not include_cancelled:
        filters.append(ExtractionJob.status != "cancelled")
    if job_kind:
        filters.append(ExtractionJob.job_kind == job_kind)

    result = await db.execute(
        select(ExtractionJob, Recipe)
        .outerjoin(Recipe, Recipe.id == ExtractionJob.recipe_id)
        .where(*filters)
        .order_by(ExtractionJob.created_at.desc(), ExtractionJob.id.desc())
        .limit(limit)
    )
    visible_jobs = []
    later_saved_sources = {}
    for job, linked_recipe in result.all():
        # Exact-key recovery must still find the original attempt, including
        # its failure. Activity suppression never changes the durable job.
        if idempotency_key is None and job.job_kind == "extract":
            source_key = canonicalize_source(job.url).key
            if (
                source_key
                and job.status in {"failed", "expired"}
                and job.recipe_id is None
                and source_key in later_saved_sources
                and later_saved_sources[source_key] > job.created_at
            ):
                continue
            if (
                source_key
                and job.status == "completed"
                and linked_recipe is not None
                and linked_recipe.user_id == user.id
                and linked_recipe.extraction_method != "source-draft"
                and linked_recipe.review_state != "source_incomplete"
                and canonicalize_source(linked_recipe.source_url).key == source_key
            ):
                later_saved_sources.setdefault(source_key, job.created_at)
        visible_jobs.append(_job_status_response(job, linked_recipe))
    # The window is newest-first, so any later success that could supersede a
    # failure is already in this window. Suppression may return fewer than limit.
    return visible_jobs


@router.get("/jobs/{job_id}", response_model=JobStatusResponse)
async def get_job_status(
    job_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Get the status of an extraction job."""
    result = await db.execute(
        select(ExtractionJob).where(ExtractionJob.id == job_id, ExtractionJob.job_kind.in_(("extract", "reextract")))
    )
    job = result.scalar_one_or_none()

    if not await _user_can_access_job(db, job, user):
        raise HTTPException(status_code=404, detail="Job not found")

    linked_recipe = None
    if job.recipe_id:
        linked_recipe = await db.scalar(select(Recipe).where(Recipe.id == job.recipe_id))
    return _job_status_response(job, linked_recipe)


@router.post("/jobs/{job_id}/save-draft")
async def save_failed_extraction_as_draft(
    job_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Keep a failed source as an editable private recipe without faking content."""

    job = await db.scalar(select(ExtractionJob).where(ExtractionJob.id == job_id))
    if not await _user_can_access_job(db, job, user):
        raise HTTPException(status_code=404, detail="Job not found")
    job = await db.scalar(
        select(ExtractionJob)
        .where(ExtractionJob.id == job_id, ExtractionJob.user_id == user.id)
        .with_for_update()
    )
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if job.job_kind != "extract":
        raise HTTPException(status_code=409, detail="Only new imports can be saved as drafts")
    if job.recipe_id:
        return {"recipe_id": str(job.recipe_id), "is_existing": True}
    if job.status not in {"failed", "expired"}:
        raise HTTPException(
            status_code=409,
            detail="The source can be saved after extraction finishes or fails",
        )

    canonical_source = canonicalize_source(job.url)
    existing = None
    if canonical_source.key:
        existing = await db.scalar(
            select(Recipe).where(
                Recipe.user_id == user.id,
                Recipe.canonical_source_key == canonical_source.key,
            )
        )
    if existing:
        job.recipe_id = existing.id
        job.updated_at = datetime.now(timezone.utc)
        await db.commit()
        return {"recipe_id": str(existing.id), "is_existing": True}

    platform = video_service.detect_platform(job.url)
    platform_label = {
        "tiktok": "TikTok",
        "youtube": "YouTube",
        "instagram": "Instagram",
        "web": "website",
    }.get(platform, "source")
    extracted = {
        "title": f"Saved {platform_label} recipe",
        "sourceUrl": job.url,
        "servings": None,
        "times": {},
        "components": [],
        "ingredients": [],
        "steps": [],
        "equipment": [],
        "notes": None,
        "tags": [],
        "media": {"thumbnail": None},
        "mealTypes": [],
        "totalEstimatedCost": None,
        "costLocation": job.location,
        "nutrition": {"perServing": {}, "total": {}},
    }
    recipe = Recipe(
        source_url=job.url,
        canonical_source_key=canonical_source.key,
        source_type="website" if platform == "web" else platform,
        raw_text=None,
        extracted=extracted,
        thumbnail_url=None,
        extraction_method="source-draft",
        extraction_quality="low",
        has_audio_transcript=False,
        user_id=user.id,
        extractor_display_name=user.recipe_display_name,
        is_public=False,
        total_minutes=None,
    )
    apply_recipe_review(recipe, extracted)
    try:
        async with db.begin_nested():
            db.add(recipe)
            await db.flush()
    except IntegrityError:
        existing = None
        if canonical_source.key:
            existing = await db.scalar(
                select(Recipe).where(
                    Recipe.user_id == user.id,
                    Recipe.canonical_source_key == canonical_source.key,
                )
            )
        if not existing:
            raise
        job.recipe_id = existing.id
        job.updated_at = datetime.now(timezone.utc)
        await db.commit()
        return {"recipe_id": str(existing.id), "is_existing": True}
    job.recipe_id = recipe.id
    job.message = "Source saved as a private draft"
    job.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return {"recipe_id": str(recipe.id), "is_existing": False}


@router.delete("/jobs/{job_id}")
async def cancel_job(
    job_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Cancel an extraction job.
    
    This marks the job as 'cancelled'. The background task will check this status
    and avoid saving the recipe if cancelled.
    """
    result = await db.execute(
        select(ExtractionJob)
        .where(ExtractionJob.id == job_id, ExtractionJob.job_kind.in_(("extract", "reextract")))
        .with_for_update()
    )
    job = result.scalar_one_or_none()
    
    if not await _user_can_access_job(db, job, user):
        raise HTTPException(status_code=404, detail="Job not found")
    
    if job.status == "cancelled":
        return {"message": "Job cancelled successfully", "job_id": str(job_id)}

    removable_failure = job.status in ("failed", "expired")
    if job.recipe_id or (job.status not in ACTIVE_JOB_STATUSES and not removable_failure):
        raise HTTPException(
            status_code=400, 
            detail=f"Cannot cancel job with status '{job.status}'"
        )
    
    # Mark as cancelled
    job.status = "cancelled"
    job.current_step = "cancelled"
    job.message = "Extraction cancelled by user"
    job.completed_at = datetime.now(timezone.utc)
    job.next_attempt_at = None
    job.lease_token = None
    job.leased_until = None
    job.updated_at = datetime.utcnow()
    await db.commit()
    
    print(f"🚫 Job {job_id} cancelled by user")
    
    return {"message": "Job cancelled successfully", "job_id": str(job_id)}


@router.get("/locations")
async def get_available_locations():
    """Get list of available locations for cost estimation."""
    return {
        "locations": [
            {"code": "guam", "name": "Guam", "description": "25-40% higher than mainland US"},
            {"code": "hawaii", "name": "Hawaii", "description": "20-30% higher than mainland US"},
            {"code": "us", "name": "US Average", "description": "Standard baseline pricing"},
            {"code": "uk", "name": "United Kingdom", "description": "UK pricing (converted to USD)"},
            {"code": "canada", "name": "Canada", "description": "Similar to US pricing"},
            {"code": "australia", "name": "Australia", "description": "AUD converted to USD"},
            {"code": "japan", "name": "Japan", "description": "Yen converted to USD"},
            {"code": "eu", "name": "European Union", "description": "Euro converted to USD"},
        ],
        "default": "Guam"
    }


class ReExtractAsyncRequest(BaseModel):
    """Request to re-extract a recipe asynchronously."""
    location: str = Field(default="Guam", min_length=1, max_length=100)


@router.post("/re-extract/{recipe_id}/async")
async def start_re_extraction_job(
    recipe_id: UUID,
    request: ReExtractAsyncRequest,
    idempotency_key: Annotated[
        str | None,
        Header(alias="Idempotency-Key", min_length=1, max_length=128),
    ] = None,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Start an async re-extraction job for an existing recipe.
    
    Returns immediately with a job ID that can be polled for status.
    Only allowed for recipe owners or admin users.
    """
    # Fetch the recipe
    result = await db.execute(select(Recipe).where(Recipe.id == recipe_id))
    recipe = result.scalar_one_or_none()
    
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    
    # Check permissions: owner or admin
    is_owner = recipe.user_id == user.id
    is_admin = user.is_admin
    
    if not is_owner and not is_admin:
        raise HTTPException(
            status_code=403, 
            detail="You don't have permission to re-extract this recipe"
        )
    
    # Check if recipe can be re-extracted
    if not recipe.source_url or recipe.source_url.startswith("manual://"):
        raise HTTPException(
            status_code=400,
            detail="Cannot re-extract manual recipes. Please edit them directly."
        )

    idempotency_key = _normalized_idempotency_key(idempotency_key)
    if idempotency_key:
        idempotent_result = await db.execute(
            select(ExtractionJob).where(
                ExtractionJob.user_id == user.id,
                ExtractionJob.idempotency_key == idempotency_key,
            )
        )
        idempotent_job = idempotent_result.scalar_one_or_none()
        if idempotent_job:
            _validate_idempotent_job(
                idempotent_job,
                job_kind="reextract",
                url=recipe.source_url,
                location=request.location,
                notes="",
                is_public=recipe.is_public,
                target_recipe_id=recipe_id,
            )
            return {
                "job_id": str(idempotent_job.id),
                "status": idempotent_job.status,
                "recipe_id": str(recipe_id),
                "is_existing": True,
            }

    job_result = await db.execute(
        select(ExtractionJob)
        .where(
            ExtractionJob.target_recipe_id == recipe_id,
            ExtractionJob.job_kind == "reextract",
            ExtractionJob.user_id == user.id,
        )
        .order_by(ExtractionJob.created_at.desc())
        .limit(1)
    )
    existing_job = job_result.scalar_one_or_none()
    
    if existing_job:
        if existing_job.status in ACTIVE_JOB_STATUSES:
            _require_matching_active_job(
                existing_job,
                job_kind="reextract",
                url=recipe.source_url,
                location=request.location,
                notes="",
                is_public=recipe.is_public,
                target_recipe_id=recipe_id,
            )
            return {
                "job_id": str(existing_job.id),
                "status": existing_job.status,
                "message": "Re-extraction already in progress"
            }
    
    quota_token = await consume_extraction_quota(user)

    # Create new job record
    job_id = uuid4()
    
    job = ExtractionJob(
        id=job_id,
        url=recipe.source_url,
        user_id=user.id,
        location=request.location,
        notes="",
        status="queued",
        job_kind="reextract",
        target_recipe_id=recipe_id,
        requested_display_name=user.recipe_display_name,
        requested_is_public=recipe.is_public,
        idempotency_key=idempotency_key,
        progress=0,
        current_step="queued",
        message="Queued for re-extraction",
        max_attempts=settings.job_max_attempts,
        next_attempt_at=datetime.now(timezone.utc),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=settings.job_expiry_hours),
    )

    try:
        db.add(job)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        # A concurrent request already admitted this work; this one is a replay.
        await refund_extraction_quota(user, quota_token)
        if idempotency_key:
            idempotent_result = await db.execute(
                select(ExtractionJob).where(
                    ExtractionJob.user_id == user.id,
                    ExtractionJob.idempotency_key == idempotency_key,
                )
            )
            idempotent_job = idempotent_result.scalar_one_or_none()
            if idempotent_job:
                _validate_idempotent_job(
                    idempotent_job,
                    job_kind="reextract",
                    url=recipe.source_url,
                    location=request.location,
                    notes="",
                    is_public=recipe.is_public,
                    target_recipe_id=recipe_id,
                )
                return {
                    "job_id": str(idempotent_job.id),
                    "status": idempotent_job.status,
                    "recipe_id": str(recipe_id),
                    "is_existing": True,
                }
        race_result = await db.execute(
            select(ExtractionJob)
            .where(
                ExtractionJob.user_id == user.id,
                ExtractionJob.target_recipe_id == recipe_id,
                ExtractionJob.job_kind == "reextract",
                ExtractionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
            )
            .order_by(ExtractionJob.created_at.desc())
            .limit(1)
        )
        raced_job = race_result.scalar_one_or_none()
        if not raced_job:
            raise
        _require_matching_active_job(
            raced_job,
            job_kind="reextract",
            url=recipe.source_url,
            location=request.location,
            notes="",
            is_public=recipe.is_public,
            target_recipe_id=recipe_id,
        )
        return {
            "job_id": str(raced_job.id),
            "status": raced_job.status,
            "message": "Re-extraction already in progress",
            "recipe_id": str(recipe_id),
        }

    job_worker.wake()
    
    return {
        "job_id": str(job_id),
        "status": "queued",
        "message": "Re-extraction queued",
        "recipe_id": str(recipe_id)
    }


async def run_re_extraction_job(
    job_id: str,
    recipe_id: str,
    source_url: str,
    location: str,
    user_id: str,
    lease_token: str | None = None,
):
    """Background task to run re-extraction and update existing recipe."""
    from app.db.database import AsyncSessionLocal
    
    async with AsyncSessionLocal() as db:
        try:
            # Update progress callback
            async def update_progress(progress):
                job_result = await db.execute(
                    select(ExtractionJob)
                    .where(
                        ExtractionJob.id == job_id,
                        ExtractionJob.lease_token == lease_token,
                    )
                    .execution_options(populate_existing=True)
                )
                job = job_result.scalar_one_or_none()
                if not job or job.status == "cancelled":
                    raise ExtractionJobCancelled
                job.progress = progress.progress
                job.current_step = progress.step
                job.message = progress.message
                job.heartbeat_at = datetime.now(timezone.utc)
                job.leased_until = datetime.now(timezone.utc) + timedelta(
                    seconds=settings.job_lease_seconds
                )
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
            
            # Get the existing recipe
            recipe_result = await db.execute(
                select(Recipe).where(Recipe.id == recipe_id)
            )
            recipe = recipe_result.scalar_one_or_none()
            
            if not recipe:
                raise Exception(f"Recipe {recipe_id} not found")
            starting_content_revision = int(recipe.content_revision or 1)
            
            # Detect platform and run appropriate extraction
            platform = video_service.detect_platform(source_url)
            
            if platform == "web":
                # Website extraction (recipe blogs, etc.)
                from app.services.website import website_service
                
                await update_progress(ExtractionProgress(
                    step="fetching",
                    progress=20,
                    message="Fetching webpage..."
                ))
                
                result = await website_service.extract(
                    url=source_url,
                    location=location,
                    notes=""
                )
            else:
                # Video extraction (TikTok, YouTube, Instagram) - with audio for best quality
                result = await recipe_extractor.extract(
                    url=source_url,
                    location=location,
                    notes="",
                    progress_callback=update_progress
                )
            
            # Get job record
            job_result = await db.execute(
                select(ExtractionJob)
                .where(
                    ExtractionJob.id == job_id,
                    ExtractionJob.lease_token == lease_token,
                )
                .execution_options(populate_existing=True)
            )
            job = job_result.scalar_one_or_none()
            
            if not job:
                print(f"❌ Re-extraction job {job_id} not found")
                return

            if job.status == "cancelled":
                return
            
            if result.success:
                new_extracted = result.recipe
                final_extracted = mark_fresh(
                    dict(new_extracted),
                    "nutrition",
                    "cost",
                    "tags",
                    "times",
                    source="ai_reextraction",
                )
                final_extracted = await enrich_nutrition(final_extracted, user_id=user_id,
                    preserve_source=result.extraction_method == "website-jsonld")
                if result.low_confidence:
                    final_extracted['lowConfidence'] = True
                    final_extracted['confidenceWarning'] = result.confidence_warning
                    print(f"🔴 Setting lowConfidence=True for recipe {recipe.id}")
                else:
                    final_extracted.pop('lowConfidence', None)
                    final_extracted.pop('confidenceWarning', None)
                candidate_review = assess_recipe_review(
                    final_extracted,
                    source_type=recipe.source_type,
                    extraction_method=result.extraction_method,
                    content_revision=starting_content_revision + 1,
                    source_evidence=getattr(result, "source_evidence", None),
                )
                review_failure = _reextraction_review_failure(candidate_review)
                if review_failure:
                    error_code, error_message = review_failure
                    job.status = "failed"
                    job.current_step = "error"
                    job.message = error_message
                    job.error_message = error_message
                    job.error_code = error_code
                    job.low_confidence = True
                    job.confidence_warning = candidate_review.summary
                    job.completed_at = datetime.now(timezone.utc)
                    job.lease_token = None
                    job.leased_until = None
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()
                    return

                # Match deletion's media -> row lock ordering, and keep the
                # thumbnail write inside the successful revision boundary.
                await acquire_recipe_media_lock(db, recipe_id)
                terminal_job_result = await db.execute(
                    select(ExtractionJob)
                    .where(
                        ExtractionJob.id == job_id,
                        ExtractionJob.lease_token == lease_token,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                job = terminal_job_result.scalar_one_or_none()
                if not job:
                    raise ExtractionJobCancelled

                recipe_result = await db.execute(
                    select(Recipe)
                    .where(
                        Recipe.id == recipe_id,
                        func.coalesce(Recipe.content_revision, 1)
                        == starting_content_revision,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
                recipe = recipe_result.scalar_one_or_none()
                if not recipe:
                    conflict_message = (
                        "The recipe changed while re-extraction was running, so your newer "
                        "edits were preserved."
                    )
                    job.status = "failed"
                    job.current_step = "error"
                    job.message = conflict_message
                    job.error_message = conflict_message
                    job.error_code = "RECIPE_CHANGED"
                    job.completed_at = datetime.now(timezone.utc)
                    job.lease_token = None
                    job.leased_until = None
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()
                    return

                uploaded_thumbnail_url = None
                keep_video_cover = bool(recipe.thumbnail_url and platform in video_service.SUPPORTED_PLATFORMS)
                if result.thumbnail_url and not keep_video_cover:
                    s3_url = await storage_service.upload_thumbnail_from_url_locked(
                        result.thumbnail_url,
                        str(recipe.id),
                    )
                    if s3_url:
                        uploaded_thumbnail_url = s3_url
                        if "media" in final_extracted:
                            final_extracted["media"] = dict(
                                final_extracted.get("media", {})
                            )
                            final_extracted["media"]["thumbnail"] = s3_url

                next_version = await next_recipe_version_number(db, recipe.id)
                old_extracted = dict(recipe.extracted) if recipe.extracted else {}
                old_thumbnail = recipe.thumbnail_url
                if not recipe.original_extracted and recipe.extracted:
                    recipe.original_extracted = recipe.extracted.copy()
                change_summary = _generate_reextract_change_summary(
                    old_extracted,
                    new_extracted,
                )
                version = RecipeVersion(
                    recipe_id=recipe.id,
                    version_number=next_version,
                    extracted=old_extracted,
                    thumbnail_url=old_thumbnail,
                    review_state=recipe.review_state,
                    extraction_evidence=recipe.extraction_evidence,
                    content_revision=recipe.content_revision,
                    change_type="re-extract",
                    change_summary=change_summary,
                    created_by=user_id,
                )
                db.add(version)
                final_thumbnail_url = uploaded_thumbnail_url or recipe.thumbnail_url
                # Re-extract recipe facts without reverting a selected/user
                # cover to the platform thumbnail or an expiring source URL.
                final_extracted = _with_thumbnail(final_extracted, final_thumbnail_url) if final_thumbnail_url else _without_external_thumbnail(final_extracted)

                # Now apply ALL changes to the recipe object at once
                print(f"🔵 Final extracted has lowConfidence = {final_extracted.get('lowConfidence')}")
                print(f"🔵 Final extracted keys = {list(final_extracted.keys())}")
                
                recipe.raw_text = result.raw_text
                recipe.thumbnail_url = final_thumbnail_url
                recipe.extraction_method = result.extraction_method
                recipe.extraction_quality = result.extraction_quality
                recipe.has_audio_transcript = result.has_audio_transcript
                review = apply_recipe_review(
                    recipe,
                    final_extracted,
                    increment_revision=True,
                    source_evidence=getattr(result, "source_evidence", None),
                )
                final_extracted = recipe.extracted
                if recipe.is_public:
                    require_recipe_publishable(recipe)
                    if not recipe.user_id:
                        raise HTTPException(
                            status_code=409,
                            detail="Public recipe has no publishing owner",
                        )
                    await require_current_publishing_disclosure(db, recipe.user_id)
                
                # Mark as modified for SQLAlchemy
                flag_modified(recipe, 'extracted')
                
                if review.state != "ready":
                    completion_msg = "Recipe updated. Some details may need a quick check."
                else:
                    completion_msg = "Recipe re-extracted successfully!"

                # Recipe, version snapshot, and terminal job transition commit
                # atomically so stale recovery cannot create another version.
                job.status = "completed"
                job.progress = 100
                job.current_step = "complete"
                job.message = completion_msg
                job.recipe_id = recipe.id
                job.completed_at = datetime.now(timezone.utc)
                job.low_confidence = review.state != "ready"
                job.confidence_warning = review.summary if review.state != "ready" else None
                job.lease_token = None
                job.leased_until = None
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
                print(f"🟣 After SINGLE commit, lowConfidence = {recipe.extracted.get('lowConfidence')}")
                return
            else:
                # Use friendly error if available, otherwise raw error
                friendly_msg = result.friendly_error or result.error or "Re-extraction failed"
                job.error_message = friendly_msg  # Show friendly message to user
                error_code = result.error_code or "REEXTRACTION_FAILED"
                job.error_code = error_code
                if should_retry_extraction_error(error_code):
                    await db.commit()
                    await job_worker.retry_or_fail(
                        job_id,
                        error_code,
                        expected_lease_token=lease_token,
                    )
                    return
                job.status = "failed"
                job.current_step = "error"
                job.message = friendly_msg
                job.completed_at = datetime.now(timezone.utc)
                job.lease_token = None
                job.leased_until = None
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
            
        except ExtractionJobCancelled:
            await db.rollback()
        except PublishingDisclosureRequired:
            await db.rollback()
            raise
        except Exception as e:
            await db.rollback()
            print(f"❌ Re-extraction job {job_id} failed: {type(e).__name__}")
            await job_worker.retry_or_fail(
                job_id,
                type(e).__name__,
                expected_lease_token=lease_token,
            )


# ============================================================================
# OCR EXTRACTION ENDPOINT
# ============================================================================

class OCRExtractionResponse(BaseModel):
    """Response from OCR extraction."""
    success: bool
    recipe: Optional[dict] = None
    error: Optional[str] = None
    model_used: Optional[str] = None
    latency_seconds: Optional[float] = None


class ClassifiedOCRExtractionResponse(OCRExtractionResponse):
    """Add image-only classification fields without changing text responses."""

    error_code: Optional[str] = None
    input_classification: Optional[str] = None


class TextExtractionResponse(OCRExtractionResponse):
    """Response containing a recipe draft extracted from pasted text."""


def _classification_failure_response(
    classification_result: ImageClassificationResult,
) -> ClassifiedOCRExtractionResponse | None:
    """Translate a fail-closed image classification into recovery guidance."""

    if not classification_result.success:
        return ClassifiedOCRExtractionResponse(
            success=False,
            error=(
                "We couldn't verify that these images contain readable recipe text. "
                "Try clearer screenshots or enter the recipe manually."
            ),
            error_code="IMAGE_CLASSIFICATION_UNAVAILABLE",
            model_used=classification_result.model_used,
        )

    classification = classification_result.classification
    messages = {
        "dish_photo": (
            "This looks like a food photo, not a recipe document. Choose screenshots, "
            "recipe cards, or cookbook pages that show ingredients and instructions."
        ),
        "unreadable": (
            "The recipe text is too blurry, cropped, or small to read reliably. "
            "Try a clearer, full-page image."
        ),
        "unsupported": (
            "These images don't appear to show one readable recipe. Choose pages from "
            "the same recipe or enter it manually."
        ),
    }
    if classification in messages:
        return ClassifiedOCRExtractionResponse(
            success=False,
            error=messages[classification],
            error_code=f"IMAGE_{classification.upper()}",
            input_classification=classification,
            model_used=classification_result.model_used,
        )
    return None


class TextExtractionRequest(BaseModel):
    """Bounded user-pasted text to convert into a recipe draft."""

    text: str = Field(min_length=1, max_length=MAX_PASTED_RECIPE_CHARS)
    location: str = Field(default="Guam", min_length=1, max_length=100)

    @field_validator("text", "location")
    @classmethod
    def strip_nonempty_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("must contain non-whitespace characters")
        return normalized


@router.post("/extract/text", response_model=TextExtractionResponse)
async def extract_recipe_from_text(
    request: TextExtractionRequest,
    user: ClerkUser = Depends(get_current_user),
):
    """Extract a reviewable recipe draft from pasted recipe text."""
    await consume_extraction_quota(user)
    with ai_request_context(user_id=user.id, route="pasted_text"):
        result = await llm_service.extract_from_text(
            content=request.text,
            location=request.location,
        )

    return TextExtractionResponse(
        success=result.success,
        recipe=result.recipe,
        error=result.error,
        model_used=result.model_used,
        latency_seconds=result.latency_seconds,
    )


@router.post("/extract/ocr", response_model=ClassifiedOCRExtractionResponse)
async def extract_recipe_from_image(
    image: UploadFile = File(..., description="Image file of a recipe (handwritten or printed)"),
    location: str = Form(default="Guam", description="Location for cost estimation"),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Extract recipe from an uploaded image using AI vision models.
    
    Supports:
    - Handwritten recipe cards
    - Printed recipes
    - Recipe book pages
    - Screenshots of recipes
    
    Uses the pinned routine multimodal model with deterministic fallback.
    """
    if len(location) > 100:
        raise HTTPException(status_code=422, detail="Location is too long")

    print("📸 OCR extraction request received")
    print(f"📍 Location: {location}")
    print(f"📁 File: {image.filename}, Content-Type: {image.content_type}")
    
    try:
        # Read one byte past the cap so oversize uploads fail without
        # buffering the whole spooled file in memory.
        image_bytes = await image.read(MAX_OCR_IMAGE_BYTES + 1)
        validated = validate_image_bytes(
            image_bytes,
            max_bytes=MAX_OCR_IMAGE_BYTES,
            declared_content_type=image.content_type,
        )
        image_base64 = base64.b64encode(validated.data).decode("utf-8")
        print(f"🖼️ Image size: {len(validated.data) // 1024}KB")
    except ImageValidationError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(
            status_code=400,
            detail="Failed to read image",
        ) from e
    
    await consume_extraction_quota(user)
    with ai_request_context(user_id=user.id, route="ocr_single"):
        classification = None
        if settings.image_input_classification_enabled:
            classification = await llm_service.classify_recipe_images([image_base64])
            classification_failure = _classification_failure_response(classification)
            if classification_failure:
                return classification_failure
        result = await llm_service.extract_from_image(
            image_base64=image_base64,
            location=location,
        )
    
    if result.success:
        print(f"✅ OCR extraction successful: {result.recipe.get('title', 'Untitled')}")
        return ClassifiedOCRExtractionResponse(
            success=True,
            recipe=result.recipe,
            input_classification=(
                classification.classification if classification else None
            ),
            model_used=result.model_used,
            latency_seconds=result.latency_seconds
        )
    else:
        print(f"❌ OCR extraction failed: {result.error}")
        return ClassifiedOCRExtractionResponse(
            success=False,
            error=result.error,
            error_code=result.error_code,
            input_classification=(
                classification.classification if classification else None
            ),
            model_used=result.model_used,
            latency_seconds=result.latency_seconds
        )


@router.post("/extract/ocr/multi", response_model=ClassifiedOCRExtractionResponse)
async def extract_recipe_from_multiple_images(
    images: list[UploadFile] = File(..., description="Multiple image files of a recipe"),
    location: str = Form(default="Guam", description="Location for cost estimation"),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Extract recipe from multiple uploaded images using AI vision models.
    
    Use this for:
    - Multi-page cookbook recipes
    - Front and back of recipe cards
    - Recipes with separate ingredients/instructions pages
    
    All images are analyzed together to extract ONE complete recipe.
    """
    if len(location) > 100:
        raise HTTPException(status_code=422, detail="Location is too long")

    print("📸 Multi-image OCR extraction request received")
    print(f"📍 Location: {location}")
    print(f"🖼️ Number of images: {len(images)}")
    
    if len(images) < 1:
        raise HTTPException(status_code=400, detail="At least one image is required")
    
    if len(images) > 10:
        raise HTTPException(status_code=400, detail="Maximum 10 images allowed")
    
    images_base64 = []
    total_size = 0
    
    for i, image in enumerate(images):
        print(f"   Image {i+1}: {image.filename}, {image.content_type}")
        
        try:
            image_bytes = await image.read(MAX_OCR_IMAGE_BYTES + 1)
            validated = validate_image_bytes(
                image_bytes,
                max_bytes=MAX_OCR_IMAGE_BYTES,
                declared_content_type=image.content_type,
            )
            total_size += len(validated.data)
            if total_size > MAX_OCR_TOTAL_BYTES:
                raise HTTPException(
                    status_code=422,
                    detail="Total image size too large. Maximum combined size is 40MB.",
                )
            image_base64 = base64.b64encode(validated.data).decode("utf-8")
            images_base64.append(image_base64)
        except ImageValidationError as e:
            raise HTTPException(status_code=422, detail=f"Image {i + 1}: {e}") from e
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(
                status_code=400,
                detail=f"Failed to read image {i + 1}",
            ) from e
    
    print(f"📦 Total size: {total_size // 1024}KB across {len(images)} images")

    await consume_extraction_quota(user)
    with ai_request_context(user_id=user.id, route="ocr_multi"):
        classification = None
        if settings.image_input_classification_enabled:
            classification = await llm_service.classify_recipe_images(images_base64)
            classification_failure = _classification_failure_response(classification)
            if classification_failure:
                return classification_failure
        result = await llm_service.extract_from_images(
            images_base64=images_base64,
            location=location,
        )
    
    if result.success:
        print(f"✅ Multi-image OCR successful: {result.recipe.get('title', 'Untitled')}")
        return ClassifiedOCRExtractionResponse(
            success=True,
            recipe=result.recipe,
            input_classification=(
                classification.classification if classification else None
            ),
            model_used=result.model_used,
            latency_seconds=result.latency_seconds
        )
    else:
        print(f"❌ Multi-image OCR failed: {result.error}")
        return ClassifiedOCRExtractionResponse(
            success=False,
            error=result.error,
            error_code=result.error_code,
            input_classification=(
                classification.classification if classification else None
            ),
            model_used=result.model_used,
            latency_seconds=result.latency_seconds
        )
