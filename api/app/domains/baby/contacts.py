"""Her doctor and where she plans to deliver, shared by the parents of a family.

Each parent's save stays in their own profile's `contacts`, stamped with `saved_at`. What a parent reads is, per contact,
the newest save among them and the parents they share an active family with. Nothing is moved between profiles and no
table changes, so an API rolled back to still reads every profile as it did. A caregiver adds nothing and reads only
their own. Saves from before the stamp rank below any stamped save, and among themselves by when that profile last changed.
"""
from datetime import datetime

from sqlalchemy import select

from app.domains.baby.access import family_enabled
from app.domains.baby.models import BabyMembership, BabySpace, BabySpaceMember
from app.domains.baby.schemas import contact_fields

KEYS = ("doctor", "delivery")
FIELDS = ("name", "phone", "after_hours_phone")


def shown(contact):
    """The parts a phone shows, or None for a contact someone cleared."""
    return contact_fields({key: (contact or {}).get(key) for key in FIELDS})


def own_contacts(member):
    """What this person saved themselves, for their export."""
    return {key: fields for key, contact in (member.profile.get("contacts") or {}).items()
            if key in KEYS and isinstance(contact, dict) and (fields := shown(contact))}


async def partners(db, actor):
    """The other parents of every active family this person is a parent in."""
    if not family_enabled():
        return []
    families = (select(BabySpaceMember.space_id).join(BabySpace, BabySpace.id == BabySpaceMember.space_id)
                .where(BabySpaceMember.app_user_id == actor, BabySpaceMember.role == "parent",
                       BabySpaceMember.status == "active", BabySpace.kind == "family", BabySpace.status == "active"))
    people = select(BabySpaceMember.app_user_id).where(
        BabySpaceMember.space_id.in_(families), BabySpaceMember.role == "parent",
        BabySpaceMember.status == "active", BabySpaceMember.app_user_id != actor)
    return list(await db.scalars(select(BabyMembership).where(
        BabyMembership.app_user_id.in_(people), BabyMembership.status == "active")))


def rank(contact, member):
    stamp = contact.get("saved_at")
    try:
        return (True, datetime.fromisoformat(stamp), member.app_user_id)
    except (TypeError, ValueError):
        return (False, member.updated_at, member.app_user_id)


async def care_contacts(db, member, shared=None):
    """The contacts a parent sees, newest save first. `shared` is `partners(...)` when the caller already has it."""
    saves = {}
    for person in [member, *(await partners(db, member.app_user_id) if shared is None else shared)]:
        for key, contact in (person.profile.get("contacts") or {}).items():
            if key in KEYS and isinstance(contact, dict):
                saves.setdefault(key, []).append((rank(contact, person), contact))
    return {key: fields for key, found in saves.items() if (fields := shown(max(found, key=lambda save: save[0])[1]))}


def updated_contact(current, sent):
    """Name and office number change together, as every build sends both. The after-hours number changes only when
    it's sent, so an older build editing the name keeps the one a newer build saved. Both boxes empty clears it all."""
    fields = contact_fields(sent)
    if fields is None or "after_hours_phone" in sent:
        return fields
    return contact_fields({**fields, "after_hours_phone": (current or {}).get("after_hours_phone")})
