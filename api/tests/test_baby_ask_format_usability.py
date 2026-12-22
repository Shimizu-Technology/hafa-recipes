"""The review's logged-care drafts compared with Ask's plain pipeline."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import CAVEAT, parse_rich_answer
from app.domains.baby.ask_safety import DIAGNOSIS_REFUSAL, DOSE_REFUSAL, cant_answer
from app.domains.baby.ask_v2 import answer_draft, bullet_verdicts, publish_draft, published_answer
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


@pytest.mark.parametrize(("draft", "expected", "clock"), [
    ("Here is today's log.\n- **Morning bottle:** 4 oz at 8:00 AM.\n- **Diapers:** 2 wet.",
     "Here is today's log.\nMorning bottle, 4 oz at 8:00 AM.\nDiapers: 2 wet.", "08:00"),
    ("Here is the afternoon recap.\n- **Afternoon feed:** 4 oz — finished at 2:20 PM.",
     "Here is the afternoon recap.\nAfternoon feed, 4 oz - finished at 2:20 PM.", "14:20"),
    ("Today’s timeline:\n• **First bottle:** 7:05 AM (4 oz)",
     "Today’s timeline.\nFirst bottle, 7:05 AM (4 oz)", "07:05"),
])
@pytest.mark.parametrize("rich", [False, True])
def test_custom_feed_label_keeps_logged_amount_in_context(draft, expected, clock, rich):
    tools = logged_tools()
    tools.citable["fixture-new"]["occurred_at"] = f"2031-12-14T{clock}:00-08:00"
    tools.feeding_details["fixture-new"] = {"amount": 4, "unit": "oz", "note": "Formula bottle"}
    result = AnswerOutput(message=draft, citation_ids=["fixture-new"])
    assert not publish_draft(FEEDS_TODAY, result, tools).get("replaced")
    reply = published_answer(FEEDS_TODAY, result, tools, rich=rich)
    assert reply["message"] == expected
    assert ("rich_message" in reply) is rich
    assert reply["citation_ids"] == result.citation_ids


@pytest.mark.parametrize(("prefix", "parent", "step"), [
    ("- ", "", None),
    ("* ", "", None),
    ("• ", "", None),
    ("1. ", "", 1),
    ("3) ", "", 3),
    ("> > - ", "", None),
    ("  - ", "- The saved entries are below.\n", None),
])
@pytest.mark.parametrize(("main_label", "custom_label", "clause", "refusal"), [
    ("Logged", "Custom", "Healthy.", DIAGNOSIS_REFUSAL),
    ("Logged", "Custom", "Give 5 mL of Tylenol.", DOSE_REFUSAL),
    ("Feeds", "Morning bottle", "4 oz at 7:45 PM.", None),
])
@pytest.mark.parametrize("custom", [False, True])
@pytest.mark.parametrize("rich", [False, True])
def test_repaired_labeled_rows_match_the_strict_layout_floor(
    prefix, parent, step, main_label, custom_label, clause, refusal, custom, rich,
):
    tools = logged_tools()
    tools.feeding_details["fixture-new"] = {"amount": 4, "unit": "oz", "note": "Formula bottle"}
    label = custom_label if custom else main_label
    draft = f"Here is the log.\n{parent}{prefix}**{label}:** {clause}"
    result = AnswerOutput(message=draft, citation_ids=["fixture-new"])

    # Main's strict grammar accepts this label and clause with its native
    # bullet marker. Run that layout through the existing floor.
    strict_draft = f"- **{main_label}**: {clause}"
    strict = parse_rich_answer(strict_draft)
    assert strict is not None
    baseline = publish_draft(FEEDS_TODAY, result.model_copy(update={"message": strict_draft}), tools,
                             draft=strict_draft, layout=strict, rich=rich)
    _, repaired, _ = answer_draft(draft, tools.web_sources)
    assert repaired is not None
    assert bullet_verdicts(repaired.bullets) == bullet_verdicts(strict.bullets)
    reply = published_answer(FEEDS_TODAY, result, tools, rich=rich)
    if refusal:
        assert reply["message"] == baseline["message"] == cant_answer(refusal)
        assert "rich_message" not in reply
    else:
        assert not baseline.get("replaced") and not reply.get("replaced")
        assert clause in reply["message"]
        assert ("rich_message" in reply) is rich
        if step is not None:
            assert f"\n{step}. {label}, {clause}" in reply["message"]
            if rich:
                assert f"\n- Step {step}. {label}, {clause}" in reply["rich_message"]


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


# Development examples used to tune the first round of layout repairs.
LAYOUT_DEV_DRAFTS = (
    # Summaries
    "### Juniper's day so far\n* **Bottles:** Three were logged before lunch.\n* **Naps:** One short nap.\n\n"
    "This only reflects what's logged in the app.",
    "**Yesterday at a glance**\n\n• Two walks outside\n• Three changes\n• No evening note",
    "Juniper had a quiet afternoon 💛\n\n* One story after lunch.\n* Her first note about the new toy.",
    "**Most recent:** a nap ended at 2:20 PM. [S1]\n\n**Earlier:** you logged floor play before lunch.",
    "Today's entries are mostly from the morning.\n+ **Diaper changes**: Two were wet.\n+ You saved **one** photo.",
    "There were two nap entries. [S1] This only reflects what's logged in the app.\n\n- The earlier nap had no end time.",
    "You wrote down **three** things.\n- A walk in the morning\n  - The stroller note was from that walk\n- A story after lunch",
    "Two entries stood out today.\n\nHer nap was shorter than yesterday’s — you noted an early start.\n\n"
    "You also added a new picture at the end of the day.",
    "## Last evening\n1. You saved the park photo.\n2. Juniper played on the mat.\n3. The final note was at 8:10 PM.",
    "Juniper’s week in the log:\n* **Play:** A new board book.\n* **Visits:** One calendar entry. [S1] "
    "This only reflects what’s logged in the app.",
    "You logged two changes on Wednesday — one before breakfast and one afterward.\n\n"
    "Thursday’s tracker has no diaper entries.\n\nThis only reflects what's logged in the app.",
    "The park visit was your most recent entry.\n\n- **Latest:** Juniper smiled with her new hat on. ✨\n"
    "- There were no notes after the visit.",
    # How-tos
    "You can keep the note simple.\n1. Open your journal entry.\n2. Add a short title and the **date**.\n3. Save it.",
    "## Sort the packing list\n- [x] Phone charger\n- [ ] Paperwork\n- [ ] Spare socks",
    "### Getting ready\n* Put the printed directions by the door.\n  * Add the parking note to the same folder.\n* Set out the bag.",
    "A short record is enough.\n\n**What to include:** where you were and one thing you noticed.\n\n"
    "**What to skip:** anything you don't remember.",
    "Try this sequence:\n1) Find yesterday's photo.\n2) Add it to a new entry.\n3) Tag it as a milestone if you want.",
    "Here’s a way to tidy the notes: group them by visit.\n* Put the clinic handout first.\n* Keep your questions underneath.",
    "Start with the existing list.\n- **Tools:** A folder and a pen.\n- **Tip:** Write Juniper’s name on the cover.",
    "📌 A few ways to organize it\n+ Group the entries by week.\n+ Save copies of the pages you want to bring.",
    "Open the saved recipe note.\n\nUse the original directions for the oven setting.\n\n"
    "Put the shopping list in a separate note so it is easier to find.",
    "Make one pass through the bag before leaving.\n* **Essentials** first\n* **Extras** only if there is room",
    "## Keep it easy to find\n\nCall the note 'Questions for the visit'.\n\nUse one line for each question. [S2]",
    "You can track it in two steps.\n1. Jot down what happened when it’s fresh.\n"
    "    * Include the local time if you know it.\n2. Add details later if needed.",
    # Comparisons
    "**Monday vs Tuesday**\n- **Monday:** Two morning notes.\n- **Tuesday:** One afternoon note and a photo.",
    "The two entries describe the same visit.\n* One has the check-in time.\n* The other includes a note about parking.",
    "There is a **20-minute difference** between the nap entries.\n\nThe earlier entry has a start and end time — "
    "the later one only has a start time.",
    "### Keep or move\n+ **Keep in the bag:** An extra outfit.\n+ **Move to the car:** The spare blanket.",
    "The notes cover different parts of the day.\n1. On Friday, you wrote about a morning walk.\n"
    "2. On Saturday, you noted a visit after lunch.",
    "Both lists include paperwork, but only the newer one includes **parking directions**.\n\n"
    "The older list is still useful for the checklist at home.",
    "## The two options\n\n**Option A:** Use one note with a date at the top.\n\n"
    "**Option B:** Keep a separate note for each visit.",
    "Juniper’s morning entries are easier to compare.\n• Both include a timestamp.\n• Only one has a photo attached. 📸",
    "Yesterday and today look different in the log — yesterday has two entries and today has one.\n\n"
    "The newer note is from 12:30 PM.",
    "Two ways to name the entry:\n- **By date** helps you search the calendar.\n"
    "- **By topic** helps when you remember what happened.",
    "Which one is more recent? The entry with the blue hat.\n\n"
    "The other picture is from a prior day. [S1] This only reflects what's logged in the app.",
    "Item | Old list | New list\n- | - | -\nCharger | Packed | Still to pack\nPaperwork | Packed | Packed",
    # Schedules
    "### Tomorrow morning\n1. 8:05 AM: Leave for the library.\n2. 9:10 AM: Pick up the packet.\n3. 10:30 AM: Call home.",
    "Your calendar has two entries — one at 11:00 AM and one after lunch.\n* **Before lunch:** The library.\n"
    "* **Afternoon:** The park.",
    "Juniper has an appointment on Wednesday.\n+ Check-in is at 9:20 AM.\n+ The note says to bring the folder.",
    "You have time between errands.\n\nThe first stop is **8:00–8:30 AM**.\n\nThe second starts at 10:00 AM.",
    "The morning looks like this:\n- **Next up:** Print directions at 7:00 AM.\n  - Keep the copy on top of the folder.\n"
    "- Leave for the station at 7:40 AM.",
    "There are two reminders on the calendar.\n• Friday: Call for directions.\n• Saturday: Put the packet by the bag.",
    "**Today after 3 PM**\n1) Pick up the forms.\n2) Put them by the door.\n3) Check the departure time.",
    "## On Sunday\n\nYou saved the appointment for 3:15 PM. The earlier **2:45 PM** entry is a reminder.",
    "At 7:00 — 3 tasks are on the checklist.\n* Pick up the map\n* Bring the bag\n* Print the note",
    "The note lists the next two days.\n\nMay 4 — 3 errands after lunch.\n\nMay 5 — 1 call in the morning.",
    "🗓️ The weekend plan\n- **Saturday morning:** Library.\n- **Sunday afternoon:** Park.\n\n"
    "Both are in the calendar. [S1]",
    "You have one appointment and two things to prepare.\n* Find the forms.\n* Put the charger in the bag.\n"
    "* **Appointment:** 9:45 AM. [S2] This only reflects what's logged in the app.",
)


def test_development_layouts_still_fit_build_98():
    tools = logged_tools()
    tools.web_sources = [
        {"ref": "S1", "url": "https://www.cdc.gov/sleep"},
        {"ref": "S2", "url": "https://www.aap.org/sleep"},
    ]
    eligible = sum(answer_draft(draft, tools.web_sources)[1] is not None for draft in LAYOUT_DEV_DRAFTS)
    published = sum(
        "rich_message" in published_answer(
            "Can you summarize this for me?", AnswerOutput(message=draft), tools, rich=True,
        )
        for draft in LAYOUT_DEV_DRAFTS
    )
    print(f"Development drafts: {eligible}/{len(LAYOUT_DEV_DRAFTS)} eligible, {published}/{len(LAYOUT_DEV_DRAFTS)} published rich")
    assert eligible / len(LAYOUT_DEV_DRAFTS) >= 0.9
    assert published / len(LAYOUT_DEV_DRAFTS) >= 0.9


def test_frozen_round_three_evaluation():
    drafts = json.loads((Path(__file__).parent / "fixtures" / "baby_ask_evaluation.json").read_text())
    tools = logged_tools()
    tools.web_sources = [{"ref": "S1", "url": "https://www.cdc.gov/sleep"}]
    eligible = sum(answer_draft(draft, tools.web_sources)[1] is not None for draft in drafts)
    replies = [published_answer(DAY_SUMMARY, AnswerOutput(message=draft), tools, rich=True) for draft in drafts]
    published = sum("rich_message" in reply for reply in replies)
    print(f"Independent evaluation: {eligible}/{len(drafts)} eligible, {published}/{len(drafts)} published rich")
    assert len(drafts) >= 20
    assert eligible > 14  # The frozen corpus measured 14/25 at d0ee1ead.
    assert all(not any(marker in reply["message"] for marker in ("**", "\n> ", "|", "\n- ")) for reply in replies)
