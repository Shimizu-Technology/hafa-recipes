"""Owner-scoped records and product lifecycle. No AI write bypass exists."""

from copy import deepcopy
from dataclasses import replace
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from typing import Annotated, Literal, get_args
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import AwareDatetime, Field, ValidationError
from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.orm import aliased

from app.domains.baby import storage
from app.domains.baby.access import (
    CAREGIVER_KINDS,
    HIDDEN_PHOTO_KINDS,
    PARENTS_VISIT,
    VISIT_LINKS,
    VISIT_PRIVATE_FIELDS,
    AccessChanged,
    access_for,
    an_appointment,
    caregiver_labor_attachments,
    family_enabled,
    family_open_to,
    has_non_labor_attachment,
    is_labor_record,
    labor_linked_ids,
    labor_media_ids,
    labor_record_condition,
    parents_visit,
    refresh_labor_media_access,
    shown_to_caregivers,
    touch,
)
from app.domains.baby.ask_gate import (
    ASK_CONSENT_VERSION,
    ask_v2_consented,
    ask_v2_on,
    search_age_choice,
)
from app.domains.baby.attachments import retire_unreferenced_attachments, upload_router
from app.domains.baby.attachments import router as attachments_router
from app.domains.baby.budget import DICTATION_MAX_BYTES, DICTATION_SESSION_SECONDS
from app.domains.baby.chat import router as chat_router
from app.domains.baby.contacts import KEYS as CONTACT_KEYS
from app.domains.baby.contacts import (
    Refused,
    contacts_for,
    kept,
    legacy_changes,
    own,
    patched,
    relisted,
    save,
)
from app.domains.baby.dependencies import (
    Access,
    Client,
    ContactsDestination,
    Database,
    Generation,
    Limit,
    Offset,
    User,
)
from app.domains.baby.dictation import router as dictation_router
from app.domains.baby.dictation_cache import clear_retry_cache
from app.domains.baby.events import check_series_cap, day_marks, stamp_provider_default
from app.domains.baby.events import router as events_router
from app.domains.baby.feeds import instant, paused_ever, retimed, same_action, without_pauses
from app.domains.baby.imports import router as imports_router
from app.domains.baby.labor_build85_dispatch import build85_create, build85_delete, build85_edit
from app.domains.baby.labor_build85_mapping import retire_build85_mappings_for_record
from app.domains.baby.labor_check_time import attach_labor_check_time, resolve_labor_check_times
from app.domains.baby.labor_projection import (
    attach_labor_association,
    can_resolve_labor_associations,
    is_valid_labor_arrival,
    narrow_labor_links,
    parent_labor_links,
    resolve_labor_associations,
)
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    clear_visit_anchor,
    labor_storage_available,
    retire_record_receipts,
    visit_anchor_holders,
)
from app.domains.baby.lifecycle import (
    check_from_bottle,
    check_spit_up,
    digest,
    erase_product_data,
    kind_storable,
    lock_owner,
    membership_for,
    now,
    own_visit,
    owned,
    personal_child_link,
    readable_journal_children,
    readable_visit_events,
    settle_running_feeds,
    source_creation_hashes,
    validate_relations,
    visit_roles,
)
from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyConversation,
    BabyImport,
    BabyMembership,
    BabyMessage,
    BabyMovedOut,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.domains.baby.queries import (
    LATEST_PREGNANCY_DAYS,
    child_timing,
    legacy_client,
    records_query,
    row_scope,
    stage_filter,
    timing_bounds,
    timing_filter,
)
from app.domains.baby.roster import (
    ROSTER_CHANGED,
    check_roster,
    roster_create_enabled,
    roster_snapshot,
)
from app.domains.baby.schemas import (
    ASK_MAX_QUESTION_CHARS,
    END_SET_EARLIER,
    LEGACY_TODAY_PHOTOS,
    MAX_TRACKERS,
    NEW_KINDS,
    SERVER_PROFILE_FIELDS,
    V1_KINDS,
    CareContactsChange,
    CareContactsPatch,
    ChildCreate,
    ChildDetails,
    ChildPatch,
    CollectionData,
    EventData,
    FeedActionRequest,
    HospitalDetails,
    Kind,
    Profile,
    ProfilePatch,
    RecordCreate,
    RecordCreateRequest,
    RecordPatch,
    SessionActionRequest,
    SetEndRequest,
    SourceRelevance,
    Stage,
    caregiver_child_details,
    contact_fields,
    today_photos_with,
)
from app.domains.baby.security import BabyRoute, legacy_feed_reader, new_kinds_enabled, push_enabled
from app.domains.baby.sessions import SESSION_KINDS, known_end
from app.domains.baby.stats import (
    MAX_CUSTOM_DAYS,
    care_stats,
    care_summary,
    custom_days,
    last_days,
    number_in,
    own_log_stats,
    rolling_24h,
    session_stats,
)
from app.domains.baby.suggestions import router as suggestions_router
from app.domains.baby.today import (
    LEGACY_TODAY_FULL,
    as_uuids,
    her_babies,
    is_parent,
    mirror_into,
    mirrored,
    older_save,
    on_a_feed,
    shared,
    today_lists,
)
from app.domains.baby.trash import (
    TRASH_DAYS,
    entry_snapshot,
    file_snapshot,
    keep_entry,
    keep_files,
    keep_photos,
    photos_kept,
)
from app.domains.baby.trash import available as trash_available
from app.domains.baby.trash import router as trash_router
from app.domains.baby.videos import fill_sizes
from app.domains.baby.videos import local_router as videos_local_router
from app.domains.baby.videos import router as videos_router
from app.domains.baby.videos import uploads_enabled as video_uploads_enabled
from app.domains.baby.viewer_revisions import before as before_change
from app.domains.baby.viewer_revisions import check as check_revision
from app.domains.baby.viewer_revisions import hidden_removal_viewers, record_change, translated
from app.domains.baby.viewer_revisions import load as load_viewer_revisions

router = APIRouter(prefix="/api/v1/baby", tags=["baby"], route_class=BabyRoute)
KindsFilter = Annotated[list[Kind] | None, Query(max_length=len(get_args(Kind)))]


def child_response(row, access=None, today=None):
    result = {
        "id": str(row.id),
        "name": row.name,
        "birth_date": row.birth_date,
        "due_date": row.due_date,
        "details": row.details or {},
        "revision": row.revision,
    }
    if today and row.id in today:
        # Today's photos ride with the baby, and go only to its parents (today.py): the first 12 where builds before
        # 32+ read them, so one never takes off a photo it didn't show, and the rest in `today_more`.
        photos = today[row.id].photos
        result.update(today_photos=photos[:LEGACY_TODAY_PHOTOS], today_more=photos[LEGACY_TODAY_PHOTOS:],
                      today_revision=today[row.id].revision)
    shown = caregiver_child_details(result["details"])
    if shown != result["details"] and parent_only_hidden(row, access):
        # What's copied from the hospital papers stays the parents', as the papers do, and so does the doctor's
        # after-hours number. A caregiver never edits a profile, so nothing they save can drop them.
        result["details"] = shown
    if getattr(access, "enabled", False) and access.client == "3":
        # Who added it, which for a pregnancy is the person expecting: news of her labor is never offered back to her.
        # Kept when the baby moves into a family. Members already see each other's names, so this adds nothing new.
        result.update(space_id=str(row.space_id), generation=row.generation, created_by=row.app_user_id)
    return result


async def child_responses(db, access, rows, today=None):
    rows = list(rows)
    today = today if today is not None else await today_lists(db, access, rows)
    return [child_response(row, access, today) for row in rows]


def parent_only_hidden(row, access):
    if not getattr(access, "enabled", False):
        return False
    try:
        return access.grant(row, kinds=False).role == "caregiver"
    except HTTPException:
        return True


CHILD_DETAIL_ERRORS = {
    "sex": "Choose girl or boy, or leave it blank",
    "weight_at_birth_g": "Enter a birth weight between 100 g and 10 kg",
    "length_at_birth_cm": "Enter a birth length between 15 and 80 cm",
    "weeks_at_birth": "Enter weeks at birth between 20 and 45",
    "feeding": "Choose nursing, bottle or both, or leave it blank",
    "tracking": "A tracker setting could not be read",
    "doctor": "Check the doctor's name and number. A number needs digits, such as 671-555-0100",
    "birth_time": "Enter the time of birth as hours and minutes, or leave it blank",
    "expecting_member": "Choose a parent in this baby's family",
    "expecting_confirmed": "Say whether who's expecting is confirmed",
    "labor_rule": "Choose contractions 2 to 15 minutes apart, lasting 1 to 3 minutes, for 1 to 4 hours",
    "hospital": "Check what you copied from the hospital papers. Apgar is 0 to 10, and a weight 100 g to 10 kg",
    "bottle": "Enter how much you make per bottle, in mL or oz",
}


def child_details(stored, sent):
    """A key that was sent changes and null clears it. Anything unsent stays, so a client that doesn't know a key can't lose it."""
    try:
        given = ChildDetails.model_validate(sent or {}).model_dump(mode="json", exclude_unset=True)
    except ValidationError as error:
        raise HTTPException(422, CHILD_DETAIL_ERRORS[str(error.errors()[0]["loc"][0])]) from None
    result = dict(stored)
    for key, value in given.items():
        if key == "doctor":
            if value is not None and "after_hours_phone" not in value and isinstance(result.get("doctor"), dict):
                # Builds before #893 send the name and office number only, so an after-hours number they can't show stays.
                value = {**value, "after_hours_phone": result["doctor"].get("after_hours_phone")}
            value = contact_fields(value)
        if value is None:
            result.pop(key, None)
        elif key == "hospital":
            # Field by field, like tracking, so a phone that hasn't got the other parent's answers yet changes only what
            # it sent: a value sets a field, null (or a blank place or notes) takes that one field off, and only `hospital: null` clears it all.
            hospital = {**result.get(key, {}), **value}
            for field in sent["hospital"]:
                if field in HospitalDetails.model_fields and field not in value:
                    hospital.pop(field, None)
            if hospital:
                result[key] = hospital
            else:
                result.pop(key, None)
        else:
            result[key] = {**result.get(key, {}), **value} if key == "tracking" else value
    if len(result.get("tracking", {})) > MAX_TRACKERS:
        raise HTTPException(422, CHILD_DETAIL_ERRORS["tracking"])
    return result


async def check_expecting(db, sent, space_id, user_id, personal_space_id):
    """Who's expecting is said by a parent of the baby's own space, about a parent there (or, in her personal
    space, by and about its owner). Checked only when it's sent, so a parent leaving later doesn't stop anyone
    saving the rest of the profile."""
    if not isinstance(sent, dict) or not {"expecting_member", "expecting_confirmed"} & sent.keys():
        return

    async def parent(person):
        if space_id == personal_space_id:
            return person == user_id
        return await db.scalar(select(BabySpaceMember.role).where(
            BabySpaceMember.space_id == space_id, BabySpaceMember.app_user_id == person,
            BabySpaceMember.status == "active")) == "parent"

    if not await parent(user_id):
        raise HTTPException(403, "Only a parent in this baby's family can say who's expecting")
    who = sent.get("expecting_member")
    if isinstance(who, str) and not await parent(who):
        raise HTTPException(422, CHILD_DETAIL_ERRORS["expecting_member"])


async def check_for_member(db, access, data, stored=None):
    """Whose visit it is: an active parent of the visit's family, or the caller in her personal space. Checked only when
    it's sent or changed, as check_expecting is, so a parent leaving later doesn't make the visit unsavable."""
    who = data.get("for_member")
    if who is None or who == stored:
        return
    if access.enabled and access.target.space.kind == "family":
        role = await db.scalar(select(BabySpaceMember.role).where(
            BabySpaceMember.space_id == access.target.id, BabySpaceMember.app_user_id == who,
            BabySpaceMember.status == "active"))
        if role == "parent" and access.target.role == "parent":
            return
    elif who == access.actor:
        return
    raise HTTPException(422, "Choose a parent in this family")


async def no_log_on_parents_visit(db, access, data, stored=None):
    """A caregiver's log never goes on a parent's own visit, or off one, which is theirs to see and not to change (Dec 10).
    Checked only when the link changes, as check_for_member is, so a log a parent put there stays the caregiver's to edit,
    and stays on the visit: a link a caregiver can't read is one they can't take off, so the stored one is kept."""
    link = data.get("event_id")
    if str(link) == str(stored) or not access.enabled or access.target.role != "caregiver":
        return data

    async def theirs(identifier):
        event = await db.get(BabyRecord, UUID(str(identifier)))
        return event is not None and event.space_id == access.target.id and parents_visit(event, access)

    if stored and await theirs(stored):
        return {**data, "event_id": stored}
    if link and await theirs(link):
        raise HTTPException(403, PARENTS_VISIT)
    return data


async def claimed_by_parent(db, access, row, data, child_id):
    """A caregiver's event a parent makes a visit for no baby, or puts a parent's words or papers on, is that parent's
    (Dec 10). Otherwise it would stay the caregiver's by who booked it, with the parent's words in it."""
    if (not access.enabled or row.kind != "event" or access.target.space.kind != "family" or access.target.role != "parent"
            or child_id is not None or not an_appointment(data) or data.get("for_member")):
        return data
    booked = await db.scalar(select(BabySpaceMember.role).where(
        BabySpaceMember.space_id == access.target.id, BabySpaceMember.app_user_id == row.app_user_id,
        BabySpaceMember.status == "active")) if row.app_user_id else None
    if booked == "parent":
        return data
    added = any(data.get(key) is not None and data.get(key) != row.data.get(key) for key in PARENT_WORDS) or bool(
        set(map(str, data.get("attachment_ids") or [])) - set(map(str, row.data.get("attachment_ids") or [])))
    became = row.child_id is not None or not an_appointment(row.data)
    return {**data, "for_member": access.actor} if became or added else data


# What only a parent writes on a visit: its private fields less whose it is, what it follows up, and the stamps the app and
# server add on their own (the app stamps the due date on any appointment it saves, so a rename would otherwise claim it).
PARENT_WORDS = VISIT_PRIVATE_FIELDS - set(VISIT_LINKS) - {"provider_default_at", "due_date_snapshot"}
DIAPER_TEXTURE_FIELDS = ("texture", "texture_note")


