"""Grounded private conversations; proposals are data, never hidden mutations."""

import asyncio
import json
import math
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid5
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Header, HTTPException
from sqlalchemy import String, and_, case, cast, delete, func, or_, select

from app.ai_governance import ai_request_context
from app.domains.baby import ask_timing
from app.domains.baby.access import access_for, touch
from app.domains.baby.ask_child import (
    CHILD_SCOPE_KEY,
    HISTORY_RECORDS,
    UNSCOPED,
    Focus,
    allows,
    category_posts,
    category_version,
    history_provenance,
    history_versions,
    scoped_history,
    scoped_records,
    settle,
    unassigned_log,
)
from app.domains.baby.ask_dates import date_window, without_dates
from app.domains.baby.ask_format import without_live_refs_in
from app.domains.baby.ask_gate import ask_changes_on, ask_direct_on, ask_v2_allowed, ask_v2_flag_on
from app.domains.baby.ask_labor import (
    ask_readable,
    asks_about_birth_day,
    labor_details,
    read_stamp,
    saved_time,
    timeline,
)
from app.domains.baby.ask_profile import profile_details
from app.domains.baby.ask_research import settled_links, settled_proposal, strings_in
from app.domains.baby.ask_safety import (
    ANSWERED_TIERS,
    CANT_ANSWER,
    CANT_ANSWER_LINE,
    HARM,
    MESSAGES,
    call_first,
    cant_answer,
    classify,
    unsafe_suggestion,
)
from app.domains.baby.ask_v2 import LONG_QUESTION_SECONDS, RICH_ANSWER_FORMAT
from app.domains.baby.dependencies import Access, Client, Database, Generation, User
from app.domains.baby.lifecycle import digest, now, owned
from app.domains.baby.models import BabyChild, BabyConversation, BabyMessage, BabyRecord
from app.domains.baby.provider import (
    DAILY_LIMIT_CODE,
    MAX_CITATIONS,
    AnswerOutput,
    BabyProvider,
    ContextChanged,
    budget_failure_message,
)
from app.domains.baby.queries import (
    child_timing,
    excluded_from_ask,
    is_labor_record,
    legacy_client,
    not_labor_condition,
    records_query,
    row_scope,
)
from app.domains.baby.schemas import (
    ASK_SHORT_QUESTION_CHARS,
    V1_KINDS,
    ChatRequest,
    ConversationPatch,
    RecordCreate,
    ask_json_size,
)
from app.domains.baby.security import BabyRoute
from app.domains.baby.stats import care_stats, custom_days, last_feed, sleep_end
from app.domains.workouts.budget import BudgetError

router = APIRouter(tags=["baby"], route_class=BabyRoute)
SCOPE_KINDS = {
    "library": ("source", "collection"),
    "journal": ("journal", "question"),
    "care": ("feeding", "sleep", "diaper", "routine", "medicine", "pumping", "temperature", "growth", "contraction", "kick_session", "custom", "spit_up"),
}
STOPWORDS = frozenset(
    "a an and are as at be been by can could did do does for from had has have how i in is it me my of on or our should that the their them there these they this to us was we were what when where which who why will with would you your about please saved find show tell "
    # Words that ask for a recap or point at the baby would otherwise match unrelated saved text.
    "happen happened happening going doing lately recent recently anything everything something update updates recap summary overview latest last she he her hers him his baby".split()
)
# Care logs are terse and typed, so "eat" can never find a feeding by its text.
CARE_WORDS = {
    "feeding": "eat eats ate eaten eating feed feeds fed feeding feedings nurse nurses nursed nursing bottle bottles breastfeed breastfed breastfeeding".split(),
    "sleep": "sleep sleeps slept sleeping asleep nap naps napped napping woke awake".split(),
    "diaper": "diaper diapers poo poos poop poops pooped pee pees peed wet dirty".split(),
    # A dose's title is the drug's name, so "medicine" can't find it by its text either.
    "medicine": "medicine medicines meds medication medications".split(),
    "spit_up": "spit spits spat spitting spit-up spit-ups spitup vomit vomits vomited vomiting puke pukes puked puking threw throwing".split(),
}
# Logs she keeps about herself have no baby on them. These labels match baby-mobile/lib/trackers.ts.
HER_LOG_LABELS = ("How I'm feeling", "My weight", "Blood pressure", "Vitamins and medicine")
HER_WORDS = frozenset(
    "blood pressure bp weight weigh feeling feel felt vitamin vitamins prenatal prenatals "
    "medicine medicines meds medication medications".split()
)
ABOUT_THE_BABY = frozenset("baby babies her hers she he him his daughter son".split())
# A dated question gets only that range's logs. Only something saved to read applies whenever it was saved.
SAVED_TO_READ = ("source", "journal", "question", "collection", "routine")
FIRST_PERSON = frozenset("i i'm i've me my myself".split())
# Once a question needs "call the doctor now", this long to put an answer under it.
CALL_FIRST_SECONDS = 45
RECENT_LIMIT = 30  # About one day of newborn logs.
DATED_LIMIT = 60
KIND_LIMIT = 10
MATCH_LIMIT = 12
OUTSIDE_RANGE_LIMIT = 6
PACK_CHILDREN = 12
BRIEF_EXCERPT = 1500  # So one long saved video cannot crowd out a day of care logs.


# Server-only provenance marker on assistant replies generated under labor-record exclusion or, since Ask may read a
# parent's Birth day entries, with every entry read kept in HISTORY_RECORDS and rechecked for this reader and child.
# Older assistant replies without it may quote labor content (even without citations); they
# stay visible in conversation history but are excluded from model and tool context.
LABOR_SAFE_HISTORY_KEY = "labor_excluded"


def is_trusted_history_message(item) -> bool:
    """True for user turns and assistant replies generated with server-only labor-exclusion provenance."""
    if item.role == "user":
        return True
    if item.role == "assistant":
        content = getattr(item, "content", None)
        return isinstance(content, dict) and content.get(LABOR_SAFE_HISTORY_KEY) is True
    return False


HISTORY_CUT = "\n[Earlier message shortened]\n"


def history_cost(turn):
    return ask_json_size(turn) + 4


def shorten_history_turn(turn, available):
    message = turn["message"]
    low, high = 1, len(message) // 2
    shortened = None
    while low <= high:
        kept = (low + high) // 2
        candidate = {**turn, "message": message[:kept] + HISTORY_CUT + message[-kept:]}
        if history_cost(candidate) <= available:
            shortened = candidate
            low = kept + 1
        else:
            high = kept - 1
    return shortened


def model_history(history_rows, *, question="", notes=None) -> list[dict[str, str]]:
    """Keep the latest reply and fit older trusted turns within the conversation envelope."""
    remaining = min(140_000, 165_000 - ask_json_size(question))
    turns = [{"role": item.role, "message": (item.content or {}).get("message", "") + (notes.get(item.id, "") if notes else "")}
             for item in history_rows if is_trusted_history_message(item)]
    reply = next((index for index, turn in enumerate(turns) if turn["role"] == "assistant"), len(turns))
    reply_cost = min(history_cost(turns[reply]), remaining) if reply < len(turns) else 0
    latest_question = next((index for index, turn in enumerate(turns) if turn["role"] == "user"), None)
    kept = []
    for index, turn in enumerate(turns):
        available = remaining - (reply_cost if index < reply else 0)
        if history_cost(turn) > available:
            if index in {reply, latest_question}:
                turn = shorten_history_turn(turn, available)
            else:
                turn = None
            if turn is None:
                if index < reply:
                    continue
                break
        kept.append(turn)
        remaining -= history_cost(turn)
    return list(reversed(kept))


def public_answer_content(content: dict, *, rich=False, changes=False) -> dict:
    """Strip server-only provenance keys before returning stored assistant content."""
    hidden = {LABOR_SAFE_HISTORY_KEY, CHILD_SCOPE_KEY, HISTORY_RECORDS}
    if not rich:
        hidden.add("rich_message")
    if rich != MARKDOWN_FORMAT:
        hidden.add("markdown")
    if not changes:
        hidden.add("changes")
    return {key: value for key, value in content.items() if key not in hidden}


# What the phone can draw: build 102's fixed layout, and Markdown, which holds that layout too.
MARKDOWN_FORMAT = "markdown-v1"
ANSWER_FORMATS = (RICH_ANSWER_FORMAT, MARKDOWN_FORMAT)
AnswerFormat = Annotated[str | None, Header(alias="X-Baby-Answer-Format")]
# Sent by a phone that can show Ask's prepared changes and save them. Any other never gets one, nor an answer that points to one.
ChangesFormat = Annotated[str | None, Header(alias="X-Baby-Ask-Changes")]
CHANGES_FORMAT = "changes-v1"


def focus_date_of(messages):
    return next((row.content["focus_date"] for row in messages if row.role == "user" and row.content.get("focus_date")), None)


def conversation_response(row):
    return {
        key: getattr(row, key)
        for key in ("id", "title", "scope", "record_id", "child_id", "created_at", "updated_at")
    }


async def conversation_child(db, row, access):
    if not access.enabled or row.child_id is None:
        return row.child_id
    with db.no_autoflush:
        return await db.scalar(select(BabyChild.id).where(
            BabyChild.id == row.child_id, access.condition(BabyChild), BabyChild.deleted_at.is_(None)))


