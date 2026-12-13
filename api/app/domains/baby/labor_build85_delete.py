"""Locked delete of a file-free Build 85 private family step's personal original (#1114).

No route calls this yet. A future ``DELETE /records/{id}`` branch for an old Build 85 family save calls
``access_for(db, actor, client="3", space_id=family, generation=..., write=True)`` and then
``delete_build85_private_record`` with the wire ``revision`` in the same transaction, commits on success,
and rolls back and answers from the rejection's ``reason`` otherwise. Nothing falls back to a shared delete.

In one caller-owned transaction it:
- takes ``lock_build85_mapped_write``'s ordered locks and checks the wire revision, both grants, the
  mapped original and its association, so a stale, partner's or no-longer-authorized delete is refused;
- refuses an original holding files, which waits for the private upload path;
- retires the mapping for good, advancing both revisions with the original, then deletes the original
  as a personal Journal delete does: wiped, kept in its author's Recently Deleted, and resent only on
  the author's personal feed. The family feed and the association stay as they were.

An exact retry with a matching soft-deleted original returns ``already_deleted`` with no writes. Once the
author restores the entry, or the mapping was retired some other way, the old delete is refused instead,
so it can neither take a restored entry away again nor bring the mapping back.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from sqlalchemy import select

from app.domains.baby.access import labor_media_ids, touch
from app.domains.baby.labor_build85_guard import Build85WriteRejected, lock_build85_mapped_write
from app.domains.baby.labor_build85_mapping import (
    BabyLaborBuild85Mapping,
    get_build85_mapping,
    retire_build85_mappings_for_record,
    tombstone_build85_mapping,
)
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected
from app.domains.baby.labor_storage import retire_record_receipts
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyRecord
from app.domains.baby.trash import entry_snapshot, keep_entry


@dataclass(frozen=True)
class Build85PrivateDeleted:
    """The retired mapping, after this delete or the earlier one a lost-reply retry repeats."""

    outcome: Literal["deleted", "already_deleted"]
    record_id: UUID
    mapping: BabyLaborBuild85Mapping


async def _already_deleted(db, access, *, family_space_id, family_generation, record_id, revision) -> Build85PrivateDeleted:
    # The guard locked both rows before it found the tombstone.
    original = await db.get(BabyRecord, record_id)
    mapping = await get_build85_mapping(
        db, app_user_id=access.actor, family_space_id=family_space_id, family_generation=family_generation,
        record_id=record_id)
    # Only a mapped delete advances both revisions with the same deletion stamp.
    # Journal deletion, membership exit and purged markers cannot prove that retry.
    if (original is None or mapping is None or original.deleted_at is None
            or original.app_user_id != access.actor or mapping.personal_record_id != record_id
            or original.space_id != access.personal_space_id or mapping.personal_space_id != original.space_id
            or original.generation != access.member.generation or mapping.personal_generation != original.generation
            or mapping.wire_revision != revision + 1 or mapping.personal_revision != original.revision
            or mapping.deleted_at != original.deleted_at):
        raise Build85WriteRejected("tombstoned", "This Build 85 check was retired")
    return Build85PrivateDeleted("already_deleted", record_id, mapping)


async def _drop_from_collections(db, row, grant) -> None:
    for collection in await db.scalars(select(BabyRecord).where(
        BabyRecord.space_id == row.space_id, BabyRecord.kind == "collection", BabyRecord.deleted_at.is_(None),
    ).order_by(BabyRecord.id).with_for_update()):
        ids = collection.data.get("record_ids", [])
        if str(row.id) in ids:
            collection.data = {**collection.data, "record_ids": [value for value in ids if value != str(row.id)]}
            collection.revision, collection.updated_at = collection.revision + 1, now()
            await touch(collection, grant)


async def delete_build85_private_record(
    db,
    access,
    *,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    expected_wire_revision: int,
) -> Build85PrivateDeleted:
    """Delete, or confirm the earlier delete of, a Build 85 private family step at its wire revision."""
    try:
        locked = await lock_build85_mapped_write(
            db, access, family_space_id=family_space_id, family_generation=family_generation,
            record_id=record_id, expected_wire_revision=expected_wire_revision)
    except Build85WriteRejected as rejected:
        if rejected.reason != "tombstoned":
            raise
        return await _already_deleted(db, access, family_space_id=family_space_id,
                                      family_generation=family_generation, record_id=record_id,
                                      revision=expected_wire_revision)
    row, personal = locked.original, locked.personal
    if row.data.get("attachment_ids") or labor_media_ids(row):
        raise Build85NormalizeRejected("asset_translation", "Build 85 private deletes with files are not supported yet")

    stamp = now()
    mapping = await tombstone_build85_mapping(
        db, app_user_id=access.actor, family_space_id=family_space_id, family_generation=family_generation,
        record_id=record_id, personal_space_id=personal.id, personal_generation=personal.generation,
        expected_lifecycle_id=locked.mapping.lifecycle_id, expected_wire_revision=expected_wire_revision,
        expected_personal_revision=row.revision, deleted_at=stamp)
    await _drop_from_collections(db, row, personal)
    # Any other mapping of this entry goes with it, as a Journal delete retires them.
    await retire_build85_mappings_for_record(db, row, at=stamp)
    await retire_record_receipts(db, record_id=row.id, retired_at=stamp)
    snapshot = entry_snapshot(row)
    row.deleted_at, row.title, row.body, row.data, row.child_id = stamp, "", "", {}, None
    row.revision, row.updated_at = row.revision + 1, stamp
    await touch(row, personal)
    await keep_entry(db, access, personal.generation, row, snapshot, [])
    await db.flush()
    return Build85PrivateDeleted("deleted", record_id, mapping)
