"""Capable-client labor routes for Håfa Baby (#1114): visit-link refresh and private Check create."""

from __future__ import annotations

from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import Field, StrictInt, ValidationError, field_validator
from sqlalchemy import select

from app.config import get_settings
from app.domains.baby.access import (
    AccessChanged,
    access_for,
    caregiver_labor_attachments,
    family_enabled,
    labor_record_condition,
)
from app.domains.baby.dependencies import Database, Generation, User
from app.domains.baby.invites import membership_keys
from app.domains.baby.labor_check_create import LaborCheckCreateRejected, create_labor_check
from app.domains.baby.labor_check_input import LaborCheckInputRejected, parse_labor_check_create
from app.domains.baby.labor_check_time import attach_labor_check_time, resolve_labor_check_times
from app.domains.baby.labor_projection import (
    _active_personal_grant,
    _is_eligible_personal_original,
    attach_labor_association,
    parent_labor_links,
    resolve_labor_associations,
)
from app.domains.baby.labor_storage import labor_capability_requested, labor_storage_available
from app.domains.baby.labor_wire import (
    MAX_REVISION,
    LaborHmacKeyError,
    labor_hmac_key_from_settings,
    labor_writes_enabled,
)
from app.domains.baby.labor_write_target import LaborWriteTargetRejected
from app.domains.baby.models import BabyRecord
from app.domains.baby.schemas import DomainModel
from app.domains.baby.security import BabyRoute

LABOR_LINK_REFRESH_MAX_BATCH_SIZE = 50

router = APIRouter(tags=["baby"], route_class=BabyRoute)


