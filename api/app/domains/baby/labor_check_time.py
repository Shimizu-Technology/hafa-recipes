"""Batched author-only read of a private Check's event zone, local time and precision (#1114).

Nothing here reads a flag. A capable ``X-Baby-Labor: 1`` read (list, one record, changes and labor link refresh)
passes the rows it already loaded with the caller's ``access`` and gets back, per record ID, the named
``event_timezone``, the local ``occurred_at`` in that zone, and the ``time_precision`` saved with the check. The
route adds it as a separate top-level ``labor_check_time`` beside the unchanged record fields.

The time comes only from the author's immutable personal revision written by ``create_labor_check``, never from
the profile timezone, the record's UTC instant alone or the child association. So it survives a detach or lost
family access, and it holds no child, visit, family space or snapshot content.

A record projects only when:
- the reader sent ``X-Baby-Labor: 1`` and holds an active personal parent grant (no legacy, partner or caregiver
  read gets anything, and nothing is queried for them);
- the record is the reader's own live personal ``check`` original in the current personal space and generation;
- migration 074 is present (before it, no labor table is read);
- its single latest revision belongs to the same author, actor, space and generation, is ``just_me``, matches its
  content digest and any surviving association's lifecycle, and is not newer than the record;
- the snapshot holds a named zone, a local time whose offset that zone gives at that instant, an exact or
  approximate precision, and the same instant the record holds now.
A link-only bump of the record revision keeps an unchanged time. Anything stale, missing, malformed or ambiguous
is left out. One query reads every revision, with one array parameter whatever the batch size.
"""

from __future__ import annotations

import hmac
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Uuid, any_, cast, func, select
from sqlalchemy.dialects.postgresql import ARRAY

from app.domains.baby.labor_projection import _active_personal_grant, _is_eligible_personal_original
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    BabyLaborRevision,
    canonical_digest,
    labor_capability_requested,
    labor_storage_available,
)

# This single-timestamp projection cannot show a range or an unknown clock time.
PROJECTED_PRECISIONS = frozenset({"exact", "approximate"})
LABOR_CHECK_TIME_FIELD = "labor_check_time"


@dataclass(frozen=True)
class LaborCheckTime:
    """A private check's event zone, its local time in that zone and its precision."""

    event_timezone: str
    occurred_at: datetime
    time_precision: str

    def to_dict(self) -> dict[str, str]:
        return {
            "event_timezone": self.event_timezone,
            "occurred_at": self.occurred_at.isoformat(),
            "time_precision": self.time_precision,
        }


def _is_check(row: Any) -> bool:
    data = getattr(row, "data", None)
    return isinstance(data, Mapping) and data.get("birth_step") == "check" and data.get("just_me") is True


def _named_zone(value: Any) -> ZoneInfo | None:
    if not isinstance(value, str) or not value or len(value) > 80:
        return None
    if value in {"localtime", "posixrules"} or value.startswith(("posix/", "right/")):
        return None
    try:
        return ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return None


def _snapshot_time(snapshot: Any, record: Any) -> LaborCheckTime | None:
    """The saved zone, local time and precision, only when consistent with each other and with the record."""
    if not isinstance(snapshot, Mapping) or snapshot.get("kind") != "journal":
        return None
    data = snapshot.get("data")
    if not isinstance(data, Mapping) or data.get("birth_step") != "check":
        return None
    precision = snapshot.get("time_precision")
    zone = _named_zone(snapshot.get("event_timezone"))
    local = snapshot.get("occurred_at")
    if not isinstance(precision, str) or precision not in PROJECTED_PRECISIONS:
        return None
    if zone is None or not isinstance(local, str):
        return None
    try:
        saved = datetime.fromisoformat(local)
        in_zone = saved.astimezone(zone)
    except (ValueError, OverflowError):
        return None
    # The offset must be the one the named zone gives at that instant, and the record must still hold it.
    if saved.utcoffset() is None or saved.utcoffset() != in_zone.utcoffset():
        return None
    if not isinstance(record.occurred_at, datetime) or record.occurred_at.utcoffset() is None:
        return None
    if record.occurred_at != saved:
        return None
    return LaborCheckTime(snapshot["event_timezone"], in_zone, precision)


async def resolve_labor_check_times(
    db: Any,
    rows: Iterable[Any],
    access: Any,
    *,
    headers: Mapping[str, str] | None = None,
    storage_available: bool | None = None,
) -> dict[UUID, LaborCheckTime]:
    """Batch-read the author's saved check times for ``rows``. Never mutates ``rows``; omits any doubtful one."""
    if not labor_capability_requested(headers):
        return {}
    personal = _active_personal_grant(access)
    if personal is None:
        return {}
    actor: str = access.actor
    checks = {
        row.id: row for row in rows
        if _is_eligible_personal_original(row, actor=actor, personal_space_id=personal.id,
                                          personal_generation=personal.generation) and _is_check(row)
    }
    if not checks:
        return {}
    available = await labor_storage_available(db) if storage_available is None else bool(storage_available)
    if not available:
        return {}

    revision = BabyLaborRevision
    # Every record's top revision, ties kept so two lifecycles at one revision read as ambiguous.
    ranked = select(
        revision.record_id, revision.app_user_id, revision.actor_user_id, revision.space_id, revision.generation,
        revision.lifecycle_id, revision.revision, revision.audience, revision.content_digest, revision.snapshot,
        revision.attachment_ids,
        func.rank().over(partition_by=revision.record_id, order_by=revision.revision.desc()).label("rank"),
    ).where(revision.record_id == any_(cast(sorted(checks), ARRAY(Uuid)))).subquery()
    link = BabyLaborAssociation
    found = (await db.execute(
        select(ranked, link.app_user_id.label("link_owner"), link.lifecycle_id.label("link_lifecycle"))
        .outerjoin(link, link.record_id == ranked.c.record_id)
        .where(ranked.c.rank == 1))).all()

    latest: dict[UUID, Any] = {}
    ambiguous: set[UUID] = set()
    for row in found:
        if row.record_id in latest:
            ambiguous.add(row.record_id)
        latest[row.record_id] = row

    times: dict[UUID, LaborCheckTime] = {}
    for record_id, row in latest.items():
        record = checks[record_id]
        if record_id in ambiguous:
            continue
        if ((row.app_user_id, row.actor_user_id, row.space_id, row.generation, row.audience)
                != (actor, actor, personal.id, personal.generation, "just_me")):
            continue
        if row.revision > record.revision:
            continue
        if row.link_owner is not None and (row.link_owner != actor or row.link_lifecycle != row.lifecycle_id):
            continue
        if not isinstance(row.snapshot, Mapping) or not isinstance(row.attachment_ids, list):
            continue
        expected = canonical_digest(
            {"snapshot": dict(row.snapshot), "attachment_ids": row.attachment_ids, "audience": row.audience})
        if not row.content_digest.isascii() or not hmac.compare_digest(row.content_digest, expected):
            continue
        projected = _snapshot_time(row.snapshot, record)
        if projected is not None:
            times[record_id] = projected
    return times


def attach_labor_check_time(
    result: Mapping[str, Any],
    row: Any,
    times: Mapping[UUID, LaborCheckTime] | None,
) -> dict[str, Any]:
    """Add a separate top-level ``labor_check_time`` without mutating ``result`` or ``row``; never anything else."""
    projected = times.get(getattr(row, "id", None)) if times else None
    if projected is None:
        return {key: value for key, value in result.items() if key != LABOR_CHECK_TIME_FIELD}
    return {**result, LABOR_CHECK_TIME_FIELD: projected.to_dict()}
