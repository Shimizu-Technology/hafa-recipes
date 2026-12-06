"""What a parent checks at a glance, for widgets. No database, so it can mirror the app exactly.

Mirrors ``careGlance`` and ``nextSide`` in baby-mobile/lib/care-glance.ts, ``runningFeed`` in feed-reducer.ts,
``careStage`` in care-glance.ts (the app's ``todayStage`` and ``pregnancyProgress`` on the profile's calendar) and
``currentSession`` in contractions.ts.
baby-mobile/lib/fixtures/care-glance.json holds the cases both sides are tested against. Rows are dicts with
``id``, ``kind``, ``child_id``, ``occurred_at`` (an aware datetime) and ``data``.
"""

from datetime import UTC, datetime, timedelta

from app.domains.baby.feeds import reduce_feed
from app.domains.baby.lifecycle import FEED_START_TOLERANCE
from app.domains.baby.stats import day_start

DAY = timedelta(days=1)
# Past 44 weeks 6 days without a birth date the due date is stale, not late pregnancy (queries.LATEST_PREGNANCY_DAYS).
LATEST_PREGNANCY_DAYS = 44 * 7 + 6
# Over 2 hours from one contraction's start to the next, she stopped timing: a new session (contractions.ts).
SESSION_GAP = timedelta(hours=2)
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


def care_stage(birth_date, due_date, today):
    """Where the widget's child is on the profile's calendar today.

    "born" from the birth date on; "expecting" with a due date up to 44 weeks 6 days, with completed weeks and days and
    the days to go; "needs_birth" past that with no birth date; "unknown" with neither date. Only "born" logs care.
    """
    if birth_date is not None and birth_date <= today:
        return {"stage": "born", "pregnancy": None}
    if due_date is None:
        return {"stage": "unknown", "pregnancy": None}
    days_to_go = (due_date - today).days
    days = 280 - days_to_go
    if days > LATEST_PREGNANCY_DAYS:
        return {"stage": "needs_birth", "pregnancy": None}
    days = max(0, days)
    return {"stage": "expecting", "pregnancy": {"due_date": due_date.isoformat(), "week": days // 7, "day": days % 7,
                                                 "days_to_go": days_to_go}}


def contraction_session(rows, child_id, now):
    """The contraction session still going: its newest start at most 2 hours ago, and every start chained to it at
    most 2 hours from the next (contractions.ts, both inclusive). None between sessions. Times and a count only."""
    mine = newest_first(row for row in rows if row["kind"] == "contraction" and row["child_id"] == child_id)
    if not mine or now - mine[0]["occurred_at"] > SESSION_GAP:
        return None
    count = 1
    for later, earlier in zip(mine, mine[1:]):
        if not timedelta(0) <= later["occurred_at"] - earlier["occurred_at"] <= SESSION_GAP:
            break
        count += 1
    return {"count": count, "last_at": mine[0]["occurred_at"]}
