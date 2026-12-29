"""Which child Ask may read about, settled on the server before anything is read or sent to a model."""

import hashlib
import re
from typing import NamedTuple
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import and_, or_, select

from app.config import get_settings
from app.domains.baby.access import (
    VISIT_SIGNAL_FIELDS,
    an_appointment,
    labor_record_condition,
    medical_visit,
)
from app.domains.baby.ask_labor import labor_times, read_stamp
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.queries import not_labor_condition, records_query, row_scope
from app.domains.baby.stats import CARE_KINDS, HER_LOG_LABELS

# With no child on it, these are about nobody in particular: saved reading,
# checklists and family-wide events. Deleted profiles can leave unassigned care logs.
CHILD_LOGS = (*CARE_KINDS, "milestone")
READING = ("source", "collection")
CATEGORY_LIMIT = 40
GENERAL_KINDS = (*READING, "routine")
VISIT_FLAGS = ("completed_test", "medical_visit", "birth_record")
JOURNAL_KINDS = ("journal", "question")
# Stored on each answer it shapes, so a later turn only replays history read under the same child.
CHILD_SCOPE_KEY = "child_scope"
HISTORY_RECORDS = "history_records"
NO_CHILD = "none"
READS = {"logs", "milestones", "journal", "birth_day"}


class Focus(NamedTuple):
    """Keep the selected or sole child fixed for the entire answer."""

    child_id: UUID | None
    scoped: bool
    reply: str | None = None  # A local answer instead of any model call.
    source_id: UUID | None = None
    personal_space: UUID | None = None
    category_version: str | None = None

    @property
    def marker(self):
        if self.category_version:
            return f"category:{self.source_id}:{self.category_version}"
        if self.source_id:
            return f"source:{self.source_id}"
        return str(self.child_id) if self.child_id else NO_CHILD


UNSCOPED = Focus(None, False)


def child_reads_on():
    """Off: in a home with more than one child, Ask reads no child's records at all. It never widens what Ask reads."""
    return bool(getattr(get_settings(), "baby_ask_child_reads_enabled", True))


# Plain personal notes can describe the parent. An unassigned family journal,
# photo, concern or visit note is never evidence about a selected child.
# Keep-to-myself questions about a family child lose both IDs when saved
# personally. Their title cannot establish which child they belong to.
JOURNAL_LINKS = ("event_id", "own_event_id", "birth_step")


def general_condition(focus):
    """No child on it, and not a child's log that was never assigned to one."""
    return and_(BabyRecord.child_id.is_(None), or_(
        BabyRecord.kind.in_(GENERAL_KINDS),
        and_(BabyRecord.kind == "event",
             BabyRecord.data["category"].astext.is_distinct_from("appointment"),
             ~BabyRecord.data.contains({"exceptions": [{"overrides": {"category": "appointment"}}]}),
             *(BabyRecord.data[key].astext.is_(None) for key in VISIT_SIGNAL_FIELDS),
             *(BabyRecord.data[key].as_boolean().is_not(True) for key in VISIT_FLAGS)),
        and_(BabyRecord.kind.in_(JOURNAL_KINDS),
             BabyRecord.space_id == focus.personal_space if focus.personal_space else True,
             BabyRecord.data["just_me"].as_boolean().is_not(True),
             BabyRecord.data["moment"].as_boolean().is_not(True),
             BabyRecord.data["concern"].as_boolean().is_not(True),
             or_(BabyRecord.data["attachment_ids"].astext.is_(None), BabyRecord.data["attachment_ids"] == []),
             *(BabyRecord.data[key].astext.is_(None) for key in JOURNAL_LINKS)),
        and_(BabyRecord.kind == "custom", BabyRecord.data["label"].astext.in_(sorted(HER_LOG_LABELS))),
    ))


def general_event(row):
    return (row.child_id is None and not medical_visit(row.data) and not an_appointment(row.data)
            and not row.data.get("completed_test"))


