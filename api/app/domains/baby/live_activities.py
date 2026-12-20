"""Which phones show a feed's Live Activity, and what APNs tells them about it.

A phone registers its activity's ActivityKit push token with its care token (care_widget.py), so a token is bound to the
same person, installation, space, child and generation, and goes when that care token does. The row is also the send
queue: ``sent_revision`` is the feed's revision that phone last got, so any committed change leaves it owed a push until
one is accepted. live_activity_push.py sends them.

A push carries times, sides and totals only: never a name, a note or an ID.
"""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from sqlalchemy import delete, select, text, tuple_

from app.domains.baby.feeds import instant, reduce_feed
from app.domains.baby.lifecycle import now
from app.domains.baby.share_models import BabyLiveActivityToken

TOKEN_TTL = timedelta(hours=12)  # iOS ends an activity after 8 hours and takes it off the Lock Screen by 12.
STILL_FEEDING_AFTER = timedelta(hours=1)  # BabyTimerRequests.stillFeedingAfter
ENDED_SHOWN_SECONDS = 120
OWED = "baby_live_activity_owed"  # In a session's info: this commit leaves a phone owed a push.
# Swift's default JSONDecoder, which ActivityKit always uses, reads a Date as seconds since this.
SWIFT_EPOCH = datetime(2001, 1, 1, tzinfo=UTC)


async def tokens_available(db):
    """Whether migration 080 is there yet."""
    return bool(await db.scalar(text("SELECT to_regclass('public.baby_live_activity_tokens') IS NOT NULL")))


async def drop_tokens(db, *conditions):
    """In the caller's transaction. Safe before migration 080."""
    if await tokens_available(db):
        await db.execute(delete(BabyLiveActivityToken).where(*conditions).execution_options(synchronize_session=False))


async def drop_installations(db, installations):
    """Phones whose care token just ended, as (person, installation) pairs, get nothing more."""
    if installations:
        table = BabyLiveActivityToken
        await drop_tokens(db, tuple_(table.app_user_id, table.installation_hash).in_(installations))


async def save_token(db, credential, record, push_token, environment):
    """Add this phone's token for the feed, or replace one ActivityKit rotated. The caller holds the space's lock and
    has checked the table is there. Only this phone's own expired rows are cleared here; the sender sweeps the rest."""
    table, moment = BabyLiveActivityToken, now()
    mine = (table.app_user_id == credential.app_user_id, table.installation_hash == credential.installation_hash)
    await db.execute(delete(table).where(*mine, table.expires_at <= moment).execution_options(synchronize_session=False))
    row = await db.scalar(select(table).where(*mine, table.record_id == record.id).with_for_update()
                          .execution_options(populate_existing=True))
    if row is None:
        # The card was drawn from the feed as it started, so anything since is owed to it.
        untouched = record.revision == 1 and record.data.get("state") == "running"
        row = table(id=uuid4(), app_user_id=credential.app_user_id, installation_hash=credential.installation_hash,
                    record_id=record.id, created_at=moment, sent_revision=1 if untouched else 0)
        db.add(row)
    if row.push_token != push_token:
        row.push_token, row.attempts, row.retry_at, row.lease_token = push_token, 0, moment, None
    row.space_id, row.child_id, row.generation = credential.space_id, credential.child_id, credential.generation
    row.apns_environment, row.updated_at, row.expires_at = environment, moment, moment + TOKEN_TTL
    if row.sent_revision != record.revision:
        # Only then is there anything to send, so only then does the commit wake the sender.
        db.info[OWED] = True


def swift_date(value):
    return round((value - SWIFT_EPOCH).total_seconds(), 3)


def content_state(data, changed_at):
    """``BabyTimerAttributes.ContentState`` for a timed feed, or None for one whose taps are gone.

    The same numbers as the app's ``feedActivityState``: closed time on each side, and when the current side began, or
    was paused. An ended feed is closed at its end, as Swift's ``ended(at:)`` does.
    """
    feed = reduce_feed(data.get("actions") or [])
    if not feed["segments"]:
        return None
    seconds = {"left": 0.0, "right": 0.0}
    for segment in feed["segments"]:
        if segment["ended_at"]:
            length = instant(segment["ended_at"]) - instant(segment["started_at"])
            seconds[segment["side"]] += length.total_seconds()
    last = feed["segments"][-1]
    boundary = instant(last["ended_at"] or last["started_at"])
    stale_at = boundary - timedelta(seconds=sum(seconds.values())) + STILL_FEEDING_AFTER
    ended_at = instant(feed["end_at"]) if feed["finished"] else None
    if ended_at is None and data.get("state") != "running":
        # A newer feed took over and nobody stopped this one: closed when that happened, as the phone does.
        ended_at = max(changed_at, boundary)
        if not feed["paused"]:
            seconds[last["side"]] += (ended_at - boundary).total_seconds()
    state = {
        "side": last["side"], "startedAt": swift_date(instant(feed["started_at"])),
        "sideStartedAt": swift_date(ended_at or boundary),
        "leftSeconds": round(seconds["left"], 3), "rightSeconds": round(seconds["right"], 3),
        "staleAt": swift_date(stale_at),
        # The phone adds the name itself when its own setting shows it.
        "childLabel": "",
    }
    if ended_at:
        state["endedAt"] = swift_date(ended_at)
    elif feed["paused"]:
        state["paused"] = True
    return state


def push_payload(token, record, moment):
    """The APNs body that brings this phone's card to the feed as it is now, and whether it's the last one."""
    timestamp = int(moment.timestamp())
    bound = (record.deleted_at is None and record.kind == "feeding" and record.space_id == token.space_id
             and record.child_id == token.child_id and record.generation == token.generation)
    state = content_state(record.data, record.updated_at) if bound else None
    if state is None:
        # Deleted, moved to another baby or space, or no longer timed. There's no finished feed to show, so the card goes
        # at once. Apple doesn't say an end may leave out its state, so it gets an empty one.
        at = swift_date(moment.replace(microsecond=0))
        empty = {"side": "left", "startedAt": at, "sideStartedAt": at, "leftSeconds": 0.0, "rightSeconds": 0.0,
                 "staleAt": at, "childLabel": "", "endedAt": at}
        return {"aps": {"timestamp": timestamp, "event": "end", "dismissal-date": timestamp - 1,
                        "content-state": empty}}, True
    if "endedAt" in state:
        return {"aps": {"timestamp": timestamp, "event": "end", "dismissal-date": timestamp + ENDED_SHOWN_SECONDS,
                        "content-state": state}}, True
    aps = {"timestamp": timestamp, "event": "update", "content-state": state}
    if "paused" not in state:
        aps["stale-date"] = int(state["staleAt"] + SWIFT_EPOCH.timestamp())
    return {"aps": aps}, False