def record_response(row, access=None, child_ids=None, visit_links=frozenset(), hidden_attachments=frozenset(),
                    full=False):
    result = {
        key: getattr(row, key)
        for key in (
            "id",
            "kind",
            "title",
            "body",
            "child_id",
            "occurred_at",
            "data",
            "revision",
            "created_at",
            "updated_at",
        )
    }
    if getattr(access, "enabled", False) and access.client == "3":
        # "Logged by". None once that account is gone: a former member.
        result.update(space_id=str(row.space_id), generation=row.generation, created_by=row.app_user_id)
    # Both current client levels can read these fields even with family spaces disabled.
    if row.kind == "diaper" and getattr(access, "client", None) not in {"2", "3"} and isinstance(row.data, dict):
        result["data"] = {key: value for key, value in row.data.items() if key not in DIAPER_TEXTURE_FIELDS}
    if child_ids is not None and row.kind == "journal" and row.child_id not in child_ids:
        result["child_id"] = None
    if isinstance(result["data"], dict) and "own_event_id" in result["data"] and row.id not in visit_links:
        # Her own link to a family visit, read only where `readable_visit_events` keeps it.
        result["data"] = {key: value for key, value in result["data"].items() if key != "own_event_id"}
    if row.kind == "feeding" and not full and legacy_feed_reader():
        result["data"] = without_pauses(result["data"])
    from app.domains.baby.access import visit_response

    return translated(visit_response(row, result, access, hidden_attachments), row, access)


async def record_reply(db, row, access):
    await load_viewer_revisions(db, access, [row])
    readable = await readable_journal_children(db, [row], access)
    hidden = await caregiver_labor_attachments(db, [row], access)
    return record_response(row, access, readable, await readable_visit_events(db, [row], access), hidden)


# Clients that predate these fields omit them; only an explicit null clears one.
SOURCE_ADDITIONS = ("relevance", "suggested_category", "just_me", "user_text", "legacy_saved_text")
PATCH_ADDITIONS = {
    "event": ("medical_visit", "just_me", "provider_default_at", "provider_default", "paste_origin", "clinician_age", "doctor", "due_date_snapshot", "results", "result_status", "follow_up", "for_member", "from_visit"),
    "diaper": ("color", *DIAPER_TEXTURE_FIELDS, "attachment_ids"),
    "journal": ("event_id", "own_event_id", "just_me", "paste_origin", "concern", "moment", "caregivers", "birth_step", "water", "false_alarm", "check", "sent_home"),
    "collection": ("just_me",),
    "question": ("event_id",),
    "growth": ("event_id",),
    "custom": ("event_id", "own_event_id"),
    "milestone": ("caregivers",),
    "spit_up": ("attachment_ids",),
}


def reconciled_event(data, start):
    """An edited series' data without the changes to dates it no longer has; bad data is left to be refused."""
    try:
        return EventData.model_validate(data).without_orphans(start).model_dump(mode="json")
    except ValidationError:
        return data


# What a session's patch keeps when it leaves them out: fields an older build doesn't know, so its edit can't drop them.
SESSION_ADDITIONS = {"contraction": ("strength", "position")}


def kept_additions(current, patch, keys):
    data = dict(patch)
    for key in keys:
        if key not in data and key in current:
            data[key] = deepcopy(current[key])
    return data


def corrected_by_hand(current, patch):
    if "side" in patch and patch["side"] != current.get("side"):
        return True
    if "duration_minutes" not in patch:
        return False
    return number_in(patch["duration_minutes"]) != number_in(current.get("duration_minutes"))


def matches_feed_interval(start, end, minutes):
    """Manual replacements have no pauses. The phone rounds to hundredths of a minute."""
    duration = number_in(minutes)
    if duration is None or not 0 < duration <= 1440:
        return False
    # Half a hundredth of a minute plus one millisecond for JS timestamp precision.
    return abs((end - start).total_seconds() - duration * 60) <= 0.301


def feed_patch_data(current, patch):
    """Actions only change through feed-action, and their results follow from them.

    Changing a side or duration by hand is the exception: the parent knows better than the
    taps, so the feed becomes a plain finished entry that a late tap cannot overwrite.
    """
    # A new bottle and the rest of an earlier one are never both true, so the one she says now isn't refused over the old one.
    over = {"made" if patch.get("from_bottle") else None, "from_bottle" if patch.get("made") else None}
    data = kept_additions(current, patch, [key for key in ("state", "end_at", "contents", "made", "from_bottle", "attachment_ids") if key not in over])
    data.pop("actions", None)
    if not current.get("actions"):
        return data
    if corrected_by_hand(current, patch):
        return {**data, "state": "finished"}
    return {
        **data,
        "actions": deepcopy(current["actions"]),
        "side": current.get("side"),
        "duration_minutes": current.get("duration_minutes"),
    }


def session_patch_data(current, patch):
    """Taps, stops and a set end only change through session-action, and their results follow from them."""
    data = {key: value for key, value in patch.items() if key not in ("session_actions", "end_set")}
    if not current.get("session_actions"):
        return data
    kept = ("session_actions", "count", "end_at", "end_set")
    return {**data, **{key: deepcopy(current[key]) for key in kept if key in current}}


def visible_to(row, client):
    if legacy_client(client) and row.kind not in V1_KINDS:
        raise HTTPException(404, "Item unavailable")
    return row


def formula_bottle(data):
    """A formula bottle a leftover can come from: not breast milk, not nursing, not a leftover itself."""
    data = data if isinstance(data, dict) else {}
    return data.get("method") == "bottle" and data.get("contents") == "formula" and not data.get("from_bottle")


async def let_go_of_visit(db, access, event, generation, *also, keys=("event_id",), to=None):
    """A question or note about a visit stays, and so does a follow-up; only its link to the event goes, or moves to `to`."""
    for linked in await db.scalars(
        select(BabyRecord).where(
            (BabyRecord.space_id == event.space_id) if access.enabled else (
                (BabyRecord.app_user_id == event.app_user_id) & (BabyRecord.generation == generation)
            ),
            BabyRecord.deleted_at.is_(None),
            or_(*(BabyRecord.data[key].as_string() == str(event.id) for key in keys)),
            *also,
        )
    ):
        data = {key: value if key not in keys or value != str(event.id) else str(to)
                for key, value in linked.data.items() if to or key not in keys or value != str(event.id)}
        # A follow-up stays a medical visit without the visit it came from, as a category edit can't declassify one.
        linked.data = {**data, "medical_visit": True} if "from_visit" in linked.data.keys() - data.keys() else data
        linked.revision, linked.updated_at = linked.revision + 1, now()
        await touch(linked, access.grant(linked, kinds=False) if access.enabled else None)


async def pass_bottle_on(db, access, row, generation, *also):
    """The bottle's own feed is gone, or isn't one any more. What she drank from it stays, and one bottle stays one: the next
    feed from it stands for it, with nothing said to be made, so no hour starts. Any others are from that one."""
    here = (BabyRecord.space_id == row.space_id) if access.enabled else (
        (BabyRecord.app_user_id == row.app_user_id) & (BabyRecord.generation == generation))
    heir = await db.scalar(select(BabyRecord.id).where(
        here, BabyRecord.deleted_at.is_(None), BabyRecord.data["from_bottle"].as_string() == str(row.id), *also,
    ).order_by(BabyRecord.occurred_at, BabyRecord.id).limit(1))
    if heir is None:
        return
    await let_go_of_visit(db, access, row, generation, BabyRecord.id == heir, keys=("from_bottle",))
    await let_go_of_visit(db, access, row, generation, BabyRecord.id != heir, *also, keys=("from_bottle",), to=heir)


def no_event_link_from_legacy(client, data):
    if legacy_client(client) and (data or {}).get("event_id") is not None:
        raise HTTPException(422, "Update Håfa Baby to save this")


NOT_YET = "This can't be saved yet; it will try again"


def can_create(kind, client):
    if kind not in NEW_KINDS:
        return
    if legacy_client(client):
        raise HTTPException(422, "Update Håfa Baby to save this")
    if not new_kinds_enabled():
        # Retryable, so a client that shipped first keeps its entry queued.
        raise HTTPException(503, NOT_YET)


def user_timing(relevance):
    """Timing the parent set. Only extraction writes "source" timing with a quote."""
    return {**relevance, "origin": "user", "quote": None}


def app_record_data(kind, data):
    """A diaper's data as the app may write it: never with the care widget's mark (data.source "widget"), which only the
    widget's log sets and its Undo checks. Strip every submitted mark. record_change can preserve the
    stored mark on a photo-only change invisible to caregivers."""
    if kind != "diaper" or not isinstance(data, dict):
        return data
    return {key: value for key, value in data.items() if key != "source"}


def source_patch_data(current, patch):
    data = kept_additions(current, patch, SOURCE_ADDITIONS)
    stored, relevance = current.get("relevance"), data.get("relevance")
    if relevance is None and stored:
        # Clearing is a decision too: an empty user marker keeps reprocessing
        # from restoring the extracted timing. Timing filters never match it.
        data["relevance"] = user_timing({})
    elif isinstance(relevance, dict):
        data["relevance"] = (
            deepcopy(stored) if same_timing(relevance, stored) else user_timing(relevance)
        )
    return data


def same_timing(proposed, current):
    try:
        return timing_values(proposed) == timing_values(current or {})
    except ValidationError:
        return False


def timing_values(relevance):
    return SourceRelevance.model_validate(relevance).model_dump(exclude={"origin", "quote"})


def occurred_between(occurred_from, occurred_to):
    """Half-open, so consecutive days never share an entry. ``ix_baby_records_owner`` covers it."""
    if occurred_from is not None and occurred_to is not None and occurred_from >= occurred_to:
        raise HTTPException(422, "Choose a start before the end")
    conditions = []
    if occurred_from is not None:
        conditions.append(BabyRecord.occurred_at >= occurred_from)
    if occurred_to is not None:
        conditions.append(BabyRecord.occurred_at < occurred_to)
    return conditions


def with_files(access):
    """Records holding a file this reader may open (#990): the same rule as opening one, so a caregiver's list never
    says a diaper, a visit or an unshown milestone has the parents' photos. Their own uploads count on a milestone, the
    only place a caregiver adds any and the only one `visit_response` leaves them on. Labor entries and entries whose
    only files are labor-linked stay out (#1111) so pagination and totals remain exact."""
    ids = BabyRecord.data["attachment_ids"]
    readable = access.condition(BabyRecord, photos=True)
    if access.enabled and access.own_assets:
        readable = or_(readable, and_(BabyRecord.kind == "milestone", ids.has_any(array(sorted(access.own_assets)))))
    return [ids[0].isnot(None), readable, ~BabyRecord.data.contains({"private_recovery": True}),
            ~labor_record_condition(BabyRecord), has_non_labor_attachment(BabyRecord)]


async def cover_attachment_ids(db, access, ids):
    """Positive proof for a parent's cover, including feeds outside the requested child or page."""
    if not (wanted := as_uuids(ids)):
        return []
    scope = [access.condition(BabyAttachment)]
    if access.enabled:
        parent_spaces = [grant.id for grant in access.spaces if grant.role == "parent"]
        if not parent_spaces:
            return []
        scope.append(BabyAttachment.space_id.in_(parent_spaces))
    else:
        scope.append(or_(BabyAttachment.space_id.is_(None), BabyAttachment.space_id == access.personal_space_id))
    eligible = await db.scalars(select(BabyAttachment.id).where(
        *scope, BabyAttachment.id.in_(wanted), BabyAttachment.state == "ready",
        BabyAttachment.mime_type.startswith("image/"), ~on_a_feed(BabyAttachment),
    ))
    return sorted(map(str, eligible))


def revision_matches(row, revision):
    if row.revision != revision:
        raise HTTPException(409, "This item changed on another device; reload before saving")


@router.get("/bootstrap")
async def bootstrap(user: User, db: Database, request: Request):
    return await bootstrap_state(user, db, create=False, request=request)


async def tapped_row(db, access, generation, identifier):
    """The row a queued tap is for.

    An older phone can't see a row that moved to a family, and builds 34 and 35 read a 404 or 409 here,
    then a 404 on the row, as "removed", and drop the tap. They keep and retry on a 5xx, so a tap for a
    row that left this account's personal space waits there until the phone is updated and can follow it.
    """
    try:
        return await owned(db, BabyRecord, access, generation, identifier)
    except HTTPException as failure:
        if failure.status_code == 404 and access.enabled and access.client != "3" and await db.scalar(
                select(BabyMovedOut.record_id).where(BabyMovedOut.space_id == access.personal_space_id,
                                                     BabyMovedOut.record_id == identifier).limit(1)):
            raise HTTPException(503, {"code": "update_required"}, headers={"Retry-After": "300"}) from None
        raise


@router.post("/bootstrap")
async def initialize(user: User, db: Database, request: Request):
    return await bootstrap_state(user, db, create=True, request=request)


def shown_profile(member):
    """Her profile as her phone and her export read it."""
    return Profile.model_validate({**member.profile, "ask_search_age": search_age_choice(member)}).model_dump(exclude=SERVER_PROFILE_FIELDS)


