"""What Ask prepares for a parent to save, when they ask it to log, change or delete something.

Nothing here writes. The model fills in a form (``ask_change_forms``); this checks it against the same rules the app's own
screens save by, and hands back the finished entry with a line for every single thing that would change. The phone shows
those lines, and saves only what the parent taps, through the same outbox as anything typed by hand.
"""

import copy
import json
import logging
from datetime import UTC, date, datetime, time, timedelta
from typing import NamedTuple
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select

from app.domains.baby.access import caregiving
from app.domains.baby.ask_change_forms import (
    FORMS,
    PARENT_LABELS,
    SHOT,
    TITLES,
    Changes,
    Place,
    Problem,
    form_for,
    has_time,
    identifier,
    iso,
    linked_ids,
    moment,
    opens_with,
    same_clock,
    same_minute,
    strict_schema,
    timed,
)
from app.domains.baby.ask_tools import (
    CHANGE_TOOL,
    ChoiceNeeded,
    NotThisChild,
    child_item,
    which_child,
)
from app.domains.baby.feeds import reduce_feed
from app.domains.baby.lifecycle import FEED_START_TOLERANCE, now, owned
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.queries import is_labor_record, row_scope
from app.domains.baby.schemas import DATA_MODELS, RecordCreate

logger = logging.getLogger(__name__)
# A log of something that happened to one baby, so it needs the baby and can't be ahead of now.
BABY_LOGS = frozenset({"feeding", "diaper", "sleep", "spit_up", "medicine", "temperature", "growth", "milestone"})
HAPPENED = BABY_LOGS | {"pumping", "custom", "journal"}
NEARBY = timedelta(minutes=10)
CARD_MAX = 200_000  # Characters kept with the answer: ten long notes, not ten of the longest lists.
NOT_SAVED = "The parent sees these as a card and taps Save. Nothing is saved yet, so never say it is."
SCHEMA = {
    "type": "function", "name": CHANGE_TOOL, "strict": True, "parameters": strict_schema(Changes),
    "description": (
        "Prepare entries for the parent to save: add, change or delete. Use it whenever they tell you something to log or ask you to change "
        "something, including several things at once. It saves nothing: they see each change on a card and tap Save. Put every change of this "
        "message in one call; calling again replaces them all, and an error means none is ready. entry_id null adds an entry; to change or delete "
        "one, read it first and pass its id. at is when it happened or starts, a local ISO time with its offset; null is now for a new log, and as "
        "it was for a change. child_id null is the child in focus, or the entry's own when changing it, and 'none' is the whole family or a parent. "
        "Fill in only what they said: null leaves a field as it is, clear empties one. Never guess an amount or a side they didn't give: ask. "
        "Something happening now is now. A time without AM or PM is the last time it was that o'clock, or the next one for something ahead. A rough "
        "time, like after her 1 o'clock feed, is your best estimate, but for a medicine ask, unless they gave an hour. A day with no time is only "
        "its date, like 2026-11-04. Titles are yours to write."
    ),
}

DIAPERS = {"wet": "Pee", "dirty": "Poo", "both": "Pee and poo", "dry": "Dry"}
CONTENTS = {"breast_milk": "Breast milk", "formula": "Formula"}
SIZES = {"small": "Small", "half": "About half the feed", "most": "Most of the feed"}
# The line that shows each field. One that isn't here can't be changed: ``changed_lines`` refuses rather than hide it.
SHOWN = {
    "feeding": {"method": "Feed", "amount": "Amount", "unit": "Amount", "contents": "What", "side": "Side", "duration_minutes": "How long",
                "made": "Made", "from_bottle": "Same bottle as"},
    "diaper": {"type": "Diaper", "color": "Color", "texture": "Texture", "texture_note": "Texture"},
    "sleep": {"end_at": "Woke"},
    "spit_up": {"type": "What", "size": "How much", "feed_id": "After feed", "bile": "Green or yellow", "blood": "Blood"},
    "pumping": {"amount": "Amount", "unit": "Amount", "side": "Side", "duration_minutes": "How long"},
    "medicine": {"name": "Medicine", "dose": "Dose"},
    "temperature": {"value": "Temperature", "unit": "Temperature", "method": "Taken"},
    "growth": {"weight": "Weight", "weight_unit": "Weight", "length": "Length", "length_unit": "Length", "head": "Head", "head_unit": "Head",
               "event_id": "Visit"},
    "milestone": {},
    "custom": {"label": "Log", "value": "Value", "unit": "Value", "event_id": "Visit"},
    "journal": {"event_id": "Visit"},
    "question": {"event_id": "Visit"},
    "event": {"end": "Ends", "all_day": "All day", "category": "Type", "category_label": "Type", "location": "Place", "attendees": "With",
              "doctor": "Doctor", "for_member": "Visit for", "results": "Results", "result_status": "Result", "follow_up": "Follow-up",
              "reminder_minutes": "Reminder", "recurrence": "Repeats", "exceptions": "Single dates"},
    "routine": {"routine_type": "List", "items": "Items", "reminder_at": "Reminder", "enabled": "Reminder", "timezone": "Reminder",
                "repeat": "Reminder"},
}


def clock(instant, zone):
    return instant.astimezone(zone).strftime("%-I:%M %p")


def day_words(day, today):
    return day.strftime("%a, %b %-d" if day.year == today.year else "%a, %b %-d, %Y")


