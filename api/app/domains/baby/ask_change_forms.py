"""The forms Ask fills in to prepare a change, one per kind of entry, and the entry each one makes.

A form holds only what a parent could type in the app's own screen for that kind. Everything else an entry holds (its
photos, timer taps, who it's shown to, the server's own marks) stays as it is and isn't here to be set. In a form, null
leaves a field as it is, and ``clear`` empties one.
"""

from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal, NamedTuple
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import regex
from pydantic import Field

from app.domains.baby.ask_layout import js_round
from app.domains.baby.feeds import instant, reduce_feed, retimed
from app.domains.baby.recurrence import is_start
from app.domains.baby.schemas import (
    BOTTLE_MAX,
    DiaperColor,
    DiaperTexture,
    DomainModel,
    EventCategory,
)

GRAMS_PER_POUND = 453.59237
THERMOMETER = {"f": (68, 122), "c": (20, 50)}  # What the app's own form takes, so the wrong scale is caught.
PARENT_LABELS = {"feeling": "How I'm feeling", "weight": "My weight", "blood_pressure": "Blood pressure",
                 "vitamin_or_medicine": "Vitamins and medicine"}
SHOT = "Shot"
# A custom log with one of these names would turn into that tracker on the next read (the app's `reservedLabels`).
RESERVED_LABELS = {*map(str.lower, PARENT_LABELS.values()), "shot", "shots", "note", "breastfeed", "bottle", "diaper", "sleep",
                   "spit-up", "kick counter", "contraction timer", "pumping", "medicine", "temperature", "growth", "custom",
                   "my vitamins & medicine", "milestones"}
TITLES = {"feeding": "Feeding", "sleep": "Sleep", "diaper": "Diaper", "spit_up": "Spit-up", "pumping": "Pumping",
          "temperature": "Temperature", "growth": "Growth"}
Unit = Literal["ml", "oz"]
Text = Annotated[str, Field(min_length=1, max_length=240)]


class Problem(ValueError):
    """Why a change can't be prepared as asked, in words the model can act on."""


class Place(NamedTuple):
    zone: ZoneInfo
    now: datetime
    user_id: str


class Form(DomainModel):
    """The tool's description says what these mean, once for every kind."""

    entry_id: str | None
    at: str | None
    note: str | None = Field(max_length=20_000)


class ChildForm(Form):
    child_id: str | None


class FeedForm(ChildForm):
    kind: Literal["feed"]
    method: Literal["breast", "bottle", "other"] | None
    amount: float | None = Field(description="what the baby drank")
    unit: Unit | None
    contents: Literal["breast_milk", "formula"] | None
    side: Literal["left", "right", "both"] | None
    minutes: float | None = Field(description="how long a breastfeed lasted. A new at moves only the start and keeps the end, so if the whole "
                                              "feed was at another time, pass its minutes too")
    made_amount: float | None = Field(description="a new formula bottle: how much was made, in unit")
    leftover_of: str | None = Field(description="the id of the earlier formula bottle this was the rest of, however long ago that was; made_amount is then null")
    clear: list[Literal["note", "amount", "contents", "side", "minutes", "made_amount", "leftover_of"]]


class FeedTimerForm(DomainModel):
    kind: Literal["feed_timer"]
    do: Literal["start", "switch", "pause", "resume", "end"] = Field(
        description="a breastfeed as it happens, on its live timer. One that's already over is a feed")
    entry_id: str | None = Field(description="the feed that's running; null to start one")
    child_id: str | None
    side: Literal["left", "right"] | None = Field(description="to start, or the side switched to")
    at: str | None = Field(description="null for right now")


class DiaperForm(ChildForm):
    kind: Literal["diaper"]
    type: Literal["wet", "dirty", "both", "dry"] | None = Field(description="dirty is poo; both is pee and poo")
    color: DiaperColor | None
    texture: DiaperTexture | None
    texture_note: str | None = Field(description="only with texture other")
    clear: list[Literal["note", "color", "texture", "texture_note"]]


class SleepForm(ChildForm):
    kind: Literal["sleep"]
    end: str | None = Field(description="when she woke; null when adding means still asleep")
    clear: list[Literal["note"]]


class SpitUpForm(ChildForm):
    kind: Literal["spit_up"]
    type: Literal["spit_up", "vomit"] | None
    size: Literal["small", "half", "most"] | None = Field(description="how much of the feed came up")
    after_feed: str | None = Field(description="the id of the feed it followed")
    bile: bool | None = Field(description="green or yellow")
    blood: bool | None
    clear: list[Literal["note", "after_feed"]]


class PumpingForm(ChildForm):
    kind: Literal["pumping"]
    amount: float | None
    unit: Unit | None
    side: Literal["left", "right", "both"] | None
    minutes: float | None
    clear: list[Literal["note", "amount", "side", "minutes"]]


