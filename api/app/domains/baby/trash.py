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
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Query, Response
from sqlalchemy import (
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    and_,
    delete,
    func,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID

from app.domains.baby import security
from app.domains.baby.access import (
    CAREGIVER_KINDS,
    access_for,
    family_enabled,
    labor_linked_attachment,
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
# The entries that hold her own words and photos. Care logs, events, saved posts and lists are deleted at once, as before.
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


def file_snapshot(row):
    return {"kind": row.kind, "child_id": str(row.child_id) if row.child_id else None,
            "occurred_at": row.occurred_at.isoformat()}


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


def trash_row(access, row, kind, files, snapshot, job, at):
    return BabyTrash(id=uuid4(), space_id=row.space_id, generation=row.generation, deleted_by=access.actor, kind=kind,
                     record_id=row.id, attachment_ids=[str(file.id) for file in files], snapshot=snapshot,
                     cleanup_job_id=job.id if job else None, deleted_at=at, purge_after=at + timedelta(days=TRASH_DAYS))


async def still_used(db, access, generation, identifiers):
    """The files a save or delete just took off this entry that another entry or an import still uses, each locked."""
    # Gate creation only. Existing holds must survive a rollback of the writer.
    if not getattr(security.get_settings(), "baby_shared_photo_holds_enabled", False):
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
    for file in await still_used(db, access, generation, identifiers):
        (others if access.target.role != "parent" and file.app_user_id != access.actor else held).append(file)
    item = trash_row(access, row, "entry", held, shared(snapshot, held), await hold(db, access.actor, held, at), at)
    db.add(item)
    if others:
        db.add(trash_row(access, row, "file", others,
                         shared({**file_snapshot(row), "parents": True, "of": str(item.id)}, others),
                         await hold(db, access.actor, others, at), at))
    return True


async def keep_files(db, access, generation, row, identifiers, *, unchanged=None):
    """Files a save took off an entry, each kept on its own so each can go back. False when they aren't kept."""
    if not getattr(access, "enabled", False) or not await available(db):
        return False
    held, at = [], now()
    await retire_unreferenced_attachments(db, access, generation, identifiers, held=held, unchanged=unchanged)
    # Taken off here while another entry still has it: this removal gets its own 30 days all the same.
    held += [file for file in await still_used(db, access, generation, identifiers)
             if access.target.role == "parent" or file.app_user_id == access.actor]
    for file in held:
        job = await hold(db, access.actor, [file], at)
        db.add(trash_row(access, row, "file", [file], shared(file_snapshot(row), [file]), job, at))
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


async def drop_file(db, file) -> bool:
    """An explicit Delete of a file ends every removal of it still held: it goes with the file, now."""
    if not await table_exists(db):
        return False
    dropped = False
    value = str(file.id)
    for item in list(await db.scalars(select(BabyTrash).where(
            BabyTrash.space_id == file.space_id, BabyTrash.generation == file.generation,
            BabyTrash.attachment_ids.contains([value]),
    ).order_by(BabyTrash.id).with_for_update())):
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
        select(BabyTrash.id, BabyTrash.record_id)
        .join(BabyRecord, BabyRecord.id == BabyTrash.record_id)
        .where(BabyTrash.purge_after <= at)
        .order_by(BabyTrash.purge_after, BabyTrash.id).limit(limit)
        .with_for_update(skip_locked=True)
    )).all()
    busy = set()
    if candidates and await labor_storage_available(db):
        # Child deletion may hold the link while waiting for another record in this batch.
        # The locked originals prevent fresh FK links. Skip any link we cannot lock now.
        links = select(BabyLaborAssociation.record_id).where(
            BabyLaborAssociation.record_id.in_({row.record_id for row in candidates}))
        existing = set(await db.scalars(links))
        if existing:
            busy = existing.difference(await db.scalars(links.with_for_update(skip_locked=True)))
    expired = [row.id for row in candidates if row.record_id not in busy]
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
            and (item.kind != "file" or all(value in files and files[value].app_user_id == access.actor
                                            for value in item.attachment_ids)))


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
    helping = [grant.id for grant in access.spaces if grant.role == "caregiver"]
    if helping:
        query = query.where(or_(BabyAttachment.space_id.not_in(helping), ~labor_linked_attachment()))
    return {str(row.id): row for row in await db.scalars(query.execution_options(populate_existing=True))}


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
    return [rows[value] for value in wanted if value in rows
            and (rows[value].state == "ready" or rows[value].state == "deleted" and value in held)
            and (grant.role == "parent" or rows[value].app_user_id == access.actor)]


