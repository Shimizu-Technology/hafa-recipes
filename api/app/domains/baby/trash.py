"""Recently Deleted: a deleted entry or photo can be taken back for 30 days (docs/hafa-baby/RECENTLY-DELETED.md).

A deleted entry and its files are left exactly as a delete always leaves them (the row wiped, the files `deleted`), so no
other read path, and no older build, ever sees what's kept: only these routes read `baby_trash`. What changes is that
the files' cleanup job waits until `purge_after`. A restore cancels it under its row lock, so the worker can't claim it
mid-restore; Delete now, erasing a space and erasing a personal space make it due at once.

Who sees an item (Leon, Dec 11): in a family, every parent sees what anyone deleted there; a caregiver sees only their
own milestone deletions and their own photos. In a personal space, only its owner.
"""

import asyncio
import base64
import binascii
import hashlib
import json
import time
from datetime import datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import (
    ARRAY,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    and_,
    cast,
    delete,
    func,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.exc import DBAPIError

from app.domains.baby import security
from app.domains.baby.access import (
    CAREGIVER_KINDS,
    CAREGIVER_PHOTO_KINDS,
    HIDDEN_PHOTO_KINDS,
    access_for,
    family_enabled,
    is_labor_linked_attachment,
    is_labor_record,
    labor_linked_attachment,
    labor_linked_ids,
    labor_media_ids,
    refresh_labor_media_access,
    touch,
)
from app.domains.baby.attachments import (
    MAX_TOTAL_BYTES,
    acquire_asset_lock,
    asset_scope,
    attachment_references,
    cleanup_job,
    entry_references,
    read_bytes,
    retire_unreferenced_attachments,
    stored_prefix,
    thumbnail_bytes,
)
from app.domains.baby.dependencies import Access, Database, Generation, User
from app.domains.baby.labor_build85_mapping import retire_build85_mappings_for_record
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    labor_storage_available,
    purge_record_labor_state,
)
from app.domains.baby.lifecycle import check_visit_link, now
from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyImport,
    BabyRecord,
    BabySpace,
    Base,
)
from app.domains.baby.security import BabyRoute
from app.media_lifecycle import acquire_recipe_media_lock
from app.models.deletion import DeletionCleanupJob

TRASH_DAYS = 30
# The entries that hold her own words and photos. Care logs, events, saved posts and lists are deleted at once, as before,
# except for their photos, which are kept apart for the parents (`keep_photos`).
KEPT_KINDS = frozenset({"journal", "milestone", "question"})
# Of those, a caregiver changes only milestones, so that's all of theirs they see: never a diaper's or an event's files.
CAREGIVER_KEPT = KEPT_KINDS & CAREGIVER_KINDS
# The schemas' own limits on an entry's files: a saved post holds 8, everything else 20.
MAX_FILES = {"source": 8}
PURGE_EVERY = 600
PURGE_BATCH = 500
# A page of Recently Deleted, and how many rows it reads at a time to fill one.
PAGE_MAX = 500
PAGE_SCAN = 200
router = APIRouter(tags=["baby"], route_class=BabyRoute)