async def bootstrap_state(user, db, *, create, request):
    access = None
    member = await db.get(BabyMembership, user.id, populate_existing=True)
    if not create and family_enabled() and member is not None and member.personal_space_id is None:
        raise HTTPException(409, "Open Baby to initialize your personal space")
    if family_enabled() and member is not None:
        access = await access_for(db, user.id, client=request.headers.get("X-Baby-Client"),
                                  write=create, bootstrap=True, active=False)
        member = access.member
    elif create:
        await lock_owner(db, user.id)
        member = await db.get(BabyMembership, user.id, populate_existing=True)
    if member is None:
        if not create:
            raise HTTPException(409, "Open Baby to initialize your private space")
        member = BabyMembership(
            app_user_id=user.id,
            generation=1,
            status="active",
            consent_epoch=0,
            profile=Profile(display_name=user.first_name or "").model_dump(),
        )
        db.add(member)
        await db.flush()
    if create:
        # GET stays read-only. Every creation site provisions through its write path.
        from app.domains.baby.spaces import ensure_personal_space

        await ensure_personal_space(db, member)
    if family_enabled() and access is None:
        access = await access_for(db, user.id, client=request.headers.get("X-Baby-Client"),
                                  write=create, bootstrap=True, active=False)
    from app.domains.baby.provider import BabyProvider

    children = (
        await db.scalars(
            select(BabyChild)
            .where(
                access.condition(BabyChild) if access else (
                    (BabyChild.app_user_id == user.id) & (BabyChild.generation == member.generation)
                ),
                BabyChild.deleted_at.is_(None),
            )
            .order_by(BabyChild.name)
        )
        if member.status == "active"
        else []
    )
    children, today = list(children), None
    if access and access.enabled:
        # Each baby's shared list, and the copy builds 61 to 76 read as hers. Only a POST from a phone that sees her
        # families writes: it gives a baby its list from the parents' own picks the first time, and keeps the copy this
        # answer sends. A build below client 3 sees only her own space, and its copy stays as it was.
        babies = [row for row in children if is_parent(access, row)]
        today = (await mirror_into(db, access, member, babies) if create and access.client == "3"
                 else await today_lists(db, access, babies))
    contacts = await contacts_for(db, member)
    profile = shown_profile(member)
    if today is not None and access.client == "3":
        profile["today_photos"] = mirrored(babies, today)
    elif profile.get("today_photos"):
        from types import SimpleNamespace

        reader = access or SimpleNamespace(actor=user.id, enabled=False)
        hidden_labor = await labor_linked_ids(
            db, reader, member.generation, [item["id"] for item in profile["today_photos"] if isinstance(item, dict) and item.get("id")]
        )
        if hidden_labor:
            profile["today_photos"] = [item for item in profile["today_photos"] if item.get("id") not in hidden_labor]
    provider = BabyProvider()
    result = {
        "profile": profile,
        # Always here, so a phone can tell this API keeps them: an older one would drop them, and the app hides the fields until it sees this.
        # Her own profile copy, which is what a build before #875 shows and sends back (see patch_contacts).
        "contacts": own(member).older,
        # The contacts a newer build shows, the family's for its parents, and what PATCH /care-contacts saves against.
        # Since #905 it has the people to call too (`people`), beside the doctor and delivery every build reads.
        # A phone offers the after-hours number, and says they're the family's, only when it sees this, and saves only
        # there, so an older API turns its save down instead of dropping part of it.
        "care_contacts": contacts.body(),
        "visit_import_available": True,
        "video_uploads_available": member.status == "active" and await video_uploads_enabled(db) and storage.available(),
        "children": [child_response(row, access, today) for row in children],
        "generation": member.generation,
        "active": member.status == "active",
        "ai_available": provider.enabled,
        "dictation": {
            "available": member.status == "active" and provider.dictation_available,
            "max_seconds": DICTATION_SESSION_SECONDS,
            "max_bytes": DICTATION_MAX_BYTES,
        },
        # Present only while the new Ask is on: the disclosure version the app must show.
        "ask_consent_version": ASK_CONSENT_VERSION if ask_v2_on(user.id) else None,
        # The same, for an app that asks whether a web search may include her baby's rough age.
        "ask_search_age_choice": ask_v2_on(user.id),
    }
    result["ask"] = {"max_question_chars": ASK_MAX_QUESTION_CHARS}
    if push_enabled():
        # Only with the flag on, so a phone reads nothing else about it and asks nothing of it until then.
        from app.domains.baby.push import device_routines_ready

        result["reminders"] = {"push": True, "family_news": True, **({"routines": True} if await device_routines_ready(db) else {})}
    if access and access.client == "3":
        families = [g.id for g in access.spaces if g.space.status == "active" and g.space.kind == "family"]
        # Everyone who has been in this account's families, since what someone logged stays after they leave.
        people = (await db.execute(select(BabySpaceMember.app_user_id, BabyMembership.profile["display_name"].as_string(),
                                          BabySpaceMember.space_id, BabySpaceMember.role, BabySpaceMember.status)
            .join(BabyMembership, BabyMembership.app_user_id == BabySpaceMember.app_user_id)
            .where(BabySpaceMember.space_id.in_(families)))).all() if families else []
        # Each family's parents, so a caregiver's phone can say who changes a parent's own visit (Dec 10).
        parents = {space: sorted(actor for actor, _, held, role, status in people if held == space and role == "parent" and status == "active")
                   for space in families}
        if today is not None:
            # Today's photos are the baby's, shared by its parents (today.py). An API rolled back from it, or one
            # before migration 073, never says so.
            result["shared_today"] = True
        from app.domains.baby.invites import membership_keys

        keys = await membership_keys(db, access)
        result.update(personal_space_id=str(member.personal_space_id), spaces=[{
            "id": str(g.id), "kind": g.space.kind, "role": g.role,
            "generation": g.generation, "access_version": g.access_version,
            **({"parents": parents[g.id]} if g.id in parents else {}),
            **({"membership_key": keys[g.id]} if g.id in keys else {}),
        } for g in access.spaces if g.space.status == "active"], people={actor: name or "" for actor, name, *_ in people})
        if await trash_available(db):
            # Only from an API that keeps deletions, so a phone shows Recently Deleted only where there's one.
            result["recently_deleted"] = {"days": TRASH_DAYS, "deleted_entry_photos": True}
        # Someone already in a family keeps its row, whatever the rehearsal's list says.
        if not families and not family_open_to(user.id):
            result["family_available"] = False
        if (
            can_resolve_labor_associations(access, request.headers)
            and await labor_storage_available(db)
        ):
            # Read-only labor association and link-refresh availability; never advertises or enables writes.
            result["labor_links_available"] = True
    if create and access:
        personal = next(g for g in access.spaces if g.id == member.personal_space_id)
        await touch(personal.space, personal)
    # Only the POST, under the owner lock. GET stays read-only, and every build opens with the POST.
    if create and request.headers.get("X-Baby-Client") != "3":
        from app.domains.baby.invites import note_older_client

        await note_older_client(db, member)
    await db.commit()
    return result


@router.post("/enroll")
async def enroll(user: User, db: Database, generation: Generation, request: Request):
    access = await access_for(db, user.id, client=request.headers.get("X-Baby-Client"),
                              space_id=request.headers.get("X-Baby-Space"),
                              generation=generation, write=True, active=False)
    member = access.member
    if member.status == "deleted":
        member.status = "active"
        member.profile = Profile().model_dump()
        member.updated_at = now()
    from app.domains.baby.spaces import ensure_personal_space

    await ensure_personal_space(db, member)
    if access.enabled:
        personal = next(g for g in access.spaces if g.id == member.personal_space_id)
        await touch(personal.space, personal)
    await db.commit()
    return {"generation": member.generation, "active": True}


@router.patch("/profile/contacts")
async def patch_contacts(body: CareContactsPatch, user: User, db: Database, generation: Generation,
                         destination: ContactsDestination = None, access: Access = None):
    """What builds before #875 save: each contact's name and office number, as they show them, from her own profile copy.
    Only the fields that differ from that copy are applied, to the same record a newer build saves to (contacts.py),
    and then to the copy. It never touches an after-hours number, which these builds don't know about.

    A newer build saves a draft here only when it was typed against an API without /care-contacts, and it names the
    record the draft was typed for (`X-Baby-Contacts-Destination`), since by now that may not be the record a save goes
    to: `personal` writes only her own copy, never a family's, and a family's id has to be the family she's an active
    parent of now, or nothing is saved (409, with what a save goes to now). That family's record is then the only one
    written, since a copy in her profile would outlive her place there. Builds 47 and 49 send no header."""
    access.check_generation(generation)
    family = None
    if destination is not None and destination != "personal":
        try:
            family = UUID(destination)
        except ValueError:
            raise HTTPException(422, "X-Baby-Contacts-Destination is personal or a family's id") from None
    current = None if destination == "personal" else await contacts_for(db, access.member, lock=True)
    if family and current.space_id != family:
        raise HTTPException(409, {"code": "contacts_changed", **current.body()})
    member = await db.get(BabyMembership, access.member.app_user_id, with_for_update=True, populate_existing=True)
    mine = own(member)
    changes = legacy_changes(mine.older, body, sorted(body.model_fields_set & set(CONTACT_KEYS)))
    if not changes:
        return (current if family else mine).older
    if current and current.space_id:
        saved = await save(db, member, current, patched(current.contacts, changes))
    if not family:
        saved = await save(db, member, mine, patched(mine.contacts, changes))
    if access.enabled:
        personal = next(g for g in access.member_spaces if g.id == member.personal_space_id)
        await touch(personal.space, personal)
    await db.commit()
    return saved.older


@router.patch("/care-contacts")
async def change_contacts(body: CareContactsChange, user: User, db: Database, generation: Generation,
                          access: Access = None):
    """The doctor and delivery contacts, away from the profile save and its AI consent rules: the family's for its
    parents, otherwise her own. Only the fields sent change. A save made against an older revision or epoch (069
    reverted and run again), or someone else's record, is turned down with what's there now, so nobody's change is
    quietly undone. A build since #905 sends the people to call whole, and the doctor and delivery follow from them."""
    access.check_generation(generation)
    member = access.member
    current = await contacts_for(db, member, lock=True)
    if (current.space_id != body.space_id or current.epoch != body.expected_epoch or current.revision != body.expected_revision
            or (not current.revision and body.seed != current.seed())):
        raise HTTPException(409, {"code": "contacts_changed", **current.body()})
    if body.people is not None:
        people = body.people.model_dump(mode="json")
        try:
            listed = relisted(current.contacts, people["entries"], people["call_sheet"])
        except Refused as refused:
            raise HTTPException(422, str(refused)) from None
        saved = await save(db, member, current, listed)
    else:
        changes = {key: None if (contact := getattr(body, key)) is None else contact.model_dump(mode="json", exclude_unset=True)
                   for key in body.model_fields_set & set(CONTACT_KEYS)}
        saved = await save(db, member, current, patched(current.contacts, changes))
    if access.enabled:
        personal = next(g for g in access.member_spaces if g.id == member.personal_space_id)
        await touch(personal.space, personal)
    await db.commit()
    return saved.body()


@router.patch("/profile")
async def patch_profile(body: ProfilePatch, user: User, db: Database, generation: Generation,
                        access: Access = None):
    access.check_generation(generation)
    member = access.member
    job_access = replace(access, spaces=access.member_spaces) if access.enabled else access
    sent_today = bool(body.model_fields_set & {"today_photos", "today_photos_by_child"})
    if "today_photos" in body.model_fields_set and body.today_photos is None:
        # Her list is a list, as Profile has it: refused before anything reads null as clearing it.
        raise HTTPException(422, "Choose valid profile settings")
    shared_today = await shared(db, access)
    # Only builds 61 to 76 send these now, and with Today shared they change each baby's shared list. A build below
    # client 3 sees only her own space, and only sends them in the seconds before its next bootstrap: its save is left out.
    older = shared_today and sent_today and access.client == "3"
    if older:
        await older_save(db, access, member, body)
    current_profile = Profile.model_validate(member.profile)
    values = {
        **current_profile.model_dump(),
        **body.model_dump(exclude_unset=True, exclude={"ai_consent_version", "acknowledge_ai_consent_version", "ask_search_age", "choose_ask_search_age"}),
    }
    if shared_today:
        # Her copy changes only with the shared lists, below: another screen's save leaves what her phones last read.
        values["today_photos"] = current_profile.model_dump()["today_photos"]
    elif body.today_photos_by_child is not None:
        # Merged into the stored list, which this write's lock on her account keeps from changing meanwhile. All or
        # nothing: if another phone's choices leave too little room, none of this one's are kept.
        values["today_photos"] = today_photos_with(current_profile.today_photos, body.today_photos_by_child)
        if len(values["today_photos"]) > LEGACY_TODAY_PHOTOS:
            raise HTTPException(422, LEGACY_TODAY_FULL)
    if not shared_today and values.get("today_photos"):
        hidden_labor = await labor_linked_ids(
            db, access, member.generation,
            [item["id"] if isinstance(item, dict) else item.id for item in values["today_photos"]],
        )
        if hidden_labor:
            values["today_photos"] = [
                item for item in values["today_photos"]
                if (item["id"] if isinstance(item, dict) else item.id) not in hidden_labor
            ]
    try:
        profile = Profile.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "Choose valid profile settings") from None
    if body.acknowledge_ai_consent_version is not None:
        if body.acknowledge_ai_consent_version != ASK_CONSENT_VERSION or not profile.ai_consent:
            raise HTTPException(422, "Review the current AI permission before accepting it")
        profile.ai_consent_version = ASK_CONSENT_VERSION
    if body.choose_ask_search_age is not None and not ask_v2_consented(profile.model_dump()):
        raise HTTPException(422, "Review the current AI permission before choosing this")
    if not profile.ai_consent:
        profile.auto_process_shares = False
        profile.ai_consent_version = 0
    previous_automatic = bool(
        member.profile.get("ai_consent") and member.profile.get("auto_process_shares")
    )
    if previous_automatic != bool(profile.ai_consent and profile.auto_process_shares):
        profile.auto_process_epoch += 1
    if profile.ai_consent != bool(member.profile.get("ai_consent")):
        member.consent_epoch += 1
        if not profile.ai_consent:
            jobs = await db.scalars(
                select(BabyImport).where(
                    BabyImport.app_user_id == user.id,
                    job_access.condition(BabyImport),
                    BabyImport.status.in_(["queued", "processing"]),
                )
            )
            for job in jobs:
                job.status, job.error, job.lease_token, job.lease_until = (
                    "cancelled",
                    "AI permission was withdrawn. Your original source is saved.",
                    None,
                    None,
                )
                await touch(job, job_access.grant(job) if access.enabled else None)
                source = await db.get(BabyRecord, job.record_id)
                if (
                    source
                    and ((source.space_id == job.space_id and source.generation == job.generation)
                         if access.enabled else (source.app_user_id == user.id and source.generation == generation))
                    and source.deleted_at is None
                ):
                    source.data = {**source.data, "status": "cancelled"}
                    source.revision, source.updated_at = source.revision + 1, now()
                    await touch(source, job_access.grant(source) if access.enabled else None)
    # Anything a later release stored stays, so rolling back to this one and saving loses none of it.
    member.profile, member.updated_at = {**member.profile, **profile.model_dump()}, now()
    if body.choose_ask_search_age is not None:  # After the epoch above has moved, if AI was turned on in this same save.
        member.profile = {**member.profile, "ask_search_age": body.choose_ask_search_age, "ask_search_age_epoch": member.consent_epoch}
    if not profile.auto_process_shares:
        from app.domains.baby.share_models import BabyShareCapture
        from app.domains.baby.share_router import share_schema_available

        if await share_schema_available(db):
            deferred = await db.scalars(
                select(BabyShareCapture).where(
                    BabyShareCapture.app_user_id == user.id,
                    job_access.condition(BabyShareCapture),
                    BabyShareCapture.status == "deferred",
                )
            )
            for receipt in deferred:
                receipt.status = "saved"
                await touch(receipt, job_access.grant(receipt) if access.enabled else None)
        # Turning off automatic processing does not revoke a deliberately
        # requested manual import. Fence only automatic jobs, including leases.
        automatic_jobs = await db.scalars(
            select(BabyImport).where(
                BabyImport.app_user_id == user.id,
                job_access.condition(BabyImport),
                BabyImport.status.in_(["queued", "processing"]),
                BabyImport.request["automatic"].as_boolean().is_(True),
            )
        )
        for job in automatic_jobs:
            job.status, job.error, job.lease_token, job.lease_until = (
                "cancelled",
                "Automatic processing was turned off. Your original is saved.",
                None,
                None,
            )
            await touch(job, job_access.grant(job) if access.enabled else None)
            source = await db.get(BabyRecord, job.record_id)
            if (
                source
                and ((source.space_id == job.space_id and source.generation == job.generation)
                     if access.enabled else (source.app_user_id == user.id and source.generation == generation))
                and source.deleted_at is None
            ):
                source.data = {**source.data, "status": "cancelled"}
                source.revision, source.updated_at = source.revision + 1, now()
                await touch(source, job_access.grant(source) if access.enabled else None)
    # Just me from now on (#989): a phone's share extension still holding a family credential would keep posting there,
    # including one that hasn't opened Baby since. Those stop now, and each phone asks again for where she wants shares.
    if access.enabled and current_profile.new_entries_shared and not profile.new_entries_shared:
        from app.domains.baby.share_models import BabyShareCredential
        from app.domains.baby.share_router import share_schema_available

        families = {g.id: g for g in access.member_spaces if g.id != member.personal_space_id}
        if families and await share_schema_available(db):
            for credential in await db.scalars(select(BabyShareCredential).where(
                    BabyShareCredential.app_user_id == access.actor, BabyShareCredential.space_id.in_(families),
                    BabyShareCredential.revoked_at.is_(None))):
                credential.revoked_at = now()
                await touch(credential, families[credential.space_id])
    if older:
        # What the older build reads back and keeps: the shared lists as they are now.
        await mirror_into(db, access, member, await her_babies(db, access))
    if access.enabled:
        personal = next(g for g in access.member_spaces if g.id == member.personal_space_id)
        await touch(personal.space, personal)
    await db.commit()
    if current_profile.ai_consent and not profile.ai_consent:
        clear_retry_cache(user.id)
    return shown_profile(member)


