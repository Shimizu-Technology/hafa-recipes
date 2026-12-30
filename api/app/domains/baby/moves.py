"""Transactional moves preserve creator IDs and publish removals in the old space."""
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import Text, Uuid, and_, any_, cast, or_, select, text, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.domains.baby.access import (
    SpaceAccess,
    is_labor_record,
    labor_linked_ids,
    touch,
)
from app.domains.baby.attachments import (
    PRIVATE_COPY,
    acquire_asset_lock,
    attachment_prefix,
    cleanup_job,
    put_payload,
    read_bytes,
    retire_unreferenced_attachments,
)
from app.domains.baby.labor_build85_mapping import (
    BabyLaborBuild85Mapping,
    build85_mapping_storage_available,
)
from app.domains.baby.labor_projection import is_valid_labor_arrival
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    BabyLaborReceipt,
    BabyLaborRevision,
    labor_storage_available,
)
from app.domains.baby.lifecycle import now, validate_relations
from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyImport,
    BabyMovedOut,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.domains.baby.share_models import BabyShareCapture, BabyShareCredential
from app.domains.baby.stats import HER_LOG_LABELS
from app.domains.baby.videos import has_room


def her_log(row):
    return row.kind == "custom" and row.child_id is None and row.data.get("label") in HER_LOG_LABELS


async def require_contract(db):
    if not await db.scalar(text("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=58)")):
        raise HTTPException(409, "Baby family setup is not ready")


async def moved_out(db, identifier, grant):
    await touch(grant.space, grant)
    db.add(BabyMovedOut(space_id=grant.id, seq=grant.space.change_seq, record_id=identifier))


async def rotate_credentials(db, access):
    for row in await db.scalars(select(BabyShareCredential).where(
            BabyShareCredential.app_user_id == access.actor, BabyShareCredential.revoked_at.is_(None))):
        row.revoked_at = now()
        grant = next(g for g in access.locked_spaces + access.spaces if g.id == row.space_id)
        await touch(row, grant)


def stays_personal(data):
    """An explicit private choice or attributed paste never moves automatically."""
    return data.get("just_me") is True or "paste_origin" in data


PRIVATE_LABOR = "Birth day entries stay private to you and can't be moved to a family"


async def private_labor_originals(db, ids):
    """Entries with labor storage state, which only a private original keeps (#1114).

    Its child link can be gone, after a parent leaves or a child profile is deleted, while its revisions, receipts or
    Build 85 mapping (even a retired one) stay. Before migration 074 none can exist, and nothing is read.
    """
    ids = sorted(set(ids))
    if not ids:
        return set()
    # One array parameter keeps large Journals below the asyncpg argument limit.
    candidates = any_(cast(ids, ARRAY(Uuid)))
    found = set()
    if await labor_storage_available(db):
        for column in (BabyLaborAssociation.record_id, BabyLaborRevision.record_id, BabyLaborReceipt.record_id):
            found |= set(await db.scalars(select(column).where(column == candidates).distinct()))
    if await build85_mapping_storage_available(db):
        column = BabyLaborBuild85Mapping.personal_record_id
        found |= set(await db.scalars(select(column).where(column == candidates).distinct()))
    return found


def family_candidates(rows, held=frozenset()):
    """`held` are private labor originals: they stay, as labor entries do, whatever their data now says."""
    def private(row):
        return is_labor_record(row) or bool(held) and row.id in held

    # Copying a shared file gives it a new ID and severs the privacy link to its labor entry.
    protected = {str(key) for row in rows if private(row) for key in row.data.get("attachment_ids") or []}
    moving = []
    for row in rows:
        if not protected.isdisjoint(row.data.get("attachment_ids") or []):
            if row.kind != "journal" and row.child_id:
                # Unlike journals, these cannot keep a link to a child in another space.
                raise HTTPException(422, "A child entry uses a Birth day file. Remove the file from the child entry before starting a family")
            continue
        if (row.kind != "journal" or row.data.get("moment") is True) and not private(row) and not stays_personal(row.data) and not her_log(row):
            moving.append(row)
    return moving


async def held_originals(db, rows):
    return await private_labor_originals(db, [row.id for row in rows if row.kind == "journal"])


