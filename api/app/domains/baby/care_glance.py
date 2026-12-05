"""What a parent checks at a glance, for widgets. No database, so it can mirror the app exactly.

Mirrors ``careGlance`` and ``nextSide`` in baby-mobile/lib/care-glance.ts and ``runningFeed`` in feed-reducer.ts.
baby-mobile/lib/fixtures/care-glance.json holds the cases both sides are tested against. Rows are dicts with
``id``, ``kind``, ``child_id``, ``occurred_at`` (an aware datetime) and ``data``.
"""

from datetime import UTC, datetime, timedelta

from app.domains.baby.feeds import reduce_feed
from app.domains.baby.lifecycle import FEED_START_TOLERANCE
from app.domains.baby.stats import day_start

DAY = timedelta(days=1)
EPOCH, MILLISECOND = datetime(1970, 1, 1, tzinfo=UTC), timedelta(milliseconds=1)


def newest_first(rows):
    """The API's "newest": by instant, then the higher record ID as lowercase text."""
    return sorted(rows, key=lambda row: (row["occurred_at"], str(row["id"]).lower()), reverse=True)


def today_range(now, zone):
    """Today on the family's clock, half-open: the app's ``dayRange(recordDay(now))``."""
    today = now.astimezone(zone).date()
    return day_start(today, zone), day_start(today + DAY, zone)


def milliseconds(value):
    # A JavaScript Date keeps whole milliseconds; the open-sleep window compares at that precision.
    return (value - EPOCH) // MILLISECOND


def care_glance(rows, child_id, now, zone):
    start, end = today_range(now, zone)
    mine = newest_first(row for row in rows if row["child_id"] == child_id)
    # A sleep nobody ended counts as now if it began within a day; an older one is left for the editor.
    open_sleeps = [row for row in mine if row["kind"] == "sleep" and not row["data"].get("end_at")
                   and milliseconds(now) - milliseconds(row["occurred_at"]) < DAY // MILLISECOND]
    today = [row for row in mine if start <= row["occurred_at"] < end]
    diapers = [row for row in today if row["kind"] == "diaper"]
    return {
        "last_feed": next((row for row in mine if row["kind"] == "feeding"), None),
        "open_sleeps": open_sleeps,
        "diapers": diapers,
        "diaper_counts": {
            "total": len(diapers),
            "wet": sum(row["data"].get("type") in {"wet", "both"} for row in diapers),
            "dirty": sum(row["data"].get("type") in {"dirty", "both"} for row in diapers),
        },
        "feeds": sum(row["kind"] == "feeding" for row in today),
    }


def next_side(rows, child_id):
    """The opposite of the side the newest feed started on, when it was a breastfeed."""
    last = next(iter(newest_first(row for row in rows if row["kind"] == "feeding" and row["child_id"] == child_id)),
                None)
    if last is None or last["data"].get("method") != "breast":
        return None
    actions = last["data"].get("actions") or []
    started = (reduce_feed(actions)["started_side"] if actions else None) or last["data"].get("side")
    return {"left": "right", "right": "left"}.get(started)


def running_feed(rows, child_id, now):
    """Per child, only the newest breastfeed not dated ahead can be running, and only while its taps say so."""
    latest = now + FEED_START_TOLERANCE
    newest = next(iter(newest_first(
        row for row in rows if row["kind"] == "feeding" and row["child_id"] == child_id
        and row["data"].get("method") == "breast" and row["occurred_at"] <= latest)), None)
    if newest is None or not newest["data"].get("actions"):
        return None
    reduced = reduce_feed(newest["data"]["actions"])
    if reduced["finished"] or not reduced["segments"] or not reduced["started_at"]:
        return None
    return {**reduced, "record": newest}
