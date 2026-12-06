"""Doctor and delivery contacts: a family's, kept once on its space, or her own while she isn't a parent in a family.

An active parent of an active family (`ACTIVE_PARENT`) reads and writes only the family's record (`baby_spaces.contacts`,
migration 069), under its row lock and against `contacts_epoch` and `contacts_revision`. Nobody else reads it: a
caregiver, someone who left or erased their Baby data, or anyone while the family flag is off or 069 hasn't run has only
their own, in their profile, as before #875. A newer build's save never writes a profile, so no copy outlives someone's
place in the family. Who's an active parent is checked in the statement that reads the contacts (`FAMILY`), so a leave
or erase can't land between the check and the read.

Every space has a random `contacts_epoch` from the moment 069 runs (its column default), and keeps it. A 069 revert
drops it with the revision, and running 069 again gives every space a new one, so a revision that repeats one from
before, revision 0 included, can't be mistaken for it: a save names both.

Until a family's record is first saved (revision 0) it shows its parents' own saves: each contact from the parent whose
profile changed last, then the lowest user id. That can change before anyone saves, so a save at revision 0 also names
the seed it was shown (`seed`). The first save writes that seed along with its change, once.

Builds before #875 show and send back the person's own profile copy. What they changed is what differs from it.

Since #905 a record can also hold the family's people to call (`people`: `entries`, in order, and the `call_sheet` ids the
contraction timer shows, in its order), kept under `contacts` beside the doctor and delivery so no migration is needed. A
record nobody has saved a list to shows one made from its doctor and delivery (`made`), and is stored as it was until a
newer build saves the list. Four entries can stand for those (`role`): the doctor's office and after-hours numbers, and
the delivery place's. Every build before #905 reads only the doctor and delivery, so a save of the list writes them from
the entries holding those roles, and one of theirs changes those entries (`placed`), never removing one.

A list holds at most 8 entries a person added (`MAX_PEOPLE`) and the 4 role entries: every write keeps to that, since a
newer build's save is checked (`relisted`) and an older build's, or a seed, can only add a role nobody holds.
"""
import hashlib
import json
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

from app.domains.baby.access import family_enabled
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyMembership
from app.domains.baby.schemas import MAX_PEOPLE, contact_fields

KEYS = ("doctor", "delivery")
FIELDS = ("name", "phone", "after_hours_phone")
PEOPLE = "people"
# Which entry each older field is read from: (contact, its office number's role, its after-hours one's), with the words a
# made entry starts with.
ROLES = (("doctor", "doctor", "doctor_after_hours"), ("delivery", "delivery", "delivery_after_hours"))
WHEN = {"doctor": "Office hours", "doctor_after_hours": "After hours or emergencies",
        "delivery": "Where you plan to deliver", "delivery_after_hours": "After hours"}


def shown(contact):
    """The parts a phone shows, or None if there's nothing left of it."""
    return contact_fields({key: (contact or {}).get(key) for key in FIELDS})


def shown_all(contacts):
    """The doctor and delivery, which is all a build before #905 reads."""
    return {key: fields for key in KEYS
            if isinstance((contacts or {}).get(key), dict) and (fields := shown(contacts[key]))}


def listed(contacts):
    """The list a newer build saved, or None if nobody has."""
    people = (contacts or {}).get(PEOPLE)
    if not isinstance(people, dict) or not isinstance(people.get("entries"), list):
        return None
    entries = [entry for entry in people["entries"] if isinstance(entry, dict) and entry.get("id")]
    ids = {entry["id"] for entry in entries}
    return {"entries": entries, "call_sheet": [one for one in people.get("call_sheet") or () if one in ids]}


def kept(contacts):
    """What a record holds: the doctor and delivery, and its list once one is saved."""
    people = listed(contacts)
    return {**shown_all(contacts), **({PEOPLE: people} if people is not None else {})}


def holding(entries, role):
    return next((entry for entry in entries if entry.get("role") == role), None)


def free_id(entries, role):
    """The role's own id, or if someone already has it, the same id marked legacy and numbered: never random, so every
    read of a seed (bootstrap's, and the save's under lock) hashes the same list."""
    taken, wanted = {entry["id"] for entry in entries}, role.replace("_", "-")
    if wanted not in taken:
        return wanted
    return next(one for n in range(1, len(taken) + 2) if (one := f"{wanted}-legacy" if n == 1 else f"{wanted}-legacy-{n}") not in taken)


