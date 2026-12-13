"""Locked authorization and replay checks for Build 85 mapped family saves (#1114).

The save routes are not wired yet. A Build 85 create, edit or delete aimed at a family space calls
``access_for(db, actor, client="3", space_id=family, generation=..., write=True)`` first, then one
of the ``lock_build85_*`` helpers in the same transaction, before touching the personal original.

Lock users and spaces via ``access_for``, then the advisory record ID lock for creates,
then the record, mapping, association and linked child. For a new record, wrap the original
insert and mapping in ``build85_create_insert`` so an ordinary writer winning the ID race
returns a conflict. Propagate rejection out of the transaction before responding.

Every check fails closed with ``Build85WriteRejected``; nothing falls back to a shared write.

A membership row keeps its family generation across leave and rejoin, and the mapping
stores no access version, so stored state alone cannot tell a request from before the leave
from one after the rejoin when no revision moved. Leave and removal retire mappings in the same
locked transaction. Any future in-place parent demotion must do the same.
"""

from __future__ import annotations

import hmac
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import inspect, select, text
from sqlalchemy.exc import IntegrityError

from app.domains.baby.labor_build85_mapping import (
    BabyLaborBuild85Mapping,
    _check_original,
    _validate_actor_and_generations,
    _validate_hmac,
    build85_mapping_storage_available,
    get_build85_mapping,
    is_mapping_tombstoned,
    unlinked_lifecycle,
)
from app.domains.baby.labor_storage import BabyLaborAssociation
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)

RejectReason = Literal["storage_unavailable", "access_changed", "not_found", "tombstoned", "conflict", "stale"]


class Build85WriteRejected(ValueError):
    """A Build 85 mapped save that must not proceed. ``reason`` picks the route's answer."""

    def __init__(self, reason: RejectReason, message: str):
        super().__init__(message)
        self.reason = reason


@dataclass(frozen=True)
class Build85LockedSave:
    """What the caller may act on, all locked in the current transaction."""

    outcome: Literal["new", "replay", "write"]
    family: object
    personal: object
    mapping: BabyLaborBuild85Mapping | None = None
    original: BabyRecord | None = None
    association: BabyLaborAssociation | None = None


def _locked_here(db, grant) -> bool:
    current = db.get_transaction()
    return current is not None and getattr(grant, "transaction", None) is current


def _holds_savepoint(db, savepoint) -> bool:
    if savepoint is None:
        return True
    current = db.sync_session.get_nested_transaction()
    while current is not None:
        if current is savepoint.sync_transaction:
            return current.is_active
        current = current.parent
    return False


@asynccontextmanager
async def build85_create_insert(db):
    """After a new decision, start this block before staging any part of the save."""
    async with db.begin_nested():
        try:
            yield
            await db.flush()
        except IntegrityError as exc:
            cause = exc.orig.__cause__
            if (getattr(cause, "sqlstate", None) != "23505"
                    or getattr(cause, "constraint_name", None) != "baby_records_pkey"):
                raise
            raise Build85WriteRejected("conflict", "This record ID is already in use") from None