async def guard_family_media(db, access, row, destination):
    if destination.id == row.space_id:
        return
    # Checked before any file is staged, and again under the move's locks.
    if (destination.space.kind == "family" and row.kind == "journal"
            and await private_labor_originals(db, [row.id])):
        raise HTTPException(422, PRIVATE_LABOR)
    ids = row.data.get("attachment_ids") or []
    if not ids:
        return
    if destination.space.kind == "family":
        if (await labor_linked_ids(db, access, row.generation, ids)
                or await private_labor_originals(db, await db.scalars(select(BabyRecord.id).where(
                    BabyRecord.space_id == row.space_id, BabyRecord.generation == row.generation,
                    BabyRecord.deleted_at.is_(None), BabyRecord.kind == "journal", BabyRecord.id != row.id,
                    # A held original keeps its file private even once its labor details are gone.
                    BabyRecord.data["attachment_ids"].op("?|")(cast(sorted(map(str, ids)), ARRAY(Text))))))):
            raise HTTPException(422, "This entry has a Birth day file. Remove it from this entry before sharing")
        return
    # A standalone labor entry can return to Just me intact. Splitting a mixed file
    # would leave one copy without its labor restriction, in either direction.
    linked = await labor_linked_ids(db, access, row.generation, ids)
    if linked and await db.scalar(select(BabyRecord.id).where(
        BabyRecord.space_id == row.space_id, BabyRecord.generation == row.generation,
        BabyRecord.deleted_at.is_(None), BabyRecord.id != row.id,
        or_(*(BabyRecord.data["attachment_ids"].contains([key]) for key in linked)),
    ).limit(1)):
        raise HTTPException(422, "A Birth day file is on another entry. Remove it from the other entry before moving this one")


async def needs_copy(db, asset, moving_ids):
    """A live link or recovery item left in the source space needs the original."""
    from app.domains.baby.trash import BabyTrash, table_exists

    link = str(asset.id)
    if await db.scalar(select(BabyRecord.id).where(
            BabyRecord.space_id == asset.space_id, BabyRecord.deleted_at.is_(None),
            BabyRecord.id.not_in(moving_ids), BabyRecord.data["attachment_ids"].contains([link])).limit(1)):
        return True
    return await table_exists(db) and await db.scalar(select(BabyTrash.id).where(
        BabyTrash.space_id == asset.space_id, BabyTrash.generation == asset.generation,
        BabyTrash.purge_after > now(), BabyTrash.attachment_ids.contains([link])).limit(1)) is not None


async def prepare_move_files(db, actor, access, record_id=None):
    """Stage immutable copies before account/space locks; receipts cover retries."""
    from types import SimpleNamespace

    if record_id is None and any(g.space.kind == "family" for g in access.spaces):
        await db.rollback()
        db.info["baby_move_files"] = {}
        return
    query = select(BabyRecord).where(access.condition(BabyRecord), BabyRecord.deleted_at.is_(None))
    if record_id is not None:
        query = query.where(BabyRecord.id == record_id)
    else:
        query = query.where(BabyRecord.space_id == access.personal_space_id,
                            BabyRecord.generation == access.target.generation)
    rows = list(await db.scalars(query))
    if record_id is None:
        rows = family_candidates(rows, await held_originals(db, rows))
    moving_ids = {row.id for row in rows}
    identifiers = {UUID(key) for row in rows for key in row.data.get("attachment_ids", [])}
    snapshots = [SimpleNamespace(id=asset.id, object_key=asset.object_key, byte_hash=asset.byte_hash,
        size=asset.size, space_id=asset.space_id, generation=asset.generation, mime_type=asset.mime_type)
        for asset in await db.scalars(select(BabyAttachment).where(
            access.condition(BabyAttachment), BabyAttachment.id.in_(identifiers), BabyAttachment.state == "ready"))]
    snapshots = [asset for asset in snapshots if await needs_copy(db, asset, moving_ids)]
    await stage_copies(db, actor, snapshots)


