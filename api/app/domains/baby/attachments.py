"""Private S3 assets. Durable cleanup intent always precedes external writes."""

import asyncio
import hashlib
import logging
import re
import weakref
from datetime import timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

from fastapi import APIRouter, File, Header, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import String, Text, and_, cast, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import get_settings
from app.domains.baby import storage
from app.domains.baby.access import (
    CAREGIVER_PHOTO_KINDS,
    access_for,
    family_enabled,
    is_labor_linked_attachment,
    labor_linked_attachment,
    shown_to_caregivers,
    touch,
)
from app.domains.baby.dependencies import Access, Database, Generation, User
from app.domains.baby.lifecycle import membership_for, now
from app.domains.baby.models import BabyAttachment, BabyImport, BabyRecord, BabySpaceMember
from app.domains.baby.security import BabyRoute, BabyUploadRoute
from app.image_validation import (
    ImageValidationError,
    normalize_thumbnail_image,
    validate_image_bytes,
)
from app.media_lifecycle import acquire_recipe_media_lock, recipe_media_lock_key
from app.models.deletion import DeletionCleanupJob
from app.services.storage import storage_service

logger = logging.getLogger(__name__)
MAX_BYTES = 25 * 1024 * 1024
MAX_TOTAL_BYTES = 250 * 1024 * 1024  # Videos sent in parts (videos.py) have their own allowance and count 0 here.
DAILY_FILES = 100
ALLOWED = {
    "image/jpeg",
    "image/heic",
    "image/heif",
    "image/png",
    "image/webp",
    "image/gif",
    "application/pdf",
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "audio/mpeg",
    "audio/mp4",
    "audio/wav",
    "audio/x-wav",
    "audio/webm",
    "audio/ogg",
}
router = APIRouter(tags=["baby"], route_class=BabyRoute)
upload_router = APIRouter(tags=["baby"], route_class=BabyUploadRoute)


async def acquire_asset_lock(db, identifier):
    if not family_enabled():
        return await acquire_recipe_media_lock(db, identifier)
    if not await db.scalar(text("SELECT pg_try_advisory_xact_lock(:key)"),
                           {"key": recipe_media_lock_key(identifier)}):
        raise HTTPException(409, "This file is busy; retry")


def attachment_prefix(identifier, owner, generation):
    owner_hash = hashlib.sha256(owner.encode()).hexdigest()
    return f"baby-private/{owner_hash}/{generation}/{UUID(str(identifier))}/"


# The object leaf survives deletion and expiry of both the journal and its recovery hold.
PRIVATE_COPY = "private-recovery"


def stored_prefix(row):
    from app.deletion_cleanup import is_allowed_cleanup_prefix

    prefix, leaf = row.object_key.rsplit("/", 1)
    prefix += "/"
    if leaf not in ("asset", PRIVATE_COPY) or not is_allowed_cleanup_prefix(prefix) or prefix.split("/")[3] != str(row.id):
        raise HTTPException(409, "Attachment storage needs review")
    return prefix


def asset_scope(owner, generation, model):
    if getattr(owner, "enabled", False):
        return and_(model.space_id == owner.target.id, model.generation == owner.target.generation)
    return and_(model.app_user_id == getattr(owner, "actor", owner), model.generation == generation)


def actor_id(owner):
    return getattr(owner, "actor", owner)


async def refresh_access(db, access, generation, space_id=None):
    return await access_for(db, access.actor, client=access.client,
                            space_id=access.target.id if access.enabled else None,
                            stored_space_id=space_id, generation=generation, write=True)


def private_recovery_link():
    return BabyAttachment.object_key.endswith("/" + PRIVATE_COPY)


def private_copy(row):
    return row.object_key.endswith("/" + PRIVATE_COPY)


def attachment_visibility(access):
    record = select(BabyRecord.id).where(
        access.condition(BabyRecord, photos=True), BabyRecord.space_id == BabyAttachment.space_id,
        BabyRecord.deleted_at.is_(None),
        BabyRecord.data["attachment_ids"].contains(func.jsonb_build_array(cast(BabyAttachment.id, String))),
    ).exists()
    visible = or_(BabyAttachment.app_user_id == access.actor, record)
    if getattr(access, "enabled", False):
        caregiver_spaces = [grant.id for grant in access.spaces if grant.role == "caregiver"]
        if caregiver_spaces:
            visible = and_(visible, ~and_(BabyAttachment.space_id.in_(caregiver_spaces),
                                         or_(labor_linked_attachment(BabyAttachment), private_recovery_link())))
    return visible