class MedicineForm(ChildForm):
    kind: Literal["medicine"]
    name: str | None = Field(description="medicine given to the baby")
    dose: str | None = Field(description="as they said it, like 2.5 mL")
    clear: list[Literal["note", "dose"]]


class TemperatureForm(ChildForm):
    kind: Literal["temperature"]
    value: float | None
    unit: Literal["f", "c"] | None
    method: Literal["armpit", "rectal", "oral", "ear", "forehead", "other"] | None
    clear: list[Literal["note", "method"]]


class GrowthForm(ChildForm):
    kind: Literal["growth"]
    pounds: float | None
    ounces: float | None = Field(description="on top of pounds")
    kilograms: float | None
    length: float | None
    length_unit: Literal["in", "cm"] | None
    head: float | None
    head_unit: Literal["in", "cm"] | None
    visit_id: str | None = Field(description="the id of the visit it was measured at")
    clear: list[Literal["note", "weight", "length", "head", "visit_id"]]


class MilestoneForm(ChildForm):
    kind: Literal["milestone"]
    title: str | None = Field(description="a first or milestone, like First bath")
    clear: list[Literal["note"]]


class ShotForm(ChildForm):
    kind: Literal["shot"]
    name: str | None = Field(description="a vaccine the baby was given")
    visit_id: str | None
    clear: list[Literal["note", "visit_id"]]


class ParentLogForm(Form):
    kind: Literal["parent_log"]
    what: Literal["feeling", "weight", "blood_pressure", "vitamin_or_medicine"] | None
    text: str | None = Field(description="how they feel, what they took, or blood pressure as 120/80")
    weight: float | None
    weight_unit: Literal["lb", "kg"] | None
    clear: list[Literal["note"]]


class CustomForm(ChildForm):
    kind: Literal["custom"]
    title: str | None = Field(description="something no other kind fits, like Tummy time")
    clear: list[Literal["note"]]


class JournalForm(ChildForm):
    kind: Literal["journal"]
    title: str | None = Field(description="a few words of your own for what they wrote; their words go in note")
    just_me: bool | None = Field(description="true keeps a new one private to this parent")
    clear: list[Literal["note"]]


class QuestionForm(ChildForm):
    kind: Literal["question"]
    title: str | None = Field(description="the whole question to ask the doctor")
    visit_id: str | None
    just_me: bool | None
    clear: list[Literal["note", "visit_id"]]


class Repeat(DomainModel):
    every: int = Field(ge=1, le=99)
    unit: Literal["daily", "weekly", "monthly", "yearly"]
    until: str | None = Field(description="last day, YYYY-MM-DD, or null for no end")


class EventForm(ChildForm):
    kind: Literal["event"]
    only_on: str | None = Field(description="for one date of a repeating event: its original_start")
    cancel: bool | None = Field(description="with only_on: true takes that one date off, false puts it back")
    title: str | None
    end: str | None = Field(description="all day: its last day, as YYYY-MM-DD")
    all_day: bool | None
    category: EventCategory | None
    location: str | None
    attendees: list[str] | None
    doctor: str | None
    for_me: bool | None = Field(description="true for this parent's own visit, not the baby's; false when it's not")
    results: str | None
    result_status: Literal["unknown", "pending", "received"] | None
    follow_up: str | None
    reminder_minutes: list[int] | None = Field(description="minutes before the start to remind them; [] for none")
    repeat: Repeat | None
    just_me: bool | None
    clear: list[Literal["note", "end", "category", "location", "doctor", "for_me", "results", "result_status", "follow_up", "repeat"]]


class ChecklistForm(ChildForm):
    kind: Literal["checklist"]
    title: str | None = Field(description="a list, a routine, or a reminder")
    add_items: list[str] | None
    tick: list[str] | None = Field(description="items by their exact words")
    untick: list[str] | None
    remove_items: list[str] | None
    remind_at: str | None
    remind_repeat: Literal["none", "daily", "weekly"] | None
    just_me: bool | None
    clear: list[Literal["note", "remind_at"]]


class DeleteForm(DomainModel):
    kind: Literal["delete"]
    entry_id: str


AnyForm = Annotated[
    FeedForm | FeedTimerForm | DiaperForm | SleepForm | SpitUpForm | PumpingForm | MedicineForm | TemperatureForm | GrowthForm | MilestoneForm
    | ShotForm | ParentLogForm | CustomForm | JournalForm | QuestionForm | EventForm | ChecklistForm | DeleteForm,
    Field(discriminator="kind"),
]


class Changes(DomainModel):
    changes: list[AnyForm] = Field(min_length=1, max_length=10)