class BabyTrash(Base):
    """Migration 072. Not in BABY_TABLES, so the startup schema check passes before it's applied."""

    __tablename__ = "baby_trash"
    id = Column(PostgresUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id = Column(PostgresUUID(as_uuid=True), ForeignKey("baby_spaces.id", ondelete="CASCADE"), nullable=False)
    generation = Column(Integer, nullable=False)
    # A family keeps what a former member deleted there, as it keeps their entries ("former member").
    deleted_by = Column(String(64), ForeignKey("app_users.id", ondelete="SET NULL"))
    kind = Column(String(8), nullable=False)
    record_id = Column(PostgresUUID(as_uuid=True), ForeignKey("baby_records.id", ondelete="CASCADE"), nullable=False)
    attachment_ids = Column(JSONB, nullable=False, default=list)
    snapshot = Column(JSONB, nullable=False)
    cleanup_job_id = Column(PostgresUUID(as_uuid=True), ForeignKey("deletion_cleanup_jobs.id", ondelete="SET NULL"))
    deleted_at = Column(DateTime(timezone=True), nullable=False)
    purge_after = Column(DateTime(timezone=True), nullable=False)


async def table_exists(db):
    return bool(await db.scalar(text("SELECT to_regclass('public.baby_trash') IS NOT NULL")))


async def available(db):
    """Deletes are kept only with spaces on and 072 applied; otherwise they go at once, as before."""
    return family_enabled() and await table_exists(db)


def gone(code, status=409):
    return HTTPException(status, {"code": code})


def entry_snapshot(row):
    """What a delete is about to wipe, taken before it does."""
    return {"kind": row.kind, "occurred_at": row.occurred_at.isoformat(), "title": row.title, "body": row.body,
            "data": row.data, "child_id": str(row.child_id) if row.child_id else None}


def audience(space_kind, kind, data, labor):
    """Who sees an entry's photos: its personal owner, a family's parents, or its parents and caregivers too."""
    if space_kind != "family":
        return "owner"
    shown = data.get("caregivers") is True and (kind == "milestone" or kind == "journal" and data.get("moment") is True)
    return "caregivers" if not labor and (kind in CAREGIVER_PHOTO_KINDS or shown) else "parents"


# Narrowest first: a restore to a later one shows the photo to more people.
AUDIENCES = ("owner", "parents", "caregivers")


def space_kind(access, space_id):
    return next((grant.space.kind for grant in access.spaces if grant.id == space_id), "personal")


def file_snapshot(access, row, entry=None):
    """Where a photo was when it came off: its entry's kind, baby and who saw it. `entry` is the entry's own snapshot
    when a delete has already wiped the row."""
    entry = entry or {"kind": row.kind, "child_id": str(row.child_id) if row.child_id else None,
                      "occurred_at": row.occurred_at.isoformat(), "data": row.data}
    data = entry.get("data") or {}
    labor = is_labor_record(SimpleNamespace(kind=entry["kind"], data=data))
    return {"kind": entry["kind"], "child_id": entry["child_id"], "occurred_at": entry["occurred_at"],
            "audience": audience(space_kind(access, row.space_id), entry["kind"], data, labor), "labor": labor}


async def hold(db, actor, files, at):
    """One cleanup for the files a delete just retired, due when they're purged instead of now. A file another entry
    still uses gets none: its bytes stay while anything uses or holds it, and `settle` erases them after the last."""
    files = [row for row in files if row.state == "deleted"]
    if not files:
        return None
    job = cleanup_job(actor, [stored_prefix(row) for row in files], after=at + timedelta(days=TRASH_DAYS))
    db.add(job)
    await db.flush()
    return job


def trash_row(access, row, kind, files, snapshot, job, at, *, item_id=None):
    return BabyTrash(id=item_id or uuid4(), space_id=row.space_id, generation=row.generation, deleted_by=access.actor, kind=kind,
                     record_id=row.id, attachment_ids=[str(file.id) for file in files], snapshot=snapshot,
                     cleanup_job_id=job.id if job else None, deleted_at=at, purge_after=at + timedelta(days=TRASH_DAYS))


def shared_holds_enabled():
    return getattr(security.get_settings(), "baby_shared_photo_holds_enabled", False)


async def still_used(db, access, generation, identifiers):
    """The files a save or delete just took off this entry that another entry or an import still uses, each locked."""
    # Gate creation only. Existing holds must survive a rollback of the writer.
    if not shared_holds_enabled():
        return []
    candidates = sorted({UUID(str(value)) for value in identifiers})
    if not candidates:
        return []
    rows = list(await db.scalars(select(BabyAttachment).where(
        BabyAttachment.id.in_(candidates), asset_scope(access, generation, BabyAttachment),
        BabyAttachment.state == "ready", attachment_references(access, generation, BabyAttachment.id),
    ).order_by(BabyAttachment.id).execution_options(populate_existing=True)))
    for file in rows:
        await acquire_asset_lock(db, file.id)
    return rows


def shared(snapshot, files):
    """Marks the files held without a cleanup of their own, because another entry still used them."""
    ids = [str(file.id) for file in files if file.state != "deleted"]
    return {**snapshot, "shared": ids} if ids else snapshot


async def matching_removals(db, row, wanted, at, *, lock, sweeping=False):
    if not wanted:
        return []
    keys = cast(sorted(wanted), ARRAY(Text))
    query = select(BabyTrash).where(
        BabyTrash.space_id == row.space_id, BabyTrash.generation == row.generation,
        or_(BabyTrash.attachment_ids.op("?|")(keys),
            BabyTrash.snapshot["data"]["attachment_ids"].op("?|")(keys)),
    ).order_by(BabyTrash.purge_after.desc(), BabyTrash.id)
    if at is not None:
        query = query.where(BabyTrash.purge_after > at)
    if sweeping:
        query = query.where(BabyTrash.deleted_at < row.purge_after)
    # A sweep may have marked a row already loaded by the trash list.
    query = query.execution_options(populate_existing=True)
    return await db.scalars(query.with_for_update(nowait=sweeping) if lock else query)


async def protect_existing_removals(db, row, identifiers, at, *, sweeping=False):
    """A removed Birth day link protects earlier recoveries even when new shared holds are off."""
    wanted = {str(value) for value in identifiers}
    for item in await matching_removals(db, row, wanted, at, lock=True, sweeping=sweeping):
        snapshot = item.snapshot
        if snapshot.get("labor") or is_labor_record(SimpleNamespace(kind=snapshot.get("kind"), data=snapshot.get("data"))):
            continue
        protected = set(snapshot.get("protected_files", ()))
        protected.update(wanted.intersection(named(item)))
        item.snapshot = {**snapshot, "protected_files": sorted(protected)}


def protected_ids(item):
    snapshot = item.snapshot
    if snapshot.get("labor") or unverified_journal_file(item) or is_labor_record(
            SimpleNamespace(kind=snapshot.get("kind"), data=snapshot.get("data"))):
        return set(named(item))
    return set(snapshot.get("protected_files", ()))


async def birth_protections(db, row, identifiers, at, *, lock=False):
    """Expired evidence restricts overlapping holds but can never reclaim bytes."""
    wanted = {str(value) for value in identifiers}
    protected, entries, active_since = set(), {}, {}
    # Newest deadlines first, so every surviving link is known before expiry evidence.
    for item in await matching_removals(db, row, wanted, None, lock=lock):
        keys = wanted.intersection(protected_ids(item))
        if item.purge_after <= at:
            protected.update(key for key in keys if active_since.get(key, at) < item.purge_after)
            continue
        for key in wanted.intersection(named(item)):
            active_since[key] = min(active_since.get(key, item.deleted_at), item.deleted_at)
        protected.update(keys)
        if item.kind == "entry" and is_labor_record(SimpleNamespace(
                kind=item.snapshot.get("kind"), data=item.snapshot.get("data"))):
            for key in keys:
                entries.setdefault(key, item)
    return protected, entries


async def retained_birth_photos(db, actor, row, identifiers, retired, at):
    """Keep Birth day protection when the last ordinary link disappears after the journal was deleted."""
    protected, origins = await birth_protections(db, row, identifiers, at, lock=True)
    # Before independent holds, the snapshot alone named the still-live photo.
    # Give the retired bytes to that entry at its existing deadline, once.
    for file in list(retired):
        key = str(file.id)
        item = origins.get(key)
        if item is None or key in item.attachment_ids:
            continue
        # This is a new removal, not a restore. An earlier job which is
        # already due cannot take more files. Keep this removal independent.
        job = await locked_cleanup(db, item)
        checked = now()
        if item.purge_after <= checked or (item.cleanup_job_id and not waiting(job, checked)):
            continue
        prefix = stored_prefix(file)
        if job is None:
            # The current write retires the bytes. The original deleter may no longer have an account.
            job = cleanup_job(actor, [prefix], after=item.purge_after)
            db.add(job)
            await db.flush()
            item.cleanup_job_id = job.id
        else:
            job.storage_prefixes = [*job.storage_prefixes, prefix]
            job.storage_prefix_count = len(job.storage_prefixes)
        item.attachment_ids = [*item.attachment_ids, key]
        retired.remove(file)
    return protected


async def keep_entry(db, access, generation, row, snapshot, identifiers, *, unchanged=None):
    """After `delete_record` wipes a journal entry, milestone or question: keep what it held, files and all.

    A caregiver's delete takes the parents' photos off too, into an item of their own that only the parents see, so the
    caregiver can never erase them, they stop counting against the allowance, and nothing reclaims them as unused.
    False when this delete isn't kept, and the caller retires the files at once as before.
    """
    if row.kind not in KEPT_KINDS or not getattr(access, "enabled", False) or not await available(db):
        return False
    held, others, at = [], [], now()
    await retire_unreferenced_attachments(db, access, generation, identifiers, held=held, others=others, unchanged=unchanged)
    # A file another entry still uses is held too, so this entry can still take it back after that one lets it go.
    shared_files = await still_used(db, access, generation, identifiers)
    linked = await labor_linked_ids(db, access, generation, identifiers) if identifiers else set()
    retired = held + others
    if is_labor_record(SimpleNamespace(kind=row.kind, data=snapshot.get("data"))):
        await protect_existing_removals(db, row, identifiers, at)
    else:
        linked.update(await retained_birth_photos(db, access.actor, row, identifiers, retired, at))
    held, others = [], []
    for file in retired + shared_files:
        # The caregiver can delete their milestone normally without releasing or
        # learning about a Birth day hold, even for a file they uploaded.
        parents_only = file.app_user_id != access.actor or str(file.id) in linked
        (others if access.target.role != "parent" and parents_only else held).append(file)
    if linked:
        snapshot = {**snapshot, "protected_files": sorted(linked)}
    if others or row.kind == "milestone":
        # An empty list distinguishes a known unsplit milestone from a legacy snapshot
        # whose separate parent hold may already have been dismissed.
        snapshot = {**snapshot, "split_files": [str(file.id) for file in others]}
    item = trash_row(access, row, "entry", held, shared(snapshot, held), await hold(db, access.actor, held, at), at)
    db.add(item)
    for protected in (False, True):
        group = [file for file in others if (str(file.id) in linked) == protected]
        if not group:
            continue
        origin = {**file_snapshot(access, row, snapshot), "parents": True, "of": str(item.id)}
        if protected:
            origin["protected_files"] = [str(file.id) for file in group]
        db.add(trash_row(access, row, "file", group, shared(origin, group),
                         await hold(db, access.actor, group, at), at))
    return True


async def photos_of(db, access, generation, identifiers):
    """Which of these files are photos, as opposed to papers, read in the entry's own space."""
    candidates = sorted({UUID(str(value)) for value in identifiers})
    if not candidates:
        return set()
    return {str(value) for value in await db.scalars(select(BabyAttachment.id).where(
        BabyAttachment.id.in_(candidates), asset_scope(access, generation, BabyAttachment),
        BabyAttachment.state != "deleted", BabyAttachment.mime_type.startswith("image/")))}


async def photos_kept(db, access, row):
    """Whether deleting this diaper, visit or other entry can keep its photos. Asked before anything is wiped.

    A caregiver gets the same answer whatever photos the parents added, so a refusal never hints at hidden ones."""
    if row.kind in KEPT_KINDS:
        return True
    enabled = getattr(access, "enabled", False)
    caregiver = enabled and row.kind in HIDDEN_PHOTO_KINDS and access.grant(row, kinds=False).role == "caregiver"
    if caregiver and row.kind == "feeding":
        # A caregiver logs and undoes bottles all day, so every one of theirs is deleted alike, pictured or not: its
        # photos on no other entry are kept for the parents, and one also on another entry stays there (`lone_photos`).
        # Nothing is lost and the answer is the same either way. A nursing feed holds no photos, so it always goes.
        # Only their own revisions (077) keep a hidden photo's removal out of their sync: without them a pictured
        # bottle would reset it and a plain one wouldn't. So without those, or without 072, no bottle of theirs goes.
        from app.domains.baby import viewer_revisions

        return row.data.get("method") != "bottle" or (await available(db) and await viewer_revisions.available(db))
    recovery = enabled and await available(db)
    if recovery and shared_holds_enabled():
        return True
    # With the writer paused, accepting only unshared photos would disclose a hidden link.
    if caregiver:
        return False
    photos = await photos_of(db, access, row.generation, row.data.get("attachment_ids") or [])
    if not photos or not recovery:
        return not photos
    # Under the space write lock, check the same references retirement will see after the delete.
    remaining = await db.scalar(select(BabyAttachment.id).where(
        asset_scope(access, row.generation, BabyAttachment),
        BabyAttachment.id.in_([UUID(key) for key in photos]),
        attachment_references(access, row.generation, BabyAttachment.id, deleting=row.id),
    ).limit(1))
    return remaining is None


def lone_photos(access, row):
    """A caregiver's bottle delete while shared holds are paused keeps only the photos no other entry has (#1242)."""
    return (row.kind == "feeding" and not shared_holds_enabled() and getattr(access, "enabled", False)
            and access.grant(row, kinds=False).role == "caregiver")


async def keep_photos(db, access, generation, row, snapshot, identifiers, *, unchanged=None):
    """After `delete_record` wipes any other entry, a diaper or a visit say: only its photos, kept apart for 30 days.

    The entry itself goes for good, as before, and so do its papers. Its photos come back only as a separate private
    entry (`restricted`), never as the diaper. In a family they're the parents' to see whoever deleted it, so a
    caregiver's delete looks the same with or without hidden photos and never lets them erase one.
    False when there were no photos, and the caller retires everything at once as before.
    """
    if row.kind in KEPT_KINDS or not getattr(access, "enabled", False) or not await available(db):
        return False
    photos = await photos_of(db, access, generation, identifiers)
    if not photos:
        return False
    papers = [value for value in identifiers if str(value) not in photos]
    if papers:
        await retire_unreferenced_attachments(db, access, generation, papers, unchanged=unchanged)
    held, others, at = [], [], now()
    await retire_unreferenced_attachments(db, access, generation, sorted(photos), held=held, others=others,
                                          unchanged=unchanged)
    retired = held + others
    shared_files = await still_used(db, access, generation, photos)
    elsewhere = set()
    if lone_photos(access, row):
        # Not held, since the writer is paused: they stay on the other entry, which keeps them.
        elsewhere = {str(value) for value in await db.scalars(select(BabyAttachment.id).where(
            BabyAttachment.id.in_([UUID(key) for key in photos]), asset_scope(access, generation, BabyAttachment),
            BabyAttachment.state == "ready", entry_references(access, generation, BabyAttachment.id)))}
        # An import doesn't keep a photo once it's done, so one only an import still reads is held for the parents
        # like a shared one: it stays ready for the import, and nothing erases it as unused while it's held.
        imported = list(await db.scalars(select(BabyAttachment).where(
            BabyAttachment.id.in_([UUID(key) for key in photos - elsewhere]), asset_scope(access, generation, BabyAttachment),
            BabyAttachment.state == "ready", attachment_references(access, generation, BabyAttachment.id),
        ).order_by(BabyAttachment.id).execution_options(populate_existing=True)))
        for file in imported:
            await acquire_asset_lock(db, file.id)
        shared_files += imported
    if photos != {str(file.id) for file in retired + shared_files} | elsewhere:
        # Roll back the whole delete if a reference changed after preflight.
        raise gone("recovery_unavailable")
    # Kept in the entry's own order, so a recovery lists them as she chose them.
    order = {str(value): index for index, value in enumerate(identifiers)}
    linked = await labor_linked_ids(db, access, generation, photos)
    linked.update(await retained_birth_photos(db, access.actor, row, photos, retired, at))
    family = space_kind(access, row.space_id) == "family"
    origin = {**file_snapshot(access, row, snapshot), "deleted_entry": True, **({"parents": True} if family else {})}
    # Even a retired photo can be revived by restoring another entry and then linked to Birth day.
    # Hold each independently. The list breaks timestamp ties by descending ID, so assign IDs in that order.
    files = sorted(retired + shared_files, key=lambda file: order[str(file.id)])
    ids = sorted((uuid4() for _ in files), reverse=True)
    for file, item_id in zip(files, ids, strict=True):
        key = str(file.id)
        snapshot_file = {**origin, "protected_files": [key]} if key in linked else origin
        job = await hold(db, access.actor, [file], at)
        db.add(trash_row(access, row, "file", [file], shared(snapshot_file, [file]), job, at, item_id=item_id))
    return True


async def keep_files(db, access, generation, row, identifiers, before=None, *, unchanged=None):
    """Files a save took off an entry, each kept on its own so each can go back. False when they aren't kept.
    `before` is `file_snapshot` of the entry as it was before the save, so a save that also moves it to another baby
    still records where the photo was."""
    if not getattr(access, "enabled", False) or not await available(db):
        return False
    before = before or file_snapshot(access, row)
    held, at = [], now()
    await retire_unreferenced_attachments(db, access, generation, identifiers, held=held, unchanged=unchanged)
    if before.get("labor"):
        await protect_existing_removals(db, row, identifiers, at)
        protected = set()
    else:
        protected = await retained_birth_photos(db, access.actor, row, identifiers, held, at)
    # Taken off here while another entry still has it: this removal gets its own 30 days all the same.
    held += [file for file in await still_used(db, access, generation, identifiers)
             if access.target.role == "parent" or file.app_user_id == access.actor]
    for file in held:
        job = await hold(db, access.actor, [file], at)
        origin = before
        if str(file.id) in protected or await is_labor_linked_attachment(db, file):
            origin = {**before, "protected_files": [str(file.id)]}
        db.add(trash_row(access, row, "file", [file], shared(origin, [file]), job, at))
    return True


async def release(db, items, at):
    """Their rows go, and their files' cleanup comes due now. A job the worker already has is left to it."""
    jobs = [item.cleanup_job_id for item in items if item.cleanup_job_id]
    if jobs:
        await db.execute(update(DeletionCleanupJob).where(
            DeletionCleanupJob.id.in_(jobs), DeletionCleanupJob.status == "queued",
        ).values(next_attempt_at=at, updated_at=at))
    for item in items:
        await db.delete(item)
    await db.flush()
    await settle(db, items)
    await purge_labor(db, items)


async def settle(db, items):
    """Schedule a check on every released shared hold for retired bytes. Concurrent releases can each
    see the other's uncommitted hold. Only the worker, under the asset lock, decides whether to erase."""
    prefixes = {}
    for identifier in sorted({UUID(value) for item in items for value in (item.snapshot or {}).get("shared") or []}):
        file = await db.get(BabyAttachment, identifier, populate_existing=True)
        if file is None or file.state != "deleted":
            continue
        try:
            prefixes.setdefault(file.app_user_id, []).append(stored_prefix(file))
        except HTTPException:
            continue
    for owner, values in prefixes.items():
        db.add(cleanup_job(owner, values))


async def retained(db, prefix):
    """Asked by the cleanup worker under the file's lock, just before it erases a Baby file: is it still on a live
    entry or a running import, or held in Recently Deleted, in its own space at that space's generation? Then it stays.

    An erased space or account has no row or a newer generation left, so its erasure goes ahead as before.
    """
    if not await db.scalar(text("SELECT to_regclass('public.baby_attachments') IS NOT NULL")):
        return False
    file = await db.get(BabyAttachment, UUID(prefix.split("/")[3]), populate_existing=True)
    if file is None or file.space_id is None:
        return False
    try:
        if stored_prefix(file) != prefix:
            return False
    except HTTPException:
        return False
    space = await db.get(BabySpace, file.space_id, populate_existing=True)
    if space is None or space.status != "active" or space.generation != file.generation:
        return False
    named = func.jsonb_build_array(str(file.id))

    def here(model):
        return and_(model.space_id == file.space_id, model.generation == file.generation)

    checks = [
        select(BabyRecord.id).where(here(BabyRecord), BabyRecord.deleted_at.is_(None),
                                    BabyRecord.data["attachment_ids"].contains(named)).exists(),
        select(BabyImport.id).where(here(BabyImport), BabyImport.status.in_(["queued", "processing"]),
                                    BabyImport.request["attachment_ids"].contains(named)).exists(),
    ]
    if await table_exists(db):
        checks.append(select(BabyTrash.id).where(here(BabyTrash), BabyTrash.purge_after > now(),
                                                 BabyTrash.attachment_ids.contains(named)).exists())
    return bool(await db.scalar(select(or_(*checks))))


def unverified_journal_file(item):
    """Older file snapshots lack the marker that distinguishes Birth day from ordinary journals."""
    return item.kind == "file" and item.snapshot.get("kind") == "journal" and "labor" not in item.snapshot


async def drop_file(db, file, access) -> bool:
    """An authorized file deletion ends every hold, after checking all protected references."""
    if not await table_exists(db):
        return False
    dropped = False
    value = str(file.id)
    grant = access.grant(file) if access.enabled else None
    caregiver = grant is not None and grant.role == "caregiver"
    references = BabyTrash.attachment_ids.contains([value])
    if caregiver:
        # Without shared holds, another live link keeps the bytes ready and a
        # deleted entry can still recover them from its snapshot alone.
        references = or_(references, and_(BabyTrash.kind == "entry",
                                          BabyTrash.snapshot.contains({"data": {"attachment_ids": [value]}})))
    items = list(await db.scalars(select(BabyTrash).where(
        BabyTrash.space_id == file.space_id, BabyTrash.generation == file.generation, references,
    ).order_by(BabyTrash.id).with_for_update()))
    if caregiver:
        # Recovery ends at the deadline even if the sweep has not run yet.
        at = now()
        items = [item for item in items if item.purge_after > at]
    if caregiver and items:
        # A file ID cannot grant more authority than the current role has in
        # Recently Deleted. Check every affected item before releasing any.
        files = await attachments_of(db, access, items)
        for item in items:
            if not may_see(access, grant, item, files) or file not in files_for(access, grant, item, files):
                raise HTTPException(404, "Attachment unavailable")
    for item in items:
        if value not in item.attachment_ids:
            continue
        dropped = True
        rest = [other for other in item.attachment_ids if other != value]
        if item.kind == "file" and not rest:
            await db.delete(item)
            continue
        item.attachment_ids = rest
        if value in (item.snapshot.get("shared") or []):
            item.snapshot = {**item.snapshot, "shared": [other for other in item.snapshot["shared"] if other != value]}
    return dropped


async def purge_labor(db, items):
    """A personal Journal entry gone for good takes its labor history and child link with it (#1114).

    Its receipts and Build 85 mapping stay, retired and content-free, so an old retry still can't replay or bring it
    back. Only while it's still deleted, in the same personal space, with nothing else kept that could restore it: a
    restore that got its lock first keeps everything. Before 074 there's nothing to purge.
    """
    entries = {item.record_id: item for item in items
               if item.kind == "entry" and (item.snapshot or {}).get("kind") == "journal"}
    if not entries or not await labor_storage_available(db):
        return
    for record_id in sorted(entries):
        item = entries[record_id]
        record = await db.scalar(select(BabyRecord).where(BabyRecord.id == record_id)
                                 .with_for_update().execution_options(populate_existing=True))
        if (record is None or record.deleted_at is None or record.kind != "journal"
                or record.space_id != item.space_id or record.generation != item.generation):
            continue
        space = await db.get(BabySpace, record.space_id)
        if space is None or space.kind != "personal" or await db.scalar(select(BabyTrash.id).where(
                BabyTrash.record_id == record_id, BabyTrash.kind == "entry").limit(1)):
            continue
        await purge_record_labor_state(db, record_id=record_id)


async def purge_person(db, person):
    """What this person deleted in their own spaces, gone at once. A family keeps what they deleted there."""
    if not await table_exists(db):
        return 0
    items = list(await db.scalars(select(BabyTrash).join(BabySpace, BabySpace.id == BabyTrash.space_id).where(
        BabyTrash.deleted_by == person, BabySpace.kind != "family").order_by(BabyTrash.id).with_for_update()))
    await release(db, items, now())
    return len(items)


async def purge_space(db, space_id):
    """Before a space is erased: everything kept from it goes with it, and now, not in 30 days."""
    if not await table_exists(db):
        return 0
    items = list(await db.scalars(select(BabyTrash).where(BabyTrash.space_id == space_id)
                                  .order_by(BabyTrash.id).with_for_update()))
    await release(db, items, now())
    return len(items)


async def purge_due(db, *, at=None, limit=PURGE_BATCH):
    """Rows past their 30 days. Their files' cleanup came due on its own at the same time, so only the rows go, and
    the labor history of a personal entry they held."""
    if not await table_exists(db):
        return 0
    at = at or now()
    # A file restore may hold the record before requesting the entry. Never wait on
    # either lock in the sweep, and leave busy entries intact for the next pass.
    candidates = (await db.execute(
        select(BabyTrash)
        .join(BabyRecord, BabyRecord.id == BabyTrash.record_id)
        .where(BabyTrash.purge_after <= at)
        .order_by(BabyTrash.purge_after, BabyTrash.id).limit(limit)
        .with_for_update(skip_locked=True)
    )).scalars().all()
    busy = set()
    if candidates and await labor_storage_available(db):
        # Child deletion may hold the link while waiting for another record in this batch.
        # The locked originals prevent fresh FK links. Skip any link we cannot lock now.
        links = select(BabyLaborAssociation.record_id).where(
            BabyLaborAssociation.record_id.in_({row.record_id for row in candidates}))
        existing = set(await db.scalars(links))
        if existing:
            busy = existing.difference(await db.scalars(links.with_for_update(skip_locked=True)))
    # Writers lock their space before starting an unlink. If one is still
    # collecting the files for a successor, leave the evidence for next time.
    protections = {row.id: protected_ids(row) for row in candidates}
    spaces = {row.space_id for row in candidates if protections[row.id]}
    available_spaces = set(await db.scalars(select(BabySpace.id).where(
        BabySpace.id.in_(spaces)).order_by(BabySpace.id).with_for_update(skip_locked=True))) if spaces else set()
    expired = []
    for row in candidates:
        if row.record_id in busy:
            continue
        protected = protections[row.id]
        if protected:
            if row.space_id not in available_spaces:
                continue
            # Older rows predate the per-photo marker. Never remove the only
            # evidence while a restore holds the surviving row's lock.
            try:
                async with db.begin_nested():
                    await protect_existing_removals(db, row, protected, at, sweeping=True)
            except DBAPIError as error:
                if getattr(error.orig, "sqlstate", None) != "55P03":
                    raise
                continue
        expired.append(row.id)
    purged = (await db.execute(delete(BabyTrash).where(BabyTrash.id.in_(expired)).returning(
        BabyTrash.kind, BabyTrash.space_id, BabyTrash.generation, BabyTrash.record_id, BabyTrash.snapshot))).all()
    await settle(db, purged)
    await purge_labor(db, purged)
    await db.commit()
    return len(purged)


_last_purge = {"at": None}


async def purge_now_and_then(sessions):
    """From the import worker's tick: on its first, then at most every ten minutes per process once a sweep succeeds."""
    if _last_purge["at"] is not None and time.monotonic() - _last_purge["at"] < PURGE_EVERY:
        return
    async with sessions() as db:
        while await purge_due(db) == PURGE_BATCH:
            await asyncio.sleep(0)
    _last_purge["at"] = time.monotonic()


def may_see(access, grant, item, files):
    """Every parent of a family sees what anyone deleted there; a caregiver only their own milestone deletions, never
    an item of the parents' photos. In a personal space, only its owner. Always at the space's same generation.

    A caregiver's photo item is theirs only if they uploaded every file in it: a parent made a caregiver keeps the
    photos they took off a milestone, never the other parent's. `files` is `attachments_of` for the item."""
    if grant.generation != item.generation:
        return False
    if grant.space.kind != "family":
        return item.deleted_by == access.actor
    if grant.role == "parent":
        return True
    return (item.deleted_by == access.actor and not item.snapshot.get("parents")
            and item.snapshot.get("kind") in CAREGIVER_KEPT
            and (item.kind != "file" or (not item.snapshot.get("protected_files") and all(
                value in files and files[value].app_user_id == access.actor for value in item.attachment_ids))))


def named(item):
    """Every file an item names: the ones it holds, and the ones its entry had."""
    data = item.snapshot.get("data") if item.kind == "entry" else None
    return [str(value) for value in (data or {}).get("attachment_ids") or []] + list(item.attachment_ids)


async def attachments_of(db, access, items):
    """The files these items name, read once for all of them."""
    wanted = {UUID(value) for item in items for value in named(item)}
    if not wanted:
        return {}
    query = select(BabyAttachment).where(BabyAttachment.id.in_(wanted))
    # A deleted milestone may still name a live file shared with a labor entry.
    # Upload ownership alone must not restore caregiver access, even by saved URL.
    helping = {grant.id: grant.generation for grant in access.spaces if grant.role == "caregiver"}
    if helping:
        query = query.where(or_(BabyAttachment.space_id.not_in(list(helping)), ~labor_linked_attachment()))
    files = {str(row.id): row for row in await db.scalars(query.execution_options(populate_existing=True))}
    # Older removals may predate the protection marker. Check their current
    # recovery rights in one batch per caregiver space, including direct URLs.
    for space, generation in helping.items():
        scoped = [file for file in files.values() if file.space_id == space and file.generation == generation]
        if scoped:
            protected, _ = await birth_protections(db, scoped[0], [file.id for file in scoped], now())
            for key in protected:
                files.pop(key, None)
    return files


async def held_item(db, access, identifier, *, write=False, at=None):
    """A kept item this reader may see, in a space they're still in at the same generation, within its 30 days."""
    if not getattr(access, "enabled", False) or access.client != "3" or not await available(db):
        raise HTTPException(404, "Not found")
    query = select(BabyTrash).where(BabyTrash.id == identifier)
    if write:
        query = query.with_for_update()
    item = await db.scalar(query.execution_options(populate_existing=True))
    grant = next((grant for grant in access.spaces if item is not None and grant.id == item.space_id), None)
    files = await attachments_of(db, access, [item]) if grant is not None else {}
    if item is None or grant is None or not may_see(access, grant, item, files) or item.purge_after <= (at or now()):
        raise HTTPException(404, "Item unavailable")
    if write and grant.id != access.target.id:
        raise HTTPException(422, "Send this item's own space")
    return item, grant, files


def files_for(access, grant, item, files):
    """The files she may see on it: ones it holds, and ones another entry still has. A caregiver's own uploads only."""
    data = item.snapshot.get("data") if item.kind == "entry" else None
    wanted = [str(value) for value in ((data or {}).get("attachment_ids") or item.attachment_ids)]
    rows = {value: files[value] for value in wanted if value in files and files[value].space_id == item.space_id
            and files[value].generation == item.generation}
    held = set(item.attachment_ids)
    # The live Birth day link can disappear before this independent hold expires.
    protected = set(item.snapshot.get("protected_files", ()))
    return [rows[value] for value in wanted if value in rows
            and (rows[value].state == "ready" or rows[value].state == "deleted" and value in held)
            and (grant.role == "parent" or (value not in protected and rows[value].app_user_id == access.actor))]


async def readable_children(db, access, values):
    ids = {UUID(str(value)) for value in values if value}
    if not ids:
        return set()
    return {str(value) for value in await db.scalars(select(BabyChild.id).where(
        BabyChild.id.in_(ids), access.condition(BabyChild), BabyChild.deleted_at.is_(None)))}


def item_response(access, grant, item, files, children, protected):
    snapshot, files = item.snapshot, files_for(access, grant, item, files)
    data = snapshot.get("data") or {}
    child = snapshot.get("child_id")
    entry = {"kind": snapshot.get("kind"), "occurred_at": snapshot.get("occurred_at"),
             "child_id": child if child in children else None}
    if item.kind == "entry":
        entry.update(title=snapshot.get("title") or "", body=(snapshot.get("body") or "")[:280],
                     moment=data.get("moment") is True, concern=data.get("concern") is True)
    elif snapshot.get("deleted_entry"):
        # Never who deleted it: only that the entry is gone and these photos aren't.
        entry["deleted"] = True
        if original_only(item, files) or protected.intersection(item.attachment_ids):
            entry["original_only"] = True
    return {"id": str(item.id), "kind": item.kind, "space_id": str(item.space_id), "record_id": str(item.record_id),
            "deleted_at": item.deleted_at, "purge_after": item.purge_after, "entry": entry,
            "files": [{"id": str(file.id), "name": file.name, "mime_type": file.mime_type} for file in files]}


def page_mark(item):
    """Where the next page starts: just past this item, which the reader has already seen. Never a hidden item's."""
    raw = json.dumps([item.deleted_at.isoformat(), str(item.id)]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def read_mark(before):
    try:
        values = json.loads(base64.b64decode(before + "=" * (-len(before) % 4), altchars=b"-_", validate=True))
        if not isinstance(values, list) or len(values) != 2 or not all(isinstance(v, str) for v in values):
            raise ValueError
        at, identifier = values
        at = datetime.fromisoformat(at)
        if at.tzinfo is None:
            raise ValueError
        return at, UUID(identifier)
    except (ValueError, TypeError, binascii.Error):
        raise HTTPException(422, "Start again from the newest") from None


def seen_by(access):
    """What `may_see` allows, as far as the database can tell, so hidden items never crowd out older ones. A space at
    another generation shows nothing; a caregiver sees only their own milestone deletions without the parents' photos.
    `may_see` still decides: it alone checks who uploaded a caregiver's photos."""
    allowed = []
    for grant in access.spaces:
        here = and_(BabyTrash.space_id == grant.id, BabyTrash.generation == grant.generation)
        if grant.space.kind == "family" and grant.role == "parent":
            allowed.append(here)
        elif grant.space.kind != "family":
            allowed.append(and_(here, BabyTrash.deleted_by == access.actor))
        else:
            allowed.append(and_(here, BabyTrash.deleted_by == access.actor,
                                BabyTrash.snapshot["kind"].astext.in_(sorted(CAREGIVER_KEPT)),
                                BabyTrash.snapshot["parents"].astext.is_distinct_from("true")))
    return or_(*allowed) if allowed else text("false")


@router.get("/trash")
async def recently_deleted(user: User, db: Database, access: Access = None, limit: int = Query(PAGE_MAX, ge=1, le=PAGE_MAX),
                           before: str | None = Query(None, max_length=200)):
    """Newest first, `limit` at a time. `next` is where the following page starts, or null once there's no more. Builds
    without paging send neither and read the first page, as before. A restore or Delete now between pages never skips
    or repeats anything: a page starts just past the last item the reader saw, whatever has gone since."""
    if not getattr(access, "enabled", False) or access.client != "3" or not await available(db):
        raise HTTPException(404, "Not found")
    grants, at, mark = {grant.id: grant for grant in access.spaces}, now(), read_mark(before) if before else None
    shown, files = [], {}
    while len(shown) <= limit:
        query = select(BabyTrash).where(seen_by(access), BabyTrash.purge_after > at)
        if mark:
            query = query.where(or_(BabyTrash.deleted_at < mark[0],
                                    and_(BabyTrash.deleted_at == mark[0], BabyTrash.id < mark[1])))
        batch = list(await db.scalars(query.order_by(BabyTrash.deleted_at.desc(), BabyTrash.id.desc()).limit(PAGE_SCAN)))
        # Each batch's files in one read, however many items it has.
        found = await attachments_of(db, access, batch)
        files.update(found)
        shown += [item for item in batch if may_see(access, grants[item.space_id], item, found)]
        if len(batch) < PAGE_SCAN:
            break
        mark = batch[-1].deleted_at, batch[-1].id
    more, shown = len(shown) > limit, shown[:limit]
    children = await readable_children(db, access, [item.snapshot.get("child_id") for item in shown])
    # A shared photo may have gained a Birth day link since deletion. Check the page in batches by space.
    protected, groups = set(), {}
    for item in shown:
        if item.snapshot.get("deleted_entry"):
            groups.setdefault(item.space_id, (item, set()))[1].update(item.attachment_ids)
    for item, ids in groups.values():
        protected.update(await labor_linked_ids(db, access, item.generation, ids))
        retained, _ = await birth_protections(db, item, ids, at)
        protected.update(retained)
    return {"items": [item_response(access, grants[item.space_id], item, files, children, protected) for item in shown],
            "days": TRASH_DAYS, "next": page_mark(shown[-1]) if more else None}


def waiting(job, at):
    """A cleanup the worker hasn't started and whose time isn't up: once it has, or is due, it's too late."""
    return (job is not None and job.status == "queued" and not job.attempt_count
            and job.next_attempt_at is not None and job.next_attempt_at > at)


@router.get("/trash/{identifier}/files/{file_id}")
async def recently_deleted_file(identifier: UUID, file_id: UUID, user: User, db: Database, access: Access = None,
                                size: str | None = None):
    """A kept file's bytes, or its small picture, while its cleanup hasn't run. Checked again under the file's lock."""
    async def check(access):
        item, grant, files = await held_item(db, access, identifier)
        file = next((row for row in files_for(access, grant, item, files) if row.id == file_id), None)
        if file is None:
            raise HTTPException(404, "Attachment unavailable")
        # A file another entry still used when it came off has no cleanup of its own: it's kept while this is.
        if file.state == "deleted" and str(file.id) not in (item.snapshot.get("shared") or []):
            job = await db.get(DeletionCleanupJob, item.cleanup_job_id, populate_existing=True) if item.cleanup_job_id else None
            if not waiting(job, now()):
                raise HTTPException(404, "Attachment unavailable")
        return file

    await check(access)
    await acquire_recipe_media_lock(db, file_id)
    file = await check(await access_for(db, access.actor, client=access.client))
    if size == "thumb" and file.mime_type.startswith("image/"):
        payload, media_type = await thumbnail_bytes(file)
    else:
        payload, media_type = await read_bytes(file), file.mime_type
    from urllib.parse import quote

    return Response(payload, media_type=media_type, headers={
        "Content-Disposition": f"inline; filename*=UTF-8''{quote(file.name)}",
        "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"})


async def locked_cleanup(db, item):
    if item.cleanup_job_id is None:
        return
    return await db.scalar(select(DeletionCleanupJob).where(DeletionCleanupJob.id == item.cleanup_job_id)
                           .with_for_update().execution_options(populate_existing=True))


async def waiting_cleanup(db, item, at):
    if item.cleanup_job_id is None:
        return
    job = await locked_cleanup(db, item)
    if not waiting(job, at):
        raise gone("erased", 410)
    return job


async def cancel_cleanup(db, item, at):
    job = await waiting_cleanup(db, item, at)
    if job is None:
        return
    # Done with nothing to erase, as an upload's receipt is once its file is in.
    job.status, job.storage_prefixes, job.next_attempt_at = "completed", [], None
    job.completed_at, job.updated_at, job.last_error = at, at, None


async def returnable(db, item, identifiers, held):
    """The files that can go back on its entry: still there in its space, and either held here or still in use.
    Each is locked first, in order, and read under its lock."""
    rows = {}
    for value in sorted({str(value) for value in identifiers}):
        await acquire_asset_lock(db, UUID(value))
        row = await db.get(BabyAttachment, UUID(value), populate_existing=True)
        if row is None or row.space_id != item.space_id or row.generation != item.generation:
            continue
        if row.state == "ready" or row.state == "deleted" and value in held:
            rows[value] = row
    # Under the locks the cleanup takes: once its time is up, the cleanup may already have erased what it held.
    if item.purge_after <= now():
        raise gone("erased", 410)
    return [rows[value] for value in dict.fromkeys(str(value) for value in identifiers) if value in rows]


async def check_room(db, access, item, returning):
    if returning:
        total = await db.scalar(select(func.coalesce(func.sum(BabyAttachment.size), 0)).where(
            asset_scope(access, item.generation, BabyAttachment), BabyAttachment.state != "deleted"))
        if total + sum(row.size for row in returning) > MAX_TOTAL_BYTES:
            raise gone("no_room", 429)
        from app.domains.baby.videos import has_room

        # Videos have their own allowance, and one kept here never stopped counting against it. So this refuses a
        # restore only if the allowance was lowered since.
        if not await has_room(db, asset_scope(access, item.generation, BabyAttachment), item.space_id, item.generation,
                              returning):
            raise gone("no_room", 429)


async def put_back(db, access, item, rows):
    await check_room(db, access, item, [row for row in rows if row.state == "deleted"])
    # Every one is stamped, so a phone that dropped a file with its entry reads it again.
    for row in rows:
        row.state = "ready"
        await touch(row, access.target)
    return [str(row.id) for row in rows]


async def live_child(db, access, kind, child_id, space_id):
    """Its baby, if that baby can still be read from here: a personal note keeps a family baby she still reads."""
    if not child_id:
        return None
    child = await db.scalar(select(BabyChild).where(
        BabyChild.id == UUID(str(child_id)), access.condition(BabyChild), BabyChild.deleted_at.is_(None)).with_for_update(read=True))
    if child is None or (child.space_id != space_id and not (kind == "journal" and access.target.space.kind == "personal")):
        return None
    return child.id


async def live_event(db, space_id, generation, event_id, child_id):
    """A visit it can sit on again: still live in the same space, and for the same baby, as a save would check."""
    event = await db.scalar(select(BabyRecord).where(
        BabyRecord.id == UUID(str(event_id)), BabyRecord.space_id == space_id, BabyRecord.generation == generation,
        BabyRecord.kind == "event", BabyRecord.deleted_at.is_(None)))
    if event is None:
        return False
    try:
        check_visit_link(event, child_id)
    except HTTPException:
        return False
    return True


async def parents_photos(db, item, at):
    """The parents' photos a caregiver's delete took off with it, kept apart; they go back with the entry."""
    return list(await db.scalars(select(BabyTrash).where(
        BabyTrash.record_id == item.record_id, BabyTrash.space_id == item.space_id, BabyTrash.kind == "file",
        BabyTrash.snapshot["of"].astext == str(item.id), BabyTrash.purge_after > at,
    ).order_by(BabyTrash.id).with_for_update()))


async def restore_entry(db, access, grant, item, record, at, choice):
    """Its words, baby, visit and files back on its row. Returns the row and the items that went back with it."""
    if record.deleted_at is None:
        # Back already, without what this held: those files' cleanup is due now.
        if choice.to != "preview":
            await release(db, [item], at)
            await db.commit()
        raise gone("already_back")
    snapshot = item.snapshot
    data = dict(snapshot.get("data") or {})
    child_id = await live_child(db, access, record.kind, snapshot.get("child_id"), item.space_id)
    detached = bool(snapshot.get("child_id") and child_id is None)
    protected = set(snapshot.get("protected_files", ()))
    if is_labor_record(SimpleNamespace(kind=record.kind, data=data)):
        protected.clear()
    else:
        identifiers = data.get("attachment_ids") or []
        retained, _ = await birth_protections(db, item, identifiers, at)
        protected.update(retained)
        protected.update(await labor_linked_ids(db, access, item.generation, identifiers))
    # A caregiver's confirmation must never depend on the parents' separate holds.
    extras = await parents_photos(db, item, at)
    excluded = set(snapshot.get("split_files", ()))
    for extra in extras:
        excluded.update(extra.attachment_ids)
    candidates = item.attachment_ids if grant.role != "parent" else data.get("attachment_ids")
    returning_files = None
    if detached:
        if grant.space.kind == "family" and record.kind == "milestone" and "split_files" not in snapshot:
            # Only family milestones could have a dismissed caregiver split before split_files.
            candidates = item.attachment_ids
        allowed = [value for value in candidates or [] if value not in protected and value not in excluded]
        returning_files = await returnable(db, item, allowed, set(item.attachment_ids))
        candidates = [str(file.id) for file in returning_files]
    if choice.to == "preview" or ((set(candidates or []) - protected) and (detached or choice.confirm is not None)):
        where = audience(grant.space.kind, record.kind, data, is_labor_record(SimpleNamespace(kind=record.kind, data=data)))
        await confirm_place(db, access, grant, item, record, choice, {"child_id": str(child_id) if child_id else None,
                            "audience": where}, "subject" if detached else "changed", where)
    # Only an actual restore starts a new lifecycle (#1114).
    await retire_build85_mappings_for_record(db, record, at=at)
    await cancel_cleanup(db, item, at)
    held, absorbed = set(item.attachment_ids), [item]
    # A protected link was live elsewhere at removal. Keep its independent hold
    # until the original deadline while returning the rest of the entry.
    def keep_protected(source, keys):
        for key in keys:
            db.add(BabyTrash(id=uuid4(), space_id=item.space_id, generation=item.generation, kind="file",
                             record_id=item.record_id, deleted_by=source.deleted_by, attachment_ids=[key],
                             deleted_at=source.deleted_at, purge_after=source.purge_after,
                             snapshot={**file_snapshot(access, record, snapshot), "parents": True,
                                       "protected_files": [key], "shared": [key]}))

    keep_protected(item, protected.intersection(held))
    for extra in extras:
        # Older holds can mix ordinary and protected uploads in a single cleanup job.
        blocked = protected.intersection(extra.attachment_ids)
        if detached or not set(extra.attachment_ids) - blocked:
            continue
        try:
            await cancel_cleanup(db, extra, at)
        except HTTPException:
            continue
        keep_protected(extra, blocked)
        held.update(extra.attachment_ids)
        excluded.difference_update(extra.attachment_ids)
        absorbed.append(extra)
    if "attachment_ids" in data:
        if returning_files is None:
            allowed = [value for value in data["attachment_ids"] if value not in protected and value not in excluded]
            returning_files = await returnable(db, item, allowed, held)
        data["attachment_ids"] = await put_back(db, access, item, returning_files)
    for key in ("event_id", "from_visit"):
        if data.get(key) and not await live_event(db, item.space_id, item.generation, data[key],
                                                  child_id if key == "event_id" else None):
            data.pop(key)
    record.title, record.body, record.data = snapshot.get("title") or "", snapshot.get("body") or "", data
    record.child_id = child_id
    record.deleted_at, record.revision, record.updated_at = None, record.revision + 1, at
    await touch(record, access.target)
    await refresh_labor_media_access(db, record)
    for kept in absorbed:
        await db.delete(kept)
    return record, {kept.id for kept in absorbed}


class RestoreChoice(BaseModel):
    """`original` puts the photo back on its entry; `restricted` keeps it apart, as a private entry in its own space.
    `confirm` is the token a `confirm_destination` answer gave for exactly where the entry is now."""

    model_config = ConfigDict(extra="ignore")
    to: str = Field(default="original", pattern="^(original|restricted|preview)$")
    confirm: str | None = Field(default=None, max_length=128)


def destination(grant, record):
    """Where the photo would go now, in the hold's own space: its entry's baby and who sees the entry's photos."""
    return {"child_id": str(record.child_id) if record.child_id else None,
            "audience": audience(grant.space.kind, record.kind, record.data or {}, is_labor_record(record))}


def changed(item, place):
    """None when the entry is where the photo left it, or seen by fewer people; else why a parent must look first."""
    was = item.snapshot.get("audience")
    # Older saves could capture the *new* child while removing a photo.
    if was not in AUDIENCES or "labor" not in item.snapshot:
        return "uncertain"
    if item.snapshot.get("child_id") != place["child_id"]:
        return "subject"
    if AUDIENCES.index(place["audience"]) > AUDIENCES.index(was):
        return "audience"
    return None


def confirm_token(item, record, removed, restore_to):
    """Bound to this item, this entry's exact revision and where it is: any change after asks again."""
    return hashlib.sha256(json.dumps([str(item.id), str(record.id), record.revision, str(record.space_id),
                                      record.generation, removed, restore_to], sort_keys=True).encode()).hexdigest()


async def shown_place(db, access, value, audience):
    """A baby named to this reader only if they can still read it, so a confirmation never names a hidden one."""
    if not value:
        return {"child_id": None, "audience": audience}
    # A profile correction does not bump the entry revision. Lock both displayed
    # profiles through commit without putting names or dates into error responses.
    revision = await db.scalar(select(BabyChild.revision).where(
        BabyChild.id == UUID(str(value)), access.condition(BabyChild),
        BabyChild.deleted_at.is_(None)).with_for_update(read=True))
    if revision is None:
        return {"child_id": None, "child_unavailable": True, "audience": audience}
    return {"child_id": value, "child_revision": revision, "audience": audience}


async def confirm_place(db, access, grant, item, record, choice, place, why, original_audience, *, original_only=True):
    if grant.role != "parent":
        raise gone("needs_parent", 403)
    removed = await shown_place(db, access, item.snapshot.get("child_id"), original_audience)
    restore_to = await shown_place(db, access, place["child_id"], place["audience"])
    token = confirm_token(item, record, removed, restore_to)
    if choice.to == "preview" or choice.confirm != token:
        raise HTTPException(409, {
            "code": "confirm_destination", "reason": why, "confirm": token,
            "removed": removed, "restore_to": restore_to,
            **({"original_only": True} if original_only else {}),
        })


def original_only(item, rows):
    return bool(item.snapshot.get("labor") or item.snapshot.get("protected_files") or any(
        not row.mime_type.startswith("image/") and row.mime_type != "application/pdf" for row in rows))


async def check_restricted(db, item, rows):
    if unverified_journal_file(item):
        raise gone("unverified_origin")
    # A second parent can add and remove a Birth day link while staging releases the write lock.
    retained, _ = await birth_protections(db, item, item.attachment_ids, now())
    if retained or original_only(item, rows):
        raise gone("stays_on_entry")
    for row in rows:
        if await is_labor_linked_attachment(db, row):
            raise gone("stays_on_entry")


async def prepare_recovery(db, access, item, grant, files):
    from app.domains.baby.moves import stage_copies

    if item.kind != "file" or grant.role != "parent":
        return access
    rows = files_for(access, grant, item, files)
    await check_restricted(db, item, rows)
    await waiting_cleanup(db, item, now())
    if not rows:
        return access
    actor, client, space = access.actor, access.client, grant.id
    snapshots = [SimpleNamespace(id=row.id, object_key=row.object_key, byte_hash=row.byte_hash,
                                 size=row.size, space_id=row.space_id, generation=row.generation, mime_type=row.mime_type)
                 for row in rows]
    # Staging releases the transaction before storage I/O. Lock and authorize again.
    await stage_copies(db, actor, snapshots, private=True)
    return await access_for(db, actor, client=client, space_id=space, write=True)


async def detach_split_files(db, item):
    """Private recovery and Delete now withdraw the link even if another entry still uses the file."""
    if not item.snapshot.get("of"):
        return
    entry = await db.scalar(select(BabyTrash).where(
        BabyTrash.id == UUID(item.snapshot["of"]), BabyTrash.kind == "entry",
        BabyTrash.record_id == item.record_id, BabyTrash.space_id == item.space_id,
        BabyTrash.generation == item.generation).with_for_update())
    if entry is not None:
        data = entry.snapshot.get("data") or {}
        remaining = [key for key in data.get("attachment_ids", []) if key not in item.attachment_ids]
        entry.snapshot = {**entry.snapshot, "data": {**data, "attachment_ids": remaining}}


async def restricted(db, access, grant, item, rows, at):
    """Back as a private entry of its own in the photo's own space: no baby, not a moment, never shown to caregivers,
    and in a personal space kept there. It never brings back its entry, a timer, a reminder or a visit."""
    from app.domains.baby.moves import claim_copy

    await check_restricted(db, item, rows)
    # A new identity cannot revive a previous Today selection or a saved uploader URL.
    job = await waiting_cleanup(db, item, now())
    deadline = min(item.purge_after, job.next_attempt_at) if job else item.purge_after
    await check_room(db, access, item, rows)
    files = [str(await claim_copy(db, access, row, grant)) for row in rows]
    await detach_split_files(db, item)
    await release(db, [item], at)
    snapshot = item.snapshot
    occurred = datetime.fromisoformat(snapshot["occurred_at"]) if snapshot.get("occurred_at") else item.deleted_at
    data = {"private_recovery": True, "attachment_ids": files, **({"just_me": True} if grant.space.kind != "family" else {})}
    record = BabyRecord(
        id=uuid4(), app_user_id=access.actor, space_id=item.space_id, generation=item.generation, kind="journal",
        title="Recovered photo" if len(files) == 1 else "Recovered photos", body="", occurred_at=occurred, data=data,
        child_id=None, creation_hash=hashlib.sha256(json.dumps({"restored": str(item.id)}).encode()).hexdigest())
    await touch(record, access.target)
    # Claiming copies and flushing may wait. A late restore rolls the entire transaction back.
    await db.flush()
    if now() >= deadline:
        raise gone("erased", 410)
    return record


async def restore_file(db, access, grant, item, record, at, choice):
    """Only the selected photo, and only where it's safe: a photo never brings its deleted entry back (#1239)."""
    rows = await returnable(db, item, item.attachment_ids, set(item.attachment_ids))
    parent = grant.role == "parent"
    if not parent and any(row.app_user_id != access.actor for row in rows):
        # Never another person's upload back for a caregiver, nor its cleanup made due by them.
        raise HTTPException(404, "Item unavailable")
    if not rows:
        if choice.to != "preview":
            await release(db, [item], at)
            await db.commit()
        raise gone("erased", 410)
    if unverified_journal_file(item):
        raise gone("unverified_origin")
    if choice.to == "restricted":
        if not parent:
            raise gone("needs_parent", 403)
        return await restricted(db, access, grant, item, rows, at)
    same = record is not None and record.space_id == item.space_id and record.generation == item.generation
    live = same and record.deleted_at is None and (parent or record.kind == "milestone")
    # A Birth day photo may return to its own live Birth day entry, even if another
    # Birth day entry also uses it. Check both removal-time and current links.
    if not (live and item.snapshot.get("labor") and is_labor_record(record)):
        retained, _ = await birth_protections(db, item, item.attachment_ids, at)
        if (retained or item.snapshot.get("labor") or item.snapshot.get("protected_files")
                or await labor_linked_ids(db, access, item.generation, item.attachment_ids)):
            raise gone("stays_on_entry")
    must_return = original_only(item, rows)
    if not live:
        if not parent:
            raise gone("entry_gone")
        if must_return:
            raise gone("stays_on_entry")
        # Never followed into another space or generation, and never named there.
        raise HTTPException(409, {"code": "restricted_only", "reason": "deleted" if same else "moved"})
    if record.kind == "feeding" and record.data.get("method") != "bottle":
        # Only a bottle holds photos (#1242). A feed that has since become a nursing feed can't take one back, so the
        # parent keeps it privately instead. Older builds read "moved", which is near enough: the bottle isn't there.
        if not parent:
            raise gone("entry_gone")
        if must_return:
            raise gone("stays_on_entry")
        raise HTTPException(409, {"code": "restricted_only", "reason": "moved", "not_bottle": True})
    kept = [str(value) for value in record.data.get("attachment_ids") or []]
    merged = kept + [str(row.id) for row in rows if str(row.id) not in kept]
    if len(merged) > MAX_FILES.get(record.kind, 20):
        if must_return or not parent:
            raise gone("entry_full")
        raise HTTPException(409, {"code": "restricted_only", "reason": "full"})
    # A personal Journal can still name a deleted family child without a record revision change.
    # Lock the destination through commit, including on empty requests from earlier clients.
    if record.child_id and not await live_child(db, access, record.kind, record.child_id, record.space_id):
        if not parent:
            raise gone("needs_parent", 403)
        if must_return:
            raise gone("stays_on_entry")
        raise HTTPException(409, {"code": "restricted_only", "reason": "uncertain", "child_unavailable": True})
    place = destination(grant, record)
    why = changed(item, place)
    if why == "uncertain":
        if not parent:
            raise gone("needs_parent", 403)
        if must_return:
            raise gone("stays_on_entry")
        raise HTTPException(409, {"code": "restricted_only", "reason": "uncertain"})
    if choice.to == "preview" or why is not None or choice.confirm is not None:
        await confirm_place(db, access, grant, item, record, choice, place, why or "changed",
                            item.snapshot["audience"], original_only=must_return)
    await cancel_cleanup(db, item, at)
    files = await put_back(db, access, item, rows)
    merged = kept + [value for value in files if value not in kept]
    from app.domains.baby.viewer_revisions import before, record_change

    previous_media, previous = labor_media_ids(record), before(record)
    record.data = {**record.data, "attachment_ids": merged}
    record.revision, record.updated_at = record.revision + 1, at
    # Stamped before the caregiver refresh, whose update flushes this row.
    await touch(record, access.target)
    await refresh_labor_media_access(db, record, previous_media)
    await record_change(db, access, record, previous)
    await db.delete(item)
    return record


@router.post("/trash/{identifier}/restore-choice")
async def restore_choice(identifier: UUID, user: User, db: Database, generation: Generation, choice: RestoreChoice,
                         access: Access = None):
    # A server predating confirmation ignores POST bodies on /restore. Explicit
    # choices use a distinct path so rollback cannot turn them into default restores.
    if choice.to == "original" and not choice.confirm:
        raise HTTPException(422, "Choose a recovery destination")
    return await restore(identifier, user, db, generation, access, choice)


@router.post("/trash/{identifier}/restore")
async def restore(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None,
                  choice: RestoreChoice | None = None):
    access.check_generation(generation)
    item, grant, files = await held_item(db, access, identifier, write=True)
    if choice and choice.to == "restricted":
        fresh = await prepare_recovery(db, access, item, grant, files)
        if fresh is not access:
            access = fresh
            access.check_generation(generation)
            item, grant, _ = await held_item(db, access, identifier, write=True)
    at = now()
    record = await db.scalar(select(BabyRecord).where(BabyRecord.id == item.record_id)
                             .with_for_update().execution_options(populate_existing=True))
    if item.kind == "entry":
        if record is None or record.space_id != item.space_id or record.generation != item.generation:
            if not choice or choice.to != "preview":
                await release(db, [item], at)
                await db.commit()
            raise gone("erased", 410)
        if choice and choice.to == "restricted":
            raise gone("stays_on_entry")
        record, _ = await restore_entry(db, access, grant, item, record, at, choice or RestoreChoice())
    else:
        record = await restore_file(db, access, grant, item, record, at, choice or RestoreChoice())
    await db.commit()
    from app.domains.baby.router import record_reply

    # Read as she reads it now: a caregiver's own photo is hers to see again only once it's back.
    return {"record": await record_reply(db, record, await access_for(db, access.actor, client=access.client))}


@router.delete("/trash/{identifier}", status_code=204)
async def delete_now(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    """Any parent of the family may erase what's kept there; a caregiver only their own milestone with their own photos."""
    access.check_generation(generation)
    item, grant, files = await held_item(db, access, identifier, write=True)
    if grant.role != "parent":
        # A previously protected upload remains parents-only after its live link disappears.
        visible = {str(row.id) for row in files_for(access, grant, item, files)}
        if not visible.issuperset(item.attachment_ids):
            raise gone("not_yours", 403)
    at = now()
    # Older holds may be the only evidence of Birth day protection. Keep
    # that restriction on surviving links before Delete now removes it.
    protected = protected_ids(item)
    if protected:
        await protect_existing_removals(db, item, protected, at)
    await detach_split_files(db, item)
    await release(db, [item], at)
    await db.commit()
    return Response(status_code=204)
