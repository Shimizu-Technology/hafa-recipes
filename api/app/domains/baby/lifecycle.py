"""Owner-row locks serialize mutations, media completion, and privacy erasure."""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import ARRAY, Text, cast, delete, select, text

from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyConversation,
    BabyImport,
    BabyMembership,
    BabyMessage,
    BabyNotification,
    BabyNotificationPref,
    BabyPushDevice,
    BabyRecord,
)
from app.domains.baby.stats import HER_LOG_LABELS, care_query
from app.models.identity import AppUser


def now():
    return datetime.now(UTC)


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


def source_creation_hashes(body):
    """Only the added copy of original URL-share text may vary on a replay."""
    payload = body.model_dump(mode="json")
    hashes = {digest(payload)}
    data = payload.get("data", {})
    original = data.get("source_text")
    if (payload.get("kind") == "source" and data.get("url") and original is not None
            and data.get("user_text") in {None, original}):
        legacy = {key: value for key, value in data.items() if key != "user_text"}
        hashes.add(digest({**payload, "data": legacy}))
        hashes.add(digest({**payload, "data": {**legacy, "user_text": original}}))
    return hashes


async def source_note(db, source):
    """Recover proven original input; keep ambiguous older text out of new evidence."""
    data = source.data
    if source.body or data.get("user_text") is not None:
        return source.body or data.get("user_text"), {}
    initial = await db.scalar(select(BabyImport).where(BabyImport.record_id == source.id)
        .order_by(BabyImport.created_at, BabyImport.id).limit(1))
    if initial and (not initial.request.get("record_id") or initial.request.get("automatic")):
        original = initial.request.get("text")
        return original, {"user_text": original} if original is not None else {}
    # An unchanged records-endpoint save proves this was original supplied text.
    from app.domains.baby.schemas import RecordCreate
    try:
        original = RecordCreate(id=source.id, kind=source.kind, title=source.title, body=source.body,
            child_id=source.child_id, occurred_at=source.occurred_at, data=data)
        if source.creation_hash in source_creation_hashes(original):
            text = data.get("source_text")
            return text, {"user_text": text} if text is not None else {}
    except ValueError:
        pass
    # No reliable provenance: preserve it for the parent without calling it a note.
    earlier = data.get("legacy_saved_text") or data.get("source_text")
    return None, {"legacy_saved_text": earlier} if earlier else {}


async def lock_owner(db, owner):
    if await db.scalar(select(AppUser.id).where(AppUser.id == owner).with_for_update()) is None:
        raise HTTPException(404, "Account unavailable")


async def membership_for(db, owner, *, generation=None, write=False, active=True):
    if write:
        await lock_owner(db, owner)
    row = await db.scalar(
        select(BabyMembership)
        .where(BabyMembership.app_user_id == owner)
        .execution_options(populate_existing=True)
    )
    if row is None or (active and row.status != "active"):
        raise HTTPException(409, "Open Baby and deliberately start a new library before saving")
    if generation is not None and generation != row.generation:
        raise HTTPException(409, "Baby data changed; refresh before saving")
    if write:
        from app.domains.baby.spaces import ensure_personal_space

        await ensure_personal_space(db, row)
    return row


async def owned(db, model, owner, generation, identifier):
    if hasattr(owner, "condition"):
        return await owner.row(
            db,
            model,
            identifier,
            write=owner.target is not None and owner.target.transaction is not None,
        )
    row = await db.scalar(
        select(model)
        .where(model.id == identifier, model.app_user_id == owner, model.generation == generation)
        .execution_options(populate_existing=True)
    )
    if row is None or getattr(row, "deleted_at", None) is not None:
        raise HTTPException(404, "Item unavailable")
    return row


def check_follow_up(event, record_id):
    if event.kind != "event" or str(event.id) == str(record_id):
        raise HTTPException(422, "Choose the visit this follows up")


def check_visit_link(event, child_id):
    """A question or note about one baby can't sit on another's visit. General ones fit any, and any fits a family one."""
    if event.kind != "event":
        raise HTTPException(422, "Choose an event from your calendar")
    if child_id and event.child_id and child_id != event.child_id:
        raise HTTPException(422, "Choose a visit for the same baby")