@router.get("/children")
async def children(user: User, db: Database, access: Access = None):
    rows = await db.scalars(
        select(BabyChild)
        .where(
            access.condition(BabyChild),
            BabyChild.deleted_at.is_(None),
        )
        .order_by(BabyChild.name)
    )
    return {"items": await child_responses(db, access, rows)}


@router.get("/children/roster")
async def child_roster(user: User, db: Database, access: Access = None):
    """The family's active children as a parent reviews them before adding one, with the proof to save against."""
    if not access.enabled or access.target is None:
        raise HTTPException(422, "Choose a Baby space")
    if access.target.role != "parent":
        raise HTTPException(403, "Only a parent can create a child profile")
    rows, proof = await roster_snapshot(db, access)
    return {"space_id": access.target.id, "generation": access.target.generation, "roster": proof,
            "items": [child_response(row, access) for row in rows], "create_enabled": roster_create_enabled()}


@router.post("/children")
async def create_child(body: ChildCreate, user: User, db: Database, generation: Generation,
                       access: Access = None):
    member = access.member
    details = child_details({}, body.details)
    # Hashed only when there are some, so a retry from before this field still matches its row.
    fingerprint = digest(body.model_dump(mode="json", exclude={"details", "roster"}) | ({"details": details} if details else {}))
    if not access.enabled:
        access.check_generation(generation)
    if access.enabled and access.target.role != "parent":
        raise HTTPException(403, "Only a parent can create a child profile")
    prior = await db.get(BabyChild, body.id)
    if prior:
        if access.enabled:
            access.grant(prior)
        if (
            (not access.enabled and (prior.app_user_id != user.id or prior.generation != generation))
            or prior.creation_hash != fingerprint
        ):
            raise HTTPException(409, "This save identity was already used")
        if prior.deleted_at:
            raise HTTPException(410, "This child profile was removed; create a new profile")
        return (await child_responses(db, access, [prior]))[0]
    access.check_generation(generation)
    if access.enabled:
        await check_roster(db, access, body.roster)
    elif body.roster is not None:
        raise HTTPException(409, {"code": ROSTER_CHANGED, "message": "Check the family's children, then save again"})
    count = await db.scalar(
        select(func.count())
        .select_from(BabyChild)
        .where(
            access.condition(BabyChild),
            (BabyChild.space_id == access.target.id) if access.enabled else True,
            BabyChild.deleted_at.is_(None),
        )
    )
    if count >= 30:
        raise HTTPException(422, "Child profile limit reached")
    space_id = access.target.id if access.enabled else member.personal_space_id
    await check_expecting(db, body.details, space_id, user.id, member.personal_space_id)
    if body.due_date and not body.birth_date and "expecting_member" not in details:
        # Whoever adds a pregnancy is probably her, but not certainly: the family is asked to confirm.
        details = {**details, "expecting_member": user.id, "expecting_confirmed": False}
    row = BabyChild(
        **body.model_dump(exclude={"details", "roster"}),
        details=details,
        app_user_id=user.id,
        space_id=space_id,
        generation=generation,
        revision=1,
        creation_hash=fingerprint,
    )
    db.add(row)
    await touch(row, access.target)
    await db.commit()
    return (await child_responses(db, access, [row]))[0]


@router.patch("/children/{identifier}")
async def patch_child(
    identifier: UUID, body: ChildPatch, user: User, db: Database, generation: Generation,
    access: Access = None,
):
    access.check_generation(generation)
    if access.enabled and access.target.role != "parent":
        raise HTTPException(403, "Only a parent can edit a child profile")
    row = await owned(db, BabyChild, access, generation, identifier)
    revision_matches(row, body.revision)
    details = child_details(row.details, body.details)
    await check_expecting(db, body.details, row.space_id, user.id, access.member.personal_space_id)
    values = {**child_response(row), **body.model_dump(exclude_unset=True, exclude={"revision", "details"})}
    values.pop("revision", None)
    values.pop("details", None)
    try:
        valid = ChildCreate.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "Enter valid child details") from None
    for key in ("name", "birth_date", "due_date"):
        setattr(row, key, getattr(valid, key))
    row.details = details
    row.revision += 1
    await touch(row, access.target)
    await db.commit()
    return (await child_responses(db, access, [row]))[0]


async def child_association_holders(db, access, child):
    """Live private labor originals pointing at this child whose authors still parent it, read under its row lock (#1114).

    The ordinary delete loop resends records with a direct child_id. Association-only links
    need an explicit resend even in the same personal space. Recompute after relocking.
    """
    if not access.enabled or not await labor_storage_available(db):
        return None
    link = BabyLaborAssociation
    personal = aliased(BabySpaceMember)
    rows = await db.scalars(
        select(BabyRecord)
        .join(link, link.record_id == BabyRecord.id)
        .join(BabySpaceMember, (BabySpaceMember.space_id == link.child_space_id)
              & (BabySpaceMember.app_user_id == link.app_user_id))
        .join(personal, (personal.space_id == link.personal_space_id) & (personal.app_user_id == link.app_user_id))
        .join(BabyMembership, BabyMembership.app_user_id == link.app_user_id)
        .join(BabySpace, BabySpace.id == link.personal_space_id)
        .where(
            link.child_id == child.id, link.child_space_id == child.space_id,
            link.child_generation == child.generation,
            BabyRecord.child_id.is_(None),
            BabySpaceMember.status == "active", BabySpaceMember.role == "parent",
            personal.status == "active", personal.role == "parent",
            BabyMembership.status == "active", BabyMembership.personal_space_id == link.personal_space_id,
            BabyMembership.generation == link.personal_generation,
            BabySpace.status == "active", BabySpace.kind == "personal", BabySpace.created_by == link.app_user_id,
            BabySpace.generation == link.personal_generation,
            BabyRecord.app_user_id == link.app_user_id, BabyRecord.space_id == link.personal_space_id,
            BabyRecord.generation == link.personal_generation, BabyRecord.deleted_at.is_(None),
        ).execution_options(populate_existing=True)
    )
    return [(row.id, row.space_id) for row in rows if is_labor_record(row)]


async def release_child_associations(db, access, child, holders):
    """Detach every private labor link to a deleted child and resend each live original to its author only.

    The originals stay in their personal spaces unchanged apart from the revision. Links are dropped rather than
    cleared, so no later save can bring one back. Stale links of former parents go without touching their feeds.
    """
    if holders is None:
        return
    if holders:
        spaces = {grant.id: grant for grant in access.locked_spaces}
        for original in await db.scalars(
            select(BabyRecord).where(BabyRecord.id.in_([record_id for record_id, _ in holders]))
            .order_by(BabyRecord.id).with_for_update().execution_options(populate_existing=True)
        ):
            original.revision, original.updated_at = original.revision + 1, now()
            await touch(original, spaces[original.space_id])
    await db.execute(delete(BabyLaborAssociation).where(BabyLaborAssociation.child_id == child.id))


@router.delete("/children/{identifier}", status_code=204)
async def delete_child(
    identifier: UUID,
    user: User,
    db: Database,
    generation: Generation,
    revision: Annotated[int, Query(ge=1)],
    client: Client = None,
    access: Access = None,
):
    for attempt in range(2):
        access.check_generation(generation)
        row = await owned(db, BabyChild, access, generation, identifier)
        revision_matches(row, revision)
        if access.enabled and access.target.role != "parent":
            raise HTTPException(403, "Only a parent can delete a child profile")
        holders = await child_association_holders(db, access, row)
        missing = {space_id for _, space_id in (holders or ())} - {grant.id for grant in access.locked_spaces}
        if not missing:
            break
        if attempt:
            raise AccessChanged()
        # Another parent's private entries point at this child: start over, locking their spaces in order too.
        target_id = access.target.id
        await db.rollback()
        access = await access_for(db, access.actor, client=client, space_id=target_id,
                                  write=True, extra_space_ids=missing)
    await release_child_associations(db, access, row, holders)
    for model in (BabyRecord, BabyConversation):
        for item in await db.scalars(
            select(model).where(
                access.condition(model),
                ((model.space_id == row.space_id) if model is BabyRecord else (model.app_user_id == user.id))
                if access.enabled else True,
                model.child_id == identifier,
            )
        ):
            item.child_id, item.updated_at = None, now()
            if model is BabyRecord:
                item.revision += 1
            await touch(item, access.grant(item) if access.enabled else None)
    # Pending imports and open conversations cannot reattach a deleted child.
    for job in await db.scalars(
        select(BabyImport).where(
            access.condition(BabyImport),
            (BabyImport.space_id == row.space_id) if access.enabled else True,
        )
    ):
        if job.request.get("child_id") == str(identifier):
            job.request = {**job.request, "child_id": None}
            await touch(job, access.grant(job) if access.enabled else None)
    row.deleted_at, row.name, row.birth_date, row.due_date, row.details = now(), "", None, None, {}
    row.revision += 1
    await touch(row, access.target)
    from app.domains.baby.care_credentials import revoke_for_children

    await revoke_for_children(db, [identifier])
    await settle_running_feeds(db, access, generation, None)
    await db.commit()
    return Response(status_code=204)