async def readable_children(db, access, values):
    ids = {UUID(str(value)) for value in values if value}
    if not ids:
        return set()
    return {str(value) for value in await db.scalars(select(BabyChild.id).where(
        BabyChild.id.in_(ids), access.condition(BabyChild), BabyChild.deleted_at.is_(None)))}


def item_response(access, grant, item, files, children):
    snapshot, files = item.snapshot, files_for(access, grant, item, files)
    data = snapshot.get("data") or {}
    child = snapshot.get("child_id")
    entry = {"kind": snapshot.get("kind"), "occurred_at": snapshot.get("occurred_at"),
             "child_id": child if child in children else None}
    if item.kind == "entry":
        entry.update(title=snapshot.get("title") or "", body=(snapshot.get("body") or "")[:280],
                     moment=data.get("moment") is True, concern=data.get("concern") is True)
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
    return {"items": [item_response(access, grants[item.space_id], item, files, children) for item in shown],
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


async def cancel_cleanup(db, item, at):
    """Under the job's row lock: once the worker has it, or its time is up, it's too late."""
    if item.cleanup_job_id is None:
        return
    job = await db.scalar(select(DeletionCleanupJob).where(DeletionCleanupJob.id == item.cleanup_job_id)
                          .with_for_update().execution_options(populate_existing=True))
    if not waiting(job, at):
        raise gone("erased", 410)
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


async def put_back(db, access, item, rows):
    returning = [row for row in rows if row.state == "deleted"]
    if returning:
        total = await db.scalar(select(func.coalesce(func.sum(BabyAttachment.size), 0)).where(
            asset_scope(access, item.generation, BabyAttachment), BabyAttachment.state != "deleted"))
        if total + sum(row.size for row in returning) > MAX_TOTAL_BYTES:
            raise gone("no_room", 429)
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
        BabyChild.id == UUID(str(child_id)), access.condition(BabyChild), BabyChild.deleted_at.is_(None)))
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


async def restore_entry(db, access, item, record, at):
    """Its words, baby, visit and files back on its row. Returns the row and the items that went back with it."""
    if record.deleted_at is None:
        # Back already, without what this held: those files' cleanup is due now.
        await release(db, [item], at)
        await db.commit()
        raise gone("already_back")
    # It comes back in a new lifecycle: any Build 85 mapping still active stays retired (#1114).
    await retire_build85_mappings_for_record(db, record, at=at)
    snapshot = item.snapshot
    data = dict(snapshot.get("data") or {})
    await cancel_cleanup(db, item, at)
    held, absorbed = set(item.attachment_ids), [item]
    for extra in await parents_photos(db, item, at):
        try:
            await cancel_cleanup(db, extra, at)
        except HTTPException:
            continue
        held.update(extra.attachment_ids)
        absorbed.append(extra)
    if "attachment_ids" in data:
        data["attachment_ids"] = await put_back(db, access, item, await returnable(db, item, data["attachment_ids"], held))
    child_id = await live_child(db, access, record.kind, snapshot.get("child_id"), item.space_id)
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


async def entry_item(db, access, grant, item, at):
    """The entry a file came off, if it's in Recently Deleted too and this reader may take it back."""
    entry = await db.scalar(select(BabyTrash).where(
        BabyTrash.record_id == item.record_id, BabyTrash.kind == "entry", BabyTrash.space_id == item.space_id,
        BabyTrash.generation == item.generation, BabyTrash.purge_after > at,
    ).order_by(BabyTrash.deleted_at.desc()).limit(1).with_for_update())
    return entry if entry is not None and may_see(access, grant, entry, {}) else None