def is_general(focus, row):
    if row.kind == "event":
        return general_event(row)
    if row.kind in JOURNAL_KINDS:
        return (row.child_id is None and (not focus.personal_space or row.space_id == focus.personal_space)
                and not any(row.data.get(key) for key in ("just_me", "moment", "concern", "attachment_ids", *JOURNAL_LINKS)))
    return row.child_id is None and (
        row.kind in GENERAL_KINDS or (row.kind == "custom" and (row.data or {}).get("label") in HER_LOG_LABELS)
    )


def category_posts(owner, generation, category):
    """A focused category only grants its own unassigned reading in the same space."""
    ids = (category.data.get("record_ids") or [])[:CATEGORY_LIMIT]
    return records_query(owner, generation, kind="source", record_ids=ids).where(
        BabyRecord.space_id == category.space_id, BabyRecord.child_id.is_(None)
    ).order_by(BabyRecord.occurred_at.desc())


async def category_version(db, owner, generation, category):
    """History can quote any visible member, even when the answer cites none."""
    query = category_posts(owner, generation, category).with_only_columns(BabyRecord.id, BabyRecord.revision)
    members = sorted((str(key), revision) for key, revision in await db.execute(query))
    return hashlib.sha256(str((category.revision, members)).encode()).hexdigest()


def record_condition(focus):
    """What a scoped question may read: the chosen child's records and general ones."""
    if focus.source_id:
        return and_(BabyRecord.id == focus.source_id, BabyRecord.kind.in_(READING), BabyRecord.child_id.is_(None))
    if focus.child_id:
        return or_(BabyRecord.child_id == focus.child_id, general_condition(focus))
    return general_condition(focus)


def scoped_records(query, focus, family):
    """Both Ask paths exclude family logs without a child, even before the first profile exists."""
    if focus.scoped:
        return query.where(record_condition(focus))
    if family:
        return query.where(or_(BabyRecord.child_id.is_not(None), BabyRecord.kind.not_in(CHILD_LOGS)))
    return query


def unassigned_log(row):
    return row.child_id is None and row.kind in CHILD_LOGS


def allows(focus, row):
    if focus.source_id:
        return row.id == focus.source_id and row.kind in READING and row.child_id is None
    return not focus.scoped or (row.child_id is not None and row.child_id == focus.child_id) or is_general(focus, row)


def names_a_child(message, names):
    words = {word.lower() for word in re.findall(r"[\w'-]{2,}", message or "")}
    return any(part.lower() in words for name in names for part in re.findall(r"[\w'-]{2,}", name or ""))


def needs_child(message, names):
    """Reading logs or the journal, or naming a child, is a question about one of them."""
    from app.domains.baby.ask_tools import RECORD_TOPICS, permissions_for, written_reads

    permissions = permissions_for(message)
    return bool((permissions | written_reads(message, names, permissions)) & (READS | RECORD_TOPICS.keys())) or names_a_child(message, names)


CHOOSE_MESSAGE = ("Which child is this about? Switch to that child in Håfa Baby, then ask again. "
                  "I won't look at anyone's records until you choose.")


OFF_MESSAGE = ("Ask can't read your children's records right now. Saved posts and general questions still work, "
               "and Today and Tracker show every log.")


async def settle(db, readable, generation, body):
    """The child this question may read about. A saved post or category can be read without a child profile."""
    children = list(await db.scalars(select(BabyChild).where(
        row_scope(BabyChild, readable, generation), BabyChild.deleted_at.is_(None)).order_by(BabyChild.name)))
    if body.child_id and body.child_id not in {child.id for child in children}:
        # Gone, or no longer this person's to read: say nothing about it.
        raise HTTPException(404, "Item unavailable")
    personal = getattr(readable, "personal_space_id", None)
    names = tuple(child.name for child in children)
    if not body.child_id and body.record_id:
        # The mobile entry screen uses the post's child, even when Today has a selection.
        post = await db.scalar(records_query(readable, generation).where(
            BabyRecord.kind.in_(READING),
            BabyRecord.id == body.record_id, BabyRecord.child_id.is_(None)))
        if post is not None:
            version = await category_version(db, readable, generation, post) if post.kind == "collection" else None
            return Focus(None, True, source_id=post.id, category_version=version)
    if len(children) > 1 and not body.child_id:
        return Focus(None, True, CHOOSE_MESSAGE, personal_space=personal)
    if len(children) > 1 and not child_reads_on():
        return Focus(None, True, OFF_MESSAGE if needs_child(body.message, names) else None, personal_space=personal)
    if body.child_id:
        return Focus(body.child_id, True, personal_space=personal)
    return Focus(children[0].id, True, personal_space=personal) if children else UNSCOPED