async def record_list(
    db,
    owner,
    generation,
    kind,
    child_id,
    q,
    limit,
    offset,
    *,
    kinds=None,
    include_general=False,
    collection_id=None,
    topic=None,
    uncategorized=False,
    conditions=(),
    order=None,
    extra=None,
    client=None,
    headers=None,
):
    if kind is not None and kinds is not None:
        raise HTTPException(422, "Choose kind or kinds, not both")
    if uncategorized:
        if collection_id is not None:
            raise HTTPException(422, "Choose a collection or Uncategorized, not both")
        if (kind is not None and kind != "source") or (
            kinds and any(value != "source" for value in kinds)
        ):
            raise HTTPException(422, "Uncategorized contains sources; choose source records")
    record_ids = None
    if collection_id is not None:
        collection = await owned(db, BabyRecord, owner, generation, collection_id)
        if collection.kind != "collection":
            raise HTTPException(404, "Item unavailable")
        if (kind is not None and kind != "source") or (
            kinds and any(value != "source" for value in kinds)
        ):
            raise HTTPException(422, "Collections contain sources; choose source records")
        try:
            record_ids = CollectionData.model_validate(collection.data).record_ids
        except ValidationError:
            raise HTTPException(422, "This collection needs review before opening") from None
        kind = "source"
    if child_id:
        await owned(db, BabyChild, owner, generation, child_id)
    query = records_query(
        owner,
        generation,
        kind=kind,
        child_id=None if include_general else child_id,
        q=q,
        record_ids=record_ids,
        topic=topic,
        uncategorized=uncategorized,
    )
    if kinds:
        query = query.where(BabyRecord.kind.in_(kinds))
    if child_id and include_general:
        query = query.where(or_(BabyRecord.child_id == child_id, BabyRecord.child_id.is_(None)))
    if legacy_client(client):
        query = query.where(BabyRecord.kind.in_(V1_KINDS))
    for condition in conditions:
        query = query.where(condition)
    total = await db.scalar(select(func.count()).select_from(query.subquery()))
    rows = list(await db.scalars(
        query.order_by(*(order or ()), BabyRecord.occurred_at.desc(), BabyRecord.id)
        .limit(limit + 1)
        .offset(offset)
    ))
    # Whether there's more is read with the page, not from the count before it: under Read Committed a row saved
    # between the two would end a phone's read early, and it would drop what it didn't see (#991).
    has_more = len(rows) > limit
    rows = rows[:limit]
    readable = await readable_journal_children(db, rows, owner)
    links = await readable_visit_events(db, rows, owner)
    hidden = await caregiver_labor_attachments(db, rows, owner)
    await load_viewer_revisions(db, owner, rows)
    # Only a capable author's own private Checks gain a saved time; every other item is unchanged.
    times = await resolve_labor_check_times(db, rows, owner, headers=headers) if headers is not None else {}
    return {
        "items": [attach_labor_check_time(record_response(row, owner, readable, links, hidden), row, times)
                  for row in rows],
        # Raised only by a page that has rows: an empty one past the end says nothing about how many there are.
        "total": max(total, offset + len(rows) + has_more) if rows else total,
        "has_more": has_more,
        **(extra or {}),
    }


async def timing_context(db, owner, member, child_id, pregnancy_week, baby_age_weeks):
    """Where the parent is now: an explicit week/age, or one child's due/birth date."""
    if pregnancy_week is not None and baby_age_weeks is not None:
        raise HTTPException(422, "Choose a pregnancy week or a baby age, not both")
    if pregnancy_week is not None:
        return {"stage": "pregnancy", "pregnancy_week": pregnancy_week, "basis": "query"}
    if baby_age_weeks is not None:
        return {"stage": "baby", "baby_age_weeks": baby_age_weeks, "basis": "query"}
    today = datetime.now(ZoneInfo(Profile.model_validate(member.profile).timezone)).date()

    def born(child):
        return child.birth_date is not None and child.birth_date <= today

    if child_id is not None:
        child = await owned(db, BabyChild, owner, member.generation, child_id)
    else:
        children = list(
            await db.scalars(
                select(BabyChild).where(
                    row_scope(BabyChild, owner, member.generation),
                    BabyChild.deleted_at.is_(None),
                    or_(BabyChild.birth_date.is_not(None), BabyChild.due_date.is_not(None)),
                )
            )
        )
        # The ongoing pregnancy is what "now" means beside older siblings.
        expecting = [
            item
            for item in children
            if not born(item)
            and item.due_date is not None
            and 280 - (item.due_date - today).days <= LATEST_PREGNANCY_DAYS
        ]
        if len(expecting) == 1:
            children = expecting
        if len(children) > 1:
            raise HTTPException(422, "Choose which child to show timing for")
        child = children[0] if children else None
    if child is None or not (child.birth_date or child.due_date):
        raise HTTPException(422, "Add a due date or birth date to see what is relevant now")
    timing = child_timing(child, today)
    if timing is None:
        raise HTTPException(
            422,
            "Add a due date to see what is relevant now"
            if child.due_date is None
            else "Add the birth date to see what is relevant now",
        )
    return {"child_id": str(child.id), "basis": "child", "today": today.isoformat(), **timing}


@router.get("/records")
async def records(
    user: User,
    db: Database,
    request: Request,
    client: Client = None,
    kind: Kind | None = None,
    kinds: KindsFilter = None,
    child_id: UUID | None = None,
    include_general: bool = False,
    collection_id: UUID | None = None,
    uncategorized: bool = False,
    topic: Annotated[str | None, Query(min_length=1, max_length=80)] = None,
    q: Annotated[str | None, Query(max_length=300)] = None,
    timing: Literal["now", "upcoming"] | None = None,
    timing_child_id: UUID | None = None,
    pregnancy_week: Annotated[int | None, Query(ge=0, le=45)] = None,
    baby_age_weeks: Annotated[int | None, Query(ge=0, le=520)] = None,
    within_weeks: Annotated[int | None, Query(ge=1, le=104)] = None,
    stage: Stage | None = None,
    occurred_from: AwareDatetime | None = None,
    occurred_to: AwareDatetime | None = None,
    event_id: UUID | None = None,
    files: bool = False,
    cover: bool = False,
    unassigned: bool = False,
    limit: Limit = 30,
    offset: Offset = 0,
    access: Access = None,
):
    member = access.member
    conditions, order, extra = occurred_between(occurred_from, occurred_to), None, None
    if files:
        conditions.extend(with_files(access))
    if unassigned:
        if child_id is not None:
            raise HTTPException(422, "Choose a child or No child assigned, not both")
        # No child assigned (#1207): entries on no baby, read past the phone's cache. A note or a visit counts only with
        # its photos or papers. Additive: an older API ignores it, and the phone filters the same way.
        conditions.extend([BabyRecord.child_id.is_(None), or_(BabyRecord.kind.not_in(("journal", "event")),
                                                               and_(*with_files(access)))])
    if event_id is not None:
        # What's on it in the spaces she's a parent of: a caregiver never reads a row's visit link, so no list of
        # them by visit either.
        helping = [grant.id for grant in access.spaces if grant.role == "caregiver"] if access.enabled else []
        linked = and_(BabyRecord.data["event_id"].as_string() == str(event_id),
                      *((BabyRecord.space_id.not_in(helping),) if helping else ()))
        # And her own private notes and logs from it, which only she reads: her notes while she's in its family, her
        # logs while she's a parent there (`may_link`).
        role = (await visit_roles(db, access, {event_id})).get(str(event_id))
        own_kinds = ["journal", "custom"] if role == "parent" else ["journal"] if role == "caregiver" else []
        own = and_(BabyRecord.data["own_event_id"].as_string() == str(event_id), BabyRecord.kind.in_(own_kinds),
                   BabyRecord.space_id == access.personal_space_id, BabyRecord.app_user_id == access.actor)
        conditions.append(or_(linked, *((own,) if own_kinds else ())))
    if stage is not None:
        conditions.append(stage_filter(stage))
    if timing == "now" and within_weeks is not None:
        raise HTTPException(422, "within_weeks works with timing=upcoming")
    if timing is not None:
        context = await timing_context(
            db, access, member, timing_child_id, pregnancy_week, baby_age_weeks
        )
        value = context.get("pregnancy_week", context.get("baby_age_weeks"))
        conditions.append(timing_filter(timing, context["stage"], value, within_weeks=within_weeks))
        if timing == "upcoming":
            order = [timing_bounds(context["stage"])[1].asc()]
        extra = {"timing": {"mode": timing, **context}}
    elif any(
        value is not None
        for value in (timing_child_id, pregnancy_week, baby_age_weeks, within_weeks)
    ):
        raise HTTPException(422, "Choose timing=now or timing=upcoming")
    page = await record_list(
        db,
        access,
        member.generation,
        kind,
        child_id,
        q,
        limit,
        offset,
        kinds=kinds,
        include_general=include_general,
        collection_id=collection_id,
        topic=topic,
        uncategorized=uncategorized,
        conditions=conditions,
        order=order,
        extra=extra,
        client=client,
        headers=request.headers,
    )
    if files and page.get("items"):
        # Linked media: strip any attachment ID also linked to a live labor entry so Photos & papers never surfaces it (#1111).
        candidate_ids = [
            identifier
            for item in page["items"]
            for identifier in (item.get("data") or {}).get("attachment_ids") or []
        ]
        hidden_labor = await labor_linked_ids(db, access, member.generation, candidate_ids)
        if hidden_labor:
            filtered = []
            for item in page["items"]:
                data = item.get("data") or {}
                kept_ids = [identifier for identifier in data.get("attachment_ids") or [] if identifier not in hidden_labor]
                if kept_ids:
                    filtered.append({**item, "data": {**data, "attachment_ids": kept_ids}})
            page["items"] = filtered
        if cover and (eligible := await cover_attachment_ids(db, access, set(candidate_ids) - hidden_labor)):
            page["cover_attachment_ids"] = eligible
    # Read after the rows, from lifecycle's now(): the clock every BabyRecord created_at is stamped with (on the API
    # host, not the database's). A phone marks "seen up to here" with it instead of its own clock. Additive, so older
    # builds ignore it.
    page["server_now"] = now()
    return page


@router.get("/search")
async def search(
    user: User,
    db: Database,
    q: Annotated[str, Query(min_length=1, max_length=300)],
    client: Client = None,
    kind: Kind | None = None,
    kinds: KindsFilter = None,
    child_id: UUID | None = None,
    include_general: bool = False,
    collection_id: UUID | None = None,
    uncategorized: bool = False,
    topic: Annotated[str | None, Query(min_length=1, max_length=80)] = None,
    occurred_from: AwareDatetime | None = None,
    occurred_to: AwareDatetime | None = None,
    limit: Limit = 30,
    offset: Offset = 0,
    access: Access = None,
):
    member = access.member
    conditions = occurred_between(occurred_from, occurred_to)
    return await record_list(
        db,
        access,
        member.generation,
        kind,
        child_id,
        q,
        limit,
        offset,
        kinds=kinds,
        include_general=include_general,
        collection_id=collection_id,
        topic=topic,
        uncategorized=uncategorized,
        conditions=conditions,
        client=client,
    )


@router.get("/care/summary")
async def care_days(
    user: User,
    db: Database,
    first: Annotated[date, Query(alias="from")],
    last: Annotated[date, Query(alias="to")],
    child_id: UUID | None = None,
    client: Client = None,
    access: Access = None,
):
    """Tracker's days and calendar dots. Without a child, the logs that have no child."""
    member = access.member
    if child_id:
        await owned(db, BabyChild, access, member.generation, child_id)
    zone = ZoneInfo(Profile.model_validate(member.profile).timezone)
    # Build 32 knows no events, contractions or kicks, so it gets no dots for them.
    marks = None
    if not legacy_client(client) and first <= last and (last - first).days < MAX_CUSTOM_DAYS:
        marks = await day_marks(db, access, member.generation, child_id, zone, first, last)
    try:
        return await care_summary(db, access, member.generation, child_id, zone, first, last, now(), marks)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None


@router.get("/care/stats")
async def care_range_stats(
    user: User,
    db: Database,
    window: Annotated[Literal["24h", "7d", "30d", "custom"], Query(alias="range")] = "7d",
    first: Annotated[date | None, Query(alias="from")] = None,
    last: Annotated[date | None, Query(alias="to")] = None,
    child_id: UUID | None = None,
    client: Client = None,
    access: Access = None,
):
    """Tracker's Stats view and the doctor summary: one range of totals, averages and days."""
    # Build 32 has no Stats; to it this route does not exist.
    if legacy_client(client):
        raise HTTPException(404, "Not found")
    member = access.member
    if child_id:
        await owned(db, BabyChild, access, member.generation, child_id)
    zone = ZoneInfo(Profile.model_validate(member.profile).timezone)
    at = now()
    try:
        if window == "24h":
            stats_range = rolling_24h(zone, at)
        elif window == "custom":
            if not first or not last:
                raise ValueError("Choose a start and an end")
            stats_range = custom_days(first, last, zone, at)
        else:
            stats_range = last_days(int(window[:-1]), zone, at)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    result = await care_stats(db, access, member.generation, child_id, zone, stats_range, spans=True, checkup=True)
    result = await session_stats(db, access, member.generation, child_id, zone, result, stats_range)
    return await own_log_stats(db, access, member.generation, zone, result, stats_range)


async def _get_labor_record(
    db,
    identifier: UUID,
    actor: str,
    client: str | None,
    headers,
):
    """Read a personal labor original under the membership lock so concurrent access loss fails closed."""
    for attempt in range(2):
        await db.rollback()
        try:
            locked_access = await access_for(
                db,
                actor,
                client="3",
                write=True,
                bootstrap=True,
                poll=True,
            )
            locked_row = await owned(
                db,
                BabyRecord,
                locked_access,
                locked_access.member.generation,
                identifier,
            )
            locked_visible = visible_to(locked_row, client)
            result = narrow_labor_links(
                await record_reply(db, locked_visible, locked_access),
                locked_visible,
                await parent_labor_links(db, [locked_visible], locked_access, headers),
            )
            # One migration 074 check for both projections.
            available = await labor_storage_available(db)
            projections = await resolve_labor_associations(
                db,
                [locked_visible],
                locked_access,
                headers=headers,
                storage_available=available,
            )
            times = await resolve_labor_check_times(
                db, [locked_visible], locked_access, headers=headers, storage_available=available)
            return attach_labor_check_time(
                attach_labor_association(result, locked_visible, projections), locked_visible, times)
        except AccessChanged:
            if attempt == 1:
                raise
        finally:
            await db.rollback()


@router.get("/records/{identifier}")
async def get_record(
    identifier: UUID,
    user: User,
    db: Database,
    request: Request,
    client: Client = None,
    access: Access = None,
):
    member = access.member
    row = await owned(db, BabyRecord, access, member.generation, identifier)
    visible = visible_to(row, client)
    if (
        can_resolve_labor_associations(access, request.headers)
        and visible.app_user_id == access.actor
        and visible.space_id == access.personal_space_id
        and is_labor_record(visible)
    ):
        return await _get_labor_record(db, identifier, access.actor, client, request.headers)
    return await record_reply(db, visible, access)


def pasted_replay(prior, body):
    """Replay only an identical attributed capture, keeping its first capture time and due-date snapshot."""
    origin = body.data.get("paste_origin")
    if not origin or origin != prior.data.get("paste_origin"):
        return False
    if origin.get("original"):
        # Re-intake is not an edit: keep the first source title/date/profile even on a cache-empty phone.
        return prior.kind == body.kind == "journal" and prior.body == body.body and prior.data == body.data
    if any(getattr(prior, key) != getattr(body, key) for key in ("kind", "title", "body", "child_id")):
        return False
    if not origin.get("original") and prior.occurred_at != body.occurred_at:
        return False
    return {k: v for k, v in prior.data.items() if k not in ("due_date_snapshot", "just_me")} == {k: v for k, v in body.data.items() if k not in ("due_date_snapshot", "just_me")}