def when_words(instant, zone, today, all_day=False):
    day = day_words(instant.astimezone(zone).date(), today)
    return day if all_day else f"{day} at {clock(instant, zone)}"


def number(value):
    return f"{value:g}" if abs(value) < 1e6 else str(value)


def minutes_words(value):
    if 0 < value < 1:
        return f"{number(value)} min"
    minutes = round(value)
    hours, rest = divmod(minutes, 60)
    return " ".join(filter(None, (f"{hours} hr" if hours else "", f"{rest} min" if rest or not hours else "")))


def measured(value, unit):
    """As US families say it, with the number that's kept beside it."""
    if unit == "kg":
        ounces = round(value * 1000 / 28.349523125, 1)
        return f"{int(ounces // 16)} lb {number(round(ounces % 16, 1))} oz ({number(value)} kg)"
    if unit == "cm":
        return f"{number(round(value / 2.54, 1))} in ({number(value)} cm)"
    return f"{number(value)} {unit}"


def repeat_words(rule, today):
    if not rule:
        return None
    every = {"daily": "day", "weekly": "week", "monthly": "month", "yearly": "year"}[rule["frequency"]]
    text = f"Every {every}" if rule.get("interval", 1) == 1 else f"Every {rule['interval']} {every}s"
    return f"{text} until {day_words(date.fromisoformat(rule['until']), today)}" if rule.get("until") else text


def reminder_words(minutes, all_day=False):
    """An all-day event's count back from 9 AM on its first day, so none of those is at its start."""
    parts = []
    for value in minutes or []:
        if all_day and value in {0, 1440}:
            parts.append("That morning" if value == 0 else "The day before")
            continue
        for size, name in ((10080, "week"), (1440, "day"), (60, "hour"), (1, "minute")):
            if value % size == 0 and value:
                parts.append(f"{value // size} {name}{'s' if value != size else ''} before")
                break
        else:
            parts.append("At the start")
    return ", ".join(parts) or None


def date_words(item, home, clock_zone, today, all_day):
    """One changed date of a repeating event, in full. A day is one on the event's own calendar, a time is on the parents' clock."""
    original = when_words(instant_of(item["original_start"]), home if all_day else clock_zone, today, all_day)
    if item.get("cancelled"):
        return f"{original}: cancelled"
    changes, said = item.get("overrides") or {}, []
    whole_day = changes.get("all_day", all_day)
    zone = home if whole_day else clock_zone
    if changes.get("start"):
        said.append(f"moved to {when_words(instant_of(changes['start']), zone, today, whole_day)}")
    if "end" in changes:
        said.append(f"ends {last_words(changes['end'], zone, today, whole_day)}" if changes["end"] else "no end time")
    said.extend(f"{name} {changes[key] or 'none'}" for key, name in (
        ("title", "title"), ("category", "type"), ("category_label", "called"), ("location", "place")) if key in changes and not (
        key == "category_label" and not changes[key] and changes.get("category")))
    if "attendees" in changes:
        said.append(f"with {', '.join(changes['attendees']) or 'nobody'}")
    return f"{original}: {', '.join(said)}"


def instant_of(text):
    return datetime.fromisoformat(text).astimezone(UTC)


def last_words(text, zone, today, all_day):
    """An all-day event's end is the midnight after its last day, and is read as that day."""
    end = instant_of(text)
    return day_words((end - timedelta(hours=1)).astimezone(zone).date(), today) if all_day else when_words(end, zone, today)


