"""What revision a caregiver reads when a parent changes only photos the caregiver can't see (#1240).

A parent adding or taking off a diaper's, a visit's or an unshown milestone's photos bumps the record's revision. Without
this, a caregiver's queued edit made against the revision before that would come back as a conflict over something they
can't see. Each caregiver reads the record's revision less the number of those changes, so their edit goes through as if
nothing had changed. Any other change, a visible one even when later reversed, or one we can't prove hidden, counts as
usual. A caregiver's own edit always moves their own revision by one.

`baby_record_viewer_revisions` (migration 077) holds, per record and caregiver, the canonical revisions that changed
only photos hidden from them, and when the record last visibly changed for them. It is off unless
BABY_VIEWER_REVISION_EPOCH is a positive number and the table exists. Rows only count under the epoch that wrote them,
so turning it off and on again needs a new number, and a caregiver's revision never goes back. A role change drops the
caregiver's rows in that family, since their revisions then start from the canonical one.
"""

from copy import deepcopy
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    any_,
    delete,
    func,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, UUID, insert

from app.config import get_settings
from app.domains.baby.access import (
    CAREGIVER_KINDS,
    HIDDEN_PHOTO_KINDS,
    labor_linked_ids,
    shown_to_caregivers,
)
from app.domains.baby.models import BabyAttachment, BabyRecord, BabySpaceMember, Base

RECEIPT_KEYS = ("actions", "session_actions")


class BabyRecordViewerRevision(Base):
    __tablename__ = "baby_record_viewer_revisions"
    record_id = Column(UUID(as_uuid=True), ForeignKey("baby_records.id", ondelete="CASCADE"), primary_key=True)
    app_user_id = Column(String(64), ForeignKey("app_users.id", ondelete="CASCADE"), primary_key=True)
    space_id = Column(UUID(as_uuid=True), ForeignKey("baby_spaces.id", ondelete="CASCADE"), nullable=False)
    epoch = Column(Integer, nullable=False)
    hidden_revisions = Column(ARRAY(Integer), nullable=False, default=list)
    visible_updated_at = Column(DateTime(timezone=True))
    visible_change_seq = Column(BigInteger)


@dataclass(frozen=True)
class Seen:
    hidden: tuple[int, ...]
    updated_at: object

    def offset(self, revision):
        return sum(1 for value in self.hidden if value <= revision)


def epoch():
    value = getattr(get_settings(), "baby_viewer_revision_epoch", 0)
    return value if isinstance(value, int) and value > 0 else 0


async def available(db):
    if not epoch():
        return False
    if "baby_viewer_revisions" not in db.info:
        db.info["baby_viewer_revisions"] = bool(await db.scalar(
            text("SELECT to_regclass('public.baby_record_viewer_revisions') IS NOT NULL")))
    return db.info["baby_viewer_revisions"]


def caregiver_of(row, access):
    if not getattr(access, "enabled", False) or getattr(row, "space_id", None) is None:
        return False
    try:
        return access.grant(row, kinds=False).role == "caregiver"
    except HTTPException:
        return False


def ledger(access):
    return getattr(access, "viewer_revisions", None)


async def load(db, access, rows):
    """Read this caregiver's view of `rows` into `access`, so answers and checks use it. Parents have none."""
    seen = ledger(access)
    if seen is None:
        return
    ids = {row.id: row.space_id for row in rows if caregiver_of(row, access)}
    for identifier in ids:
        seen.pop(identifier, None)
    if not ids or not await available(db):
        return
    for item in await db.scalars(select(BabyRecordViewerRevision).where(
            BabyRecordViewerRevision.record_id.in_(list(ids)), BabyRecordViewerRevision.app_user_id == access.actor,
            BabyRecordViewerRevision.epoch == epoch())):
        if item.space_id != ids[item.record_id]:
            continue
        seen[item.record_id] = Seen(tuple(item.hidden_revisions or ()), item.visible_updated_at)