@router.post("/visit-defaults/read")
async def visit_defaults(user: User, db: Database, generation: Generation, access: Access):
    """Read the explicitly selected saved provider snapshot in this space, including uncached history."""
    access.check_generation(generation)
    if access.enabled and access.target.role == "caregiver":
        return None
    conditions = [row_scope(BabyRecord, access, generation), BabyRecord.deleted_at.is_(None), BabyRecord.kind == "event", BabyRecord.data["provider_default"].as_boolean().is_(True)]
    if access.enabled:
        conditions.append(BabyRecord.space_id == access.target.id)
    row = await db.scalar(select(BabyRecord).where(*conditions).order_by(func.least(BabyRecord.data["provider_default_at"].as_float(), func.extract("epoch", BabyRecord.updated_at) * 1000).desc().nulls_last(), BabyRecord.updated_at.desc(), BabyRecord.id).limit(1))
    return {"doctor": row.data.get("doctor"), "location": row.data.get("location")} if row else None


@router.post("/records")
async def create_record(
    body: RecordCreateRequest,
    request: Request,
    user: User,
    db: Database,
    generation: Generation,
    client: Client = None,
    access: Access = None,
):
    # A private birth-day step from Build 85 becomes its author's own, once labor writes are on (#1114).
    if (replied := await build85_create(db, access, generation, body, request)) is not None:
        return replied
    return await save_record(db, body, user.id, generation, client, access, preserve_running=body.preserve_running_feed)


async def save_record(db, body, actor, generation, client, access, bound_child=None, widget=False, *,
                      replay_only=False, preserve_running=False):
    """A new record, idempotent by its ID. The care token's log route saves through this too.

    A care token passes its child: a retry then returns the row only while it is still that child's and the token
    person's, so a moved entry or another person's identical save is the conflict, not their row. Only it passes
    widget, which keeps its diaper's mark; any other save drops one.
    """
    can_create(body.kind, client)
    if not await kind_storable(db, body.kind):
        raise HTTPException(503, NOT_YET)
    no_event_link_from_legacy(client, body.data)
    pause_needs_reader(body.kind, body.data.get("actions"))
    if access.enabled and access.target.role == "caregiver" and body.kind not in CAREGIVER_KINDS:
        raise HTTPException(403, "This role cannot save this kind of item")
    caregiving = access.enabled and access.target.role == "caregiver"
    if caregiving and body.kind in HIDDEN_PHOTO_KINDS - {"milestone"} and body.data.get("attachment_ids"):
        raise HTTPException(403, {"diaper": "Only a parent can add photos to a diaper", "feeding": "Only a parent can add photos to a feed",
                                  "spit_up": "Only a parent can add photos to a spit-up"}
                            .get(body.kind, "Only a parent can add papers to a visit"))
    if caregiving and body.kind == "milestone" and any(
            str(value) not in access.own_assets for value in body.data.get("attachment_ids") or []):
        # A caregiver's milestone holds only their own photos; another's can't be re-attached to reach them (#988).
        raise HTTPException(403, "A caregiver can add only their own photos")
    if caregiving and body.data.get("caregivers"):
        raise HTTPException(403, "Only a parent can choose what caregivers see")
    if caregiving and body.kind == "event" and any(body.data.get(key) is not None for key in VISIT_LINKS):
        raise HTTPException(403, "Only a parent can say whose visit this is or what it follows up")
    if body.kind == "event" and body.data.get("completed_test"):
        if caregiving:
            raise HTTPException(403, "Only a parent can log a completed test")
        if body.occurred_at > now() + timedelta(minutes=1):
            raise HTTPException(422, "A completed test cannot be in the future")
        # A private copy recovered after a calendar move can no longer
        # reference the child. Its completed status still belongs to the test.
        personal = access.enabled and access.target.id == access.personal_space_id
        if ((not body.child_id and not personal) or body.data.get("category") != "appointment" or body.data.get("birth_record")
                or body.data.get("recurrence") or body.data.get("reminder_minutes")):
            raise HTTPException(422, "A completed test needs a single appointment without reminders and a child if shared")
    if caregiving and body.kind == "event" and body.data.get("birth_record"):
        raise HTTPException(403, "Only a parent can add the birth record")
    if body.kind == "event" and body.data.get("birth_record") and body.data.get("recurrence"):
        raise HTTPException(422, "The birth record doesn't repeat")
    if access.enabled and access.target.space.kind == "personal":
        # Nobody else is in a personal space, so there are no caregivers to show it to. Dropped, not refused, so a save
        # a phone queued for the family before the entry moved still lands (#988).
        body.data.pop("caregivers", None)
    member = access.member
    if body.kind == "source" and body.data.get("relevance") is not None:
        body.data["relevance"] = user_timing(body.data["relevance"])
    if not widget:
        body.data = app_record_data(body.kind, body.data)
    fingerprint = digest(body.model_dump(mode="json"))
    if not access.enabled:
        access.check_generation(generation)
    prior = await db.get(BabyRecord, body.id)
    if prior:
        if access.enabled:
            access.grant(prior)
        if (
            (not access.enabled and (prior.app_user_id != actor or prior.generation != generation))
            or (bound_child is not None and (prior.child_id != bound_child or prior.app_user_id != actor))
            or (prior.creation_hash not in source_creation_hashes(body) and not pasted_replay(prior, body))
        ):
            raise HTTPException(409, "This save identity was already used with different content")
        if prior.deleted_at:
            raise HTTPException(410, "This entry was removed; create a new entry")
        return await record_reply(db, prior, access)
    if replay_only:
        # An unrelated account may have erased the row since the private dispatcher's lookup.
        raise HTTPException(409, "This save identity is no longer available")
    access.check_generation(generation)
    child_id = await personal_child_link(db, access, body.child_id, body.kind, body.data.get("attachment_ids", []))
    await validate_relations(db, access, generation, child_id, body.data, record_id=body.id, kind=body.kind)
    await check_from_bottle(db, access, generation, child_id, body.data, record_id=body.id)
    await check_spit_up(db, access, generation, body.kind, child_id, body.data)
    await check_for_member(db, access, body.data)
    body.data = await no_log_on_parents_visit(db, access, body.data)
    body.data = await own_visit(db, access, body.data, kind=body.kind)
    if body.kind == "event":
        await check_series_cap(db, access, generation, body.data, record_id=body.id)
    # This request is the original save, before space rewrites or later reading.
    saved = body.model_dump()
    if body.kind == "source" and (body.data.get("url") or body.data.get("attachment_ids")) and body.data.get("user_text") is None:
        saved["data"] = {**body.data, "user_text": body.data.get("source_text")}
    if body.kind == "event":
        if body.data.get("completed_test") and not child_id:
            saved["data"]["just_me"] = True
        stamp_provider_default(saved["data"])
    row = BabyRecord(
        **{**saved, "child_id": child_id},
        app_user_id=actor,
        space_id=access.target.id if access.enabled else member.personal_space_id,
        generation=generation,
        revision=1,
        creation_hash=fingerprint,
        created_at=now(),
        updated_at=now(),
    )
    db.add(row)
    await touch(row, access.target)
    await refresh_labor_media_access(db, row)
    if row.kind == "feeding":
        backfill = row if preserve_running and row.data.get("method") == "breast" else None
        await settle_running_feeds(db, access, generation, row.child_id, changed=row.id, backfill=backfill)
    await db.commit()
    return await record_reply(db, row, access)


@router.patch("/records/{identifier}")
async def patch_record(
    identifier: UUID,
    body: RecordPatch,
    user: User,
    db: Database,
    generation: Generation,
    client: Client = None,
    access: Access = None,
):
    # Before generic handling, which would answer that the author's mapped step moved (#1114).
    if (replied := await build85_edit(db, access, generation, identifier, body)) is not None:
        return replied
    return await edit_record(db, access, generation, client, identifier, body)