async def conversation_reply(db, row, access):
    return {**conversation_response(row), "child_id": await conversation_child(db, row, access)}


def strip_assistant_control_markers(message):
    """Structured citation cards carry references; model control glyphs never do."""
    # A marker is cite + ID(s); an unterminated one must not swallow the answer after it.
    message = re.sub(r"\ue200cite(?:\ue202[^\s\ue200-\ue2ff]*)+\ue201?", "", message)
    return re.sub(r"[\ue200-\ue2ff]", "", message)


def clean_assistant_message(message):
    message = strip_assistant_control_markers(message)
    message = re.sub(r"[ \t]+([,.;:!?])", r"\1", message)
    return re.sub(r"[ \t]{2,}", " ", message).strip()


def citations_for(citations, *, legacy):
    """Build 32 cannot open what it does not know, so it is not offered as a source."""
    if not legacy:
        return citations
    return [item for item in citations or [] if item.get("kind", "source") in V1_KINDS]


def message_response(row, *, legacy=False, rich=False, changes=False):
    response = {
        "id": row.id,
        "conversation_id": row.conversation_id,
        "role": row.role,
        "content": clean_assistant_message(row.content.get("message", ""))
        if row.role == "assistant" else row.content.get("message", ""),
        "citations": citations_for(row.content.get("citations", []), legacy=legacy),
        "proposal": row.content.get("proposal"),
        "sources": row.content.get("sources", []),
        "help": row.content.get("help"),
        "created_at": row.created_at,
        "status": row.content.get("status", "ready"),
    }
    if rich and row.role == "assistant" and row.content.get("rich_message"):
        response["rich_message"] = row.content["rich_message"]
    if rich == MARKDOWN_FORMAT and row.role == "assistant" and row.content.get("markdown"):
        response["markdown"] = row.content["markdown"]
    if changes and row.role == "assistant" and row.content.get("changes"):
        response["changes"] = row.content["changes"]
    return response


def singular(word):
    """A search stem for plurals, so "diapers" finds "Diaper" and "feeds" finds "Feeding".

    Stems only ever trim letters (so they still match the plural too) and stay at least four
    letters long, so short words like "naps" or "meds" are not widened into "nap" or "med".
    """
    if word.endswith("ies"):
        stem = word[:-3]  # "allergies" -> "allerg" finds both allergy and allergies
    elif word.endswith(("ches", "shes", "xes", "sses")):
        stem = word[:-2]
    elif word.endswith("s") and not word.endswith(("ss", "us", "is")):
        stem = word[:-1]
    else:
        return word
    return stem if len(stem) >= 4 else word


# Matching is by substring, but these sit inside words too common to mean them: "record", "recording", "according".
WHOLE_WORDS = {"cord"}


def query_terms(message):
    # Matching is by substring, so the singular form also finds the plural.
    return list(
        dict.fromkeys(
            singular(word.lower())
            for word in re.findall(r"[\w'-]{3,}", message)
            if word.lower() not in STOPWORDS
        )
    )[:10]


def record_text(record, *, include_title=True):
    return "\n\n".join(
        filter(
            None,
            [
                record.title if include_title else None,
                record.body,
                record.data.get("source_text"),
                record.data.get("summary"),
                ", ".join(record.data.get("topics", [])),
            ],
        )
    )


def parent_zone(name):
    try:
        return ZoneInfo(name) if name else UTC
    except (ZoneInfoNotFoundError, ValueError):
        return UTC


def local_data(data, zone):
    """Care times the model reads in the parent's own timezone, so answers quote local clock times."""
    if not isinstance(data, dict):
        return data
    # Each tap's identity, and a set end's, says nothing the count and times don't. How much a bottle was made with, and
    # which bottle a leftover came from, would read as what she drank: `amount` is that. A file's id is no words, and on a
    # bottle feed or a diaper it names the parents' photos (#1242), which Ask never carries.
    shifted = {key: value for key, value in data.items()
               if key not in ("session_actions", "end_set", "made", "from_bottle", "feed_id", "attachment_ids")}
    if zone is None:
        return shifted
    for key in ("end_at", "reminder_at"):
        moment = parsed_time(shifted.get(key))
        if moment and moment.tzinfo:
            shifted[key] = moment.astimezone(zone).isoformat()
    return shifted


def excerpt_for(record, terms, *, limit=7000, zone=None, raw_texts=None):
    """The model's excerpt. raw_texts, when given, also gets the excerpt as saved if cleaning changed it."""
    text = record_text(record)
    if record.kind not in {"source", "journal", "question", "collection"}:
        data = local_data(record.data, zone)
        # Before serializing: an escaped control character would hide a tag from the model-facing cleanup.
        cleaned = without_live_refs_in(data)
        if raw_texts is not None and cleaned != data:
            # The private-words check reads both, so it stays at least as strict as either alone.
            raw_texts.append(bounded(f"{text}\n{json.dumps(data, ensure_ascii=False)}", terms, limit))
        text += "\n" + json.dumps(cleaned, ensure_ascii=False)
    elif is_labor_record(record) and (details := labor_details(record)):
        text += "\n" + details
    return bounded(text, terms, limit)


def bounded(text, terms, limit):
    if len(text) <= limit:
        return text
    positions = [
        match.start()
        for term in terms
        for match in re.finditer(rf"\b{term}s?\b" if term in WHOLE_WORDS else re.escape(term), text, re.I)
    ]
    if not positions:
        return text[:limit] + "\n[Additional text omitted]"
    # Retain separated passages so a relevant old fact near the end is not lost.
    windows = []
    for position in sorted(positions):
        start, end = max(0, position - 500), min(len(text), position + 1800)
        if windows and start <= windows[-1][1]:
            windows[-1] = (windows[-1][0], max(windows[-1][1], end))
        else:
            windows.append((start, end))
    return "\n[Excerpt]\n".join(text[start:end] for start, end in windows)[:limit]


def duration_label(minutes):
    if (
        not isinstance(minutes, int | float)
        or isinstance(minutes, bool)
        or not math.isfinite(minutes)
        or minutes < 0
    ):
        return None
    if 0 < minutes < 1:
        return "under 1 min"
    hours, rest = divmod(round(minutes), 60)
    if not hours:
        return f"{rest} min"
    return f"{hours} h {rest} min" if rest else f"{hours} h"


def amount_label(amount, unit):
    if (
        not isinstance(amount, int | float)
        or isinstance(amount, bool)
        or not math.isfinite(amount)
        or amount <= 0
    ):
        return None
    # The unit is optional in the record contract; the app shows unitless amounts as mL.
    return f"{amount:g} {'oz' if unit == 'oz' else 'mL'}"


def parsed_time(value):
    if isinstance(value, datetime):
        return value
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def care_summary(record):
    """Plain-language care details for people; the model still receives the typed data."""
    data = record.data if isinstance(record.data, dict) else {}
    if record.kind == "feeding":
        method = data.get("method")
        side = {"left": "Left side", "right": "Right side", "both": "Both sides"}
        parts = [{"breast": "Breastfeeding", "bottle": "Bottle"}.get(method, "Feeding")]
        if method == "breast":
            parts.append(side.get(data.get("side")))
        parts += [
            amount_label(data.get("amount"), data.get("unit")),
            duration_label(data.get("duration_minutes")),
        ]
        return " · ".join(filter(None, parts))
    if record.kind == "sleep":
        end = sleep_end(data)
        if end is None:
            return "Sleep in progress"
        # An end the totals can't count, at or before the start included, shows no length: never a made-up 0 min.
        start = parsed_time(record.occurred_at)
        try:
            label = duration_label((end - start).total_seconds() / 60) if end and end > start else None
        except TypeError:
            label = None
        return f"Sleep · {label}" if label else "Sleep"
    if record.kind == "diaper":
        return {"wet": "Wet", "dirty": "Dirty", "both": "Wet and dirty", "dry": "Dry"}.get(
            data.get("type"), "Diaper change"
        )
    if record.kind == "spit_up":
        return " · ".join(filter(None, [
            "Vomit" if data.get("type") == "vomit" else "Spit-up",
            {"small": "A little", "half": "About half the feed", "most": "Most of the feed"}.get(data.get("size")),
            "Green or yellow (bile)" if data.get("bile") is True else None,
            "Blood" if data.get("blood") is True else None,
        ]))
    if record.kind == "routine":
        items = [item for item in data.get("items") or [] if isinstance(item, dict)]
        labels = [str(item["label"]) for item in items if item.get("label")]
        steps = f"{len(items)} step" + ("" if len(items) == 1 else "s")
        if data.get("routine_type") == "checklist":
            done = sum(1 for item in items if item.get("done") is True)
            heading = f"{done} of {steps} done" if items else "Checklist"
        else:
            heading = f"Schedule · {steps}" if items else "Schedule"
        repeat = {"daily": "Repeats daily", "weekly": "Repeats weekly"}.get(data.get("repeat"))
        return "\n".join(filter(None, [" · ".join(filter(None, [heading, repeat])), *labels]))
    return ""


