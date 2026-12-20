"""Today's photos: one list per baby, shared by the parents who can see that baby (Leon, Dec 11).

The list is kept on the baby, in `baby_children.today_photos` with `today_revision` (migration 073), so it goes where the
baby goes and reaches the other parent's phone through /changes like any change to the baby. No model maps those
columns, so an API from before this never reads or sends them. It's ids only, newest first, with bounded changes.
A baby's answer carries the first 12 in `today_photos`, all a build before that reads, and the rest in
`today_more`, so such a build never takes off a photo it wasn't shown, and can't add past 12.
Changing it never bumps the baby's `revision`, so it can't turn an edit of the baby's profile into a conflict;
`today_revision` orders the list's own changes instead. Until 073 has run, Today stays each person's own list in her
profile, as before.

A photo is on a baby's Today only while every parent of that baby can see it: a ready image on a live entry in the
baby's own space, for that baby or for no baby. One moved to Just me, deleted or taken off its entry stops showing and
counting at once, and the next change drops it. A baby in her personal space, before there's a family or because the
baby is only hers, has a list only she sees. Caregivers never get it: not on the baby, not in the profile, and they
can't change it.

Builds 61 to 76 keep reading and saving `profile.today_photos`. That field now carries the shared lists of the babies
she parents. The copy a client-3 bootstrap POST or one of those builds' Today saves sends is stored as hers (a GET
bootstrap's isn't), so a save from one of those builds is merged against what it last read: it adds what it added and
removes what it removed, and nothing the other parent did since is undone. `today_seen` (never sent) also remembers
every photo a stored copy held, for as long as its file is saved, so one of those builds on a second phone that read
the list before a photo came off can't put it back.
When the shared list overflows, legacy profile writes become additive only for the affected baby.
An older phone may need an updated app to remove a photo after the visible window changes.
"""

from dataclasses import replace
from hashlib import sha256
from typing import NamedTuple
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import Field, ValidationError
from sqlalchemy import ARRAY, Integer, String, any_, cast, column, func, select, table, text, update
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import aliased

from app.domains.baby.access import (
    labor_linked_attachment,
    labor_linked_ids,
    labor_record_condition,
    same_attachment_scope,
    touch,
)
from app.domains.baby.dependencies import Access, Database, Generation, User
from app.domains.baby.lifecycle import owned
from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpaceMember,
)
from app.domains.baby.schemas import (
    LEGACY_TODAY_PHOTOS,
    TODAY_CHANGE_SIZE,
    DomainModel,
    TodayPhoto,
    TodayPhotoKey,
)
from app.domains.baby.security import BabyRoute

router = APIRouter(tags=["baby"], route_class=BabyRoute)
# The app's own words for these refusals (today-photos.ts), which it shows for them.
# Her own list in her profile, from before Today was shared, keeps the old limit.
LEGACY_TODAY_FULL = f"Today shows up to {LEGACY_TODAY_PHOTOS} photos. Take one off in Photos for Today first"
LABOR_PHOTO = "Birth day photos can’t go on Today. Choose another photo"
NOT_SHARED = "Just me photos can’t go on Today. Share the moment with the family first"
# Migration 073's columns, read and written only here.
LISTS = table("baby_children", column("id", PGUUID(as_uuid=True)), column("today_photos", JSONB),
              column("today_revision", Integer))


class Today(NamedTuple):
    photos: list
    revision: int


async def ready(db):
    """Whether migration 073 has run, once per session."""
    if "baby_today_ready" not in db.info:
        db.info["baby_today_ready"] = bool(await db.scalar(text("""SELECT EXISTS(SELECT 1 FROM information_schema.columns
            WHERE table_schema='public' AND table_name='baby_children' AND column_name='today_revision')""")))
    return db.info["baby_today_ready"]


async def shared(db, access):
    """Whether Today is each baby's, shared by its parents: with the family flag on and 073 run."""
    return getattr(access, "enabled", False) and await ready(db)


def is_parent(access, row):
    """Whether this reader is a parent of the space the baby is in, which is who shares its Today."""
    if not getattr(access, "enabled", False):
        return False
    try:
        return access.grant(row, kinds=False).role == "parent"
    except HTTPException:
        return False


def as_uuids(ids):
    result = []
    for value in ids:
        try:
            result.append(UUID(str(value)))
        except ValueError:
            continue
    return result