def seen_by(row, access):
    seen = ledger(access)
    return seen.get(row.id) if seen and caregiver_of(row, access) else None


def viewer_revision(row, access):
    seen = seen_by(row, access)
    return row.revision - seen.offset(row.revision) if seen else row.revision


def translated(result, row, access):
    """`result` in this caregiver's revisions: the record's own, its taps' receipts and when it last changed for them."""
    seen = seen_by(row, access)
    if seen is None or not seen.hidden:
        return result
    result = {**result, "revision": row.revision - seen.offset(row.revision)}
    if row.revision in seen.hidden and seen.updated_at is not None:
        result["updated_at"] = seen.updated_at
    data = result.get("data")
    if isinstance(data, dict) and any(key in data for key in (*RECEIPT_KEYS, "end_set")):
        data = dict(data)
        for key in RECEIPT_KEYS:
            if isinstance(data.get(key), list):
                data[key] = [receipt(item, seen) for item in data[key]]
        if isinstance(data.get("end_set"), dict):
            data["end_set"] = receipt(data["end_set"], seen)
        result["data"] = data
    return result


def receipt(item, seen):
    if isinstance(item, dict) and isinstance(item.get("revision"), int):
        return {**item, "revision": item["revision"] - seen.offset(item["revision"])}
    return item


async def check(db, row, revision, access):
    """Refuse a save made against another revision than the one this reader last saw, after access was rechecked."""
    await load(db, access, [row])
    if viewer_revision(row, access) != revision:
        raise HTTPException(409, "This item changed on another device; reload before saving")


def before(row):
    """The row as it stands, taken before a change so `record_change` can tell what it touched."""
    return {key: deepcopy(getattr(row, key)) for key in (
        "title", "body", "child_id", "occurred_at", "data", "revision", "updated_at", "change_seq", "deleted_at")}


def photo_ids(data):
    return [str(value) for value in (data.get("attachment_ids") or []) if value] if isinstance(data, dict) else []


async def hidden_removal_viewers(db, access, row, removed):
    """A visible field edit or deletion still need not reset readers who never saw these files."""
    if not removed or not access.enabled or not await available(db):
        return set()
    # A labor link hides even a photo on a shared Moment or milestone.
    # Any remaining visible removal still requires the usual cache reset.
    candidates = {str(value) for value in removed}
    if row.kind not in HIDDEN_PHOTO_KINDS or row.kind == "milestone":
        candidates -= await labor_linked_ids(db, access, row.generation, candidates)
    if candidates and (row.kind not in HIDDEN_PHOTO_KINDS or shown_to_caregivers(row)):
        return set()
    viewers = select(BabySpaceMember.app_user_id).where(
        BabySpaceMember.space_id == row.space_id, BabySpaceMember.role == "caregiver",
        BabySpaceMember.status == "active")
    if candidates and row.kind == "milestone":
        viewers = viewers.where(BabySpaceMember.app_user_id.not_in(select(BabyAttachment.app_user_id).where(
            BabyAttachment.id.in_(candidates), BabyAttachment.app_user_id.is_not(None))))
    return set(await db.scalars(viewers))


