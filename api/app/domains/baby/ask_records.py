"""Shots, growth, appointments and checklists for one child, as saved: dated, in the units logged, each cited.

Each read is a fixed application query on the child the question settled on, through the same owner scope as every
other Ask read, and only that child's own rows: never a sibling's, and never a family-wide or unassigned one. Nothing
here is a schedule or a chart. What isn't saved is reported as not saved, never as missing, due or zero.
"""

from datetime import timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.domains.baby.access import medical_visit, visit_for_reader
from app.domains.baby.ask_care import LOGGED, NONE_LOGGED, observe, zone_name
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyRecord
from app.domains.baby.queries import records_query, row_scope
from app.domains.baby.today import as_uuids

SHOT_LABEL = "Shot"  # baby-mobile/lib/trackers.ts `shotLabel`: a custom entry labelled "Shot" is all a shot is.
RECORD_LIMIT = 40
ITEM_LIMIT = 60
APPOINTMENT_LIMIT = 40
SHOT_COVERAGE = ("Shots saved for this child in Håfa Baby. There is no schedule here: one not saved may still have "
                 "been given. Never say a shot is due, late or missing.")
GROWTH_COVERAGE = ("Measurements saved for this child, each in the unit it was recorded in, never converted. No "
                   "chart or percentile: never compare with one, and never estimate between or beyond measurements.")
APPOINTMENT_COVERAGE = ("Doctor visits and tests saved for this child in these dates, repeats expanded and changes "
                        "applied; cancelled dates are left out. Family-wide events are not included. date_passed says "
                        "only that its date has passed, not that it happened or what was found.")
LIST_COVERAGE = ("Checklists saved for this child. Family-wide lists are not included. done means ticked in the app, "
                 "nothing more.")
RESULT_STATUSES = {"pending", "received", "unknown"}
MEASURES = ("weight", "length", "head")


def child_rows(owner, generation, child, *conditions):
    """This child's own rows. ``chosen_child`` never gives None, so no unassigned row can match."""
    return records_query(owner, generation).where(BabyRecord.child_id == child, *conditions)


async def newest(db, query, first=None, end=None):
    if first is not None:
        query = query.where(BabyRecord.occurred_at >= first)
    if end is not None:
        query = query.where(BabyRecord.occurred_at < end)
    order = (BabyRecord.occurred_at.desc(), BabyRecord.id.desc())
    return list(await db.scalars(query.order_by(*order).limit(RECORD_LIMIT + 1)))


def header(tools, child, coverage, items, rows, cited):
    return {
        "child_id": str(child),
        "time_zone": zone_name(tools.zone),
        "status": LOGGED if items else NONE_LOGGED,
        "all_shown": len(rows) <= RECORD_LIMIT and len(cited) == len(rows[:RECORD_LIMIT]),
        "coverage": coverage,
    }


async def shots(tools, db, owner, child, first, end, cite):
    """Shots saved for this child, newest first. The same name twice on one day is one shot, as the app shows it."""
    # Match mobile shotTimeZone. A completed test can use a different calendar day across the date line.
    margin = timedelta(days=2)
    rows = await newest(db, child_rows(owner, tools.generation, child, BabyRecord.kind == "custom",
                                       BabyRecord.data["label"].astext == SHOT_LABEL),
                        first - margin if first else None, end + margin if end else None)
    ids = as_uuids(row.data.get("event_id") for row in rows if not row.data.get("visit_time_edited"))
    visits = {}
    if ids:
        query = child_rows(owner, tools.generation, child, BabyRecord.kind == "event", BabyRecord.id.in_(ids))
        visits = {str(row.id): row for row in await db.scalars(query)}
    dates, selected = {}, []
    for row in rows:
        zone = tools.zone
        visit = visits.get(str(row.data.get("event_id")))
        if visit and visit.space_id == row.space_id and not row.data.get("visit_time_edited"):
            observe(tools, visit)
            if visit.data.get("completed_test") and visit.data.get("timezone"):
                clinic = ZoneInfo(visit.data["timezone"])
                if row.occurred_at.astimezone(clinic).date() == visit.occurred_at.astimezone(clinic).date():
                    zone = clinic
        day = row.occurred_at.astimezone(zone).date()
        if (first and day < first.astimezone(tools.zone).date()) or (end and day >= end.astimezone(tools.zone).date()):
            continue
        dates[str(row.id)] = day.isoformat(), zone_name(zone)
        selected.append(row)
    found, seen, items = await cite(selected[:RECORD_LIMIT]), set(), []
    for item in found:
        day, zone = dates[item["id"]]
        key = (" ".join(item["title"].split()).casefold(), day)
        if key in seen:
            continue
        seen.add(key)
        items.append({"record_id": item["id"], "name": item["title"], "date": day, "time_zone": zone})
    result = header(tools, child, SHOT_COVERAGE, items, selected, found)
    return {**result, "all_shown": result["all_shown"] and len(rows) <= RECORD_LIMIT, "shots": items}


