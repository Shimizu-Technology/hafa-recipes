"""The forms Ask fills in to prepare a change, one per kind of entry, and the entry each one makes.

A form holds only what a parent could type in the app's own screen for that kind. Everything else an entry holds (its
photos, timer taps, who it's shown to, the server's own marks) stays as it is and isn't here to be set. In a form, null
leaves a field as it is, and ``clear`` empties one.
"""

from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal, NamedTuple
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from pydantic import Field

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
    leftover_of: str | None = Field(description="the id of the earlier formula bottle this was the rest of")
    clear: list[Literal["note", "amount", "contents", "side", "minutes", "made_amount", "leftover_of"]]


class DiaperForm(ChildForm):
    kind: Literal["diaper"]
    type: Literal["wet", "dirty", "both", "dry"] | None = Field(description="dirty is poo; both is pee and poo")
    color: DiaperColor | None
    texture: DiaperTexture | None
    texture_note: str | None = Field(description="only with texture other")
    clear: list[Literal["note", "color", "texture"]]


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
    title: str | None
    just_me: bool | None = Field(description="true keeps a new one private to this parent")
    clear: list[Literal["note"]]


class QuestionForm(ChildForm):
    kind: Literal["question"]
    title: str | None = Field(description="a question to ask the doctor")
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
    cancel: bool | None = Field(description="with only_on, takes that one date off")
    title: str | None
    end: str | None
    all_day: bool | None
    category: EventCategory | None
    location: str | None
    attendees: list[str] | None
    doctor: str | None
    for_me: bool | None = Field(description="true for this parent's own visit, not the baby's")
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
    FeedForm | DiaperForm | SleepForm | SpitUpForm | PumpingForm | MedicineForm | TemperatureForm | GrowthForm | MilestoneForm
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
            if "properties" not in one:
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


def moment(text, place, name="time"):
    """An instant from the model. One written without an offset is a local time."""
    try:
        found = datetime.fromisoformat(text)
        found = found if found.tzinfo else found.replace(tzinfo=place.zone)
        if not 2000 <= found.year <= 2100:
            raise ValueError
        return found.astimezone(UTC)
    except (ValueError, OverflowError):
        raise Problem(f"The {name} {text!r} isn't a usable local ISO time with an offset") from None


def midnight(instant, zone, days=0):
    day = instant.astimezone(zone).date() + timedelta(days=days)
    return datetime.combine(day, time(), zone).astimezone(UTC)


def iso(instant):
    return instant.astimezone(UTC).isoformat().replace("+00:00", "Z")


def words(text, name="name"):
    text = " ".join((text or "").split())
    if not text:
        raise Problem(f"Give the {name}")
    if len(text) > 240:
        raise Problem(f"The {name} is too long: put the detail in note")
    return text


def put(data, form, **names):
    """Copy each filled field of the form to its key in the entry."""
    for name, key in names.items():
        value = getattr(form, name)
        if value is not None:
            data[key] = value


def drop(data, form, **names):
    for name in form.clear:
        for key in names.get(name, ()):
            data.pop(key, None)


def kept_whole(data, entry):
    """A unit with nothing to measure says nothing, and a timer's 12.4 minutes isn't changed by being read as 12."""
    if data.get("amount") is None and not data.get("made"):
        data.pop("unit", None)
    timed = ((entry["was"] or {}).get("data") or {}).get("duration_minutes")
    if timed and data.get("duration_minutes") and round(timed) == round(data["duration_minutes"]):
        data["duration_minutes"] = timed