class LaborLinkRefreshRequest(DomainModel):
    """Strict bounded batch request for personal labor original link refresh."""

    record_ids: list[UUID] = Field(min_length=1, max_length=LABOR_LINK_REFRESH_MAX_BATCH_SIZE)

    @field_validator("record_ids")
    @classmethod
    def distinct_record_ids(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("record_ids must not contain duplicate IDs")
        return value


async def _require_labor_refresh_headers(request: Request, user: User) -> str:
    if not family_enabled():
        raise HTTPException(404, "Not found")
    if request.headers.get("X-Baby-Client") != "3":
        raise HTTPException(403, "Update Baby before refreshing labor links")
    if not labor_capability_requested(request.headers):
        raise HTTPException(403, "Baby labor capability is required")
    return user.id


@router.post("/labor/links/refresh")
async def refresh_labor_links(
    body: LaborLinkRefreshRequest,
    request: Request,
    db: Database,
    generation: Generation,
    actor: str = Depends(_require_labor_refresh_headers),
):
    """Re-resolve authorized ``labor_association`` projections for a bounded batch of personal originals.

    Read-only: locks the same membership graph as ``changes_access``, checks the
    author's personal generation fence and migration 074 storage availability,
    returns full personal record responses plus uniform ``gone_ids`` for any
    ineligible/missing/unauthorized ID, and always rolls back with no cursor or
    storage side effects.
    """
    from app.domains.baby.router import record_response

    await db.rollback()
    for attempt in range(2):
        try:
            locked_access = await access_for(
                db,
                actor,
                client="3",
                write=True,
                bootstrap=True,
                poll=True,
                personal_refresh=True,
            )
            personal_grant = _active_personal_grant(locked_access)
            if personal_grant is None:
                raise HTTPException(409, "Open Baby to initialize your personal space")
            if generation != personal_grant.generation:
                raise HTTPException(409, "Baby data changed; refresh before reading")

            if not await labor_storage_available(db):
                raise HTTPException(503, "Baby labor link refresh is temporarily unavailable")

            rows = list(
                await db.scalars(
                    select(BabyRecord).where(
                        BabyRecord.id.in_(body.record_ids),
                        BabyRecord.deleted_at.is_(None),
                        BabyRecord.app_user_id == locked_access.actor,
                        BabyRecord.space_id == personal_grant.id,
                        BabyRecord.generation == personal_grant.generation,
                        labor_record_condition(BabyRecord),
                    )
                )
            )
            eligible_by_id = {
                row.id: row
                for row in rows
                if _is_eligible_personal_original(
                    row,
                    actor=locked_access.actor,
                    personal_space_id=personal_grant.id,
                    personal_generation=personal_grant.generation,
                )
            }
            eligible_rows = []
            gone_ids: list[str] = []
            for record_id in body.record_ids:
                row = eligible_by_id.get(record_id)
                if row is not None:
                    eligible_rows.append(row)
                else:
                    gone_ids.append(str(record_id))

            if eligible_rows:
                labor_associations = await resolve_labor_associations(
                    db,
                    eligible_rows,
                    locked_access,
                    headers=request.headers,
                    storage_available=True,
                )
                # Ordinary Journal links allow caregivers. Labor refresh must
                # also require parent access for pre-association child and visit IDs.
                links = await parent_labor_links(db, eligible_rows, locked_access, request.headers)
                hidden_attachments = await caregiver_labor_attachments(db, eligible_rows, locked_access)
                # Saved zone, local time and precision, kept even after the child or visit link is lost.
                labor_times = await resolve_labor_check_times(
                    db,
                    eligible_rows,
                    locked_access,
                    headers=request.headers,
                    storage_available=True,
                )
                records = [
                    attach_labor_check_time(
                        attach_labor_association(
                            record_response(
                                row,
                                locked_access,
                                links.children,
                                links.visits,
                                hidden_attachments,
                            ),
                            row,
                            labor_associations,
                        ),
                        row,
                        labor_times,
                    )
                    for row in eligible_rows
                ]
            else:
                records = []

            return {"records": records, "gone_ids": gone_ids}
        except AccessChanged:
            if attempt == 1:
                raise HTTPException(409, "Baby access changed. Refresh and try again.") from None
        finally:
            await db.rollback()


# The personal space the phone saw when it queued the check. Sent beside the four create fields.
CHECK_FENCE_FIELDS = frozenset({"personal_space_id", "personal_generation", "membership_key"})
CHECK_REFUSED = {
    "unavailable_writes": (503, "Private checks aren't available yet. Retry later."),
    "malformed": (422, "Enter valid check details"),
    "unavailable": (404, "Item unavailable"),
    "rejoined": (409, "Family membership changed after this check was queued"),
    "reset": (409, "Baby data was reset after this check was queued"),
}


class LaborCheckFence(DomainModel):
    """The author's personal space and generation captured when the check was queued."""

    personal_space_id: UUID
    personal_generation: StrictInt = Field(ge=1, le=MAX_REVISION)
    membership_key: str | None = Field(default=None, pattern=r"^mk1_[0-9a-f]{64}$")


async def _require_labor_write_headers(request: Request, user: User) -> str:
    if not family_enabled():
        raise HTTPException(404, "Not found")
    clients = request.headers.getlist("X-Baby-Client")
    if not clients or any(client != "3" for client in clients):
        raise HTTPException(403, "Update Baby before saving private checks")
    if not labor_capability_requested(request.headers):
        raise HTTPException(403, "Baby labor capability is required")
    return user.id


def _refused(reason: str) -> HTTPException:
    return HTTPException(*CHECK_REFUSED[reason])


async def _check_reply(db, row, access, headers) -> dict:
    """The original as the refresh route projects it, with its current authorized association."""
    from app.domains.baby.router import record_response

    associations = await resolve_labor_associations(db, [row], access, headers=headers, storage_available=True)
    links = await parent_labor_links(db, [row], access, headers)
    hidden_attachments = await caregiver_labor_attachments(db, [row], access)
    return attach_labor_association(
        record_response(row, access, links.children, links.visits, hidden_attachments), row, associations)


@router.post("/labor/checks")
async def create_private_labor_check(
    request: Request,
    db: Database,
    actor: str = Depends(_require_labor_write_headers),
):
    """Create, or replay after a lost reply, a capable client's private check as a personal original.

    The body is ``create_labor_check``'s four fields plus ``personal_space_id`` and ``personal_generation``
    captured when the phone queued the check. Both must still match the author's membership under the
    write locks, even for a family child, so a check queued before a Baby erase never returns after
    re-enrolling and rejoining. A family child also requires the queue-time membership_key from
    bootstrap or changes. Never refresh that key on retry. Every refusal rolls back and is content-free; nothing falls back to a
    shared write.
    """
    await db.rollback()
    settings = get_settings()
    if getattr(settings, "baby_labor_private_creates_required", False) is not True:
        raise _refused("unavailable_writes")
    try:
        key = labor_hmac_key_from_settings(settings)
    except LaborHmacKeyError:
        raise _refused("unavailable_writes") from None
    replay_only = not labor_writes_enabled(settings)
    try:
        body = await request.json()
    except ValueError:
        raise _refused("malformed") from None
    if not isinstance(body, dict):
        raise _refused("malformed")
    submitted = {name: value for name, value in body.items() if name not in CHECK_FENCE_FIELDS}
    try:
        fence = LaborCheckFence.model_validate({name: body[name] for name in CHECK_FENCE_FIELDS if name in body})
        # Validate before taking any lock. The helper re-parses against the locked membership.
        parsed = parse_labor_check_create(
            submitted, actor_id=actor, personal_space_id=fence.personal_space_id,
            personal_generation=fence.personal_generation, key=key)
        link = parsed.association
        # Older Journal readers render every timestamp as exact. Allow approximate
        # saves only once unsupported projections are hidden across all read paths.
        if link.time_precision != "exact":
            raise HTTPException(422, "Approximate check times are not supported yet")
    except LaborCheckInputRejected as rejected:
        raise HTTPException(422, str(rejected)) from None
    except (ValidationError, ValueError):
        raise _refused("malformed") from None

    for attempt in range(2):
        try:
            if not await labor_storage_available(db):
                raise _refused("unavailable_writes")
            try:
                access = await access_for(db, actor, client="3", space_id=link.child_space_id,
                                          generation=link.child_generation, write=True)
            except AccessChanged:
                raise
            except HTTPException as exc:
                # Whether a space exists, or the actor ever belonged to it, is not this reply's to say.
                if exc.status_code in {403, 404}:
                    raise _refused("unavailable") from None
                raise
            member = access.member
            # access_for holds the actor's user lock; lock_labor_write_target re-reads this membership.
            if (member.personal_space_id, member.generation) != (fence.personal_space_id, fence.personal_generation):
                raise _refused("reset")
            # A new invite can restore both generations without restoring the old membership.
            # Compare only after authorization and under the actor and space locks.
            if access.target.space.kind == "family":
                if access.target.role != "parent":
                    raise _refused("unavailable")
                if fence.membership_key is None:
                    raise _refused("malformed")
                if (await membership_keys(db, access)).get(link.child_space_id) != fence.membership_key:
                    raise _refused("rejoined")
            elif fence.membership_key is not None:
                raise _refused("malformed")
            try:
                saved = await create_labor_check(db, access, submitted, key=key, replay_only=replay_only)
            except LaborCheckCreateRejected as rejected:
                raise HTTPException(409, str(rejected)) from None
            except LaborWriteTargetRejected as rejected:
                raise _refused("unavailable_writes" if rejected.reason == "storage_unavailable"
                               else "unavailable") from None
            # The receipt binds the named zone to the original request, including
            # on replay. Project the persisted instant in that zone on both paths.
            await db.refresh(saved.original)
            reply = await _check_reply(db, saved.original, access, request.headers)
            reply["event_timezone"] = parsed.event_timezone
            reply["occurred_at"] = saved.original.occurred_at.astimezone(ZoneInfo(parsed.event_timezone))
            if saved.outcome == "created":
                await db.commit()
            return reply
        except AccessChanged:
            if attempt == 1:
                raise HTTPException(409, "Baby access changed. Refresh and try again.") from None
        finally:
            await db.rollback()