def facts(kind, entry, place, names):
    """Everything an entry holds that a parent would read, label by label, in the order a card shows it."""
    data, zone, today = entry["data"], place.zone, place.now.astimezone(place.zone).date()
    get, all_day = data.get, kind == "event" and data.get("all_day")
    home = ZoneInfo(data["timezone"]) if kind == "event" else zone
    if all_day:  # Its days are its own calendar's. A time is read on the parents' clock, as the calendar shows it.
        zone = home
    # These say what they are on a line of their own.
    titled = kind not in TITLES and kind != "medicine" and entry["title"] != get("label") and not (
        kind == "question" and opens_with(entry["title"], entry["body"]))
    found = {
        "Title": entry["title"] if titled else None,
        "Question": (entry["body"] or None) if kind == "question" else None,
        "When": when_words(entry["at"], zone, today, all_day or kind == "milestone" or get("label") == SHOT) if kind != "routine" else None,
        "For": None if get("for_member") or (kind == "custom" and get("label") in PARENT_LABELS.values()) else names.get(entry["child_id"], "Another child")
        if entry["child_id"] else "Everyone",
    }
    if kind == "feeding":
        found.update({
            "Feed": {"breast": "Breastfeed", "bottle": "Bottle", "other": "Other"}.get(get("method")),
            "Amount": f"{number(get('amount'))} {'oz' if get('unit') == 'oz' else 'mL'}" if get("amount") is not None else None,
            "What": CONTENTS.get(get("contents")), "Side": (get("side") or "").capitalize() or None,
            "How long": minutes_words(get("duration_minutes")) if get("duration_minutes") is not None else None,
            "Made": f"{number(data['made']['amount'])} {'oz' if data['made']['unit'] == 'oz' else 'mL'}" if get("made") else None,
            "Same bottle as": names.get(str(get("from_bottle")), "From an earlier bottle") if get("from_bottle") else None,
        })
    elif kind == "diaper":
        found.update({"Diaper": DIAPERS.get(get("type")), "Color": (get("color") or "").capitalize() or None,
                      "Texture": get("texture_note") or (get("texture") or "").capitalize() or None})
    elif kind == "sleep":
        end = get("end_at")
        found.update({"Woke": when_words(instant_of(end), zone, today) if end else "Still asleep"})
    elif kind == "spit_up":
        found.update({"What": {"spit_up": "Spit-up", "vomit": "Vomit"}.get(get("type")), "How much": SIZES.get(get("size")),
                      "After feed": names.get(str(get("feed_id")), "An earlier feed") if get("feed_id") else None,
                      "Green or yellow": "Yes" if get("bile") else None, "Blood": "Yes" if get("blood") else None})
    elif kind == "pumping":
        found.update({"Amount": f"{number(get('amount'))} {'oz' if get('unit') == 'oz' else 'mL'}" if get("amount") is not None else None,
                      "Side": (get("side") or "").capitalize() or None,
                      "How long": minutes_words(get("duration_minutes")) if get("duration_minutes") is not None else None})
    elif kind == "medicine":
        found.update({"Medicine": get("name"), "Dose": get("dose")})
    elif kind == "temperature":
        found.update({"Temperature": f"{number(get('value'))}°{(get('unit') or '').upper()}", "Taken": (get("method") or "").capitalize() or None})
    elif kind == "growth":
        found.update({label: measured(get(key), get(f"{key}_unit")) if get(key) is not None else None
                      for key, label in (("weight", "Weight"), ("length", "Length"), ("head", "Head"))})
    elif kind == "custom":
        found.update({"Log": get("label"), "Value": f"{number(get('value'))} {get('unit') or ''}".strip() if get("value") is not None else None})
    elif kind == "event":
        category = get("category")
        found.update({
            "All day": "Yes" if all_day else None,
            "Ends": last_words(get("end"), zone, today, all_day) if get("end") else None,
            "Repeats": repeat_words(get("recurrence"), today),
            "Single dates": "\n".join(date_words(item, home, place.zone, today, all_day) for item in get("exceptions") or []) or None,
            "Type": (category or "").capitalize() if category and category != "other" else get("category_label") or (category or "").capitalize() or None,
            "Place": get("location"), "With": ", ".join(get("attendees") or []) or None, "Doctor": get("doctor"),
            "Visit for": ("You" if get("for_member") == place.user_id else "The other parent") if get("for_member") else None,
            "Reminder": reminder_words(get("reminder_minutes"), all_day), "Result": (get("result_status") or "").capitalize() or None,
            "Results": get("results"), "Follow-up": get("follow_up"),
        })
    elif kind == "routine":
        at = instant_of(get("reminder_at")) if get("reminder_at") else None
        repeat = {"daily": "every day", "weekly": "every week"}.get(get("repeat"))
        found.update({
            "List": {"checklist": "Checklist", "schedule": "Reminder or routine"}.get(get("routine_type")),
            "Items": "\n".join(f"{'✓' if item.get('done') else '○'} {item['label']}" for item in get("items") or []) or None,
            "Reminder": f"{when_words(at, zone, today)}{f', then {repeat}' if repeat else ''}{'' if get('enabled') else ' (off)'}" if at else None,
        })
    if get("event_id"):
        found["Visit"] = names.get(str(get("event_id")), "A visit")
    if kind != "question":
        found["Note"] = entry["body"] or None
    return found


def settled(kind, data):
    """An entry's data as the API keeps it, without a feed's timer, which a change by hand replaces."""
    model = DATA_MODELS[kind]
    data = {key: value for key, value in data.items() if key in model.model_fields}
    if kind == "feeding":
        data = {key: value for key, value in data.items() if key not in ("state", "actions", "end_at")}
    return model.model_validate(data).model_dump(mode="json")


def held(kind, data, key):
    """What an entry has for one field. An empty one is written as that field's own empty, so a save can always send it."""
    return data[key] if key in data else DATA_MODELS[kind].model_fields[key].get_default(call_default_factory=True)


def blank(value):
    return value is None or value is False or value in ("", [], "none")


def changed_lines(kind, was, entry, place, names):
    """One line per thing that changes, and proof that nothing changes without one."""
    before, after = facts(kind, was, place, names) if was else {}, facts(kind, entry, place, names)
    lines = [{"label": label, "before": before.get(label), "after": after.get(label)}
             for label in dict.fromkeys([*before, *after]) if before.get(label) != after.get(label)]
    shown = {line["label"] for line in lines}
    old = settled(kind, was["data"]) if was else {
        key: field.get_default(call_default_factory=True) for key, field in DATA_MODELS[kind].model_fields.items() if not field.is_required()}
    own = {"title": {"Title", "Medicine", "Log", "Value", "Question"}, "body": {"Note", "Question"}, "child_id": {"For", "Visit for"}, "at": {"When"}}
    for key, labels in own.items():
        if was and was[key] != entry[key] and not labels & shown:
            raise Problem(f"{key} can't be changed here: they can change it in the app")
    for key in {**old, **entry["data"]}:
        value, stood = entry["data"].get(key), old.get(key)
        if lines and value != stood and not (blank(value) and blank(stood)) and (was or key != "timezone") and SHOWN[kind].get(key) not in shown:
            raise Problem(f"{key} can't be changed here: they can change it in the app")
    return lines


async def names_of(tools, db, owner):
    children = await db.scalars(select(BabyChild).where(row_scope(BabyChild, owner, tools.generation), BabyChild.deleted_at.is_(None)))
    return {child.id: child.name for child in children}