def without_title(text, title):
    title, text = (title or "").strip(), text.lstrip()
    remainder = text[len(title) :]
    # Compare the same slice that is cut, so case folding can never shift the cut point.
    if (
        title
        and text[: len(title)].casefold() == title.casefold()
        and remainder[:1] in {"", "\n", ":", "."}
    ):
        return remainder.lstrip("\n:. ")
    return text


def display_excerpt(record, terms, *, limit=1000):
    """Citation text shown beside the record title, so it never repeats that title."""
    summary = care_summary(record) if record.kind in SCOPE_KINDS["care"] else ""
    text = record_text(record, include_title=False)
    if record.kind == "source":
        organized = [record.data.get("summary"), *record.data.get("key_points", [])]
        text = "\n\n".join(part.strip() for part in organized if part and part.strip()) or text
    body = without_title(text, record.title)
    return bounded("\n\n".join(filter(None, [summary, body])), terms, 7000).strip()[:limit]


def care_kinds(message):
    words = {word.lower() for word in re.findall(r"[\w'-]+", message)}
    return [kind for kind, names in CARE_WORDS.items() if words.intersection(names)]


def asks_about_her(message, child_names=()):
    # "Mia's" and "daughter's" are about the baby just as "Mia" and "daughter" are.
    words = {re.sub(r"'s$", "", word.lower()) for word in re.findall(r"[\w'-]+", message.replace("’", "'"))}
    named = {word.lower() for name in child_names for word in re.findall(r"[\w'-]+", name)}
    return bool(words & FIRST_PERSON and words & HER_WORDS) and not words & (ABOUT_THE_BABY | named)


def term_matches(terms, haystack=None):
    if haystack is None:
        haystack = BabyRecord.title + " " + BabyRecord.body + " " + cast(BabyRecord.data, String)
    return [
        haystack.regexp_match(rf"\m{term}s?\M", "i") if term in WHOLE_WORDS
        else haystack.ilike("%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%", escape="\\")
        for term in terms
    ]


def ranked(matches):
    return sum((case((match, 1), else_=0) for match in matches))


def newest(query):
    return query.order_by(BabyRecord.occurred_at.desc())


def unique_rows(rows):
    return list({row.id: row for row in rows}.values())


async def undated_rows(db, query, request, terms):
    """Without dates: logs of a named kind, then keywords, then recent records in scope."""
    rows, matched = [], []
    kinds = care_kinds(request.message)
    if kinds:
        rows += await db.scalars(
            newest(query.where(BabyRecord.kind.in_(kinds))).limit(KIND_LIMIT)
        )
    if terms and request.scope != "care":
        matches = term_matches(terms)
        matched = list(
            await db.scalars(
                query.where(or_(*matches))
                .order_by(ranked(matches).desc(), BabyRecord.occurred_at.desc())
                .limit(MATCH_LIMIT)
            )
        )
    rows += matched
    if not rows or request.scope == "care":
        rows += await db.scalars(newest(query).limit(RECENT_LIMIT))
    return unique_rows(rows), {row.id for row in matched}


async def dated_rows(db, query, window, terms):
    """Every entry in the range, keyword matches first, up to a bound the caller reports."""
    in_range = query.where(
        BabyRecord.occurred_at >= window.start, BabyRecord.occurred_at < window.end
    )
    order = [BabyRecord.occurred_at.desc()]
    outside = []
    if terms:
        matches = term_matches(terms)
        order.insert(0, ranked(matches).desc())
        # "Tips for this week": a saved reference applies whenever it was saved. Logs do not.
        outside = list(
            await db.scalars(
                query.where(
                    or_(*matches),
                    or_(
                        BabyRecord.occurred_at < window.start,
                        BabyRecord.occurred_at >= window.end,
                    ),
                    BabyRecord.kind.in_(SAVED_TO_READ),
                )
                .order_by(ranked(matches).desc(), BabyRecord.occurred_at.desc())
                .limit(OUTSIDE_RANGE_LIMIT)
            )
        )
    rows = list(await db.scalars(in_range.order_by(*order).limit(DATED_LIMIT + 1)))
    return rows[:DATED_LIMIT], len(rows) <= DATED_LIMIT, outside


async def retrieve(db, owner, generation, request, zone=UTC, *, child_names=(), legacy=False, tracked=None, focus=UNSCOPED):
    """Citable records, their display excerpts, and the date range they answer, if one was asked."""
    window = None if request.record_id else date_window(request.message, now().astimezone(zone))
    names = set(query_terms(" ".join(child_names)))
    raw_terms = query_terms(without_dates(request.message))
    terms = [term for term in raw_terms if term not in names]
    # A selected baby does not hide general notes and references that Today also shows.
    # General care logs are only recap context; a specific baby's feed/weight question
    # must not silently substitute logs that were never assigned to that baby.
    recap_words = {"know", "partner", "family", "information", "info"}
    recap = not terms or set(terms) <= recap_words
    # Removing a child's name must not turn a care question into an all-logs recap.
    overview = recap and (not raw_terms or set(raw_terms) <= recap_words)
    query = records_query(owner, generation)
    if request.child_id:
        general = BabyRecord.child_id.is_(None)
        if not overview:
            general = and_(general, BabyRecord.kind.not_in(SCOPE_KINDS["care"]))
        query = query.where(or_(BabyRecord.child_id == request.child_id, general))
    if request.child_id and asks_about_her(request.message, child_names):
        # Her own logs and general writing remain available when a baby is selected.
        query = records_query(owner, generation).where(or_(
            BabyRecord.child_id == request.child_id,
            and_(BabyRecord.child_id.is_(None), or_(
                BabyRecord.kind.not_in(SCOPE_KINDS["care"]),
                and_(BabyRecord.kind == "custom", BabyRecord.data["label"].astext.in_(HER_LOG_LABELS)),
            )),
        ))
    family = getattr(owner, "enabled", False)
    child_focus = focus  # `focus` becomes the opened entry below.
    query = scoped_records(query, focus, family)
    if recap:
        # "Know" or "partner" in a saved source must not crowd out the rest of a recap.
        terms = []
    # What she calls it isn't always what it's stored as, so "my meds" still finds "Vitamins and medicine".
    if re.search(r"\bbp\b", request.message, re.IGNORECASE):  # Too short to be a search term by itself.
        terms = [*terms, "blood pressure"]
    if set(terms) & set(CARE_WORDS["medicine"]):
        terms = [*terms, "medicine"]
    if request.scope not in SCOPE_KINDS or "journal" in SCOPE_KINDS[request.scope]:
        query = query.where(not_labor_condition())
    # A question about the birth gets that child's own timeline beside this search, which still leaves it out.
    with_birth_day = (child_focus.child_id and not request.record_id and asks_about_birth_day(request.message)
                      and (request.scope not in SCOPE_KINDS or "journal" in SCOPE_KINDS[request.scope]))
    if legacy:
        query = query.where(BabyRecord.kind.in_(V1_KINDS))
    if request.scope in SCOPE_KINDS:
        query = query.where(BabyRecord.kind.in_(SCOPE_KINDS[request.scope]))
    outside, in_full, complete = [], set(), True
    if request.record_id:
        focus = await owned(db, BabyRecord, owner, generation, request.record_id)
        if excluded_from_ask(focus):
            raise HTTPException(404, "Item unavailable")
        if legacy and focus.kind not in V1_KINDS:
            raise HTTPException(404, "Item unavailable")
        if request.child_id and focus.child_id is not None and focus.child_id != request.child_id:
            raise HTTPException(422, "The selected entry belongs to a different child")
        if not allows(child_focus, focus) or (family and unassigned_log(focus)):
            raise HTTPException(404, "Item unavailable")
        if request.scope in SCOPE_KINDS and focus.kind not in SCOPE_KINDS[request.scope]:
            raise HTTPException(422, "The selected entry is outside this conversation scope")
        rows, in_full = [focus], {focus.id}
        if child_focus.source_id and focus.kind == "collection":
            rows.extend(await db.scalars(category_posts(owner, generation, focus)))
    elif window:
        rows, complete, outside = await dated_rows(db, query, window, terms)
    else:
        rows, in_full = await undated_rows(db, query, request, terms)
    if with_birth_day:
        steps, every_step = await timeline(db, owner, generation, child_focus.child_id,
                                           start=window and window.start, end=window and window.end)
        rows, complete = steps + rows, complete and every_step
    in_range = len(rows)
    rows, in_full = rows + outside, in_full | {row.id for row in outside}
    context, displays, available = [], {}, 45000
    from app.domains.baby.lifecycle import readable_journal_children, readable_visit_events

    readable = await readable_journal_children(db, rows, owner)
    links = await readable_visit_events(db, rows, owner)
    allowed, times = await ask_readable(db, owner, rows, child_focus.child_id)
    allowed = {row.id for row in allowed}
    for position, row in enumerate(rows):
        if row.id not in allowed:
            continue
        from app.domains.baby.access import visit_for_reader

        row = visit_for_reader(row, owner, links)
        limit = 7000 if row.id in in_full else BRIEF_EXCERPT
        excerpt = excerpt_for(row, terms, limit=min(limit, available), zone=zone)
        if not excerpt or available <= 0:
            complete = complete and position >= in_range
            break
        if tracked is not None:
            tracked["records"].setdefault(row.id, read_stamp(row, times))
        context.append(
            {
                "id": str(row.id),
                "title": row.title,
                "kind": row.kind,
                **saved_time(row, zone, times),
                "revision": row.revision,
                "child_id": str(row.child_id) if row.child_id and (row.kind != "journal" or row.child_id in readable) else None,
                "excerpt": excerpt,
                "source_url": row.data.get("url"),
                "evidence_type": (
                    "source_claim" if row.kind == "source"
                    else row.data.get("provenance", "caregiver_observation")
                ),
                **({"outside_requested_range": True} if position >= in_range else {}),
            }
        )
        displays[str(row.id)] = display_excerpt(row, terms)
        available -= len(excerpt)
    requested_range = window and {
        "label": window.label,
        "start": window.start.isoformat(),
        "end_before": window.end.isoformat(),
        "complete": complete,
    }
    return context, displays, requested_range