def usable_query(wanted):
    """Joined query for ready images on live non-labor entries never linked to a labor entry."""
    return (
        select(
            BabyAttachment.id,
            BabyAttachment.space_id,
            BabyAttachment.generation,
            BabyAttachment.created_at,
            BabyRecord.child_id,
        )
        .join(
            BabyRecord,
            (BabyRecord.space_id == BabyAttachment.space_id)
            & (BabyRecord.generation == BabyAttachment.generation)
            & BabyRecord.deleted_at.is_(None)
            & ~labor_record_condition(BabyRecord)
            & BabyRecord.data["private_recovery"].astext.is_distinct_from("true")
            & BabyRecord.data["attachment_ids"].contains(
                func.jsonb_build_array(cast(BabyAttachment.id, String))
            ),
        )
        .where(
            BabyAttachment.id == any_(cast(list(wanted), ARRAY(PGUUID))),
            BabyAttachment.state == "ready",
            BabyAttachment.mime_type.startswith("image/"),
            ~labor_linked_attachment(BabyAttachment),
            ~on_a_feed(BabyAttachment),
        )
    )


def on_a_feed(attachment):
    """A bottle's photos are the parents' (#1242), so one is never on Today, whatever other entry also holds it."""
    feed = aliased(BabyRecord)
    return (
        select(feed.id)
        .where(
            same_attachment_scope(attachment, feed),
            feed.kind == "feeding",
            feed.deleted_at.is_(None),
            feed.data["attachment_ids"].contains(func.jsonb_build_array(cast(attachment.id, String))),
        )
        .correlate(attachment)
        .exists()
    )


async def usable(db, ids):
    """Of these ids, the ready images on a live non-labor entry in their own space (never linked to a labor entry):
    each with its space, when it was added, and the babies those entries are for (None for an entry on no baby)."""
    if not (wanted := as_uuids(ids)):
        return {}
    rows = await db.execute(usable_query(wanted))
    found = {}
    for row in rows:
        found.setdefault(str(row.id), (row, set()))[1].add(row.child_id)
    return found


def fits(child, found, identifier):
    """Whether this photo can be on this baby's Today: in the baby's own space, on an entry for it or for no baby."""
    row, babies = found.get(identifier, (None, ()))
    return (row is not None and row.space_id == child.space_id and row.generation == child.generation
            and bool({child.id, None} & babies))


def own_list(profile):
    """A person's own list as stored, read loosely: one entry that doesn't read is skipped, never the read itself."""
    photos = (profile or {}).get("today_photos")
    result = []
    for photo in photos if isinstance(photos, list) else []:
        try:
            result.append(TodayPhoto.model_validate(photo))
        except ValidationError:
            continue
    return result


async def own_picks(db, children):
    """Each baby's photos from every one of its parents' own lists, from before Today was shared: the one-time merge."""
    spaces = {child.space_id for child in children}
    if not spaces:
        return {}
    rows = (await db.execute(select(BabySpaceMember.space_id, BabyMembership.profile)
        .join(BabyMembership, BabyMembership.app_user_id == BabySpaceMember.app_user_id)
        .where(BabySpaceMember.space_id.in_(spaces), BabySpaceMember.role == "parent",
               BabySpaceMember.status == "active"))).all()
    picks = {}
    for child in children:
        ids = [photo.id for space, profile in rows if space == child.space_id
               for photo in own_list(profile) if str(photo.child).lower() == str(child.id)]
        picks[child.id] = list(dict.fromkeys(ids))
    return picks


async def stored(db, children):
    rows = await db.execute(select(LISTS).where(LISTS.c.id.in_([child.id for child in children])))
    return {row.id: Today(row.today_photos if isinstance(row.today_photos, list) else [], row.today_revision)
            for row in rows}