async def stage_copies(db, actor, snapshots, *, private=False):
    # Rollback releases even the discovery transaction before storage I/O.
    await db.rollback()
    prepared = {}
    for asset in snapshots:
        identifier = uuid4()
        # The physical prefix is stored independently of destination generation.
        prefix = attachment_prefix(identifier, actor, asset.generation)
        async with async_sessionmaker(db.bind, expire_on_commit=False)() as receipts:
            receipt = cleanup_job(actor, [prefix], after=now() + timedelta(hours=1))
            receipts.add(receipt)
            await receipts.commit()
            receipt_id = receipt.id
        payload = await read_bytes(asset)
        key = prefix + (PRIVATE_COPY if private else "asset")
        # Hold only this new receipt during the write. A cleanup that ran during
        # read_bytes must never be followed by an untracked upload.
        async with async_sessionmaker(db.bind)() as staging:
            await pending_receipt(staging, receipt_id)
            await put_payload(key, payload, asset.mime_type)
        prepared[asset.id] = ((asset.object_key, asset.byte_hash, asset.size, asset.space_id, asset.generation),
                              identifier, key, receipt_id)
    db.info["baby_move_files"] = prepared


async def move_file(db, access, asset, source, destination, record_id, batch_ids):
    await acquire_asset_lock(db, asset.id)
    if not await needs_copy(db, asset, batch_ids | {record_id}):
        await moved_out(db, asset.id, source)
        asset.space_id, asset.generation = destination.id, destination.generation
        await touch(asset, destination)
        return asset.id
    return await claim_copy(db, access, asset, destination)


async def pending_receipt(db, receipt_id):
    from app.models.deletion import DeletionCleanupJob

    intent = await db.scalar(select(DeletionCleanupJob).where(
        DeletionCleanupJob.id == receipt_id).with_for_update())
    if intent is None or intent.status != "queued" or intent.attempt_count or not intent.next_attempt_at or intent.next_attempt_at <= now():
        raise HTTPException(409, "Staged attachment copy expired; retry the move")
    return intent


async def claim_copy(db, access, asset, destination):
    """Claim staged bytes only after rechecking access and locking the original."""
    prepared = db.info.get("baby_move_files", {}).get(asset.id)
    signature = (asset.object_key, asset.byte_hash, asset.size, asset.space_id, asset.generation)
    if prepared is None or prepared[0] != signature:
        raise HTTPException(409, "Attached files changed; retry the move")
    _, identifier, key, receipt_id = prepared
    intent = await pending_receipt(db, receipt_id)
    copy = BabyAttachment(id=identifier, app_user_id=access.actor, space_id=destination.id,
        generation=destination.generation, name=asset.name, mime_type=asset.mime_type,
        size=asset.size, object_key=key, byte_hash=asset.byte_hash, state="ready",
        cleanup_job_id=receipt_id)
    await touch(copy, destination)
    intent.status, intent.completed_at, intent.storage_prefixes = "completed", now(), []
    return identifier


async def clean_links(db, access, row, source, batch_ids):
    """Remove incoming and outgoing references that would cross the space boundary."""
    bottle = None
    for related in await db.scalars(select(BabyRecord).where(
            BabyRecord.space_id == source.id, BabyRecord.id != row.id, BabyRecord.id.not_in(batch_ids), BabyRecord.deleted_at.is_(None)
    ).order_by(BabyRecord.occurred_at, BabyRecord.id)):
        data = dict(related.data)
        if str(row.id) in data.get("record_ids", []):
            data["record_ids"] = [key for key in data["record_ids"] if key != str(row.id)]
        if (data.get("suggested_category") or {}).get("collection_id") == str(row.id):
            data.pop("suggested_category", None)
        if data.get("event_id") == str(row.id):
            data.pop("event_id", None)
        if data.get("from_visit") == str(row.id):
            # Still a medical visit without it, as on any other way a follow-up loses its visit.
            data.pop("from_visit")
            data["medical_visit"] = True
        if data.get("from_bottle") == str(row.id):
            # A leftover feed keeps what she drank; only its link to a bottle now in another space goes. The first one left
            # stands for the bottle, as when it's deleted (router.pass_bottle_on), so one bottle stays one.
            data.pop("from_bottle")
            if bottle:
                data["from_bottle"] = bottle
            bottle = bottle or str(related.id)
        if data.get("feed_id") == str(row.id):
            data.pop("feed_id")
        if data != related.data:
            related.data, related.revision, related.updated_at = data, related.revision + 1, now()
            await touch(related, source)


