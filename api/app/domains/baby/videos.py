"""Video clips of any length (docs/hafa-baby/ROADMAP.md, "Video clips").

The phone sends a clip straight to private storage in parts, on URLs signed here. No video bytes pass through this API.
A clip is an ordinary attachment that stays `pending` until every part is checked and joined, so who may see, attach,
release or delete it is decided where it is for any file. Only its uploader can see or continue an unfinished one.

Its cleanup job is queued before storage is touched and is due when the upload expires. Finishing completes that job
under its row lock, so cleanup can only ever take an unfinished upload. Asking for part URLs moves the expiry on.
"""

import asyncio
import logging
import re
from datetime import timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictInt
from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    Text,
    cast,
    func,
    or_,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.domains.baby import security, storage, trash
from app.domains.baby.access import touch
from app.domains.baby.attachments import (
    DAILY_FILES,
    acquire_asset_lock,
    asset_scope,
    attachment_prefix,
    cleanup_job,
    files_today,
    metadata,
    reconcile_attachment_quota,
    refresh_access,
    requeue,
    retire_unreferenced_attachments,
    shielded,
)
from app.domains.baby.dependencies import Access, Database, Generation, User
from app.domains.baby.lifecycle import digest, now
from app.domains.baby.media import is_video
from app.domains.baby.models import BabyAttachment, Base
from app.media_lifecycle import acquire_recipe_media_lock
from app.models.deletion import DeletionCleanupJob

logger = logging.getLogger(__name__)
MIB = 1024 * 1024
PART_BYTES = 16 * MIB
MAX_PARTS = 10_000  # S3's limit; parts grow instead for a clip over 160 GB.
PART_BATCH = 100
# An unfinished upload lasts a week from the last time the phone asked for URLs, and so do the URLs, S3's longest.
WINDOW = timedelta(days=7)
EXPIRED = "Upload expired; choose the video again"


class BabyVideoUpload(Base):
    """Migration 078. Not in BABY_TABLES, so the startup schema check passes before it's applied.

    The attachment's own `size` is 0: that column can't hold a long clip, and 0 keeps videos out of the file allowance.
    """

    __tablename__ = "baby_video_uploads"
    attachment_id = Column(PostgresUUID(as_uuid=True), ForeignKey("baby_attachments.id", ondelete="CASCADE"), primary_key=True)
    size_bytes = Column(BigInteger, nullable=False)
    part_bytes = Column(Integer, nullable=False)
    upload_id = Column(Text)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    @property
    def sizes(self):
        """What each part must weigh, in order."""
        whole, rest = divmod(self.size_bytes, self.part_bytes)
        return [self.part_bytes] * whole + ([rest] if rest else [])


class VideoStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    name: str = Field(min_length=1, max_length=180)
    # What an iPhone records and can play back. The stored object gets this type, whatever the phone sends later.
    mime_type: Literal["video/mp4", "video/quicktime"]
    size: StrictInt = Field(gt=0, lt=2**63)


class PartsWanted(BaseModel):
    model_config = ConfigDict(extra="forbid")
    numbers: list[Annotated[int, Field(ge=1, le=MAX_PARTS)]] = Field(min_length=1, max_length=PART_BATCH)


class LocalPartRoute(security.BabyRoute):
    """Only exists with the local storage folder. Signs in first and then refuses, both before reading a body."""

    max_body_bytes = PART_BYTES

    async def handle(self, scope, receive, send):
        if not getattr(security.get_settings(), "baby_api_enabled", False):
            return await super().handle(scope, receive, send)  # Which answers 404, whoever asks.
        request = Request(scope)
        await security.authenticate_upload(request, self.dependency_overrides_provider or request.app)
        await super().handle(scope, receive, send)

    def get_route_handler(self):
        original = super().get_route_handler()

        async def handler(request: Request):
            if storage.local_root() is None:
                raise HTTPException(404, "Not found")
            return await original(request)

        return handler


router = APIRouter(tags=["baby"], route_class=security.BabyRoute)
local_router = APIRouter(tags=["baby"], route_class=LocalPartRoute, include_in_schema=False)


async def table_exists(db):
    return bool(await db.scalar(text("SELECT to_regclass('public.baby_video_uploads') IS NOT NULL")))


async def uploads_enabled(db):
    return getattr(security.get_settings(), "baby_video_uploads_enabled", False) and await table_exists(db)


def allowance():
    return getattr(security.get_settings(), "baby_video_allowance_gb", 100) * 1024 * MIB