def keeps_own_visit(kind, child_id, data):
    """Only a note, or one of her own logs (her weight, her BP), keeps her own link to a family visit."""
    return kind in (None, "journal") or (kind == "custom" and child_id is None and data.get("label") in HER_LOG_LABELS)


async def validate_relations(db, owner, generation, child_id, data, *, record_id=None, kind=None):
    if getattr(owner, "enabled", False):
        return await space_relations(db, owner, child_id, data, record_id=record_id, kind=kind)
    if data.get("own_event_id") and not keeps_own_visit(kind, child_id, data):
        raise HTTPException(422, "Only a private note keeps its own visit")
    if child_id:
        await owned(db, BabyChild, owner, generation, child_id)
    for identifier in data.get("attachment_ids", []):
        row = await owned(db, BabyAttachment, owner, generation, UUID(str(identifier)))
        if row.state != "ready":
            raise HTTPException(409, "Attachment is not ready")
    if data.get("event_id"):
        check_visit_link(await owned(db, BabyRecord, owner, generation, UUID(str(data["event_id"]))), child_id)
    if data.get("from_visit"):
        check_follow_up(await owned(db, BabyRecord, owner, generation, UUID(str(data["from_visit"]))), record_id)
    for identifier in data.get("record_ids", []):
        if str(identifier) == str(record_id):
            raise HTTPException(422, "A collection cannot contain itself")
        await owned(db, BabyRecord, owner, generation, UUID(str(identifier)))


BOTTLE_LINK = "Choose a formula bottle for the same baby"
SPIT_UP_LINK = "Choose a feed of the same baby"


async def linked_here(db, owner, generation, link, refusal):
    """The live record a link names, readable to this person and in the space being saved to; else a 422."""
    try:
        identifier = UUID(str(link))
        if not getattr(owner, "enabled", False):
            return await owned(db, BabyRecord, owner, generation, identifier)
        source = await owner.row(db, BabyRecord, identifier)
    except (HTTPException, ValueError):
        raise HTTPException(422, refusal) from None
    if source.space_id != owner.target.id:
        raise HTTPException(422, refusal)
    return source


async def kind_storable(db, kind):
    """Whether the database takes this kind yet. `spit_up` waits for migration 079; its check would refuse the row."""
    return kind != "spit_up" or bool(await db.scalar(text("""SELECT EXISTS(SELECT 1 FROM pg_constraint
        WHERE conrelid=to_regclass('public.baby_records') AND conname='ck_baby_record_kind'
        AND convalidated AND pg_get_constraintdef(oid) LIKE '%spit_up%')""")))


async def check_spit_up(db, owner, generation, kind, child_id, data, *, row=None):
    """A spit-up is a born baby's, and the feed it followed is a live feed of the same baby in the same space.

    As `check_from_bottle`, an edit checks only what it changes, so one whose feed was deleted since still saves.
    """
    if kind != "spit_up":
        return
    if row is None or child_id != row.child_id:
        child = await owned(db, BabyChild, owner, generation, child_id) if child_id else None
        # Already that day somewhere: a phone's date can be ahead of the server's.
        if child is None or child.birth_date is None or child.birth_date > (now() + timedelta(hours=14)).date():
            raise HTTPException(422, "Choose a baby who's been born")
    link = data.get("feed_id")
    if not link or (row is not None and str(link) == str(row.data.get("feed_id"))):
        return
    feed = await linked_here(db, owner, generation, link, SPIT_UP_LINK)
    if feed.kind != "feeding" or feed.child_id != child_id:
        raise HTTPException(422, SPIT_UP_LINK)


async def check_from_bottle(db, owner, generation, child_id, data, *, record_id, stored=None):
    """A leftover feed's bottle: a live formula bottle of the same baby, in the same space, that isn't itself a leftover.

    Checked only when the link is new or changed, so a feed already saved from a bottle that was later deleted, moved or
    changed still saves, from this build or an older one that sends the stored link back. Every refusal is the same 422.
    """
    link = data.get("from_bottle")
    if not link or (stored is not None and str(link) == str(stored)):
        return
    source = await linked_here(db, owner, generation, link, BOTTLE_LINK)
    source_data = source.data if isinstance(source.data, dict) else {}
    if (str(source.id) == str(record_id) or source.kind != "feeding"
            or str(source.child_id or "") != str(child_id or "") or source_data.get("method") != "bottle"
            or source_data.get("contents") != "formula" or source_data.get("from_bottle")):
        raise HTTPException(422, BOTTLE_LINK)


