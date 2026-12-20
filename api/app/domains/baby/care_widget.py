"""What a widget or Live Activity does with a care token: read the glance, log a feed or diaper, and tap a timer.

Every route here authenticates only with care_token(scope). Writes run as the token's person, in its bound space and
child, through the same code the app's routes use, so a retry, a conflict and "logged by" behave as they do in the app.
Answers carry times, sides and counts only: no notes, colors, textures or names, and the baby's first name only when
the phone asks with show_child_name.
"""

from dataclasses import replace
from datetime import timedelta
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, Field, ValidationError, model_validator
from sqlalchemy import select

from app.domains.baby.care_credentials import CARE_SCOPES, CareContext, care_token
from app.domains.baby.care_glance import (
    care_glance,
    care_stage,
    contraction_session,
    next_side,
    running_feed,
    today_range,
)
from app.domains.baby.dependencies import Database
from app.domains.baby.feeds import instant, paused_ever
from app.domains.baby.lifecycle import FEED_START_TOLERANCE, now
from app.domains.baby.live_activities import drop_tokens, save_token, tokens_available
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.router import (
    add_feed_action,
    add_session_action,
    delete_record,
    save_record,
    tapped_row,
)
from app.domains.baby.schemas import (
    DomainModel,
    FeedActionRequest,
    Profile,
    RecordCreate,
    SessionActionRequest,
)
from app.domains.baby.security import BabyRoute, legacy_feed_reader
from app.domains.baby.share_models import BabyLiveActivityToken
from app.domains.baby.stats import care_query, kind_query

router = APIRouter(prefix="/api/v1/baby/care", tags=["baby"], route_class=BabyRoute)
GLANCE_KINDS = tuple(sorted(CARE_SCOPES["care:read_glance"]))
# The app's titles for what a widget logs (kindName in baby-mobile/lib/models.ts).
TITLES = {"feeding": "Feeding", "diaper": "Diaper"}
MAX_RUNNING, MAX_SEGMENTS = 3, 10
# How long after logging a diaper the widget can still take it back: under 15 minutes (its Undo shows for about 10
# seconds; a queued undo may reach the API later than that). The phone stops at the same mark (BabyCareShared.undoReach).
UNDO_WINDOW = timedelta(minutes=15)
# What a diaper logged from the widget carries in its data, so Undo can never reach one logged in the app.
WIDGET_SOURCE = "widget"
NOT_BORN = {"code": "child_not_born",
            "message": "Diapers and feeds start once the baby is born. Add the birth date in Håfa Baby."}
# What a widget answer keeps of each kind's data.
WIDGET_DATA = {
    "feeding": ("method", "side", "state", "actions", "end_at", "duration_minutes"),
    "diaper": ("type",),
    "sleep": ("end_at",),
    "contraction": ("end_at", "session_actions"),
    "kick_session": ("end_at", "count", "session_actions"),
}

Glance = Annotated[CareContext, Depends(care_token("care:read_glance"))]
Log = Annotated[CareContext, Depends(care_token("care:log"))]
FeedTap = Annotated[CareContext, Depends(care_token("care:feed_action"))]
SessionTap = Annotated[CareContext, Depends(care_token("care:session_action"))]


class StartAction(DomainModel):
    """A widget's start tap. The revision a tap produced is the API's to set, so a widget can't send one."""
    id: UUID
    action: Literal["start"]
    at: AwareDatetime
    side: Literal["left", "right"]


class FeedTapInput(DomainModel):
    """A widget's tap on a running feed: switch, pause, resume or finish, and no revision, which is the API's to set."""
    id: UUID = Field(validation_alias="action_id")
    action: Literal["switch", "pause", "resume", "finish"]
    at: AwareDatetime
    side: Literal["left", "right"] | None = None

    @model_validator(mode="after")
    def side_matches_action(self):
        if (self.action == "switch") == (self.side is None):
            raise ValueError("Switch names a side; pause, resume and finish do not")
        return self