async def _lock_live_grants(db, access, *, family_space_id: UUID, family_generation: int):
    """Check the access_for grants, then re-read them from the locked rows."""
    if not await build85_mapping_storage_available(db):
        raise Build85WriteRejected("storage_unavailable", "Build 85 private checks need migration 075")
    actor = _validate_actor_and_generations(app_user_id=access.actor, family_generation=family_generation)
    if not access.enabled or access.client != "3":
        raise Build85WriteRejected("access_changed", "Build 85 saves need a family-enabled client 3")
    # Check before reading possibly expired ORM rows. Require fresh grants after leaving
    # the lock-acquiring savepoint, including when the outer transaction is unchanged.
    if not _locked_here(db, access.target) or not _holds_savepoint(db, access.lock_savepoint):
        raise Build85WriteRejected("access_changed", "Build 85 locks need to be reacquired")
    family = access.target
    member = access.member
    # A later savepoint can expire a touched space even when the original locks
    # survive. Inspect ORM state without triggering an implicit async refresh.
    grants = (family, *access.member_spaces, *access.locked_spaces)
    if inspect(member).expired_attributes or any(inspect(grant.space).expired_attributes for grant in grants):
        raise Build85WriteRejected("access_changed", "Build 85 grants need to be refreshed")
    personal_id = member.personal_space_id
    personal = next((grant for grant in access.member_spaces if grant.id == personal_id), None)
    locked = {grant.id for grant in access.locked_spaces}
    if (family is None or family.id != family_space_id or family.space.kind != "family"
            or family.space.status != "active" or family.role != "parent"
            or family.generation != family_generation
            or personal is None or personal.space.kind != "personal" or personal.space.created_by != actor
            or personal.space.status != "active" or personal.role != "parent"
            or personal.generation != member.generation or member.status != "active"
            or not _locked_here(db, personal) or not {family.id, personal.id} <= locked):
        raise Build85WriteRejected("access_changed", "Build 85 grants are not live and locked")

    # access_for holds these space locks; re-read so a cached or reused grant can't vouch for itself.
    for grant in sorted((family, personal), key=lambda grant: grant.id):
        expected_generation = family_generation if grant is family else member.generation
        space = await db.get(BabySpace, grant.id, with_for_update=True, populate_existing=True)
        link = await db.get(BabySpaceMember, (grant.id, actor), populate_existing=True)
        if (space is None or space.status != "active" or space.generation != expected_generation
                or link is None or link.status != "active" or link.role != "parent"
                or link.access_version != grant.access_version):
            raise Build85WriteRejected("access_changed", "Build 85 grants changed")
    membership = await db.get(BabyMembership, actor, populate_existing=True)
    if (membership is None or membership.status != "active" or membership.personal_space_id != personal.id
            or membership.generation != personal.generation):
        raise Build85WriteRejected("access_changed", "Build 85 personal space changed")
    return actor, family, personal


async def _lock_record_state(db, *, actor: str, family_space_id: UUID, family_generation: int, record_id: UUID):
    original = await db.get(BabyRecord, record_id, with_for_update=True, populate_existing=True)
    mapping = await get_build85_mapping(
        db, app_user_id=actor, family_space_id=family_space_id, family_generation=family_generation,
        record_id=record_id, for_update=True,
    )
    association = await db.get(BabyLaborAssociation, record_id, with_for_update=True, populate_existing=True)
    return original, mapping, association


async def _check_live_mapping(db, mapping, original, association, *, actor, family, personal):
    """The mapped original and its association are still the ones this mapping acknowledged."""
    if mapping.personal_space_id != personal.id or mapping.personal_generation != personal.generation:
        raise Build85WriteRejected("stale", "Build 85 mapping belongs to an earlier personal space")
    try:
        _check_original(original, actor, personal.id, personal.generation, mapping.personal_revision)
    except ValueError:
        raise Build85WriteRejected("stale", "Build 85 personal original changed") from None
    if association is None:
        if mapping.lifecycle_id != unlinked_lifecycle(mapping.record_id, family.id, personal.id):
            raise Build85WriteRejected("stale", "Build 85 association was detached")
        return
    # A newer phone's attach allocates a fresh lifecycle, so the mapping's must still match it.
    if (association.app_user_id != actor or association.personal_space_id != personal.id
            or association.personal_generation != personal.generation
            or association.lifecycle_id != mapping.lifecycle_id
            or association.child_space_id != family.id or association.child_generation != family.generation):
        raise Build85WriteRejected("stale", "Build 85 association changed")
    child = await db.scalar(select(BabyChild.id).where(
        BabyChild.id == association.child_id, BabyChild.space_id == family.id,
        BabyChild.generation == family.generation, BabyChild.deleted_at.is_(None),
    ).with_for_update())
    if child is None:
        raise Build85WriteRejected("stale", "Build 85 child is no longer available")