async def personal_child_link(db, access, child_id, kind, attachment_ids=()):
    if (getattr(access, "enabled", False) and child_id and access.target.space.kind == "personal"
            and (kind in {"source", "collection"} or (kind in {"question", "import"} and attachment_ids))):
        child = await access.row(db, BabyChild, child_id)
        if child.space_id != access.target.id:
            return None
    return child_id


async def space_relations(db, access, child_id, data, *, record_id, kind):
    from uuid import UUID

    target = access.target

    async def same_space(model, identifier):
        row = await access.row(db, model, UUID(str(identifier)))
        if row.space_id != target.id:
            raise HTTPException(422, "Related items must be in the same Baby space")
        return row

    if child_id:
        child = await access.row(db, BabyChild, child_id)
        personal_journal = kind == "journal" and target.space.kind == "personal"
        if child.space_id != target.id and not personal_journal:
            if kind in {"feeding", "sleep", "diaper", "contraction", "kick_session", "pumping",
                        "medicine", "temperature", "growth", "milestone", "custom", "spit_up", "routine", "event",
                        "question", "import"}:
                # Reuse the moved-row protocol so queued care can retarget to its child.
                await access.row(db, BabyChild, child_id, write=True)
            raise HTTPException(422, "Related items must be in the same Baby space")
    for identifier in data.get("attachment_ids", []):
        from app.domains.baby.attachments import attachment_for

        row = await attachment_for(db, access, UUID(str(identifier)))
        if row.space_id != target.id:
            raise HTTPException(422, "Related items must be in the same Baby space")
        if row.state != "ready":
            raise HTTPException(409, "Attachment is not ready")
        from app.domains.baby.access import touch

        await touch(row, access.grant(row))
    if data.get("attachment_ids") and await db.scalar(select(BabyRecord.id).where(
            BabyRecord.space_id == target.id, BabyRecord.generation == target.generation,
            BabyRecord.deleted_at.is_(None), BabyRecord.data.contains({"private_recovery": True}),
            BabyRecord.data["attachment_ids"].op("?|")(cast(list(map(str, data["attachment_ids"])), ARRAY(Text)))
    ).limit(1)):
        raise HTTPException(403, "Recovered photos stay private")
    for identifier in data.get("record_ids", []):
        if str(identifier) == str(record_id):
            raise HTTPException(422, "A collection cannot contain itself")
        await same_space(BabyRecord, identifier)
    if data.get("event_id"):
        check_visit_link(await same_space(BabyRecord, data["event_id"]), child_id)
    if data.get("from_visit"):
        check_follow_up(await same_space(BabyRecord, data["from_visit"]), record_id)
    if data.get("own_event_id") and (target.space.kind != "personal" or not keeps_own_visit(kind, child_id, data)):
        # Her own link to a family visit stays in her personal space, so the family never holds one, and only a note
        # or her own log has one.
        raise HTTPException(422, "Only a private note keeps its own visit")
    suggestion = data.get("suggested_category") or {}
    if suggestion.get("collection_id"):
        row = await same_space(BabyRecord, suggestion["collection_id"])
        if row.kind != "collection":
            raise HTTPException(422, "Choose a category")


async def readable_journal_children(db, rows, access):
    ids = {row.child_id for row in rows if row.kind == "journal" and row.child_id}
    if not ids or not getattr(access, "enabled", False):
        return ids
    return set(await db.scalars(select(BabyChild.id).where(
        BabyChild.id.in_(ids), access.condition(BabyChild), BabyChild.deleted_at.is_(None))))


