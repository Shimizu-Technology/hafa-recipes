"""Doctor and delivery contacts: a family's, kept once on its space, or her own while she isn't a parent in a family.

An active parent of an active family (`ACTIVE_PARENT`) reads and writes only the family's record (`baby_spaces.contacts`,
migration 069), under its row lock and against `contacts_epoch` and `contacts_revision`. Nobody else reads it: a
caregiver, someone who left or erased their Baby data, or anyone while the family flag is off or 069 hasn't run has only
their own, in their profile, as before #875. A newer build's save never writes a profile, so no copy outlives someone's
place in the family. Who's an active parent is checked in the statement that reads the contacts (`FAMILY`), so a leave
or erase can't land between the check and the read.

The family record gets a random `contacts_epoch` with its first write and keeps it. A 069 revert drops it with the
revision, so after 069 runs again a revision that repeats one from before can't be mistaken for it: a save names both.

Until a family's record is first saved (revision 0) it shows its parents' own saves: each contact from the parent whose
profile changed last, then the lowest user id. That can change before anyone saves, so a save at revision 0 also names
the seed it was shown (`seed`). The first save writes that seed along with its change, once.

Builds before #875 show and send back the person's own profile copy. What they changed is what differs from it.
"""
import hashlib
import json
from dataclasses import dataclass
from uuid import UUID, uuid4

from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

from app.domains.baby.access import family_enabled
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyMembership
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
    epoch: UUID | None = None

    def state(self):
        """What a phone needs to save against this: whose record it is, its epoch and the revision it read, and before
        the first save, which seed it was shown. Her own record has no epoch."""
        return {"space_id": str(self.space_id) if self.space_id else None, "epoch": str(self.epoch) if self.epoch else None,
                "revision": self.revision, "shared": self.space_id is not None, **({} if self.revision else {"seed": self.seed()})}

    def seed(self):
        return hashlib.sha256(json.dumps(self.contacts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:32]

    def body(self):
        return {**self.state(), "contacts": self.contacts}


async def family_ready(db):
    """Whether migration 069 has run. Until it has, everyone keeps their own."""
    return await db.scalar(text("""SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='baby_spaces' AND column_name='contacts_epoch')"""))


def active_parent(place, person):
    """Active parents of active families, the only people a family's contacts are read by, written by or seeded from:
    their Baby data isn't erased (an older build's erase keeps the family place), their place is a parent's and active,
    and so is the family (`s`)."""
    return (f"{person}.status = 'active' AND {place}.role = 'parent' AND {place}.status = 'active'"
            " AND s.kind = 'family' AND s.status = 'active'")


# The family this person is an active parent of (one at most), its record, and until its first save (revision 0) each
# active parent's own contacts to seed it from: whoever changed their profile last first, then the lowest user id.
FAMILY = f"""SELECT s.id, s.contacts, s.contacts_revision, s.contacts_epoch,
    CASE WHEN s.contacts_revision = 0 THEN (
        SELECT coalesce(jsonb_agg(p.profile -> 'contacts' ORDER BY p.updated_at DESC, p.app_user_id), '[]'::jsonb)
        FROM baby_space_members pm JOIN baby_memberships p ON p.app_user_id = pm.app_user_id
        WHERE pm.space_id = s.id AND {active_parent("pm", "p")}) END AS seeds
    FROM baby_spaces s
    JOIN baby_space_members m ON m.space_id = s.id
    JOIN baby_memberships bm ON bm.app_user_id = m.app_user_id
    WHERE m.app_user_id = :user AND {active_parent("m", "bm")}
    ORDER BY s.id LIMIT 1"""


def seeded(seeds):
    seed = {}
    for contacts in seeds or ():
        for key, fields in shown_all(contacts).items():
            seed.setdefault(key, fields)
    return seed


async def contacts_for(db, member, *, lock=False):
    """The contacts this person reads, and the record a save of theirs goes to. `lock` holds that record until commit.

    A write has already locked this person and their families (access_for), which a leave or erase locks first too, so
    under `lock` the check below is made again after anything that could change it."""
    if family_enabled() and await family_ready(db):
        row = (await db.execute(text(FAMILY + (" FOR UPDATE OF s" if lock else "")), {"user": member.app_user_id})).first()
        if row:
            return Contacts(row.id, row.contacts_revision,
                            shown_all(row.contacts) if row.contacts_revision else seeded(row.seeds), row.contacts_epoch)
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
    """Under contacts_for's lock. A family record's first write, from either build, gives it its epoch."""
    revision, epoch = current.revision + 1, current.epoch
    if current.space_id:
        epoch = epoch or uuid4()
        await db.execute(text("""UPDATE baby_spaces SET contacts = :contacts, contacts_revision = :revision,
            contacts_epoch = :epoch WHERE id = :id""").bindparams(bindparam("contacts", type_=JSONB)),
                         {"contacts": contacts, "revision": revision, "epoch": epoch, "id": current.space_id})
    else:
        member.profile = {**member.profile, "contacts": contacts, "contacts_revision": revision}
        member.updated_at = now()
    return Contacts(current.space_id, revision, contacts, epoch)
