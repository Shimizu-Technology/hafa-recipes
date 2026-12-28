"""Bounded, explicit wire schemas; source claims never become care instructions."""

import json
import re
import unicodedata
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal, get_args
from urllib.parse import urlsplit
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    StrictBool,
    StringConstraints,
    field_validator,
    model_serializer,
    model_validator,
)

from app.domains.baby.feeds import instant, reduce_feed, with_derived
from app.domains.baby.recurrence import falls_on, is_start
from app.domains.baby.sessions import with_session

# Matches the mobile source kind label; keep API capture and processing defaults together.
DEFAULT_SOURCE_TITLE = "Saved source"
ASK_SHORT_QUESTION_CHARS = 4_000
ASK_MAX_QUESTION_CHARS = 60_000
ASK_MAX_QUESTION_JSON_BYTES = 120_000


def ask_json_size(value):
    """Account for the JSON text inside the provider request's own JSON."""
    return len(json.dumps(json.dumps(value, ensure_ascii=False), ensure_ascii=False).encode("utf-8"))

Kind = Literal[
    "source", "journal", "feeding", "sleep", "diaper", "routine", "question", "collection",
    "event", "contraction", "kick_session", "pumping", "medicine", "temperature", "growth",
    "milestone", "custom", "spit_up",
]
# Writable only after migration 055 widens ck_baby_record_kind, and never by an older client. `spit_up` also needs 079,
# which lifecycle.kind_storable reads from the constraint itself, since the setting was already on before it.
NEW_KINDS = (
    "event", "contraction", "kick_session", "pumping", "medicine", "temperature", "growth",
    "milestone", "custom", "spit_up",
)
V1_KINDS = tuple(kind for kind in get_args(Kind) if kind not in NEW_KINDS)
Revision = Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]


class DomainModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


# What a number copied from a website or a contact card brings with it: invisible direction marks and look-alike hyphens.
# NFKC already turns odd spaces and full-width digits into plain ones. The app does the same (lib/contacts.ts).
PHONE_INVISIBLE = re.compile("[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]")
PHONE_DASHES = re.compile("[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]")
PHONE_NUMBER = re.compile(r"^\+?[0-9 ().\-/]+?(?:\s*(?:x|ext\.?|extension|#|,+)\s*[0-9]{1,6})?$", re.IGNORECASE)
PHONE_EXTENSION = re.compile(r"\s*(?:x|ext|#|,).*$", re.IGNORECASE)


def no_control_characters(text):
    if any(unicodedata.category(ch) == "Cc" or ch in "\u2028\u2029" for ch in text):
        raise ValueError("Line breaks and control characters can't be saved here")
    return text


def plain_phone(text):
    """The digits and punctuation she meant, whatever she copied them from."""
    return PHONE_DASHES.sub("-", PHONE_INVISIBLE.sub("", unicodedata.normalize("NFKC", no_control_characters(text.strip()))))


class CareContact(BaseModel):
    """A name and number she entered. They're shown back to people and dialled, and no model is ever sent them."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    name: str | None = Field(default=None, max_length=120)
    phone: str | None = Field(default=None, max_length=40)

    @field_validator("name", mode="before")
    @classmethod
    def plain_name(cls, value):
        return (no_control_characters(value.strip()) or None) if isinstance(value, str) else value

    @field_validator("phone", mode="before")
    @classmethod
    def looks_dialable(cls, value):
        return dialable_phone(value)


def dialable_phone(value):
    """Guam and US numbers both occur, with or without an area code, so any layout will do as long as it has the digits."""
    if not isinstance(value, str):
        return value
    number = plain_phone(value)
    if not number:
        return None
    digits = sum(ch in "0123456789" for ch in PHONE_EXTENSION.sub("", number))
    if not PHONE_NUMBER.match(number) or not 7 <= digits <= 15:
        raise ValueError("Enter a phone number with digits, such as 671-555-0100")
    return number


class CareLine(CareContact):
    """Her doctor or where she'll deliver, or the baby's doctor. `phone` is the office number every build knows; the
    after-hours or emergency one is newer. PATCH /care-contacts sets it for hers, and `ChildDetails.doctor` on /children
    for the baby's (#893)."""

    after_hours_phone: str | None = Field(default=None, max_length=40)

    @field_validator("after_hours_phone", mode="before")
    @classmethod
    def after_hours_dialable(cls, value):
        return dialable_phone(value)


def contact_fields(contact):
    """What's worth keeping of a contact, or None if she cleared it all."""
    return {key: value for key, value in (contact or {}).items() if value} or None


class CareContactsPatch(BaseModel):
    """What builds before #875 send: each contact's name and office number, together. Unknown keys are ignored, as
    they always were, so an after-hours number sent here is dropped, never half-saved."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    doctor: CareContact | None = None
    delivery: CareContact | None = None


class CareLineChange(CareLine):
    """Only the fields that changed: one that's sent is set, and null or blank clears it."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


PERSON_ID = r"^[A-Za-z0-9_-]{1,40}$"
# People she added; the doctor's and delivery's office and after-hours entries (contacts.py) don't count.
MAX_PEOPLE = 8
MAX_ENTRIES = MAX_PEOPLE + 4


class Person(CareContact):
    """One of the people to call: a name, a number, when to call them, whether Help shows a call button, and whether
    this entry is marked as where they plan to deliver (`delivery`). Someone new needs a name or a number
    (contacts.py). `role` is the API's, so it's read back and never taken."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    id: str = Field(pattern=PERSON_ID)
    note: str | None = Field(default=None, max_length=80)
    call: StrictBool = True
    delivery: StrictBool | None = None
    role: str | None = Field(default=None, max_length=40, exclude=True)

    @field_validator("note", mode="before")
    @classmethod
    def plain_note(cls, value):
        return (no_control_characters(value.strip()) or None) if isinstance(value, str) else value


class PeopleToCall(DomainModel):
    """The whole list, in order, and which of them the contraction timer shows, in its order."""

    entries: list[Person] = Field(max_length=MAX_ENTRIES)
    call_sheet: list[Annotated[str, Field(pattern=PERSON_ID)]] = Field(default_factory=list, max_length=MAX_ENTRIES)

    @model_validator(mode="after")
    def ids_line_up(self):
        ids = [entry.id for entry in self.entries]
        if len(set(ids)) != len(ids):
            raise ValueError("Two people have the same id")
        if len(set(self.call_sheet)) != len(self.call_sheet) or not set(self.call_sheet) <= set(ids):
            raise ValueError("The call sheet names someone twice, or someone who isn't on the list")
        if sum(entry.delivery is True for entry in self.entries) > 1:
            raise ValueError("Choose only one place where you plan to deliver")
        return self


class CareContactsChange(DomainModel):
    """A save from PATCH /care-contacts, made against the epoch and revision the phone last read, and at revision 0 the
    seed it was shown (contacts.py). A contact sent as null is cleared. A build since #905 sends the list whole instead
    (`people`), never with a contact."""

    space_id: UUID | None = None
    # Always sent: a family's record has one from the start (069), her own has none (null).
    expected_epoch: UUID | None
    expected_revision: Annotated[int, Field(strict=True, ge=0, le=2_147_483_647)]
    seed: str | None = Field(default=None, max_length=64)
    doctor: CareLineChange | None = None
    delivery: CareLineChange | None = None
    people: PeopleToCall | None = None

    @model_validator(mode="after")
    def list_or_contacts(self):
        if "people" in self.model_fields_set and (self.people is None or self.model_fields_set & {"doctor", "delivery"}):
            raise ValueError("Send the list on its own")
        return self


# Each baby's shared Today list (today.py). Builds before it read `today_photos` as at most 12, so they're sent only the
# first 12 there, and her own profile list, from before Today was shared, keeps that limit too.
TODAY_CHANGE_SIZE = 100
LEGACY_TODAY_PHOTOS = 12


TodayPhotoKey = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]


class TodayPhoto(BaseModel):
    """One photo on Today's strip: a saved file's id and the baby it's for. Stored with the profile, so read back loosely."""

    model_config = ConfigDict(extra="ignore")
    id: TodayPhotoKey
    child: TodayPhotoKey