def strict_schema(model):
    """Pydantic's schema as a strict tool takes it: every property required, nothing extra, and no limits it can't read."""
    made = model.model_json_schema()
    shared = made.pop("$defs", {})

    def plain(node):
        if isinstance(node, list):
            return [plain(item) for item in node]
        if not isinstance(node, dict):
            return node
        if "$ref" in node:
            return plain(shared[node["$ref"].rsplit("/", 1)[-1]])
        options = node.get("anyOf")
        if options and len(options) == 2 and options[1] == {"type": "null"}:
            one = plain(options[0])
            if one.keys().isdisjoint({"properties", "items"}):  # A nullable list stays two options, as strict mode asks.
                one = {**one, "type": [one["type"], "null"], **({"enum": [*one["enum"], None]} if "enum" in one else {})}
                return {**one, **({"description": node["description"]} if "description" in node else {})}
        if "oneOf" in node:
            return {"anyOf": plain(node["oneOf"])}
        kept = {key: plain(value) for key, value in node.items()
                if key in {"type", "enum", "items", "anyOf", "description"} and not (key == "description" and "properties" in node)}
        if "const" in node:
            kept["enum"] = [node["const"]]
        if "properties" in node:
            named = sorted(node["properties"], key=lambda key: key != "kind")  # What it is comes before its details.
            kept.update(properties={key: plain(node["properties"][key]) for key in named}, required=named, additionalProperties=False)
        return kept

    return plain(made)


def has_time(text):
    """Whether it says a time, and isn't only a day."""
    return len(text.strip()) > len("2026-11-04")


def moment(text, place, name="time"):
    """An instant from the model. One written without an offset is a local time."""
    try:
        found = datetime.fromisoformat(text)
        if not found.tzinfo:
            local = found.replace(tzinfo=place.zone)
            # A clock going forward skips an hour, and a time inside it would quietly become another one. A day alone is just that day.
            if has_time(text) and local.astimezone(UTC).astimezone(place.zone).replace(tzinfo=None) != found:
                raise ValueError
            found = local
        if not 2000 <= found.year <= 2100:
            raise ValueError
        return found.astimezone(UTC)
    except (ValueError, OverflowError):
        raise Problem(f"The {name} {text!r} isn't a usable local ISO time with an offset") from None


def timed(text, place, name="time"):
    """A moment they gave a time of day for. A day alone is asked about, never read as midnight."""
    found = moment(text, place, name)
    if not has_time(text):
        raise Problem(f"The {name} {text!r} is only a day: ask what time")
    return found


def same_clock(text, saved, place):
    """A saved time moved to another day by its date alone. An hour the clocks skip that day is refused, like one they'd said."""
    local, day = saved.astimezone(place.zone), moment(text, place).astimezone(place.zone).date()
    return saved if day == local.date() else moment(datetime.combine(day, local.time()).isoformat(), place)


def midnight(instant, zone, days=0):
    return start_of(instant.astimezone(zone).date(), zone, days)


def start_of(day, zone, days=0):
    return datetime.combine(day + timedelta(days=days), time(), zone).astimezone(UTC)


def written_day(text, place, zone, name="day"):
    """The date in an all-day event's time: a day on its own calendar, as written, wherever they are now. A saved start
    read back in another offset is still its own midnight."""
    found = moment(text, place, name).astimezone(zone)
    return found.date() if has_time(text) and found.time() == time() else date.fromisoformat(text.strip()[:10])


def same_minute(saved, given):
    """A saved time read back to the minute, or the second, isn't a new time, so the rest of it stays."""
    return saved if saved and given in (saved.replace(second=0, microsecond=0), saved.replace(microsecond=0)) else given


def same_time(data, key, given):
    """An ISO time for a field that has one already, kept as it was when only its seconds are missing."""
    saved = data.get(key)
    return saved if saved and same_minute(instant(saved), given) == instant(saved) else iso(given)


def iso(instant):
    """To the millisecond, as the phone and its Lock Screen write one."""
    return instant.astimezone(UTC).isoformat(timespec="milliseconds" if instant.microsecond else "seconds").replace("+00:00", "Z")


def words(text, name="name", limit=240):
    text = " ".join((text or "").split())
    if not text:
        raise Problem(f"Give the {name}")
    if len(text) > limit:
        raise Problem(f"The {name} is too long: put the detail in note")
    return text


def put(data, form, **names):
    """Copy each filled field of the form to its key in the entry."""
    for name, key in names.items():
        value = getattr(form, name)
        if isinstance(value, str):
            value = value.strip()
            if not value:
                raise Problem(f"{name} is empty: give it, or use clear to take it off")
        if value is not None:
            data[key] = value


def drop(data, form, **names):
    for name in form.clear:
        for key in names.get(name, ()):
            data.pop(key, None)