async def record_change(db, access, row, previous, *, previously_hidden=frozenset()):
    """After a change to `row`, under its lock: note it for each caregiver it changed nothing visible for.

    Only proven cases count: everything but the photo list the same, the row readable to caregivers before and after, and
    the caregiver's own view of the photos the same. Anything else stays an ordinary change for them."""
    if (not getattr(access, "enabled", False) or row.space_id is None or row.revision != previous["revision"] + 1
            or not await available(db)):
        return
    old, new = previous["data"], row.data
    if not (isinstance(old, dict) and isinstance(new, dict)) or row.deleted_at or previous["deleted_at"]:
        return
    if any(previous[key] != getattr(row, key) for key in ("title", "body", "child_id", "occurred_at")):
        return
    rest = {key: value for key, value in old.items() if key != "attachment_ids"}
    # A hidden photo alone must not change the widget origin that caregivers
    # see. Only restore a mark from storage. Viewer revisions still guard Undo.
    widget = row.kind == "diaper" and rest.get("source") == "widget" and "source" not in new
    if widget:
        rest.pop("source")
    if rest != {key: value for key, value in new.items() if key != "attachment_ids"}:
        return
    before_ids, after_ids = photo_ids(old), photo_ids(new)
    if before_ids == after_ids or not (row.kind in CAREGIVER_KINDS or shown_to_caregivers(row)):
        return
    caregivers = list(await db.scalars(select(BabySpaceMember.app_user_id).where(
        BabySpaceMember.space_id == row.space_id, BabySpaceMember.role == "caregiver",
        BabySpaceMember.status == "active", BabySpaceMember.app_user_id != access.actor)))
    if not caregivers:
        return
    if widget:
        row.data = {**new, "source": "widget"}
    touched = sorted(set(before_ids) | set(after_ids))
    labor = previously_hidden | await labor_linked_ids(db, access, row.generation, touched)
    hidden_row = row.kind in HIDDEN_PHOTO_KINDS and not shown_to_caregivers(row)
    # Explicit erasure has already retired the file. Its former uploader still saw it before this write.
    owners = dict((await db.execute(select(BabyAttachment.id, BabyAttachment.app_user_id).where(
        BabyAttachment.id.in_(touched), BabyAttachment.space_id == row.space_id,
        BabyAttachment.generation == row.generation))).all()) if hidden_row else {}
    owners = {str(key): value for key, value in owners.items()}

    def view(ids, viewer):
        # What `visit_response` leaves this caregiver: no labor files, and on a hidden-photo row only their own uploads.
        return [value for value in ids if value not in labor and (
            not hidden_row or (row.kind == "milestone" and owners.get(value) == viewer))]

    unchanged = set()
    for viewer in sorted(caregivers):
        if view(before_ids, viewer) != view(after_ids, viewer):
            continue
        unchanged.add(viewer)
        current = await db.scalar(select(BabyRecordViewerRevision).where(
            BabyRecordViewerRevision.record_id == row.id, BabyRecordViewerRevision.app_user_id == viewer,
        ).with_for_update())
        hidden = list(current.hidden_revisions or ()) if current is not None and current.epoch == epoch() else []
        if previous["revision"] in hidden and current.visible_change_seq is not None:
            updated_at, change_seq = current.visible_updated_at, current.visible_change_seq
        else:
            updated_at, change_seq = previous["updated_at"], previous["change_seq"]
        values = {"space_id": row.space_id, "epoch": epoch(), "hidden_revisions": [*hidden, row.revision],
                  "visible_updated_at": updated_at, "visible_change_seq": change_seq}
        await db.execute(insert(BabyRecordViewerRevision).values(record_id=row.id, app_user_id=viewer, **values)
                         .on_conflict_do_update(index_elements=["record_id", "app_user_id"], set_=values))
    return unchanged


async def forget_role(db, space_id, app_user_id):
    """A new role in a family reads canonical revisions there from now on, so earlier offsets can't come back."""
    if await db.scalar(text("SELECT to_regclass('public.baby_record_viewer_revisions') IS NOT NULL")):
        await db.execute(delete(BabyRecordViewerRevision).where(
            BabyRecordViewerRevision.space_id == space_id, BabyRecordViewerRevision.app_user_id == app_user_id))


def visible_sequence(actor):
    """Order and limit the page by the last visible edit. A deletion always uses its own sequence."""
    view = BabyRecordViewerRevision
    prior = select(view.visible_change_seq).where(
        view.app_user_id == actor, view.epoch == epoch(), view.record_id == BabyRecord.id,
        view.space_id == BabyRecord.space_id, BabyRecord.deleted_at.is_(None),
        BabyRecord.revision == any_(view.hidden_revisions),
    ).correlate(BabyRecord).scalar_subquery()
    return func.coalesce(prior, BabyRecord.change_seq)
