"""The Birth day entries Ask may read: a parent's, about the child the question settled on, as the app shows them.

Shared steps sit on the child in the family's space, so each of its parents reads them. A check its author kept private
sits in their personal space with no child, joined only by ``labor_association``, so only their own Ask reaches it, and
through the same resolver the app's own reads use. A caregiver reads none, and neither does a question about no child.
Everything else keeps ``not_labor_condition``.
"""

import json
import re

from sqlalchemy import or_, select

from app.domains.baby.access import labor_record_condition
from app.domains.baby.labor_projection import resolve_labor_associations
from app.domains.baby.labor_storage import (
    LABOR_CAPABILITY_HEADER,
    LABOR_CAPABILITY_VERSION,
    BabyLaborAssociation,
    labor_storage_available,
)
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.queries import excluded_from_ask, is_labor_record, records_query
from app.domains.baby.schemas import PHONE_DASHES

# The resolver's own opt-in, which a phone sends as a header. It picks a representation and never grants access.
RESOLVE = {LABOR_CAPABILITY_HEADER: LABOR_CAPABILITY_VERSION}
TIMELINE_LIMIT = 60
# As ask_tools' other questions: only these words let a question reach the timeline, on both paths.
BIRTH_DAY_QUESTION = re.compile(
    r"\b(labou?r\w*|birth(?![ -]+(?:control|weight|length|date|certificate))|born|deliver\w*|check(?:ed|ing)?[ -]?in|admitted|"
    r"triage|epidural\w*|pitocin|oxytocin|induc(?:ed|tion|ing)|waters? (?:broke|break\w*)|cervi\w*|dilat\w*|effac\w*|"
    r"contraction\w*|c[ -]?section|ca?esarean|push(?:ed|ing)|placenta|stitches|recover\w*|discharged|sent (?:me |us )?home|"
    r"left home|(?:g[eo]t|arriv\w*|went|came|left) (?:(?:to|at|for|in|back) )*(?:the )?hospital)\b", re.I)
# Her weight at a check stays out, as a birth weight does: the dose floor can read pounds and ounces as an amount.
CHECK_FIELDS = ("dilation_cm", "dilation_to_cm", "effacement_pct", "station")
BIRTH_DAY_ENTRIES = (
    "Birth day entries are what a parent saved about labor, the birth and recovery. State a step and its time as saved, "
    "and cite it. If time_precision is approximate, say around that time; if occurred_at is null, say the time wasn't "
    "saved. Never state how much of a medicine was given. "
)
BIRTH_DAY_RULE = f"{BIRTH_DAY_ENTRIES}Never say what a check, sign or step means. "  # Old Ask, which only reads back.


def asks_about_birth_day(question):
    words = PHONE_DASHES.sub("-", (question or "").replace("\u2019", "'"))
    return bool(BIRTH_DAY_QUESTION.search(" ".join(words.split())))


def labor_details(row):
    """What a step saved beside its title and words, or nothing."""
    data = row.data
    found = {key: data[key] for key in ("water", "false_alarm", "sent_home") if data.get(key)}
    if isinstance(data.get("check"), dict):
        check = {key: data["check"][key] for key in CHECK_FIELDS if data["check"].get(key) is not None}
        found.update({"check": check} if check else {})
    return json.dumps(found, ensure_ascii=False) if found else ""


def parents(owner, row):
    """Whether this reader is a parent where the row is. With family spaces off, every row read is their own."""
    if not getattr(owner, "enabled", False):
        return True
    return any(grant.id == row.space_id and grant.generation == row.generation and grant.role == "parent"
               for grant in owner.spaces)


async def live_child(db, child_id):
    """Where this child is now, or None once deleted. Columns only, so a copy this session already holds can't hide it."""
    return (await db.execute(select(BabyChild.app_user_id, BabyChild.space_id, BabyChild.generation).where(
        BabyChild.id == child_id, BabyChild.deleted_at.is_(None)))).one_or_none()


async def labor_times(db, owner, rows, child_id):
    """``{record id: time precision}`` for the Birth day entries among ``rows`` this reader's Ask may use."""
    rows = [row for row in rows if is_labor_record(row) and row.data.get("private_recovery") is not True]
    if not child_id or not rows:
        return {}
    links = await resolve_labor_associations(db, rows, owner, headers=RESOLVE)
    actor = getattr(owner, "actor", owner)
    # An entry moved to its author's own space still names the family's child, so the child is checked as well as the row.
    child = await live_child(db, child_id)
    if child is None or not parents(owner, child):
        return {}
    in_family = getattr(owner, "enabled", False)
    found = {}
    for row in rows:
        link = links.get(row.id)
        if link is not None:
            if str(link["child_id"]) == str(child_id):
                found[row.id] = link["time_precision"]
        elif (row.child_id == child_id and parents(owner, row)
              and (in_family or (child.app_user_id, child.generation) == (actor, row.generation))
              and (row.data.get("just_me") is not True or row.app_user_id == actor)):
            found[row.id] = "exact"
    return found


async def ask_readable(db, owner, rows, child_id):
    """The rows Ask may use, and the saved precision of each Birth day entry's time."""
    times = await labor_times(db, owner, rows, child_id)
    return [row for row in rows if not excluded_from_ask(row) or row.id in times], times


def read_stamp(row, times):
    """What a later recheck compares. A private check's precision is saved apart from its entry, so it's part of this."""
    precision = times.get(row.id, "exact")
    return row.space_id, row.generation, row.revision if precision == "exact" else f"{row.revision}:{precision}"


def saved_time(row, zone, times):
    """A row's local time. An entry saved with no clock time holds only a storage timestamp, so it has none."""
    precision = times.get(row.id, "exact")
    if precision == "exact":
        return {"occurred_at": row.occurred_at.astimezone(zone).isoformat()}
    return {"occurred_at": row.occurred_at.astimezone(zone).isoformat() if precision == "approximate" else None,
            "time_precision": precision}


async def timeline(db, owner, generation, child_id, *, start=None, end=None):
    """This child's Birth day entries, oldest first, and whether that's all of them."""
    if not child_id:
        return [], True
    about = [BabyRecord.child_id == child_id]
    if getattr(owner, "enabled", False) and await labor_storage_available(db):
        about.append(BabyRecord.id.in_(select(BabyLaborAssociation.record_id).where(
            BabyLaborAssociation.app_user_id == owner.actor, BabyLaborAssociation.child_id == child_id)))
    # Entries this reader may not have are left out before the limit, so they neither take a place nor show in the count.
    query = records_query(owner, generation, kind="journal").where(
        labor_record_condition(), or_(*about), BabyRecord.data["private_recovery"].astext.is_distinct_from("true"),
        or_(BabyRecord.data["just_me"].astext.is_distinct_from("true"),
            BabyRecord.app_user_id == getattr(owner, "actor", owner)))
    if start is not None:
        query = query.where(BabyRecord.occurred_at >= start, BabyRecord.occurred_at < end)
    rows = list(await db.scalars(query.order_by(BabyRecord.occurred_at.desc(), BabyRecord.id).limit(TIMELINE_LIMIT + 1)))
    kept, _ = await ask_readable(db, owner, rows[:TIMELINE_LIMIT], child_id)
    return kept[::-1], len(rows) <= TIMELINE_LIMIT