async def visit_roles(db, access, links):
    """Of these event ids, the live events in a family she's an active member of, with her role there."""
    if not getattr(access, "enabled", False):
        return {}
    families = {grant.id: (grant.generation, grant.role) for grant in access.member_spaces or access.spaces
                if grant.space.kind == "family"}
    identifiers = set()
    for link in links:
        try:
            identifiers.add(UUID(str(link)))
        except ValueError:
            continue
    if not families or not identifiers:
        return {}
    return {str(identifier): families[space_id][1] for identifier, space_id, generation in await db.execute(
        select(BabyRecord.id, BabyRecord.space_id, BabyRecord.generation).where(
            BabyRecord.id.in_(identifiers), BabyRecord.kind == "event", BabyRecord.deleted_at.is_(None)))
        if space_id in families and families[space_id][0] == generation}


def may_link(kind, role):
    """Her own note may keep an event of a family she helps in, which she already reads (#1027). Her own logs, her
    numbers from a visit, only an active parent's."""
    return role == "parent" or (role == "caregiver" and kind == "journal")


async def readable_visit_events(db, rows, access):
    """The rows whose own link to a family visit this reader still reads: her own, while `may_link` holds for her role
    there and the visit is still there. Any other link reads as absent, never as an error, and nobody else's read
    follows it."""
    if not getattr(access, "enabled", False):
        return set()
    links = {row.id: (row.kind, str(row.data["own_event_id"])) for row in rows
             if isinstance(row.data, dict) and row.data.get("own_event_id")
             and row.app_user_id == access.actor and row.space_id == access.personal_space_id}
    if not links:
        return set()
    roles = await visit_roles(db, access, {link for _, link in links.values()})
    return {identifier for identifier, (kind, link) in links.items() if may_link(kind, roles.get(link))}


async def own_visit(db, access, data, stored=None, *, kind, child_id=None, edited=False):
    """Her own link to a family visit, checked when it's new or changed against `may_link`. One that no longer holds
    (she left, the visit went, or an edit made the entry one that can't keep it) is cleared by the next edit rather
    than refusing it. The refusal isn't the related-space one, so a build from #1027 saves the note again without it."""
    link = data.get("own_event_id")
    if edited and link and str(link) == str(stored) and not keeps_own_visit(kind, child_id, data):
        return {key: value for key, value in data.items() if key != "own_event_id"}
    if not link or not getattr(access, "enabled", False) or may_link(kind, (await visit_roles(db, access, {link})).get(str(link))):
        return data
    if str(link) == str(stored):
        return {key: value for key, value in data.items() if key != "own_event_id"}
    raise HTTPException(422, "Only a parent in this visit's family can keep a note on it")


# A phone's clock can run a little ahead. Further ahead is a plan or a typo, not a feed under way.
FEED_START_TOLERANCE = timedelta(minutes=5)


async def settle_running_feeds(db, owner, generation, child_id, *, changed=None, backfill=None):
    """Per child, only the newest breastfeed can be running; ties go to the higher record ID.

    Worked out from the live feeds each time, so arrival order cannot matter and undoing the
    newest feed restores the one before it. A finish still wins: it can arrive after this.
    A feed dated ahead neither runs nor ends one that does, and is left alone until its time.
    ``changed`` is the row the caller has already counted as a new revision.
    """
    await db.flush()
    latest = now() + FEED_START_TOLERANCE
    feeds = care_query(owner, generation, child_id, BabyRecord).where(BabyRecord.kind == "feeding")
    if getattr(owner, "enabled", False):
        feeds = feeds.where(BabyRecord.space_id == owner.target.id)
    newest = await db.scalar(
        feeds.where(
            BabyRecord.data["method"].as_string() == "breast", BabyRecord.occurred_at <= latest
        )
        .order_by(BabyRecord.occurred_at.desc(), BabyRecord.id.desc())
        .limit(1)
    )
    if newest is None and backfill is None:
        return
    running = (await db.scalars(feeds.where(BabyRecord.data["state"].as_string() == "running"))).all()
    # A fast phone's backfill can become eligible later without another write.
    # Use the same ordering as settlement, even outside the current clock window.
    if backfill is not None and any(
        (backfill.occurred_at, backfill.id) > (row.occurred_at, row.id) for row in running
    ):
        raise HTTPException(409, {"code": "feed_running"})
    if newest is None:
        return
    for row in {item.id: item for item in (*running, newest)}.values():
        if row.occurred_at > latest:
            continue
        wanted = "running" if row.id == newest.id else "unknown_end"
        if row.data.get("state") in {"running", "unknown_end"} and row.data["state"] != wanted:
            row.data = {**row.data, "state": wanted}
            if row.id != changed:
                row.revision, row.updated_at = row.revision + 1, now()
            if getattr(owner, "enabled", False):
                from app.domains.baby.access import touch

                await touch(row, owner.grant(row))


