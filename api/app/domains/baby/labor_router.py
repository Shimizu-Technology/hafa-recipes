"""Read-only bounded labor visit-link refresh route for Håfa Baby (#1114)."""

from __future__ import annotations

from dataclasses import replace
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import Field, field_validator
from sqlalchemy import select

from app.domains.baby.access import (
    AccessChanged,
    access_for,
    caregiver_labor_attachments,
    family_enabled,
    labor_record_condition,
)
from app.domains.baby.dependencies import Database, Generation, User
from app.domains.baby.labor_projection import (
    _active_personal_grant,
    _is_eligible_personal_original,
    attach_labor_association,
    resolve_labor_associations,
)
from app.domains.baby.labor_storage import labor_capability_requested, labor_storage_available
from app.domains.baby.lifecycle import readable_journal_children, readable_visit_events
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
                provision_personal=False,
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
                parents = tuple(grant for grant in locked_access.spaces if grant.role == "parent")
                link_access = replace(locked_access, spaces=parents, member_spaces=parents)
                journal_children = await readable_journal_children(db, eligible_rows, link_access)
                visit_links = await readable_visit_events(db, eligible_rows, link_access)
                hidden_attachments = await caregiver_labor_attachments(db, eligible_rows, locked_access)
                records = [
                    attach_labor_association(
                        record_response(
                            row,
                            locked_access,
                            journal_children,
                            visit_links,
                            hidden_attachments,
                        ),
                        row,
                        labor_associations,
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
