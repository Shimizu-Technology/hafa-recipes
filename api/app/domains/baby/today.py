"""Today's photos: one list per baby, shared by the parents who can see that baby (Leon, Dec 11).

The list is kept with the baby, in `details` under TODAY_KEYS, so it goes where the baby goes and reaches the other
parent's phone through /changes like any change to the baby. It's ids only, newest first, at most 12 per baby. Changing
it never bumps the baby's `revision`, so it can't turn an edit of the baby's profile into a conflict; `today_revision`
orders the list's own changes instead.

A photo is on a baby's Today only while every parent of that baby can see it: a ready file on a live entry in the baby's
own space. One moved to Just me, deleted or taken off its entry stops showing and counting at once, and the next change
drops it. A baby in her personal space, before there's a family or because the baby is only hers, has a list only she
sees. Caregivers never get it: not on the baby, not in the profile, and they can't change it.

Builds 61 to 76 keep reading and saving `profile.today_photos`. That field now carries the shared lists of the babies
she parents, and the copy last sent to her is stored as hers, so a save from one of those builds is merged against what
it last read: it adds what it added and removes what it removed, and nothing the other parent did since is undone.
"""

from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import Field, ValidationError
from sqlalchemy import String, cast, func, select

from app.domains.baby.access import touch
from app.domains.baby.dependencies import Access, Database, Generation, User
from app.domains.baby.lifecycle import owned
from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpaceMember,
)
from app.domains.baby.schemas import MAX_TODAY_PHOTOS, DomainModel, TodayPhoto, TodayPhotoKey
from app.domains.baby.security import BabyRoute

router = APIRouter(tags=["baby"], route_class=BabyRoute)
TODAY_KEYS = ("today_photos", "today_revision")
# The app's own words for these refusals (today-photos.ts), which it shows for them.
TODAY_FULL = f"Today shows up to {MAX_TODAY_PHOTOS} photos. Take one off in Photos for Today first"
NOT_SHARED = "Just me photos can’t go on Today. Share the moment with the family first"


def without_today(details):
    return {key: value for key, value in (details or {}).items() if key not in TODAY_KEYS}


def seeded(child):
    return "today_revision" in (child.details or {})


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


async def usable(db, ids):
    """Of these ids, the ready files on a live entry in their own space, with that space and when each was added."""
    if not (wanted := as_uuids(ids)):
        return {}
    on_entry = select(BabyRecord.id).where(
        BabyRecord.space_id == BabyAttachment.space_id, BabyRecord.generation == BabyAttachment.generation,
        BabyRecord.deleted_at.is_(None),
        BabyRecord.data["attachment_ids"].contains(func.jsonb_build_array(cast(BabyAttachment.id, String))),
    ).exists()
    rows = await db.execute(select(BabyAttachment.id, BabyAttachment.space_id, BabyAttachment.generation,
                                   BabyAttachment.created_at)
                            .where(BabyAttachment.id.in_(wanted), BabyAttachment.state == "ready", on_entry))
    return {str(row.id): row for row in rows}


def fits(child, found, identifier):
    row = found.get(identifier)
    return row is not None and row.space_id == child.space_id and row.generation == child.generation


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
               for photo in own_list(profile) if photo.child == str(child.id)]
        picks[child.id] = list(dict.fromkeys(ids))
    return picks


async def today_lists(db, access, children):
    """What each baby's Today shows, for the babies this reader is a parent of: its list less any photo that's left. A
    baby not given a list yet shows its parents' own picks merged, newest first, as the first change will keep them."""
    mine = [child for child in children if is_parent(access, child)]
    picks = await own_picks(db, [child for child in mine if not seeded(child)])
    candidates = {child.id: child.details["today_photos"] if seeded(child) else picks[child.id] for child in mine}
    found = await usable(db, {identifier for ids in candidates.values() for identifier in ids})
    lists = {}
    for child in mine:
        ids = [identifier for identifier in candidates[child.id] if fits(child, found, identifier)]
        if not seeded(child):
            ids.sort(key=lambda identifier: found[identifier].created_at, reverse=True)
        lists[child.id] = ids[:MAX_TODAY_PHOTOS]
    return lists