def made(contacts):
    """The list a record shows before one is saved: its doctor's office and after-hours numbers, then where she plans
    to deliver and its after-hours number, each with a call button. The contraction timer starts with the doctor's,
    or the delivery's if there's no doctor."""
    entries = []
    for key, office, late in ROLES:
        contact = shown_all(contacts).get(key, {})
        if contact.get("phone") or (contact.get("name") and not contact.get("after_hours_phone")):
            entries.append(entry_for(entries, office, name=contact.get("name"), phone=contact.get("phone")))
        if contact.get("after_hours_phone"):
            entries.append(entry_for(entries, late, name=contact.get("name"), phone=contact["after_hours_phone"]))
    sheet = [entry["id"] for entry in entries if entry["role"].startswith("doctor")] or [entry["id"] for entry in entries]
    return {"entries": entries, "call_sheet": sheet}


def entry_for(entries, role, **fields):
    """A role entry, with a call button only if it has a number to call."""
    return {"id": free_id(entries, role), **{key: value for key, value in fields.items() if value},
            "note": WHEN[role], "call": bool(fields.get("phone")), "role": role}


def people_of(contacts):
    people = listed(contacts)
    return people if people is not None else made(contacts)


def older_fields(people):
    """The doctor and delivery a build before #905 shows, from the entries holding their roles. The name is the office
    entry's, even cleared; the after-hours entry's only stands in when there's no office entry at all."""
    result = {}
    for key, office, late in ROLES:
        o, a = holding(people["entries"], office), holding(people["entries"], late) or {}
        name = o.get("name") if o is not None else a.get("name")
        if fields := shown({"name": name, "phone": (o or {}).get("phone"), "after_hours_phone": a.get("phone")}):
            result[key] = fields
    return result


class Refused(ValueError):
    """A newer build's list that can't be saved as it is."""


DELIVERY_ROLES = {"delivery", "delivery_after_hours"}


def relisted(contacts, entries, call_sheet):
    """A newer build's list, sent whole. Roles stay with the entries that had them, so nobody sets one. Someone new
    needs a name or a number; one already there may have been emptied by an older build, and comes back as it is.
    Builds 52-54 omit `delivery`, so an omitted key carries over what was stored unless another entry is explicitly
    marked `delivery: True`; explicit `delivery: False` clears it."""
    current = people_of(contacts)["entries"]
    roles = {entry["id"]: entry["role"] for entry in current if entry.get("role")}
    stored_delivery = {entry["id"]: entry["delivery"] for entry in current if isinstance(entry.get("delivery"), bool)}
    if sum(entry["id"] not in roles for entry in entries) > MAX_PEOPLE:
        raise Refused(f"Up to {MAX_PEOPLE} people fit, besides the doctor and delivery numbers")
    if any(entry["id"] not in {one["id"] for one in current} and not (entry.get("name") or entry.get("phone")) for entry in entries):
        raise Refused("Each person needs a name or a number")
    explicit_true = [entry["id"] for entry in entries if entry.get("delivery") is True]
    if len(explicit_true) > 1:
        raise Refused("Choose only one place where you plan to deliver")
    merged_entries = []
    for entry in entries:
        entry_id = entry["id"]
        role = roles.get(entry_id)
        sent = entry.get("delivery")
        if sent is True:
            delivery = True
        elif sent is False:
            delivery = False if role in DELIVERY_ROLES else None
        elif explicit_true:
            # Another entry was explicitly marked: clear any carried-over marker on this entry.
            delivery = False if role in DELIVERY_ROLES else None
        else:
            carried = stored_delivery.get(entry_id)
            delivery = carried if (carried is True or (carried is False and role in DELIVERY_ROLES)) else None
        cleaned = {key: value for key, value in entry.items() if key != "delivery" and value not in (None, "")}
        cleaned["call"] = entry["call"]
        if delivery is not None:
            cleaned["delivery"] = delivery
        if role:
            cleaned["role"] = role
        merged_entries.append(cleaned)
    if sum(entry.get("delivery") is True for entry in merged_entries) > 1:
        raise Refused("Choose only one place where you plan to deliver")
    people = {"entries": merged_entries, "call_sheet": list(call_sheet)}
    return {**older_fields(people), PEOPLE: people}


def owned(people):
    """The contacts a list has an entry for, emptied or not: those are the list's, and nobody else's copy fills them."""
    return {key for key, office, late in ROLES if holding(people["entries"], office) or holding(people["entries"], late)}