async def owned_cleanup_prefixes(db, owner):
    exists = await db.scalar(text("SELECT to_regclass('public.baby_attachments') IS NOT NULL"))
    if not exists:
        return []
    from app.domains.baby.attachments import stored_prefix

    return [
        stored_prefix(row)
        for row in await db.scalars(
            select(BabyAttachment).where(BabyAttachment.app_user_id == owner)
        )
    ]


async def push_tables_exist(db):
    return await db.scalar(text("SELECT to_regclass('public.baby_notifications') IS NOT NULL"))


async def erase_push_data(db, owner):
    """A person's phones, settings and reminders, in every space. They register again once enrolled."""
    if await push_tables_exist(db):
        for model in (BabyNotification, BabyNotificationPref, BabyPushDevice):
            await db.execute(delete(model).where(model.app_user_id == owner))


async def retire_reminders(db, person, space_id):
    """Nothing more goes out about a space someone left, and its reminders leave their Today."""
    if await push_tables_exist(db):
        from app.domains.baby.reminders import cancel

        await cancel(db, BabyNotification.app_user_id == person, BabyNotification.space_id == space_id)


async def erase_account_data(db, owner):
    """Caller holds shared AppUser lock; cleanup survives all local cascades."""
    if not await db.scalar(text("SELECT to_regclass('public.baby_memberships') IS NOT NULL")):
        return
    await erase_push_data(db, owner)
    from app.domains.baby.attachments import cleanup_job
    from app.domains.baby.trash import purge_person

    await purge_person(db, owner)
    prefixes = await owned_cleanup_prefixes(db, owner)
    if prefixes:
        db.add(cleanup_job(owner, prefixes))
    # Sharing is additive/optional during rolling deployment. Product erasure
    # retires its capabilities and receipts as well as the original records.
    from app.domains.baby.care_credentials import erase_care_credentials
    from app.domains.baby.share_models import BabyShareCapture, BabyShareCredential

    await erase_care_credentials(db, owner)
    for model in (BabyShareCapture, BabyShareCredential):
        if await db.scalar(
            text("SELECT to_regclass(:name) IS NOT NULL"), {"name": "public." + model.__tablename__}
        ):
            await db.execute(delete(model).where(model.app_user_id == owner))
    for model in (BabyMessage, BabyConversation, BabyImport, BabyRecord, BabyChild, BabyAttachment):
        await db.execute(delete(model).where(model.app_user_id == owner))


async def erase_product_data(db, member, generation, *, erased=False):
    if member.status == "deleted" and member.generation == generation + 1:
        return
    if member.status != "active" or member.generation != generation:
        raise HTTPException(409, "Baby data changed; refresh before deleting")
    from app.domains.baby.care_credentials import revoke_care_credentials
    from app.domains.baby.live_activities import drop_tokens
    from app.domains.baby.share_models import BabyCareCredential, BabyLiveActivityToken

    # Every widget token, in every space, ends with the erasure: an older client's erase keeps the family, so a phone
    # offline now would otherwise find its family, child and generation all matching again after re-enrollment.
    await revoke_care_credentials(db, BabyCareCredential.app_user_id == member.app_user_id)
    await drop_tokens(db, BabyLiveActivityToken.app_user_id == member.app_user_id)
    if not erased:
        await erase_account_data(db, member.app_user_id)
    member.status = "deleted"
    member.generation += 1
    member.consent_epoch += 1
    member.profile = {}
    member.updated_at = now()

    from app.domains.baby.spaces import ensure_personal_space

    await ensure_personal_space(db, member)