class FeedStart(DomainModel):
    method: Literal["breast"]
    side: Literal["left", "right"]
    state: Literal["running"]
    actions: list[StartAction] = Field(min_length=1, max_length=1)

    @model_validator(mode="after")
    def one_start(self):
        if self.actions[0].side != self.side:
            raise ValueError("A widget starts a feed with one start on its side")
        return self


class DiaperLog(DomainModel):
    type: Literal["wet", "dirty", "both"]


class CareRecordCreate(DomainModel):
    """A running breastfeed or a wet, dirty or both diaper, and nothing else: no notes, details or other child."""
    id: UUID
    kind: Literal["feeding", "diaper"]
    occurred_at: AwareDatetime
    data: dict

    @model_validator(mode="after")
    def only_widget_logs(self):
        (FeedStart if self.kind == "feeding" else DiaperLog).model_validate(self.data)
        return self


def as_app(context):
    """The token's access as a current app: replies say who logged it, and a moved row is a plain 404."""
    return replace(context.access, client="3")


def widget_record(reply):
    data = reply["data"] if isinstance(reply.get("data"), dict) else {}
    kept = {key: reply[key] for key in ("id", "kind", "child_id", "occurred_at", "revision", "created_at",
                                        "updated_at", "created_by") if key in reply}
    return {**kept, "data": {key: data[key] for key in WIDGET_DATA.get(reply["kind"], ()) if key in data}}


async def bound_row(db, context, access, identifier):
    """A record in the token's space for its child. Anything else is unavailable, as another space's row is."""
    row = await tapped_row(db, access, context.credential.generation, identifier)
    if row.child_id != context.credential.child_id:
        raise HTTPException(404, "Item unavailable")
    return row


async def bound_child(db, context):
    """The token's child, read again under its binding. None for one removed or moved since the token was checked."""
    access, credential = context.access, context.credential
    return await db.scalar(select(BabyChild).where(
        BabyChild.id == credential.child_id, BabyChild.space_id == access.target.id,
        BabyChild.generation == credential.generation, access.condition(BabyChild), BabyChild.deleted_at.is_(None)))


def profile_zone(context):
    name = Profile.model_validate(context.access.member.profile).timezone
    return name, ZoneInfo(name)


async def require_born(db, context):
    """Diapers and feeds are a born baby's (#938): a child with no birth date, or one still ahead on the profile's
    calendar, gets a 409 with code child_not_born, whatever the phone believes."""
    child, (_, zone) = await bound_child(db, context), profile_zone(context)
    if child is None:
        raise HTTPException(404, "Item unavailable")
    if care_stage(child.birth_date, child.due_date, now().astimezone(zone).date())["stage"] != "born":
        raise HTTPException(409, NOT_BORN)


def glance_row(row):
    return {"id": row.id, "kind": row.kind, "child_id": row.child_id, "occurred_at": row.occurred_at,
            "data": row.data if isinstance(row.data, dict) else {}, "app_user_id": row.app_user_id}


async def glance_rows(db, context, moment, start):
    """Every row the glance can name: today's, the last day's open sleeps, the newest feed and the newest running one.

    The rules run on these exactly as the app runs them on all of a child's rows.
    """
    credential, access = context.credential, context.access
    base = care_query(access, credential.generation, credential.child_id, BabyRecord).where(
        BabyRecord.space_id == access.target.id, BabyRecord.kind.in_(GLANCE_KINDS))
    newest = (BabyRecord.occurred_at.desc(), BabyRecord.id.desc())
    feeds = base.where(BabyRecord.kind == "feeding")
    rows = [
        *await db.scalars(base.where(BabyRecord.occurred_at >= min(start, moment - timedelta(days=1)))),
        await db.scalar(feeds.order_by(*newest).limit(1)),
        await db.scalar(feeds.where(BabyRecord.data["method"].as_string() == "breast",
                                    BabyRecord.occurred_at <= moment + FEED_START_TOLERANCE)
                        .order_by(*newest).limit(1)),
    ]
    return list({row.id: glance_row(row) for row in rows if row is not None}.values())