def on_its_timer(form, entry, place):
    """A timed feed whose length wasn't given. Its end stays where she tapped it, so a corrected start changes how long it was."""
    taps = ((entry["was"] or {}).get("data") or {}).get("actions")
    if not taps or entry["data"].get("method") != "breast" or form.minutes is not None or "minutes" in form.clear:
        return
    entry["keeps_timer"] = True
    if entry["at"] == entry["was"]["at"]:
        return
    moved, timer = retimed(taps, iso(entry["at"])), reduce_feed(taps)
    if any(instant(item["at"]) < entry["at"] for item in moved) or (timer["finished"] and not reduce_feed(moved)["duration_minutes"]):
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
    drop(data, form, amount=("amount", "unit"), contents=("contents",), side=("side",), minutes=("duration_minutes",),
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
        data["made"] = {"amount": form.made_amount, "unit": data.get("unit")}
    if form.leftover_of:
        data["from_bottle"] = form.leftover_of
    if (data.get("made") or data.get("from_bottle")) and data.get("contents") != "formula":
        raise Problem("Only a formula bottle has an amount made or a leftover")
    if method == "bottle" and data.get("amount") is not None and data["amount"] > BOTTLE_MAX[data.get("unit") or "ml"]:
        raise Problem("That's more than a bottle holds: check the amount and unit")
    if form.minutes is not None and not 1 <= form.minutes <= 1440:
        raise Problem("Minutes are from 1 to 1440")
    kept_whole(data, entry)
    on_its_timer(form, entry, place)
    if method == "breast" and entry["new"] and not data.get("side"):
        raise Problem("Ask which side it was: left, right or both")


def diaper(form, entry, place):
    data = entry["data"]
    put(data, form, type="type", color="color", texture="texture", texture_note="texture_note")
    drop(data, form, color=("color",), texture=("texture", "texture_note"))
    if not data.get("type"):
        raise Problem("Say whether it was wet, dirty, both or dry")
    if data["type"] in {"wet", "dry"} and (form.color or form.texture):
        raise Problem("Only a poo has a color or texture")


def sleep(form, entry, place):
    if form.end:
        entry["data"]["end_at"] = iso(moment(form.end, place, "end"))


def spit_up(form, entry, place):
    data = entry["data"]
    put(data, form, type="type", size="size", after_feed="feed_id", bile="bile", blood="blood")
    drop(data, form, after_feed=("feed_id",))
    if not data.get("type") or not data.get("size"):
        raise Problem("Say whether it was a spit-up or a vomit, and whether it was small, about half or most of the feed")


def pumping(form, entry, place):
    data = entry["data"]
    put(data, form, amount="amount", unit="unit", side="side", minutes="duration_minutes")
    drop(data, form, amount=("amount", "unit"), side=("side",), minutes=("duration_minutes",))
    kept_whole(data, entry)


def medicine(form, entry, place):
    data = entry["data"]
    if form.name is not None:
        data["name"] = entry["title"] = words(form.name)[:120]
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
    # Kept in kg and cm, rounded as the app rounds them (`more-logs.ts`), so both show the same number.
    pounds = None if form.pounds is None and form.ounces is None else (form.pounds or 0) + (form.ounces or 0) / 16
    kilograms = form.kilograms if pounds is None else pounds * GRAMS_PER_POUND / 1000
    if kilograms is not None:
        data.update(weight=round(kilograms, 3), weight_unit="kg")
    for key in ("length", "head"):
        value, unit = getattr(form, key), getattr(form, f"{key}_unit")
        if value is not None:
            if unit is None:
                raise Problem(f"Say whether {key} is in or cm")
            data.update({key: round(value * 2.54 if unit == "in" else value, 1), f"{key}_unit": "cm"})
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
        if not (top.isdigit() and bottom.isdigit() and 0 < int(top) <= 999 and 0 < int(bottom) <= 999):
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
        raise Problem("Give it a short title")


def question(form, entry, place):
    journal(form, entry, place)
    put(entry["data"], form, visit_id="event_id")
    drop(entry["data"], form, visit_id=("event_id",))


def event_end(text, place, zone, all_day):
    end = moment(text, place, "end")
    if all_day and end != midnight(end, zone):
        return midnight(end, zone, 1)  # The midnight after its last day, however the last day was written.
    return end


def event(form, entry, place):
    data = entry["data"]
    if entry["new"]:
        data.update(timezone=str(place.zone), all_day=bool(form.all_day))
        entry["title"] = words(form.title, "title")
    zone = ZoneInfo(data["timezone"])
    if form.only_on is not None or form.cancel:
        return one_date(form, entry, place, zone)
    if form.title is not None:
        entry["title"] = words(form.title, "title")
    before, repeats = entry["was"], data.get("recurrence")
    if form.all_day is not None:
        data["all_day"] = form.all_day
    if form.at is None and data["all_day"]:
        entry["at"] = midnight(entry["at"], zone)
    elif form.at is not None:
        start = midnight(entry["at"], zone) if data["all_day"] else entry["at"]
        if repeats and before and start.astimezone(zone).date() != before["at"].astimezone(zone).date():
            raise Problem("This event repeats, so moving its start moves every date. To move one date, pass only_on. To change the time of "
                          f"every date, keep its first day, {before['at'].astimezone(zone).date()}")
        if before and data.get("end") and form.end is None and not data["all_day"]:
            data["end"] = iso(datetime.fromisoformat(data["end"]) + (start - before["at"]))
        elif before and data.get("end") and form.end is None:
            days = (datetime.fromisoformat(data["end"]).astimezone(zone).date() - before["at"].astimezone(zone).date()).days
            data["end"] = iso(midnight(start, zone, max(days, 1)))
        entry["at"] = start
    if form.end is not None:
        data["end"] = iso(event_end(form.end, place, zone, data["all_day"]))
    elif form.all_day is not None and before and form.all_day != before["data"].get("all_day", False):
        data.pop("end", None)  # A day's end isn't a time she chose, nor a time a day she did.
    put(data, form, location="location", attendees="attendees", doctor="doctor", results="results", result_status="result_status",
        follow_up="follow_up", reminder_minutes="reminder_minutes")
    if form.category:
        data.update(category=form.category, category_label=None)
    if form.for_me:
        data["for_member"], entry["child_id"] = place.user_id, None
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


def one_date(form, entry, place, zone):
    """Change or cancel one date of a repeating event. The other dates stay as they are."""
    data, repeat = entry["data"], entry["data"].get("recurrence")
    if not repeat or form.only_on is None:
        raise Problem("Only one date of a repeating event is changed or cancelled this way")
    original = moment(form.only_on, place, "only_on")
    until, anchor = (date.fromisoformat(repeat[key]) if repeat.get(key) else None for key in ("until", "anchor"))
    if not is_start(entry["was"]["at"], zone, (repeat["frequency"], repeat["interval"], until, anchor), original):
        raise Problem("only_on isn't one of this event's dates: use the original_start the events tool gave")
    if any(getattr(form, name) not in (None, []) for name in ("doctor", "for_me", "results", "result_status", "follow_up", "reminder_minutes",
                                                             "repeat", "note")):
        raise Problem("One date can change its time, title, category, place and people; the rest belongs to the whole event")
    entry["at"] = entry["was"]["at"]
    known = {datetime.fromisoformat(item["original_start"]): item for item in data.get("exceptions") or []}
    if form.cancel:
        known[original] = {"original_start": iso(original), "cancelled": True}
    else:
        overrides = dict((known.get(original) or {}).get("overrides") or {})
        all_day = form.all_day if form.all_day is not None else overrides.get("all_day", data.get("all_day", False))
        if form.at is not None or form.all_day is not None:
            start = moment(form.at, place) if form.at is not None else original
            overrides.update(start=iso(midnight(start, zone) if all_day else start), all_day=all_day)
        if form.end is not None:
            overrides["end"] = iso(event_end(form.end, place, zone, all_day))
        if form.title is not None:
            overrides["title"] = words(form.title, "title")
        if form.category:
            overrides.update(category=form.category, category_label=None)
        put(overrides, form, location="location", attendees="attendees")
        overrides.update({name: None for name in form.clear if name in {"end", "category", "location"}})
        if not overrides:
            raise Problem("Say what changes on that date, or set cancel")
        known[original] = {"original_start": iso(original), "cancelled": False, "overrides": overrides}
    data["exceptions"] = [known[key] for key in sorted(known)]


def checklist(form, entry, place):
    data = entry["data"]
    if form.title is not None:
        entry["title"] = words(form.title, "title")
    elif entry["new"]:
        raise Problem("Give the list a title")
    data.setdefault("routine_type", "schedule" if form.remind_at and not form.add_items else "checklist")
    items = [dict(item) for item in data.get("items") or []]

    def named(text):
        found = [item for item in items if item["label"].strip().casefold() == text.strip().casefold() or item["id"] == text]
        if len(found) != 1:
            raise Problem(f"{text!r} isn't one item on this list. Its items: {', '.join(repr(item['label']) for item in items[:40]) or 'none'}")
        return found[0]

    for text in form.remove_items or []:
        items.remove(named(text))
    items.extend({"id": str(uuid4()), "label": words(text, "item")[:500], "done": False} for text in form.add_items or [])
    for text in form.tick or []:
        named(text)["done"] = True
    for text in form.untick or []:
        named(text)["done"] = False
    if items or data.get("items"):
        data["items"] = items
    if form.remind_at is not None:
        at = moment(form.remind_at, place, "remind_at")
        if at <= place.now and (form.remind_repeat or data.get("repeat") or "none") == "none":
            raise Problem("That reminder time has passed: choose a later one")
        data.update(reminder_at=iso(at), timezone=str(place.zone), enabled=True)
    if form.remind_repeat is not None:
        if form.remind_repeat != "none" and not data.get("reminder_at"):
            raise Problem("Say when the reminder starts")
        data["repeat"] = form.remind_repeat
    if "remind_at" in form.clear:
        data.update(reminder_at=None, enabled=False, repeat="none")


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
