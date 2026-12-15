"""One reducer for a feed's actions. No database or clock, so the app can mirror it exactly.

The result depends only on the set of actions, never on the order they arrived. Order is
``(at, finish, id)``: ``at`` compared as an instant, a finish after any side action at the same instant (so
a finish never swallows a switch it ties with), then ``id`` as its lowercase UUID text.

A pause closes the open segment at its tap and a resume opens a new one on the same side, so paused
time is in no segment and never counts toward the duration.
"""

from datetime import UTC, datetime, timedelta

MAX_DURATION_MINUTES = 1440  # FeedingData's bound; longer cannot be one feed.
PAUSE_ACTIONS = frozenset({"pause", "resume"})


def instant(value):
    return datetime.fromisoformat(value).astimezone(UTC)


def ordered(actions):
    return sorted(actions, key=lambda item: (instant(item["at"]), item["action"] == "finish", str(item["id"])))


def reduce_feed(actions):
    """What a feed's actions add up to: the earliest finish ends it, and later actions do nothing.

    A switch before the finish applies even if it arrived after it. The first action naming a
    side opens the first segment, so phones whose clocks differ still give one result. While
    paused, switches do nothing, and a pause or resume that changes nothing is ignored.
    """
    actions = ordered(actions)
    finish = next((item for item in actions if item["action"] == "finish"), None)
    applied = actions[: actions.index(finish)] if finish else actions
    segments, paused = [], False
    for item in applied:
        if item["action"] == "pause":
            if segments and not paused:
                segments[-1]["ended_at"], paused = item["at"], True
        elif item["action"] == "resume":
            if paused:
                segments.append({"side": segments[-1]["side"], "started_at": item["at"], "ended_at": None})
                paused = False
        elif paused or (segments and segments[-1]["side"] == item["side"]):
            continue
        else:
            if segments:
                segments[-1]["ended_at"] = item["at"]
            segments.append({"side": item["side"], "started_at": item["at"], "ended_at": None})
    # Stopped while paused, the last segment keeps its pause; the feed still ends at the stop.
    if segments and finish and not paused:
        segments[-1]["ended_at"] = finish["at"]
    start = next((item for item in actions if item["action"] == "start"), None)
    first = segments[0] if segments else None
    sides = {segment["side"] for segment in segments}
    duration = None
    if finish and segments:
        active = sum((instant(segment["ended_at"]) - instant(segment["started_at"]) for segment in segments),
                     timedelta())
        duration = round(active.total_seconds() / 60, 2)
        if duration > MAX_DURATION_MINUTES:
            duration = None
    return {
        "finished": finish is not None,
        "paused": paused and finish is None,
        "segments": segments,
        "side": "both" if len(sides) > 1 else next(iter(sides), None),
        "started_at": start["at"] if start else first and first["started_at"],
        "started_side": start["side"] if start else first and first["side"],
        "end_at": finish["at"] if finish else None,
        "duration_minutes": duration,
    }


def with_derived(data):
    """Stored feed data with its actions in order and every derived field from them.

    A feed with no finish stays as it was between running and ``unknown_end``: which of those
    it is depends on the child's other feeds, which the caller settles after this.
    """
    result = reduce_feed(data["actions"])
    state = data.get("state") if data.get("state") == "unknown_end" else "running"
    derived = {
        **data,
        "actions": ordered(data["actions"]),
        "state": "finished" if result["finished"] else state,
        # Never the side stored before: that would depend on the order the taps arrived in.
        "side": result["side"] or result["started_side"],
        "duration_minutes": result["duration_minutes"],
    }
    derived.pop("end_at", None)
    if result["end_at"]:
        derived["end_at"] = result["end_at"]
    return derived


def paused_ever(data):
    """Whether a feed's taps include a pause or resume, which a build before them can't reduce."""
    actions = data.get("actions") if isinstance(data, dict) else None
    return isinstance(actions, list) and any(
        isinstance(item, dict) and item.get("action") in PAUSE_ACTIONS for item in actions)


def without_pauses(data):
    """A feed as a build that can't read pauses sees it: no taps, so its reducer finds nothing to time.

    The stored side, state, end and active minutes stand as they are. With the taps it would count paused
    time, and keep a paused feed ticking.
    """
    if not paused_ever(data):
        return data
    return {key: value for key, value in data.items() if key != "actions"}


def retimed(actions, at):
    """Move a feed's start when a parent corrects its time; the other tap times are untouched."""
    actions = ordered(actions)
    named = [item for item in actions if item["action"] == "start"] or [
        item for item in actions if item["action"] == "switch"
    ]
    # Clients resend the time with every edit; an unchanged one rewrites nothing.
    if not named or instant(named[0]["at"]) == instant(at):
        return actions
    return [{**item, "at": at} if item is named[0] else item for item in actions]


def same_action(stored, incoming):
    """The same tap retried, whatever offset its time was written in."""
    return (
        stored["action"] == incoming["action"]
        and stored.get("side") == incoming.get("side")
        and stored.get("target") == incoming.get("target")
        and instant(stored["at"]) == instant(incoming["at"])
    )