async def readable_entry(tools, db, owner, text, name="entry_id"):
    """An entry the model read for this question, as it still stands, that this parent may change."""
    found = identifier(text, name)
    read = tools.citable.get(str(found))
    if read is None:
        raise Problem(f"Read the entry first: {name} has to be an id a tool gave you for this question")
    try:
        row = await owned(db, BabyRecord, owner, tools.generation, found)
    except HTTPException:
        raise Problem("That entry isn't there any more") from None
    if read.get("revision") != row.revision:
        raise Problem("That entry just changed: read it again first")
    if caregiving(row, owner):
        raise Problem("Only a parent in that family can change this")
    return row


def changeable(row, *, deleting=False):
    data = row.data or {}
    if data.get("private_recovery") or is_labor_record(row) or data.get("birth_record") or data.get("completed_test"):
        raise Problem("That entry is only changed on its own screen in the app: tell them to open it there")
    if form_for(row.kind, data) is None:
        raise Problem("Saved posts, categories, contractions and kick counts are only changed in the app")
    if row.kind == "feeding" and data.get("state") == "running":
        raise Problem("That feed's timer is still running: end it with feed_timer first, and once that's saved it can be changed. "
                      "One started by mistake is deleted on Today")
    if not deleting and row.kind == "event" and data.get("paste_origin"):
        raise Problem("That event came from words they pasted, so it's changed on its own screen")


class Batch(NamedTuple):
    """What else is on the same card, which each change has to hold together with."""

    leaving: set  # Entries it deletes.
    woken: set  # Running sleeps it ends.
    asleep: set  # Children it has started a sleep for.
    nursing: dict  # When it starts a feed's timer, by child.
    nursed: list  # The child and time of each breastfeed it adds or moves.
    feeds: dict  # The child and data each feed it changes will have.


def batch_of(forms, tools):
    leaving, woken = set(), set()
    for form in forms:
        try:
            found = identifier(form.entry_id) if form.entry_id else None
        except Problem:
            continue
        # Only what it has read: naming another entry here says nothing about it.
        if found and str(found) in tools.citable:
            if form.kind == "delete":
                leaving.add(found)
            elif form.kind == "sleep" and form.end:
                woken.add(found)
    return Batch(leaving, woken, set(), {}, [], {})


async def similar(tools, db, owner, kind, entry, place, names, leaving):
    """A log of the same kind for the same baby within a few minutes, which may be the same thing logged twice."""
    if kind not in BABY_LOGS - {"growth", "milestone"}:
        return None
    rows = await db.scalars(select(BabyRecord).where(
        row_scope(BabyRecord, owner, tools.generation), BabyRecord.deleted_at.is_(None), BabyRecord.kind == kind,
        BabyRecord.child_id == entry["child_id"], BabyRecord.occurred_at.between(entry["at"] - NEARBY, entry["at"] + NEARBY),
        BabyRecord.id.not_in(leaving)).order_by(BabyRecord.occurred_at).limit(1))
    row = rows.first()
    if row is None:
        return None
    try:
        said = facts(kind, as_entry(row), place, names)
    except (AttributeError, KeyError, TypeError, ValueError):
        said = {}  # A log from before these rules: it's still there to point out.
    detail = ", ".join(value for label, value in said.items() if value and label not in {"When", "For", "Note", "Title", "Woke"})
    return f"{TITLES.get(kind, row.title)} already logged at {clock(row.occurred_at, place.zone)}{f': {detail}' if detail else ''}"


def as_entry(row):
    return {"title": row.title, "body": row.body or "", "child_id": row.child_id, "at": row.occurred_at.astimezone(UTC),
            "data": copy.deepcopy(row.data or {})}


async def child_for(form, tools, db, owner, kind, row):
    """Whose it is. A baby's log always has a baby; the rest can be everyone's."""
    if form.kind == "parent_log" or getattr(form, "for_me", None):
        return None
    if form.child_id is None and row is not None:
        return row.child_id
    if form.child_id not in (None, "none"):
        identifier(form.child_id, "child_id")
    found = await which_child(tools, db, owner, form.child_id)
    if found is None:
        if kind in BABY_LOGS or form.kind == "shot":
            raise Problem("Say which child this is for")
        return None
    child = await owned(db, BabyChild, owner, tools.generation, found)
    if caregiving(child, owner):
        raise Problem(f"Only {child.name}'s parents can add or move this")
    # Only a journal entry of theirs alone can name a baby kept somewhere else.
    alone = kind == "journal" and getattr(owner, "enabled", False) and row is not None and owner.grant(row, kinds=False).space.kind == "personal"
    if row is not None and not alone and child.space_id != row.space_id:
        raise Problem(f"This entry and {child.name} are shared with different people, so it can't be {child.name}'s")
    return child.id


async def born(tools, db, owner, child_id, day):
    child = await owned(db, BabyChild, owner, tools.generation, child_id)
    child_item(tools, child)
    if child.birth_date is None:
        raise Problem(f"{child.name} isn't born yet in the app, so this can't be logged for them")
    if day < child.birth_date:
        raise Problem(f"That's before {child.name} was born: check the date")


async def unlinked(row, entry, tools, db, owner):
    """An entry moved to another child leaves what it was linked to, and the card says so: the API would drop it unsaid."""
    data = entry["data"]
    for key in ("from_bottle", "feed_id"):
        data.pop(key, None)
    if data.get("event_id"):
        try:
            whose = (await owned(db, BabyRecord, owner, tools.generation, identifier(data["event_id"]))).child_id
        except HTTPException:
            whose = "gone"
        if whose not in (None, entry["child_id"]):
            data.pop("event_id")