def today_totals(stats):
    """S1's numbers for today, without its record IDs or averages today cannot have."""
    return {
        "feeding": {
            key: stats["feeding"][key]
            for key in (
                "count", "left", "right", "both", "bottle_count", "bottles",
                "bottle_ml", "bottle_oz", "breast_minutes", "timed_breast_feeds",
            )
        },
        "diapers": {key: stats["diapers"][key] for key in ("count", "pee", "poo", "dry")},
        "sleep": {
            **{key: stats["sleep"][key] for key in ("total_minutes", "longest_minutes", "sleeps")},
            "in_progress_since": [item["started_at"] for item in stats["sleep"]["open"]],
        },
        "complete": stats["complete"],
    }


async def care_context(db, owner, generation, child_id, zone, *, tracked=None):
    at = now()
    today = at.astimezone(zone).date()
    feed = await last_feed(db, owner, generation, child_id, zone, at, tracked=tracked)
    totals = today_totals(
        await care_stats(db, owner, generation, child_id, zone, custom_days(today, today, zone, at), tracked=tracked)
    )
    logged = (
        feed
        or totals["feeding"]["count"]
        or totals["diapers"]["count"]
        or totals["sleep"]["sleeps"]
        or totals["sleep"]["in_progress_since"]
    )
    return {"last_feed": feed, "today_totals": totals}, bool(logged)


async def context_pack(db, owner, generation, request, zone, *, tracked=None, focus=UNSCOPED, care=True, numbers=False,
                       family=False):
    """Facts computed by code, kept out of the citable records and free of record IDs.

    ``care`` is whether this question may read care logs at all, as its tools would be. In a family, logs no child
    was given are no one's to answer about, so they are never sent, even before the first tool call.
    """
    today = now().astimezone(zone).date()
    # A focused or Saved or Journal conversation is not about care, so it isn't sent any.
    with_care = care and not request.record_id and request.scope in {"all", "care"}
    child_id = focus.child_id if focus.scoped else request.child_id
    query = select(BabyChild).where(
        row_scope(BabyChild, owner, generation),
        BabyChild.deleted_at.is_(None),
    )
    if child_id:
        query = query.where(BabyChild.id == child_id)
    elif focus.scoped:
        return {"children": [], "today": today.isoformat()}
    children = []
    for child in await db.scalars(query.order_by(BabyChild.name).limit(PACK_CHILDREN)):
        if tracked is not None:
            tracked["children"].setdefault(child.id, (child.space_id, child.generation, child.revision))
        entry = {"name": child.name, "stage": "unknown"}
        entry.update(child_timing(child, today) or {})
        if entry["stage"] == "baby":
            entry["baby_age_days"] = (today - child.birth_date).days
        for key in ("due_date", "birth_date"):
            if getattr(child, key):
                entry[key] = getattr(child, key).isoformat()
        entry.update(profile_details(child, numbers=numbers))
        if with_care:
            care, logged = await care_context(db, owner, generation, child.id, zone, tracked=tracked)
            # A baby's empty day is news; an unborn child's is not.
            if logged or entry["stage"] == "baby":
                entry.update(care)
        children.append(entry)
    pack = {"children": children, "today": today.isoformat()}
    if with_care and not child_id and not family:
        care, logged = await care_context(db, owner, generation, None, zone, tracked=tracked)
        if logged:
            pack["care_with_no_child"] = care
    return pack


NOT_WRITTEN_TEXT = ("provenance", "timezone", "end")  # Fixed values, checked by the schema.


class NotOffered(ValueError):
    """Refused on every path: the old one drops the suggestion and keeps its answer, too."""


def reviewed_proposal(raw, *, events=False, as_written=False):
    """Ask suggests a journal note, a doctor question or a one-off event. ``as_written``: she reviews its words herself, unchecked."""
    if raw is None:
        return None
    if isinstance(raw, dict) and raw.get("kind") == "routine":
        raise NotOffered("Ask doesn't suggest routines or checklists")
    is_event = events and isinstance(raw, dict) and raw.get("kind") == "event"
    if not isinstance(raw, dict) or set(raw) - {"kind", "title", "body", "data", *(("occurred_at",) if is_event else ())}:
        raise ValueError("Invalid proposal")
    if raw.get("kind") not in {"journal", "question"} and not is_event:
        raise ValueError("Unsupported proposal")
    proposal = RecordCreate.model_validate({**raw, "occurred_at": raw["occurred_at"]} if is_event else {**raw, "occurred_at": now()})
    if excluded_from_ask(proposal):
        raise NotOffered("Ask doesn't suggest Birth day entries")
    if is_event and (proposal.data.get("recurrence") or proposal.data.get("exceptions")):
        raise ValueError("A suggested event is one date; she can make it repeat while reviewing")
    written = {key: value for key, value in proposal.data.items() if key not in NOT_WRITTEN_TEXT}
    if not as_written and unsafe_suggestion(proposal.kind, proposal.title, proposal.body, *strings_in(written)):
        raise NotOffered("This suggestion doesn't pass the medical checks")
    if proposal.data.get("attachment_ids"):
        raise ValueError("AI cannot attach private files")
    if proposal.data.get("provenance") == "clinician_instruction":
        raise ValueError("Only the caregiver can identify clinician instructions")
    return {
        **{key: getattr(proposal, key) for key in ("kind", "title", "body", "data")},
        **({"occurred_at": proposal.occurred_at.isoformat()} if is_event else {}),
    }


def legacy_proposal(raw):
    try:
        proposal = reviewed_proposal(raw)
        if proposal is None:
            return None
        settled = settled_proposal(proposal)
        if settled is None:
            return None
        return reviewed_proposal(settled) if settled != proposal else proposal
    except NotOffered:
        return None


def offered_proposal(raw, *, as_written=False):
    """A suggestion the rules refuse is just left out. The answer itself is still worth having."""
    try:
        return reviewed_proposal(raw, events=True, as_written=as_written)
    except (ValueError, TypeError, KeyError):
        return None


def access_snapshot(access):
    """What this person can reach. Any difference means an answer in progress started under other rules."""
    return tuple((g.id, g.generation, g.role, g.access_version) for g in access.spaces) if access.enabled else ()


def chat_scopes(access):
    personal = next(g for g in access.spaces if g.id == access.personal_space_id)
    # Caregivers cannot use family content in Ask; their personal library stays theirs.
    readable = replace(access, spaces=tuple(g for g in access.spaces if g.role == "parent"), target=None)
    private = replace(access, spaces=(personal,), target=personal if access.target else None)
    return readable, private


def conversation_scope(model, access):
    if not access.enabled:
        return access.condition(model)
    readable, private = chat_scopes(access)
    return private.condition(model) & (model.app_user_id == access.actor) & model.context_space_ids.contained_by(
        [str(g.id) for g in readable.spaces])


async def verify_context(db, access, tracked, *, generation=None, child_id=None):
    readable = chat_scopes(access)[0] if access.enabled else access.actor
    for model, key in ((BabyRecord, "records"), (BabyChild, "children")):
        snapshots = tracked[key]
        if not snapshots:
            continue
        filters = [model.id.in_(snapshots), row_scope(model, readable, generation), model.deleted_at.is_(None)]
        rows = list(await db.scalars(select(model).where(
            *filters
        ).order_by(model.id).with_for_update().execution_options(populate_existing=True)))
        times = {}
        if model is BabyRecord:
            rows, times = await ask_readable(db, readable, rows, child_id)
        if len(rows) != len(snapshots) or any(
            read_stamp(row, times) != snapshots[row.id] for row in rows
        ):
            raise ContextChanged()


@router.get("/conversations")
async def conversations(user: User, db: Database, access: Access = None):
    rows = list(await db.scalars(
        select(BabyConversation)
        .where(
            conversation_scope(BabyConversation, access),
        )
        .order_by(BabyConversation.updated_at.desc())
        .limit(100)
    ))
    ids = {row.child_id for row in rows if row.child_id}
    if access.enabled and ids:
        ids = set(await db.scalars(select(BabyChild.id).where(
            BabyChild.id.in_(ids), access.condition(BabyChild), BabyChild.deleted_at.is_(None))))
    return {"items": [{**conversation_response(row), "child_id": row.child_id if row.child_id in ids else None}
                      for row in rows]}