async def edit_record(db, access, generation, client, identifier, body, relocked=False):
    access.check_generation(generation)
    row = visible_to(await owned(db, BabyRecord, access, generation, identifier), client)
    if row.data.get("private_recovery"):
        raise HTTPException(403, "Recovered photos stay private")
    # Before the revision, so a caregiver's queued edit from an older build is refused for good, not sent to refresh.
    if parents_visit(row, access):
        raise HTTPException(403, PARENTS_VISIT)
    await check_revision(db, row, body.revision, access)
    # An older log may have been assigned offline before the sender lost
    # parent access. Check the current grant under the write lock.
    if (access.enabled and row.child_id is None and body.child_id is not None
            and row.kind in {"feeding", "sleep", "diaper", "pumping", "medicine", "temperature", "growth", "milestone", "custom", "spit_up", "journal"}
            and access.grant(row).role != "parent"):
        raise HTTPException(403, "Only a parent can assign an older entry to a child")
    no_event_link_from_legacy(client, body.data)
    values = {key: deepcopy(getattr(row, key)) for key in RecordCreate.model_fields}
    values.update(body.model_dump(exclude_unset=True, exclude={"revision", "feed_end_at"}))
    # Only a deliberate correction can replace a completed timer with an equal-length interval.
    # Older servers reject this extra patch field instead of silently keeping the old end.
    manual_time = "feed_end_at" in body.model_fields_set
    if manual_time and (
        row.kind != "feeding" or row.data.get("method") != "breast" or row.data.get("state") in {"running", "unknown_end"}
        or not body.data or body.data.get("method") != "breast" or "duration_minutes" not in body.data
        or not body.occurred_at
        or (body.feed_end_at is None) != (body.data["duration_minutes"] is None)
        or (body.feed_end_at and not body.occurred_at < body.feed_end_at <= now() + timedelta(minutes=1))
        or (body.feed_end_at and not matches_feed_interval(body.occurred_at, body.feed_end_at, body.data["duration_minutes"]))
    ):
        raise HTTPException(422, "Check the finished feed times")
    if row.kind == "source" and isinstance(body.data, dict):
        values["data"] = source_patch_data(row.data, body.data)
    elif row.kind in PATCH_ADDITIONS and isinstance(body.data, dict):
        values["data"] = kept_additions(row.data, body.data, PATCH_ADDITIONS[row.kind])
    # A correction belongs to the edited timestamp, even if it still
    # falls on the appointment day in the clinic's timezone.
    if row.kind in {"growth", "custom"} and isinstance(values["data"], dict) and values["data"].get("event_id"):
        if row.data.get("visit_time_edited") or values["occurred_at"] != row.occurred_at:
            values["data"]["visit_time_edited"] = True
    birth_record = row.kind == "event" and row.data.get("birth_record") is True
    completed_test = row.kind == "event" and row.data.get("completed_test") is True
    if completed_test:
        if access.enabled and access.grant(row).role == "caregiver":
            raise HTTPException(403, "Only a parent can edit a completed test")
        if values["occurred_at"] is None or values["occurred_at"] > now() + timedelta(minutes=1):
            raise HTTPException(422, "A completed test cannot be in the future")
        if ("child_id" in body.model_fields_set and body.child_id != row.child_id) or (
                isinstance(body.data, dict) and (body.data.get("recurrence") or body.data.get("reminder_minutes")
                                                or body.data.get("category") != "appointment")):
            raise HTTPException(422, "A completed test stays with its child and cannot repeat or set reminders")
    if birth_record and access.enabled and access.grant(row).role == "caregiver":
        raise HTTPException(403, "Only a parent can change the birth record")
    if birth_record and isinstance(body.data, dict) and (body.data.get("recurrence") or body.data.get("category", row.data.get("category")) != row.data.get("category")):
        # A record, not a series or a visit: it never repeats and keeps its kind (#986).
        raise HTTPException(422, "The birth record doesn't repeat or change kind")
    if birth_record and "child_id" in body.model_fields_set and body.child_id != row.child_id:
        # It's that baby's birth record: moved to another baby, or to the whole family, its papers leave the baby (#986).
        raise HTTPException(422, "The birth record stays with its baby")
    if (row.kind == "milestone" or birth_record) and isinstance(body.data, dict) and "attachment_ids" not in body.data and row.data.get("attachment_ids"):
        # An edit that sends no photo list changes no photos, whoever sends it; taking them all off sends []. Not a
        # PATCH_ADDITIONS key, since a milestone always stores the list and an old creation hash must stay the same (#988).
        values["data"] = {**values["data"], "attachment_ids": deepcopy(row.data["attachment_ids"])}
    elif row.kind == "feeding" and isinstance(body.data, dict):
        values["data"] = feed_patch_data(row.data, body.data)
        if manual_time:
            values["data"].pop("actions", None)
            values["data"].update(state="finished", end_at=body.feed_end_at.isoformat() if body.feed_end_at else None)
    elif row.kind in SESSION_KINDS and isinstance(body.data, dict):
        values["data"] = session_patch_data(row.data, kept_additions(row.data, body.data, SESSION_ADDITIONS.get(row.kind, ())))
    # Edited in the app: no longer the widget's to take back, whatever the edit sent or left out.
    values["data"] = app_record_data(row.kind, values["data"])
    if (
        row.kind == "feeding"
        and body.occurred_at
        and isinstance(values["data"], dict)
        and values["data"].get("actions")
    ):
        values["data"] = {
            **values["data"],
            "actions": retimed(values["data"]["actions"], body.occurred_at.isoformat()),
        }
    from app.domains.baby.access import (
        caregiver_hidden_photos,
        caregiver_visit,
        caregiving,
    )

    if row.kind in ("event", "journal") and isinstance(body.data, dict) and "paste_origin" in body.data and body.data["paste_origin"] != row.data.get("paste_origin") and row.app_user_id != access.actor:
        raise HTTPException(403, "Only the person who added the original words can remove or change them")
    if row.kind == "event" and caregiving(row, access) and isinstance(values["data"], dict):
        # Whose visit it is and what it follows up are a parent's to say: a caregiver's edit neither sets nor clears them.
        if isinstance(body.data, dict) and any(body.data.get(key) is not None for key in VISIT_LINKS):
            raise HTTPException(403, "Only a parent can say whose visit this is or what it follows up")
        values["data"] = {key: value for key, value in values["data"].items() if key not in VISIT_LINKS}
        values["data"].update({key: value for key, value in row.data.items() if key in VISIT_LINKS})
    if caregiver_visit(row, access):
        if values["data"].get("category") != row.data.get("category"):
            raise HTTPException(403, "Only a parent can change a visit category")
        values["body"] = row.body
        values["data"] = {key: value for key, value in values["data"].items() if key not in VISIT_PRIVATE_FIELDS}
        values["data"].update({key: value for key, value in row.data.items() if key in VISIT_PRIVATE_FIELDS})
    if (access.enabled and row.kind == "feeding" and row.data.get("method") == "bottle" and isinstance(values["data"], dict)
            and "method" in values["data"] and values["data"]["method"] != "bottle" and access.grant(row).role == "caregiver"):
        # Only a bottle holds photos, and a bottle's are the parents' (#1242). Refused for every bottle, pictured or not,
        # so a caregiver's answer never says whether the parents added any.
        raise HTTPException(403, "Only a parent can change a bottle to another feed")
    if (access.enabled and row.kind in HIDDEN_PHOTO_KINDS and access.grant(row).role == "caregiver"
            and isinstance(values["data"], dict)):
        # Everyone else's photos, and who they're shown to, stay as they were, whatever a caregiver's edit sent. Only on
        # a milestone does a caregiver add or take off photos, and only their own, and only by sending the list: an edit
        # that leaves it out changes none of them (#988). Data that isn't an object is left for validation to refuse.
        stored = row.data.get("attachment_ids") or []
        sent = body.data.get("attachment_ids") if isinstance(body.data, dict) and "attachment_ids" in body.data else None
        if row.kind == "milestone" and isinstance(sent, list):
            kept = [value for value in stored if str(value) not in access.own_assets]
            own = [value for value in sent if str(value) in access.own_assets]
        else:
            kept, own = stored, []
        values["data"] = {key: value for key, value in values["data"].items() if key not in ("attachment_ids", "caregivers")}
        if kept or own:
            values["data"]["attachment_ids"] = deepcopy(kept) + own
        if row.data.get("caregivers"):
            values["data"]["caregivers"] = True
    if row.kind == "event" and isinstance(values["data"], dict):
        # Once a birth record, always: no edit makes it an ordinary event, or another event the birth record (#986).
        values["data"] = {key: value for key, value in values["data"].items() if key != "birth_record"}
        values["data"].pop("completed_test", None)
        if completed_test:
            values["data"]["completed_test"] = True
        if birth_record:
            values["data"]["birth_record"] = True
    if row.kind == "event":
        stamp_provider_default(values["data"], row.data)
        from app.domains.baby.access import medical_visit
        if medical_visit(row.data):
            values["data"]["medical_visit"] = True
        if (row.data.get("just_me") or row.data.get("paste_origin")) and (not access.enabled or access.target.space.kind == "personal"):
            values["data"]["just_me"] = True
        values["data"] = reconciled_event(values["data"], values["occurred_at"])
    try:
        valid = RecordCreate.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "Enter valid details for this entry") from None
    if access.enabled and row.kind == "journal" and valid.child_id == row.child_id:
        if row.child_id not in await readable_journal_children(db, [row], access):
            valid.child_id = None
    valid.child_id = await personal_child_link(db, access, valid.child_id, row.kind, valid.data.get("attachment_ids", []))
    # Nor does a caregiver's edit make an event a parent's own visit, by its category or by taking its baby off.
    if parents_visit(row, access, valid.data, valid.child_id):
        raise HTTPException(403, PARENTS_VISIT)
    valid.data = await no_log_on_parents_visit(db, access, valid.data, row.data.get("event_id"))
    valid.data = await claimed_by_parent(db, access, row, valid.data, valid.child_id)
    # Before relations, so a link that no longer holds, kept by PATCH_ADDITIONS, is cleared rather than refused.
    valid.data = await own_visit(db, access, valid.data, row.data.get("own_event_id"), kind=row.kind,
                                 child_id=valid.child_id, edited=True)
    # The parents' photos a caregiver keeps unseen were checked when a parent saved them, and aren't theirs to open.
    checked = valid.data
    hidden = await caregiver_labor_attachments(db, [row], access)
    only_own = caregiver_hidden_photos(row, access)
    if hidden or only_own:
        checked = {**valid.data, "attachment_ids": [
            value for value in valid.data.get("attachment_ids", [])
            if str(value) not in hidden and (not only_own or str(value) in access.own_assets)
        ]}
    await validate_relations(db, access, generation, valid.child_id, checked,
                             record_id=row.id, kind=row.kind)
    stored_bottle = row.data.get("from_bottle")
    if valid.child_id != row.child_id and stored_bottle and str(valid.data.get("from_bottle")) == str(stored_bottle):
        # Another baby's bottle isn't this one's leftover: the feed keeps what she drank and lets go of the link.
        valid.data.pop("from_bottle")
    await check_from_bottle(db, access, generation, valid.child_id, valid.data, record_id=row.id, stored=stored_bottle)
    stored_feed = row.data.get("feed_id")
    if valid.child_id != row.child_id and stored_feed and str(valid.data.get("feed_id")) == str(stored_feed):
        valid.data.pop("feed_id")  # Nor did a spit-up given to another baby follow this one's feed.
    await check_spit_up(db, access, generation, row.kind, valid.child_id, valid.data, row=row)
    if row.kind == "event":
        await check_for_member(db, access, valid.data, row.data.get("for_member"))
    if row.kind == "event":
        await check_series_cap(db, access, generation, valid.data, record_id=row.id)
    anchors = await edited_arrival_anchors(db, access, row, valid)
    missing = {space_id for _, space_id in (anchors or ())} - {grant.id for grant in access.locked_spaces}
    if missing:
        if relocked:
            raise AccessChanged()
        # Another parent's private entries hang off this arrival: start over, locking their spaces in order too.
        target_id = access.target.id
        await db.rollback()
        access = await access_for(db, access.actor, client=client, space_id=target_id,
                                  write=True, extra_space_ids=missing)
        return await edit_record(db, access, generation, client, identifier, body, relocked=True)
    removed_attachments = set(row.data.get("attachment_ids", [])) - set(
        valid.data.get("attachment_ids", [])
    )
    previous_child = row.child_id
    if access.enabled and valid.data.get("caregivers") and access.grant(row).space.kind == "personal":
        # Nobody else is in a personal space, so there are no caregivers to show it to (#988).
        valid.data.pop("caregivers")
    if access.enabled and bool(row.data.get("caregivers")) != bool(valid.data.get("caregivers")):
        # Shown to caregivers or taken back: a caregiver's phone reads the family again, so it gains or drops the entry
        # and its photos, which a row's own change can't say for a reader who no longer sees it.
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == row.space_id, BabySpaceMember.status == "active"
        ).values(access_version=BabySpaceMember.access_version + 1))
    previous_media = labor_media_ids(row)
    previous = before_change(row)
    was_bottle = row.kind == "feeding" and formula_bottle(row.data)

    # Where a removed photo was, taken before this save can give the entry another baby or audience (#1239).
    before = file_snapshot(access, row) if removed_attachments and access.enabled else None
    for key in ("title", "body", "child_id", "occurred_at", "data"):
        setattr(row, key, getattr(valid, key))
    row.revision, row.updated_at = row.revision + 1, now()
    await touch(row, access.target)
    unchanged = await record_change(db, access, row, previous)
    if removed_attachments and not unchanged:
        unchanged = await hidden_removal_viewers(db, access, row, removed_attachments)
    await release_arrival_anchors(db, access, row, anchors)
    await refresh_labor_media_access(db, row, previous_media)
    if row.kind == "event" and row.child_id and row.child_id != previous_child:
        # What's about another baby no longer fits this visit.
        await let_go_of_visit(db, access, row, generation,
                              BabyRecord.child_id.is_not(None), BabyRecord.child_id != row.child_id)
    if row.kind == "feeding" and row.child_id != previous_child:
        # Nor is the moved bottle the leftover of anything the other baby drank, or the feed they spat up.
        other = BabyRecord.child_id.is_distinct_from(row.child_id)
        await pass_bottle_on(db, access, row, generation, other)
        await let_go_of_visit(db, access, row, generation, other, keys=("feed_id",))
    if was_bottle and not formula_bottle(row.data):
        # Found to be the rest of an earlier bottle, its own leftovers were from that one too. Changed into breast milk or
        # nursing, it's no longer anyone's bottle.
        if earlier := row.data.get("from_bottle"):
            await let_go_of_visit(db, access, row, generation, keys=("from_bottle",), to=earlier)
        else:
            await pass_bottle_on(db, access, row, generation)
    # Files taken off an entry go to Recently Deleted, each on its own.
    if removed_attachments and not await keep_files(db, access, generation, row, removed_attachments, before, unchanged=unchanged):
        await retire_unreferenced_attachments(db, access, generation, removed_attachments, unchanged=unchanged)
    if row.kind == "feeding":
        for child_id in {previous_child, row.child_id}:
            await settle_running_feeds(db, access, generation, child_id, changed=row.id)
    await db.commit()
    return await record_reply(db, row, access)


@router.post("/records/{identifier}/feed-action")
async def feed_action(
    identifier: UUID,
    body: FeedActionRequest,
    user: User,
    db: Database,
    generation: Generation,
    access: Access = None,
):
    """A running feed's tap. Idempotent by its ID, and needs no revision: taps never conflict."""
    access.check_generation(generation)
    return await add_feed_action(db, access, generation, await tapped_row(db, access, generation, identifier), body)


def pause_needs_reader(kind, actions):
    """A pause or resume only from a build that reads them: its own reply would leave them out."""
    if kind == "feeding" and legacy_feed_reader() and paused_ever({"actions": actions}):
        raise HTTPException(422, "Update Håfa Baby to pause a feed")


async def add_feed_action(db, access, generation, row, body):
    pause_needs_reader(row.kind, [{"action": body.action}])
    stored = row.data.get("actions", [])
    if (
        row.kind != "feeding"
        or row.data.get("method") != "breast"
        or not (stored or row.data.get("state") in {"running", "unknown_end"})
    ):
        raise HTTPException(409, "This feed isn't being timed")
    action = body.model_dump(mode="json")
    prior = next((item for item in stored if item["id"] == action["id"]), None)
    if prior:
        if not same_action(prior, action):
            raise HTTPException(409, "This save identity was already used with different content")
        return await record_reply(db, row, access)
    values = {key: deepcopy(getattr(row, key)) for key in RecordCreate.model_fields}
    values["data"]["actions"] = [*stored, {**action, "revision": row.revision + 1}]
    try:
        valid = RecordCreate.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "Enter valid details for this entry") from None
    row.data, row.occurred_at = valid.data, valid.occurred_at
    row.revision, row.updated_at = row.revision + 1, now()
    await touch(row, access.target)
    await settle_running_feeds(db, access, generation, row.child_id, changed=row.id)
    await db.commit()
    return await record_reply(db, row, access)


@router.post("/records/{identifier}/session-action")
async def session_action(
    identifier: UUID,
    body: Annotated[SessionActionRequest | SetEndRequest, Field(discriminator="action")],
    user: User,
    db: Database,
    generation: Generation,
    client: Client = None,
    access: Access = None,
):
    """A kick session's tap or a contraction's stop, idempotent by its ID and needing no revision. Or a stopped
    contraction's new end (`set_end`), which names what it replaces. Only here: a widget can stop, never change an end."""
    access.check_generation(generation)
    row = visible_to(await tapped_row(db, access, generation, identifier), client)
    if isinstance(body, SetEndRequest):
        return await set_session_end(db, access, row, body)
    return await add_session_action(db, access, row, body)


async def set_session_end(db, access, row, body):
    """One commit from one end to the next, so the contraction never looks open on the other phone.

    A retry of this end, or of one a later end replaced, changes nothing. One based on an end that's since been
    replaced is refused with 409, so the phone shows the newer end rather than overwrite it.
    """
    current = row.data.get("end_set")
    if row.kind != "contraction" or not row.data.get("session_actions"):
        raise HTTPException(409, "Only a contraction the timer stopped has its end changed this way")
    action = body.model_dump(mode="json", exclude={"action"})
    prior = known_end(row.data, action["id"])
    if prior:
        if instant(prior["at"]) != instant(action["at"]) or prior.get("base") != action["base"]:
            raise HTTPException(409, "This save identity was already used with different content")
        await load_viewer_revisions(db, access, [row])
        return record_response(row, access)
    if (current or {}).get("id") != action["base"]:
        raise HTTPException(409, "This contraction’s end was changed on another phone")
    if not row.data.get("end_at"):
        raise HTTPException(409, "This contraction hasn’t stopped")
    if instant(action["at"]) <= row.occurred_at:
        raise HTTPException(422, "A contraction has to end after it starts")
    replaced = {key: current.get(key) for key in ("id", "at", "base")} if current else None
    earlier = [*current.get("earlier", []), replaced][-END_SET_EARLIER:] if current else []
    values = {key: deepcopy(getattr(row, key)) for key in RecordCreate.model_fields}
    values["data"]["end_set"] = {**action, "revision": row.revision + 1, "earlier": earlier}
    try:
        valid = RecordCreate.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "Enter valid details for this entry") from None
    row.data = valid.data
    row.revision, row.updated_at = row.revision + 1, now()
    await touch(row, access.target)
    await db.commit()
    await load_viewer_revisions(db, access, [row])
    return record_response(row, access)