async def linked_to(form, row, entry, tools, db, owner, batch):
    """Each entry the form links to, once it's one this can be linked to."""
    for text, wanted in linked_ids(form):
        linked = await readable_entry(tools, db, owner, text, "the linked id")
        # As it will be by then: the same card may change it first.
        child_id, data = batch.feeds.get(linked.id, (linked.child_id, linked.data or {}))
        if linked.kind != wanted or (child_id != entry["child_id"] and (wanted == "feeding" or child_id is not None)):
            raise Problem(f"The linked entry has to be {'a feed' if wanted == 'feeding' else 'a visit'} of the same child")
        if linked.id in batch.leaving or (row is not None and linked.id == row.id):
            raise Problem("It can't be linked to itself, or to an entry this deletes")
        if row is not None:
            home = row.space_id
        elif entry["child_id"] and not getattr(form, "just_me", None):
            home = (await owned(db, BabyChild, owner, tools.generation, entry["child_id"])).space_id
        else:
            home = linked.space_id
            if getattr(form, "just_me", None) and getattr(owner, "enabled", False) and owner.grant(linked, kinds=False).space.kind != "personal":
                raise Problem("A private question can't be on a visit the family shares: leave out just_me or the visit")
        if linked.space_id != home:
            raise Problem("Those two entries are shared differently, so they can't be linked")
        if form.kind == "feed" and (first := data.get("from_bottle")):
            raise Problem(f"That feed was itself from an earlier bottle: use {first}")
        if form.kind == "feed" and data.get("contents") != "formula":
            raise Problem("A leftover is from an earlier formula bottle")
        yield linked


async def running(tools, db, owner, kind, child_id, *shape):
    return await db.scalar(select(BabyRecord).where(
        row_scope(BabyRecord, owner, tools.generation), BabyRecord.deleted_at.is_(None), BabyRecord.kind == kind,
        BabyRecord.child_id == child_id, *shape).order_by(BabyRecord.occurred_at.desc(), BabyRecord.id.desc()).limit(1))


async def started(form, at, tools, db, owner, place, names, batch):
    """A feed's timer, started: a new entry holding its first tap, just as the app's own button makes it."""
    if form.entry_id:
        raise Problem("Starting a feed makes a new entry, so entry_id is null")
    if not form.side:
        raise Problem("Ask which side it's starting on: left or right")
    child_id = await child_for(form, tools, db, owner, "feeding", None)
    newest = await running(tools, db, owner, "feeding", child_id, BabyRecord.data["method"].as_string() == "breast",
                           BabyRecord.occurred_at <= place.now + FEED_START_TOLERANCE)  # The other phone may run ahead.
    if child_id in batch.nursing or (newest and (newest.data or {}).get("state") == "running"):
        raise Problem("A feed's timer is already running for this baby: read latest_care, then switch, or end that one first")
    if newest and newest.occurred_at >= at:
        raise Problem(f"A breastfeed is logged at {clock(newest.occurred_at, place.zone)}, after that start, so a timer can't run from then: "
                      "add it whole with feed instead")
    await born(tools, db, owner, child_id, at.astimezone(place.zone).date())
    entry = {"title": TITLES["feeding"], "body": "", "child_id": child_id, "at": at, "data": {
        "method": "breast", "side": form.side, "state": "running", "actions": [{"id": str(uuid4()), "action": "start", "at": iso(at), "side": form.side}]}}
    RecordCreate.model_validate({"kind": "feeding", "title": entry["title"], "body": "", "child_id": child_id, "occurred_at": at, "data": copy.deepcopy(entry["data"])})
    batch.nursing[child_id] = at
    said = facts("feeding", entry, place, names)
    twice = await similar(tools, db, owner, "feeding", entry, place, names, batch.leaving)
    return {**change("add", None, "feeding", entry), "entry": {"body": "", "data": entry["data"]}, "lines": [
        {"label": label, "before": None, "after": after} for label, after in (
            ("When", said["When"]), ("For", said["For"]), ("Side", said["Side"]), ("Timer", "Running"))], **({"similar": twice} if twice else {})}