async def restore_file(db, access, grant, item, record, at):
    rows = await returnable(db, item, item.attachment_ids, set(item.attachment_ids))
    parent = grant.role == "parent"
    if not parent and any(row.app_user_id != access.actor for row in rows):
        # Never another person's upload back for a caregiver, nor its cleanup made due by them.
        raise HTTPException(404, "Item unavailable")
    if not rows:
        await release(db, [item], at)
        await db.commit()
        raise gone("erased", 410)
    same = record is not None and record.space_id == item.space_id and record.generation == item.generation
    if same and record.deleted_at is not None:
        entry = await entry_item(db, access, grant, item, at)
        if entry is not None:
            record, absorbed = await restore_entry(db, access, entry, record, at)
            if item.id in absorbed:
                return record
    live = same and record.deleted_at is None and (parent or record.kind == "milestone")
    if not live and not parent:
        raise gone("entry_gone")
    await cancel_cleanup(db, item, at)
    files = await put_back(db, access, item, rows)
    if live:
        kept = [str(value) for value in record.data.get("attachment_ids") or []]
        merged = kept + [value for value in files if value not in kept]
        if len(merged) <= MAX_FILES.get(record.kind, 20):
            from app.domains.baby.viewer_revisions import before, record_change

            previous_media, previous = labor_media_ids(record), before(record)
            record.data = {**record.data, "attachment_ids": merged}
            await refresh_labor_media_access(db, record, previous_media)
            record.revision, record.updated_at = record.revision + 1, at
            await touch(record, access.target)
            await record_change(db, access, record, previous)
            await db.delete(item)
            return record
        if not parent:
            raise gone("entry_full")
    # Its entry is gone, full, or elsewhere: back as a moment of its own in the same space, shown to nobody new, and in
    # a personal space kept there, so Create family never takes it along.
    snapshot = item.snapshot
    occurred = datetime.fromisoformat(snapshot["occurred_at"]) if snapshot.get("occurred_at") else item.deleted_at
    data = {"moment": True, "attachment_ids": files, **({"just_me": True} if grant.space.kind != "family" else {})}
    record = BabyRecord(
        id=uuid4(), app_user_id=access.actor, space_id=item.space_id, generation=item.generation, kind="journal",
        title="", body="", occurred_at=occurred, data=data,
        child_id=await live_child(db, access, "journal", snapshot.get("child_id"), item.space_id),
        creation_hash=hashlib.sha256(json.dumps({"restored": str(item.id)}).encode()).hexdigest())
    await touch(record, access.target)
    await db.delete(item)
    return record


@router.post("/trash/{identifier}/restore")
async def restore(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    access.check_generation(generation)
    item, grant, _ = await held_item(db, access, identifier, write=True)
    at = now()
    record = await db.scalar(select(BabyRecord).where(BabyRecord.id == item.record_id)
                             .with_for_update().execution_options(populate_existing=True))
    if item.kind == "entry":
        if record is None or record.space_id != item.space_id or record.generation != item.generation:
            await release(db, [item], at)
            await db.commit()
            raise gone("erased", 410)
        record, _ = await restore_entry(db, access, item, record, at)
    else:
        record = await restore_file(db, access, grant, item, record, at)
    await db.commit()
    from app.domains.baby.router import record_reply

    # Read as she reads it now: a caregiver's own photo is hers to see again only once it's back.
    return {"record": await record_reply(db, record, await access_for(db, access.actor, client=access.client))}


@router.delete("/trash/{identifier}", status_code=204)
async def delete_now(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    """Any parent of the family may erase what's kept there; a caregiver only their own milestone with their own photos."""
    access.check_generation(generation)
    item, grant, files = await held_item(db, access, identifier, write=True)
    if grant.role != "parent" and any(value not in files or files[value].app_user_id != access.actor
                                      for value in item.attachment_ids):
        raise gone("not_yours", 403)
    await release(db, [item], now())
    await db.commit()
    return Response(status_code=204)
