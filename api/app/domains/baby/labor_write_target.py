"""Locked child and optional arrival check for an updated client's private labor save (#1114).

No route calls this yet. A future private check writer calls
``access_for(db, actor, client="3", space_id=child_space, generation=..., write=True)``, locks the
record it writes, then ``lock_labor_write_target`` in the same transaction before staging the
personal original or its association. It commits on success and rolls back on rejection.

The author's personal space and the child's space are both held by ``access_for``'s user and
space locks. This re-reads both grants from the locked rows, then locks the arrival record and
the child, matching the record-then-child order of the Build 85 guard. The child is a family
child or the author's own personal child.

An explicit ``visit_id`` must still be a live same-child arrival in the child's exact space and
generation under lock. ``None`` saves an ungrouped check; nothing here infers or creates a visit.
Every check fails closed with one generic ``LaborWriteTargetRejected`` so a rejection never tells
the writer whether a child, arrival or grant exists.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import inspect, select

from app.domains.baby.labor_build85_guard import _holds_savepoint, _locked_here
from app.domains.baby.labor_projection import is_valid_labor_arrival
from app.domains.baby.labor_storage import labor_storage_available
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)

RejectReason = Literal["storage_unavailable", "unavailable"]


class LaborWriteTargetRejected(ValueError):
    """A private labor save whose child or arrival target must not be used."""

    def __init__(self, reason: RejectReason = "unavailable"):
        super().__init__("Private checks need migration 074" if reason == "storage_unavailable"
                         else "This child or visit is no longer available")
        self.reason = reason


@dataclass(frozen=True)
class LaborWriteTarget:
    """The locked target the caller may link a personal original to, in the current transaction."""

    actor: str
    personal: object
    child_space: object
    child_id: UUID
    visit_id: UUID | None

    @property
    def is_family(self) -> bool:
        return self.child_space.space.kind == "family"


def _live_grants(db, access, *, actor: str, child_space_id: UUID, child_generation: int):
    if (not isinstance(actor, str) or not actor or actor != actor.strip() or len(actor) > 64
            or access.actor != actor or not access.enabled or access.client != "3"):
        raise LaborWriteTargetRejected()
    # Check before reading possibly expired ORM rows, as the Build 85 guard does.
    if not _locked_here(db, access.target) or not _holds_savepoint(db, access.lock_savepoint):
        raise LaborWriteTargetRejected()
    target, member = access.target, access.member
    grants = (target, *access.member_spaces, *access.locked_spaces)
    if inspect(member).expired_attributes or any(inspect(grant.space).expired_attributes for grant in grants):
        raise LaborWriteTargetRejected()
    personal = next((grant for grant in access.member_spaces if grant.id == member.personal_space_id), None)
    locked = {grant.id for grant in access.locked_spaces}
    if (target.id != child_space_id or target.generation != child_generation
            or target.space.status != "active" or target.role != "parent"
            or target.space.kind not in {"family", "personal"}
            or (target.space.kind == "personal" and target.id != member.personal_space_id)
            or personal is None or personal.space.kind != "personal" or personal.space.created_by != actor
            or personal.space.status != "active" or personal.role != "parent"
            or personal.generation != member.generation or member.status != "active"
            or not _locked_here(db, personal) or not {target.id, personal.id} <= locked):
        raise LaborWriteTargetRejected()
    return target, personal


async def lock_labor_write_target(
    db,
    access,
    *,
    actor: str,
    child_space_id: UUID,
    child_generation: int,
    child_id: UUID,
    visit_id: UUID | None = None,
    record_id: UUID | None = None,
) -> LaborWriteTarget:
    """Lock and check the child, and an explicit arrival, a private check by ``actor`` will link to.

    ``record_id`` is the check being written, which can never be its own visit.
    """
    if not await labor_storage_available(db):
        raise LaborWriteTargetRejected("storage_unavailable")
    target, personal = _live_grants(
        db, access, actor=actor, child_space_id=child_space_id, child_generation=child_generation)

    # access_for holds these space locks; re-read so a cached or reused grant can't vouch for itself.
    # Grants read generation from the space row a re-read refreshes, so compare to values taken first.
    is_family = target.space.kind == "family"
    expected = {target.id: (child_generation, target.access_version),
                personal.id: (personal.generation, personal.access_version)}
    for space_id, (generation, access_version) in sorted(expected.items()):
        space = await db.get(BabySpace, space_id, with_for_update=True, populate_existing=True)
        link = await db.get(BabySpaceMember, (space_id, actor), populate_existing=True)
        if (space is None or space.status != "active" or space.generation != generation
                or link is None or link.status != "active" or link.role != "parent"
                or link.access_version != access_version):
            raise LaborWriteTargetRejected()
    membership = await db.get(BabyMembership, actor, populate_existing=True)
    if (membership is None or membership.status != "active" or membership.personal_space_id != personal.id
            or membership.generation != expected[personal.id][0]):
        raise LaborWriteTargetRejected()

    if visit_id is not None:
        # Each writer may already hold a personal original. Never wait on a row
        # outside the target space locks just because its ID was supplied as a visit.
        query = select(BabyRecord).where(
            BabyRecord.id == visit_id, BabyRecord.space_id == child_space_id,
            BabyRecord.generation == child_generation, BabyRecord.child_id == child_id,
            BabyRecord.deleted_at.is_(None), BabyRecord.kind == "journal",
        )
        if not is_family:
            query = query.where(BabyRecord.app_user_id == actor)
        arrival = await db.scalar(query.with_for_update().execution_options(populate_existing=True))
        if not is_valid_labor_arrival(
                arrival, child_id=child_id, child_space_id=child_space_id, child_generation=child_generation,
                is_family_space=is_family, exclude_record_id=record_id):
            raise LaborWriteTargetRejected()
    child = await db.scalar(select(BabyChild.id).where(
        BabyChild.id == child_id, BabyChild.space_id == child_space_id,
        BabyChild.generation == child_generation, BabyChild.deleted_at.is_(None),
    ).with_for_update())
    if child is None:
        raise LaborWriteTargetRejected()
    return LaborWriteTarget(actor, personal, target, child, visit_id)