async def lock_family_data(db, owner, *, space_id=None, member=None):
    """Discover the erasure graph before taking any account/space/asset lock.

    Removing `member` from `space_id` also locks the personal spaces holding their private labor links into it.
    """
    from sqlalchemy import ARRAY, Text, cast

    from app.domains.baby.access import AccessChanged, SpaceAccess
    from app.domains.baby.models import BabySpace, BabySpaceMember
    from app.domains.baby.share_models import BabyShareCredential

    if not await db.scalar(text("SELECT to_regclass('public.baby_spaces') IS NOT NULL")):
        return None

    # Reminders and settings can name a space the person no longer belongs to.
    push = (BabyNotification, BabyNotificationPref) if await push_tables_exist(db) else ()

    async def discover():
        ids = set(await db.scalars(select(BabySpaceMember.space_id).where(BabySpaceMember.app_user_id == owner)))
        ids.update(await db.scalars(select(BabySpace.id).where(BabySpace.created_by == owner)))
        for model in (BabyChild, BabyRecord, BabyAttachment, BabyImport, BabyConversation, BabyShareCredential, *push):
            ids.update(await db.scalars(select(model.space_id).where(model.app_user_id == owner)))
        # Old account deletion could SET NULL the space creator without deleting it.
        ids.update(await db.scalars(select(BabySpace.id).where(BabySpace.kind == "personal",
            BabySpace.created_by.is_(None), ~select(BabySpaceMember.space_id).where(
                BabySpaceMember.space_id == BabySpace.id).exists())))
        if space_id:
            ids.add(space_id)
            if member is not None and await labor_tables_exist(db):
                from app.domains.baby.labor_storage import BabyLaborAssociation

                ids.update(await db.scalars(select(BabyLaborAssociation.personal_space_id).where(
                    BabyLaborAssociation.app_user_id == member, BabyLaborAssociation.child_space_id == space_id)))
        ids.discard(None)
        conversations = list(await db.execute(select(BabyConversation.space_id, BabyConversation.app_user_id).where(
            BabyConversation.context_space_ids.op("?|")(cast([str(key) for key in ids], ARRAY(Text)))))) if ids else []
        ids.update(row.space_id for row in conversations)
        ids.discard(None)
        actors = set(await db.scalars(select(BabySpaceMember.app_user_id).where(BabySpaceMember.space_id.in_(ids))))
        actors.update(row.app_user_id for row in conversations)
        return ids, actors | {owner}

    ids, actors = await discover()
    for actor in sorted(actors):
        await db.scalar(select(AppUser.id).where(AppUser.id == actor).with_for_update())
    grants = []
    for key in sorted(ids):
        space = await db.scalar(select(BabySpace).where(BabySpace.id == key).with_for_update())
        if space is not None:
            grants.append(SpaceAccess(space, "internal", 0, db, db.get_transaction()))
    if (ids, actors) != await discover():
        raise AccessChanged()
    from app.domains.baby.access import family_enabled

    if family_enabled():
        db.info["baby_family_write"] = True
    return tuple(grants)


async def labor_tables_exist(db):
    from app.domains.baby.labor_storage import labor_storage_available

    return await labor_storage_available(db)


async def release_family_labor_links(db, actor, family_id, grants, *, resend=True):
    """Drop the private labor links an exiting parent kept into this family (#1114).

    Each live original stays in its personal space without family identifiers and is resent to its author only, so
    their other phones drop the link. Nothing reaches the family. A later rejoin finds no link to revive.
    """
    if not await labor_tables_exist(db):
        return
    from app.domains.baby.access import AccessChanged, is_labor_record, touch
    from app.domains.baby.labor_storage import BabyLaborAssociation, detach_space_associations

    if resend:
        link = BabyLaborAssociation
        spaces = {grant.id: grant for grant in grants}
        for original in list(await db.scalars(select(BabyRecord).join(link, link.record_id == BabyRecord.id).where(
                link.app_user_id == actor, link.child_space_id == family_id, BabyRecord.app_user_id == actor,
                BabyRecord.space_id == link.personal_space_id, BabyRecord.generation == link.personal_generation,
                BabyRecord.child_id.is_(None), BabyRecord.deleted_at.is_(None))
                .order_by(BabyRecord.id).with_for_update(of=BabyRecord).execution_options(populate_existing=True))):
            grant = spaces.get(original.space_id)
            if grant is None:
                raise AccessChanged()
            space = grant.space
            if (space.kind != "personal" or space.created_by != actor or space.status != "active"
                    or space.generation != original.generation or not is_labor_record(original)):
                continue
            original.revision, original.updated_at = original.revision + 1, now()
            await touch(original, grant)
    await detach_space_associations(db, app_user_id=actor, child_space_id=family_id)