def kept_whole(data, entry):
    """A unit with nothing to measure says nothing, and a timer's 12.4 minutes isn't changed by being read as 12."""
    saved = (entry["was"] or {}).get("data") or {}
    if data.get("amount") is None:  # What was made has a unit of its own.
        data.pop("unit", None)
        if saved.get("unit") and saved.get("amount") is None and saved.get("method") == data.get("method"):
            data["unit"] = saved["unit"]
    timed = saved.get("duration_minutes")
    if timed and timed >= 1 and data.get("duration_minutes") in {round(timed), js_round(timed)}:
        data["duration_minutes"] = timed


def minutes_fit(form, least=1):
    if form.minutes is not None and not (form.minutes > 0 and least <= form.minutes <= 1440):
        raise Problem("Minutes are from 1 to 1440")


def on_its_timer(form, entry, place):
    """A timed feed whose length wasn't given. Its end stays where she tapped it, so a corrected start changes how long it was."""
    taps = ((entry["was"] or {}).get("data") or {}).get("actions")
    if not taps or entry["data"].get("method") != "breast" or form.minutes is not None or "minutes" in form.clear:
        return
    entry["keeps_timer"] = True
    if entry["at"] == entry["was"]["at"]:
        return
    start = iso(entry["at"])
    moved, timer = retimed(taps, start), reduce_feed(taps)
    if not has_time(form.at):  # Only its start would move, and the rest of its taps stay on the old day.
        length = js_round(timer["duration_minutes"]) if timer["finished"] and timer["duration_minutes"] else None
        raise Problem("That feed was timed, so to move all of it to another day pass its minutes too: "
                      + (f"it was {max(length, 1)}" if length is not None else "its timer never ended, so ask how long it was"))
    if any(instant(item["at"]) < instant(start) for item in moved) or (timer["finished"] and not reduce_feed(moved)["duration_minutes"]):
        ended = timer["end_at"] and instant(timer["end_at"]).astimezone(place.zone).strftime("%-I:%M %p")
        raise Problem(f"That start is after the feed's own timer{f', which ended at {ended}' if ended else ''}. If the whole feed was at another "
                      "time, pass its minutes too")
    if timer["finished"]:
        entry["data"]["duration_minutes"] = reduce_feed(moved)["duration_minutes"]


def feed(form, entry, place):
    data = entry["data"]
    if form.method and form.method != data.get("method"):
        if data.get("attachment_ids"):
            raise Problem("This bottle has photos, so its kind of feed is changed in the app")
        data = entry["data"] = {"method": form.method}
    put(data, form, amount="amount", unit="unit", contents="contents", side="side", minutes="duration_minutes")
    unit = form.unit or data.get("unit") or (data.get("made") or {}).get("unit")
    drop(data, form, amount=("amount",), contents=("contents",), side=("side",), minutes=("duration_minutes",),
         made_amount=("made",), leftover_of=("from_bottle",))
    method = data.get("method")
    if not method:
        raise Problem("Say whether it was breast, bottle or other")
    if method != "breast" and (form.side or form.minutes is not None):
        raise Problem("Only a breastfeed has a side and minutes; put how long a bottle took in note")
    if method != "bottle" and (form.contents or form.made_amount is not None or form.leftover_of):
        raise Problem("Only a bottle has contents, an amount made or a leftover")
    if method == "breast" and form.amount is not None:
        raise Problem("A breastfeed has minutes, not an amount")
    if form.made_amount is not None:
        if not unit:
            raise Problem("Say whether the amount made is ml or oz")
        data["made"] = {"amount": form.made_amount, "unit": unit}
        if not form.leftover_of:
            data.pop("from_bottle", None)
    if form.leftover_of:
        data["from_bottle"] = form.leftover_of
        if form.made_amount is None:  # The rest of a bottle isn't a new one, even if it was logged as one.
            data.pop("made", None)
    if (data.get("made") or data.get("from_bottle")) and data.get("contents") != "formula":
        raise Problem("Only a formula bottle has an amount made or a leftover")
    if method == "bottle" and data.get("amount") is not None and data["amount"] > BOTTLE_MAX[data.get("unit") or "ml"]:
        raise Problem("That's more than a bottle holds: check the amount and unit")
    minutes_fit(form)
    kept_whole(data, entry)
    on_its_timer(form, entry, place)
    if method == "breast" and entry["new"] and not data.get("side"):
        raise Problem("Ask which side it was: left, right or both")


def diaper(form, entry, place):
    data = entry["data"]
    put(data, form, type="type", color="color", texture="texture", texture_note="texture_note")
    drop(data, form, color=("color",), texture=("texture", "texture_note"), texture_note=("texture_note",))
    if not data.get("type"):
        raise Problem("Say whether it was wet, dirty, both or dry")
    if data["type"] in {"wet", "dry"} and (form.color or form.texture):
        raise Problem("Only a poo has a color or texture")
    if form.texture_note and data.get("texture") != "other":
        raise Problem("Only texture other has a texture_note: put the rest in note")


