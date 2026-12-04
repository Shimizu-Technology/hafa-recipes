"""Private Workouts account/data API. Prescriptions never rewrite recorded actuals."""

import hashlib
import json
from copy import deepcopy
from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

if TYPE_CHECKING:
    from app.domains.workouts.export_context import SnapshotSourceContext

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response
from pydantic import AwareDatetime, Field, PrivateAttr, StrictBool, model_validator
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.auth import ClerkUser
from app.db import get_db
from app.domains.workouts.export_response_gate import ExportReadRoute
from app.domains.workouts.lifecycle import (
    erase_product_data,
    lock_owner,
    membership_for,
    now,
    optional_table_exists,
)
from app.domains.workouts.models import (
    WorkoutRecord,
    WorkoutsActivity,
    WorkoutsConsent,
    WorkoutsGrant,
    WorkoutsMembership,
    WorkoutsProfile,
    WorkoutsProgram,
    WorkoutsProgramVersion,
    WorkoutsSession,
    WorkoutVersion,
)
from app.domains.workouts.plan_archival import archive_content, is_archived, require_unarchived
from app.domains.workouts.programming import RULE_VERSION, SOURCES
from app.domains.workouts.schemas import (
    ActivityContext,
    DomainModel,
    ProgramProposal,
    TrainingProfile,
    WorkoutContent,
)
from app.domains.workouts.security import WorkoutsRoute, require_workouts_user
from app.domains.workouts.session_results import (
    CLOCK_SKEW,
    HEALTH_SUMMARY_SCOPE,
    HealthSummaryChoice,
    HeartRateSummary,
    PartResult,
    Segment,
    health_summary_enabled,
    health_summary_ready,
    inside_interval,
    require_summary_permission,
    validate_intervals,
    validate_snapshot,
)

router = APIRouter(prefix="/api/v1/workouts", tags=["workouts"], route_class=WorkoutsRoute)
User = Annotated[ClerkUser, Depends(require_workouts_user)]
Database = Annotated[AsyncSession, Depends(get_db)]
Generation = Annotated[int, Header(alias="X-Workouts-Generation", ge=1, le=2_147_483_647)]
Limit = Annotated[int, Query(ge=1, le=50)]
Offset = Annotated[int, Query(ge=0, le=1_000_000)]
Revision = Annotated[int, Query(ge=1, le=2_147_483_647)]
CreationKey = Annotated[UUID | None, Header(alias="Idempotency-Key")]
DISCLOSURE_VERSION = 1
GrantScope = Literal[
    "recipes_library_context",
    "recipes_meal_plan_context",
    "health_activity_read",
    "health_activity_write",
    "health_body_measurements_read",
    "ai_health_context",
    "health_workout_summary_store",
]


