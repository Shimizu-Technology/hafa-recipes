"""The review's logged-care drafts compared with Ask's plain pipeline."""

from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import CAVEAT
from app.domains.baby.ask_v2 import answer_draft, publish_draft, published_answer
from app.domains.baby.provider import AnswerOutput

FEEDS_TODAY = "What feeds did I log for Juniper today?"
DAY_SUMMARY = "Summarize Juniper's day."
FORMULA_START = "When did Juniper first start using Enfamil?"
FORMULA_SWITCH = "When did Juniper switch from Similac to Enfamil?"
START = "Juniper started using Enfamil on Dec 14."
SWITCH = "Juniper switched from Similac to Enfamil on Dec 14."
AMOUNT = "She had 10 mL at 7:45 PM."


def logged_tools():
    return SimpleNamespace(
        child_names=("Juniper",), focus=SimpleNamespace(child_id="fixture-child"),
        web_sources=[], logged={}, notes={}, research_failed=False,
        citable={
            "fixture-new": {"kind": "feeding", "child_id": "fixture-child", "occurred_at": "2031-12-14T19:45:00-08:00"},
            "fixture-old": {"kind": "feeding", "child_id": "fixture-child", "occurred_at": "2031-12-13T08:15:00-08:00"},
            "fixture-diaper": {"kind": "diaper", "title": "Wet"},
            "fixture-sleep": {"kind": "sleep", "title": "Nap 1h"},
        },
        feeding_details={
            "fixture-new": {"amount": 10, "unit": "ml", "note": "Enfamil"},
            "fixture-old": {"amount": 2, "unit": "oz", "note": "Similac"},
        },
    )


def outcomes(question, draft, *, just_feeds=False):
    tools = logged_tools()
    ids = [key for key, item in tools.citable.items() if not just_feeds or item["kind"] == "feeding"]
    result = AnswerOutput(message=draft, citation_ids=ids)
    baseline = publish_draft(question, result, tools)
    rich = published_answer(question, result, tools, rich=True)
    baseline_ok = bool(baseline["message"] and not baseline.get("replaced") and not baseline.get("unconfirmed"))
    rich_ok = bool(rich["message"] and not rich.get("replaced") and not rich.get("unconfirmed"))
    if rich_ok and "\n" in draft:
        assert rich.get("rich_message") == draft
    return baseline_ok, rich_ok


def with_caveat(text):
    return f"{text}\n\n{CAVEAT}"


def day_draft(bullet):
    return with_caveat(f"Here’s Juniper’s day so far.\n- {bullet}\n- **Diapers**: 1 wet diaper.\n- **Sleep**: 1-hour nap.")


def test_eighteen_day_summaries_keep_the_plain_publication_rate():
    feed_drafts = [
        "Here’s what’s logged for Juniper today.\n- **Feeds**: 10 mL Enfamil bottle at 7:45 PM.\n- **Feeds**: 2 oz Similac bottle at 8:15 AM.",
        "Here’s what’s logged for Juniper today.\n- **Feeds**: Juniper had 10 mL of Enfamil at 7:45 PM.\n- **Feeds**: Juniper had 2 oz of Similac at 8:15 AM.",
        "You logged two formula feeds today.\n- **Feeds**: 4 oz at 8:15 AM.\n- **Feeds**: 3 oz at 11:30 AM.",
        "Here are today’s feeds.\n- **Feeds**: 4 oz at 8:15 AM.\n- **Latest**: 3 oz at 11:30 AM.",
        "Here is what is logged today.\n- **Feeds**: 120 mL at 8:15 AM and 90 mL at 11:30 AM.",
    ]
    day_bullets = [
        "**Feeds**: 4 oz at 8:15 AM.",
        "**Feeds**: Two bottles (120 mL at 8:15 AM).",
        "**Latest**: 120 mL at 7:45 PM.",
        "**Pumping**: 4 oz at 9:00 AM.",
        "**Pumping**: You pumped 4 oz at 9:00 AM.",
        "**Feeds**: Enfamil 10 mL at 7:45 PM.",
        "**Feeds**: You logged a 4 oz bottle at 8:15 AM.",
        "**Feeds**: 120 mL total across 2 bottles.",
        "**Feeds**: 4 oz total.",
        "**Feeds**: 3 feeds (12 oz total).",
        "**Feeds**: 3 bottles, 12 oz total.",
        "**Feeds**: Fed every 3 hours (4 bottles).",
        "**Feeds**: Every 3 hours.",
    ]
    results = [outcomes(FEEDS_TODAY, with_caveat(draft), just_feeds=True) for draft in feed_drafts]
    results.extend(outcomes(DAY_SUMMARY, day_draft(bullet)) for bullet in day_bullets)
    baseline, rich = map(sum, zip(*results, strict=True))
    print(f"Day summaries: plain baseline {baseline}/{len(results)}, rich publication {rich}/{len(results)}")
    assert rich >= baseline >= 16
    assert all(plain == rich for plain, rich in results)