@router.get("/conversations/{identifier}")
async def get_conversation(identifier: UUID, user: User, db: Database, client: Client = None,
                           access: Access = None, answer_format: AnswerFormat = None, ask_changes: ChangesFormat = None):
    row = await db.scalar(select(BabyConversation).where(
        BabyConversation.id == identifier, conversation_scope(BabyConversation, access)))
    if row is None:
        raise HTTPException(404, "Item unavailable")
    messages = list(await db.scalars(
        select(BabyMessage)
        .where(
            conversation_scope(BabyMessage, access),
            BabyMessage.conversation_id == identifier,
        )
        .order_by(BabyMessage.created_at, BabyMessage.id)
        .limit(500)
    ))
    return {
        **await conversation_reply(db, row, access),
        "focus_date": focus_date_of(messages),
        "messages": [message_response(message, legacy=legacy_client(client), rich=answer_format if answer_format in ANSWER_FORMATS else None,
                                      changes=ask_changes == CHANGES_FORMAT)
                     for message in messages],
    }


def require_new_ask(client):
    # Managing existing data is not permission to generate health information.
    # Revoking release access must still let this person remove their chats.
    if not ask_v2_flag_on() or legacy_client(client):
        raise HTTPException(404, "Not found")


async def conversation_for_change(db, identifier, access):
    row = await db.scalar(select(BabyConversation).where(
        BabyConversation.id == identifier, conversation_scope(BabyConversation, access)
    ).with_for_update())
    if row is None:
        raise HTTPException(404, "Item unavailable")
    return row


@router.patch("/conversations/{identifier}")
async def rename_conversation(
    identifier: UUID, body: ConversationPatch, user: User, db: Database, generation: Generation,
    client: Client = None, access: Access = None,
):
    require_new_ask(client)
    access.check_generation(generation)
    row = await conversation_for_change(db, identifier, access)
    # Renaming isn't new activity, so the conversation keeps its place in the list.
    row.title = body.title
    await touch(row, access.target)
    reply = await conversation_reply(db, row, access)
    await db.commit()
    return reply


@router.delete("/conversations/{identifier}", status_code=204)
async def delete_conversation(
    identifier: UUID, user: User, db: Database, generation: Generation,
    client: Client = None, access: Access = None,
):
    """Removes the conversation and every message in it, for good. An answer still on its way is discarded."""
    require_new_ask(client)
    access.check_generation(generation)
    row = await conversation_for_change(db, identifier, access)
    await db.execute(delete(BabyMessage).where(
        BabyMessage.conversation_id == row.id, BabyMessage.app_user_id == user.id
    ))
    await db.delete(row)
    await db.commit()


@router.post("/chat")
async def chat(
    body: ChatRequest, user: User, db: Database, generation: Generation, client: Client = None,
    access: Access = None, answer_format: AnswerFormat = None, ask_changes: ChangesFormat = None,
):
    try:
        return await answer_chat(body, user, db, generation, client, access, rich=answer_format if answer_format in ANSWER_FORMATS else None,
                                 changes=ask_changes == CHANGES_FORMAT)
    except HTTPException as failure:
        raise says_where_to_go(failure) from None


def says_where_to_go(failure):
    """Every way Ask can't answer, so wording the urgent check misses still gets her to Help."""
    detail = failure.detail
    return HTTPException(failure.status_code, {**detail, "message": f"{detail['message']} {CANT_ANSWER_LINE}"}
                         if isinstance(detail, dict) else f"{detail} {CANT_ANSWER_LINE}")


def question_identity(body):
    # The same in a later release, so a retry across a rollback still matches. Which Ask answers isn't part of the question.
    return digest(body.model_dump(mode="json", exclude={"ask_v2", *(() if body.focus_date else ("focus_date",))}))


async def child_names(db, access, user_id):
    """For recognizing a baby by name. Not knowing them must not stop an urgent reply."""
    try:
        scope = chat_scopes(access)[0] if access.enabled else user_id
        return list(await db.scalars(select(BabyChild.name).where(
            row_scope(BabyChild, scope, access.member.generation), BabyChild.deleted_at.is_(None))))
    except Exception:
        await db.rollback()
        return []


async def asked_child(db, body, private, generation, access):
    """The request as its child goes on: a conversation's child that is no longer there is nobody's."""
    if not (body.conversation_id and body.child_id):
        return body
    try:
        conversation = await owned(db, BabyConversation, private, generation, body.conversation_id)
    except HTTPException:
        return body
    if conversation.child_id == body.child_id and await conversation_child(db, conversation, access) is None:
        return body.model_copy(update={"child_id": None})
    return body


def readable_context(row, access, readable):
    """Her family access still reaches every space this row was answered from."""
    return not access.enabled or set(row.context_space_ids or []).issubset({str(g.id) for g in readable.spaces})


def check_prior(prior, user, generation, fingerprint, access, readable):
    """A saved question this request may go on with: hers, still readable, and the same question."""
    if access.enabled and (prior.space_id != access.personal_space_id or not readable_context(prior, access, readable)):
        raise HTTPException(404, "Conversation context is no longer available")
    if (
        prior.app_user_id != user.id
        or prior.generation != generation
        or prior.content.get("hash") != fingerprint
    ):
        raise HTTPException(409, "This question identity was used with different content")


async def same_context(db, conversation, body, access):
    """The request as it goes on in this conversation, or None when it is about another child, record or scope."""
    if body.child_id == conversation.child_id and await conversation_child(db, conversation, access) is None:
        body = body.model_copy(update={"child_id": None})
    if (
        conversation.scope != body.scope
        or conversation.record_id != body.record_id
        or await conversation_child(db, conversation, access) != body.child_id
    ):
        return None
    return body


async def asked_record(db, readable, generation, body, focus, family):
    """The record a question is about, when this question may read it."""
    record = await owned(db, BabyRecord, readable, generation, body.record_id)
    if excluded_from_ask(record) or not allows(focus, record) or (family and unassigned_log(record)):
        raise HTTPException(404, "Item unavailable")
    if body.scope in SCOPE_KINDS and record.kind not in SCOPE_KINDS[body.scope]:
        raise HTTPException(422, "The selected entry is outside this conversation scope")
    return record


def asks_v2(body, client, member, user):
    """Whether the new Ask answers. Old conversations scoped to one area keep the search they began with."""
    return body.ask_v2 and body.scope == "all" and not legacy_client(client) and ask_v2_allowed(member.profile, user.id)


async def save_fixed_reply(body, user, db, generation, access, reply, *, roster=False, client=None):
    access.check_generation(generation)
    readable, private = chat_scopes(access) if access.enabled else (user.id, user.id)
    if access.enabled and access.target.id != access.personal_space_id:
        raise ValueError("Ask conversations belong in the personal space")
    answer_id = uuid5(NAMESPACE_URL, f"hafa-baby-answer:{user.id}:{generation}:{body.request_id}")
    prior = await db.get(BabyMessage, body.request_id, populate_existing=True)
    conversation, about = None, {}
    if prior:
        # Kept with its own question only, the way an ordinary answer would be. That question can't move elsewhere.
        check_prior(prior, user, generation, question_identity(body), access, readable)
        if answer := await db.get(BabyMessage, answer_id):
            if not readable_context(answer, access, readable):
                raise HTTPException(404, "Conversation context is no longer available")
            return answer.conversation_id
        conversation = await owned(db, BabyConversation, private, generation, prior.conversation_id)
        if not readable_context(conversation, access, readable):
            raise HTTPException(404, "Conversation context is no longer available")
        if (lease := prior.content.get("lease_until")) and lease > now().isoformat():
            raise AnswerInProgress(409, "Another try is answering this question, and will save its own reply")
        prior.content = {**prior.content, "status": "ready", "lease_until": None}
    else:
        if body.conversation_id:
            try:
                conversation = await owned(db, BabyConversation, private, generation, body.conversation_id)
            except HTTPException:
                conversation = None
        # A chat that is full, about something else, or no longer hers to open gets a new one instead.
        asked = conversation and await same_context(db, conversation, body, access)
        if asked is None or not readable_context(conversation, access, readable) or await db.scalar(
                select(func.count()).select_from(BabyMessage).where(BabyMessage.conversation_id == conversation.id)) >= 500:
            conversation, asked = None, body
        # The child and record an ordinary answer could be about. Neither is ever dropped to save the reply elsewhere.
        focus = await settle(db, readable, generation, asked)
        if asked.record_id:
            await asked_record(db, readable, generation, asked, focus, access.enabled)
        if not focus.reply:
            # Marked as an ordinary question is, so its day is never read as another child's.
            about = {CHILD_SCOPE_KEY: focus.marker if focus.scoped else "unscoped"}
    if conversation is None:
        conversation = BabyConversation(
            app_user_id=user.id, space_id=access.member.personal_space_id, generation=generation,
            title=body.message[:100], scope=body.scope, created_at=now(), updated_at=now(),
            record_id=asked.record_id, child_id=asked.child_id,
        )
        db.add(conversation)
        await touch(conversation, access.target)
        await db.flush()
    if not prior:
        prior = BabyMessage(
            id=body.request_id, app_user_id=user.id, space_id=access.member.personal_space_id, generation=generation,
            conversation_id=conversation.id, role="user", created_at=now(),
            content={"hash": question_identity(body), "message": body.message, "attempts": 0, "status": "ready", **about},
        )
        db.add(prior)
    if body.focus_date and asks_v2(body, client, access.member, user):
        # The day she picked, kept where the ordinary path keeps it: only the new Ask reads it.
        prior.content = {**prior.content, "focus_date": body.focus_date.isoformat()}
    if access.enabled and roster:
        # A clarification is based on the family roster, even without reading a log.
        spaces = sorted(set(conversation.context_space_ids or []) | {str(g.id) for g in readable.spaces})
        conversation.context_space_ids = prior.context_space_ids = spaces
    answer = BabyMessage(
        context_space_ids=conversation.context_space_ids or [],
        id=answer_id, app_user_id=user.id, space_id=access.member.personal_space_id, generation=generation,
        conversation_id=conversation.id, role="assistant",
        content={**reply, LABOR_SAFE_HISTORY_KEY: True}, created_at=now(),
    )
    db.add(answer)
    conversation.updated_at = now()
    await touch(prior, access.target)
    await touch(answer, access.target)
    await touch(conversation, access.target)
    await db.commit()
    return conversation.id