def placed(people, before, after, cleared=()):
    """What an older build changed in the doctor or delivery (`before` to `after`), made in the entries holding those
    roles: a number in its own entry, and the name in the office one, or the after-hours one if there's no office entry,
    and in the after-hours one too while it had the same name. It only ever sets or clears those fields: an entry it
    empties keeps its id, note and place on the call sheet, and shows as text until it has a number again. It adds an
    entry only for a role nobody holds, so the list stays within its cap. A contact `cleared` whole (builds 50 and 51 send
    it as null) clears both its entries' names and numbers, keeping their ids, notes and places."""
    entries, sheet = [dict(entry) for entry in people["entries"]], list(people["call_sheet"])
    for key, office, late in ROLES:
        if key in cleared:
            for entry in filter(None, (holding(entries, office), holding(entries, late))):
                entry["name"] = entry["phone"] = None
            continue
        was, now = before.get(key, {}), after.get(key, {})
        for field, role in (("phone", office), ("after_hours_phone", late)):
            if was.get(field) != now.get(field):
                if entry := holding(entries, role):
                    entry["phone"] = now.get(field)
                elif now.get(field):
                    entries.append(entry_for(entries, role, name=now.get("name"), phone=now[field]))
        if was.get("name") != now.get("name"):
            first, other = holding(entries, office), holding(entries, late)
            if first is None and other is None and now.get("name"):
                entries.append(first := entry_for(entries, office, name=now["name"]))
            for entry in (first or other, other if first and other and other.get("name") == was.get("name") else None):
                if entry is not None:
                    entry["name"] = now.get("name")
    return {"entries": [{key: value for key, value in entry.items() if value is not None} for entry in entries], "call_sheet": sheet}


@dataclass
class Contacts:
    space_id: UUID | None
    revision: int
    contacts: dict
    epoch: UUID | None = None

    def state(self):
        """What a phone needs to save against this: whose record it is, its epoch and the revision it read, and before
        the first save, which seed it was shown. A family's record has its epoch from the start; her own has none."""
        return {"space_id": str(self.space_id) if self.space_id else None, "epoch": str(self.epoch) if self.epoch else None,
                "revision": self.revision, "shared": self.space_id is not None, **({} if self.revision else {"seed": self.seed()})}

    def seed(self):
        return hashlib.sha256(json.dumps(self.contacts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:32]

    @property
    def older(self):
        """The doctor and delivery, which is what builds before #905 read and send back."""
        return shown_all(self.contacts)

    def body(self):
        return {**self.state(), "contacts": self.older, PEOPLE: people_of(self.contacts)}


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
    """Each contact from the first parent who has it, and the list of the first who saved one. That list has the final
    say on the doctor or delivery it has an entry for, even an emptied one; the others only add one it has no entry for."""
    seed, people = {}, None
    for contacts in seeds or ():
        for key, fields in shown_all(contacts).items():
            seed.setdefault(key, fields)
        people = people or listed(contacts)
    if people is None:
        return seed
    mine = {key: fields for key, fields in seed.items() if key not in owned(people)}
    people = placed(people, older_fields(people), {**mine, **older_fields(people)})
    return {**older_fields(people), PEOPLE: people}


async def contacts_for(db, member, *, lock=False):
    """The contacts this person reads, and the record a save of theirs goes to. `lock` holds that record until commit.

    A write has already locked this person and their families (access_for), which a leave or erase locks first too, so
    under `lock` the check below is made again after anything that could change it."""
    if family_enabled() and await family_ready(db):
        row = (await db.execute(text(FAMILY + (" FOR UPDATE OF s" if lock else "")), {"user": member.app_user_id})).first()
        if row:
            return Contacts(row.id, row.contacts_revision,
                            kept(row.contacts) if row.contacts_revision else seeded(row.seeds), row.contacts_epoch)
    if lock:
        member = await db.get(BabyMembership, member.app_user_id, with_for_update=True, populate_existing=True)
    return own(member)


def own(member):
    """Her own, in her profile: her record while she isn't a family's parent, and what a build before #875 shows."""
    return Contacts(None, member.profile.get("contacts_revision", 0), kept(member.profile.get("contacts")))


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
    """`changes` maps a contact to None, which clears it, or to the fields to set, where None or blank clears one. On a
    record with a list, they're made in its entries, and the doctor and delivery read back from those."""
    before = shown_all(contacts)
    result = dict(before)
    for key, fields in changes.items():
        if merged := (None if fields is None else shown({**result.get(key, {}), **fields})):
            result[key] = merged
        else:
            result.pop(key, None)
    if (people := listed(contacts)) is None:
        return result
    people = placed(people, before, result, {key for key, fields in changes.items() if fields is None})
    return {**older_fields(people), PEOPLE: people}


async def save(db, member, current, contacts):
    """Under contacts_for's lock. A family record keeps its epoch."""
    revision = current.revision + 1
    if current.space_id:
        await db.execute(text("UPDATE baby_spaces SET contacts = :contacts, contacts_revision = :revision WHERE id = :id")
                         .bindparams(bindparam("contacts", type_=JSONB)),
                         {"contacts": contacts, "revision": revision, "id": current.space_id})
    else:
        member.profile = {**member.profile, "contacts": contacts, "contacts_revision": revision}
        member.updated_at = now()
    return Contacts(current.space_id, revision, contacts, current.epoch)