async def tapped(form, at, tools, db, owner, place):
    """The next tap on a feed that's running. Only the tap is sent, so nothing the other phone does meanwhile is written over."""
    if not form.entry_id:
        raise Problem("Read latest_care first, and pass the running feed's id")
    row = await readable_entry(tools, db, owner, form.entry_id)
    taps = (row.data or {}).get("actions") or []
    timer = reduce_feed(taps) if row.kind == "feeding" and (row.data or {}).get("state") == "running" else None
    if not timer or timer["finished"] or not timer["segments"]:
        raise Problem("That feed isn't running: change it with feed")
    if len(taps) >= 100:  # `FeedingData.actions` holds no more.
        raise Problem("That feed's timer has as many taps as one can hold, so it can't take another")
    side, latest = timer["segments"][-1]["side"], max(instant_of(tap["at"]) for tap in taps)
    latest += timedelta(microseconds=-latest.microsecond % 1000)  # No earlier than it once `iso` has cut it to the millisecond.
    if form.at is None:
        at = max(at, latest)  # The phone that tapped last may run a little ahead.
    elif at == latest.replace(second=0, microsecond=0):
        at = latest
    if at < latest:
        raise Problem(f"The last tap on that feed was at {clock(latest, place.zone)}, so the next one can't be before it")
    if form.do != "end" and at == latest:
        at += timedelta(milliseconds=1)  # Two taps at one instant are put in order by their ids.
    if form.do == "switch" and timer["paused"]:
        raise Problem("That feed is paused: resume it before switching sides")
    if form.do in ("pause", "resume") and timer["paused"] == (form.do == "pause"):
        raise Problem(f"That feed is already {'paused' if timer['paused'] else 'running'}")
    other = "right" if side == "left" else "left"
    if form.side and form.side != (other if form.do == "switch" else side):
        raise Problem(f"That feed is on the {side} side now")
    tap = {"action": "finish" if form.do == "end" else form.do, "at": iso(at), **({"side": other} if form.do == "switch" else {})}
    length = reduce_feed([*taps, {**tap, "id": str(uuid4())}])["duration_minutes"]
    if form.do == "end" and not length:
        raise Problem("That would leave the feed with no length: one started by mistake is deleted on Today" if length == 0
                      else "That would make it a feed of over 24 hours: ask when it really ended")
    today = place.now.astimezone(place.zone).date()
    when = clock(at, place.zone) if at.astimezone(place.zone).date() == today else when_words(at, place.zone, today)
    after = {"switch": f"{other.capitalize()} side from {when}", "pause": f"Paused at {when}", "resume": f"{side.capitalize()} side again from {when}",
             "end": f"Ended at {when}, {minutes_words(length) if length and length >= 1 else 'under 1 min'}"}[form.do]
    return {**change("tap", row, "feeding", as_entry(row)), "revision": row.revision, "tap": tap, "taps": [str(item["id"]) for item in taps],
            "lines": [{"label": "Timer", "before": "Paused" if timer["paused"] else f"{side.capitalize()} side", "after": after}]}


def happened(form, was, place):
    """When a log given only a day was: a saved one keeps its clock, and today is now. It's never quietly midnight."""
    day, today = (at.astimezone(place.zone).date() for at in (moment(form.at, place), place.now))
    if was and form.kind not in {"milestone", "shot"}:  # Those are a day, and have no clock to keep.
        return same_clock(form.at, was["at"], place)
    # A next dose counts from a medicine's time, so today isn't enough for one either.
    if (form.kind == "medicine" and day == today) or (day < today and form.kind in {"feed", "diaper", "sleep", "spit_up", "medicine", "temperature", "pumping"}):
        raise Problem("Ask about what time that was: the day alone isn't enough")
    return place.now if day == today else datetime.combine(day, time(12), place.zone).astimezone(UTC)