def measure(data, name):
    value, unit = data.get(name), data.get(f"{name}_unit")
    if isinstance(value, bool) or not isinstance(value, int | float) or unit is None:
        return "not_measured"
    return {"value": value, "unit": unit}


async def growth(tools, db, owner, child, first, end, cite):
    """Weight, length and head saved for this child, newest first, each as recorded."""
    rows = await newest(db, child_rows(owner, tools.generation, child, BabyRecord.kind == "growth"), first, end)
    found = await cite(rows[:RECORD_LIMIT])
    by_id = {str(row.id): row for row in rows}
    items = []
    for item in found:
        data = by_id[item["id"]].data if isinstance(by_id[item["id"]].data, dict) else {}
        items.append({"record_id": item["id"], "date": item["occurred_at"][:10], "at": item["occurred_at"],
                      **{name: measure(data, name) for name in MEASURES}})
    return {**header(tools, child, GROWTH_COVERAGE, items, rows, found), "measurements": items}


def a_visit(item):
    """A doctor visit or test on this occurrence's own terms: a date changed into an appointment is one."""
    data = item.row.data if isinstance(item.row.data, dict) else {}
    return medical_visit({**data, "category": item.changes.get("category", data.get("category"))}) or bool(
        data.get("completed_test"))


async def appointments(tools, db, owner, child, window, cite):
    """This child's visits and tests on the parent's calendar days, each occurrence on the date it actually falls."""
    from app.domains.baby.events import occurrences

    found, complete = await occurrences(db, owner, tools.generation, child, window)
    # Family-wide events, and visits a deleted profile left with no child, are not this child's.
    mine = [item for item in found if item.row.child_id == child and a_visit(item)]
    shown = mine[:APPOINTMENT_LIMIT]
    rows = list(await db.scalars(select(BabyRecord).where(
        BabyRecord.id.in_({item.row.id for item in shown}),
        row_scope(BabyRecord, owner, tools.generation),
        BabyRecord.deleted_at.is_(None),
        BabyRecord.child_id == child,
    )))
    # Bind each occurrence to the exact revision registered for citation.
    revisions = {row.id: row.revision for row in rows}
    if any(revisions.get(item.row.id) != item.row.revision for item in shown):
        return None
    cited = {item["id"] for item in await cite(rows)}
    readers = {row.id: visit_for_reader(row, owner) for row in rows}
    at, items = now(), []
    for item in shown:
        if str(item.row.id) not in cited:
            continue
        data = readers[item.row.id].data if isinstance(readers[item.row.id].data, dict) else {}
        shaped = item.item()
        entry = {"record_id": shaped["event_id"], "title": shaped["title"], "start": shaped["occurrence_start"],
                 "end": shaped["occurrence_end"], "all_day": shaped["all_day"], "event_time_zone": shaped["timezone"],
                 "moved": shaped["changed"], "status": "upcoming" if item.start > at else "date_passed"}
        if data.get("completed_test"):
            status = data.get("result_status")
            entry["result_status"] = status if status in RESULT_STATUSES else "not_recorded"
        items.append(entry)
    return {
        "child_id": str(child), "time_zone": zone_name(tools.zone), "from_date": window.dates[0].isoformat(),
        "to_date": window.dates[1].isoformat(), "status": LOGGED if items else NONE_LOGGED, "appointments": items,
        "all_shown": complete and len(mine) <= APPOINTMENT_LIMIT and len(items) == len(shown),
        "coverage": APPOINTMENT_COVERAGE,
    }


async def checklists(tools, db, owner, child, cite):
    """This child's saved checklists, newest first, with what's ticked and what isn't."""
    rows = await newest(db, child_rows(owner, tools.generation, child, BabyRecord.kind == "routine",
                                       BabyRecord.data["routine_type"].astext == "checklist"))
    found = await cite(rows[:RECORD_LIMIT])
    by_id = {str(row.id): row for row in rows}
    items = []
    for item in found:
        data = by_id[item["id"]].data if isinstance(by_id[item["id"]].data, dict) else {}
        entries = [entry for entry in data.get("items") or [] if isinstance(entry, dict)]
        items.append({
            "record_id": item["id"], "title": item["title"], "saved": item["occurred_at"][:10],
            "done": sum(entry.get("done") is True for entry in entries), "total": len(entries),
            "items": [{"label": entry.get("label"), "done": entry.get("done") is True} for entry in entries[:ITEM_LIMIT]],
            "all_items_shown": len(entries) <= ITEM_LIMIT,
        })
    return {**header(tools, child, LIST_COVERAGE, items, rows, found), "lists": items}