async def attachment_for(db, access, identifier, *, write=False, deleting=False):
    row = await access.row(db, BabyAttachment, identifier)
    if not access.enabled:
        return await access.row(db, BabyAttachment, identifier, write=write) if write else row
    grant = access.grant(row)
    if row.state == "pending" and row.app_user_id != access.actor:
        # Still going up, so only its uploader's: to anyone else it's as absent as an id that never was.
        raise HTTPException(404, "Item unavailable")
    if grant.role == "caregiver" and (await is_labor_linked_attachment(db, row) or private_copy(row)):
        raise HTTPException(404, "Attachment unavailable")
    if deleting:
        if row.app_user_id != access.actor and not (grant.space.kind == "family" and grant.role == "parent"):
            raise HTTPException(403, "Only the uploader or a family parent can delete this file")
    reference = True
    if row.app_user_id != access.actor:
        reference = await db.scalar(select(BabyRecord.id).where(
            access.condition(BabyRecord, photos=True), BabyRecord.space_id == row.space_id,
            BabyRecord.deleted_at.is_(None),
            BabyRecord.data["attachment_ids"].contains([str(row.id)])).limit(1))
        if reference is None and not deleting:
            raise HTTPException(404, "Attachment unavailable")
    if write:
        try:
            row = await access.row(db, BabyAttachment, identifier, write=True)
        except HTTPException as error:
            if error.status_code == 409 and reference is None and isinstance(error.detail, dict):
                error.detail.pop("record", None)
            raise
    return row


def cleanup_job(owner, prefixes, *, after=None):
    return DeletionCleanupJob(
        kind="baby_media",
        app_user_id=owner,
        storage_prefixes=prefixes,
        storage_prefix_count=len(prefixes),
        next_attempt_at=after,
        max_attempts=get_settings().deletion_cleanup_max_attempts,
    )


def requeue(job):
    """Due at once, from its first attempt. Its time is cleared rather than set to now, so clocks that disagree can't
    make it look like one still to come."""
    job.status, job.attempt_count, job.completed_at, job.next_attempt_at = "queued", 0, None, None
    job.updated_at = now()


async def queue_cleanup(db, owner, row):
    """Erase a file that's being let go. An unfinished video already has its own cleanup, due in a week: that one is
    brought forward, so there's never a second that `baby_video_cleanup` couldn't find from the video if it failed."""
    unfinished_video = row.state == "pending" and row.size == 0
    if unfinished_video and row.cleanup_job_id:
        job = await db.get(DeletionCleanupJob, row.cleanup_job_id, populate_existing=True, with_for_update=True)
        if job is not None and job.status in ("queued", "failed"):
            requeue(job)
        if job is not None and job.status != "completed":
            return  # Or the worker has it right now, and tries again if that fails.
    job = cleanup_job(owner, [stored_prefix(row)])
    db.add(job)
    if unfinished_video:
        await db.flush()
        row.cleanup_job_id = job.id


def metadata(row, access=None):
    result = {"id": str(row.id), "name": row.name, "mime_type": row.mime_type, "size": row.size}
    if getattr(access, "enabled", False) and access.client == "3":
        result.update(space_id=str(row.space_id), generation=row.generation)
    return result


def entry_references(owner, generation, identifier, *, deleting=None):
    """A live entry that still has this file, imports aside."""
    return (
        select(BabyRecord.id)
        .where(
            asset_scope(owner, generation, BabyRecord),
            BabyRecord.deleted_at.is_(None),
            BabyRecord.id != deleting if deleting is not None else True,
            BabyRecord.data["attachment_ids"].contains(func.jsonb_build_array(cast(identifier, String))),
        )
        .exists()
    )


def attachment_references(owner, generation, identifier, *, deleting=None):
    """Only live content and executable imports retain bytes. Deleting a record also cancels its imports."""
    identifiers = func.jsonb_build_array(cast(identifier, String))
    record = entry_references(owner, generation, identifier, deleting=deleting)
    capture = (
        select(BabyImport.id)
        .where(
            asset_scope(owner, generation, BabyImport),
            BabyImport.record_id != deleting if deleting is not None else True,
            BabyImport.status.in_(["queued", "processing"]),
            BabyImport.request["attachment_ids"].contains(identifiers),
        )
        .exists()
    )
    return or_(record, capture)


