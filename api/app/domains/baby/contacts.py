"""Doctor and delivery contacts: a family's, kept once on its space, or her own while she isn't a parent in a family.

An active parent of an active family (`active_parents`) reads and writes only the family's record (`baby_spaces.contacts`,
migration 069), under its row lock and against `contacts_revision`. Nobody else reads it: a caregiver, someone who left
or erased their Baby data, or anyone while the family flag is off or 069 hasn't run has only their own, in their
profile, as before #875. A newer build's save never writes a profile, so no copy outlives someone's place in the family.

Until a family's record is first saved (revision 0) it shows its parents' own saves: each contact from the parent whose
profile changed last, then the lowest user id. That can change before anyone saves, so a save at revision 0 also names
the seed it was shown (`seed`). The first save writes that seed along with its change, once.

Builds before #875 show and send back the person's own profile copy. What they changed is what differs from it.
"""
import hashlib
import json
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import bindparam, select, text
from sqlalchemy.dialects.postgresql import JSONB

from app.domains.baby.access import family_enabled
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyMembership, BabySpace, BabySpaceMember
from app.domains.baby.schemas import contact_fields

KEYS = ("doctor", "delivery")
FIELDS = ("name", "phone", "after_hours_phone")


def shown(contact):
    """The parts a phone shows, or None if there's nothing left of it."""
    return contact_fields({key: (contact or {}).get(key) for key in FIELDS})


def shown_all(contacts):
    return {key: fields for key in KEYS
            if isinstance((contacts or {}).get(key), dict) and (fields := shown(contacts[key]))}


@dataclass
class Contacts:
    space_id: UUID | None
    revision: int
    contacts: dict

    def state(self):
        """What a phone needs to save against this: whose record it is and the revision it read, and before the first
        save, which seed it was shown."""
        return {"space_id": str(self.space_id) if self.space_id else None, "revision": self.revision,
                "shared": self.space_id is not None, **({} if self.revision else {"seed": self.seed()})}

    def seed(self):
        return hashlib.sha256(json.dumps(self.contacts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:32]

    def body(self):
        return {**self.state(), "contacts": self.contacts}


async def family_ready(db):
    """Whether migration 069 has run. Until it has, everyone keeps their own."""
    return await db.scalar(text("""SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='baby_spaces' AND column_name='contacts_revision')"""))


def active_parents(*columns):
    """Active parents of active families, the only people a family's contacts are read by, written by or seeded from:
    their Baby data isn't erased (an older build's erase keeps the family place), their place is a parent's and active,
    and so is the family."""
    return (select(*columns).select_from(BabySpaceMember)
            .join(BabyMembership, BabyMembership.app_user_id == BabySpaceMember.app_user_id)
            .join(BabySpace, BabySpace.id == BabySpaceMember.space_id)
            .where(BabyMembership.status == "active", BabySpaceMember.role == "parent", BabySpaceMember.status == "active",
                   BabySpace.kind == "family", BabySpace.status == "active"))


async def family_of(db, actor):
    """The family this person is an active parent of. Someone is in one family at most."""
    if not family_enabled() or not await family_ready(db):
        return None
    return await db.scalar(active_parents(BabySpaceMember.space_id).where(BabySpaceMember.app_user_id == actor).limit(1))


async def seeded(db, space_id):
    parents = await db.scalars(active_parents(BabyMembership).where(BabySpaceMember.space_id == space_id)
                               .order_by(BabyMembership.updated_at.desc(), BabyMembership.app_user_id))
    seed = {}
    for parent in parents:
        for key, fields in shown_all(parent.profile.get("contacts")).items():
            seed.setdefault(key, fields)
    return seed


async def contacts_for(db, member, *, lock=False):
    """The contacts this person reads, and the record a save of theirs goes to. `lock` holds that record until commit."""
    if space_id := await family_of(db, member.app_user_id):
        row = (await db.execute(text("SELECT contacts, contacts_revision FROM baby_spaces WHERE id = :id"
                                     + (" FOR UPDATE" if lock else "")), {"id": space_id})).one()
        return Contacts(space_id, row.contacts_revision,
                        shown_all(row.contacts) if row.contacts_revision else await seeded(db, space_id))
    if lock:
        member = await db.get(BabyMembership, member.app_user_id, with_for_update=True, populate_existing=True)
    return own(member)


def own(member):
    """Her own, in her profile: her record while she isn't a family's parent, and what a build before #875 shows."""
    return Contacts(None, member.profile.get("contacts_revision", 0), shown_all(member.profile.get("contacts")))


def legacy_changes(base, body, keys):
    """A build before #875 sends each contact's name and office number back whole, as it last showed them, which is
    its owner's profile copy. Only what differs from that copy is a change; the rest it never touched, and sending it
    on would undo a newer phone's edit."""
    changes = {}
    for key in keys:
        contact, kept = getattr(body, key), base.get(key, {})
        sent = {field: getattr(contact, field) if contact else None for field in ("name", "phone")}
        if changed := {field: value for field, value in sent.items() if value != kept.get(field)}:
            changes[key] = changed
    return changes


def patched(contacts, changes):
    """`changes` maps a contact to None, which clears it, or to the fields to set, where None or blank clears one."""
    result = dict(contacts)
    for key, fields in changes.items():
        if merged := (None if fields is None else shown({**result.get(key, {}), **fields})):
            result[key] = merged
        else:
            result.pop(key, None)
    return result


async def save(db, member, current, contacts):
    revision = current.revision + 1
    if current.space_id:
        await db.execute(text("UPDATE baby_spaces SET contacts = :contacts, contacts_revision = :revision WHERE id = :id")
                         .bindparams(bindparam("contacts", type_=JSONB)),
                         {"contacts": contacts, "revision": revision, "id": current.space_id})
    else:
        member.profile = {**member.profile, "contacts": contacts, "contacts_revision": revision}
        member.updated_at = now()
    return Contacts(current.space_id, revision, contacts)
