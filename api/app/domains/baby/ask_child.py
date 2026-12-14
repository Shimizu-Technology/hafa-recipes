"""Which child Ask may read about, settled on the server before anything is read or sent to a model."""

import re
from typing import NamedTuple
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import and_, or_, select

from app.config import get_settings
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.queries import row_scope
from app.domains.baby.stats import HER_LOG_LABELS

# With no child on it, these are about nobody in particular: saved reading, notes, questions,
# checklists, family-wide events, and her own pregnancy and pumping logs.
GENERAL_KINDS = ("source", "collection", "routine", "question", "journal", "event", "contraction", "kick_session", "pumping")
# Stored on each answer it shapes, so a later turn only replays history read under the same child.
CHILD_SCOPE_KEY = "child_scope"
NO_CHILD = "none"
CHOOSE_CHILD = "choose_child"
CHILD_READS_OFF = "child_reads_off"
READS = {"logs", "journal"}


class Focus(NamedTuple):
    """``scoped`` is False only where nothing changes: one child or none, and nobody chosen."""

    child_id: UUID | None
    scoped: bool
    children: tuple[str, ...] = ()  # Names to offer when she has to choose.
    reply: str | None = None  # A local answer instead of any model call.

    @property
    def marker(self):
        return str(self.child_id) if self.child_id else NO_CHILD


UNSCOPED = Focus(None, False)


def child_reads_on():
    """Off: in a home with more than one child, Ask reads no child's records at all. It never widens what Ask reads."""
    return bool(getattr(get_settings(), "baby_ask_child_reads_enabled", True))


def general_condition():
    """No child on it, and not a child's log that was never assigned to one."""
    return and_(BabyRecord.child_id.is_(None), or_(
        BabyRecord.kind.in_(GENERAL_KINDS),
        and_(BabyRecord.kind == "custom", BabyRecord.data["label"].astext.in_(sorted(HER_LOG_LABELS))),
    ))


def is_general(row):
    return row.child_id is None and (
        row.kind in GENERAL_KINDS or (row.kind == "custom" and (row.data or {}).get("label") in HER_LOG_LABELS)
    )


def record_condition(focus):
    """What a scoped question may read: the chosen child's records and general ones."""
    if focus.child_id:
        return or_(BabyRecord.child_id == focus.child_id, general_condition())
    return general_condition()


def allows(focus, row):
    return not focus.scoped or (row.child_id is not None and row.child_id == focus.child_id) or is_general(row)


def names_a_child(message, names):
    words = {word.lower() for word in re.findall(r"[\w'-]{2,}", message or "")}
    return any(part.lower() in words for name in names for part in re.findall(r"[\w'-]{2,}", name or ""))


def needs_child(message, names):
    """Reading logs or the journal, or naming a child, is a question about one of them."""
    from app.domains.baby.ask_tools import permissions_for

    return bool(permissions_for(message) & READS) or names_a_child(message, names)


def choose_message(names):
    listed = " or ".join([", ".join(names[:-1]), names[-1]] if len(names) > 2 else names)
    return (f"Which child is this about: {listed}? Switch to that child in Håfa Baby, then ask again. "
            "I won't look at anyone's records until you choose.")


OFF_MESSAGE = ("Ask can't read your children's records right now. Saved posts and general questions still work, "
               "and Today and Tracker show every log.")


async def settle(db, readable, generation, body):
    """The child this question may read about. A focused entry is already one child's or nobody's."""
    children = list(await db.scalars(select(BabyChild).where(
        row_scope(BabyChild, readable, generation), BabyChild.deleted_at.is_(None)).order_by(BabyChild.name)))
    if body.child_id and body.child_id not in {child.id for child in children}:
        # Gone, or no longer this person's to read: say nothing about it.
        raise HTTPException(404, "Item unavailable")
    if body.record_id:
        return Focus(body.child_id, True) if body.child_id else UNSCOPED
    siblings = len(children) > 1
    if not child_reads_on() and siblings:
        return Focus(None, True, reply=OFF_MESSAGE if needs_child(body.message, [c.name for c in children]) else None)
    if body.child_id:
        return Focus(body.child_id, True)
    if not siblings:
        return UNSCOPED
    names = tuple(child.name for child in children)
    if needs_child(body.message, names):
        return Focus(None, True, names, choose_message(list(names)))
    return Focus(None, True, names)


def scoped_history(rows, focus, answer_id):
    """Only turns answered under this same child. Older answers carry no marker, so they stay out."""
    if not focus.scoped:
        return rows
    by_id = {row.id: row for row in rows}
    kept = set()
    for row in rows:
        if row.role != "user":
            continue
        answer = by_id.get(answer_id(row.id))
        if answer is not None and (answer.content or {}).get(CHILD_SCOPE_KEY) == focus.marker:
            kept |= {row.id, answer.id}
    return [row for row in rows if row.id in kept]