async def retire_unreferenced_attachments(db, owner, generation, identifiers, *, held=None, others=None, unchanged=None):
    """Release candidates without unlinking another record or a live import.

    Account-first locking serializes saves/import admission with this check.
    Asset locks also fence external cleanup and any already-admitted SDK write.
    The caller commits the tombstone and durable cleanup together with its edit.
    With `held`, the retired rows are appended to it instead, for Recently Deleted to queue one delayed cleanup for them.
    With `others` too, a caregiver also retires the other people's files into it, which they otherwise leave alone.
    """
    if not getattr(owner, "enabled", False):
        with db.no_autoflush:
            await membership_for(db, actor_id(owner), generation=generation, write=True)
    await db.flush()
    candidates = sorted({UUID(str(value)) for value in identifiers})
    if not candidates:
        return 0
    if getattr(owner, "enabled", False) and await db.scalar(select(BabyAttachment.id).where(
        BabyAttachment.id.in_(candidates), asset_scope(owner, generation, BabyAttachment),
        BabyAttachment.state == "ready").limit(1)):
        # Removing a reference can hide metadata from a former reader while the
        # uploader or another record still retains the bytes. Invalidate the
        # snapshot rather than disclose IDs of never-visible uploads in a delta.
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == owner.target.id, BabySpaceMember.status == "active",
            BabySpaceMember.app_user_id.not_in(unchanged or ()),
        ).values(access_version=BabySpaceMember.access_version + 1))
    # The owner lock makes references stable for the whole batch, avoiding one
    # separate scan per file on the shared production database.
    rows = list(
        await db.scalars(
            select(BabyAttachment)
            .where(
                BabyAttachment.id.in_(candidates),
                asset_scope(owner, generation, BabyAttachment),
                BabyAttachment.state != "deleted",
                ~attachment_references(owner, generation, BabyAttachment.id),
            )
            .order_by(BabyAttachment.id)
            .execution_options(populate_existing=True)
        )
    )
    retired = 0
    for row in rows:
        await acquire_asset_lock(db, row.id)
        kept = held
        if getattr(owner, "enabled", False) and owner.target.role != "parent" and row.app_user_id != owner.actor:
            if others is None:
                continue
            kept = others
        if kept is None:
            await queue_cleanup(db, actor_id(owner), row)
        else:
            stored_prefix(row)
            kept.append(row)
        row.state = "deleted"
        await touch(row, owner.grant(row) if getattr(owner, "enabled", False) else None)
        retired += 1
    return retired