async def prepared(form, tools, db, owner, place, names, batch):
    """One change, checked and in full, or the ``Problem`` with it."""
    if form.kind == "delete":
        row = await readable_entry(tools, db, owner, form.entry_id)
        changeable(row, deleting=True)
        entry = as_entry(row)
        lines = [{"label": label, "before": value, "after": None} for label, value in facts(row.kind, entry, place, names).items() if value]
        return {**change("delete", row, row.kind, entry), "revision": row.revision, "lines": lines,
                **({"every_date": True} if (row.data or {}).get("recurrence") else {})}
    if form.kind == "feed_timer":
        at = timed(form.at, place) if form.at is not None else place.now
        at -= timedelta(microseconds=at.microsecond % 1000)
        if at > place.now + timedelta(minutes=1):
            raise Problem("That time hasn't happened yet: check the day, and whether it's AM or PM")
        if form.do == "start":
            return await started(form, at, tools, db, owner, place, names, batch)
        return await tapped(form, at, tools, db, owner, place)
    kind, fill = FORMS[form.kind]
    row = await readable_entry(tools, db, owner, form.entry_id) if form.entry_id else None
    if row is not None:
        changeable(row)
        if form_for(row.kind, row.data or {}) != form.kind:
            raise Problem(f"That entry is a {form_for(row.kind, row.data or {})}, not a {form.kind}")
    was = as_entry(row) if row is not None else None
    entry = {**(copy.deepcopy(was) if was else {"title": TITLES.get(kind, ""), "body": "", "at": place.now, "data": {}}), "was": was, "new": was is None}
    entry["child_id"] = await child_for(form, tools, db, owner, kind, row)
    if getattr(form, "just_me", None) is not None and was:
        raise Problem("Who sees a saved entry is changed on its own screen in the app")
    if form.at is not None:
        entry["at"] = happened(form, was, place) if kind in HAPPENED | {"question"} and not has_time(form.at) else same_minute(was and was["at"], moment(form.at, place))
    elif was is None and kind == "event":
        raise Problem("Say when it is")
    if form.note is not None:
        entry["body"] = form.note.strip()
    if "note" in form.clear:
        entry["body"] = ""
    if kind == "milestone" or form.kind == "shot":  # A day, not a time: kept at noon, as the app keeps it.
        day = entry["at"].astimezone(place.zone).date()
        if was is None or day != was["at"].astimezone(place.zone).date():
            entry["at"] = datetime.combine(day, time(12), place.zone).astimezone(UTC)
        elif was:
            entry["at"] = was["at"]
    if was and entry["child_id"] != was["child_id"]:
        await unlinked(row, entry, tools, db, owner)
    fill(form, entry, place)
    links = {}
    async for linked in linked_to(form, row, entry, tools, db, owner, batch):
        links[str(linked.id)] = (linked.title if linked.kind == "event" else TITLES["feeding"]) + " " + when_words(
            linked.occurred_at, place.zone, place.now.astimezone(place.zone).date())
    names = {**names, **links}
    if kind == "feeding" and row is not None:
        batch.feeds[row.id] = (entry["child_id"], dict(entry["data"]))
    today = place.now.astimezone(place.zone).date()
    if kind in HAPPENED and (was is None or entry["at"] != was["at"] or "duration_minutes" in entry["data"]):
        # A day counts from its start, so noon today is fine in the morning.
        ahead = entry["at"].astimezone(place.zone).date() > today if kind == "milestone" or form.kind == "shot" else entry["at"] > place.now + timedelta(minutes=1)
        if ahead:
            raise Problem("That time hasn't happened yet: check the day, and whether it's AM or PM")
        length = entry["data"].get("duration_minutes") if kind == "feeding" and not entry.get("keeps_timer") else None
        if length and entry["at"] + timedelta(minutes=length) > place.now + timedelta(minutes=1):
            raise Problem("That feed would end after now: check when it started")
    if kind == "sleep" and entry["data"].get("end_at") and instant_of(entry["data"]["end_at"]) > place.now + timedelta(minutes=1):
        raise Problem("That wake-up time hasn't happened yet")
    if kind == "sleep" and was is None and not entry["data"].get("end_at"):
        if entry["child_id"] in batch.asleep or await running(
                tools, db, owner, "sleep", entry["child_id"], BabyRecord.data["end_at"].as_string().is_(None),
                BabyRecord.id.not_in(batch.leaving | batch.woken)):
            raise Problem("A sleep is already running: read latest_care, then change that one, or end it first")
        batch.asleep.add(entry["child_id"])
    if kind == "feeding" and entry["data"].get("method") == "breast" and (was is None or was["data"].get("method") != "breast" or any(
            was[key] != entry[key] for key in ("at", "child_id"))):
        timing = await running(tools, db, owner, "feeding", entry["child_id"], BabyRecord.data["state"].as_string() == "running")
        if timing and entry["at"] >= timing.occurred_at:
            raise Problem(f"A feed's timer has been running since {clock(timing.occurred_at, place.zone)}, and this would end it: end that one with "
                          "feed_timer first, and add this once that's saved")
        batch.nursed.append((entry["child_id"], entry["at"]))
    if entry["child_id"] and (kind in BABY_LOGS or form.kind == "shot") and (was is None or entry["at"] != was["at"] or entry["child_id"] != was["child_id"]):
        await born(tools, db, owner, entry["child_id"], entry["at"].astimezone(place.zone).date())
    if kind == "event" and was:  # A moved start or a new repeat leaves behind the changes to dates it no longer has.
        from app.domains.baby.router import reconciled_event

        entry["data"] = reconciled_event(entry["data"], entry["at"])
    try:
        entry["data"] = settled(kind, entry["data"])
        RecordCreate.model_validate({key: value for key, value in (
            ("kind", kind), ("title", entry["title"]), ("body", entry["body"]), ("child_id", entry["child_id"]),
            ("occurred_at", entry["at"]), ("data", copy.deepcopy(entry["data"])))})
    except ValidationError as failure:
        raise Problem("; ".join(": ".join(filter(None, (
            str(error["loc"][-1]) if error["loc"] else "", error["msg"].removeprefix("Value error, ")))) for error in failure.errors()[:3])) from None
    lines = changed_lines(kind, was, entry, place, names)
    if not lines:
        raise Problem("That's how it already is, so there's nothing to change")
    made = {**change("edit" if was else "add", row, kind, entry), "lines": lines}
    if was:
        old = settled(kind, was["data"])
        keys = [key for key in {**old, **entry["data"]} if held(kind, old, key) != held(kind, entry["data"], key)]
        moved = [key for key in ("title", "body", "child_id", "at") if was[key] != entry[key]]
        return {**made, "revision": row.revision,
                "was": {**top(was, moved), "data": {key: held(kind, old, key) for key in keys}},
                "now": {**top(entry, moved), "data": {key: held(kind, entry["data"], key) for key in keys}},
                **({"keeps_timer": True} if entry.get("keeps_timer") else {})}
    twice = await similar(tools, db, owner, kind, entry, place, names, batch.leaving)
    return {**made, "entry": {"body": entry["body"], "data": entry["data"]},
            **({"just_me": form.just_me} if getattr(form, "just_me", None) is not None else {}), **({"similar": twice} if twice else {})}


def top(entry, keys):
    """An entry's own fields, by the names its record has them under."""
    made = {key: entry[key] for key in keys}
    if made.get("child_id"):
        made["child_id"] = str(made["child_id"])
    if "at" in made:
        made["occurred_at"] = iso(made.pop("at"))
    return made


def change(action, row, kind, entry):
    return {"id": str(uuid4()), "action": action, "record_id": str(row.id) if row is not None else str(uuid4()), "kind": kind,
            "title": entry["title"], "child_id": str(entry["child_id"]) if entry["child_id"] else None, "occurred_at": iso(entry["at"])}


def one_id(text):
    """An id the same however it's written, so one entry in two forms is caught."""
    try:
        return identifier(text)
    except Problem:
        return text


def brief(text):
    """Enough of a line to say what's on the card: the model wrote the rest, or read it already."""
    return text if text is None or len(text) <= 200 else f"{text[:200]}\u2026"