def sleep(form, entry, place):
    was, slept = entry["was"], entry["data"].get("end_at")
    if form.end is not None:
        entry["data"]["end_at"] = same_time(entry["data"], "end_at", timed(form.end, place, "end"))
    elif slept and was and entry["at"] != was["at"] and not has_time(form.at):  # The whole sleep was another day, not only its start.
        entry["data"]["end_at"] = iso(instant(slept) + (entry["at"] - was["at"]))
    changed = form.end is not None or (was and entry["at"] != was["at"])  # A saved one may end the minute it began.
    if changed and entry["data"].get("end_at") and instant(entry["data"]["end_at"]) <= entry["at"]:
        raise Problem("A sleep can't end before it starts")


def spit_up(form, entry, place):
    data = entry["data"]
    put(data, form, type="type", size="size", after_feed="feed_id", bile="bile", blood="blood")
    drop(data, form, after_feed=("feed_id",))
    if not data.get("type") or not data.get("size"):
        raise Problem("Say whether it was a spit-up or a vomit, and whether it was small, about half or most of the feed")


def pumping(form, entry, place):
    data = entry["data"]
    put(data, form, amount="amount", unit="unit", side="side", minutes="duration_minutes")
    drop(data, form, amount=("amount",), side=("side",), minutes=("duration_minutes",))
    minutes_fit(form, least=0)  # The app takes part of a minute here.
    kept_whole(data, entry)


def medicine(form, entry, place):
    data = entry["data"]
    if form.name is not None:
        data["name"] = entry["title"] = words(form.name, limit=120)
    put(data, form, dose="dose")
    drop(data, form, dose=("dose",))
    if not data.get("name"):
        raise Problem("Say which medicine it was")


def temperature(form, entry, place):
    data = entry["data"]
    put(data, form, value="value", unit="unit", method="method")
    drop(data, form, method=("method",))
    if data.get("value") is None or data.get("unit") not in THERMOMETER:
        raise Problem("Give the reading and whether it's f or c")
    low, high = THERMOMETER[data["unit"]]
    if not low <= data["value"] <= high:
        raise Problem("No thermometer reads that: check the number and whether it's f or c")


def growth(form, entry, place):
    data = entry["data"]
    drop(data, form, weight=("weight", "weight_unit"), length=("length", "length_unit"), head=("head", "head_unit"), visit_id=("event_id",))
    if form.kilograms is not None and (form.pounds is not None or form.ounces is not None):
        raise Problem("Give the weight one way: kilograms, or pounds and ounces")
    if form.ounces is not None and form.pounds is not None and form.ounces >= 16:
        raise Problem("Ounces on top of pounds stay under 16")
    if any((getattr(form, name) or 0) < 0 for name in ("pounds", "ounces", "kilograms", "length", "head")):
        raise Problem("A measurement can't be less than nothing")
    # Kept in kg and cm, rounded as the app rounds them (`more-logs.ts`), so both show the same number.
    pounds = None if form.pounds is None and form.ounces is None else (form.pounds or 0) + (form.ounces or 0) / 16
    kilograms = form.kilograms if pounds is None else pounds * GRAMS_PER_POUND / 1000
    if kilograms is not None:
        data.update(weight=js_round(kilograms, 3), weight_unit="kg")
    for key in ("length", "head"):
        value, unit = getattr(form, key), getattr(form, f"{key}_unit")
        if value is not None:
            if unit is None:
                raise Problem(f"Say whether {key} is in or cm")
            data.update({key: js_round(value * 2.54 if unit == "in" else value, 1), f"{key}_unit": "cm"})
    put(data, form, visit_id="event_id")


def milestone(form, entry, place):
    if form.title is not None:
        if entry["data"].get("milestone_id"):
            raise Problem("This one is from the CDC's list, so its name stays")
        entry["title"] = words(form.title)
    if entry["new"] and not form.title:
        raise Problem("Say what the milestone was")


def shot(form, entry, place):
    data = entry["data"]
    data["label"] = SHOT
    if form.name is not None:
        entry["title"] = words(form.name)
    elif entry["new"]:
        raise Problem("Say which shot it was")
    put(data, form, visit_id="event_id")
    drop(data, form, visit_id=("event_id",))