@pytest.mark.parametrize(("question", "draft"), [
    ("Summarize this day.", "Here’s what’s logged for Juniper today.\n"
     "- **Feeds**: 4 oz at 8:15 AM and 3 oz at 11:30 AM (7 oz total).\n"
     "- **Diapers**: 1 wet diaper.\n- **Sleep**: 1 morning nap."),
    ("When were the feeds and diapers?", "Here’s what’s logged for Juniper today.\n"
     "- **Feeds**: 8:15 AM (4 oz) and 11:30 AM (3 oz).\n- **Diapers**: 1 wet diaper."),
    ("How much did I pump today?", "Here’s what’s logged today.\n"
     "- **Pumping**: 4 oz at 9:00 AM.\n- **Pumping**: 3 oz at 1:00 PM."),
])
def test_starter_questions_publish_care_amounts(question, draft):
    assert outcomes(question, with_caveat(draft)) == (True, True)


def test_ten_formula_history_variants_keep_the_plain_publication_rate():
    start_paragraphs = f"{START}\n\n{AMOUNT}"
    switch_paragraphs = f"{SWITCH}\n\n{AMOUNT}"
    layout_cases = [
        (FORMULA_START, f"{START} {AMOUNT}"),
        (FORMULA_START, start_paragraphs),
        (FORMULA_START, with_caveat(start_paragraphs)),
        (FORMULA_START, f"Here’s what’s logged for Juniper.\n\n{start_paragraphs}"),
        (FORMULA_START, f"- {START}\n- {AMOUNT}"),
        (FORMULA_START, f"- **Feeds**: {START}\n- **Latest**: {AMOUNT}"),
        (FORMULA_START, with_caveat(f"Here’s what’s logged.\n- **Feeds**: {START}\n- **Latest**: {AMOUNT}")),
        (FORMULA_SWITCH, switch_paragraphs),
        (FORMULA_SWITCH, with_caveat(switch_paragraphs)),
        (FORMULA_SWITCH, f"- **Feeds**: {SWITCH}\n- **Latest**: {AMOUNT}"),
    ]
    layout_results = [outcomes(question, draft, just_feeds=True) for question, draft in layout_cases]
    prose_results = [
        outcomes(question, f"{START if question == FORMULA_START else SWITCH} {AMOUNT}", just_feeds=True)
        for question, _ in layout_cases
    ]
    baseline, rich = map(sum, zip(*layout_results, strict=True))
    plain_prose, prose = map(sum, zip(*prose_results, strict=True))
    print(f"Formula history: same draft {baseline}/10 plain baseline, {rich}/10 rich publication, prose {plain_prose}/10 and {prose}/10")
    assert rich >= baseline >= 5
    assert all(plain == rich for plain, rich in layout_results)
    assert prose == plain_prose == 10