async def reconcile_attachment_quota(db, owner, generation, *, retaining=None):
    """Bounded upload-admission maintenance, without touching active uploads.

    Failed cleanup never frees an abandoned pending reservation. Ready uploads
    that were never attached/discarded are eligible after seven days; live
    records and queued/processing imports always retain their files. Completed
    captures whose files were removed can be reclaimed after a short ACK grace.
    """
    if not getattr(owner, "enabled", False):
        with db.no_autoflush:
            await membership_for(db, actor_id(owner), generation=generation, write=True)
    await db.flush()
    cutoff = now() - timedelta(hours=1)
    pending = list(
        await db.scalars(
            select(BabyAttachment)
            .join(
                DeletionCleanupJob,
                DeletionCleanupJob.id == BabyAttachment.cleanup_job_id,
            )
            .where(
                asset_scope(owner, generation, BabyAttachment),
                BabyAttachment.state == "pending",
                BabyAttachment.created_at <= cutoff,
                (DeletionCleanupJob.app_user_id == actor_id(owner)) if not getattr(owner, "enabled", False) else True,
                DeletionCleanupJob.kind == "baby_media",
                DeletionCleanupJob.status == "completed",
                DeletionCleanupJob.completed_at.is_not(None),
                DeletionCleanupJob.completed_at >= BabyAttachment.created_at,
                DeletionCleanupJob.attempt_count > 0,
                DeletionCleanupJob.storage_prefix_count == 1,
                DeletionCleanupJob.storage_prefixes == [],
                DeletionCleanupJob.last_error.is_(None),
                DeletionCleanupJob.lease_token.is_(None),
                ~attachment_references(owner, generation, BabyAttachment.id),
            )
            .order_by(BabyAttachment.created_at, BabyAttachment.id)
            .limit(100)
        )
    )
    reclaimed = 0
    for row in pending:
        await acquire_asset_lock(db, row.id)
        stored_prefix(row)
        row.state = "deleted"
        await touch(row, owner.grant(row) if getattr(owner, "enabled", False) else None)
        reclaimed += 1  # The matching persisted cleanup already completed.
    terminal_capture = (
        select(BabyImport.id)
        .where(
            asset_scope(owner, generation, BabyImport),
            BabyImport.status.not_in(["queued", "processing"]),
            BabyImport.request["attachment_ids"].contains(
                func.jsonb_build_array(cast(BabyAttachment.id, String))
            ),
        )
        .exists()
    )
    last_confirmed = func.greatest(
        BabyAttachment.created_at,
        func.coalesce(DeletionCleanupJob.updated_at, BabyAttachment.created_at),
    )
    abandoned = list(
        await db.scalars(
            select(BabyAttachment.id)
            .outerjoin(
                DeletionCleanupJob,
                and_(
                    DeletionCleanupJob.id == BabyAttachment.cleanup_job_id,
                    (DeletionCleanupJob.app_user_id == actor_id(owner)) if not getattr(owner, "enabled", False) else True,
                    DeletionCleanupJob.kind == "baby_media",
                ),
            )
            .where(
                asset_scope(owner, generation, BabyAttachment),
                BabyAttachment.state == "ready",
                or_(
                    last_confirmed < now() - timedelta(days=7),
                    and_(terminal_capture, last_confirmed < now() - timedelta(minutes=5)),
                ),
                BabyAttachment.id != retaining if retaining else True,
                ~attachment_references(owner, generation, BabyAttachment.id),
            )
            .order_by(BabyAttachment.created_at, BabyAttachment.id)
            .limit(100)
        )
    )
    if abandoned and await db.scalar(text("SELECT to_regclass('public.baby_trash') IS NOT NULL")):
        from app.domains.baby.trash import BabyTrash

        # A file Recently Deleted still holds is never unused, whatever its state: it may go back on its entry.
        kept = set(await db.scalars(select(func.jsonb_array_elements_text(BabyTrash.attachment_ids)).where(
            BabyTrash.space_id == owner.target.id if getattr(owner, "enabled", False) else True,
            BabyTrash.purge_after > now(), BabyTrash.attachment_ids.op("?|")(
                cast([str(value) for value in abandoned], ARRAY(Text))))))
        abandoned = [value for value in abandoned if str(value) not in kept]
    if abandoned:
        reclaimed += await retire_unreferenced_attachments(db, owner, generation, abandoned)
    return reclaimed


async def _shielded_write(**kwargs):
    return await shielded(storage.put, kwargs["Key"], kwargs["Body"], kwargs["ContentType"], service=storage_service)