def parent_log(form, entry, place):
    data = entry["data"]
    label = PARENT_LABELS.get(form.what) or data.get("label")
    if not label:
        raise Problem("Say what the log is: feeling, weight, blood_pressure or vitamin_or_medicine")
    if not entry["new"] and label != data.get("label"):
        raise Problem("A log can't become another kind: delete it and add the other")
    data["label"] = label
    if label == PARENT_LABELS["weight"]:
        put(data, form, weight="value", weight_unit="unit")
        if data.get("value") is None or data.get("unit") not in {"lb", "kg"} or not 0 < data["value"] <= 1000:
            raise Problem("Give their weight and whether it's lb or kg")
        entry["title"] = label
        return
    if form.weight is not None:
        raise Problem("Only a weight log has a weight")
    if form.text is not None:
        entry["title"] = words(form.text, "text")
    elif entry["new"]:
        raise Problem("Give the text")
    if label == PARENT_LABELS["blood_pressure"] and form.text is not None:
        top, _, bottom = entry["title"].replace(" ", "").partition("/")
        if not ((top + bottom).isascii() and top.isdigit() and bottom.isdigit() and 0 < int(top) <= 999 and 0 < int(bottom) <= 999):
            raise Problem("Write blood pressure as two numbers, like 120/80")
        entry["title"] = f"{top}/{bottom}"


def custom(form, entry, place):
    if form.title is not None:
        label = words(form.title)
        if label.lower().replace("\u2019", "'") in RESERVED_LABELS:
            raise Problem(f"{label} has its own kind: use that one")
        if len(label) > 80:
            raise Problem("The title is too long: put the detail in note")
        entry["data"]["label"] = entry["title"] = label
    elif entry["new"]:
        raise Problem("Say what it is")


def journal(form, entry, place):
    if form.title is not None:
        entry["title"] = words(form.title, "title")
    elif entry["new"]:
        raise Problem("Write a short title for it yourself, from their words")


def first_words(text):
    """The title of a question: the words it opens with, as the app cuts them (`journal-title.ts`)."""
    line = " ".join(text.strip().partition("\n")[0].split())
    letters = regex.findall(r"\X", line)  # As they're read, so an accent or a joined emoji is never cut through.
    if len(letters) <= 60 and len(line) <= 240:
        return line
    letters = letters[:59]
    while len("".join(letters)) > 239:  # Long joined emoji can still pass what a title takes.
        letters.pop()
    room = "".join(letters)
    space = room.rfind(" ")
    return room[:space if space >= 30 else None].rstrip(" ,;:.-\u2013\u2014(") + "\u2026"


def opens_with(title, body):
    """Whether a question's title is only how its words open, rather than one they gave it."""
    line = " ".join(body.strip().partition("\n")[0].split())
    return title == line or (title.endswith("\u2026") and line.startswith(title[:-1]))


def question(form, entry, place):
    """The app keeps a question's own words in its body, and titles it by how they open. So a new wording changes both."""
    was, asked = entry["was"], " ".join((form.title or "").split())
    if form.title is not None and not asked or entry["new"] and not asked:
        raise Problem("Give the question")
    if was and not opens_with(was["title"], was["body"]):
        entry["title"] = words(asked, "title") if asked else entry["title"]
    elif asked or entry["body"] != was["body"]:
        line, _, rest = was["body"].strip().partition("\n") if was else ("", "", "")
        line, rest = asked or line, rest if was and entry["body"] == was["body"] else entry["body"]
        entry["body"] = rest if rest.startswith(line) else f"{line}\n{rest}".strip()
        entry["title"] = first_words(entry["body"])
    put(entry["data"], form, visit_id="event_id")
    drop(entry["data"], form, visit_id=("event_id",))


def event_end(text, place, zone, all_day):
    if not all_day:
        return timed(text, place, "end")
    # An all-day end is kept as the midnight after its last day, which is also how the app reads it out. A date is the last day itself.
    end = moment(text, place, "end").astimezone(zone) if has_time(text) else None
    midnight_after = end and time() in (datetime.fromisoformat(text).time(), end.time())
    return start_of(written_day(text, place, zone, "end"), zone, 0 if midnight_after else 1)