def today_photos_with(current, by_child):
    """`current` with each named baby's choices replaced by its ids, in that order after the others, the way the app's
    `listWith` builds them. Another baby's choices stay as stored. It can come to more than the limit, when another phone
    added some since this one read the list: the caller refuses that rather than keep only some of what was sent."""
    photos = [photo for photo in current if photo.child not in by_child]
    for child, ids in by_child.items():
        photos += [TodayPhoto(id=photo, child=child) for photo in dict.fromkeys(ids)]
    return photos


class Profile(DomainModel):
    # Read back from stored JSON, so a release rolled back to must still open what a later one saved.
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    family_disclosures: list[dict] = Field(default_factory=list, exclude_if=lambda value: not value)
    # The F10 gate's own notes: which installations reported from a family-capable build, when this
    # account was last seen on an older one, and when she said that phone is updated or gone.
    family_phones: dict[str, str] = Field(default_factory=dict, exclude_if=lambda value: not value)
    older_client_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    older_client_confirmed_at: str | None = Field(default=None, exclude_if=lambda value: value is None)
    # Her own doctor and where she plans to deliver, while she isn't a parent in a family (then they're the family's,
    # on baby_spaces; see contacts.py). Read back to her in bootstrap and her export, and to nobody else.
    contacts: dict[str, dict] = Field(default_factory=dict, exclude_if=lambda value: not value)
    contacts_revision: Annotated[int, Field(strict=True, ge=0)] = Field(default=0, exclude_if=lambda value: not value)
    display_name: str = Field(default="", max_length=120)
    timezone: str = Field(default="Pacific/Guam", max_length=80)
    ai_consent: StrictBool = False
    auto_process_shares: StrictBool = False
    auto_process_epoch: Annotated[int, Field(strict=True, ge=0)] = 0
    # Which disclosure this person acknowledged. Only the acknowledgment below raises it.
    ai_consent_version: Annotated[int, Field(strict=True, ge=0)] = 0
    # Whether Ask may add her baby's rough age to a web search. None until she chooses, and nothing is added until she says yes.
    # Read it with `search_age_choice`: it holds only while `ask_search_age_epoch` is still her consent epoch.
    ask_search_age: StrictBool | None = Field(default=None, exclude_if=lambda value: value is None)
    ask_search_age_epoch: int | None = Field(default=None, exclude_if=lambda value: value is None)
    # Where her new entries start: shared with the family (the default) or Just me. Only the starting choice on the write
    # screen, so nothing saved moves when it changes, and caregivers are never shown anything because of it.
    new_entries_shared: StrictBool = True
    # The photos she chose for the strip on Today, in her order: only ids, each with the baby it's for. The app checks each
    # one against what she may see now, so one deleted or taken back is skipped, and none of it is a file.
    today_photos: list[TodayPhoto] = Field(default_factory=list, max_length=LEGACY_TODAY_PHOTOS)

    @field_validator("timezone")
    @classmethod
    def timezone_known(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Choose a valid timezone") from None
        return value


# Stored with the profile and never sent back: a client that saves what it read can't touch them.
# `contacts` is here too: every build saves its whole cached profile, so one in the response would come back from a phone
# that read it a while ago and undo a newer edit, and ProfilePatch refuses a key it doesn't know.
SERVER_PROFILE_FIELDS = {"family_disclosures", "family_phones", "older_client_at", "older_client_confirmed_at", "contacts", "contacts_revision",
                         "ask_search_age_epoch"}


class ProfilePatch(DomainModel):
    family_disclosures: object = Field(default=None, exclude=True)
    auto_process_epoch: object = Field(default=None, exclude=True)
    display_name: str | None = Field(default=None, max_length=120)
    timezone: str | None = Field(default=None, max_length=80)
    ai_consent: StrictBool | None = None
    auto_process_shares: StrictBool | None = None
    new_entries_shared: StrictBool | None = None
    today_photos: list[TodayPhoto] | None = Field(default=None, max_length=LEGACY_TODAY_PHOTOS)
    # Only the babies whose choices changed (#1021), merged into what's stored, so two phones saving for different babies
    # don't undo each other. Builds before it send the whole list above, which still replaces it.
    today_photos_by_child: dict[TodayPhotoKey, Annotated[list[TodayPhotoKey], Field(max_length=LEGACY_TODAY_PHOTOS)]] | None = Field(
        default=None, max_length=LEGACY_TODAY_PHOTOS, exclude=True)
    # Apps send their whole cached profile back, so this field never changes anything.
    ai_consent_version: Annotated[int, Field(strict=True, ge=0)] | None = None
    acknowledge_ai_consent_version: Annotated[int, Field(strict=True, ge=1)] | None = None
    # The same: a cached copy changes nothing, so an older phone can't turn it back on. Only the choice below does.
    ask_search_age: StrictBool | None = None
    choose_ask_search_age: StrictBool | None = None

    @model_validator(mode="after")
    def one_way_to_choose_today(self):
        sent = self.model_fields_set
        if "today_photos_by_child" in sent and (self.today_photos_by_child is None or "today_photos" in sent):
            raise ValueError("Send Today's photos whole or by baby, not both")
        return self


TrackerId = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
MAX_TRACKERS = 40


class LaborRule(BaseModel):
    """When to go, as her doctor said it: contractions this many minutes apart (start to start), each lasting this many
    minutes, for this many hours ("5-1-1"). Only the numbers: the app never decides anything beyond matching them."""

    model_config = ConfigDict(extra="forbid")
    apart_min: int = Field(strict=True, ge=2, le=15)
    long_min: int = Field(strict=True, ge=1, le=3)
    hours: int = Field(strict=True, ge=1, le=4)


BloodType = Literal["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]
Apgar = Annotated[int, Field(strict=True, ge=0, le=10)]


class HospitalDetails(BaseModel):
    """What she copies from the hospital papers, all optional (#986). Merged field by field when sent: a value sets a
    field, and a field left out stays. null takes that one field off; a blank does too, for `place` and `notes` only, the
    text fields. Only `hospital: null` clears it all."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    place: str | None = Field(default=None, max_length=120)
    delivery: Literal["vaginal", "c_section"] | None = None
    apgar_1: Apgar | None = None
    apgar_5: Apgar | None = None
    blood_type: BloodType | None = None
    newborn_screening: StrictBool | None = None
    hearing: Literal["passed", "recheck"] | None = None
    vitamin_k: StrictBool | None = None
    hep_b: StrictBool | None = None
    discharge_weight_g: int | None = Field(default=None, strict=True, ge=100, le=10000)
    discharge_date: date | None = None
    notes: str | None = Field(default=None, max_length=2000)

    @field_validator("place", "notes")
    @classmethod
    def plain_text(cls, value, info):
        if value is None:
            return None
        value = value.strip()
        if info.field_name == "place":
            no_control_characters(value)
        return value or None

    @model_serializer(mode="wrap")
    def only_answers(self, handler: SerializerFunctionWrapHandler):
        return {key: value for key, value in handler(self).items() if value is not None}


def caregiver_child_details(details):
    """A baby's details as a caregiver reads them: without the hospital papers (#986) or the doctor's after-hours number
    (#893), which stay the parents'. The office number stays, as it always has."""
    shown = {key: value for key, value in details.items() if key != "hospital"}
    doctor = shown.get("doctor")
    if isinstance(doctor, dict) and "after_hours_phone" in doctor:
        office = {key: value for key, value in doctor.items() if key != "after_hours_phone"}
        shown = {key: value for key, value in shown.items() if key != "doctor"} | ({"doctor": office} if office else {})
    return shown


# The biggest bottle anyone makes, per unit: about a litre (34 oz). The app's steppers stop at the same numbers.
BOTTLE_MAX = {"ml": 1000, "oz": 34}


class BottleAmount(DomainModel):
    """A formula bottle's size, in the unit it was measured in. Never converted, so it reads back as it was typed."""

    amount: float = Field(strict=True, gt=0, le=BOTTLE_MAX["ml"])
    unit: Literal["ml", "oz"]

    @model_validator(mode="after")
    def fits_a_bottle(self):
        if self.amount > BOTTLE_MAX[self.unit]:
            raise ValueError(f"A bottle is at most {BOTTLE_MAX[self.unit]} {self.unit}")
        return self


class ChildDetails(BaseModel):
    """Optional setup answers. Unknown keys are ignored, so a newer client can't fail an older API."""

    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)
    sex: Literal["girl", "boy"] | None = None
    weight_at_birth_g: int | None = Field(default=None, strict=True, ge=100, le=10000)
    length_at_birth_cm: float | None = Field(default=None, strict=True, ge=15, le=80)
    weeks_at_birth: int | None = Field(default=None, strict=True, ge=20, le=45)
    feeding: Literal["nursing", "bottle", "both"] | None = None
    tracking: dict[TrackerId, StrictBool] | None = Field(default=None, max_length=MAX_TRACKERS)
    # With the baby, so it follows them into a family, and everyone there can read and call it. Its after-hours or
    # emergency number (#893) is newer: only parents read it, and a save that leaves it out keeps it (router.py).
    doctor: CareLine | None = None
    # Wall-clock time of birth on the birth date, "HH:MM" in 24 hours. Optional: the date alone is enough.
    birth_time: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    # Who's expecting: a parent in the baby's family, by app user id. Set to whoever adds a pregnancy, and
    # `expecting_confirmed` false until someone in the family says so, since the person adding it may not be her.
    expecting_member: str | None = Field(default=None, min_length=1, max_length=64)
    expecting_confirmed: StrictBool | None = None
    # Her doctor's rule for when to go in, replaced whole when sent and cleared by null (back to the app's 5-1-1).
    labor_rule: LaborRule | None = None
    # From the hospital papers. Parents only: a caregiver's copy of the baby leaves it out (`child_response`).
    hospital: HospitalDetails | None = None
    # How much formula the family makes per bottle, shared by both parents' phones. A new formula bottle starts from it.
    bottle: BottleAmount | None = None

    @field_validator("length_at_birth_cm")
    @classmethod
    def one_decimal(cls, value):
        return None if value is None else round(value, 1)


class ChildCreate(DomainModel):
    id: UUID = Field(default_factory=uuid4)
    name: str = Field(min_length=1, max_length=120)
    birth_date: date | None = None
    due_date: date | None = None
    # Checked by clean_child_details, so a bad value gets its own plain-word answer.
    details: dict | None = None
    # The proof from GET /children/roster of the family list a parent reviewed (#1203). An API from before it refuses
    # the key, so a newer phone never takes a save there for a checked one. Not part of the save's identity.
    roster: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")

    @field_validator("name")
    @classmethod
    def meaningful_name(cls, value):
        if not value.strip():
            raise ValueError("Enter a name")
        return value.strip()


class ChildPatch(DomainModel):
    revision: Revision
    name: str | None = Field(default=None, min_length=1, max_length=120)
    birth_date: date | None = None
    due_date: date | None = None
    details: dict | None = None


class Evidence(DomainModel):
    location: str = Field(min_length=1, max_length=160)
    text: str = Field(min_length=1, max_length=12000)


PregnancyWeek = Annotated[int, Field(strict=True, ge=0, le=45)]
AgeWeeks = Annotated[int, Field(strict=True, ge=0, le=520)]
Stage = Literal["pregnancy", "postpartum", "baby"]


class SourceRelevance(DomainModel):
    """When a saved tip applies, only as the source states it. Unknowns stay null.

    An open bound (null min or max) means the source gave no start or end.
    Baby age is stored in weeks; ``baby_age_unit`` records how it was stated.
    """

    stage: Stage | None = None
    pregnancy_week_min: PregnancyWeek | None = None
    pregnancy_week_max: PregnancyWeek | None = None
    baby_age_min_weeks: AgeWeeks | None = None
    baby_age_max_weeks: AgeWeeks | None = None
    baby_age_unit: Literal["weeks", "months"] | None = None
    quote: str | None = Field(default=None, max_length=300)
    origin: Literal["source", "user"] = "source"

    @model_validator(mode="after")
    def ordered_ranges(self):
        for low, high in (
            (self.pregnancy_week_min, self.pregnancy_week_max),
            (self.baby_age_min_weeks, self.baby_age_max_weeks),
        ):
            if low is not None and high is not None and low > high:
                raise ValueError("A timing range must start before it ends")
        return self

    @property
    def empty(self):
        return all(
            value is None
            for value in (
                self.stage,
                self.pregnancy_week_min,
                self.pregnancy_week_max,
                self.baby_age_min_weeks,
                self.baby_age_max_weeks,
            )
        )


class CategorySuggestion(DomainModel):
    """An AI-proposed category. It is never applied until the user accepts it."""

    name: str = Field(min_length=1, max_length=80)
    collection_id: UUID | None = None
    confidence: float = Field(ge=0, le=1)
    status: Literal["pending", "accepted", "dismissed"] = "pending"

    @field_validator("name")
    @classmethod
    def meaningful_name(cls, value):
        if not value.strip():
            raise ValueError("Enter a category name")
        return value.strip()


class SourceData(DomainModel):
    just_me: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    url: str | None = Field(default=None, max_length=2000)
    topics: list[Annotated[str, Field(min_length=1, max_length=80)]] = Field(
        default_factory=list, max_length=30
    )
    source_text: str | None = Field(default=None, max_length=100000)
    user_text: str | None = Field(default=None, max_length=100000, exclude_if=lambda value: value is None)
    legacy_saved_text: str | None = Field(default=None, max_length=100000, exclude_if=lambda value: value is None)
    summary: str | None = Field(default=None, max_length=12000)
    key_points: list[Annotated[str, Field(min_length=1, max_length=600)]] = Field(
        default_factory=list, max_length=35, exclude_if=lambda value: not value
    )
    steps: list[Annotated[str, Field(min_length=1, max_length=600)]] = Field(
        default_factory=list, max_length=30, exclude_if=lambda value: not value
    )
    # Omit empty additions on the wire to preserve pre-upgrade creation hashes.
    creator: str | None = Field(
        default=None, max_length=240, exclude_if=lambda value: value is None
    )
    platform: str | None = Field(
        default=None, max_length=80, exclude_if=lambda value: value is None
    )
    thumbnail_url: str | None = Field(
        default=None, max_length=2000, exclude_if=lambda value: value is None
    )
    evidence: list[Evidence] = Field(default_factory=list, max_length=100)
    status: (
        Literal["saved", "queued", "processing", "ready", "incomplete", "failed", "cancelled"]
        | None
    ) = None
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=8)
    coverage_notes: list[Annotated[str, Field(max_length=300)]] = Field(
        default_factory=list, max_length=30
    )
    relevance: SourceRelevance | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    suggested_category: CategorySuggestion | None = Field(
        default=None, exclude_if=lambda value: value is None
    )

    @model_validator(mode="after")
    def drop_empty_relevance(self):
        # Empty user timing is kept: it records that the parent cleared it.
        if self.relevance is not None and self.relevance.empty and self.relevance.origin != "user":
            self.relevance = None
        return self

    @field_validator("thumbnail_url")
    @classmethod
    def public_thumbnail(cls, value):
        if value is None:
            return value
        import ipaddress

        cls.public_scheme(value)
        hostname = urlsplit(value).hostname.lower().rstrip(".")
        if hostname in {"localhost", "localhost.localdomain"} or hostname.endswith(
            (".local", ".internal", ".localhost")
        ):
            raise ValueError("Use a public thumbnail URL")
        try:
            address = ipaddress.ip_address(hostname)
        except ValueError:
            address = None
        if address is not None and not address.is_global:
            raise ValueError("Use a public thumbnail URL")
        return value

    @field_validator("url")
    @classmethod
    def public_scheme(cls, value):
        if value is None:
            return value
        parts = urlsplit(value)
        if (
            parts.scheme not in {"https", "http"}
            or not parts.hostname
            or parts.username
            or parts.password
        ):
            raise ValueError("Use a public http or https URL")
        return value


class FeedAction(DomainModel):
    id: UUID
    action: Literal["start", "switch", "pause", "resume", "finish"]
    at: AwareDatetime
    side: Literal["left", "right"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    # The revision this tap produced, set by the API. A retry after a lost response can't be told
    # from the row alone, so this is how a phone knows which of its waiting edits to move on.
    revision: int | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def side_matches_action(self):
        if (self.action in {"start", "switch"}) == (self.side is None):
            raise ValueError("Start and switch name a side; pause, resume and finish do not")
        # A phone with a wrong clock must not hold "newest start" for a child far ahead.
        if self.at > datetime.now(UTC) + timedelta(days=1):
            raise ValueError("Check this phone's date and time")
        return self


class FeedActionRequest(FeedAction):
    id: UUID = Field(validation_alias="action_id")


class FeedingData(DomainModel):
    method: Literal["breast", "bottle", "other"]
    amount: float | None = Field(default=None, ge=0, le=10000)
    unit: Literal["ml", "oz"] | None = None
    side: Literal["left", "right", "both"] | None = None
    duration_minutes: float | None = Field(default=None, ge=0, le=1440)
    # Omit empty additions on the wire to preserve pre-upgrade creation hashes.
    state: Literal["running", "finished", "unknown_end"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    actions: list[FeedAction] = Field(
        default_factory=list, max_length=100, exclude_if=lambda value: not value
    )
    end_at: AwareDatetime | None = Field(default=None, exclude_if=lambda value: value is None)
    contents: Literal["breast_milk", "formula"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    # A new formula bottle: how much was made. `amount` stays what she drank, so totals never count what was made.
    # What's left is good for an hour from this feed's start (the app's `bottleLeftover`).
    made: BottleAmount | None = Field(default=None, exclude_if=lambda value: value is None)
    # A formula feed from the leftover of an earlier bottle: that feed's id. It takes from that bottle and keeps its hour.
    from_bottle: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    # A bottle's photos, in the order she keeps them (#1242). Omitted when empty, so creation hashes don't change; an
    # edit that doesn't send them keeps them (router.feed_patch_data). The parents' own, like a diaper's (HIDDEN_PHOTO_KINDS).
    attachment_ids: list[UUID] = Field(
        default_factory=list, max_length=20, exclude_if=lambda value: not value
    )

    @model_validator(mode="after")
    def amount_requires_unit(self):
        if self.amount is not None and self.unit is None:
            raise ValueError("Choose a unit for the amount")
        # A retried tap is one action, but one id can't mean two different taps.
        actions = {}
        for action in self.actions:
            prior = actions.setdefault(action.id, action)
            if (prior.action, prior.side, prior.at) != (action.action, action.side, action.at):
                raise ValueError("One feed action id was used for two different actions")
        self.actions = list(actions.values())
        # An older client can change the method while it keeps fields it never saw.
        if self.method != "breast":
            self.state, self.actions, self.end_at = None, [], None
        if self.method != "bottle":
            self.contents = None
        # Only a formula bottle has a leftover; a change to breast milk or nursing drops what no longer applies.
        if self.contents != "formula":
            self.made, self.from_bottle = None, None
        if self.made is not None and self.from_bottle is not None:
            raise ValueError("A bottle is either new or from the leftover, not both")
        # Only a bottle holds photos, so a caregiver can always delete a nursing feed (trash.photos_kept). Changing
        # a pictured bottle to another method is refused rather than dropping its photos.
        if self.attachment_ids and self.method != "bottle":
            raise ValueError("Only a bottle feed can hold photos; take them off first")
        if len(set(self.attachment_ids)) != len(self.attachment_ids):
            raise ValueError("A photo is on this feed once")
        return self


class SleepData(DomainModel):
    end_at: AwareDatetime | None = None


DiaperColor = Literal["black", "green", "yellow", "brown", "red", "white"]
DiaperTexture = Literal["runny", "seedy", "soft", "formed", "hard", "sticky", "other"]


class DiaperData(DomainModel):
    type: Literal["wet", "dirty", "both", "dry"]
    color: DiaperColor | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    texture: DiaperTexture | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    texture_note: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    # Logged from the widget (care_widget.log_record): its Undo takes back only these. App writes drop it
    # (router.app_record_data).
    source: Literal["widget"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    # Photos to show the doctor. Omitted when empty, so creation hashes don't change; an edit from a build that
    # never sent them keeps them (router.PATCH_ADDITIONS).
    attachment_ids: list[UUID] = Field(
        default_factory=list, max_length=20, exclude_if=lambda value: not value
    )

    @model_validator(mode="after")
    def details_need_poo(self):
        # An edit can change the type or texture while carrying forward omitted fields.
        if self.type not in {"dirty", "both"}:
            self.color = None
            self.texture = None
        if self.texture != "other":
            self.texture_note = None
        return self


class SpitUpData(DomainModel):
    """What came back up, as the parent saw it. Kept beside what she drank and never taken off it."""

    type: Literal["spit_up", "vomit"]
    # How much of the feed, by eye. Never an amount, so nothing can subtract it.
    size: Literal["small", "half", "most"]
    # The feed it followed. Checked when set or changed (lifecycle.check_spit_up); that feed can be deleted later.
    feed_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    bile: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    blood: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    # Photos to show the doctor, kept and hidden from caregivers as a diaper's are (HIDDEN_PHOTO_KINDS).
    attachment_ids: list[UUID] = Field(
        default_factory=list, max_length=20, exclude_if=lambda value: not value
    )


class RoutineItem(DomainModel):
    id: str = Field(min_length=1, max_length=80)
    label: str = Field(min_length=1, max_length=500)
    done: StrictBool = False


class RoutineData(DomainModel):
    routine_type: Literal["checklist", "schedule"]
    items: list[RoutineItem] = Field(default_factory=list, max_length=200)
    reminder_at: AwareDatetime | None = None
    timezone: str | None = Field(default=None, max_length=80)
    repeat: Literal["none", "daily", "weekly"] = "none"
    enabled: StrictBool = False

    @model_validator(mode="after")
    def valid_reminder(self):
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError("Checklist item IDs must be unique")
        if self.timezone:
            Profile.timezone_known(self.timezone)
        if self.enabled and (not self.reminder_at or not self.timezone):
            raise ValueError("An enabled reminder needs a time and timezone")
        return self


class PasteOrigin(DomainModel):
    text: str = Field(max_length=100000)
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    original: StrictBool = False

    @model_validator(mode="after")
    def exact_span(self):
        if self.end - self.start != len(self.text.encode("utf-16-le")) // 2:
            raise ValueError("The original span must cover its exact words")
        return self


class WaterDetails(DomainModel):
    """How her water broke, as the care team asks on the phone (TACO: the step's time, then amount, color and odor).

    Each is one tap, any of them left out, and "not_sure" is an answer of its own. Labels live in the app.
    """
    amount: Literal["gush", "trickle", "not_sure"] | None = Field(default=None, exclude_if=lambda value: value is None)
    color: Literal["clear", "pink", "green", "not_sure"] | None = Field(default=None, exclude_if=lambda value: value is None)
    odor: Literal["none", "strong", "not_sure"] | None = Field(default=None, exclude_if=lambda value: value is None)


class CheckDetails(DomainModel):
    """A cervix or exam check during labor or a hospital visit. Every field is optional.

    Dilation is in whole or half cm (0–10), optionally as a range (`dilation_cm` to `dilation_to_cm`, e.g. 2–3 cm).
    Her weight is kept on the baby's family-space step so both parents see it; caregivers never read journal steps.
    """
    dilation_cm: float | None = Field(default=None, ge=0, le=10, exclude_if=lambda value: value is None)
    dilation_to_cm: float | None = Field(default=None, ge=0, le=10, exclude_if=lambda value: value is None)
    effacement_pct: Annotated[int, Field(strict=True, ge=0, le=100)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    station: Annotated[int, Field(strict=True, ge=-5, le=5)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    weight: float | None = Field(default=None, gt=0, le=1000, exclude_if=lambda value: value is None)
    weight_unit: Literal["lb", "kg"] | None = Field(default=None, exclude_if=lambda value: value is None)

    @field_validator("dilation_cm", "dilation_to_cm", "weight", mode="before")
    @classmethod
    def no_bool_numbers(cls, value):
        if isinstance(value, bool):
            raise ValueError("Enter a number")
        return value

    @model_validator(mode="after")
    def valid_check(self):
        for value in (self.dilation_cm, self.dilation_to_cm):
            if value is not None and (value * 2) % 1 != 0:
                raise ValueError("Dilation must be in whole or half centimeters")
        if self.dilation_to_cm is not None:
            if self.dilation_cm is None:
                raise ValueError("Choose the lower dilation first")
            if self.dilation_to_cm <= self.dilation_cm:
                raise ValueError("The upper dilation must be higher than the lower one")
        if self.weight is not None and self.weight_unit is None:
            raise ValueError("Choose a unit for the weight")
        if self.weight is None:
            self.weight_unit = None
        return self


SentHomeReason = Literal["not_dilated_enough", "contractions_slowed", "other"]


class SentHomeDetails(DomainModel):
    """Why they were sent home from the hospital and what the care team said to do next."""
    reasons: list[SentHomeReason] = Field(
        default_factory=list, max_length=3, exclude_if=lambda value: not value
    )
    instructions: str | None = Field(default=None, max_length=1000, exclude_if=lambda value: value is None)

    @field_validator("reasons")
    @classmethod
    def unique_reasons(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("Each reason can only be selected once")
        return value

    @field_validator("instructions", mode="before")
    @classmethod
    def clean_instructions(cls, value):
        if isinstance(value, str):
            return value.strip() or None
        return value


class JournalData(DomainModel):
    paste_origin: PasteOrigin | None = Field(default=None, exclude_if=lambda value: value is None)
    just_me: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    # A health concern she noticed about the baby. Listed on its own in the doctor summary, as text.
    concern: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    # A good moment: a photo and a line, shared with the family. Never a concern, so worries and good moments don't mix.
    moment: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    # A moment a parent also shows to the family's caregivers (#988). Off unless set, one entry at a time.
    caregivers: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=20)
    provenance: Literal["caregiver_observation", "clinician_instruction"] = "caregiver_observation"
    # A question for a visit, or a note after it. Checked against the owner's events on save.
    event_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    # A note she kept to herself from a family visit: the visit it was written on, so her own phone still shows it there.
    # Only her personal space holds one, and it's read only while she's an active member (parent or caregiver) of that visit's family.
    own_event_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    # A step of the birth day, timed as it happens ("Left for the hospital"). The title says it; "other" is her own.
    birth_step: Literal["left_home", "checked_in", "labor", "check", "admitted", "sent_home", "other"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    # The water breaking, logged as a birth step: what she chose of amount, color and odor. {} until she picks one.
    water: WaterDetails | None = Field(default=None, exclude_if=lambda value: value is None)
    # The water breaking turned out a false alarm, kept for the doctor rather than deleted. Beside `water`, not in it: build
    # 79 sends the whole `water` on every choice, so a key inside it would be wiped by the other parent's tap.
    false_alarm: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    # A cervix or exam check during labor/hospital visit. Only on a "check" birth-day step.
    check: CheckDetails | None = Field(default=None, exclude_if=lambda value: value is None)
    # Why they were sent home and what the care team said to do next. Only on a "sent_home" birth-day step.
    sent_home: SentHomeDetails | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def moment_apart(self):
        if self.moment and self.concern:
            raise ValueError("A moment can't also be a health concern")
        if self.birth_step and (self.moment or self.concern):
            raise ValueError("A birth-day step is its own entry")
        if self.water is not None and not self.birth_step:
            raise ValueError("Only a birth-day step can say how the water broke")
        if self.check is not None and self.birth_step != "check":
            raise ValueError("Only a check step can hold check details")
        if self.sent_home is not None and self.birth_step != "sent_home":
            raise ValueError("Only a sent-home step can hold sent-home details")
        if self.caregivers and not self.moment:
            raise ValueError("Only a moment can be shown to caregivers")
        return self


class CollectionData(DomainModel):
    just_me: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    record_ids: list[UUID] = Field(default_factory=list, max_length=500)


Label = Annotated[str, Field(min_length=1, max_length=120)]


EventCategory = Literal["appointment", "family", "celebration", "milestone", "reminder", "other"]
# Outside these years a date is a typo, and calendar maths would overflow.
EVENT_YEARS = range(2000, 2101)
MAX_EVENT_DAYS = 366
MAX_CATEGORY_LABEL = 60


def labels(values):
    """Trimmed, non-blank and distinct ignoring case, in the order given."""
    if values is None:
        return None
    cleaned = [value.strip() for value in values]
    if not all(cleaned) or len({value.casefold() for value in cleaned}) != len(cleaned):
        raise ValueError("Each name must be filled in once")
    return cleaned


def trimmed_label(value):
    """Before the length is checked, since that's what's kept. Blank means none."""
    return value.strip() or None if isinstance(value, str) else value


class EventRecurrence(DomainModel):
    frequency: Literal["daily", "weekly", "monthly", "yearly"]
    interval: Annotated[int, Field(strict=True, ge=1, le=99)] = 1
    # The last day, on the event's own calendar, that an occurrence can start.
    until: date | None = None
    # Where the count starts when that's earlier than this event, as for a series split off another.
    anchor: date | None = Field(default=None, exclude_if=lambda value: value is None)

    @field_validator("until", "anchor")
    @classmethod
    def sensible_until(cls, value):
        if value is not None and value.year not in EVENT_YEARS:
            raise ValueError("Choose an end date between 2000 and 2100")
        return value


class EventOverrides(DomainModel):
    """What one occurrence changes. A new ``all_day`` needs a new ``start``.

    A field left out keeps the series' value. Null clears an ``end``, ``category``, ``category_label`` or ``location``;
    the others always have a value, so null is refused (clear ``attendees`` with an empty list).
    """

    start: AwareDatetime | None = None
    end: AwareDatetime | None = None
    all_day: StrictBool | None = None
    title: str | None = Field(default=None, min_length=1, max_length=240)
    category: EventCategory | None = None
    category_label: str | None = Field(default=None, max_length=MAX_CATEGORY_LABEL)
    location: str | None = Field(default=None, max_length=240)
    attendees: list[Label] | None = Field(default=None, max_length=30)

    @field_validator("start", "all_day", "title", "attendees", mode="before")
    @classmethod
    def not_cleared(cls, value):
        if value is None:
            raise ValueError("Give a value, or leave this out to keep the series' own")
        return value

    @field_validator("title")
    @classmethod
    def meaningful_title(cls, value):
        if not value.strip():
            raise ValueError("Enter a title")
        return value.strip()

    @field_validator("location")
    @classmethod
    def trimmed_location(cls, value):
        return value and value.strip()

    @field_validator("category_label", mode="before")
    @classmethod
    def trimmed_label(cls, value):
        return trimmed_label(value)

    @field_validator("attendees")
    @classmethod
    def distinct_attendees(cls, value):
        return labels(value)

    @model_validator(mode="after")
    def changes_something(self):
        if not self.model_fields_set:
            raise ValueError("Change something, or cancel this occurrence")
        if self.all_day is not None and self.start is None:
            raise ValueError("Choose a new start when changing all-day")
        return self

    @model_serializer(mode="wrap")
    def only_what_was_said(self, handler: SerializerFunctionWrapHandler):
        # Stored as given: a field left out and a field set to null mean different things.
        return {key: value for key, value in handler(self).items() if key in self.model_fields_set}


class EventException(DomainModel):
    original_start: AwareDatetime
    cancelled: StrictBool = False
    overrides: EventOverrides | None = None

    @model_validator(mode="after")
    def one_change(self):
        if self.cancelled == (self.overrides is not None):
            raise ValueError("Cancel this occurrence or change it")
        return self


class EventData(DomainModel):
    """``occurred_at`` is the start, and a missing ``child_id`` is the whole family.

    An all-day event starts at midnight on its own calendar, and its ``end`` (when there is
    one) is the midnight after its last day. Other ends are the moment it finishes.
    """

    just_me: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    medical_visit: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    # The baby's birth record, which holds the hospital papers (#986). Set when a parent adds the first paper; omitted
    # when false, so an older event keeps its creation hash.
    completed_test: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    birth_record: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    provider_default_at: int | None = Field(default=None, ge=0, le=9999999999999, exclude_if=lambda value: value is None)
    provider_default: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    paste_origin: PasteOrigin | None = Field(default=None, exclude_if=lambda value: value is None)
    clinician_age: str | None = Field(default=None, max_length=120, exclude_if=lambda value: value is None)
    doctor: str | None = Field(default=None, max_length=240, exclude_if=lambda value: value is None)
    due_date_snapshot: date | None = Field(default=None, exclude_if=lambda value: value is None)
    results: str | None = Field(default=None, max_length=10000, exclude_if=lambda value: value is None)
    result_status: Literal["unknown", "pending", "received"] | None = Field(default=None, exclude_if=lambda value: value is None)
    follow_up: str | None = Field(default=None, max_length=2000, exclude_if=lambda value: value is None)
    # Whose visit this is when it's for a parent, not a baby: their application user id. Checked only when it's sent or
    # changed, so a parent leaving later doesn't make the visit unsavable.
    for_member: str | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda value: value is None)
    # The visit a follow-up came from, in the same space. Let go of when that visit is deleted or moves away.
    from_visit: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    end: AwareDatetime | None = None
    all_day: StrictBool = False
    timezone: str = Field(max_length=80)
    category: EventCategory | None = None
    # Her own name for the kind of event, typed once. Only a category of "other" or none shows it, so an older
    # build that changes the category changes what shows. Omitted when empty, as reminder_minutes is.
    category_label: str | None = Field(default=None, max_length=MAX_CATEGORY_LABEL, exclude_if=lambda value: value is None)
    location: str | None = Field(default=None, max_length=240)
    attendees: list[Label] = Field(default_factory=list, max_length=30)
    recurrence: EventRecurrence | None = None
    exceptions: list[EventException] = Field(default_factory=list, max_length=200)
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=20)
    # Minutes before the start; for an all-day event, before 9 AM on its first day. Up to 4 weeks.
    # Omitted when empty, so a retried save of an older event keeps its creation hash.
    reminder_minutes: list[Annotated[int, Field(strict=True, ge=0, le=40320)]] = Field(
        default_factory=list, max_length=5, exclude_if=lambda value: not value
    )

    @field_validator("location")
    @classmethod
    def trimmed_location(cls, value):
        return value.strip() or None if value is not None else None

    @field_validator("category_label", mode="before")
    @classmethod
    def trimmed_label(cls, value):
        return trimmed_label(value)

    @field_validator("attendees")
    @classmethod
    def distinct_attendees(cls, value):
        return labels(value)

    @field_validator("reminder_minutes")
    @classmethod
    def distinct_reminders(cls, value):
        return sorted(set(value))

    @model_validator(mode="after")
    def valid_event(self):
        Profile.timezone_known(self.timezone)
        starts = [item.original_start for item in self.exceptions]
        if len(set(starts)) != len(starts):
            raise ValueError("Each occurrence can have one change")
        return self

    @property
    def rule(self):
        """(frequency, interval, until, anchor) for the repeat maths, or None."""
        repeat = self.recurrence
        return repeat and (repeat.frequency, repeat.interval, repeat.until, repeat.anchor)

    def without_orphans(self, start):
        """Drop the changes to dates this event no longer has, as when its start or repeat moves."""
        zone = ZoneInfo(self.timezone)
        self.exceptions = [
            item for item in self.exceptions
            if self.rule and is_start(start, zone, self.rule, item.original_start)
        ]
        return self

    def check_times(self, start):
        """The rules that need the start, which lives on the record."""
        if self.exceptions and self.recurrence is None:
            raise ValueError("Only a repeating event has occurrences to change")
        zone = ZoneInfo(self.timezone)
        check_span(start, self.end, self.all_day, zone)
        if self.recurrence and self.recurrence.until:
            if self.recurrence.until < start.astimezone(zone).date():
                raise ValueError("A repeat cannot end before the event starts")
        if self.recurrence and self.recurrence.anchor:
            repeat = self.recurrence
            if not falls_on(repeat.anchor, repeat.frequency, repeat.interval, start.astimezone(zone).date()):
                raise ValueError("The repeat must give the event's own start")
        for item in self.exceptions:
            if item.original_start < start:
                raise ValueError("An occurrence cannot come before the event starts")
            change = item.overrides
            if change is not None and (change.start or change.end):
                all_day = self.all_day if change.all_day is None else change.all_day
                check_span(change.start or item.original_start, change.end, all_day, zone)


def check_span(start, end, all_day, zone):
    if start.astimezone(zone).year not in EVENT_YEARS:
        raise ValueError("Choose a date between 2000 and 2100")
    if all_day and any(
        moment.astimezone(zone).time() != time() for moment in (start, end) if moment
    ):
        raise ValueError("An all-day event starts and ends at midnight")
    if end is not None:
        if end <= start:
            raise ValueError("An event must end after it starts")
        if end - start > timedelta(days=MAX_EVENT_DAYS):
            raise ValueError("An event can last up to a year")


class SessionAction(DomainModel):
    id: UUID
    action: Literal["tap", "undo", "finish"]
    at: AwareDatetime
    target: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    # As on FeedAction: the revision this action produced, set by the API.
    revision: int | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def target_matches_action(self):
        if (self.action == "undo") != (self.target is not None):
            raise ValueError("An undo names the action it takes back; nothing else names one")
        if self.at > datetime.now(UTC) + timedelta(days=1):
            raise ValueError("Check this phone's date and time")
        return self


class SessionActionRequest(SessionAction):
    id: UUID = Field(validation_alias="action_id")


# The set ends one replaced, so a retry of one still finds it in. Bounded: past this, a retry is told it's stale.
END_SET_EARLIER = 20


class EarlierEnd(DomainModel):
    """A set end a later one replaced, kept whole so its retry is checked against what it said."""

    id: UUID
    at: AwareDatetime
    base: UUID | None = None

    @model_validator(mode="after")
    def not_far_ahead(self):
        # As on SessionAction: a phone's clock a day ahead is wrong, not a contraction that ends tomorrow.
        if self.at > datetime.now(UTC) + timedelta(days=1):
            raise ValueError("Check this phone's date and time")
        return self


class EndSet(EarlierEnd):
    """A timed contraction's end, chosen by hand. It replaces the one named by `base` (none: the timer's stops)."""

    revision: int | None = Field(default=None, exclude_if=lambda value: value is None)
    earlier: list[EarlierEnd] = Field(default_factory=list, max_length=END_SET_EARLIER, exclude_if=lambda value: not value)


class SetEndRequest(DomainModel):
    """A stopped contraction's new end, in one commit. Only from the app's own session, never from a widget."""

    id: UUID = Field(validation_alias="action_id")
    action: Literal["set_end"]
    at: AwareDatetime
    base: UUID | None = None

    @model_validator(mode="after")
    def not_far_ahead(self):
        if self.at > datetime.now(UTC) + timedelta(days=1):
            raise ValueError("Check this phone's date and time")
        return self


class ContractionData(DomainModel):
    end_at: AwareDatetime | None = None
    session_actions: list[SessionAction] = Field(
        default_factory=list, max_length=20, exclude_if=lambda value: not value
    )
    end_set: EndSet | None = Field(default=None, exclude_if=lambda value: value is None)
    # Her own notes on it, both optional: how strong it felt, and whether she was up and moving or lying down. Omitted
    # when unset, so rows without them hash as before, and sent as null to clear. A patch that leaves them out keeps
    # them (SESSION_ADDITIONS), so an older build's edit never drops them.
    strength: Literal["mild", "medium", "strong"] | None = Field(default=None, exclude_if=lambda value: value is None)
    position: Literal["up", "lying"] | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def only_stops(self):
        if any(item.action == "tap" for item in self.session_actions):
            raise ValueError("A contraction has no taps")
        if self.end_set and not self.session_actions:
            raise ValueError("Only a contraction the timer stopped has its end set this way")
        return self


class KickSessionData(DomainModel):
    end_at: AwareDatetime | None = None
    count: Annotated[int, Field(strict=True, ge=0, le=1000)] = 0
    # Bounded by the same number as the count; omitted when empty, so creation hashes don't change.
    session_actions: list[SessionAction] = Field(
        default_factory=list, max_length=1000, exclude_if=lambda value: not value
    )


class PumpingData(DomainModel):
    end_at: AwareDatetime | None = None
    side: Literal["left", "right", "both"] | None = None
    amount: float | None = Field(default=None, ge=0, le=10000)
    unit: Literal["ml", "oz"] | None = None
    duration_minutes: float | None = Field(default=None, ge=0, le=1440)

    @model_validator(mode="after")
    def amount_requires_unit(self):
        if self.amount is not None and self.unit is None:
            raise ValueError("Choose a unit for the amount")
        return self


class MedicineData(DomainModel):
    name: str = Field(min_length=1, max_length=120)
    dose: str | None = Field(default=None, max_length=80)


class TemperatureData(DomainModel):
    value: float = Field(gt=0, le=130)
    unit: Literal["c", "f"]
    method: Literal["armpit", "rectal", "oral", "ear", "forehead", "other"] | None = None


class GrowthData(DomainModel):
    visit_time_edited: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    weight: float | None = Field(default=None, gt=0, le=500)
    weight_unit: Literal["kg", "lb"] | None = None
    length: float | None = Field(default=None, gt=0, le=300)
    length_unit: Literal["cm", "in"] | None = None
    head: float | None = Field(default=None, gt=0, le=100)
    head_unit: Literal["cm", "in"] | None = None
    # Measured at a well visit. Checked against the owner's events on save, as a visit note is.
    event_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def measured_with_units(self):
        pairs = (
            (self.weight, self.weight_unit),
            (self.length, self.length_unit),
            (self.head, self.head_unit),
        )
        if all(value is None for value, _ in pairs):
            raise ValueError("Enter a measurement")
        if any(value is not None and unit is None for value, unit in pairs):
            raise ValueError("Choose a unit for each measurement")
        return self


class MilestoneData(DomainModel):
    # CDC's id, or none for a first the family names itself ("First bath"), which goes by its title.
    milestone_id: str | None = Field(default=None, min_length=1, max_length=80)
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=20)
    # Its photos are for the parents unless one of them also shows them to caregivers (#988).
    caregivers: StrictBool = Field(default=False, exclude_if=lambda value: not value)


class CustomData(DomainModel):
    visit_time_edited: StrictBool = Field(default=False, exclude_if=lambda value: not value)
    label: str | None = Field(default=None, min_length=1, max_length=80)
    value: float | None = Field(default=None, ge=-1000000, le=1000000)
    unit: str | None = Field(default=None, max_length=20)
    # A shot given at a checkup. Checked against the owner's events on save, as a visit's measurements are (#987).
    event_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)
    # Her own log (her weight, BP) taken at a family visit: the visit, kept in her personal space as a note's is.
    own_event_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)


DATA_MODELS = {
    "source": SourceData,
    "feeding": FeedingData,
    "sleep": SleepData,
    "diaper": DiaperData,
    "routine": RoutineData,
    "journal": JournalData,
    "question": JournalData,
    "collection": CollectionData,
    "event": EventData,
    "contraction": ContractionData,
    "kick_session": KickSessionData,
    "pumping": PumpingData,
    "medicine": MedicineData,
    "temperature": TemperatureData,
    "growth": GrowthData,
    "milestone": MilestoneData,
    "custom": CustomData,
    "spit_up": SpitUpData,
}
# Where each kind that ends later keeps its end. Feeds are absent: clock differences
# between phones can put a finish before a start, and the reducer owns that.
END_FIELDS = {
    "sleep": "end_at", "event": "end", "contraction": "end_at", "kick_session": "end_at",
    "pumping": "end_at",
}


def water_step(title, data):
    """The app's `isWaterStep` (baby-mobile/lib/birth-day.ts): a birth step with `water`, or one typed "Water broke" before it had any."""
    step = data.get("birth_step")
    return bool(step) and ("water" in data or (step == "other" and title.strip().lower() == "water broke"))


class RecordCreate(DomainModel):
    id: UUID = Field(default_factory=uuid4)
    kind: Kind
    title: str = Field(min_length=1, max_length=240)
    body: str = Field(default="", max_length=100000)
    child_id: UUID | None = None
    occurred_at: AwareDatetime
    data: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_content(self):
        self.data = DATA_MODELS[self.kind].model_validate(self.data).model_dump(mode="json")
        if self.kind == "question" and (self.data.get("moment") or self.data.get("caregivers")):
            raise ValueError("A doctor question can't be a moment")
        if self.kind == "question" and self.data.get("birth_step"):
            raise ValueError("A doctor question can't be a birth-day step")
        if self.data.get("false_alarm") and not water_step(self.title, self.data):
            raise ValueError("Only the water breaking can be marked a false alarm")
        if not self.title.strip():
            raise ValueError("Enter a title")
        if self.kind == "feeding" and self.data.get("actions"):
            # A feed's start is its time, so "newest start" can be read from the owner index.
            self.data = with_derived(self.data)
            started = reduce_feed(self.data["actions"])["started_at"]
            if started:
                self.occurred_at = instant(started)
        if self.kind == "event":
            EventData.model_validate(self.data).check_times(self.occurred_at)
        end_set = self.data.get("end_set")
        if end_set and instant(end_set["at"]) <= self.occurred_at:
            # Held to the start it would stand beside an end_at it no longer gives, so it's refused, as an end_at is.
            raise ValueError(f"{self.kind.replace('_', ' ').capitalize()} cannot end before it starts")
        if self.data.get("session_actions"):
            self.data = with_session(self.kind, self.data, self.occurred_at)
        end_field = END_FIELDS.get(self.kind)
        if end_field and self.data.get(end_field):
            # The stored form is JSON; the validated form compares instants across offsets.
            if getattr(DATA_MODELS[self.kind].model_validate(self.data), end_field) < self.occurred_at:
                raise ValueError(f"{self.kind.replace('_', ' ').capitalize()} cannot end before it starts")
        return self


class RecordCreateRequest(RecordCreate):
    # A wire-only precondition. RecordCreate.model_fields maps directly to stored columns.
    preserve_running_feed: bool = Field(default=False, exclude=True)


class RecordPatch(DomainModel):
    revision: Revision
    feed_end_at: AwareDatetime | None = None
    title: str | None = Field(default=None, min_length=1, max_length=240)
    body: str | None = Field(default=None, max_length=100000)
    child_id: UUID | None = None
    occurred_at: AwareDatetime | None = None
    data: dict | None = None


class ImportCreate(DomainModel):
    automatic: StrictBool = False
    automatic_epoch: Annotated[int, Field(strict=True, ge=0)] = 0
    record_id: UUID | None = None
    id: UUID
    url: str | None = Field(default=None, max_length=2000)
    text: str | None = Field(default=None, max_length=30000)
    attachment_ids: list[UUID] = Field(default_factory=list, max_length=8)
    child_id: UUID | None = None
    topics: list[Annotated[str, Field(min_length=1, max_length=80)]] = Field(
        default_factory=list, max_length=30
    )

    @model_validator(mode="after")
    def needs_source(self):
        if not (
            self.record_id or self.url or (self.text and self.text.strip()) or self.attachment_ids
        ):
            raise ValueError("Add a link, text, or attachment")
        SourceData.public_scheme(self.url)
        return self


class ChatRequest(DomainModel):
    conversation_id: UUID | None = None
    request_id: UUID = Field(default_factory=uuid4)
    message: str = Field(min_length=1, max_length=ASK_MAX_QUESTION_CHARS)
    scope: Literal["all", "library", "journal", "care"] = "all"
    record_id: UUID | None = None
    child_id: UUID | None = None
    # Sent by builds that can show web sources, and "Ask about this day". Older builds and the old path ignore them.
    ask_v2: StrictBool = False
    focus_date: date | None = None

    @field_validator("child_id", mode="before")
    @classmethod
    def blank_child_is_none(cls, value):
        # An empty child is no child chosen, which Ask asks about rather than refusing.
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("message")
    @classmethod
    def meaningful_message(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("Enter a message")
        if "\x00" in value or ask_json_size(value) > ASK_MAX_QUESTION_JSON_BYTES:
            raise ValueError("This question contains unsupported characters or exceeds the encoded size limit")
        return value


class ConversationPatch(DomainModel):
    title: str = Field(min_length=1, max_length=100)

    @field_validator("title")
    @classmethod
    def meaningful_title(cls, value):
        if not value.strip():
            raise ValueError("Enter a name")
        return value.strip()


class SuggestionDecision(DomainModel):
    revision: Revision
    action: Literal["accept", "dismiss"] = "accept"


class SuggestionItem(DomainModel):
    record_id: UUID
    revision: Revision


class SuggestionBatch(DomainModel):
    action: Literal["accept", "dismiss"] = "accept"
    items: list[SuggestionItem] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def distinct_records(self):
        if len({item.record_id for item in self.items}) != len(self.items):
            raise ValueError("Each source can appear once")
        return self