async def contraction_rows(db, context, moment):
    """The last day's contractions, for the expecting widget's session. They aren't care rows (the totals never count
    them), so they're read on their own, and only before birth."""
    credential, access = context.credential, context.access
    query = kind_query(access, credential.generation, ("contraction",), BabyRecord).where(
        BabyRecord.child_id == credential.child_id, BabyRecord.space_id == access.target.id,
        BabyRecord.occurred_at >= moment - timedelta(days=1))
    return [glance_row(row) for row in await db.scalars(query)]


def running_entries(glance, feed, actor):
    """Up to three timers, newest first: the running feed, paused or not, and every open sleep."""
    entries = [{"record_id": sleep["id"], "kind": "sleep", "started_at": sleep["occurred_at"],
                "mine": sleep["app_user_id"] == actor} for sleep in glance["open_sleeps"]]
    # A widget from before pauses would count paused time from the start: a feed with any shows as not running there.
    if feed and not (legacy_feed_reader() and paused_ever(feed["record"]["data"])):
        record = feed["record"]
        entries.append({"record_id": record["id"], "kind": "feeding", "started_at": instant(feed["started_at"]),
                        "segments": feed["segments"][-MAX_SEGMENTS:], "current_side": feed["segments"][-1]["side"],
                        "mine": record["app_user_id"] == actor,
                        # Only when paused, so an older widget's snapshot reads as it always has.
                        **({"paused": True} if feed["paused"] else {})})
    entries.sort(key=lambda entry: (entry["started_at"], str(entry["record_id"])), reverse=True)
    return entries[:MAX_RUNNING]


@router.get("/snapshot")
async def snapshot(context: Glance, db: Database, show_child_name: bool = False):
    """The widget snapshot: the child's stage, and for a born baby the time since the last feed, the next side, today's
    diapers and what's running; for one expected, the week, day and days to go and any contraction session."""
    credential, access = context.credential, context.access
    moment = now()
    zone_name, zone = profile_zone(context)
    start, end = today_range(moment, zone)
    rows = await glance_rows(db, context, moment, start)
    glance = care_glance(rows, credential.child_id, moment, zone)
    last = glance["last_feed"]
    # Read again under the binding, so a child moved or removed since the token was checked shows no name or stage.
    child = await bound_child(db, context)
    stage = care_stage(child.birth_date, child.due_date, moment.astimezone(zone).date()) if child else {
        "stage": "unknown", "pregnancy": None}
    label = ""
    if show_child_name and child is not None:
        # The first name only.
        words = (child.name or "").split()
        label = words[0] if words else ""
    session = None
    if stage["stage"] == "expecting":
        session = contraction_session(await contraction_rows(db, context, moment), credential.child_id, moment)
    result = {
        "as_of": moment,
        "signed_in": True,
        "space_id": access.target.id,
        "child_id": credential.child_id,
        "generation": credential.generation,
        "time_zone": zone_name,
        "today_start": start,
        "next_midnight": end,
        "last_feed": last and {"record_id": last["id"], "at": last["occurred_at"],
                               "method": last["data"].get("method"), "side": last["data"].get("side"),
                               "duration_minutes": last["data"].get("duration_minutes")},
        "next_side": next_side(rows, credential.child_id),
        "today": {
            "feeds": glance["feeds"],
            **glance["diaper_counts"],
            "diapers": [{"at": row["occurred_at"], "type": row["data"].get("type")} for row in glance["diapers"]],
        },
        "running": running_entries(glance, running_feed(rows, credential.child_id, moment),
                                   credential.app_user_id),
        "show_child_name": show_child_name,
        "child_label": label,
        "stage": stage["stage"],
        "pregnancy": stage["pregnancy"],
        "contractions": session,
    }
    # Keeps the token's last-used time; the glance wrote nothing else.
    await db.commit()
    return result