def event(form, entry, place):
    data = entry["data"]
    if entry["new"]:
        data.update(timezone=str(place.zone), all_day=bool(form.all_day))
        entry["title"] = words(form.title, "title")
    zone = ZoneInfo(data["timezone"])
    if form.only_on is not None or form.cancel is not None:
        return one_date(form, entry, place, zone)
    if form.title is not None:
        entry["title"] = words(form.title, "title")
    before, repeats = entry["was"], data.get("recurrence")
    was_all_day = bool(before and before["data"].get("all_day"))
    if form.all_day is not None:
        data["all_day"] = form.all_day
    all_day = data["all_day"] = bool(data.get("all_day"))
    if was_all_day and not all_day and form.at is None:
        raise Problem("Say what time it starts")
    if form.at is not None:
        if all_day:
            start = start_of(written_day(form.at, place, zone, "time"), zone)
        elif before and not was_all_day and not has_time(form.at):
            start = same_clock(form.at, before["at"], place)
        else:
            start = same_minute(before and before["at"], timed(form.at, place))
        if repeats and before and start.astimezone(zone).date() != before["at"].astimezone(zone).date():
            raise Problem("This event repeats, so moving its start moves every date. To move one date, pass only_on. To change the time of "
                          f"every date, keep its first day, {before['at'].astimezone(zone).date()}")
        entry["at"] = start
    elif all_day:
        entry["at"] = midnight(entry["at"], zone)
    if form.end is not None:
        data["end"] = same_time(data, "end", event_end(form.end, place, zone, all_day))
    elif before and data.get("end"):
        if was_all_day != all_day:
            data.pop("end")  # A day's end isn't a time she chose, nor a time a day she did.
        elif entry["at"] != before["at"]:
            data["end"] = iso(carried(instant(data["end"]), before["at"], entry["at"], zone, all_day))
    put(data, form, location="location", attendees="attendees", doctor="doctor", results="results", result_status="result_status",
        follow_up="follow_up", reminder_minutes="reminder_minutes")
    if form.category:
        data.update(category=form.category, category_label=None)
    if form.for_me:
        data["for_member"], entry["child_id"] = place.user_id, None
        if not form.category and data.get("category") != "appointment":  # Only an appointment is a parent's own.
            data["category"] = "appointment"
            data.pop("category_label", None)
    # Whose visit it is only says something about a parent's own appointment.
    if form.for_me is False or (form.child_id is not None and entry["child_id"]) or (form.category and form.category != "appointment"):
        data.pop("for_member", None)
    drop(data, form, end=("end",), category=("category", "category_label"), location=("location",), doctor=("doctor",),
         for_me=("for_member",), results=("results",), result_status=("result_status",), follow_up=("follow_up",),
         repeat=("recurrence", "exceptions"))
    if form.repeat:
        try:
            until = date.fromisoformat(form.repeat.until) if form.repeat.until else None
        except ValueError:
            raise Problem("until is a day, YYYY-MM-DD") from None
        kept = {"anchor": repeats["anchor"]} if repeats and repeats.get("anchor") and (
            repeats["frequency"], repeats["interval"]) == (form.repeat.unit, form.repeat.every) else {}
        data["recurrence"] = {"frequency": form.repeat.unit, "interval": form.repeat.every, "until": until and until.isoformat(), **kept}


def carried(end, start, moved, zone, all_day):
    """An end after its start moves: as long as it was, in days when it's all day."""
    if not all_day:
        return end + (moved - start)
    return midnight(moved, zone, max((end.astimezone(zone).date() - start.astimezone(zone).date()).days, 1))


def one_date(form, entry, place, zone):
    """Change, cancel or bring back one date of a repeating event. The other dates stay as they are."""
    data, repeat = entry["data"], entry["data"].get("recurrence")
    if not repeat or form.only_on is None:
        raise Problem("Only one date of a repeating event is changed or cancelled this way")
    original = moment(form.only_on, place._replace(zone=zone), "only_on")
    known = {instant(item["original_start"]): item for item in data.get("exceptions") or []}
    until, anchor = (date.fromisoformat(repeat[key]) if repeat.get(key) else None for key in ("until", "anchor"))
    if not is_start(entry["was"]["at"], zone, (repeat["frequency"], repeat["interval"], until, anchor), original):
        # A date already moved is read at its new time, so it's found by that too.
        moved = [key for key, item in known.items() if (item.get("overrides") or {}).get("start") and instant(item["overrides"]["start"]) == original]
        if len(moved) != 1:
            raise Problem("only_on isn't one of this event's dates: use the start a tool gave for that date")
        original = moved[0]
    if form.child_id is not None or any(getattr(form, name) is not None for name in (
            "doctor", "for_me", "results", "result_status", "follow_up", "repeat", "note", "just_me")) or (
            form.reminder_minutes not in (None, data.get("reminder_minutes") or [])) or set(form.clear) - {"end", "category", "location"}:
        raise Problem("One date can change its time, title, category, place and people; the rest belongs to the whole event")
    entry["at"] = entry["was"]["at"]
    before = known.get(original) or {}
    overrides = dict(before.get("overrides") or {})
    if form.cancel:
        known[original] = {"original_start": iso(original), "cancelled": True}
        data["exceptions"] = [known[key] for key in sorted(known)]
        return
    began = instant(overrides["start"]) if overrides.get("start") else original
    was_all_day = overrides.get("all_day", bool(data.get("all_day")))
    all_day = was_all_day if form.all_day is None else form.all_day
    if form.at is not None or all_day != was_all_day:
        if form.at is None and not all_day:
            raise Problem("Say what time it starts that day")
        if all_day:
            start = midnight(began, zone) if form.at is None else start_of(written_day(form.at, place, zone), zone)
        else:
            start = timed(form.at, place) if was_all_day or has_time(form.at) else same_clock(form.at, began, place)
        overrides.update(start=iso(start), all_day=all_day)
        if overrides.get("end"):  # One not set here follows the series' own length by itself.
            if all_day != was_all_day:
                overrides.pop("end")
            else:
                overrides["end"] = iso(carried(instant(overrides["end"]), began, start, zone, all_day))
    if form.end is not None:
        overrides["end"] = iso(event_end(form.end, place, zone, all_day))
    if form.title is not None:
        overrides["title"] = words(form.title, "title")
    if form.category:
        overrides.update(category=form.category, category_label=None)
    put(overrides, form, location="location", attendees="attendees")
    overrides.update({name: None for name in form.clear})
    if "category" in form.clear:
        overrides["category_label"] = None
    if overrides:
        known[original] = {"original_start": iso(original), "cancelled": False, "overrides": overrides}
    elif before.get("cancelled") and form.cancel is False:
        del known[original]  # Back on, as the series has it.
    else:
        raise Problem("Say what changes on that date, or set cancel")
    data["exceptions"] = [known[key] for key in sorted(known)]