async def has_room(db, scope, space_id, generation, files=(), size=0):
    """Whether videos fit the allowance of the space `scope` picks out: a new one of `size`, or `files` moved in or
    restored. The caller holds the space's write lock, as every way in and every delete does. Other files cost no query.

    What storage still holds counts, so a deleted video does too for as long as Recently Deleted keeps it here. A
    restored one is already in that count, so it's left out of `used` and only its arrival is added."""
    if arriving := [row.id for row in files if row.size == 0]:
        if not await table_exists(db):
            return True
        size += int(await db.scalar(select(func.coalesce(func.sum(BabyVideoUpload.size_bytes), 0)).where(
            BabyVideoUpload.attachment_id.in_(arriving))))
    if not size:
        return True
    stored = BabyAttachment.state != "deleted"
    if await trash.table_exists(db):
        # Read once for the whole space, through `ix_baby_trash_space`, not once per video.
        held = select(func.jsonb_array_elements_text(trash.BabyTrash.attachment_ids)).where(
            trash.BabyTrash.space_id == space_id, trash.BabyTrash.generation == generation,
            trash.BabyTrash.purge_after > now())
        stored = or_(stored, cast(BabyAttachment.id, Text).in_(held))
    used = await db.scalar(select(func.coalesce(func.sum(BabyVideoUpload.size_bytes), 0))
        .join(BabyAttachment, BabyAttachment.id == BabyVideoUpload.attachment_id)
        .where(scope, stored, BabyAttachment.id.not_in(arriving)))
    return used + size <= allowance()


async def fill_sizes(db, items):
    """Put videos' real sizes on file metadata. Only a video is stored with size 0, so other lists cost no query."""
    videos = {UUID(str(item["id"])): item for item in items if item.get("size") == 0}
    if videos and await table_exists(db):
        for identifier, size in await db.execute(select(BabyVideoUpload.attachment_id, BabyVideoUpload.size_bytes).where(
                BabyVideoUpload.attachment_id.in_(videos))):
            videos[identifier]["size"] = size
    return items


async def in_storage(work, *args):
    try:
        return await shielded(work, *args)
    except (asyncio.CancelledError, storage.PartsMissing):
        raise
    except Exception as error:
        # The provider's code only (AccessDenied is a missing bucket permission): never a key, a URL or whose it is.
        code = getattr(error, "response", {}).get("Error", {}).get("Code") or type(error).__name__
        logger.warning("baby_video_storage_failed step=%s error=%s", work.__name__, code)
        raise HTTPException(503, "Private file storage is temporarily unavailable") from None


async def own_video(db, access, identifier, *, write=False):
    """The caller's own video in a space they're still in. Anyone else's is as absent as one that never was."""
    if not await table_exists(db):
        raise HTTPException(404, "Item unavailable")
    row = await access.row(db, BabyAttachment, identifier)
    video = await db.get(BabyVideoUpload, identifier, populate_existing=True)
    if video is None or row.app_user_id != access.actor:
        raise HTTPException(404, "Item unavailable")  # Word for word what `access.row` says of no such id.
    if write:
        row = await access.row(db, BabyAttachment, identifier, write=True)
    if row.state == "deleted":
        raise HTTPException(410, "This video was removed")
    return row, video


async def unexpired(db, row):
    """Its cleanup, locked so the worker can't take it meanwhile. One already due or tried means the upload is over."""
    job = await db.get(DeletionCleanupJob, row.cleanup_job_id, populate_existing=True,
                       with_for_update=True) if row.cleanup_job_id else None
    if job is None or job.status != "queued" or job.attempt_count or job.next_attempt_at is None or job.next_attempt_at <= now():
        raise HTTPException(410, EXPIRED)
    return job


def view(row, video, access, *, received=(), expires_at=None):
    return {**metadata(row, access), "size": video.size_bytes, "state": "ready" if row.state == "ready" else "uploading",
            "part_size": video.part_bytes, "part_count": len(video.sizes), "received": list(received), "expires_at": expires_at}


