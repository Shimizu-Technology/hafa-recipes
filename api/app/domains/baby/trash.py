"""Recently Deleted: what someone deletes is theirs to take back for 30 days (docs/hafa-baby/RECENTLY-DELETED.md).

A deleted entry and its files are left exactly as a delete always leaves them (the row wiped, the files `deleted`), so no
other read path, and no older build, ever sees what's kept: only these routes read `baby_trash`. What changes is that
the files' cleanup job waits until `purge_after`. A restore cancels it under its row lock, so the worker can't claim it
mid-restore; Delete now, leaving a family and erasing make it due at once.
"""

import asyncio
import hashlib
import json
import time
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import (
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    delete,
    func,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID

from app.domains.baby.access import CAREGIVER_KINDS, access_for, family_enabled, touch
from app.domains.baby.attachments import (
    MAX_TOTAL_BYTES,
    acquire_asset_lock,
    asset_scope,
    cleanup_job,
    read_bytes,
    retire_unreferenced_attachments,
    stored_prefix,
    thumbnail_bytes,
)
from app.domains.baby.dependencies import Access, Database, Generation, User
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment, BabyChild, BabyRecord, Base
from app.domains.baby.security import BabyRoute
from app.media_lifecycle import acquire_recipe_media_lock
from app.models.deletion import DeletionCleanupJob

TRASH_DAYS = 30
# The entries that hold her own words and photos. Care logs, events, saved posts and lists are deleted at once, as before.
KEPT_KINDS = frozenset({"journal", "milestone", "question"})
PURGE_EVERY = 600
PURGE_BATCH = 500
router = APIRouter(tags=["baby"], route_class=BabyRoute)


class BabyTrash(Base):
    """Migration 072. Not in BABY_TABLES, so the startup schema check passes before it's applied."""

    __tablename__ = "baby_trash"
    id = Column(PostgresUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id = Column(PostgresUUID(as_uuid=True), ForeignKey("baby_spaces.id", ondelete="CASCADE"), nullable=False)
    generation = Column(Integer, nullable=False)
    deleted_by = Column(String(64), ForeignKey("app_users.id", ondelete="CASCADE"), nullable=False)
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


def entry_snapshot(row):
    """What a delete is about to wipe, taken before it does."""
    return {"kind": row.kind, "occurred_at": row.occurred_at.isoformat(), "title": row.title, "body": row.body,
            "data": row.data, "child_id": str(row.child_id) if row.child_id else None}


async def hold(db, actor, files, at):
    """One cleanup for the files a delete just retired, due when they're purged instead of now."""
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


async def keep_entry(db, access, generation, row, snapshot, identifiers):
    """After `delete_record` wipes a journal entry, milestone or question: keep what it held, files and all.

    False when this delete isn't kept, and the caller retires the files at once as before.
    """
    if row.kind not in KEPT_KINDS or not getattr(access, "enabled", False) or not await available(db):
        return False
    held, at = [], now()
    await retire_unreferenced_attachments(db, access, generation, identifiers, held=held)
    job = await hold(db, access.actor, held, at)
    db.add(trash_row(access, row, "entry", held, snapshot, job, at))
    return True


async def keep_files(db, access, generation, row, identifiers):
    """Files a save took off an entry, each kept on its own so each can go back. False when they aren't kept."""
    if not getattr(access, "enabled", False) or not await available(db):
        return False
    held, at = [], now()
    await retire_unreferenced_attachments(db, access, generation, identifiers, held=held)
    for file in held:
        job = await hold(db, access.actor, [file], at)
        db.add(trash_row(access, row, "file", [file], {
            "kind": row.kind, "child_id": str(row.child_id) if row.child_id else None,
            "occurred_at": row.occurred_at.isoformat()}, job, at))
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


async def purge_person(db, person, *, space_id=None):
    """Everything this person deleted, or what they deleted in one space they're leaving, gone at once."""
    if not await table_exists(db):
        return 0
    query = select(BabyTrash).where(BabyTrash.deleted_by == person)
    if space_id is not None:
        query = query.where(BabyTrash.space_id == space_id)
    items = list(await db.scalars(query.with_for_update()))
    await release(db, items, now())
    return len(items)


async def purge_due(db, *, at=None, limit=PURGE_BATCH):
    """Rows past their 30 days. Their files' cleanup came due on its own at the same time, so only the rows go."""
    if not await table_exists(db):
        return 0
    expired = select(BabyTrash.id).where(BabyTrash.purge_after <= (at or now())).limit(limit).scalar_subquery()
    result = await db.execute(delete(BabyTrash).where(BabyTrash.id.in_(expired)))
    await db.commit()
    return result.rowcount or 0


_last_purge = {"at": 0.0}


async def purge_now_and_then(sessions):
    """From the import worker's tick, at most every ten minutes per process."""
    if time.monotonic() - _last_purge["at"] < PURGE_EVERY:
        return
    _last_purge["at"] = time.monotonic()
    async with sessions() as db:
        while await purge_due(db) == PURGE_BATCH:
            await asyncio.sleep(0)


def may_see(grant, item):
    """A caregiver sees only what a caregiver may change: a milestone, or a photo they took off one."""
    return grant.generation == item.generation and (grant.role == "parent" or item.snapshot.get("kind") in CAREGIVER_KINDS)


async def held_item(db, access, identifier, *, write=False, at=None):
    """Her own kept item, in a space she's still in at the same generation, within its 30 days."""
    if not getattr(access, "enabled", False) or access.client != "3" or not await available(db):
        raise HTTPException(404, "Not found")
    query = select(BabyTrash).where(BabyTrash.id == identifier, BabyTrash.deleted_by == access.actor)
    if write:
        query = query.with_for_update()
    item = await db.scalar(query.execution_options(populate_existing=True))
    grant = next((grant for grant in access.spaces if item is not None and grant.id == item.space_id), None)
    if item is None or grant is None or not may_see(grant, item) or item.purge_after <= (at or now()):
        raise HTTPException(404, "Item unavailable")
    if write and grant.id != access.target.id:
        raise HTTPException(422, "Send this item's own space")
    return item, grant


async def files_for(db, access, grant, item):
    """The files she may see on it: ones it holds, and ones another entry still has. A caregiver's own uploads only."""
    data = item.snapshot.get("data") if item.kind == "entry" else None
    wanted = [str(value) for value in ((data or {}).get("attachment_ids") or item.attachment_ids)]
    if not wanted:
        return []
    rows = {str(row.id): row for row in await db.scalars(select(BabyAttachment).where(
        BabyAttachment.id.in_([UUID(value) for value in wanted]), BabyAttachment.space_id == item.space_id,
        BabyAttachment.generation == item.generation))}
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


async def item_response(db, access, grant, item):
    snapshot, files = item.snapshot, await files_for(db, access, grant, item)
    data = snapshot.get("data") or {}
    child = snapshot.get("child_id")
    entry = {"kind": snapshot.get("kind"), "occurred_at": snapshot.get("occurred_at"),
             "child_id": child if child in await readable_children(db, access, [child]) else None}
    if item.kind == "entry":
        entry.update(title=snapshot.get("title") or "", body=(snapshot.get("body") or "")[:280],
                     moment=data.get("moment") is True, concern=data.get("concern") is True)
    return {"id": str(item.id), "kind": item.kind, "space_id": str(item.space_id), "record_id": str(item.record_id),
            "deleted_at": item.deleted_at, "purge_after": item.purge_after, "entry": entry,
            "files": [{"id": str(file.id), "name": file.name, "mime_type": file.mime_type} for file in files]}


@router.get("/trash")
async def recently_deleted(user: User, db: Database, access: Access = None):
    if not getattr(access, "enabled", False) or access.client != "3" or not await available(db):
        raise HTTPException(404, "Not found")
    grants, at = {grant.id: grant for grant in access.spaces}, now()
    items = await db.scalars(select(BabyTrash).where(
        BabyTrash.deleted_by == access.actor, BabyTrash.space_id.in_(list(grants)), BabyTrash.purge_after > at,
    ).order_by(BabyTrash.deleted_at.desc(), BabyTrash.id).limit(500))
    return {"items": [await item_response(db, access, grants[item.space_id], item)
                      for item in items if may_see(grants[item.space_id], item)], "days": TRASH_DAYS}


@router.get("/trash/{identifier}/files/{file_id}")
async def recently_deleted_file(identifier: UUID, file_id: UUID, user: User, db: Database, access: Access = None,
                                size: str | None = None):
    """A kept file's bytes, or its small picture, while its cleanup hasn't run. Checked again under the file's lock."""
    async def check(access):
        item, grant = await held_item(db, access, identifier)
        file = next((row for row in await files_for(db, access, grant, item) if row.id == file_id), None)
        if file is None:
            raise HTTPException(404, "Attachment unavailable")
        if file.state == "deleted":
            job = await db.get(DeletionCleanupJob, item.cleanup_job_id, populate_existing=True) if item.cleanup_job_id else None
            if job is None or job.status != "queued":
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
    if job is None or job.status != "queued":
        raise HTTPException(410, "This was already erased")
    # Done with nothing to erase, as an upload's receipt is once its file is in.
    job.status, job.storage_prefixes, job.next_attempt_at = "completed", [], None
    job.completed_at, job.updated_at, job.last_error = at, at, None


async def put_back(db, access, item, identifiers, *, quota=True):
    """The files that can go back on its entry: still there in its space, and either kept by this item or still in use."""
    held, rows = set(item.attachment_ids), []
    for value in identifiers:
        row = await db.get(BabyAttachment, UUID(str(value)), populate_existing=True)
        if row is None or row.space_id != item.space_id or row.generation != item.generation:
            continue
        await acquire_asset_lock(db, row.id)
        if row.state == "ready" or row.state == "deleted" and str(row.id) in held:
            rows.append(row)
    returning = [row for row in rows if row.state == "deleted"]
    if quota and returning:
        total = await db.scalar(select(func.coalesce(func.sum(BabyAttachment.size), 0)).where(
            asset_scope(access, item.generation, BabyAttachment), BabyAttachment.state != "deleted"))
        if total + sum(row.size for row in returning) > MAX_TOTAL_BYTES:
            raise HTTPException(429, "Not enough room to restore this; delete something first")
    for row in returning:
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


async def live_event(db, space_id, generation, event_id):
    return event_id is not None and await db.scalar(select(BabyRecord.id).where(
        BabyRecord.id == UUID(str(event_id)), BabyRecord.space_id == space_id, BabyRecord.generation == generation,
        BabyRecord.kind == "event", BabyRecord.deleted_at.is_(None))) is not None


async def restore_entry(db, access, item, record, at):
    if record.deleted_at is None:
        await db.delete(item)
        await db.commit()
        raise HTTPException(409, {"code": "already_back"})
    snapshot = item.snapshot
    data = dict(snapshot.get("data") or {})
    await cancel_cleanup(db, item, at)
    if "attachment_ids" in data:
        data["attachment_ids"] = await put_back(db, access, item, data["attachment_ids"])
    if data.get("event_id") and not await live_event(db, item.space_id, item.generation, data["event_id"]):
        data.pop("event_id")
    child_id = await live_child(db, access, record.kind, snapshot.get("child_id"), item.space_id)
    record.title, record.body, record.data = snapshot.get("title") or "", snapshot.get("body") or "", data
    record.child_id = child_id
    record.deleted_at, record.revision, record.updated_at = None, record.revision + 1, at
    await touch(record, access.target)
    await db.delete(item)
    return record


async def own_entry(db, access, item, at):
    """Her own kept copy of the entry a file came off, if she deleted that too."""
    return await db.scalar(select(BabyTrash).where(
        BabyTrash.record_id == item.record_id, BabyTrash.kind == "entry", BabyTrash.deleted_by == access.actor,
        BabyTrash.space_id == item.space_id, BabyTrash.generation == item.generation, BabyTrash.purge_after > at,
    ).with_for_update())


async def restore_file(db, access, grant, item, record, at):
    if record is not None and record.space_id == item.space_id and record.deleted_at is not None:
        entry = await own_entry(db, access, item, at)
        if entry is not None:
            record = await restore_entry(db, access, entry, record, at)
    live = record is not None and record.space_id == item.space_id and record.deleted_at is None
    if live and grant.role != "parent" and record.kind != "milestone":
        live = False
    if not live and grant.role != "parent":
        raise HTTPException(409, {"code": "entry_gone"})
    await cancel_cleanup(db, item, at)
    files = await put_back(db, access, item, item.attachment_ids)
    if not files:
        await db.delete(item)
        await db.commit()
        raise HTTPException(410, "This was already erased")
    if live:
        kept = [str(value) for value in record.data.get("attachment_ids") or []]
        record.data = {**record.data, "attachment_ids": kept + [value for value in files if value not in kept]}
        record.revision, record.updated_at = record.revision + 1, at
    else:
        # Its entry is gone or in another space: back as a moment of its own in the same space, shown to nobody new.
        snapshot = item.snapshot
        occurred = datetime.fromisoformat(snapshot["occurred_at"]) if snapshot.get("occurred_at") else item.deleted_at
        record = BabyRecord(
            id=uuid4(), app_user_id=access.actor, space_id=item.space_id, generation=item.generation, kind="journal",
            title="", body="", occurred_at=occurred, data={"moment": True, "attachment_ids": files},
            child_id=await live_child(db, access, "journal", snapshot.get("child_id"), item.space_id),
            creation_hash=hashlib.sha256(json.dumps({"restored": str(item.id)}).encode()).hexdigest())
    await touch(record, access.target)
    await db.delete(item)
    return record


@router.post("/trash/{identifier}/restore")
async def restore(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    access.check_generation(generation)
    item, grant = await held_item(db, access, identifier, write=True)
    at = now()
    record = await db.scalar(select(BabyRecord).where(BabyRecord.id == item.record_id)
                             .with_for_update().execution_options(populate_existing=True))
    if item.kind == "entry":
        if record is None or record.space_id != item.space_id or record.generation != item.generation:
            await release(db, [item], at)
            await db.commit()
            raise HTTPException(410, "This was already erased")
        record = await restore_entry(db, access, item, record, at)
    else:
        record = await restore_file(db, access, grant, item, record, at)
    await db.commit()
    from app.domains.baby.router import record_reply

    # Read as she reads it now: a caregiver's own photo is hers to see again only once it's back.
    return {"record": await record_reply(db, record, await access_for(db, access.actor, client=access.client))}


@router.delete("/trash/{identifier}", status_code=204)
async def delete_now(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    access.check_generation(generation)
    item, _ = await held_item(db, access, identifier, write=True)
    await release(db, [item], now())
    await db.commit()
    return Response(status_code=204)