# Synthetic model drafts. Each row is a distinct summary or how-to.
# The single-line fixtures use a lead and one bullet, separated here by a pipe.
FORMAT_DRAFTS = tuple(line.replace(" | ", "\n- ").replace(r"\n", "\n") for line in r"""
Here is the diaper log. | **Diapers**: Four changes—three wet and one dirty.
Juniper had two naps today. | **Sleep**: The second was shorter — by 20 minutes.
Here is Juniper’s afternoon. | **Latest**: She napped after lunch – the rest of the afternoon is blank.
Here is the week at a glance. | **Sleep**: Naps ranged from 30–55 minutes.
Here is what was logged. | **Growth**: The two entries span 22—23 inches.
The note lists two windows. | **Next**: The earlier one is 9:05–9:25 AM.
You logged two diaper changes: one wet and one dirty. | **Latest**: The last change was at 6:52 PM.
You have an appointment tomorrow. | **Next**: Check-in: 8:15 AM.
You have one item left to pack. | Tip: Put the charger by your keys.
Here’s what the activity note says. | It suggests a simple toy, e.g. a soft ball.
You can keep the reminder short. | Add the title, e.g., Call the clinic.
You saved a recipe note. | It says the oven was set to 350°F.
The home note has a temperature. | **Logged**: The room was 21 °C in the evening.
Here is what the craft post lists. | A 4 × 6 inch print fits the frame.
The maker lists the insert size. | The insert is 5×7 inches.
Here is what you packed. | Two pairs of socks (~4 oz in all).
Your note has an estimate. | **Sleep**: The nap was ~45 minutes.
Here’s how close you are to done. | Your checklist is 75% complete.
Here are Juniper’s entries. | **Latest**: Her note says “very chatty” this morning.
A note describes her first ‘big smile’. | **Logged**: You saved it on Monday.
Here is her latest picture note. | **Logged**: A photo of Juniper’s favorite hat. 📝
Here’s what you logged. | **Sleep**: One afternoon nap. 💤
You saved one bedtime note. 🌙 | **Logged**: It mentions a new board book.
Here is Juniper’s evening. | 🍼 **Feeds**: You logged one bottle.
Both entries were in the afternoon. | **Diapers**: Two changes. This only reflects what’s logged in the app.
Here’s what’s recorded. | **Sleep**: No naps.\n\nThat’s all for the afternoon. This only reflects what's logged in the app.
This is the log for Tuesday. | **Diapers**: One wet change.\n\nThis only reflects what's logged in the app.
Here’s the recap. | **Spit-up**: One note around lunchtime.\n\nThis only reflects what’s logged in the app.
Today’s log covers the morning. | **Pumping:** One session was recorded.
You logged two activities. | **Latest:** You read a board book at 2:05 PM.
The note includes a time and a location. | **Next**: 10:40 AM at the usual clinic.
You logged two short naps. | **Sleep**: The second ended at 13:45.
You have two reminders. | One is for the library, the other is for a call. [S1]
Here’s what the source covers. | It lists three ways to organize notes [S1] [S2].
The packing checklist is saved. | **Logged**: The phone charger and snacks are checked off.
Here is what you can take to the visit. | Bring your written questions and the clinic paperwork.
Start with your saved list. | Sort items into keep, donate, and put away.
The saved note has two ideas. | Keep a pen and notebook near the bag. | Put the bag by the door.
Here is a simple way to capture it. | Add a short title, then write what you observed.
You have one care note from this morning. | **Logged**: You noticed a new sound during play.
Juniper was on the play mat today. | **Latest**: You logged floor play just before noon.
Yesterday’s notes were about packing. | **Next**: Pick up the printed forms on the way.
You can compare the two notes. | Open Tuesday’s note first, then check Friday’s.
A few items are still unchecked. | Start with the car‑seat manual and your charger.
Here’s the play note. | **Logged**: Juniper did peek‑a‑boo after her nap.
You can keep the plan flexible. | Aim for 10–15 minutes to sort out the bag.
You can add a journal note about the visit. | Include the date & the questions you brought.
You can label the photo with one detail. | Try a title like ‘Juniper’s first grin’.
The saved summary is brief. | **Latest**: No changes from the note you wrote on Sunday.
Here is the timing for the errands. | The library stop is 2:30–3:15 PM.
There are two entries with the same title. | **Latest**: The entry timestamp is 9:48 PM.
You have one next step in the note. | **Next**: Bring the folder with the signed forms (if you have it).
The log has four entries. | **Diapers**: Two wet, one dirty, and one marked both.
Here’s the morning recap. | **Sleep**: One nap before the appointment. | **Latest**: You logged a walk afterward.
You can keep a note with the supplies. | List the items by drawer; then add the room name.
Here is the saved plan. | Tip: Use a larger bag if the folder won’t fit.
""".strip().splitlines())


def test_realistic_formatted_drafts_fit_the_build_98_grammar():
    sources = [
        {"ref": "S1", "url": "https://www.cdc.gov/sleep"},
        {"ref": "S2", "url": "https://www.aap.org/sleep"},
    ]
    missing = [draft for draft in FORMAT_DRAFTS if answer_draft(draft, sources)[1] is None]
    assert len(FORMAT_DRAFTS) >= 50
    assert len(missing) / len(FORMAT_DRAFTS) <= 0.05, missing
    tools = logged_tools()
    tools.web_sources = sources
    published = sum(
        "rich_message" in published_answer("What did I save about Juniper?", AnswerOutput(message=draft), tools, rich=True)
        for draft in FORMAT_DRAFTS
    )
    assert published / len(FORMAT_DRAFTS) >= 0.95