async def lock_build85_create(
    db,
    access,
    *,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    create_request_hmac: str,
) -> Build85LockedSave:
    """Lock and check a Build 85 family create. ``new`` lets the caller create; ``replay`` returns the original."""
    _validate_hmac(create_request_hmac)
    actor, family, personal = await _lock_live_grants(
        db, access, family_space_id=family_space_id, family_generation=family_generation)
    # An absent primary key cannot be row-locked. Serialize matching IDs even across
    # disjoint families, then read again in a separate statement after any wait.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                     {"key": f"baby:build85:create:{record_id}"})
    original, mapping, association = await _lock_record_state(
        db, actor=actor, family_space_id=family_space_id, family_generation=family_generation, record_id=record_id)
    if mapping is None:
        if original is not None or association is not None:
            raise Build85WriteRejected("conflict", "This record ID is already in use")
        return Build85LockedSave("new", family, personal)
    if is_mapping_tombstoned(mapping):
        raise Build85WriteRejected("tombstoned", "This Build 85 check was deleted")
    if not hmac.compare_digest(mapping.create_request_hmac, create_request_hmac):
        raise Build85WriteRejected("conflict", "A different create already used this record ID")
    await _check_live_mapping(db, mapping, original, association, actor=actor, family=family, personal=personal)
    return Build85LockedSave("replay", family, personal, mapping, original, association)


async def lock_build85_mapped_write(
    db,
    access,
    *,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    expected_wire_revision: int,
) -> Build85LockedSave:
    """Lock and check a Build 85 edit or delete before ``advance``/``tombstone_build85_mapping``."""
    if expected_wire_revision <= 0:
        raise ValueError("expected_wire_revision must be a positive integer")
    actor, family, personal = await _lock_live_grants(
        db, access, family_space_id=family_space_id, family_generation=family_generation)
    original, mapping, association = await _lock_record_state(
        db, actor=actor, family_space_id=family_space_id, family_generation=family_generation, record_id=record_id)
    if mapping is None:
        raise Build85WriteRejected("not_found", "No Build 85 check has this ID here")
    if is_mapping_tombstoned(mapping):
        raise Build85WriteRejected("tombstoned", "This Build 85 check was deleted")
    if mapping.wire_revision != expected_wire_revision:
        raise Build85WriteRejected("stale", "This Build 85 check changed since it was read")
    await _check_live_mapping(db, mapping, original, association, actor=actor, family=family, personal=personal)
    return Build85LockedSave("write", family, personal, mapping, original, association)


async def retire_build85_mappings_for_family_access_loss(
    db, *, app_user_id: str, family_space_id: UUID, at: datetime | None = None,
) -> int:
    """Retire an actor's active mappings for a family they left, were removed from or lost parent role in.

    Call in the membership change's own transaction, after it locks the actor and the family space,
    so a request from before the change can't write after a rejoin. Personal originals stay.
    """
    actor = app_user_id.strip()
    if not actor or actor != app_user_id or len(actor) > 64:
        raise ValueError("app_user_id must be a normalized 1..64 character stable ID")
    if not await build85_mapping_storage_available(db):
        return 0
    rows = list(await db.scalars(
        select(BabyLaborBuild85Mapping)
        .where(BabyLaborBuild85Mapping.app_user_id == actor,
               BabyLaborBuild85Mapping.family_space_id == family_space_id,
               BabyLaborBuild85Mapping.deleted_at.is_(None))
        .order_by(BabyLaborBuild85Mapping.family_generation, BabyLaborBuild85Mapping.record_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ))
    stamp = at or datetime.now(UTC)
    for row in rows:
        row.deleted_at, row.updated_at = stamp, stamp
    if rows:
        await db.flush()
    return len(rows)