async def erase_conversations(db, grants, *, actor=None, context=None):
    from app.domains.baby.moves import moved_out

    query = select(BabyConversation)
    if actor is not None:
        query = query.where(BabyConversation.app_user_id == actor)
    if context is not None:
        query = query.where(BabyConversation.context_space_ids.contains([str(context)]))
    for conversation in list(await db.scalars(query)):
        grant = next((g for g in grants if g.id == conversation.space_id), None)
        if grant is None and conversation.space_id is not None:
            raise HTTPException(409, "Baby access changed; retry deletion")
        for message in await db.scalars(select(BabyMessage).where(BabyMessage.conversation_id == conversation.id)):
            if grant is not None:
                await moved_out(db, message.id, grant)
        if grant is not None:
            await moved_out(db, conversation.id, grant)
        await db.delete(conversation)
        await db.flush()


async def erase_space(db, space, grants):
    from app.domains.baby.attachments import acquire_asset_lock, stored_prefix
    from app.domains.baby.models import BabySpace
    from app.domains.baby.trash import purge_space

    # What its Recently Deleted holds goes now too; its files are erased with the rest below.
    await purge_space(db, space.id)
    prefixes = []
    # Media cleanup only targets files physically erased with this space.
    for asset in await db.scalars(select(BabyAttachment).where(BabyAttachment.space_id == space.id).order_by(BabyAttachment.id)):
        await acquire_asset_lock(db, asset.id)
        prefixes.append(stored_prefix(asset))
    await erase_conversations(db, grants, context=space.id)
    await db.execute(delete(BabySpace).where(BabySpace.id == space.id))
    return prefixes


async def end_family_membership(db, actor, grant, grants, *, removed=False, allow_last=False):
    from app.domains.baby.access import touch
    from app.domains.baby.care_credentials import revoke_care_credentials
    from app.domains.baby.live_activities import drop_tokens
    from app.domains.baby.models import BabySpaceInvite, BabySpaceMember
    from app.domains.baby.share_models import (
        BabyCareCredential,
        BabyLiveActivityToken,
        BabyShareCredential,
    )

    # A widget's care token ends with the membership on every path, even when the space itself goes, and so do that
    # person's Live Activity tokens there, whatever became of the care tokens they were registered with.
    await revoke_care_credentials(db, BabyCareCredential.app_user_id == actor, BabyCareCredential.space_id == grant.id)
    await drop_tokens(db, BabyLiveActivityToken.app_user_id == actor, BabyLiveActivityToken.space_id == grant.id)
    link = await db.get(BabySpaceMember, (grant.id, actor), populate_existing=True)
    if link is None:
        return []
    # A rejoin can reuse the same generation. Retire old phone writes with the grant.
    from app.domains.baby.labor_build85_guard import retire_build85_mappings_for_family_access_loss

    await retire_build85_mappings_for_family_access_loss(db, app_user_id=actor, family_space_id=grant.id)
    if member := await db.get(BabyMembership, actor):
        from app.domains.baby.today import without_space

        # The copy of Today's photos an older build reads, and what's remembered of it, for babies she can't read now.
        babies = set(await db.scalars(select(BabyChild.id).where(BabyChild.space_id == grant.id)))
        if babies and (kept := without_space(member.profile, babies)) != member.profile:
            member.profile = kept
    if link.status != "active":
        if removed:
            await db.execute(BabySpaceInvite.__table__.update().where(
                BabySpaceInvite.space_id == grant.id, BabySpaceInvite.used_at.is_(None),
                BabySpaceInvite.revoked_at.is_(None)).values(revoked_at=now()))
            if link.status != "removed":
                link.status, link.access_version = "removed", link.access_version + 1
            await retire_reminders(db, actor, grant.id)
            # Links left from before exits dropped them: no feed to resend, but none may outlive the removal.
            await release_family_labor_links(db, actor, grant.id, grants, resend=False)
            await db.flush()
        return []
    parents = list(await db.scalars(select(BabySpaceMember.app_user_id).where(
        BabySpaceMember.space_id == grant.id, BabySpaceMember.status == "active", BabySpaceMember.role == "parent",
        BabySpaceMember.app_user_id != actor)))
    if not parents and link.role == "parent":
        if not allow_last:
            raise HTTPException(409, "The last parent must choose Delete family; export is available")
        return await erase_space(db, grant.space, grants)
    await release_family_labor_links(db, actor, grant.id, grants)
    await erase_conversations(db, grants, actor=actor, context=grant.id)
    for credential in await db.scalars(select(BabyShareCredential).where(
            BabyShareCredential.app_user_id == actor, BabyShareCredential.space_id == grant.id,
            BabyShareCredential.revoked_at.is_(None))):
        credential.revoked_at = now()
        await touch(credential, grant)
    await db.execute(BabySpaceInvite.__table__.update().where(
        BabySpaceInvite.space_id == grant.id,
        (BabySpaceInvite.created_by == actor) if not removed else True,
        BabySpaceInvite.used_at.is_(None), BabySpaceInvite.revoked_at.is_(None)).values(revoked_at=now()))
    from app.domains.baby.attachments import acquire_asset_lock, stored_prefix

    prefixes = []
    for asset in await db.scalars(select(BabyAttachment).where(
        BabyAttachment.space_id == grant.id, BabyAttachment.app_user_id == actor,
        BabyAttachment.state != "deleted").order_by(BabyAttachment.id)):
        referenced = await db.scalar(select(BabyRecord.id).where(
            BabyRecord.space_id == grant.id, BabyRecord.deleted_at.is_(None),
            BabyRecord.data["attachment_ids"].contains([str(asset.id)])).limit(1))
        pending = await db.scalar(select(BabyImport.id).where(
            BabyImport.space_id == grant.id, BabyImport.status.in_(["queued", "processing"]),
            BabyImport.request["attachment_ids"].contains([str(asset.id)])).limit(1))
        if referenced is None and pending is None:
            await acquire_asset_lock(db, asset.id)
            prefixes.append(stored_prefix(asset))
            asset.state = "deleted"
            await touch(asset, grant)
    link.status, link.access_version = "removed" if removed else "left", link.access_version + 1
    await retire_reminders(db, actor, grant.id)
    # What they deleted there stays the family's to take back, as their entries stay; they just stop seeing it.
    await db.flush()
    return prefixes