def check_move(access, row, destination):
    source = access.grant(row)
    if row.data.get("private_recovery"):
        raise HTTPException(403, "Recovered photos stay in their original space")
    if source.role != "parent" or destination.role != "parent":
        raise HTTPException(403, "Only parents can move shared entries")
    if row.kind == "journal" and row.app_user_id != access.actor:
        raise HTTPException(403, "Only the writer can share or un-share a journal entry")
    if destination.space.kind == "personal" and destination.id != access.personal_space_id:
        raise HTTPException(403, "Choose your own personal space")
    if (source.space.kind == "family" and destination.space.kind == "personal"
            and row.app_user_id is not None and row.app_user_id != access.actor):
        raise HTTPException(403, "Only the creator can make this shared entry personal")
    return source


def anchorable(row, grant, data):
    """Whether the entry, as stored in `grant`'s space with `data`, is an arrival a private check can hang off."""
    return is_valid_labor_arrival(
        SimpleNamespace(id=row.id, deleted_at=None, kind=row.kind, data=data, child_id=row.child_id,
                        space_id=grant.id, generation=grant.generation),
        child_id=row.child_id, child_space_id=grant.id, child_generation=grant.generation,
        is_family_space=grant.space.kind == "family")


async def moved_arrival_anchors(db, access, row, destination, *, just_me=False):
    """Private entries a move unhooks from this arrival, read under its row lock before it moves (#1114).

    A link names the arrival's space and generation, so an arrival that leaves its space keeps none, as on delete.
    One arriving in a space where it anchors again clears links left over from before without resending anyone:
    moving it back never brings them back.
    """
    if not access.enabled or row.kind != "journal":
        return None
    data = {key: value for key, value in row.data.items() if key != "just_me"} | ({"just_me": True} if just_me else {})
    if anchorable(row, access.grant(row), row.data):
        if destination.id == row.space_id and anchorable(row, destination, data):
            return None
        from app.domains.baby.router import arrival_anchors

        return await arrival_anchors(db, access, row)
    if not anchorable(row, destination, data) or not await labor_storage_available(db):
        return None
    return []


async def retire_copied_originals(db, access, source, file_map):
    # Wait for all moving records and import jobs to point to their copies.
    copied = [old for old, new in file_map.items() if old != new]
    if copied:
        await retire_unreferenced_attachments(db, replace(access, target=source), source.generation, copied)