async def fixed_reply(body, user, db, generation, access, message, help_kind, *, roster=False, client=None):
    """Say it first. Keeping it in the chat comes second: a reason it can't be saved doesn't stop the reply."""
    reply = {"message": message, "citations": [], "proposal": None, "sources": [], "help": help_kind}
    try:
        conversation_id = await save_fixed_reply(body, user, db, generation, access, reply, roster=roster, client=client)
    except Exception:
        await db.rollback()
        conversation_id = None
    return {"conversation_id": conversation_id, **reply}


class AnswerInProgress(HTTPException):
    """This same question is still being answered, so nothing may be saved as its answer."""


async def answer_chat(body, user, db, generation, client, access, *, retries=2, rich=False, ref_retry=None, calls=(), changes=False):
    """One timing line per question, retries included, around the answer itself. ``calls``: signs an earlier try read."""
    from app.domains.baby.ask_safety import REQUEST_QUESTION, question_safety

    with ask_timing.question():
        facts = (await asyncio.to_thread(question_safety, body.message) if len(body.message) > ASK_SHORT_QUESTION_CHARS
                 else question_safety(body.message))
        token = REQUEST_QUESTION.set(facts)
        try:
            return await _answer_chat(body, user, db, generation, client, access, retries=retries, rich=rich, ref_retry=ref_retry,
                                      calls=calls, changes=changes)
        finally:
            REQUEST_QUESTION.reset(token)


async def _answer_chat(body, user, db, generation, client, access, *, retries=2, rich=False, ref_retry=None, calls=(), changes=False):
    # After sign-in and access, and before anything that could say no: the AI being off, a limit, a budget, consent.
    personal_space_id = access.personal_space_id if access.enabled else None  # Read first: a rollback below expires it.
    names = await child_names(db, access, user.id)
    long = len(body.message) > ASK_SHORT_QUESTION_CHARS
    urgent = await asyncio.to_thread(classify, body.message, names) if long else classify(body.message, names)
    # What this needs said whatever happens next, filled in by the question check and the answer: "call now" signs, and an
    # emergency's whole reply.
    calls, emergency = list(calls), []
    # "Call the doctor" shouldn't be all she gets, so the new Ask answers too. Whatever stops that, she still gets these words.
    if not urgent or (call_first(urgent) and body.ask_v2):
        try:
            return await _model_answer(body, user, db, generation, client, access, names, retries=retries, rich=rich,
                                       ref_retry=ref_retry, urgent=urgent, calls=calls, emergency=emergency, changes=changes)
        except Exception as failure:
            # Another try is answering this, and says "call now" itself. An emergency's words are said now all the same.
            if not (emergency or not isinstance(failure, AnswerInProgress) and (urgent or calls)):
                raise
            await db.rollback()
            try:
                access = await access_for(db, user.id, client=client, space_id=personal_space_id, generation=generation, write=True)
            except Exception:
                await db.rollback()  # Then it's said and not saved.
    if emergency or calls:
        from app.domains.baby.ask_v2 import call_now_only

        reply = emergency[-1] if emergency else call_now_only(calls)
        message, kind = reply["message"], reply["help"]
    else:
        message, kind = urgent.message, urgent.kind
    ask_timing.refused("urgent")
    return await fixed_reply(body, user, db, generation, access, message, kind, client=client)