async def today_lists(db, access, children):
    """What each baby's Today shows, for the babies this reader is a parent of: its list less any photo that's left. A
    baby not given a list yet shows its parents' own picks merged, newest first, as the first change will keep them.
    None while Today isn't shared."""
    if not await shared(db, access):
        return None
    mine = [child for child in children if is_parent(access, child)]
    if not mine:
        return {}
    lists = await stored(db, mine)
    picks = await own_picks(db, [child for child in mine if not lists[child.id].revision])
    candidates = {child.id: lists[child.id].photos if lists[child.id].revision else picks[child.id] for child in mine}
    found = await usable(db, {identifier for ids in candidates.values() for identifier in ids})
    result = {}
    for child in mine:
        ids = [identifier for identifier in candidates[child.id] if fits(child, found, identifier)]
        if not lists[child.id].revision:
            ids.sort(key=lambda identifier: (found[identifier][0].created_at, identifier), reverse=True)
        result[child.id] = Today(ids, lists[child.id].revision)
    return result


async def keep(db, access, child, photos, current):
    """Stores `photos` as this baby's list, if that's a change or it has none yet."""
    if current.revision and photos == current.photos:
        return current
    # A list can grow and shrink between reads. Record actual overflow at
    # write time for both parents, under the same user and space locks.
    if len(photos) > LEGACY_TODAY_PHOTOS:
        parents = select(BabySpaceMember.app_user_id).where(
            BabySpaceMember.space_id == child.space_id, BabySpaceMember.status == "active",
            BabySpaceMember.role == "parent")
        for parent in await db.scalars(select(BabyMembership).where(
                BabyMembership.app_user_id.in_(parents), BabyMembership.status == "active")):
            overflow = parent.profile.get("today_legacy_overflow") or {}
            if not overflow.get(str(child.id)):
                parent.profile = {**parent.profile, "today_legacy_overflow": {**overflow, str(child.id): True}}
    revision = current.revision + 1
    await db.execute(update(LISTS).where(LISTS.c.id == child.id).values(today_photos=photos, today_revision=revision))
    await touch(child, access.grant(child, kinds=False))
    return Today(photos, revision)


async def change_today(db, access, child, *, add=(), remove=(), after=None, before=None, before_fallback=(), refuse_hidden=True):
    """Takes `remove` off and puts `add` first, in its order, so two parents changing it at once keep each other's
    changes. Every caller is a write, which holds the locks on the spaces it can reach (access_for) until commit, so a
    second change to this baby's list waits and starts from this one's. A photo the other parent can't see is refused,
    or for an older build left out quietly."""
    current = (await today_lists(db, access, [child]))[child.id]
    # An empty retry refresh reads the visible list. Persisting it here
    # would forget temporarily trashed photos and advance the revision.
    if not add and not remove:
        return current
    gone = set(remove)
    kept = [identifier for identifier in current.photos if identifier not in gone]
    existing = set(kept)
    fresh = [identifier for identifier in dict.fromkeys(add) if identifier not in existing]
    if fresh:
        found = await usable(db, fresh)
        allowed = [identifier for identifier in fresh if fits(child, found, identifier)]
        if refuse_hidden and len(allowed) != len(fresh):
            # Never disclose why a file in another space was refused.
            here = replace(access, spaces=(access.grant(child, kinds=False),))
            if await labor_linked_ids(db, here, child.generation, fresh):
                raise HTTPException(422, LABOR_PHOTO)
            raise HTTPException(422, NOT_SHARED)
        fresh = allowed
    # Resume a paused pick beside its previous batch without re-adding a
    # photo removed by another parent. Older clients still prepend.
    # Choose under the same lock as the write, using only visible choices.
    if before is not None and before not in existing:
        before = next((key for key in before_fallback if key in existing), None)
    if after in existing:
        offset = kept.index(after) + 1
    elif before in existing:
        offset = kept.index(before)
    else:
        offset = len(kept) if after else 0
    photos = kept[:offset] + fresh + kept[offset:]
    return await keep(db, access, child, photos, (await stored(db, [child]))[child.id])


async def her_babies(db, access, *, lock=False):
    query = select(BabyChild).where(access.condition(BabyChild), BabyChild.deleted_at.is_(None))
    rows = await db.scalars(query.order_by(BabyChild.id).with_for_update() if lock else query)
    return sorted((row for row in rows if is_parent(access, row)), key=lambda row: row.name)


def mirrored(children, lists):
    """Her babies' lists as builds 61 to 76 read `profile.today_photos`: one list, at most 12 across every baby. What's
    past it never counts as an implicit removal when a different phone refreshes the profile."""
    return [{"id": identifier, "child": str(child.id)} for child in children
            for identifier in (lists[child.id].photos if child.id in lists else [])][:LEGACY_TODAY_PHOTOS]