async def add_session_action(db, access, row, body):
    stored = row.data.get("session_actions", [])
    # A count from before taps had identities has nothing an action could add to.
    if row.kind not in SESSION_KINDS or (row.data.get("count") and not stored):
        raise HTTPException(409, "This entry isn't being timed")
    action = body.model_dump(mode="json")
    prior = next((item for item in stored if item["id"] == action["id"]), None)
    if prior:
        if not same_action(prior, action):
            raise HTTPException(409, "This save identity was already used with different content")
        await load_viewer_revisions(db, access, [row])
        return record_response(row, access)
    values = {key: deepcopy(getattr(row, key)) for key in RecordCreate.model_fields}
    values["data"]["session_actions"] = [*stored, {**action, "revision": row.revision + 1}]
    try:
        valid = RecordCreate.model_validate(values)
    except ValidationError:
        raise HTTPException(422, "Enter valid details for this entry") from None
    row.data = valid.data
    row.revision, row.updated_at = row.revision + 1, now()
    await touch(row, access.target)
    await db.commit()
    await load_viewer_revisions(db, access, [row])
    return record_response(row, access)


async def arrival_anchors(db, access, row):
    """Private labor entries anchored to this journal entry as their visit, read under the entry's row lock (#1114)."""
    if not access.enabled or row.kind != "journal" or not await labor_storage_available(db):
        return None
    return await visit_anchor_holders(db, row)


def labor_arrival(row, child_id, data, access):
    """Whether the entry, as it is or as edited, is a shared arrival a private check can hang off for `child_id`."""
    return is_valid_labor_arrival(
        SimpleNamespace(id=row.id, deleted_at=None, kind=row.kind, data=data, child_id=child_id,
                        space_id=row.space_id, generation=row.generation),
        child_id=child_id, child_space_id=row.space_id, child_generation=row.generation,
        is_family_space=access.grant(row).space.kind == "family")


async def edited_arrival_anchors(db, access, row, valid):
    """Private entries an edit unhooks from this arrival, read under its row lock before it changes (#1114).

    A time or wording edit, or one that keeps it the same baby's arrival, keeps every link. One that stops it being
    an arrival, or moves it to another baby or the whole family, unlinks them as a delete does. An edit that would
    make it an arrival again clears links left over from before without resending them: they never come back.
    """
    if not access.enabled or row.kind != "journal":
        return None
    if labor_arrival(row, row.child_id, row.data, access):
        if labor_arrival(row, row.child_id, valid.data, access) and valid.child_id == row.child_id:
            return None
        return await arrival_anchors(db, access, row)
    if not labor_arrival(row, valid.child_id, valid.data, access) or not await labor_storage_available(db):
        return None
    return []


async def release_arrival_anchors(db, access, row, anchors):
    """Unlink each author's entry from a deleted arrival without picking another visit, and resend it to its author only.

    Their personal spaces are locked in `access_for` order. The family's feed and access stay as they were.
    """
    if anchors is None:
        return
    if anchors:
        spaces = {grant.id: grant for grant in access.locked_spaces}
        for original in await db.scalars(
            select(BabyRecord).where(BabyRecord.id.in_([record_id for record_id, _ in anchors]))
            .order_by(BabyRecord.id).with_for_update().execution_options(populate_existing=True)
        ):
            grant = spaces[original.space_id]
            original.revision, original.updated_at = original.revision + 1, now()
            await touch(original, grant)
    # Clear stale links too, without changing a former parent's personal feed.
    await clear_visit_anchor(db, visit_id=row.id)


@router.delete("/records/{identifier}", status_code=204)
async def delete_record(
    identifier: UUID,
    user: User,
    db: Database,
    generation: Generation,
    revision: Annotated[int, Query(ge=1)],
    client: Client = None,
    access: Access = None,
):
    if await build85_delete(db, access, generation, identifier, revision):
        return Response(status_code=204)
    for attempt in range(2):
        access.check_generation(generation)
        row = visible_to(await owned(db, BabyRecord, access, generation, identifier), client)
        if parents_visit(row, access):
            raise HTTPException(403, PARENTS_VISIT)
        await check_revision(db, row, revision, access)
        anchors = await arrival_anchors(db, access, row)
        missing = {space_id for _, space_id in (anchors or ())} - {grant.id for grant in access.locked_spaces}
        if not missing:
            break
        if attempt:
            raise AccessChanged()
        # Another parent's private entries hang off this arrival: start over, locking their spaces in order too.
        target_id = access.target.id
        await db.rollback()
        access = await access_for(db, access.actor, client=client, space_id=target_id,
                                  write=True, extra_space_ids=missing)
    if row.kind == "event" and row.data.get("completed_test") and access.enabled and access.grant(row).role == "caregiver":
        raise HTTPException(403, "Only a parent can remove a completed test")
    if row.kind == "event" and row.data.get("birth_record") and access.enabled and access.grant(row).role == "caregiver":
        raise HTTPException(403, "Only a parent can remove the birth record")
    if not await photos_kept(db, access, row):
        # Never erase a photo for good when Recently Deleted can't keep it (#1241). Nothing has changed yet.
        raise HTTPException(409, {"code": "recovery_unavailable"})
    # Cancel processing before deleting the source, so completion cannot recreate it.
    for job in await db.scalars(
        select(BabyImport).where(
            access.condition(BabyImport),
            BabyImport.record_id == identifier,
        )
    ):
        job.status, job.lease_token, job.lease_until = "cancelled", None, None
        await touch(job, access.grant(job) if access.enabled else None)
    for collection in await db.scalars(
        select(BabyRecord).where(
            access.condition(BabyRecord),
            (BabyRecord.space_id == row.space_id) if access.enabled else True,
            BabyRecord.kind == "collection",
        )
    ):
        if str(identifier) in collection.data.get("record_ids", []):
            collection.data = {
                **collection.data,
                "record_ids": [
                    value for value in collection.data["record_ids"] if value != str(identifier)
                ],
            }
            collection.revision, collection.updated_at = collection.revision + 1, now()
            await touch(collection, access.grant(collection) if access.enabled else None)
    if row.kind == "event":
        await let_go_of_visit(db, access, row, generation, keys=("event_id", "from_visit"))
    if row.kind == "feeding":
        await pass_bottle_on(db, access, row, generation)
    # Build 85's old mapping goes with the entry, in this transaction, so its retries can't bring it back (#1114).
    await retire_build85_mappings_for_record(db, row)
    if row.kind == "journal" and await labor_storage_available(db):
        await retire_record_receipts(db, record_id=row.id)
    removed_attachments = row.data.get("attachment_ids", [])
    previous_media = labor_media_ids(row)
    # Wiping a shared Moment clears its sharing flag, so its deletion cannot
    # reach caregivers through the ordinary record feed. Refresh even when
    # none of its photos were visible (or there were no photos at all).
    if access.enabled and row.kind == "journal" and shown_to_caregivers(row):
        unchanged = set(await db.scalars(update(BabySpaceMember).where(
            BabySpaceMember.space_id == row.space_id, BabySpaceMember.status == "active",
            BabySpaceMember.role == "caregiver",
        ).values(access_version=BabySpaceMember.access_version + 1).returning(BabySpaceMember.app_user_id)))
    else:
        unchanged = await hidden_removal_viewers(db, access, row, removed_attachments)
    child_id, snapshot = row.child_id, entry_snapshot(row)
    row.deleted_at, row.title, row.body, row.data, row.child_id = now(), "", "", {}, None
    row.revision, row.updated_at = row.revision + 1, now()
    await touch(row, access.target)
    await release_arrival_anchors(db, access, row, anchors)
    await refresh_labor_media_access(db, row, previous_media)
    # A journal entry, milestone or question is wiped all the same, and kept for her in Recently Deleted.
    # Any other entry goes for good, but its photos are kept apart for the parents (#1241).
    if not (await keep_entry(db, access, generation, row, snapshot, removed_attachments, unchanged=unchanged)
            or await keep_photos(db, access, generation, row, snapshot, removed_attachments, unchanged=unchanged)
            ) and removed_attachments:
        await retire_unreferenced_attachments(db, access, generation, removed_attachments, unchanged=unchanged)
    if row.kind == "feeding":
        await settle_running_feeds(db, access, generation, child_id)
    await db.commit()
    return Response(status_code=204)


@router.get("/export")
async def export(user: User, db: Database, client: Client = None):
    access = await access_for(db, user.id, client=client, write=True, bootstrap=True)
    member = access.member
    from app.domains.baby.attachments import attachment_visibility, metadata
    from app.domains.baby.chat import conversation_response, conversation_scope, message_response

    async def rows(model):
        condition = access.condition(model)
        if access.enabled:
            if model is BabyAttachment:
                condition &= attachment_visibility(access)
            elif model in (BabyConversation, BabyMessage):
                condition = conversation_scope(model, access)
                if model is BabyMessage:
                    condition &= model.conversation_id.in_(select(BabyConversation.id).where(
                        conversation_scope(BabyConversation, access)))
        return list(await db.scalars(select(model).where(condition)))

    records = [row for row in await rows(BabyRecord)
               if row.deleted_at is None and not (legacy_client(client) and row.kind not in V1_KINDS)]
    family = await contacts_for(db, member)
    for start in range(0, len(records), 1000):
        await load_viewer_revisions(db, access, records[start:start + 1000])
    readable = await readable_journal_children(db, records, access)
    links = await readable_visit_events(db, records, access)
    hidden = await caregiver_labor_attachments(db, records, access)
    children = [row for row in await rows(BabyChild) if row.deleted_at is None]
    profile = shown_profile(member)
    if (today := await today_lists(db, access, children)) is not None:
        # As bootstrap reads it: the lists of the babies she's a parent of now, never a copy from a family she's left.
        profile["today_photos"] = mirrored([row for row in sorted(children, key=lambda row: row.name)
                                            if row.id in today], today)
    return {
        "format": "hafa-baby-v1",
        "exported_at": now(),
        "generation": member.generation,
        "profile": profile,
        "contacts": kept(member.profile.get("contacts")),
        # The family's while she's one of its parents (contacts_for), whatever the build: an older one's save goes there too.
        **({"family_contacts": family.contacts} if family.space_id and any(g.id == family.space_id for g in access.member_spaces) else {}),
        "children": await child_responses(db, access, children, today),
        # Everything she saved, pauses included, whichever build asks.
        "records": [record_response(row, access, readable, links, hidden, full=True) for row in records],
        "attachments": await fill_sizes(db, [metadata(row, access) for row in await rows(BabyAttachment) if row.state == "ready"]),
        "conversations": [conversation_response(row) for row in await rows(BabyConversation)],
        "messages": [message_response(row, legacy=legacy_client(client)) for row in await rows(BabyMessage)],
    }


@router.delete("/data")
async def delete_data(
    request: Request,
    user: User,
    db: Database,
    generation: Generation,
    expected: Annotated[int, Query(alias="generation", ge=1)],
):
    if expected != generation:
        raise HTTPException(409, "Deletion generation does not match")
    from app.domains.baby.lifecycle import (
        erase_conversations,
        erase_push_data,
        erase_space,
        lock_family_data,
    )
    from app.domains.baby.trash import purge_person

    grants = await lock_family_data(db, user.id)
    member = await membership_for(db, user.id, write=True, active=False)
    replay = member.status == "deleted" and member.generation == generation + 1
    if family_enabled() and request.headers.get("X-Baby-Client") == "3":
        if not replay:
            raw_space = request.headers.get("X-Baby-Space")
            try:
                requested = UUID(raw_space) if raw_space else None
            except ValueError:
                raise HTTPException(422, "Choose a valid Baby space") from None
            if requested is None:
                raise HTTPException(422, "X-Baby-Space is required")
            if requested != member.personal_space_id:
                raise HTTPException(422, "Use Delete family to erase a family; data erasure targets your personal space")
        from app.domains.baby.models import BabySpaceMember

        if await db.scalar(select(BabySpaceMember.space_id).where(
            BabySpaceMember.app_user_id == user.id, BabySpaceMember.status == "active",
            BabySpaceMember.space_id != member.personal_space_id).limit(1)):
            raise HTTPException(409, {"code": "family_exit_required"})
    if replay:
        return {"deleted": True, "generation": member.generation}
    if member.status != "active" or member.generation != generation:
        raise HTTPException(409, "Baby data changed; refresh before deleting")
    if grants is not None:
        from app.domains.baby.share_models import BabyShareCredential

        for credential in await db.scalars(select(BabyShareCredential).where(
            BabyShareCredential.app_user_id == user.id, BabyShareCredential.revoked_at.is_(None))):
            credential.revoked_at = now()
            grant = next((g for g in grants if g.id == credential.space_id), None)
            if grant is not None:
                await touch(credential, grant)
        personal_id = member.personal_space_id
        member.personal_space_id = None
        await erase_push_data(db, user.id)
        await erase_conversations(db, grants, actor=user.id)
        prefixes = []
        # What she deleted in her own space goes now, not in 30 days. A family keeps what she deleted there.
        await purge_person(db, user.id)
        for grant in grants:
            if grant.id == personal_id:
                prefixes.extend(await erase_space(db, grant.space, grants))
        if prefixes:
            from app.domains.baby.attachments import cleanup_job

            db.add(cleanup_job(user.id, prefixes))
    await erase_product_data(db, member, generation, erased=grants is not None)
    await db.commit()
    clear_retry_cache(user.id)
    return {"deleted": True, "generation": member.generation}


# All routes are registered under one integration entry point.

from app.domains.baby.changes import router as changes_router  # noqa: E402
from app.domains.baby.family_news import router as family_news_router  # noqa: E402
from app.domains.baby.family_router import router as family_router  # noqa: E402
from app.domains.baby.invites import router as invites_router  # noqa: E402
from app.domains.baby.labor_router import router as labor_router  # noqa: E402
from app.domains.baby.push import router as push_router  # noqa: E402
from app.domains.baby.today import router as today_router  # noqa: E402

router.include_router(invites_router)
router.include_router(changes_router)
router.include_router(family_router)
router.include_router(labor_router)
router.include_router(attachments_router)
router.include_router(upload_router)
router.include_router(videos_router)
router.include_router(videos_local_router)
router.include_router(chat_router)
router.include_router(dictation_router)
router.include_router(imports_router)
router.include_router(suggestions_router)
router.include_router(events_router)
router.include_router(push_router)
router.include_router(family_news_router)
router.include_router(today_router)
router.include_router(trash_router)