async def shielded(work, *args, **kwargs):
    task = asyncio.create_task(asyncio.to_thread(work, *args, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # Do not release account/media locks while an uninterruptible SDK write
        # can still recreate an object behind the cleanup worker.
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                continue
            except Exception:
                break
        if task.done() and not task.cancelled():
            task.exception()
        raise


async def files_today(db, actor):
    return await db.scalar(select(func.count()).select_from(BabyAttachment).where(
        BabyAttachment.app_user_id == actor, BabyAttachment.created_at > now() - timedelta(days=1)))


async def validate_payload(payload, mime):
    if mime.startswith("image/"):
        try:
            valid = await asyncio.to_thread(
                validate_image_bytes, payload, max_bytes=8 * 1024 * 1024,
                declared_content_type=mime, allow_heif=True
            )
            image = await asyncio.to_thread(normalize_thumbnail_image, valid, max_dimension=2000)
            return image.data, "image/webp"
        except ImageValidationError:
            raise HTTPException(422, "Choose a valid image up to 8 MiB") from None
    if mime == "application/pdf":
        if len(payload) > 2 * 1024 * 1024 or not payload.startswith(b"%PDF-"):
            raise HTTPException(422, "Choose a PDF up to 2 MiB")
        from app.domains.workouts.extraction import _pdf_parts

        try:
            await _pdf_parts(payload)
        except Exception:
            raise HTTPException(422, "Choose an unencrypted PDF with up to 30 pages") from None
        return payload, mime
    with TemporaryDirectory(prefix="baby-verify-") as directory:
        from app.domains.baby.media import EXTENSIONS, matches_container, probe

        if not matches_container(payload, mime):
            raise HTTPException(422, "This file does not match the selected media type")
        path = Path(directory) / ("media" + EXTENSIONS[mime])
        path.write_bytes(payload)
        try:
            duration = await probe(path, mime=mime)
        except Exception:
            duration = None
        if type(duration) not in {float, int} or not 0 < duration <= 1800:
            raise HTTPException(422, "Choose readable audio or video up to 30 minutes")
    return payload, mime


@upload_router.post("/attachments")
async def upload_attachment(
    user: User,
    db: Database,
    generation: Generation,
    file: UploadFile = File(...),
    upload_id: UUID | None = Header(default=None, alias="Idempotency-Key"),
    access: Access = None,
):
    member = access.member
    access.check_generation(generation)
    if not storage.available(storage_service):
        raise HTTPException(503, "Private file storage is temporarily unavailable")
    mime = (file.content_type or "").split(";")[0].lower()
    if mime not in ALLOWED:
        raise HTTPException(422, "Choose an image, PDF, audio, or video file")
    payload = await file.read(MAX_BYTES + 1)
    await file.close()
    if not payload or len(payload) > MAX_BYTES:
        raise HTTPException(413, "Choose a file up to 25 MiB")
    byte_hash = hashlib.sha256(mime.encode() + b"\0" + payload).hexdigest()
    identifier = upload_id or uuid4()
    # Persist bounded reclamation even if remaining reservations still exceed
    # quota, so the next admission can make further progress instead of rolling
    # back the same batch forever.
    if await reconcile_attachment_quota(db, access, generation, retaining=identifier):
        await db.commit()
        access = await refresh_access(db, access, generation)
    prior = await db.get(BabyAttachment, identifier, populate_existing=True)
    if prior:
        if access.enabled:
            access.grant(prior)
        if (
            prior.app_user_id != user.id
            or (not access.enabled and prior.generation != generation)
            or prior.byte_hash != byte_hash
        ):
            raise HTTPException(409, "This upload identity has different content")
        if prior.state == "ready":
            await acquire_asset_lock(db, identifier)
            receipt = (
                await db.get(DeletionCleanupJob, prior.cleanup_job_id, populate_existing=True)
                if prior.cleanup_job_id
                else None
            )
            if receipt is None:
                # Retained assets can outlive an administratively pruned receipt.
                # Restore content-free confirmation metadata, without writing bytes.
                receipt = cleanup_job(user.id, [stored_prefix(prior)])
                receipt.id, receipt.status, receipt.completed_at = uuid4(), "completed", now()
                receipt.storage_prefixes, receipt.next_attempt_at = [], None
                db.add(receipt)
                prior.cleanup_job_id = receipt.id
            elif (
                receipt.app_user_id != user.id
                or receipt.kind != "baby_media"
                or receipt.status != "completed"
            ):
                raise HTTPException(409, "This attachment needs a fresh upload")
            receipt.updated_at = now()
            await touch(prior, access.grant(prior) if access.enabled else None)
            await db.commit()  # Renew grace across the following record-save request.
            return metadata(prior, access)
        if prior.state == "deleted":
            raise HTTPException(410, "This attachment was removed")
    total = await db.scalar(
        select(func.coalesce(func.sum(BabyAttachment.size), 0)).where(
            asset_scope(access, generation, BabyAttachment),
            BabyAttachment.state != "deleted",
        )
    )
    count = await files_today(db, user.id)
    if total - (prior.size if prior else 0) + len(payload) > MAX_TOTAL_BYTES:
        raise HTTPException(429, {"code": "baby_storage_full"})
    if prior is None and count >= DAILY_FILES:
        raise HTTPException(429, "Daily file allowance reached")
    if prior is None:
        intent = cleanup_job(
            user.id,
            [attachment_prefix(identifier, user.id, generation)],
            after=now() + timedelta(hours=1),
        )
        db.add(intent)
        await db.flush()
        name = re.sub(r"[\x00-\x1f\x7f/\\]", "_", file.filename or "Attachment")[:180]
        prior = BabyAttachment(
            id=identifier,
            app_user_id=user.id,
            space_id=access.target.id if access.enabled else member.personal_space_id,
            generation=generation,
            name=name,
            mime_type=mime,
            size=len(payload),
            object_key=attachment_prefix(identifier, user.id, generation) + "asset",
            byte_hash=byte_hash,
            state="pending",
            cleanup_job_id=intent.id,
        )
        db.add(prior)
    await touch(prior, access.grant(prior) if access.enabled else None)
    stored_space = prior.space_id
    await db.commit()  # Crash/cancellation after admission leaves a cleanup receipt.
    payload, validated_mime = await validate_payload(payload, mime)
    access = await refresh_access(db, access, generation, stored_space if access.enabled else None)
    row = await attachment_for(db, access, identifier, write=True)
    await acquire_asset_lock(db, identifier)
    guard = await db.get(DeletionCleanupJob, row.cleanup_job_id, populate_existing=True)
    if (
        row.state == "deleted"
        or guard is None
        or guard.status != "queued"
        or guard.next_attempt_at <= now()
    ):
        raise HTTPException(410, "Upload expired; choose the file again")
    key, guard_id = row.object_key, row.cleanup_job_id
    if access.enabled:
        await db.commit()
        # The external PUT owns only the asset lock. Completion reacquires users, then spaces.
        async with async_sessionmaker(db.bind, expire_on_commit=False)() as media_db:
            await acquire_recipe_media_lock(media_db, identifier)
            pending = await media_db.get(BabyAttachment, identifier)
            receipt = await media_db.get(DeletionCleanupJob, guard_id)
            if (pending is None or pending.state != "pending" or pending.space_id != stored_space
                    or pending.generation != generation or pending.object_key != key
                    or pending.cleanup_job_id != guard_id or receipt is None
                    or receipt.status != "queued" or receipt.next_attempt_at <= now()):
                raise HTTPException(410, "Upload expired; choose the file again")
            await put_payload(key, payload, validated_mime)
            await media_db.commit()
        access = await refresh_access(db, access, generation, stored_space)
        row = await attachment_for(db, access, identifier, write=True)
        await acquire_asset_lock(db, identifier)
        guard = await db.get(DeletionCleanupJob, guard_id, populate_existing=True)
        if (row.state != "pending" or row.cleanup_job_id != guard_id or row.object_key != key
                or guard is None or guard.status != "queued" or guard.next_attempt_at <= now()):
            raise HTTPException(410, "Upload expired; choose the file again")
    else:
        await put_payload(key, payload, validated_mime)
    row.state, row.mime_type, row.size = "ready", validated_mime, len(payload)
    await touch(row, access.grant(row) if access.enabled else None)
    guard.status, guard.completed_at, guard.storage_prefixes = "completed", now(), []
    await db.commit()
    return metadata(row, access)


async def put_payload(key, payload, mime):
    try:
        await _shielded_write(
            Bucket=storage_service.bucket_name, Key=key, Body=payload, ContentType=mime,
            ServerSideEncryption="AES256", CacheControl="private, no-store",
        )
    except asyncio.CancelledError:
        raise
    except Exception:
        raise HTTPException(503, "Upload did not finish; please retry") from None


async def read_bytes(row):
    if row.size == 0:  # A video sent in parts can be hours long, so its bytes never pass through this API.
        raise HTTPException(409, "Videos can't be opened here yet")
    if not storage.available(storage_service):
        raise HTTPException(503, "Private file storage is temporarily unavailable")

    def read():
        payload = storage.read(row.object_key, MAX_BYTES, service=storage_service)
        if len(payload) > MAX_BYTES or len(payload) != row.size:
            raise ValueError("Asset size mismatch")
        return payload

    try:
        return await asyncio.to_thread(read)
    except Exception:
        raise HTTPException(503, "This private attachment is temporarily unavailable") from None


@router.get("/attachments/{identifier}/metadata")
async def get_attachment_metadata(identifier: UUID, user: User, db: Database, access: Access = None):
    row = await attachment_for(db, access, identifier)
    if row.state != "ready":
        raise HTTPException(404, "Attachment unavailable")
    from app.domains.baby.videos import fill_sizes

    [result] = await fill_sizes(db, [metadata(row, access)])
    if private_copy(row):
        result["private_recovery"] = True
    return result


# A photo's small picture for album tiles and Today's cards: about three times a tile's width.
THUMB_SIDE = 512
THUMB_MAX_BYTES = 512 * 1024
# Made a few at a time: an album's first open asks for a screenful at once, and each one decodes a whole photo.
THUMB_MAKERS = 2
_thumbnail_slots = weakref.WeakKeyDictionary()


def thumbnail_slots():
    """The running loop's own limit, so a semaphore is never shared across event loops."""
    return _thumbnail_slots.setdefault(asyncio.get_running_loop(), asyncio.Semaphore(THUMB_MAKERS))


def thumbnail_key(row):
    """Beside the photo, under its own prefix, so every cleanup that removes the photo removes this too."""
    return stored_prefix(row) + f"thumb-{THUMB_SIDE}"


def _shrink(original, mime):
    valid = validate_image_bytes(original, max_bytes=MAX_BYTES, declared_content_type=mime, allow_heif=True)
    return normalize_thumbnail_image(valid, max_dimension=THUMB_SIDE).data


async def thumbnail_bytes(row):
    """The small picture and its type, made once from the photo and kept with it; the photo itself when it can't be made.

    Called under the asset's media lock, which a cancelled request keeps until the write has finished (`_shielded_write`),
    so a cleanup that removes the prefix can't have the picture written back behind it.
    """
    key = thumbnail_key(row)

    def cached():
        try:
            payload = storage.read(key, THUMB_MAX_BYTES, service=storage_service)
        except Exception:
            return None
        return payload if 0 < len(payload) <= THUMB_MAX_BYTES else None

    if payload := await asyncio.to_thread(cached):
        return payload, "image/webp"
    original = await read_bytes(row)
    try:
        async with thumbnail_slots():
            small = await asyncio.to_thread(_shrink, original, row.mime_type)
    except asyncio.CancelledError:
        raise
    except Exception as error:
        if not isinstance(error, ImageValidationError):
            # The type only: never the file's name, its bytes or who it belongs to.
            logger.warning("baby_thumbnail_fallback error=%s", type(error).__name__)
        return original, row.mime_type
    if len(small) <= THUMB_MAX_BYTES:
        try:
            await _shielded_write(Key=key, Body=small, ContentType="image/webp")
        except asyncio.CancelledError:
            raise
        except Exception:
            pass  # Served anyway; made again next time.
    return small, "image/webp"


async def ready_attachment_for_read(db, user, access, identifier):
    if not access.enabled:
        await membership_for(db, user.id, write=True)
    row = await attachment_for(db, access, identifier)
    if row.state != "ready":
        raise HTTPException(404, "Attachment unavailable")
    await acquire_recipe_media_lock(db, identifier)
    # Checked again under the lock, against who may see it now: one deleted, moved to Just me or taken back from her
    # while this waited is unavailable, and nothing is made for it.
    if access.enabled:
        access = await access_for(db, access.actor, client=access.client,
                                  space_id=access.target.id if access.target is not None else None)
    row = await attachment_for(db, access, identifier)
    if row.state != "ready":
        raise HTTPException(404, "Attachment unavailable")
    return row


@router.get("/attachments/{identifier}")
async def get_attachment(identifier: UUID, user: User, db: Database, access: Access = None,
                         size: str | None = None):
    """The file. `size=thumb` asks for a photo's small picture; anything else, or a file that isn't a photo, is the file."""
    row = await ready_attachment_for_read(db, user, access, identifier)
    # Older clients pass the default download to the system share sheet.
    if private_copy(row) and row.mime_type != "application/pdf" and not (
        row.mime_type.startswith("image/") and size in ("journal", "journal-thumb")
    ):
        raise HTTPException(404, "Attachment unavailable")
    if size in ("thumb", "journal-thumb") and row.mime_type.startswith("image/"):
        payload, media_type = await thumbnail_bytes(row)
    else:
        payload, media_type = await read_bytes(row), row.mime_type
    from urllib.parse import quote

    return Response(
        payload,
        media_type=media_type,
        headers={
            "Content-Disposition": f"inline; filename*=UTF-8''{quote(row.name)}",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


VIDEO_PLAYBACK_SECONDS = 300
PLAYBACK_HEADERS = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


async def playable_video(db, user, access, identifier):
    row = await ready_attachment_for_read(db, user, access, identifier)
    if row.mime_type not in {"video/mp4", "video/quicktime"} or private_copy(row):
        raise HTTPException(404, "Attachment unavailable")
    return row


@router.get("/attachments/{identifier}/playback")
async def attachment_playback(identifier: UUID, user: User, db: Database, access: Access = None):
    """Issue a short-lived, ranged read for a video the caller may see at this moment."""
    from app.domains.baby.videos import in_storage

    row = await playable_video(db, user, access, identifier)
    if storage.local_root() is not None:
        url = f"/api/v1/baby/attachments/{identifier}/playback/file"
    elif storage.available():
        url = await in_storage(storage.playback_url, row.object_key, VIDEO_PLAYBACK_SECONDS)
    else:
        raise HTTPException(503, "Private file storage is temporarily unavailable")
    return JSONResponse({"url": url, "expires_in": VIDEO_PLAYBACK_SECONDS}, headers=PLAYBACK_HEADERS)


@router.get("/attachments/{identifier}/playback/file", include_in_schema=False)
async def local_attachment_playback(identifier: UUID, user: User, db: Database, access: Access = None):
    """Simulate storage's byte ranges in local QA, with access checked on each read."""
    if storage.local_root() is None:
        raise HTTPException(404, "Attachment unavailable")
    row = await playable_video(db, user, access, identifier)
    path = storage.local_path(row.object_key)
    if path is None or not path.is_file():
        raise HTTPException(404, "Attachment unavailable")
    return FileResponse(path, media_type=row.mime_type, headers=PLAYBACK_HEADERS)


@router.post("/attachments/{identifier}/release", status_code=204)
async def release_attachment(identifier: UUID, user: User, db: Database, generation: Generation,
                             access: Access = None):
    """Discard an uploaded draft asset; shared/processing files are retained."""
    access.check_generation(generation)
    if access.enabled:
        await attachment_for(db, access, identifier, write=True, deleting=True)
    await retire_unreferenced_attachments(db, access, generation, [identifier])
    await db.commit()
    return Response(status_code=204)


@router.delete("/attachments/{identifier}", status_code=204)
async def delete_attachment(identifier: UUID, user: User, db: Database, generation: Generation,
                            access: Access = None):
    from app.domains.baby.viewer_revisions import available, before, record_change

    access.check_generation(generation)
    row = await attachment_for(db, access, identifier, write=True, deleting=True)
    await acquire_asset_lock(db, identifier)
    from app.domains.baby.trash import drop_file

    # Removing the last live link marks a recoverable photo deleted too.
    dropped = await drop_file(db, row, access)
    if dropped or row.state != "deleted":
        await queue_cleanup(db, user.id, row)
    if row.state != "deleted":
        row.state = "deleted"
        await touch(row, access.grant(row) if access.enabled else None)
        # Capture visibility before the first unlink. A labor entry may be processed before a shared Moment.
        hidden = {str(identifier)} if access.enabled and await is_labor_linked_attachment(db, row) else set()
        shared = False
        for record in await db.scalars(
            select(BabyRecord).where(
                asset_scope(access, generation, BabyRecord)
            )
        ):
            if str(identifier) in record.data.get("attachment_ids", []):
                if not hidden and record.deleted_at is None and (record.kind in CAREGIVER_PHOTO_KINDS or shown_to_caregivers(record)):
                    shared = True
                previous = before(record)
                record.data = {
                    **record.data,
                    "attachment_ids": [
                        value for value in record.data["attachment_ids"] if value != str(identifier)
                    ],
                }
                record.revision, record.updated_at = record.revision + 1, now()
                await touch(record, access.grant(record, kinds=False) if access.enabled else None)
                await record_change(db, access, record, previous, previously_hidden=hidden)
        # Other people's deleted uploads no longer appear by ID on caregiver pages.
        # A previously shared link still has to disappear from their cached view.
        if shared and access.enabled and await available(db):
            await db.execute(update(BabySpaceMember).where(
                BabySpaceMember.space_id == row.space_id, BabySpaceMember.status == "active",
                BabySpaceMember.role == "caregiver",
            ).values(access_version=BabySpaceMember.access_version + 1))
        for job in await db.scalars(
            select(BabyImport).where(
                asset_scope(access, generation, BabyImport),
                BabyImport.status.in_(["queued", "processing"]),
            )
        ):
            if str(identifier) in job.request.get("attachment_ids", []):
                job.status, job.error, job.lease_token, job.lease_until = (
                    "cancelled",
                    "An attachment was removed. Your original source is saved.",
                    None,
                    None,
                )
                # This internal cancellation is authorized by the deleted upload,
                # not by read access to another actor's private import request.
                await touch(job, access.grant(row) if access.enabled else None)
                source = await db.get(BabyRecord, job.record_id)
                if (
                    source
                    and ((source.space_id == row.space_id and source.generation == row.generation)
                         if access.enabled else (source.app_user_id == user.id and source.generation == generation))
                    and source.deleted_at is None
                ):
                    source.data = {**source.data, "status": "cancelled"}
                    source.revision, source.updated_at = source.revision + 1, now()
                    await touch(source, access.grant(source, kinds=False) if access.enabled else None)
    await db.commit()
    return Response(status_code=204)