def seen_lists(profile):
    """`today_seen`, read loosely, with the copy she holds now, which is all a profile saved before it has."""
    stored_seen = (profile or {}).get("today_seen")
    result = {child: [i for i in ids if isinstance(i, str)] for child, ids in stored_seen.items()
              if isinstance(ids, list)} if isinstance(stored_seen, dict) else {}
    for child, ids in grouped(own_list(profile)).items():
        result[child] = list(dict.fromkeys([*ids, *result.get(child, [])]))
    return result


async def mirror_into(db, access, member, children):
    """Gives each of her babies without a list one, and keeps what an older build is about to read as hers. Returns
    each baby's list, or None while Today isn't shared."""
    lists = await today_lists(db, access, children)
    if lists is None:
        return None
    current = await stored(db, [child for child in children if not lists[child.id].revision])
    for child in children:
        if not lists[child.id].revision:
            lists[child.id] = await keep(db, access, child, lists[child.id].photos, current[child.id])
    photos = mirrored(children, lists)
    # Legacy writes have no device ID or revision. A different phone may have
    # seen even an empty window, so omissions can no longer imply removal.
    overflow = dict(member.profile.get("today_legacy_overflow") or {})
    visible = grouped(own_list({"today_photos": photos}))
    for child in children:
        key = str(child.id)
        if len(lists[child.id].photos) > len(visible.get(key, [])):
            overflow[key] = True
    seen = seen_lists(member.profile)
    for photo in photos:
        seen[photo["child"]] = list(dict.fromkeys([photo["id"], *seen.get(photo["child"], [])]))
    # Never cut to a size, which would let a stale phone put back the oldest: only a file that's gone for good, which
    # can't go on Today again, is let go.
    there = {str(identifier) for identifier in await db.scalars(select(BabyAttachment.id).where(
        BabyAttachment.id == any_(cast(as_uuids({identifier for ids in seen.values() for identifier in ids}), ARRAY(PGUUID)))))}
    seen = {child: kept for child, ids in seen.items() if (kept := [i for i in ids if i in there])}
    member.profile = {**member.profile, "today_photos": photos, "today_seen": seen, "today_legacy_overflow": overflow}
    return lists


def grouped(photos):
    result = {}
    for photo in photos:
        result.setdefault(photo.child, []).append(photo.id)
    return result


def by_baby(groups):
    """Each baby's ids under its id as the API writes it (lowercase). Two spellings of one baby are one baby, its ids in
    the order sent; a key that isn't a baby's id is left out."""
    result = {}
    for key, ids in groups.items():
        try:
            key = str(UUID(str(key)))
        except ValueError:
            continue
        result[key] = list(dict.fromkeys([*result.get(key, []), *ids]))
    return result


async def older_save(db, access, member, body):
    """A save of `profile.today_photos` from builds 61 to 76, as a change to each baby's shared list: what it added
    since it last read the list goes on, and what it took off comes off. The whole list from builds before #1021 counts
    a baby it leaves out as cleared, as it always did. A baby she isn't a parent of is left alone, and so is a photo
    one of her phones was sent on the list before (`today_seen`), which another took off since."""
    held, seen = by_baby(grouped(own_list(member.profile))), by_baby(seen_lists(member.profile))
    if body.today_photos_by_child is not None:
        sent = by_baby(body.today_photos_by_child)
    else:
        sent = by_baby(grouped(body.today_photos or []))
        for child in held:
            sent.setdefault(child, [])
    # A modern edit can overflow the legacy window between mirrors. GET
    # bootstrap never persists a mirror. Check the live window under the same
    # space locks as the save, across all babies sharing the 12 slots.
    children = await her_babies(db, access, lock=True)
    lists = await today_lists(db, access, children)
    visible = grouped(own_list({"today_photos": mirrored(children, lists)}))
    for child in children:
        if str(child.id) not in sent:
            continue
        had, ids = held.get(str(child.id), []), sent[str(child.id)]
        overflowed = ((member.profile.get("today_legacy_overflow") or {}).get(str(child.id))
                      or len(lists[child.id].photos) > len(visible.get(str(child.id), [])))
        removed = [i for i in had if i not in ids]
        if overflowed and removed:
            raise HTTPException(409, "Update Håfa Baby to change these Today photos. Your choices haven’t changed.")
        await change_today(db, access, child, add=[i for i in ids if i not in seen.get(str(child.id), [])],
                           remove=removed, refuse_hidden=False)