async def change_today(db, access, child, *, add=(), remove=(), refuse_hidden=True):
    """Takes `remove` off and puts `add` first, in its order, so two parents changing it at once keep each other's
    changes. A photo the other parent can't see is refused, or for an older build left out quietly. All or nothing: if
    it leaves more than fit, nothing changes. The caller holds the baby's row lock."""
    shown = (await today_lists(db, access, [child]))[child.id]
    gone = set(remove)
    kept = [identifier for identifier in shown if identifier not in gone]
    fresh = [identifier for identifier in dict.fromkeys(add) if identifier not in kept]
    if fresh:
        found = await usable(db, fresh)
        allowed = [identifier for identifier in fresh if fits(child, found, identifier)]
        if refuse_hidden and len(allowed) != len(fresh):
            raise HTTPException(422, NOT_SHARED)
        fresh = allowed
    photos = fresh + kept
    if len(photos) > MAX_TODAY_PHOTOS:
        raise HTTPException(422, TODAY_FULL)
    if not seeded(child) or photos != child.details["today_photos"]:
        child.details = {**child.details, "today_photos": photos,
                         "today_revision": (child.details or {}).get("today_revision", 0) + 1}
        await touch(child, access.grant(child, kinds=False))
    return photos


async def her_babies(db, access, *, lock=False):
    query = select(BabyChild).where(access.condition(BabyChild), BabyChild.deleted_at.is_(None))
    rows = await db.scalars(query.order_by(BabyChild.id).with_for_update() if lock else query)
    return sorted((row for row in rows if is_parent(access, row)), key=lambda row: row.name)


def mirrored(children, lists):
    """Her babies' lists as builds 61 to 76 read `profile.today_photos`: one list, at most 12 across every baby."""
    return [{"id": identifier, "child": str(child.id)} for child in children for identifier in lists.get(child.id, [])
            ][:MAX_TODAY_PHOTOS]


async def mirror_into(db, access, member, children):
    """Gives each of her babies without a list one, and keeps what an older build is about to read as hers."""
    for child in children:
        if not seeded(child):
            await change_today(db, access, child)
    photos = mirrored(children, await today_lists(db, access, children))
    member.profile = {**member.profile, "today_photos": photos}
    return photos


def grouped(photos):
    result = {}
    for photo in photos:
        result.setdefault(photo.child, []).append(photo.id)
    return result


async def older_save(db, access, member, body):
    """A save of `profile.today_photos` from builds 61 to 76, as a change to each baby's shared list: what it added
    since it last read the list goes on, and what it took off comes off. The whole list from builds before #1021 counts
    a baby it leaves out as cleared, as it always did. A baby she isn't a parent of is left alone."""
    seen = grouped(own_list(member.profile))
    if body.today_photos_by_child is not None:
        sent = dict(body.today_photos_by_child)
    else:
        sent = grouped(body.today_photos or [])
        for child in seen:
            sent.setdefault(child, [])
    named = set(as_uuids(sent))
    for child in await her_babies(db, access, lock=True):
        if child.id not in named:
            continue
        had, ids = seen.get(str(child.id), []), sent[str(child.id)]
        await change_today(db, access, child, add=[i for i in ids if i not in had],
                           remove=[i for i in had if i not in ids], refuse_hidden=False)


class TodayPhotosChange(DomainModel):
    add: list[TodayPhotoKey] = Field(default_factory=list, max_length=MAX_TODAY_PHOTOS)
    remove: list[TodayPhotoKey] = Field(default_factory=list, max_length=MAX_TODAY_PHOTOS)


@router.post("/children/{identifier}/today-photos")
async def change_today_photos(identifier: UUID, body: TodayPhotosChange, user: User, db: Database,
                              generation: Generation, access: Access = None):
    """Adds or removes photos on one baby's Today for every parent: only those named change, so two parents saving at
    once both keep what they did. Sending it again changes nothing more."""
    from app.domains.baby.router import child_response

    if not access.enabled or access.client != "3":
        raise HTTPException(404, "Not found")
    access.check_generation(generation)
    child = await owned(db, BabyChild, access, generation, identifier)
    if not is_parent(access, child):
        raise HTTPException(403, "Only a parent can change Today’s photos")
    photos = await change_today(db, access, child, add=body.add, remove=body.remove)
    await db.commit()
    return child_response(child, access, {child.id: photos})