def history_provenance(marker, tracked):
    if marker is None:
        return {}
    result = {CHILD_SCOPE_KEY: marker}
    # Never truncate a dependency set. Oversized answers stay visible but aren't replayable.
    if len(tracked["records"]) <= 500:
        result[HISTORY_RECORDS] = {str(key): stamp[2] for key, stamp in tracked["records"].items()}
    return result


async def history_versions(db, owner, generation, ids, child_id=None):
    if not ids:
        return {}
    query = records_query(owner, generation, record_ids=ids).where(not_labor_condition()).with_only_columns(
        BabyRecord.id, BabyRecord.space_id, BabyRecord.generation, BabyRecord.revision)
    versions = {key: (space, gen, rev) for key, space, gen, rev in await db.execute(query)}
    if child_id:
        # A Birth day entry counts only while this reader could still read it about this child.
        rows = list(await db.scalars(records_query(owner, generation, record_ids=ids).where(labor_record_condition())))
        times = await labor_times(db, owner, rows, child_id)
        versions.update({row.id: read_stamp(row, times) for row in rows if row.id in times})
    return versions


def own_changes(content):
    """The revisions an entry gets when she saves this answer's own change to it, and when she undoes that, and the entries
    it was to delete. The turn still stands then: its note says what became of each change (``ask_changes.outcomes``)."""
    edited, deleted = {}, set()
    for item in content.get("changes") or []:
        try:
            if item["action"] in ("edit", "tap"):
                edited[UUID(item["record_id"])] = (item["revision"] + 1, item["revision"] + 2)
            elif item["action"] == "delete":
                deleted.add(UUID(item["record_id"]))
        except (AttributeError, KeyError, TypeError, ValueError):
            continue  # A card of another version vouches for nothing, so its turn stands only if its entries still do.
    return edited, deleted


async def scoped_history(db, owner, generation, rows, marker, answer_id, child_id=None, *, changes=False):
    """An answer may quote uncited entries or earlier turns. Check the complete chain. ``changes`` is whether this question
    is told what came of the changes earlier answers prepared; without that, an entry they changed has just changed."""
    if marker is None:
        return rows, {}
    by_id = {row.id: row for row in rows}
    pairs = []
    for row in rows:
        if row.role != "user":
            continue
        answer = by_id.get(answer_id(row.id))
        if answer is None or (answer.content or {}).get(CHILD_SCOPE_KEY) != marker:
            continue
        versions = answer.content.get(HISTORY_RECORDS)
        if isinstance(versions, dict):
            pairs.append((row.id, answer.id, {UUID(key): rev for key, rev in versions.items()}, own_changes(answer.content if changes else {})))
    current = await history_versions(db, owner, generation, {key for _, _, refs, _ in pairs for key in refs}, child_id)
    leaving = {key for _, _, refs, (_, deleted) in pairs for key in deleted & refs.keys()} - current.keys()
    gone = set(await db.scalars(select(BabyRecord.id).where(
        row_scope(BabyRecord, owner, generation), BabyRecord.id.in_(leaving), BabyRecord.deleted_at.is_not(None)))) if leaving else set()
    kept, dependencies = set(), {}
    for question, answer, refs, (edited, deleted) in pairs:
        if all(key in current and current[key][2] in {revision, *edited.get(key, ())} or key in deleted & gone for key, revision in refs.items()):
            kept.update((question, answer))
            dependencies.update({key: current[key] for key in refs if key in current})
    return [row for row in rows if row.id in kept], dependencies