def checklist(form, entry, place):
    data = entry["data"]
    if form.at is not None:
        raise Problem("A list has no time of its own: a reminder's time goes in remind_at")
    if form.title is not None:
        entry["title"] = words(form.title, "title")
    elif entry["new"]:
        raise Problem("Give the list a title")
    data.setdefault("routine_type", "schedule" if form.remind_at and not form.add_items else "checklist")
    items = [dict(item) for item in data.get("items") or []]

    def named(text, done=None):
        found = [item for item in items if item["label"].strip().casefold() == text.strip().casefold()]
        if not found:
            raise Problem(f"{text!r} isn't an item on this list. Its items: {', '.join(repr(item['label']) for item in items[:40]) or 'none'}")
        # Two can have the same words: the next one that isn't there yet.
        return next((item for item in found if item.get("done") is not done), found[0]) if done is not None else found[0]

    for text in form.remove_items or []:
        items.remove(named(text))
    items.extend({"id": str(uuid4()), "label": words(text, "item", 500), "done": False} for text in form.add_items or [])
    for text in form.tick or []:
        named(text, True)["done"] = True
    for text in form.untick or []:
        named(text, False)["done"] = False
    if items or data.get("items"):
        data["items"] = items
    if form.remind_at is not None:
        when = same_time(data, "reminder_at", timed(form.remind_at, place, "remind_at"))
        if when != data.get("reminder_at") or not data.get("enabled"):  # Read back as it was, it keeps the clock it follows too.
            data.update(reminder_at=when, timezone=str(place.zone), enabled=True)
    if "remind_at" in form.clear:
        data.update(reminder_at=None, enabled=False, repeat="none")
    elif form.remind_repeat is not None:
        if form.remind_repeat != "none" and not data.get("reminder_at"):
            raise Problem("Say when the reminder starts")
        data["repeat"] = form.remind_repeat
    if (form.remind_at is not None or form.remind_repeat is not None) and data.get("enabled") and data.get("reminder_at") and (
            (data.get("repeat") or "none") == "none" and instant(data["reminder_at"]) <= place.now):
        raise Problem("That reminder time has passed: choose a later one in remind_at")


FORMS = {
    "feed": ("feeding", feed), "diaper": ("diaper", diaper), "sleep": ("sleep", sleep), "spit_up": ("spit_up", spit_up),
    "pumping": ("pumping", pumping), "medicine": ("medicine", medicine), "temperature": ("temperature", temperature),
    "growth": ("growth", growth), "milestone": ("milestone", milestone), "shot": ("custom", shot),
    "parent_log": ("custom", parent_log), "custom": ("custom", custom), "journal": ("journal", journal),
    "question": ("question", question), "event": ("event", event), "checklist": ("routine", checklist),
}


def form_for(kind, data):
    """The form that changes a saved entry, or None for one that's only changed in the app."""
    if kind == "custom":
        label = data.get("label")
        return "shot" if label == SHOT else "parent_log" if label in PARENT_LABELS.values() else "custom"
    return next((name for name, (saved, _) in FORMS.items() if saved == kind), None)


def linked_ids(form):
    """Ids the form names besides its own entry: what each has to be."""
    return [(getattr(form, name), kind) for name, kind in (("leftover_of", "feeding"), ("after_feed", "feeding"), ("visit_id", "event"))
            if getattr(form, name, None)]


def identifier(text, name="entry_id"):
    try:
        return UUID(text)
    except (ValueError, AttributeError):
        raise Problem(f"{name} isn't an id a tool gave you") from None
