"""Care and milestone answers for one child: the newest logs, what a range's totals cover, and dated milestones.

Each read is a fixed application query on the child the question settled on, through the same owner scope as every
other Ask read. Nothing logged is reported as nothing logged, never as zero, and a feed or sleep still going is
reported as still going.
"""

from app.domains.baby.models import BabyRecord
from app.domains.baby.queries import records_query
from app.domains.baby.stats import (
    CARE_KINDS,
    ROW_LIMIT,
    care_query,
    care_rows,
    number_in,
    sleep_end,
    summarize,
    text_in,
)

LOGGED, IN_PROGRESS, NONE_LOGGED = "logged", "in_progress", "none_logged"
MILESTONE_LIMIT = 40
LATEST_COVERAGE = ("Every log for this child saved to Håfa Baby up to now. A log still waiting to sync on a phone "
                   "is not here, so nothing logged means nothing was logged, not that nothing happened.")
MILESTONE_COVERAGE = ("Milestones and firsts saved for this child. One not saved here may still have happened: "
                      "say it isn't saved, never that it hasn't happened.")
UNITS = {
    "bottle": "bottle_ml and bottle_oz are each the amounts logged in that unit, never converted or added together",
    "breast": "minutes",
    "sleep": "minutes",
}


def zone_name(zone):
    return getattr(zone, "key", None) or str(zone)


def hours_between(earlier, later):
    return round((later - earlier).total_seconds() / 3600, 1)


def feed_details(data):
    """A feed as logged. A missing amount or duration says so rather than reading as zero."""
    method, details = text_in(data, "method"), {}
    details["method"] = method
    if method == "breast":
        details["side"] = text_in(data, "side")
        duration = number_in(data.get("duration_minutes"))
        if text_in(data, "state") == "unknown_end":
            details["duration_minutes"] = "end_not_logged"
        else:
            details["duration_minutes"] = duration if duration is not None else "not_logged"
    elif method == "bottle":
        amount = number_in(data.get("amount"))
        # Stored amounts with no unit are shown as mL by the app, as the totals count them.
        details["amount"] = amount if amount is not None else "not_logged"
        details["unit"] = ("oz" if text_in(data, "unit") == "oz" else "ml") if amount is not None else None
        details["contents"] = text_in(data, "contents")
    return details


def running_feed(data):
    return text_in(data, "state") == "running"


def care_details(kind, data, at, zone):
    if kind == "feeding":
        return (IN_PROGRESS if running_feed(data) else LOGGED), feed_details(data)
    if kind == "diaper":
        return LOGGED, {"type": text_in(data, "type")}
    stop = sleep_end(data)
    if stop is None:
        return IN_PROGRESS, {}
    if stop is False or stop <= at:
        return LOGGED, {"end": "not_usable"}
    return LOGGED, {"end": stop.astimezone(zone).isoformat(), "minutes": round((stop - at).total_seconds() / 60, 1)}


async def newest_care(db, owner, generation, child, at, kind, *, count=1):
    return list(await db.scalars(
        care_query(owner, generation, child, BabyRecord)
        .where(BabyRecord.kind == kind, BabyRecord.occurred_at <= at)
        # Ties break as feed settlement does, so "last" and "running" are the same feed.
        .order_by(BabyRecord.occurred_at.desc(), BabyRecord.id.desc())
        .limit(count)
    ))


async def latest_care(tools, db, owner, child, at, cite):
    """The newest feed, diaper and sleep, each cited. A feed still going also gives the newest finished one."""
    result = {"child_id": str(child) if child else None, "time_zone": zone_name(tools.zone),
              "now": at.astimezone(tools.zone).isoformat(timespec="minutes"), "coverage": LATEST_COVERAGE}
    for kind in CARE_KINDS:
        rows = await newest_care(db, owner, tools.generation, child, at, kind, count=2 if kind == "feeding" else 1)
        shown = await cite(rows)
        found = {item["id"]: item for item in shown}
        items = []
        for row in rows:
            if str(row.id) not in found:
                continue
            data = row.data if isinstance(row.data, dict) else {}
            status, details = care_details(kind, data, row.occurred_at, tools.zone)
            items.append({"status": status, "record_id": str(row.id), "at": found[str(row.id)]["occurred_at"],
                          "hours_ago": hours_between(row.occurred_at, at), **details})
            if status != IN_PROGRESS:
                break
        if not items:
            result[kind] = {"status": NONE_LOGGED}
            continue
        result[kind] = {**items[0], **({"previous": items[1]} if len(items) > 1 else {})}
    return result