async def prepare(tools, db, owner, arguments):
    """Every change of this message, ready to show, or what's wrong with each one that isn't. All of them or none."""
    tools.changes = []
    try:
        forms = Changes.model_validate_json(arguments or "{}").changes
    except ValidationError as failure:
        return {"error": "invalid_changes", "problems": [
            {"change": next((part + 1 for part in error["loc"] if isinstance(part, int)), None),
             "field": str(error["loc"][-1]) if error["loc"] else None, "problem": error["msg"]} for error in failure.errors()[:10]]}
    place, names = Place(tools.zone, now(), tools.user_id), await names_of(tools, db, owner)
    touched, batch = [one_id(form.entry_id) for form in forms if form.entry_id], batch_of(forms, tools)
    if len(set(touched)) != len(touched):
        return {"error": "invalid_changes", "problems": [{"change": None, "problem": "Put everything that changes on one entry in one form"}]}
    made, problems = [], []
    for index, form in enumerate(forms, 1):
        try:
            made.append(await prepared(form, tools, db, owner, place, names, batch))
        except Problem as problem:
            problems.append({"change": index, "problem": str(problem)})
        except ChoiceNeeded as needed:
            problems.append({"change": index, "problem": "Ask which child", "children": needed.children})
        except NotThisChild:
            problems.append({"change": index, "problem": "This chat is about another child: they can switch child, or ask without one chosen"})
        except HTTPException:
            problems.append({"change": index, "problem": "That child or entry isn't there any more"})
        except (AttributeError, KeyError, TypeError, ValueError) as failure:  # Kept before today's rules, so only the app's own screen reads it.
            logger.warning("Ask couldn't prepare a change to an entry (%s)", type(failure).__name__)
            problems.append({"change": index, "problem": "That entry was saved by an older version, so it's changed on its own screen in the app"})
    if any(child in batch.nursing and at >= batch.nursing[child] for child, at in batch.nursed):
        problems.append({"change": None, "problem": "Only the newest breastfeed can be on the timer, and this card has another at or after its start. "
                         "Check the times, or do one of them first"})
    if not problems and len(json.dumps(made, ensure_ascii=False)) > CARD_MAX:
        problems.append({"change": None, "problem": "That's too much for one card: prepare fewer at once, or have them add the longest in the app"})
    if problems:
        return {"error": "not_ready", "problems": problems}
    tools.changes = made
    return {"status": "ready_for_the_parent_to_save", "next": NOT_SAVED, "changes": [
        {"action": item["action"], "kind": item["kind"], "lines": [{key: brief(value) for key, value in line.items()} for line in item["lines"]],
         **{key: item[key] for key in ("similar", "every_date") if key in item}} for item in made]}


def in_a_few_words(item):
    """A change, for the model to know it by."""
    said = [f"{line['label']} {line['before']} to {line['after']}" if line["before"] and line["after"]
            else str(line["after"] or f"no {line['label'].lower()}") for line in item["lines"]] if item["action"] != "delete" else []
    detail = f" ({'; '.join(said)})" if said else ""
    return f"{'timer on' if item['action'] == 'tap' else item['action']} {item['title']}{detail}"[:600]


def became(item, row):
    """What came of one prepared change, read from the entry itself: nothing the phone says is needed."""
    if item["action"] == "add":
        return "not saved" if row is None else "saved, then removed" if row.deleted_at else "saved" if row.revision == 1 else "saved, and changed since"
    if row is None:
        return "not saved"
    if item["action"] == "delete":
        return "deleted" if row.deleted_at else "not deleted"
    if row.deleted_at:
        return "the entry was removed"
    if item["action"] == "tap":  # Its own id says whether it's in, whatever else has happened to the feed.
        return "saved" if any(str(tap.get("id")) == item["id"] for tap in (row.data or {}).get("actions") or []) else "not saved"
    if row.revision == item["revision"]:
        return "not saved"
    data = settled(row.kind, row.data or {})

    def holds(values):
        return all(held(row.kind, data, key) == value for key, value in values["data"].items()) and all(
            (iso(row.occurred_at) if key == "occurred_at" else str(row.child_id) if key == "child_id" and row.child_id else getattr(row, key)) == value
            for key, value in values.items() if key != "data")

    return "saved" if holds(item["now"]) else "not saved, or undone" if holds(item["was"]) else "changed since, so read it again"


async def outcomes(db, owner, generation, messages):
    """For each earlier answer with a card, whether each change on it was saved, for the model to go on from."""
    cards = {message.id: message.content["changes"] for message in messages
             if message.role == "assistant" and (message.content or {}).get("changes")}
    ids = {found for items in cards.values() for item in items if (found := record_of(item))}
    if not ids:
        return {}
    rows = {row.id: row for row in await db.scalars(select(BabyRecord).where(row_scope(BabyRecord, owner, generation), BabyRecord.id.in_(ids)))}

    def said(item):
        # A card of another version, or an entry kept before today's rules, never stops the chat: it's read again instead.
        try:
            return f"{in_a_few_words(item)}: {became(item, rows.get(record_of(item)))}"
        except (AttributeError, KeyError, TypeError, ValueError) as failure:
            logger.warning("Ask couldn't say what came of a change (%s)", type(failure).__name__)
            return "a change: not known, so read the entry again"

    return {message: f"\n[App note, not your words. The card under this answer: {' | '.join(map(said, items))}]" for message, items in cards.items()}


def record_of(item):
    try:
        return identifier(item["record_id"])
    except (KeyError, Problem, TypeError):
        return None