async def move_record(db, access, row, destination, *, just_me=False, batch_ids=frozenset(), file_map=None):
    source = check_move(access, row, destination)
    if source.id == destination.id:
        data = dict(row.data)
        if just_me:
            data["just_me"] = True
        else:
            data.pop("just_me", None)
        if data != row.data:
            row.data, row.revision, row.updated_at = data, row.revision + 1, now()
            await touch(row, source)
        return row
    # Recheck after locking. Family creation already filtered the full locked batch.
    if row.id not in batch_ids:
        await guard_family_media(db, access, row, destination)
    file_map = file_map if file_map is not None else {}
    # Discover every relation before the first row mutation/autoflush.
    data = dict(row.data)
    child_id = row.child_id
    if child_id and row.kind in {"source", "collection"} and destination.space.kind == "personal":
        child = await db.get(BabyChild, child_id)
        if child is None or child.space_id != destination.id:
            child_id = None
    attachment_ids = set(data.get("attachment_ids", []))
    assets = list(await db.scalars(select(BabyAttachment).where(
        BabyAttachment.id.in_([UUID(key) for key in attachment_ids - file_map.keys()]),
        BabyAttachment.space_id == source.id, BabyAttachment.generation == source.generation)))
    if len(assets) + len(attachment_ids & file_map.keys()) != len(attachment_ids) or any(asset.state != "ready" for asset in assets):
        raise HTTPException(409, "An attached file is unavailable")
    # Under both spaces' locks, as a new upload's check is, so neither can fill the room the other just counted.
    if not await has_room(db, and_(BabyAttachment.space_id == destination.id,
                                   BabyAttachment.generation == destination.generation),
                          destination.id, destination.generation, assets):
        raise HTTPException(429, {"code": "baby_video_storage_full"})
    jobs = list(await db.scalars(select(BabyImport).where(BabyImport.record_id == row.id,
                                                          BabyImport.space_id == source.id)))
    moving_jobs = []
    for job in jobs:
        if destination.space.kind == "personal" and job.app_user_id != access.actor:
            if job.status in {"queued", "processing"}:
                job.status, job.error, job.lease_token, job.lease_until = "cancelled", None, None, None
                job.updated_at = now()
                await touch(job, source)
                if data.get("status") in {"queued", "processing"}:
                    data["status"] = "cancelled"
        else:
            moving_jobs.append(job)
    jobs = moving_jobs
    captures = list(await db.scalars(select(BabyShareCapture).where(BabyShareCapture.record_id == row.id,
                                                                   BabyShareCapture.space_id == source.id)))
    for key in ("record_ids",):
        if key in data:
            readable = set(await db.scalars(select(BabyRecord.id).where(
                BabyRecord.id.in_([UUID(value) for value in data[key]]),
                BabyRecord.space_id == destination.id, BabyRecord.deleted_at.is_(None)))) | set(batch_ids)
            data[key] = [value for value in data[key] if UUID(value) in readable]
    for key, identifier in (("event_id", data.get("event_id")), ("from_visit", data.get("from_visit")),
                            ("from_bottle", data.get("from_bottle")), ("feed_id", data.get("feed_id")),
                            ("suggested_category", (data.get("suggested_category") or {}).get("collection_id"))):
        if identifier and UUID(identifier) not in batch_ids:
            related = await db.get(BabyRecord, UUID(identifier))
            if related is None or related.space_id != destination.id or related.deleted_at is not None:
                data.pop(key, None)
                if key == "from_visit":
                    data["medical_visit"] = True
    if attachment_ids and is_labor_record(row):
        # A move removes the Birth day link from the source. Earlier holds
        # there still protect the original, even if the destination gets a copy.
        from app.domains.baby.trash import protect_existing_removals, table_exists

        if await table_exists(db):
            await protect_existing_removals(db, row, attachment_ids, now())
    await clean_links(db, access, row, source, batch_ids)
    replacements = {key: value for key, value in file_map.items() if key in attachment_ids}
    for asset in sorted(assets, key=lambda item: item.id):
        replacements[str(asset.id)] = str(await move_file(db, access, asset, source, destination, row.id, batch_ids))
    file_map.update(replacements)
    if "attachment_ids" in data:
        data["attachment_ids"] = [replacements[key] for key in data["attachment_ids"]]
    if row.kind in {"source", "collection", "journal"}:
        if just_me:
            data["just_me"] = True
        else:
            data.pop("just_me", None)
    if destination.space.kind != "personal":
        # Her own link to a visit stays with her: a family never holds one.
        data.pop("own_event_id", None)
    if data.get("caregivers"):
        # Shown to one space's caregivers isn't shown to another's: a personal space has none, and sharing it with a
        # family is a new choice, not this one (#988).
        data.pop("caregivers")
    if (row.data.get("caregivers") or row.data.get("attachment_ids")) and source.space.kind == "family":
        # Caregivers saw it, and its photos: their phones read the family again and drop both. So does an entry with
        # photos: the move keeps its ids, so the other parent's phone can't tell this move from one it already
        # read past, and Today's strip could keep the photo while a read is out (#1019).
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == source.id, BabySpaceMember.status == "active"
        ).values(access_version=BabySpaceMember.access_version + 1))
    await moved_out(db, row.id, source)
    row.space_id, row.generation, row.data, row.child_id = destination.id, destination.generation, data, child_id
    row.revision, row.updated_at = row.revision + 1, now()
    await touch(row, destination)
    # The finished move is what's checked: a file the other parent supplied only becomes readable here once its
    # record is. A refusal raises and nothing commits. During Create family, batch relations are checked after the last move.
    if not batch_ids:
        await db.flush()
        await validate_relations(db, replace(access, target=destination), destination.generation, child_id, data,
                                 record_id=row.id, kind=row.kind)
    for job in jobs:
        await moved_out(db, job.id, source)
        request = dict(job.request)
        if "attachment_ids" in request:
            request["attachment_ids"] = [replacements.get(key, key) for key in request["attachment_ids"]]
        job.space_id, job.generation, job.request = destination.id, destination.generation, request
        if job.status in {"queued", "processing"}:
            job.status, job.error, job.lease_token, job.lease_until = "queued", None, None, None
            job.updated_at = now()
        await touch(job, destination)
    for capture in captures:
        await moved_out(db, capture.id, source)
        capture.space_id, capture.generation = destination.id, destination.generation
        await touch(capture, destination)
    if not batch_ids:
        await retire_copied_originals(db, access, source, file_map)
    return row