def gaps(category, key, days):
    """Finished days with nothing logged in this category: unknown, not zero."""
    return [day["date"] for day in days if not day["partial"] and not day[category][key]]


async def range_totals(tools, db, owner, child, stats_range):
    """``care_stats``'s numbers, built the same way, with what they could not count beside them."""
    rows = await care_rows(db, owner, tools.generation, child, stats_range, tracked=tools.tracked)
    for row in rows[:ROW_LIMIT]:
        tools.tracked["records"][row.id] = (row.space_id, row.generation, row.revision)
    result = summarize(rows[:ROW_LIMIT], stats_range, tools.zone, complete=len(rows) <= ROW_LIMIT, checkup=True)
    feeds = [row.data if isinstance(row.data, dict) else {} for row in rows[:ROW_LIMIT]
             if row.kind == "feeding" and stats_range.start <= row.occurred_at < stats_range.end]
    bottles = [data for data in feeds if text_in(data, "method") == "bottle"]
    breast = [data for data in feeds if text_in(data, "method") == "breast"]
    days = result["days"]
    result["time_zone"] = zone_name(tools.zone)
    result["units"] = UNITS
    result["coverage"] = {
        "all_logs_counted": result["complete"],
        "today_is_partial": any(day["partial"] for day in days),
        "feeding": {
            "status": LOGGED if result["feeding"]["count"] else NONE_LOGGED,
            "finished_days_with_nothing_logged": gaps("feeding", "count", days),
            "in_progress": sum(running_feed(data) for data in feeds),
            "bottles_without_amount": sum(number_in(data.get("amount")) is None for data in bottles),
            "breast_feeds_without_duration": sum(
                not running_feed(data) and (text_in(data, "state") == "unknown_end"
                                            or number_in(data.get("duration_minutes")) is None)
                for data in breast),
        },
        "diapers": {
            "status": LOGGED if result["diapers"]["count"] else NONE_LOGGED,
            "finished_days_with_nothing_logged": gaps("diapers", "count", days),
        },
        "sleep": {
            "status": LOGGED if result["sleep"]["sleeps"] else IN_PROGRESS if result["sleep"]["open"] else NONE_LOGGED,
            "finished_days_with_nothing_logged": gaps("sleep", "total_minutes", days),
            "in_progress": len(result["sleep"]["open"]),
            "end_not_usable": result["sleep"]["unusable"],
        },
    }
    return result


def milestone_query(owner, generation, child, first, end):
    query = records_query(owner, generation, kind="milestone").where(
        BabyRecord.child_id == child if child else BabyRecord.child_id.is_(None))
    if first is not None:
        query = query.where(BabyRecord.occurred_at >= first)
    if end is not None:
        query = query.where(BabyRecord.occurred_at < end)
    return query.order_by(BabyRecord.occurred_at.desc(), BabyRecord.id.desc()).limit(MILESTONE_LIMIT + 1)


async def milestones(tools, db, owner, child, first, end, cite):
    """Saved milestones and named firsts, newest first, each cited with the date it happened."""
    rows = list(await db.scalars(milestone_query(owner, tools.generation, child, first, end)))
    by_id = {str(row.id): row for row in rows}
    items = [{
        "record_id": item["id"],
        "title": item["title"],
        "date": item["occurred_at"][:10],
        "at": item["occurred_at"],
        "type": "cdc" if (by_id[item["id"]].data or {}).get("milestone_id") else "named_first",
    } for item in await cite(rows[:MILESTONE_LIMIT])]
    return {
        "child_id": str(child) if child else None,
        "time_zone": zone_name(tools.zone),
        "status": LOGGED if items else NONE_LOGGED,
        "milestones": items,
        "all_shown": len(rows) <= MILESTONE_LIMIT and len(items) == len(rows),
        "coverage": MILESTONE_COVERAGE,
    }