async def carried(db, access, children, before, file_map):
    """After Create family moves her babies: each list keeps the photos that went with it, under the ids they have now
    (a file on an entry that stayed is copied for the one that went). One that stayed Just me is dropped, so it can't
    come back if that entry is shared later."""
    if before is None:
        return
    current = await stored(db, children)
    ids = {child.id: [file_map.get(i, i) for i in before[child.id].photos] for child in children if child.id in before}
    found = await usable(db, {identifier for photos in ids.values() for identifier in photos})
    for child in children:
        if child.id in ids:
            await keep(db, access, child, [i for i in ids[child.id] if fits(child, found, i)], current[child.id])


def without_space(profile, babies):
    """Her profile's Today copies without these babies, whose lists she can no longer read."""
    babies = {str(identifier).lower() for identifier in babies}
    photos, seen = (profile or {}).get("today_photos"), (profile or {}).get("today_seen")
    result = dict(profile or {})
    if isinstance(photos, list):
        result["today_photos"] = [photo for photo in photos if not (isinstance(photo, dict) and str(photo.get("child")).lower() in babies)]
    if isinstance(safe := result.get("today_legacy_overflow"), dict):
        result["today_legacy_overflow"] = {child: ids for child, ids in safe.items() if str(child).lower() not in babies}
    if isinstance(receipts := result.get("today_auto_added"), dict):
        result["today_auto_added"] = {key: ids for key, ids in receipts.items() if key.lower() not in babies}
    if isinstance(seen, dict):
        result["today_seen"] = {child: ids for child, ids in seen.items() if str(child).lower() not in babies}
    return result


class TodayPhotosChange(DomainModel):
    after: TodayPhotoKey | None = None
    before: TodayPhotoKey | None = None
    automatic: list[TodayPhotoKey] = Field(default_factory=list, max_length=TODAY_CHANGE_SIZE)
    before_fallback: list[TodayPhotoKey] = Field(default_factory=list, max_length=TODAY_CHANGE_SIZE)
    add: list[TodayPhotoKey] = Field(default_factory=list, max_length=TODAY_CHANGE_SIZE)
    remove: list[TodayPhotoKey] = Field(default_factory=list, max_length=TODAY_CHANGE_SIZE)


@router.post("/children/{identifier}/today-photos")
async def change_today_photos(identifier: UUID, body: TodayPhotosChange, user: User, db: Database,
                              generation: Generation, access: Access = None):
    """Adds or removes photos on one baby's Today for every parent: only those named change, so two parents saving at
    once both keep what they did. Sending it again changes nothing more."""
    from app.domains.baby.router import child_response

    if not access.enabled or access.client != "3" or not await ready(db):
        raise HTTPException(404, "Not found")
    access.check_generation(generation)
    child = await owned(db, BabyChild, access, generation, identifier)
    if not is_parent(access, child):
        raise HTTPException(403, "Only a parent can change Today’s photos")
    if set(body.add).intersection(body.remove):
        raise HTTPException(422, "A photo cannot be added and removed together")
    # A lost reply can leave only part of an atomic addition visible after
    # another parent removes photos. Remember automatic additions under the
    # writer's existing lock. Explicit picks always bypass these receipts.
    if not set(body.automatic).issubset(body.add):
        raise HTTPException(422, "Automatic additions must be in the selection")
    receipts = access.member.profile.get("today_auto_added") or {}
    previous = receipts.get(str(child.id), [])
    seen = set(previous)
    keys = {photo: sha256(f"{child.space_id}:{child.generation}:{photo}".encode()).hexdigest()[:32]
            for photo in body.automatic}
    add = [photo for photo in body.add if keys.get(photo) not in seen]
    today = await change_today(db, access, child, add=add, remove=body.remove, after=body.after,
                               before=body.before, before_fallback=body.before_fallback)
    if keys:
        # Bound the private retry history per baby. Never serialize it to clients.
        retained = list(dict.fromkeys([*previous, *keys.values()]))[-4096:]
        access.member.profile = {**access.member.profile, "today_auto_added": {**receipts, str(child.id): retained}}
    await db.commit()
    return child_response(child, access, {child.id: today})