@router.post("/records")
async def log_record(body: CareRecordCreate, context: Log, db: Database):
    """Start a breastfeed or log a diaper now, idempotent by the client's ID, as the token's person. Only for a born baby.
    A diaper is marked as the widget's, the only kind its Undo takes back."""
    credential = context.credential
    await require_born(db, context)
    data = {**body.data, "source": WIDGET_SOURCE} if body.kind == "diaper" else body.data
    try:
        record = RecordCreate(id=body.id, kind=body.kind, title=TITLES[body.kind], child_id=credential.child_id,
                              occurred_at=body.occurred_at, data=data)
    except ValidationError:
        raise HTTPException(422, "Enter valid details for this entry") from None
    reply = await save_record(db, record, credential.app_user_id, credential.generation, "3", as_app(context),
                              bound_child=credential.child_id, widget=True)
    return widget_record(reply)


@router.post("/records/{identifier}/feed-action")
async def feed_action(identifier: UUID, body: FeedTapInput, context: FeedTap, db: Database):
    await require_born(db, context)
    access = as_app(context)
    row = await bound_row(db, context, access, identifier)
    tap = FeedActionRequest.model_validate(
        {"action_id": body.id, "action": body.action, "at": body.at, **({"side": body.side} if body.side else {})})
    return widget_record(await add_feed_action(db, access, context.credential.generation, row, tap))


@router.post("/records/{identifier}/session-action")
async def session_action(identifier: UUID, body: SessionActionRequest, context: SessionTap, db: Database):
    access = as_app(context)
    row = await bound_row(db, context, access, identifier)
    return widget_record(await add_session_action(db, access, row, body))


@router.post("/records/{identifier}/undo", status_code=204)
async def undo_log(identifier: UUID, context: Log, db: Database):
    """The widget's Undo: takes back a diaper logged from the widget moments ago. Only a diaper of the token's child
    that the widget logged (data.source "widget") as the token's person, unedited and under UNDO_WINDOW old. A diaper
    logged in the app, even the same person's, is a 404: it may carry notes, a color or attachments, and is the app's to
    change. One already gone is a 404 too, so a repeated undo changes nothing."""
    access, credential = as_app(context), context.credential
    row = await bound_row(db, context, access, identifier)
    if (row.kind != "diaper" or row.app_user_id != credential.app_user_id
            or (row.data or {}).get("source") != WIDGET_SOURCE):
        raise HTTPException(404, "Item unavailable")
    from app.domains.baby.viewer_revisions import load, viewer_revision

    await load(db, access, [row])
    revision = viewer_revision(row, access)
    if revision != 1 or now() - row.created_at >= UNDO_WINDOW:
        raise HTTPException(409, {"code": "undo_expired", "message": "This entry changed. Open Håfa Baby to change it."})
    return await delete_record(identifier, None, db, credential.generation, revision, "3", access)


class LiveActivityToken(DomainModel):
    """The push token ActivityKit gave this phone for one feed's card, as hex, and which APNs issued it."""
    push_token: str = Field(min_length=32, max_length=512, pattern="^(?:[0-9a-fA-F]{2})+$")
    apns_environment: Literal["production", "sandbox"]


@router.put("/live-activities/{record_id}", status_code=204)
async def register_live_activity(record_id: UUID, body: LiveActivityToken, context: FeedTap, db: Database):
    """Keep this phone's card for the feed up to date by push. Sent again with each token ActivityKit rotates to. A feed
    outside the token's space, child or generation, or not saved yet, is a 404."""
    if not await tokens_available(db):
        raise HTTPException(503, "Live Activity updates are being prepared", headers={"Retry-After": "300"})
    credential = context.credential
    row = await bound_row(db, context, as_app(context), record_id)
    if (row.kind != "feeding" or row.space_id != credential.space_id or row.generation != credential.generation
            or not row.data.get("actions")):
        raise HTTPException(404, "Item unavailable")
    await save_token(db, credential, row, body.push_token.lower(), body.apns_environment)
    await db.commit()


@router.delete("/live-activities/{record_id}", status_code=204)
async def forget_live_activity(record_id: UUID, context: FeedTap, db: Database):
    """The card ended on this phone. Only ever this phone's own token, so it says nothing about the feed."""
    table, credential = BabyLiveActivityToken, context.credential
    await drop_tokens(db, table.app_user_id == credential.app_user_id,
                      table.installation_hash == credential.installation_hash, table.record_id == record_id)
    await db.commit()