@router.post("/attachments/videos")
async def start_video(body: VideoStart, user: User, db: Database, generation: Generation, access: Access = None):
    """Reserve room and open the upload. Sent again with the same id, it's the same upload."""
    access.check_generation(generation)
    if not await uploads_enabled(db):
        raise HTTPException(404, "Not found")
    if not storage.available():
        raise HTTPException(503, "Private file storage is temporarily unavailable")
    declared = digest({"video": body.mime_type, "size": body.size})
    if await reconcile_attachment_quota(db, access, generation, retaining=body.id):
        await db.commit()
        access = await refresh_access(db, access, generation)
    if prior := await db.get(BabyAttachment, body.id, populate_existing=True):
        if prior.app_user_id != user.id or prior.byte_hash != declared:
            raise HTTPException(409, "This upload identity has different content")
        row, video = await own_video(db, access, body.id, write=True)
        if row.state == "ready":
            return view(row, video, access)
        job = await unexpired(db, row)
    else:
        space_id = access.target.id if access.enabled else access.member.personal_space_id
        if not await has_room(db, asset_scope(access, generation, BabyAttachment), space_id, generation, size=body.size):
            raise HTTPException(429, {"code": "baby_video_storage_full"})
        if await files_today(db, user.id) >= DAILY_FILES:
            raise HTTPException(429, "Daily file allowance reached")
        prefix = attachment_prefix(body.id, user.id, generation)
        job = cleanup_job(user.id, [prefix], after=now() + WINDOW)
        db.add(job)
        await db.flush()
        row = BabyAttachment(
            id=body.id, app_user_id=user.id, generation=generation, mime_type=body.mime_type, size=0,
            space_id=space_id,
            name=re.sub(r"[\x00-\x1f\x7f/\\]", "_", body.name), object_key=prefix + "asset",
            byte_hash=declared, state="pending", cleanup_job_id=job.id)
        db.add(row)
        await touch(row, access.grant(row) if access.enabled else None)
        await db.flush()
        # Whole MiB parts, no more of them than S3 joins.
        part = max(PART_BYTES, -(-body.size // (MAX_PARTS * MIB)) * MIB)
        video = BabyVideoUpload(attachment_id=row.id, size_bytes=body.size, part_bytes=part)
        db.add(video)
    result = view(row, video, access, expires_at=job.next_attempt_at)
    await db.commit()  # The cleanup is on record before storage is asked for anything.
    async with async_sessionmaker(db.bind, expire_on_commit=False)() as media_db:
        await acquire_recipe_media_lock(media_db, body.id)
        row, video = await media_db.get(BabyAttachment, body.id), await media_db.get(BabyVideoUpload, body.id)
        if row is None or video is None or row.state != "pending":
            raise HTTPException(410, EXPIRED)
        if video.upload_id is None:
            await unexpired(media_db, row)
            video.upload_id = await in_storage(storage.begin_multipart, row.object_key, row.mime_type)
        await media_db.commit()
    return result


@router.get("/attachments/videos/{identifier}")
async def get_video(identifier: UUID, user: User, db: Database, access: Access = None):
    """How far it got. `received` is read from storage, so a phone that lost its own record can carry on."""
    row, video = await own_video(db, access, identifier)
    if row.state == "ready":
        return view(row, video, access)
    job = await db.get(DeletionCleanupJob, row.cleanup_job_id) if row.cleanup_job_id else None
    key, upload, expires = row.object_key, video.upload_id, job.next_attempt_at if job else None
    if job is None or job.status != "queued" or job.attempt_count or expires is None or expires <= now():
        raise HTTPException(410, EXPIRED)
    await db.commit()  # No connection held while storage answers.
    parts = await in_storage(storage.list_parts, key, upload) if upload else {}
    # None: storage has no open upload. Either it was joined and the answer lost, so there's nothing to send, only to
    # finish, or storage dropped it, and nothing can be sent to it again.
    if parts is None and (await in_storage(storage.joined, key))[0] is None:
        raise HTTPException(410, EXPIRED)
    received = [number for number, size in enumerate(video.sizes, 1) if parts is None or parts.get(number, (None,))[0] == size]
    return view(row, video, access, received=received, expires_at=expires)


def part_urls(identifier, key, upload_id, sizes, numbers):
    local = storage.local_root() is not None
    return [{"number": number, "size": sizes[number - 1],
             "url": f"/api/v1/baby/attachments/videos/{identifier}/parts/{number}" if local else storage.part_url(
                 key, upload_id, number, sizes[number - 1], int(WINDOW.total_seconds()))} for number in numbers]


@router.post("/attachments/videos/{identifier}/parts")
async def sign_parts(identifier: UUID, body: PartsWanted, user: User, db: Database, generation: Generation,
                     access: Access = None):
    """URLs to PUT parts to, with no other header than their exact length. They can do nothing else, and nothing at all
    once the upload is finished or dropped. A relative one is the local folder's, and takes this API's usual headers."""
    access.check_generation(generation)
    row, video = await own_video(db, access, identifier, write=True)
    if row.state == "ready" or video.upload_id is None:
        raise HTTPException(409, "This video is already in" if row.state == "ready" else "Start this upload again")
    job, sizes = await unexpired(db, row), video.sizes
    if max(body.numbers) > len(sizes):
        raise HTTPException(422, "This video has no such part")
    if not storage.available():
        raise HTTPException(503, "Private file storage is temporarily unavailable")
    # Signed first: if that fails, the upload's time isn't moved on for URLs nobody got.
    parts = await in_storage(part_urls, identifier, row.object_key, video.upload_id, sizes, sorted(set(body.numbers)))
    job.next_attempt_at, job.updated_at = now() + WINDOW, now()
    await db.commit()
    return {"expires_at": job.next_attempt_at, "parts": parts}


@local_router.put("/attachments/videos/{identifier}/parts/{number}", status_code=204)
async def put_local_part(identifier: UUID, number: int, request: Request, user: User, db: Database, access: Access = None):
    """What S3 does with a part URL, for the local storage folder (development and tests)."""
    row, video = await own_video(db, access, identifier, write=True)
    payload = await request.body()
    if row.state != "pending" or not 1 <= number <= len(video.sizes) or len(payload) != video.sizes[number - 1]:
        raise HTTPException(403, "This part doesn't match its URL")
    await unexpired(db, row)
    await acquire_asset_lock(db, identifier)  # Cleanup can't erase the folder under this write, or have it come back.
    await in_storage(storage.put_local_part, row.object_key, number, payload)
    return Response(status_code=204)


@router.post("/attachments/videos/{identifier}/complete")
async def complete_video(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    """Check every part against the declared size, join them, look at what came out, and only then call it ready."""
    access.check_generation(generation)
    row, video = await own_video(db, access, identifier, write=True)
    if row.state == "ready":
        return view(row, video, access)
    await unexpired(db, row)
    if video.upload_id is None:  # Storage never answered the start, so nothing can have been sent.
        raise HTTPException(409, "Start this upload again")
    space = row.space_id
    await db.commit()
    size, head = None, b""
    # Joining can take a while. Hold only the file's lock and its cleanup, as an ordinary upload's write does.
    async with async_sessionmaker(db.bind, expire_on_commit=False)() as media_db:
        await acquire_recipe_media_lock(media_db, identifier)
        pending = await media_db.get(BabyAttachment, identifier)
        if pending is not None and pending.state == "pending":
            await unexpired(media_db, pending)
            try:
                size, head = await in_storage(storage.finish_multipart, pending.object_key, video.upload_id, video.sizes)
            except storage.PartsMissing as error:
                raise HTTPException(409, {"code": "baby_video_incomplete", "missing": error.numbers[:PART_BATCH]}) from None
        await media_db.commit()
    access = await refresh_access(db, access, generation, space if access.enabled else None)
    row, video = await own_video(db, access, identifier, write=True)
    await acquire_asset_lock(db, identifier)
    if row.state == "ready":  # Another request finished it while this one waited.
        return view(row, video, access)
    job = await unexpired(db, row)
    if size is None:
        raise HTTPException(410, EXPIRED)
    good = size == video.size_bytes and is_video(head, row.mime_type, size)
    if good:
        row.state = "ready"
        job.status, job.completed_at, job.storage_prefixes, job.next_attempt_at = "completed", now(), [], None
        job.updated_at = now()  # An unused file's week starts when it's in, not when it was begun.
    else:
        row.state = "deleted"
        requeue(job)
    await touch(row, access.grant(row) if access.enabled else None)
    await db.commit()
    if not good:
        raise HTTPException(422, "This file isn't a video we can keep; choose another")
    return view(row, video, access)


@router.delete("/attachments/videos/{identifier}", status_code=204)
async def abort_video(identifier: UUID, user: User, db: Database, generation: Generation, access: Access = None):
    """Stop an unfinished upload and erase what was sent. A finished video is deleted as any file is."""
    access.check_generation(generation)
    row, _ = await own_video(db, access, identifier, write=True)
    if row.state == "ready":
        raise HTTPException(409, "This video is already in; delete it as a file")
    await retire_unreferenced_attachments(db, access, generation, [identifier])
    await db.commit()
    return Response(status_code=204)