async def _model_answer(body, user, db, generation, client, access, names, *, retries, rich, ref_retry, calls, emergency, urgent=None,
                        changes=False):
    from app.domains.baby.ask_gate import health_release_allowed

    long = len(body.message) > ASK_SHORT_QUESTION_CHARS
    original_body = body
    fingerprint = question_identity(body)
    answer_id = uuid5(NAMESPACE_URL, f"hafa-baby-answer:{user.id}:{generation}:{body.request_id}")
    access.check_generation(generation)
    member = access.member
    readable, private = chat_scopes(access) if access.enabled else (user.id, user.id)
    if access.enabled and access.target.id != access.personal_space_id:
        raise HTTPException(422, "Ask conversations belong in your personal Baby space")
    if not health_release_allowed(user.id):
        if urgent:
            raise HTTPException(503, "AI is temporarily unavailable")
        from app.domains.baby.ask_safety import CHECK_FAILED
        ask_timing.refused("unavailable")
        return {"conversation_id": None, "message": cant_answer(CHECK_FAILED), "citations": [],
                "proposal": None, "sources": [], "help": CANT_ANSWER}
    use_v2 = asks_v2(body, client, member, user)
    ask_timing.set_path("v2" if use_v2 else "v1")
    prior = await db.get(BabyMessage, body.request_id, populate_existing=True)
    if prior:
        check_prior(prior, user, generation, fingerprint, access, readable)
        answer = await db.get(BabyMessage, answer_id)
        # Intended order: a retry of an answered question replays the saved answer before the consent and
        # provider gates below. Nothing new reaches a model, and the reply that already published comes back.
        if answer:
            if not readable_context(answer, access, readable):
                raise HTTPException(404, "Conversation context is no longer available")
            ask_timing.replayed()
            return {
                "conversation_id": answer.conversation_id, **public_answer_content(answer.content, rich=rich, changes=changes),
                "citations": citations_for(
                    answer.content.get("citations", []), legacy=legacy_client(client)
                ),
                "message": clean_assistant_message(answer.content.get("message", "")),
            }
        lease = prior.content.get("lease_until")
        if lease and lease > now().isoformat():
            raise AnswerInProgress(
                409, "This answer is still processing; reopen the conversation shortly"
            )
    if urgent and not use_v2:
        raise HTTPException(403, "AI processing permission changed")  # Old Ask sends the fixed words alone.
    tracked = {"records": {}, "children": {}} if access.enabled or use_v2 else None
    if not member.profile.get("ai_consent"):
        raise HTTPException(403, "Enable AI processing in settings before asking a question")
    provider = BabyProvider()
    if not provider.enabled:
        raise HTTPException(
            503, "AI is temporarily unavailable; your library and journal remain available"
        )
    # Which child, settled here: before history, records or the question reach a model.
    child_focus = await settle(db, readable, generation, await asked_child(db, body, private, generation, access))
    if prior:
        if prior.content.get("attempts", 0) >= 3:
            raise HTTPException(429, "This question reached its retry limit; please ask again")
        conversation = await owned(db, BabyConversation, private, generation, prior.conversation_id)
    else:
        count = await db.scalar(
            select(func.count())
            .select_from(BabyMessage)
            .where(
                BabyMessage.app_user_id == user.id,
                BabyMessage.role == "user",
                BabyMessage.created_at > now() - timedelta(days=1),
            )
        )
        if count >= 50:
            raise HTTPException(
                429, "Daily question allowance reached; your saved information remains available"
            )
        if body.conversation_id:
            conversation = await owned(
                db, BabyConversation, private, generation, body.conversation_id
            )
            if (matched := await same_context(db, conversation, body, access)) is None:
                raise HTTPException(409, "Conversation context changed; start a new conversation")
            body = matched
        else:
            if body.child_id:
                await owned(db, BabyChild, readable, generation, body.child_id)
            conversation = BabyConversation(
                app_user_id=user.id,
                space_id=member.personal_space_id,
                generation=generation,
                title=body.message[:100],
                scope=body.scope,
                record_id=body.record_id,
                child_id=body.child_id,
                created_at=now(),
                updated_at=now(),
            )
            db.add(conversation)
            await touch(conversation, access.target)
            await db.flush()
        prior = BabyMessage(
            id=body.request_id,
            app_user_id=user.id,
            space_id=member.personal_space_id,
            generation=generation,
            conversation_id=conversation.id,
            role="user",
            content={"hash": fingerprint, "message": body.message, "attempts": 0},
            created_at=now(),
        )
        db.add(prior)
        await touch(prior, access.target)
    if body.child_id == conversation.child_id and await conversation_child(db, conversation, access) is None:
        body = body.model_copy(update={"child_id": None})
    if not readable_context(conversation, access, readable):
        raise HTTPException(404, "Conversation context is no longer available")
    active = await db.scalar(
        select(func.count())
        .select_from(BabyMessage)
        .where(
            BabyMessage.app_user_id == user.id,
            BabyMessage.generation == generation,
            BabyMessage.role == "user",
            BabyMessage.id != body.request_id,
            BabyMessage.content["status"].astext == "processing",
            BabyMessage.content["lease_until"].astext > now().isoformat(),
        )
    )
    if active:
        raise HTTPException(409, "Another answer is processing; let it finish before asking again")
    count = await db.scalar(
        select(func.count())
        .select_from(BabyMessage)
        .where(
            BabyMessage.app_user_id == user.id,
            BabyMessage.generation == generation,
            BabyMessage.conversation_id == conversation.id,
        )
    )
    if count >= 500:
        raise HTTPException(422, "This conversation is full; start a new conversation")
    if child_focus.reply and (urgent or calls):
        raise HTTPException(422, "Choose a child")  # "Call the doctor" comes before "Which child?".
    if child_focus.reply:
        # Clarification still belongs to a conversation. Check ownership, replay
        # identity and access above before storing the local reply on this turn.
        await db.flush()
        ask_timing.refused("choose_child")
        return await fixed_reply(original_body, user, db, generation, access, child_focus.reply, None, roster=True,
                                 client=client)
    zone = parent_zone(member.profile.get("timezone"))
    # Older unscoped replies could quote unassigned care. Only replay family answers with verified provenance.
    scope_marker = child_focus.marker if child_focus.scoped else "unscoped"
    if body.conversation_id and not body.child_id and not child_focus.source_id:
        # A deletion can clear the conversation link itself. Never silently
        # transfer that conversation to the remaining sibling.
        previous = await db.scalar(select(BabyMessage.content[CHILD_SCOPE_KEY].astext).where(
            BabyMessage.conversation_id == conversation.id, BabyMessage.role == "assistant",
            BabyMessage.content[CHILD_SCOPE_KEY].astext.is_not(None),
        ).order_by(BabyMessage.created_at.desc()).limit(1))
        if conversation.child_id or (previous and previous != scope_marker):
            child_focus = Focus(None, True, personal_space=access.personal_space_id)
            scope_marker = child_focus.marker
    # The request ID survives automatic and client retries. A different sole
    # child must never inherit the earlier question, even on a brand-new chat.
    history_marker = scope_marker if access.enabled or child_focus.scoped else None
    if prior.content.get(CHILD_SCOPE_KEY, scope_marker) != scope_marker:
        raise HTTPException(409, "The child changed. Choose a child and ask again.")
    if child_focus.scoped and tracked is None:
        tracked = {"records": {}, "children": {}}
    history_rows = list(
        await db.scalars(
            select(BabyMessage)
            .where(
                BabyMessage.app_user_id == user.id,
                BabyMessage.generation == generation,
                BabyMessage.conversation_id == conversation.id,
                # The current question has no answer yet. Keep all six completed pairs in the window.
                BabyMessage.id != body.request_id,
            )
            .order_by(BabyMessage.created_at.desc())
            .limit(12)
        )
    )
    direct = use_v2 and ask_direct_on(user.id)
    can_change = changes and direct and ask_changes_on(user.id) and not child_focus.source_id
    safe_rows, dependencies = await scoped_history(
        db, readable, generation, history_rows, history_marker,
        lambda question: uuid5(NAMESPACE_URL, f"hafa-baby-answer:{user.id}:{generation}:{question}"),
        child_focus.child_id, changes=can_change)
    if can_change:
        from app.domains.baby.ask_changes import outcomes
    notes = await outcomes(db, readable, generation, safe_rows) if can_change else None
    history = model_history(safe_rows, question=body.message, notes=notes)
    # A day's chat stays on its day when reopened, whatever the next request remembers.
    focus_day = None
    if use_v2:
        # Also turns history leaves out but that were asked about this same child, such as a fixed reply's.
        # "Which child?" is about nobody yet, so its day carries nowhere.
        kept = {row.id for row in safe_rows}
        focus_day = body.focus_date.isoformat() if body.focus_date else focus_date_of([
            row for row in history_rows
            if row.id in kept or (row.content or {}).get(CHILD_SCOPE_KEY) == scope_marker])
    # The care sent before any tool call is only what this question's own tools could read: "Her first smile?" gets
    # no feeds. The old path has no tools, so it keeps its care, less the logs no child was given in a family.
    from app.domains.baby.ask_tools import about_her_baby, permissions_for

    permissions = await asyncio.to_thread(permissions_for, body.message) if use_v2 and long else None
    care = direct or not use_v2 or bool(focus_day) or "logs" in (allowed := permissions if permissions is not None else permissions_for(body.message))
    if not care and (child_focus.child_id or not child_focus.scoped):
        # Only the names of the children this pack is about: "Why is Rowan so cranky?" is no reason to send Juniper's day.
        about = child_focus.child_id if child_focus.scoped else body.child_id
        about_names = names if not about else list(await db.scalars(
            select(BabyChild.name).where(row_scope(BabyChild, readable, generation), BabyChild.id == about)))
        care = "logs" in about_her_baby(body.message, about_names, allowed, opened=bool(body.record_id))
    pack = await context_pack(db, readable, generation, body, zone, focus=child_focus, care=care, numbers=use_v2,
                              family=access.enabled, **({"tracked": tracked} if tracked is not None else {}))
    pack_child_names = [item["name"] for item in pack["children"] if item.get("name")]
    context, displays, requested_range = [], {}, None
    if use_v2 and body.record_id:
        await asked_record(db, readable, generation, body, child_focus, access.enabled)
    if not use_v2:
        context, displays, requested_range = await retrieve(
            db, readable, generation, body, zone, legacy=legacy_client(client),
            child_names=pack_child_names, focus=child_focus,
            **({"tracked": tracked} if tracked is not None else {})
        )
    if dependencies:
        tracked["records"].update(dependencies)
    epoch, conversation_id = member.consent_epoch, conversation.id
    prior.content = {
        **prior.content,
        CHILD_SCOPE_KEY: scope_marker,
        **({"focus_date": focus_day} if focus_day else {}),
        "status": "processing",
        "attempts": prior.content.get("attempts", 0) + 1,
        # If this run dies, a retry can't wait minutes to say "call now".
        "lease_until": (now() + (timedelta(seconds=2 * CALL_FIRST_SECONDS) if urgent else timedelta(minutes=5 if long else 3))).isoformat(),
    }
    await touch(prior, access.target)
    answer_lease = prior.content["lease_until"]
    personal_space_id = access.personal_space_id
    await db.commit()

    question_access = access_snapshot(access)

    async def checked_access(check):
        fresh = await access_for(check, user.id, client=client,
                                 space_id=personal_space_id if access.enabled else None,
                                 generation=generation)
        current = fresh.member
        if (
            not health_release_allowed(user.id)
            or not current.profile.get("ai_consent")
            or current.consent_epoch != epoch
            or (use_v2 and not ask_v2_allowed(current.profile, user.id))
        ):
            raise HTTPException(403, "AI processing permission changed")
        if access_snapshot(fresh) != question_access:
            raise ContextChanged()
        scope = chat_scopes(fresh)[0] if fresh.enabled else user.id
        if dependencies and await history_versions(check, scope, generation, dependencies.keys(),
                                                     child_focus.child_id) != dependencies:
            raise ContextChanged()
        if child_focus.category_version:
            category = await owned(check, BabyRecord, scope, generation, child_focus.source_id)
            if not allows(child_focus, category) or await category_version(check, scope, generation, category) != child_focus.category_version:
                raise ContextChanged()
        return fresh

    async def gate():
        from app.db.database import AsyncSessionLocal

        async with AsyncSessionLocal() as check:
            await checked_access(check)

    provider.gate = gate
    provider.old_path = not use_v2
    published = None
    ask_timing.model_starting()
    try:
        with ai_request_context(
            request_id=str(body.request_id), user_id=user.id, job_id=None, route="/api/v1/baby/chat"
        ):
            if use_v2:
                from app.domains.baby.ask_direct import EVERY_READ, answer_directly
                from app.domains.baby.ask_tools import AskTools
                from app.domains.baby.ask_v2 import (
                    RefRetry,
                    alongside_question_check,
                    answer_question,
                    call_now_above,
                    check_reply,
                    urgent_reply,
                )

                tools = AskTools(
                    user_id=user.id, client=client, personal_space_id=personal_space_id,
                    family=access.enabled, generation=generation, zone=zone, tracked=tracked,
                    child_id=body.child_id, check=checked_access, provider=provider, question=body.message,
                    focus_id=body.record_id,
                    # Search privacy uses the original scoped turns, even when model history has less room.
                    history=[text for item in reversed(safe_rows) if is_trusted_history_message(item)
                             and (text := (item.content or {}).get("message", "")) != body.message],
                    child_names=pack_child_names, focus=child_focus, permissions=EVERY_READ if direct else permissions,
                    layout_names=names, every_read=direct,
                )
                tools.can_change = can_change
                focus = {"kind": "entry", "record_id": str(body.record_id)} if body.record_id else (
                    {"kind": "day", "date": focus_day} if focus_day else None
                )
                if focus:  # What she opened is read first; the journal only if that doesn't answer it.
                    tools.forced_tools = [name for name in tools.forced_tools if name != "journal"]
                tools.forced_tools[:0] = [{"entry": "open_entry", "day": "day_log"}[focus["kind"]]] if focus else []
                if focus and focus["kind"] == "day":
                    tools.permissions.add("logs")

                found = urgent and next(tier for tier in ANSWERED_TIERS if MESSAGES[tier] == urgent.message)
                if direct:
                    # Signs that need a call: an answer says so itself, and one that can't come in time gives way to the app's words.
                    async with asyncio.timeout(CALL_FIRST_SECONDS if urgent or calls else None):
                        published = await answer_directly(
                            provider, tools=tools, message=body.message, history=history, context_pack=pack, focus=focus,
                            now_local=now().astimezone(zone).isoformat(timespec="minutes"), rich=rich,
                        )
                    # Said even if saving the answer now fails.
                    if published["help"] == HARM:
                        emergency.append({"message": MESSAGES[HARM], "help": HARM})
                    elif published["help"]:
                        calls.extend(tier for tier in (found, published["help"]) if tier)
                    elif calls:  # An earlier try of this question found one, and then her library changed.
                        published = call_now_above(published, set(calls))
                    result = AnswerOutput(message=published["message"][:12_000])
                    context, displays = list(tools.citable.values()), tools.displays
                else:
                    async def check():
                        with ask_timing.phase("question_check"):
                            reply = await urgent_reply(provider, body.message, calls=calls, found=found)
                        if calls:  # "Call the doctor" can't wait on a slow answer.
                            limit.reschedule(asyncio.get_running_loop().time() + CALL_FIRST_SECONDS)
                        return reply

                    # Keep the correction limit if this request restarts on a new library snapshot.
                    ref_retry = ref_retry if ref_retry is not None else RefRetry()
                    async with asyncio.timeout(None) as limit:
                        # The question check runs beside the first round, which uses nothing it got back until the check passes.
                        published, draft = await alongside_question_check(check, lambda checked: answer_question(
                            provider, tools=tools, message=body.message, history=history,
                            now_local=now().astimezone(zone).isoformat(timespec="minutes"),
                            context_pack=pack, focus=focus, checked=checked, rich=rich, ref_retry=ref_retry,
                        ))
                        if draft:
                            with ask_timing.phase("answer_check"):
                                published = await check_reply(provider, body.message, draft, calls=calls)
                    if not draft or published.get("fixed_tier"):
                        emergency.append(published)
                    if draft:
                        result = draft.result
                        context, displays = list(tools.citable.values()), tools.displays
                        ask_timing.published_outcome(published, result)
                    else:
                        ask_timing.refused("question_check")
                        result, context, displays = AnswerOutput(message=published["message"]), [], {}
            else:
                from app.domains.baby import ask_v2

                # Word lists can't catch every way of saying it, so the old path gets the question check too.
                # It stays before the answer here: the old path's one call carries her retrieved records, which
                # must not leave if access changes during the check. The new path's first round, sent before the
                # verdict, carries the question, recent_conversation and context_pack: the child profile fields and,
                # for a care or day question, last_feed and today_totals from her care logs; and focus, which is only the
                # opened entry's random ID or the opened day's date, none of its content. It carries no records a tool
                # fetches: tools wait for the check.
                with ask_timing.phase("question_check"):
                    published = await ask_v2.old_path_reply(provider, body.message)
                if published:
                    ask_timing.refused("question_check")
                    result, context, displays = AnswerOutput(message=published["message"]), [], {}
                else:
                    with ask_timing.model_round():
                        async with asyncio.timeout(LONG_QUESTION_SECONDS if long else None):
                            result = await provider.answer(
                                message=body.message,
                                context=context,
                                history=history,
                                now_local=now().astimezone(zone).isoformat(timespec="minutes"),
                                context_pack=pack,
                                requested_range=requested_range,
                            )
                    with ask_timing.phase("answer_check"):
                        published = await ask_v2.checked_old_answer_reply(
                            provider, body.message, result, child_names=pack_child_names
                        )
                    ask_timing.published_outcome(published, result)
        ask_timing.begin("publish")
        allowed = {item["id"]: item for item in context}
        if published:
            result = result.model_copy(update={"citation_ids": published["citation_ids"], "proposal": published["proposal"]})
        if any(identifier not in allowed for identifier in result.citation_ids):
            raise ValueError("Unsupported citation")
        citations = [
            {
                "id": identifier,
                "title": allowed[identifier]["title"],
                "excerpt": displays[identifier],
                "kind": allowed[identifier]["kind"],
            }
            # Every one was checked above; a long list is only cut for showing.
            for identifier in list(dict.fromkeys(result.citation_ids))[:MAX_CITATIONS]
        ]
        proposal = offered_proposal(result.proposal, as_written=direct) if use_v2 else legacy_proposal(result.proposal)
        payload = {
            "message": clean_assistant_message(result.message) if use_v2 else settled_links(result.message, ()),
            "citations": citations,
            "proposal": proposal,
        }
        if published:
            message = clean_assistant_message(published["message"]) if use_v2 else settled_links(published["message"], ())
            payload.update(message=message, sources=published["sources"], help=published["help"])
            payload.update({key: published[key] for key in ("rich_message", "markdown", "changes") if key in published})
        access = await access_for(db, user.id, client=client,
                                  space_id=personal_space_id if access.enabled else None,
                                  generation=generation, write=True)
        current = access.member
        readable, private = chat_scopes(access) if access.enabled else (user.id, user.id)
        if not health_release_allowed(user.id) or current.consent_epoch != epoch or not current.profile.get("ai_consent"):
            raise HTTPException(
                403, "AI processing permission changed; this response was discarded"
            )
        if use_v2 and not ask_v2_allowed(current.profile, user.id):
            raise HTTPException(
                403, "AI processing permission changed; this response was discarded"
            )
        if tracked is not None:
            await verify_context(db, access, tracked, generation=generation, child_id=child_focus.child_id)
        # Legacy completion retains its existing citation revision check.
        for citation in citations if not access.enabled else []:
            current_record = await owned(db, BabyRecord, user.id, generation, UUID(citation["id"]))
            if current_record.revision != allowed[citation["id"]]["revision"]:
                raise HTTPException(
                    409,
                    "Your saved information changed while AI answered; ask again to use the current version",
                )
        conversation = await owned(db, BabyConversation, private, generation, conversation_id)
        prior = await owned(db, BabyMessage, private, generation, body.request_id)
        if access.enabled and prior.content.get("lease_until") != answer_lease:
            raise AnswerInProgress(409, "This answer lease changed; the response was discarded")
        prior.content = {**prior.content, "status": "ready", "lease_until": None}
        await touch(prior, access.target)
        if access.enabled:
            used = {str(value[0]) for snapshots in tracked.values() for value in snapshots.values()}
            used.update(conversation.context_space_ids or [])
            conversation.context_space_ids = sorted(used)
            prior.context_space_ids = sorted(used)
        answer = BabyMessage(
            id=answer_id,
            app_user_id=user.id,
            space_id=current.personal_space_id,
            generation=generation,
            conversation_id=conversation_id,
            role="assistant",
            content={**payload, LABOR_SAFE_HISTORY_KEY: True, **history_provenance(history_marker, tracked)},
            context_space_ids=conversation.context_space_ids if access.enabled else [],
            created_at=now(),
        )
        db.add(answer)
        if access.enabled:
            conversation.child_id = await conversation_child(db, conversation, access)
        conversation.updated_at = now()
        await touch(prior, access.target)
        await touch(answer, access.target)
        await touch(conversation, access.target)
        await db.commit()
        return {"conversation_id": conversation_id, **public_answer_content(payload, rich=rich, changes=changes)}
    except Exception as failure:
        ask_timing.failed(failure)
        await db.rollback()
        try:
            access = await access_for(db, user.id, client=client,
                                      space_id=personal_space_id if access.enabled else None,
                                      generation=generation, write=True)
            current = access.member
            _, private = chat_scopes(access) if access.enabled else (user.id, user.id)
            if current.consent_epoch == epoch:
                prior = await owned(db, BabyMessage, private, generation, body.request_id)
                # A run that outlived its lease must not end a newer run's lease: the next check would start another.
                if prior.content.get("lease_until") == answer_lease:
                    prior.content = {**prior.content, "status": "failed", "lease_until": None}
                    await touch(prior, access.target)
                    await db.commit()
        except HTTPException:
            await db.rollback()
        if isinstance(failure, ContextChanged):
            if retries and not emergency:  # An emergency's reply goes out now, not after another try.
                access = await access_for(db, user.id, client=client, space_id=personal_space_id,
                                          generation=generation, write=True)
                return await answer_chat(original_body, user, db, generation, client, access, retries=retries - 1,
                                         rich=rich, ref_retry=ref_retry, calls=calls, changes=changes)
            raise HTTPException(409, "Your library changed while answering; please retry") from None
        if isinstance(failure, HTTPException):
            raise failure
        if isinstance(failure, BudgetError):
            raise HTTPException(
                failure.status_code,
                {"code": DAILY_LIMIT_CODE, "message": budget_failure_message(failure)}
                if failure.status_code == 429
                else budget_failure_message(failure),
            ) from None
        raise HTTPException(
            503, "AI could not finish. Your question is saved; please retry."
        ) from None