async def create_family(db, access):
    await require_contract(db)
    existing = [g for g in access.spaces if g.space.kind == "family"]
    if existing:
        if len(existing) != 1 or existing[0].role != "parent":
            raise HTTPException(409, "You already belong to a family")
        return existing[0].space
    personal = next(g for g in access.spaces if g.id == access.personal_space_id)
    rows = list(await db.scalars(select(BabyRecord).where(
        BabyRecord.space_id == personal.id, BabyRecord.generation == personal.generation,
        BabyRecord.deleted_at.is_(None)).order_by(BabyRecord.id)))
    # A moment is shared by default, so one saved before there was a family goes to it, unless she kept it to herself (#988).
    moving = family_candidates(rows, await held_originals(db, rows))
    children = list(await db.scalars(select(BabyChild).where(
        BabyChild.space_id == personal.id, BabyChild.generation == personal.generation,
        BabyChild.deleted_at.is_(None)).order_by(BabyChild.id)))
    from app.domains.baby.today import carried, today_lists

    today = await today_lists(db, access, children)
    space = BabySpace(id=uuid4(), kind="family", created_by=access.actor, generation=1,
                      timezone=personal.space.timezone)
    db.add(space)
    await db.flush()
    db.add(BabySpaceMember(space_id=space.id, app_user_id=access.actor, role="parent"))
    # A new uncommitted space is exclusively ours; no other actor can lock it.
    destination = SpaceAccess(space, "parent", 1, db, db.get_transaction())
    access = replace(access, spaces=access.spaces + (destination,), locked_spaces=access.locked_spaces + (destination,))
    for child in children:
        await moved_out(db, child.id, personal)
        child.space_id, child.generation, child.revision = space.id, 1, child.revision + 1
        await touch(child, destination)
    moved_children = {child.id for child in children}
    from app.domains.baby.care_credentials import revoke_for_children

    await revoke_for_children(db, moved_children)
    for row in rows:
        if row not in moving and row.kind != "journal" and row.child_id in moved_children:
            # Just me posts stay private; only journals retain a family child link.
            row.child_id, row.revision, row.updated_at = None, row.revision + 1, now()
            await touch(row, personal)
    visits = {str(row.id) for row in moving if row.kind == "event"}
    for row in rows:
        if (row not in moving and (row.kind == "journal" or her_log(row)) and row.app_user_id == access.actor
                and row.data.get("event_id") in visits):
            # Her notes and her own logs stay hers while her visit goes to the family she's now a parent of: the
            # link becomes her own, as one made after it would be, rather than going as any other crossing link does.
            data = {key: value for key, value in row.data.items() if key != "event_id"}
            row.data, row.revision, row.updated_at = {**data, "own_event_id": row.data["event_id"]}, row.revision + 1, now()
            await touch(row, personal)
    ids = frozenset(row.id for row in moving)
    file_map = {}
    for row in moving:
        await move_record(db, access, row, destination, batch_ids=ids, file_map=file_map)
    for row in moving:
        await validate_relations(db, replace(access, target=destination), 1, row.child_id, row.data,
                                 record_id=row.id, kind=row.kind)
    await retire_copied_originals(db, access, personal, file_map)
    await carried(db, access, children, today, file_map)
    await rotate_credentials(db, access)
    return space