async def erase_baby_account(db, owner, grants):
    """Return cleanup prefixes for deleted bytes; surviving family files stay usable."""
    from app.domains.baby.models import BabySpaceInvite, BabySpaceMember

    if grants is None:
        return await owned_cleanup_prefixes(db, owner)
    from app.domains.baby.access import touch
    from app.domains.baby.care_credentials import erase_care_credentials

    await erase_push_data(db, owner)
    await erase_care_credentials(db, owner)
    from app.domains.baby.trash import purge_person

    await purge_person(db, owner)
    prefixes = []
    for grant in grants:
        if grant.space.kind != "family":
            continue
        for source in await db.scalars(select(BabyRecord).where(
            BabyRecord.space_id == grant.id, BabyRecord.app_user_id == owner,
            BabyRecord.kind == "source", BabyRecord.data["status"].as_string().in_(["queued", "processing"]))):
            source.data = {**source.data, "status": "cancelled"}
            source.revision, source.updated_at = source.revision + 1, now()
            await touch(source, grant)
    await db.execute(BabySpaceInvite.__table__.update().where(
        BabySpaceInvite.created_by == owner, BabySpaceInvite.used_at.is_(None),
        BabySpaceInvite.revoked_at.is_(None)).values(revoked_at=now()))
    await erase_conversations(db, grants, actor=owner)
    for grant in grants:
        if grant.space.kind == "family":
            link = await db.get(BabySpaceMember, (grant.id, owner))
            if link is not None and link.status == "active":
                prefixes.extend(await end_family_membership(db, owner, grant, grants, allow_last=True))
        elif grant.space.created_by == owner or (grant.space.created_by is None and not await db.scalar(
                select(BabySpaceMember.space_id).where(BabySpaceMember.space_id == grant.id).limit(1))):
            prefixes.extend(await erase_space(db, grant.space, grants))
    return prefixes