class EnrollmentRequest(DomainModel):
    adult_confirmed: StrictBool
    shared_account_deletion_acknowledged: StrictBool
    disclosure_version: int = Field(strict=True, ge=1, le=1)
    expected_generation: int | None = Field(default=None, strict=True, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def require_acknowledgments(self):
        if not self.adult_confirmed or not self.shared_account_deletion_acknowledged:
            raise ValueError(
                "Adult confirmation and shared-account deletion acknowledgment are required"
            )
        return self


class EnrollmentResponse(DomainModel):
    features: list[str] = Field(default_factory=lambda: ["session_results_v1", "class_parts_v1", "class_rows_v1"])
    enrolled: bool
    generation: int | None
    disclosure_version: int = DISCLOSURE_VERSION
    adult_confirmed: bool
    shared_account_deletion_acknowledged: bool
    enrolled_at: datetime | None


def enrollment_response(membership):
    active = membership is not None and membership.status == "active"
    return EnrollmentResponse(
        enrolled=active,
        generation=membership.generation if membership else None,
        adult_confirmed=active,
        shared_account_deletion_acknowledged=active,
        enrolled_at=membership.enrolled_at if active else None,
    )


class RecordResponse(DomainModel):
    id: UUID
    generation: int
    revision: int
    content: dict
    created_at: datetime
    updated_at: datetime


class LibraryOrganizationResponse(DomainModel):
    revision: int = Field(ge=0)
    favorite: bool
    archived: bool
    tags: list[str]
    collection_ids: list[UUID]
    duplicate_of_workout_id: UUID | None
    duplicate_of_revision: int | None


class PublicationResponse(DomainModel):
    is_public: bool
    moderation_status: Literal["active", "hidden"]
    published_at: datetime | None
    discover_visible: bool


class LibraryRecordResponse(RecordResponse):
    organization: LibraryOrganizationResponse | None = None
    # Owner-only Discover state; null until optional migration 045 is applied.
    publication: PublicationResponse | None = None


async def library_responses(db, rows):
    from app.domains.workouts.discover import publication_states

    if await optional_table_exists(db, "workouts_library_organization"):
        from app.domains.workouts.library_organization_service import overlay_organizations

        responses = [
            LibraryRecordResponse(**item) for item in await overlay_organizations(db, rows)
        ]
    else:
        responses = [LibraryRecordResponse(**record_response(row).model_dump()) for row in rows]
    states = await publication_states(db, [item.id for item in responses])
    for item in responses:
        item.publication = states.get(item.id)
    return responses


async def refresh_library_source(db, row):
    if await optional_table_exists(db, "workouts_library_organization"):
        from app.domains.workouts.library_organization_service import refresh_source_metadata

        await refresh_source_metadata(db, row)


def record_response(record):
    return RecordResponse(
        id=record.id,
        generation=record.generation,
        revision=record.revision,
        content=record.content,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def bounded_content(content):
    def check(value):
        if isinstance(value, str) and len(value) > 4000:
            raise HTTPException(422, "A Workouts text field exceeds 4000 characters")
        if isinstance(value, dict):
            for item in value.values():
                check(item)
        elif isinstance(value, list):
            for item in value:
                check(item)

    check(content)
    if len(json.dumps(content, ensure_ascii=False).encode()) > 240 * 1024:
        raise HTTPException(422, "Workouts content exceeds the saved-record limit")
    return content


def validated_workout(workout, *, authored=True):
    if not workout.title.strip() or any(
        not block.id.strip()
        or not block.label.strip()
        or any(not exercise.name.strip() for exercise in block.exercises)
        for block in workout.blocks
    ):
        raise HTTPException(422, "Workout title, block names, and exercise names cannot be blank")
    if authored and {"id", "version", "parent_version_id"} & workout.model_fields_set:
        raise HTTPException(422, "Workout identity and versions are assigned by the server")
    if workout.source_url:
        parsed = urlsplit(workout.source_url)
        try:
            parsed.port
        except ValueError as exc:
            raise HTTPException(422, "Invalid source URL") from exc
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or any(ord(char) < 33 for char in workout.source_url)
        ):
            raise HTTPException(422, "Source URL must be an http(s) URL without credentials")
    if (
        workout.provenance == "source"
        and not workout.source_url
        and workout.capture_kind not in {"text", "images", "document", "shared"}
    ):
        raise HTTPException(422, "Source provenance requires a source URL")
    # A client-authored save cannot claim the server generated a recommendation.
    if authored and workout.provenance == "suggestion":
        raise HTTPException(422, "Save generated suggestions through the proposal acceptance flow")
    if len({block.id for block in workout.blocks}) != len(workout.blocks):
        raise HTTPException(422, "Workout block identifiers must be unique")
    for block in workout.blocks:
        for exercise in block.exercises:
            if (
                exercise.provenance == "source"
                and not workout.source_url
                and workout.capture_kind not in {"text", "images", "document", "shared"}
            ):
                raise HTTPException(422, "Source exercise provenance requires a source URL")
            if authored and exercise.provenance == "suggestion":
                raise HTTPException(
                    422, "Client-authored exercises cannot claim server suggestions"
                )
    content = workout.model_dump(mode="json")
    content.pop("cover_origin", None)  # Derived only from the owned media registry.
    # Keep accepted-content hashes compatible with imports saved before this
    # optional server field existed.
    if not content.get("extraction_warnings"):
        content.pop("extraction_warnings", None)
    if content.get("source_thumbnail_url") is None:
        content.pop("source_thumbnail_url", None)
    return bounded_content(content)


def expected_profile_revision(value):
    if value is None:
        raise HTTPException(428, "If-Match profile revision is required")
    text = value.strip().strip('"')
    if not text.isdecimal() or len(text) > 10 or int(text) > 2_147_483_647:
        raise HTTPException(422, "If-Match must name one profile revision")
    return int(text)


async def owned_record(db, model, record_id, user_id, generation):
    record = await db.scalar(
        select(model).where(
            model.id == record_id, model.app_user_id == user_id, model.generation == generation
        )
    )
    if record is None:
        raise HTTPException(404, "Record not found")
    return record


async def list_owned(db, model, user_id, generation, limit, offset):
    return (
        await db.scalars(
            select(model)
            .where(model.app_user_id == user_id, model.generation == generation)
            .order_by(model.created_at.desc(), model.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()


def content_digest(content):
    return hashlib.sha256(
        json.dumps(content, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


async def replay_creation(db, model, user_id, generation, key, digest):
    if key is None:
        return None
    existing = await db.scalar(
        select(model).where(
            model.app_user_id == user_id,
            model.generation == generation,
            model.creation_request_id == key,
        )
    )
    if existing and existing.creation_request_hash != digest:
        raise HTTPException(409, "Creation identity was already used for different content")
    return existing


@router.get("/enrollment", response_model=EnrollmentResponse)
async def get_enrollment(user: User, db: Database):
    result = enrollment_response(await db.get(WorkoutsMembership, user.id))
    if await health_summary_ready(db):
        result.features.append("health_workout_summary_v1")
    return result


@router.post("/enrollment", response_model=EnrollmentResponse)
async def enroll(request: EnrollmentRequest, user: User, db: Database):
    await lock_owner(db, user.id)
    membership = await db.get(WorkoutsMembership, user.id)
    if membership is None:
        if request.expected_generation is not None:
            raise HTTPException(409, "Enrollment generation changed; refresh before enrolling")
        membership = WorkoutsMembership(
            app_user_id=user.id,
            generation=1,
            status="active",
            disclosure_version=DISCLOSURE_VERSION,
            adult_confirmed_at=now(),
            deletion_acknowledged_at=now(),
            enrolled_at=now(),
        )
        db.add(membership)
    else:
        if membership.status == "deleted" and request.expected_generation != membership.generation:
            raise HTTPException(409, "Explicit current-generation re-enrollment is required")
        if (
            request.expected_generation is not None
            and request.expected_generation != membership.generation
        ):
            raise HTTPException(409, "Enrollment generation changed; refresh before enrolling")
        if membership.status == "deleted":
            membership.status = "active"
            membership.disclosure_version = DISCLOSURE_VERSION
            membership.adult_confirmed_at = membership.deletion_acknowledged_at = (
                membership.enrolled_at
            ) = now()
            membership.deleted_at = None
    await db.commit()
    return enrollment_response(membership)


@router.get("/profile", response_model=TrainingProfile | None)
async def get_profile(response: Response, user: User, db: Database):
    membership = await membership_for(db, user.id)
    profile = await db.get(WorkoutsProfile, user.id)
    if profile and profile.generation != membership.generation:
        raise HTTPException(409, "Profile generation changed")
    revision = profile.revision if profile else 0
    response.headers["X-Workouts-Revision"] = str(revision)
    response.headers["ETag"] = f'"{revision}"'
    response.headers["Cache-Control"] = "no-store"
    return profile.content if profile else None


@router.put("/profile", response_model=TrainingProfile)
async def put_profile(
    profile: TrainingProfile,
    response: Response,
    user: User,
    db: Database,
    generation: Generation,
    if_match: Annotated[str | None, Header()] = None,
):
    revision = expected_profile_revision(if_match)
    await membership_for(db, user.id, generation=generation, write=True)
    existing = await db.get(WorkoutsProfile, user.id)
    if existing and existing.generation != generation:
        raise HTTPException(409, "Profile generation changed; refresh before saving")
    if (existing.revision if existing else 0) != revision:
        raise HTTPException(409, "Profile changed; refresh before saving")
    if "adult_confirmed" in profile.model_fields_set and not profile.adult_confirmed:
        raise HTTPException(422, "The enrolled adult profile cannot revoke adult confirmation")
    content = bounded_content(
        profile.model_copy(update={"adult_confirmed": True}).model_dump(mode="json")
    )
    if await optional_table_exists(db, "workouts_measurements"):
        from app.domains.workouts.measurement_service import reconcile_profile_measurements

        content = await reconcile_profile_measurements(
            db, user.id, generation, existing.content if existing else None, content
        )
    private_fields = (
        "age_years",
        "weight_kg",
        "height_cm",
        "limitations",
        "movement_exclusions",
        "other_activities",
    )
    if existing and any(
        existing.content.get(field) != content.get(field) for field in private_fields
    ):
        from app.domains.workouts.export_service import invalidate_export_snapshots

        await invalidate_export_snapshots(db, user.id, generation)
    if existing is None:
        existing = WorkoutsProfile(
            app_user_id=user.id, generation=generation, revision=1, content=content
        )
        db.add(existing)
    else:
        existing.content = content
        existing.revision += 1
        existing.updated_at = now()
    await db.commit()
    response.headers["X-Workouts-Revision"] = str(existing.revision)
    response.headers["ETag"] = f'"{existing.revision}"'
    response.headers["Cache-Control"] = "no-store"
    return existing.content


@router.get("/library", response_model=list[LibraryRecordResponse])
async def list_library(
    user: User, db: Database, limit: Limit = 20, offset: Offset = 0, include_archived: bool = False
):
    membership = await membership_for(db, user.id)
    query = select(WorkoutRecord).where(
        WorkoutRecord.app_user_id == user.id, WorkoutRecord.generation == membership.generation
    )
    if not include_archived and await optional_table_exists(db, "workouts_library_organization"):
        from app.domains.workouts.library_organization_service import active_library_condition

        query = query.where(active_library_condition())
    rows = (
        await db.scalars(
            query.order_by(WorkoutRecord.created_at.desc(), WorkoutRecord.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return await library_responses(db, rows)


@router.post("/library", response_model=LibraryRecordResponse, status_code=201)
async def create_workout(
    workout: WorkoutContent,
    response: Response,
    user: User,
    db: Database,
    generation: Generation,
    idempotency_key: CreationKey = None,
):
    await membership_for(db, user.id, generation=generation, write=True)
    from app.domains.workouts.source_context import preserve_source_context

    workout = preserve_source_context(workout, {})
    content = validated_workout(workout)
    from app.domains.workouts.source_media import retain_source_cover

    await retain_source_cover(
        db, user.id, generation, content.get("source_thumbnail_url"), content=content
    )
    digest = content_digest(content)
    existing = await replay_creation(
        db, WorkoutRecord, user.id, generation, idempotency_key, digest
    )
    if existing:
        response.status_code = 200
        return (await library_responses(db, [existing]))[0]
    identifier = uuid4()
    content.update(id=str(identifier), version=1, parent_version_id=None)
    row = WorkoutRecord(
        id=identifier,
        app_user_id=user.id,
        generation=generation,
        revision=1,
        content=content,
        creation_request_id=idempotency_key,
        creation_request_hash=digest,
    )
    db.add(row)
    await db.flush()
    db.add(
        WorkoutVersion(
            app_user_id=user.id,
            generation=generation,
            workout_id=identifier,
            revision=1,
            content=content,
        )
    )
    await refresh_library_source(db, row)
    await db.flush()
    result = (await library_responses(db, [row]))[0]
    await db.commit()
    return result


@router.get("/library/{workout_id}", response_model=LibraryRecordResponse)
async def get_workout(workout_id: UUID, user: User, db: Database):
    membership = await membership_for(db, user.id)
    row = await owned_record(db, WorkoutRecord, workout_id, user.id, membership.generation)
    return (await library_responses(db, [row]))[0]


@router.put("/library/{workout_id}", response_model=LibraryRecordResponse)
async def update_workout(
    workout_id: UUID,
    workout: WorkoutContent,
    user: User,
    db: Database,
    generation: Generation,
    expected_revision: Revision,
):
    await membership_for(db, user.id, generation=generation, write=True)
    row = await owned_record(db, WorkoutRecord, workout_id, user.id, generation)
    if row.revision != expected_revision:
        raise HTTPException(409, "Workout changed; refresh before saving")
    from app.domains.workouts.instruction_compat import preserve_instructions

    workout = preserve_instructions(workout, row.content)
    if "extraction_warnings" not in workout.model_fields_set:
        workout = workout.model_copy(
            update={"extraction_warnings": row.content.get("extraction_warnings", [])}
        )
    if workout.source_url == row.content.get("source_url"):
        workout = workout.model_copy(update={
            field: row.content.get(field)
            for field in ("source_thumbnail_url", "source_title", "source_creator")
            if field not in workout.model_fields_set and field in row.content
        })
    from app.domains.workouts.source_context import preserve_source_context

    workout = preserve_source_context(workout, row.content)
    content = validated_workout(workout)
    await append_workout_version(db, row, content)
    result = (await library_responses(db, [row]))[0]
    await db.commit()
    return result


def preserve_gym_privacy(previous, content):
    if (previous.get("programming") or {}).get("source_kind") == "gym":
        content["programming"] = {**(content.get("programming") or previous["programming"]), "source_kind": "gym"}


async def append_workout_version(db, row, content):
    """Caller holds the owner write lock and checked the live revision."""
    prior = await db.scalar(
        select(WorkoutVersion.id).where(
            WorkoutVersion.workout_id == row.id, WorkoutVersion.revision == row.revision
        )
    )
    from app.domains.workouts.source_media import normalize_cover_origin

    content = dict(content)
    # A legacy edit/restore may drop new fields, but cannot remove gym privacy.
    preserve_gym_privacy(row.content, content)
    await normalize_cover_origin(db, row.app_user_id, row.generation, content)
    # Size the complete stored candidate before any retention, export or write.
    # Preserve trusted JSON; do not coerce an existing snapshot through a DTO.
    content = bounded_content(dict(content) | {
        "id": str(row.id), "version": row.revision + 1, "parent_version_id": str(prior),
    })
    from app.domains.workouts.export_service import invalidate_export_snapshots
    from app.domains.workouts.source_media import retain_source_cover

    await retain_source_cover(db, row.app_user_id, row.generation, content.get("source_thumbnail_url"), content=content)
    content = bounded_content(content)
    await invalidate_export_snapshots(db, row.app_user_id, row.generation)
    row.revision += 1
    row.content = content
    row.updated_at = now()
    db.add(
        WorkoutVersion(
            app_user_id=row.app_user_id,
            generation=row.generation,
            workout_id=row.id,
            revision=row.revision,
            content=content,
        )
    )
    await refresh_library_source(db, row)
    await db.flush()
    from app.domains.workouts.discover import refresh_publication_after_edit

    await refresh_publication_after_edit(db, row)


@router.get("/library/{workout_id}/versions", response_model=list[RecordResponse])
async def workout_versions(
    workout_id: UUID, user: User, db: Database, limit: Limit = 20, offset: Offset = 0
):
    membership = await membership_for(db, user.id)
    await owned_record(db, WorkoutRecord, workout_id, user.id, membership.generation)
    rows = (
        await db.scalars(
            select(WorkoutVersion)
            .where(
                WorkoutVersion.workout_id == workout_id,
                WorkoutVersion.app_user_id == user.id,
                WorkoutVersion.generation == membership.generation,
            )
            .order_by(WorkoutVersion.revision.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [
        RecordResponse(
            id=row.id,
            generation=row.generation,
            revision=row.revision,
            content=row.content,
            created_at=row.created_at,
            updated_at=row.created_at,
        )
        for row in rows
    ]


@router.post("/library/{workout_id}/versions/{version_id}/restore", response_model=LibraryRecordResponse)
async def restore_workout_version(
    workout_id: UUID,
    version_id: UUID,
    user: User,
    db: Database,
    generation: Generation,
    expected_revision: Revision,
):
    await membership_for(db, user.id, generation=generation, write=True)
    row = await owned_record(db, WorkoutRecord, workout_id, user.id, generation)
    if row.revision != expected_revision:
        raise HTTPException(409, "Workout changed; refresh before restoring")
    version = await owned_record(db, WorkoutVersion, version_id, user.id, generation)
    if version.workout_id != row.id:
        raise HTTPException(404, "Version not found")
    prior = await db.scalar(
        select(WorkoutVersion.id).where(
            WorkoutVersion.workout_id == row.id, WorkoutVersion.revision == row.revision
        )
    )
    # This is a trusted immutable server snapshot, not a client-authored payload.
    # Preserve source/generated provenance, private notes and newer JSON fields.
    content = deepcopy(version.content)
    preserve_gym_privacy(row.content, content)
    from app.domains.workouts.source_media import normalize_cover_origin

    await normalize_cover_origin(db, user.id, generation, content)
    content.update(id=str(row.id), version=row.revision + 1, parent_version_id=str(prior))
    content = bounded_content(content)
    from app.domains.workouts.discover import refresh_publication_after_edit
    from app.domains.workouts.export_service import invalidate_export_snapshots
    from app.domains.workouts.source_media import retain_source_cover

    await retain_source_cover(db, user.id, generation, content.get("source_thumbnail_url"), content=content)
    content = bounded_content(content)
    await invalidate_export_snapshots(db, user.id, generation)
    row.revision += 1
    row.content = content
    row.updated_at = now()
    db.add(
        WorkoutVersion(
            app_user_id=user.id,
            generation=generation,
            workout_id=row.id,
            revision=row.revision,
            content=content,
        )
    )
    await refresh_library_source(db, row)
    await db.flush()
    await refresh_publication_after_edit(db, row)
    result = (await library_responses(db, [row]))[0]
    await db.commit()
    return result


class ProgramRequest(DomainModel):
    title: str = Field(min_length=1, max_length=200)
    proposal: ProgramProposal

    @model_validator(mode="after")
    def validate_program(self):
        proposal = self.proposal
        if not self.title.strip():
            raise ValueError("Program title cannot be blank")
        if proposal.status != "ready":
            raise ValueError("Resolve program questions/conflicts before scheduling")
        if proposal.rule_version != RULE_VERSION or any(
            source not in SOURCES for source in proposal.source_ids
        ):
            raise ValueError("Unrecognized programming rule/source provenance")
        if not 1 <= len(proposal.sessions) <= 366:
            raise ValueError("A program requires 1 through 366 sessions")
        if len({session.id for session in proposal.sessions}) != len(proposal.sessions):
            raise ValueError("Program session identifiers must be unique")
        return self


def program_content(request):
    for session in request.proposal.sessions:
        validated_workout(session.workout, authored=False)
    content = request.model_dump(mode="json")
    for session in content["proposal"]["sessions"]:
        session["workout"].pop("source_context", None)
    return bounded_content(content)


@router.get("/programs", response_model=list[RecordResponse])
async def list_programs(user: User, db: Database, limit: Limit = 20, offset: Offset = 0):
    membership = await membership_for(db, user.id)
    return [
        record_response(row)
        for row in await list_owned(
            db, WorkoutsProgram, user.id, membership.generation, limit, offset
        )
    ]


@router.post("/programs", response_model=RecordResponse, status_code=201)
async def create_program(
    request: ProgramRequest,
    response: Response,
    user: User,
    db: Database,
    generation: Generation,
    idempotency_key: CreationKey = None,
):
    await membership_for(db, user.id, generation=generation, write=True)
    content = program_content(request)
    from app.domains.workouts.source_media import normalize_cover_origin, retain_source_cover

    for session in content["proposal"]["sessions"]:
        await normalize_cover_origin(db, user.id, generation, session["workout"])
    content = bounded_content(content)
    for session in content["proposal"]["sessions"]:
        workout = session["workout"]
        await retain_source_cover(
            db, user.id, generation, workout.get("source_thumbnail_url"), content=workout
        )
    digest = content_digest(content)
    existing = await replay_creation(
        db, WorkoutsProgram, user.id, generation, idempotency_key, digest
    )
    if existing:
        response.status_code = 200
        return record_response(existing)
    row = WorkoutsProgram(
        id=uuid4(),
        app_user_id=user.id,
        generation=generation,
        revision=1,
        content=content,
        creation_request_id=idempotency_key,
        creation_request_hash=digest,
    )
    db.add(row)
    await db.flush()
    db.add(
        WorkoutsProgramVersion(
            app_user_id=user.id,
            generation=generation,
            program_id=row.id,
            revision=1,
            content=row.content,
        )
    )
    await db.commit()
    return record_response(row)


@router.get("/programs/{program_id}", response_model=RecordResponse)
async def get_program(program_id: UUID, user: User, db: Database):
    membership = await membership_for(db, user.id)
    return record_response(
        await owned_record(db, WorkoutsProgram, program_id, user.id, membership.generation)
    )


@router.put("/programs/{program_id}", response_model=RecordResponse)
async def update_program(
    program_id: UUID,
    request: ProgramRequest,
    user: User,
    db: Database,
    generation: Generation,
    expected_revision: Revision,
):
    await membership_for(db, user.id, generation=generation, write=True)
    row = await owned_record(db, WorkoutsProgram, program_id, user.id, generation)
    if row.revision != expected_revision:
        raise HTTPException(409, "Program changed; refresh before saving")
    require_unarchived(row.content)
    if row.content.get("schedule_state", {}).get("status") == "paused":
        raise HTTPException(409, "Review returning from the pause before editing this program")
    from app.domains.workouts.automation_router import effective_profile
    from app.domains.workouts.coach_actions import recorded_program_ids
    from app.domains.workouts.coach_continuity import (
        date_move_guard,
        future_change_guard,
        logical_sessions,
        validate_calendar,
    )
    from app.domains.workouts.schedule import validate_other_program_dates
    from app.domains.workouts.source_media import normalize_cover_origin, retain_source_cover

    content = row.content | program_content(request)
    for session in content["proposal"]["sessions"]:
        await normalize_cover_origin(db, user.id, generation, session["workout"])
    content = bounded_content(content)
    for session in content["proposal"]["sessions"]:
        workout = session["workout"]
        await retain_source_cover(
            db, user.id, generation, workout.get("source_thumbnail_url"), content=workout
        )
    originals, updated = logical_sessions(row.content), logical_sessions(content)
    changed_ids = {
        key for key in set(originals) | set(updated) if originals.get(key) != updated.get(key)
    }
    if changed_ids:
        profile, _ = await effective_profile(db, user.id, generation)
        today = now().astimezone(ZoneInfo(profile.timezone)).date()
        recorded = await recorded_program_ids(db, user.id, generation, row.id)
        date_only = set(originals) == set(updated) and all(
            {k: v for k, v in originals[key].items() if k != "date"}
            == {k: v for k, v in updated[key].items() if k != "date"}
            for key in changed_ids
        )
        if date_only:
            date_move_guard(row.content, content, changed_ids, recorded, profile, today)
        else:
            future_change_guard(row.content, content, changed_ids, recorded, today)
            validate_calendar(content, profile, changed_ids)
        await validate_other_program_dates(db, user.id, generation, row.id, content, changed_ids)
    row.content = content
    row.revision += 1
    row.updated_at = now()
    db.add(
        WorkoutsProgramVersion(
            app_user_id=user.id,
            generation=generation,
            program_id=row.id,
            revision=row.revision,
            content=row.content,
        )
    )
    await db.commit()
    return record_response(row)


class ProgramArchiveRequest(DomainModel):
    archived: StrictBool


@router.put("/programs/{program_id}/archive", response_model=RecordResponse)
async def archive_program(
    program_id: UUID, request: ProgramArchiveRequest, user: User, db: Database,
    generation: Generation, expected_revision: Revision,
):
    await membership_for(db, user.id, generation=generation, write=True)
    row = await owned_record(db, WorkoutsProgram, program_id, user.id, generation)
    if row.revision != expected_revision:
        raise HTTPException(409, "Program changed; refresh before archiving or restoring")
    if is_archived(row.content) == request.archived:
        return record_response(row)
    row.content = archive_content(row.content, request.archived, now())
    row.revision += 1
    row.updated_at = now()
    db.add(WorkoutsProgramVersion(
        app_user_id=user.id, generation=generation, program_id=row.id,
        revision=row.revision, content=row.content,
    ))
    from app.domains.workouts.export_service import invalidate_export_snapshots

    await invalidate_export_snapshots(db, user.id, generation)
    await db.commit()
    return record_response(row)


@router.get("/programs/{program_id}/versions", response_model=list[RecordResponse])
async def program_versions(
    program_id: UUID, user: User, db: Database, limit: Limit = 20, offset: Offset = 0
):
    membership = await membership_for(db, user.id)
    await owned_record(db, WorkoutsProgram, program_id, user.id, membership.generation)
    rows = (
        await db.scalars(
            select(WorkoutsProgramVersion)
            .where(
                WorkoutsProgramVersion.program_id == program_id,
                WorkoutsProgramVersion.app_user_id == user.id,
                WorkoutsProgramVersion.generation == membership.generation,
            )
            .order_by(WorkoutsProgramVersion.revision.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [
        RecordResponse(
            id=row.id,
            generation=row.generation,
            revision=row.revision,
            content=row.content,
            created_at=row.created_at,
            updated_at=row.created_at,
        )
        for row in rows
    ]


class ActualSet(DomainModel):
    block_id: str = Field(min_length=1, max_length=100)
    exercise_index: int = Field(strict=True, ge=0, le=99)
    set_index: int = Field(strict=True, ge=1, le=100)
    round_index: int = Field(default=1, strict=True, ge=1, le=100)
    side: Literal["left", "right", "both"] | None = None
    effort: float | None = Field(default=None, strict=True, ge=0, le=10)
    reps: int | None = Field(default=None, strict=True, ge=0, le=1000)
    duration_seconds: int | None = Field(default=None, strict=True, ge=0, le=86400)
    distance_meters: float | None = Field(default=None, strict=True, ge=0, le=1000000)
    load: float | None = Field(default=None, strict=True, ge=0, le=2000)
    load_unit: Literal["kg", "lb"] | None = None
    load_convention: Literal["total", "per_hand", "added", "assistance"] | None = None
    completed: StrictBool = False
    difficulty: Literal["easy", "manageable", "hard"] | None = None
    pain_reported: StrictBool | None = None
    notes: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def validate_load(self):
        if self.load is not None and (self.load_unit is None or self.load_convention is None):
            raise ValueError("Actual load requires a unit and convention")
        return self


class ActiveInterval(DomainModel):
    started_at: AwareDatetime
    ended_at: AwareDatetime

    @model_validator(mode="after")
    def positive_duration(self):
        if self.ended_at <= self.started_at:
            raise ValueError("Active intervals must have a positive duration")
        return self


class SessionRequest(DomainModel):
    _sync_warnings: list[str] = PrivateAttr(default_factory=list)
    _legacy_active_intervals: list[dict] | None = PrivateAttr(default=None)
    heart_rate: HeartRateSummary | None = Field(default=None, exclude_if=lambda v: v is None)
    results: list[PartResult] = Field(default_factory=list, max_length=100, exclude_if=lambda v: not v)
    segments: list[Segment] = Field(default_factory=list, max_length=500, exclude_if=lambda v: not v)
    recorded_on: Literal["phone", "watch"] | None = Field(default=None, exclude_if=lambda v: v is None)
    apple_workout_uuid: UUID | None = Field(default=None, exclude_if=lambda v: v is None)
    client_session_id: UUID
    workout_id: UUID | None = None
    workout_revision: int | None = Field(default=None, strict=True, ge=1)
    program_id: UUID | None = None
    program_revision: int | None = Field(default=None, strict=True, ge=1)
    program_session_id: str | None = Field(default=None, max_length=100)
    started_at: AwareDatetime
    finished_at: AwareDatetime
    status: Literal["completed", "partial"]
    active_seconds: int | None = Field(default=None, strict=True, ge=0, le=86400)
    active_intervals: list[ActiveInterval] = Field(default_factory=list, max_length=100)
    activity_type: (
        Literal["strength_training", "running", "walking", "basketball", "general_fitness",
                "cross_training", "hiit", "functional_strength"] | None
    ) = None
    actuals: list[ActualSet] = Field(default_factory=list, max_length=1000)
    notes: str | None = Field(default=None, max_length=4000)
    supersedes_session_id: UUID | None = None

    @model_validator(mode="after")
    def validate_session(self):
        if self.finished_at < self.started_at:
            raise ValueError("Session finish must not precede start")
        if (
            self.active_seconds is not None
            and self.active_seconds > (self.finished_at - self.started_at).total_seconds()
        ):
            elapsed = (self.finished_at - self.started_at).total_seconds()
            if self.active_seconds - elapsed > CLOCK_SKEW.total_seconds():
                raise ValueError("Recorded active time cannot exceed the session interval")
            self.active_seconds = int(elapsed)
        if self.active_intervals:
            if self.active_seconds is None:
                raise ValueError("Active intervals require a recorded active duration")
            previous_end = self.started_at
            duration = 0
            retained, legacy = [], []
            for interval in self.active_intervals:
                if not inside_interval(interval, self.started_at, self.finished_at) or interval.started_at < previous_end - CLOCK_SKEW:
                    raise ValueError(
                        "Active intervals must be ordered, non-overlapping and inside the session"
                    )
                interval.started_at = max(previous_end, interval.started_at)
                interval.ended_at = max(interval.started_at, interval.ended_at)
                legacy.append(interval.model_dump(mode="json"))
                # Preserve legacy overlap normalization even for empty intervals.
                previous_end = interval.ended_at
                if interval.ended_at == interval.started_at:
                    continue
                retained.append(interval)
                duration += (interval.ended_at - interval.started_at).total_seconds()
            if len(retained) != len(self.active_intervals):
                self._legacy_active_intervals = legacy
                self._sync_warnings = ["Empty active intervals caused by clock skew were removed."]
                self.active_intervals = retained
            if abs(duration - self.active_seconds) > CLOCK_SKEW.total_seconds():
                raise ValueError("Active intervals must match the recorded active duration")
            if abs(duration - self.active_seconds) > 1:
                self.active_seconds = round(duration)
        if bool(self.workout_id) == bool(self.program_id):
            raise ValueError("Select exactly one owned workout or program session")
        if self.workout_id and (
            self.workout_revision is None or self.program_revision or self.program_session_id
        ):
            raise ValueError("Workout sessions require a workout revision only")
        if self.program_id and (
            self.program_revision is None or not self.program_session_id or self.workout_revision
        ):
            raise ValueError("Program sessions require a program revision and session identifier")
        keys = [
            (item.block_id, item.exercise_index, item.round_index, item.set_index, item.side)
            for item in self.actuals
        ]
        if len(set(keys)) != len(keys):
            raise ValueError("Actual set identities must be unique")
        return validate_intervals(self)


class SessionResponse(DomainModel):
    warnings: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)
    results_summary: list[dict] = Field(default_factory=list, exclude_if=lambda v: not v)
    id: UUID
    generation: int
    client_session_id: UUID
    content: dict
    created_at: datetime


def session_response(row, warnings=()):
    return SessionResponse(
        warnings=list(warnings),
        id=row.id,
        generation=row.generation,
        client_session_id=row.client_session_id,
        results_summary=row.content.get("results_summary", []),
        content=row.content,
        created_at=row.created_at,
    )


@router.get("/sessions", response_model=list[SessionResponse])
async def list_sessions(
    user: User,
    db: Database,
    limit: Limit = 20,
    offset: Offset = 0,
    include_superseded: bool = False,
):
    membership = await membership_for(db, user.id)
    statement = select(WorkoutsSession).where(
        WorkoutsSession.app_user_id == user.id, WorkoutsSession.generation == membership.generation
    )
    if not include_superseded:
        correction = aliased(WorkoutsSession)
        statement = statement.where(
            ~select(correction.id)
            .where(
                correction.supersedes_session_id == WorkoutsSession.id,
                correction.app_user_id == user.id,
                correction.generation == membership.generation,
            )
            .exists()
        )
    rows = (
        await db.scalars(
            statement.order_by(WorkoutsSession.created_at.desc(), WorkoutsSession.id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    return [session_response(row) for row in rows]


@router.get("/sessions/{session_id}", response_model=SessionResponse)
async def get_session(session_id: UUID, user: User, db: Database):
    membership = await membership_for(db, user.id)
    return session_response(
        await owned_record(db, WorkoutsSession, session_id, user.id, membership.generation)
    )


@router.post("/sessions", response_model=SessionResponse, status_code=201)
async def record_session(
    request: SessionRequest, response: Response, user: User, db: Database, generation: Generation
):
    await membership_for(db, user.id, generation=generation, write=True)
    content = bounded_content(request.model_dump(mode="json"))
    digest = hashlib.sha256(
        json.dumps(content, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    existing = await db.scalar(
        select(WorkoutsSession).where(
            WorkoutsSession.app_user_id == user.id,
            WorkoutsSession.generation == generation,
            WorkoutsSession.client_session_id == request.client_session_id,
        )
    )
    if existing:
        legacy_digest = None
        if request._legacy_active_intervals is not None:
            legacy_content = {**content, "active_intervals": request._legacy_active_intervals}
            legacy_digest = hashlib.sha256(json.dumps(legacy_content, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        if existing.request_hash not in {digest, legacy_digest}:
            raise HTTPException(
                409, "Client session identity was already used for different actuals"
            )
        response.status_code = 200
        return session_response(existing, request._sync_warnings)
    if request.supersedes_session_id:
        previous = await owned_record(
            db, WorkoutsSession, request.supersedes_session_id, user.id, generation
        )
        corrected = await db.scalar(
            select(WorkoutsSession.id).where(WorkoutsSession.supersedes_session_id == previous.id)
        )
        if corrected:
            raise HTTPException(409, "Correct the latest session revision")
        # Corrections belong to the original recorded prescription, including
        # after its library source has been deleted. Never accept a replacement
        # source or a client-provided prescription as historical evidence.
        source_fields = (
            "workout_id",
            "workout_revision",
            "program_id",
            "program_revision",
            "program_session_id",
        )
        if any(content.get(key) != previous.content.get(key) for key in source_fields):
            raise HTTPException(409, "A correction must keep its original prescription")
        snapshot = previous.content.get("prescription_snapshot")
    elif request.workout_id:
        source = await owned_record(db, WorkoutRecord, request.workout_id, user.id, generation)
        snapshot = await db.scalar(
            select(WorkoutVersion.content).where(
                WorkoutVersion.workout_id == source.id,
                WorkoutVersion.revision == request.workout_revision,
                WorkoutVersion.app_user_id == user.id,
            )
        )
    else:
        source = await owned_record(db, WorkoutsProgram, request.program_id, user.id, generation)
        program_snapshot = await db.scalar(
            select(WorkoutsProgramVersion.content).where(
                WorkoutsProgramVersion.program_id == source.id,
                WorkoutsProgramVersion.revision == request.program_revision,
                WorkoutsProgramVersion.app_user_id == user.id,
            )
        )
        snapshot = next(
            (
                item["workout"]
                for item in (program_snapshot or {}).get("proposal", {}).get("sessions", [])
                if item["id"] == request.program_session_id
            ),
            None,
        )
    if snapshot is None:
        raise HTTPException(409, "The selected prescription version does not exist")
    await require_summary_permission(db, user.id, generation, request)
    validate_snapshot(request, snapshot)
    if request.segments:
        content["segments"] = [segment.model_dump(mode="json") for segment in request.segments]
    blocks = {block["id"]: block for block in snapshot["blocks"]}
    for actual in request.actuals:
        block = blocks.get(actual.block_id)
        if block is None or actual.exercise_index >= len(block["exercises"]):
            raise HTTPException(422, "An actual set does not reference the saved prescription")
    from app.domains.workouts.source_context import without_source_context

    content["prescription_snapshot"] = without_source_context(snapshot)
    row = WorkoutsSession(
        app_user_id=user.id,
        generation=generation,
        client_session_id=request.client_session_id,
        request_hash=digest,
        source_workout_id=request.workout_id,
        source_program_id=request.program_id,
        supersedes_session_id=request.supersedes_session_id,
        content=bounded_content(content),
    )
    db.add(row)
    from app.domains.workouts.part_results import write_part_results

    await write_part_results(db, row)
    await db.commit()
    return session_response(row, request._sync_warnings)


class ConsentRequest(DomainModel):
    accepted: StrictBool
    disclosure_version: int = Field(strict=True, ge=1, le=1)


class ConsentResponse(DomainModel):
    accepted: bool
    disclosure_version: int = DISCLOSURE_VERSION
    accepted_at: datetime | None


def consent_response(row):
    return ConsentResponse(
        accepted=bool(row and row.accepted_at), accepted_at=row.accepted_at if row else None
    )


@router.get("/ai-consent", response_model=ConsentResponse)
async def get_ai_consent(user: User, db: Database):
    await membership_for(db, user.id)
    return consent_response(await db.get(WorkoutsConsent, user.id))


@router.put("/ai-consent", response_model=ConsentResponse)
async def update_ai_consent(
    request: ConsentRequest, user: User, db: Database, generation: Generation
):
    await membership_for(db, user.id, generation=generation, write=True)
    row = await db.get(WorkoutsConsent, user.id)
    if row is None:
        row = WorkoutsConsent(
            app_user_id=user.id, generation=generation, disclosure_version=DISCLOSURE_VERSION
        )
        db.add(row)
    if not request.accepted:
        from app.domains.workouts.export_service import invalidate_export_snapshots

        await invalidate_export_snapshots(db, user.id, generation)
    row.accepted_at = now() if request.accepted else None
    if not request.accepted and await optional_table_exists(db, "workouts_health_connections"):
        from app.domains.workouts.health_service import invalidate_health_access

        await invalidate_health_access(db, user.id, generation, {"ai_health_context"})
    if not request.accepted and await db.scalar(
        text("SELECT to_regclass('public.workouts_import_jobs') IS NOT NULL")
    ):
        from app.domains.workouts.imports import cancel_imports, workout_import_worker

        await cancel_imports(db, user.id)
        workout_import_worker.cancel_owner(user.id)
    await db.commit()
    if not request.accepted:
        from app.domains.workouts.coach import workout_coach

        workout_coach.cancel_owner(user.id)
    return consent_response(row)


class GrantRequest(DomainModel):
    scopes: list[GrantScope] = Field(default_factory=list, max_length=7)

    @model_validator(mode="after")
    def unique_scopes(self):
        if len(set(self.scopes)) != len(self.scopes):
            raise ValueError("Grant scopes must be unique")
        return self


class GrantResponse(DomainModel):
    scope: GrantScope
    granted_at: datetime


async def grants_for(db, user_id, generation):
    return [
        GrantResponse(scope=row.scope, granted_at=row.granted_at)
        for row in (
            await db.scalars(
                select(WorkoutsGrant)
                .where(WorkoutsGrant.app_user_id == user_id, WorkoutsGrant.generation == generation)
                .order_by(WorkoutsGrant.scope)
            )
        ).all()
    ]


@router.get("/grants", response_model=list[GrantResponse])
async def get_grants(user: User, db: Database):
    membership = await membership_for(db, user.id)
    return await grants_for(db, user.id, membership.generation)


@router.put("/grants", response_model=list[GrantResponse])
async def replace_grants(request: GrantRequest, user: User, db: Database, generation: Generation):
    await membership_for(db, user.id, generation=generation, write=True)
    previous = set(
        (
            await db.scalars(
                select(WorkoutsGrant.scope).where(
                    WorkoutsGrant.app_user_id == user.id, WorkoutsGrant.generation == generation
                )
            )
        ).all()
    )
    wanted = set(request.scopes)
    if HEALTH_SUMMARY_SCOPE in wanted and not await health_summary_ready(db):
        raise HTTPException(503, "Heart-rate summary storage is being set up")
    if wanted == previous:
        return await grants_for(db, user.id, generation)
    if await optional_table_exists(db, "workouts_recipe_grant_epochs"):
        raise HTTPException(
            409,
            "Use the scoped Recipes or Health connection controls and refresh their current choices",
        )
    removed = previous - wanted
    if removed and await optional_table_exists(db, "workouts_health_connections"):
        from app.domains.workouts.health_service import invalidate_health_access

        await invalidate_health_access(db, user.id, generation, removed)
    await db.execute(delete(WorkoutsGrant).where(WorkoutsGrant.app_user_id == user.id))
    for scope in request.scopes:
        db.add(WorkoutsGrant(app_user_id=user.id, generation=generation, scope=scope))
    await db.commit()
    return await grants_for(db, user.id, generation)


@router.delete("/health-summary-consent")
async def delete_summary_choice(user: User, db: Database, generation: Generation):
    """Turn off and delete saved heart-rate summaries, including corrections."""
    await membership_for(db, user.id, generation=generation, write=True)
    await db.execute(delete(WorkoutsGrant).where(
        WorkoutsGrant.app_user_id == user.id, WorkoutsGrant.generation == generation,
        WorkoutsGrant.scope == HEALTH_SUMMARY_SCOPE))
    from app.domains.workouts.heart_rate_erasure import heart_rate_erasure_ready

    removed_count = 0
    if await heart_rate_erasure_ready(db):
        removed = await db.execute(text("""
            UPDATE workouts_sessions SET content = public.workouts_without_heart_rate(content)
            WHERE app_user_id=:owner AND generation=:generation
                AND (content->'heart_rate'->>'avg' IS NOT NULL OR content->'heart_rate'->>'max' IS NOT NULL
                OR jsonb_path_exists(content, '$.segments[*] ? (@.avg_hr != null || @.max_hr != null)'))
        """), {"owner": user.id, "generation": generation})
        removed_count = removed.rowcount
    elif await db.scalar(text("""SELECT EXISTS(SELECT 1 FROM workouts_sessions
        WHERE app_user_id=:owner AND generation=:generation AND (content->'heart_rate'->>'avg' IS NOT NULL OR content->'heart_rate'->>'max' IS NOT NULL
                OR jsonb_path_exists(content, '$.segments[*] ? (@.avg_hr != null || @.max_hr != null)')))"""),
        {"owner": user.id, "generation": generation}):
        raise HTTPException(503, "Heart-rate summary deletion is being set up")
    from app.domains.workouts.export_service import invalidate_export_snapshots

    await invalidate_export_snapshots(db, user.id, generation)
    await db.commit()
    return {"enabled": False, "deleted_sessions": removed_count}


@router.get("/health-summary-consent")
async def get_summary_choice(user: User, db: Database):
    membership = await membership_for(db, user.id)
    return {"available": await health_summary_ready(db),
            "enabled": await health_summary_enabled(db, user.id, membership.generation)}


@router.put("/health-summary-consent")
async def put_summary_choice(request: HealthSummaryChoice, user: User, db: Database, generation: Generation):
    await membership_for(db, user.id, generation=generation, write=True)
    available = await health_summary_ready(db)
    if request.enabled and not available:
        raise HTTPException(503, "Heart-rate summary storage is being set up")
    enabled = await health_summary_enabled(db, user.id, generation)
    if enabled != request.enabled:
        if request.enabled:
            db.add(WorkoutsGrant(app_user_id=user.id, generation=generation, scope=HEALTH_SUMMARY_SCOPE))
        else:
            await db.execute(delete(WorkoutsGrant).where(
                WorkoutsGrant.app_user_id == user.id, WorkoutsGrant.generation == generation,
                WorkoutsGrant.scope == HEALTH_SUMMARY_SCOPE))
        await db.commit()
    return {"available": available, "enabled": request.enabled}


class ActivityResponse(DomainModel):
    id: UUID
    generation: int
    content: ActivityContext
    created_at: datetime


@router.get("/activities", response_model=list[ActivityResponse])
async def list_activities(user: User, db: Database, limit: Limit = 20, offset: Offset = 0):
    membership = await membership_for(db, user.id)
    return [
        ActivityResponse(
            id=row.id, generation=row.generation, content=row.content, created_at=row.created_at
        )
        for row in await list_owned(
            db, WorkoutsActivity, user.id, membership.generation, limit, offset
        )
    ]


@router.post("/activities", response_model=ActivityResponse, status_code=201)
async def create_activity(
    activity: ActivityContext, user: User, db: Database, generation: Generation
):
    await membership_for(db, user.id, generation=generation, write=True)
    if activity.origin_id is not None:
        raise HTTPException(
            422, "External activity provenance is assigned by the synchronization service"
        )
    row = WorkoutsActivity(
        app_user_id=user.id,
        generation=generation,
        content=bounded_content(activity.model_dump(mode="json")),
    )
    db.add(row)
    await db.commit()
    return ActivityResponse(
        id=row.id, generation=generation, content=row.content, created_at=row.created_at
    )


@router.delete("/data", response_model=EnrollmentResponse)
async def delete_data(user: User, db: Database, generation: Generation):
    membership = await membership_for(db, user.id, write=True, active=False)
    await erase_product_data(db, membership, generation)
    await db.commit()
    from app.domains.workouts.coach import workout_coach

    workout_coach.cancel_owner(user.id)
    return enrollment_response(membership)


class ExportResponse(DomainModel):
    schema_version: Literal[1] = 1
    generated_at: datetime
    enrollment: EnrollmentResponse
    profile: TrainingProfile | None
    profile_revision: int
    ai_consent: ConsentResponse
    grants: list[GrantResponse]
    datasets: dict[str, list[dict]]
    totals: dict[str, int]
    has_more: dict[str, bool]
    offset: int
    limit: int


legacy_exports = APIRouter(route_class=ExportReadRoute)


@legacy_exports.get("/export", response_model=ExportResponse)
async def export_data(
    response: Response,
    user: User,
    db: Database,
    limit: Annotated[int, Query(ge=1, le=10)] = 10,
    offset: Offset = 0,
):
    return await build_export_page(response, user, db, limit, offset)


async def build_export_page(
    response, user, db, limit=10, offset=0, *, source_context: "SnapshotSourceContext | None" = None
):
    if source_context is not None:
        source_context.require_guard(db, user.id, source_context.generation, limit, offset)
        generation = source_context.generation
        metadata = source_context.static_metadata()
        if metadata is None:
            membership = await membership_for(db, user.id, generation=generation)
            profile = await db.get(WorkoutsProfile, user.id)
            source_context.capture_static(
                {
                    "enrollment": enrollment_response(membership).model_dump(mode="json"),
                    "profile": profile.content if profile else None,
                    "profile_revision": profile.revision if profile else 0,
                    "ai_consent": consent_response(
                        await db.get(WorkoutsConsent, user.id)
                    ).model_dump(mode="json"),
                    "grants": [
                        row.model_dump(mode="json")
                        for row in await grants_for(db, user.id, generation)
                    ],
                }
            )
            metadata = source_context.static_metadata()
    else:
        membership = await membership_for(db, user.id)
        profile = await db.get(WorkoutsProfile, user.id)
        generation = membership.generation
    datasets, totals = {}, {}

    async def table_exists(name):
        return (
            name in source_context.tables
            if source_context is not None
            else await optional_table_exists(db, name)
        )

    for name, model in (
        ("workouts", WorkoutRecord),
        ("workout_versions", WorkoutVersion),
        ("programs", WorkoutsProgram),
        ("program_versions", WorkoutsProgramVersion),
        ("sessions", WorkoutsSession),
        ("activities", WorkoutsActivity),
    ):
        records = (
            await list_owned(db, model, user.id, generation, limit, offset)
            if source_context is None or source_context.should_fetch(name, offset)
            else []
        )
        totals[name] = (
            source_context.totals[name]
            if source_context is not None
            else await db.scalar(
                select(func.count())
                .select_from(model)
                .where(model.app_user_id == user.id, model.generation == generation)
            )
        )
        datasets[name] = [
            {
                "id": str(row.id),
                "content": row.content,
                "revision": getattr(row, "revision", None),
                "created_at": row.created_at.isoformat(),
                "client_session_id": str(row.client_session_id)
                if model is WorkoutsSession
                else None,
                "workout_id": str(row.workout_id) if model is WorkoutVersion else None,
                "program_id": str(row.program_id) if model is WorkoutsProgramVersion else None,
            }
            for row in records
        ]
    if await table_exists("workouts_part_results"):
        from app.domains.workouts.part_result_models import PartResultRow

        name = "part_results"
        totals[name] = (source_context.totals[name] if source_context is not None else
                        await db.scalar(select(func.count()).select_from(PartResultRow).where(
                            PartResultRow.app_user_id == user.id, PartResultRow.generation == generation)))
        rows = (await list_owned(db, PartResultRow, user.id, generation, limit, offset)
                if source_context is None or source_context.should_fetch(name, offset) else [])
        datasets[name] = [{c.name: getattr(row, c.name) for c in PartResultRow.__table__.columns} for row in rows]
    from app.domains.workouts.automation_export import export_automation_page

    automation_data, automation_totals = await export_automation_page(
        db, user.id, generation, limit, offset, source_context=source_context
    )
    datasets.update(automation_data)
    totals.update(automation_totals)

    async def dataset_total(name, model):
        if source_context is not None:
            return source_context.totals[name]
        return await db.scalar(
            select(func.count())
            .select_from(model)
            .where(model.app_user_id == user.id, model.generation == generation)
        )

    if await table_exists("workouts_health_connections"):
        from app.domains.workouts.health_models import (
            HealthConnection,
            HealthExportIntent,
            HealthObservation,
        )
        from app.domains.workouts.health_service import export_health_page

        health = await export_health_page(
            db, user.id, generation, limit=limit, offset=offset, source_context=source_context
        )
        datasets["health_connections"] = sorted(
            health["connections"], key=lambda row: row["provider"]
        )[offset : offset + limit]
        datasets["health_observations"] = health["observations"]
        datasets["health_owned_writes"] = health["owned_writes"]
        for name, model in (
            ("health_connections", HealthConnection),
            ("health_observations", HealthObservation),
            ("health_owned_writes", HealthExportIntent),
        ):
            totals[name] = await dataset_total(name, model)
    if await table_exists("workouts_shares"):
        from app.domains.workouts.connection_lifecycle import connection_export_page
        from app.domains.workouts.connection_models import (
            RecipeConnectionReceipt,
            WorkoutCopyReceipt,
            WorkoutShare,
        )

        datasets.update(
            await connection_export_page(
                db, user.id, generation, limit=limit, offset=offset, source_context=source_context
            )
        )
        for name, model in (
            ("recipe_connection_receipts", RecipeConnectionReceipt),
            ("published_training_shares", WorkoutShare),
            ("training_copy_receipts", WorkoutCopyReceipt),
        ):
            totals[name] = await dataset_total(name, model)
    if await table_exists("workouts_library_organization"):
        from app.domains.workouts.library_organization_models import (
            WorkoutLibraryCollection,
            WorkoutLibraryCollectionMember,
            WorkoutLibraryDuplicateReceipt,
            WorkoutLibraryOrganization,
        )
        from app.domains.workouts.library_organization_service import organization_export_page

        organized = await organization_export_page(
            db, user.id, generation, limit=limit, offset=offset, source_context=source_context
        )
        datasets.update({name: page["items"] for name, page in organized.items()})
        for name, model in (
            ("library_organization", WorkoutLibraryOrganization),
            ("library_collections", WorkoutLibraryCollection),
            ("library_collection_members", WorkoutLibraryCollectionMember),
            ("library_duplicate_receipts", WorkoutLibraryDuplicateReceipt),
        ):
            totals[name] = await dataset_total(name, model)
    if await table_exists("workouts_measurements"):
        from app.domains.workouts.measurement_models import WorkoutsMeasurement
        from app.domains.workouts.measurement_service import measurement_export_page

        measurements = await measurement_export_page(
            db, user.id, generation, limit=limit, offset=offset, source_context=source_context
        )
        datasets["measurements"] = measurements["items"]
        totals["measurements"] = await dataset_total("measurements", WorkoutsMeasurement)
    if await table_exists("workouts_activity_log"):
        from app.domains.workouts.activity_log_models import WorkoutsActivityLog
        from app.domains.workouts.activity_log_service import export_activity_logs

        activities = await export_activity_logs(
            db, user.id, generation, limit, offset, source_context=source_context
        )
        datasets["completed_activity_log"] = activities["items"]
        totals["completed_activity_log"] = await dataset_total(
            "completed_activity_log", WorkoutsActivityLog
        )
    if await table_exists("workouts_recipe_grant_epochs"):
        from app.domains.workouts.recipe_grant_service import export_recipe_grant_epoch

        datasets["recipe_grant_epoch"] = (
            []
            if source_context is not None
            and not source_context.should_fetch("recipe_grant_epoch", offset)
            else (
                await export_recipe_grant_epoch(
                    db, user.id, generation, source_context=source_context
                )
            )[offset : offset + limit]
        )
        totals["recipe_grant_epoch"] = (
            source_context.totals["recipe_grant_epoch"]
            if source_context is not None
            else len(
                await export_recipe_grant_epoch(
                    db, user.id, generation, source_context=source_context
                )
            )
        )
    from app.domains.workouts.attempt_receipts import RETENTION, WorkoutAttemptReceipt
    from app.domains.workouts.import_usage_models import WorkoutImportUsage

    for name, model, stamp, fields in (
        ("import_allowance_receipts", WorkoutImportUsage, WorkoutImportUsage.charged_at,
         (WorkoutImportUsage.request_id, WorkoutImportUsage.charged_at)),
        ("ai_attempt_receipts", WorkoutAttemptReceipt, WorkoutAttemptReceipt.admitted_at,
         (WorkoutAttemptReceipt.kind, WorkoutAttemptReceipt.request_id, WorkoutAttemptReceipt.admitted_at)),
    ):
        if not await table_exists(model.__tablename__):
            continue
        query = select(*fields).where(model.app_user_id == user.id)
        if model is WorkoutAttemptReceipt:
            query = query.where(stamp > func.now() - RETENTION)
        totals[name] = (
            source_context.totals[name]
            if source_context is not None
            else await db.scalar(select(func.count()).select_from(query.subquery()))
        )
        datasets[name] = (
            []
            if source_context is not None and not source_context.should_fetch(name, offset)
            else [
                dict(row) | {"request_id": str(row["request_id"]), stamp.key: row[stamp.key].isoformat()}
                for row in (await db.execute(
                    query.order_by(stamp, *fields[:-1]).limit(limit).offset(offset)
                )).mappings()
            ]
        )
    if source_context is None:
        metadata = {
            "enrollment": enrollment_response(membership),
            "profile": profile.content if profile else None,
            "profile_revision": profile.revision if profile else 0,
            "ai_consent": consent_response(await db.get(WorkoutsConsent, user.id)),
            "grants": await grants_for(db, user.id, generation),
        }
    response.headers["Cache-Control"] = "no-store"
    return ExportResponse(
        generated_at=now(),
        **metadata,
        datasets=datasets,
        totals=totals,
        has_more={name: offset + len(rows) < totals[name] for name, rows in datasets.items()},
        offset=offset,
        limit=limit,
    )


# The compatibility export uses the same response lifetime admission as the new
# snapshot reader. Its User dependency and existing method/path remain intact.
router.include_router(legacy_exports)


@router.get("/results")
async def get_results(user: User, db: Database, workout_id: UUID | None = None,
                      benchmark_key: Annotated[str | None, Query(max_length=60)] = None,
                      comparison_key: Annotated[str | None, Query(max_length=200)] = None,
                      scaling: Literal["rx", "scaled", "custom"] | None = None, limit: Limit = 20, offset: Offset = 0):
    from app.domains.workouts.part_results import query_results

    membership = await membership_for(db, user.id)
    return await query_results(db, user.id, membership.generation, workout_id=workout_id, benchmark_key=benchmark_key,
                               comparison_key=comparison_key, scaling=scaling, limit=limit, offset=offset)


@router.get("/benchmarks")
async def get_benchmarks(user: User, db: Database):
    from app.domains.workouts.part_results import benchmark_results

    membership = await membership_for(db, user.id)
    return await benchmark_results(db, user.id, membership.generation)
