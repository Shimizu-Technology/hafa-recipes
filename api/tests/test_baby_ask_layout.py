"""Ask answers reach a phone as a lead and separate lines, whatever the model wrote (the build 100 reports).

A day the model names is the app's lead, the app's own lines, the rest of the model's answer as bullets, then the caveat.
"""

import json
import math
import os
import re
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domains.baby import ask_layout, ask_safety, ask_tools
from app.domains.baby.ask_format import CAVEAT, parse_rich_answer
from app.domains.baby.ask_safety import DIAGNOSIS_REFUSAL, DOSE_REFUSAL, cant_answer
from app.domains.baby.ask_v2 import (
    ANSWER_SCHEMA,
    BASE_INSTRUCTIONS,
    RICH_INSTRUCTIONS,
    bullet_verdicts,
    prepare_reply,
    publish_draft,
)
from app.domains.baby.provider import AnswerOutput

REPLIES = Path(__file__).resolve().parents[2] / "baby-mobile/lib/ask-layout-replies.json"
TODAY, YESTERDAY = date(2031, 3, 4), date(2031, 3, 3)
EVERY_KIND = {"feeding", "diaper", "sleep", "spit_up"}
SOURCES = [
    {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Safe sleep", "domain": "www.cdc.gov"},
    {"ref": "S2", "url": "https://www.healthychildren.org/fever", "title": "Fever", "domain": "www.healthychildren.org"},
]
YESTERDAY_ASKED = "How was she yesterday? What was going on?"
GOING_ON = "What's going on with Juniper"
# The two build 100 reports, as the model wrote them.
REPORTED_YESTERDAY = (
    "Yesterday, March 3, Juniper had 8 formula bottles totaling 215 milliliters. Five diapers were logged, including 3 "
    "pee and 3 poo. One spit-up was logged, and no sleep was logged.\n\n" + CAVEAT
)
REPORTED_TODAY = (
    "Today's app log shows Juniper had 5 feeds, 3 bottles totaling 140 milliliters and 2 breastfeeds totaling 11.8 "
    "minutes. Her latest feed was at 11:43 AM, on the right breast for 0.75 minutes. One diaper was logged, with both "
    "pee and poo; no sleep was logged today. These are just the entries in the app, so they may not tell the whole "
    "story. If you mean she seems unwell, or something feels off, contact Dr. Rivera's office."
)


def feeding(count=0, *, bottles=0, ml=0, oz=0, breast=0, minutes=0, formula=0, breast_milk=0, unended=0):
    return {"count": count, "bottle_count": bottles, "bottle_ml": ml, "bottle_oz": oz, "breast_count": breast,
            "breast_minutes": minutes, "formula_count": formula, "breast_milk_count": breast_milk,
            "other_count": count - bottles - breast, "unknown_end_feeds": unended}


def totals(feeds=None, diapers=(0, 0, 0, 0), sleep=(0, 0, 0), spit_ups=None):
    count, pee, poo, dry = diapers
    return {
        "feeding": feeds or feeding(),
        "diapers": {"count": count, "pee": pee, "poo": poo, "dry": dry},
        "sleep": {"total_minutes": sleep[0], "longest_minutes": sleep[1], "sleeps": sleep[2]},
        "spit_ups": spit_ups or {"count": 0, "vomits": 0, "most": 0, "flagged": 0},
        "complete": True,
    }


def tools_for(*names, sources=()):
    return SimpleNamespace(child_names=names or ("Juniper",), layout_names=names or ("Juniper",),
                           focus=SimpleNamespace(child_id=None), web_sources=list(sources),
                           logged={}, notes={}, research_failed=False, citable={}, feeding_details={})


def read_day(tools, day_totals, *, on=YESTERDAY, child="juniper", name="Juniper", kinds=EVERY_KIND, sleeping=(), latest=None):
    ask_layout.remember_day(tools, child=child, name=name, day=on, today=TODAY, totals=day_totals,
                            sleeping=list(sleeping), kinds=kinds, latest=latest)
    return tools


def with_today(tools, day_totals, *, name="Juniper", last_feed=None, sleeping=(), kinds=EVERY_KIND):
    """Today as the server reads it when the model names today (AskTools.read_named_today, the same as day_log)."""
    return read_day(tools, day_totals, on=TODAY, name=name, latest=last_feed, sleeping=sleeping, kinds=kinds)


def yesterday_tools(name="Juniper", *siblings):
    return read_day(tools_for(name, *siblings), totals(feeding(8, bottles=8, ml=215, formula=8), (5, 3, 3, 0),
                                                       spit_ups={"count": 1, "vomits": 0, "most": 0, "flagged": 0}), name=name)


def today_tools():
    return with_today(tools_for(), totals(feeding(5, bottles=3, ml=140, breast=2, minutes=11.8), (1, 1, 1, 0)),
                      last_feed={"at": "2031-03-04T11:43:00+10:00", "method": "breast", "side": "right",
                                 "duration_minutes": 0.75})


def answer(question, draft, tools, summary_day=None, *, rich=True, **fields):
    output = AnswerOutput(message=draft, summary_day=summary_day, **fields)
    reply = prepare_reply(question, output, tools, rich=rich)
    assert_the_published_words_pass(question, reply.published, tools)
    return reply


def assert_the_published_words_pass(question, published, tools):
    """Gemini 2: every word published, the app's lead included, passes the checks again in both message and
    rich_message. Only the app's own lines are left out of them."""
    if published.get("replaced"):
        return
    lines = {row for read in getattr(tools, "days", ()) for label, line in ask_layout.day_lines(read)
             for row in (f"- **{label}**: {line}", f"{label}: {line}")}
    for text in filter(None, (published["message"], published.get("rich_message"))):
        words = "\n".join(row for row in text.split("\n") if row not in lines)
        assert ask_safety.unsafe_output(question, words, child_names=tuple(tools.child_names)) is None, words
        bullets = [(label[1] if (label := ask_layout.LABEL_MARKUP.match(row[2:])) else None,
                    row[2 + (label.end() if label else 0):]) for row in words.split("\n") if row.startswith("- ")]
        assert not bullet_verdicts(bullets), words


# An independent count, so the layout isn't judged by its own sentence splitter.
SENTENCE_END = re.compile(r"(?<!\bDr)(?<!\bMs)(?<!\bMr)[.!?](?:\s*\[S[0-9]+\])*(?=\s+[A-Z0-9\"“]|\s*$)")


def blocks(text):
    """What the reader sees as separate pieces: the app and old clients both show each row on its own line."""
    return [row for row in text.split("\n") if row]


def assert_laid_out(text):
    pieces = blocks(text)
    assert len(pieces) >= 2, text
    for piece in pieces:
        assert len(SENTENCE_END.findall(piece)) < 3, piece


def shown(reply):
    """What a build 100 phone shows: the rich layout if it parses, as ask-answer.tsx does, else the plain words."""
    rich = reply.get("rich_message")
    refs = {source["ref"] for source in reply["sources"]}
    if rich:
        assert parse_rich_answer(rich, refs), rich
        assert parse_rich_answer(rich, refs).plain == reply["message"]
    return rich or reply["message"]


def test_reported_yesterday_lists_the_apps_own_totals():
    reply = answer(YESTERDAY_ASKED, REPORTED_YESTERDAY, yesterday_tools(), "2031-03-03")
    assert reply.published["rich_message"] == (
        "Here's how Juniper's day went yesterday, March 3.\n\n"
        "- **Feeds**: 8 formula bottles, 215 mL in all.\n"
        "- **Diapers**: 5 changes, 3 pee and 3 poo.\n"
        "- **Spit-up**: 1 spit-up.\n"
        "- **Sleep**: Nothing logged.\n\n" + CAVEAT  # "Five diapers", "One spit-up": counts in words are read too.
    )
    assert reply.published["message"] == parse_rich_answer(reply.published["rich_message"]).plain
    # The model check reads all of it: the app's lines and every word the model wrote.
    assert "Feeds: 8 formula bottles, 215 mL in all." in reply.check_text
    assert "8 formula bottles totaling 215 milliliters" in reply.check_text


def test_reported_today_lists_the_day_so_far_and_keeps_the_models_next_step():
    reply = answer(GOING_ON, REPORTED_TODAY, today_tools(), "2031-03-04")
    assert reply.published["rich_message"] == (
        "Here's Juniper's day so far today.\n\n"
        "- **Feeds**: 5 feeds, 140 mL in 3 bottles and about 12 minutes nursing in 2 breastfeeds.\n"
        "- **Diapers**: 1 change, pee and poo.\n"
        "- **Sleep**: Nothing logged.\n"
        "- **Latest**: Right breast for under 1 minute at 11:43 AM.\n"
        "- These are just the entries in the app, so they may not tell the whole story.\n"
        "- If you mean she seems unwell, or something feels off, contact Dr. Rivera's office.\n\n" + CAVEAT
    )


@pytest.mark.parametrize(("question", "draft", "tools"), [
    (YESTERDAY_ASKED, REPORTED_YESTERDAY, yesterday_tools), (GOING_ON, REPORTED_TODAY, today_tools),
])
def test_reported_paragraphs_are_laid_out_even_without_the_field(question, draft, tools):
    # A model that doesn't name the day, or an older prompt: the same words, a lead and short paragraphs.
    reply = answer(question, draft, tools())
    assert_laid_out(shown(reply.published))
    words = reply.published["message"].split()
    assert "0.75" not in words and "11.8" not in words and "milliliters" not in words
    assert reply.published["message"].split()[:4] == draft.split()[:4]


def test_old_clients_get_the_same_words_with_line_breaks():
    for question, draft, tools, day in ((YESTERDAY_ASKED, REPORTED_YESTERDAY, yesterday_tools, "2031-03-03"),
                                        (GOING_ON, REPORTED_TODAY, today_tools, "2031-03-04")):
        rich, plain = answer(question, draft, tools(), day), answer(question, draft, tools(), day, rich=False)
        assert plain.published["message"] == rich.published["message"]
        assert "rich_message" not in plain.published
        assert_laid_out(plain.published["message"])


# Drafts in the styles models write. (name, question, draft, summary_day, tools)
def mixed_tools():
    return read_day(tools_for(), totals(feeding(7, bottles=3, ml=180, breast=4, minutes=52.4, breast_milk=3), (6, 5, 2, 0),
                                        sleep=(612.5, 185, 5)))


def twins_tools():
    tools = tools_for("Juniper", "Rowan")
    read_day(tools, totals(feeding(6, bottles=6, oz=18), (6, 6, 1, 0)), child="juniper")
    return read_day(tools, totals(feeding(5, bottles=5, oz=15), (5, 4, 2, 0)), child="rowan", name="Rowan")


DRAFTS = [
    ("one_paragraph", "How was Juniper's day yesterday?",
     "Juniper had a full day yesterday. She had 7 feeds, with 3 bottles of breast milk totaling 180 mL and 4 nursing "
     "sessions adding up to 52.4 minutes. There were 6 diaper changes, 5 wet and 2 dirty. She slept 10.2 hours across 5 "
     "sleeps, with the longest stretch about 3 hours.", None, mixed_tools),
    ("one_paragraph_named", "How was Juniper's day yesterday?",
     "Juniper had a full day yesterday. She had 7 feeds, with 3 bottles of breast milk totaling 180 mL and 4 nursing "
     "sessions adding up to 52.4 minutes. There were 6 diaper changes, 5 wet and 2 dirty. She slept 10.2 hours across 5 "
     "sleeps, with the longest stretch about 3 hours.", "2031-03-03", mixed_tools),
    ("semicolons", "What happened with Juniper yesterday?",
     "Here's yesterday for Juniper; it was a busy one. She had 7 feeds; 3 were bottles and 4 were nursing. Diapers came "
     "to 6; 5 were wet. Sleep added up to about 10 hours over 5 sleeps.", None, mixed_tools),
    ("dashes", "How did yesterday go?",
     "Yesterday looked steady — 7 feeds in all. Bottles came to 180 mL — 3 of them. Nursing was about 52 minutes — 4 "
     "sessions. Diapers — 6 changes, 5 wet.", None, mixed_tools),
    ("dashes_named", "How did yesterday go?",
     "Yesterday looked steady — 7 feeds in all. Bottles came to 180 mL — 3 of them. Nursing was about 52 minutes — 4 "
     "sessions. Diapers — 6 changes, 5 wet.", "2031-03-03", mixed_tools),
    ("headings", "Summarize Juniper's day yesterday.",
     "## Juniper's day\n\n### Feeds\n7 feeds, 180 mL in bottles.\n\n### Diapers\n6 changes, 5 wet.\n\n### Sleep\n"
     "About 10 hours over 5 sleeps.", "2031-03-03", mixed_tools),
    ("numbered", "Summarize Juniper's day yesterday.",
     "Here's Juniper's day:\n1. 7 feeds, 180 mL in 3 bottles\n2. 6 diaper changes, 5 wet\n3. About 10 hours of sleep",
     "2031-03-03", mixed_tools),
    ("emoji", "How was Juniper yesterday?",
     "Juniper had a busy day yesterday 🍼! She had 7 feeds and 6 diapers 💩. She slept about 10 hours 😴. Sweet girl 💛.",
     None, mixed_tools),
    ("emoji_named", "How was Juniper yesterday?",
     "Juniper had a busy day yesterday 🍼! She had 7 feeds and 6 diapers 💩. She slept about 10 hours 😴.",
     "2031-03-03", mixed_tools),
    ("bold_runs", "How was her day yesterday?",
     "**Juniper had a good day.** **Feeds:** 7, including 3 bottles. **Diapers:** 6. **Sleep:** about 10 hours over 5 "
     "sleeps. This only reflects what's logged in the app.", None, mixed_tools),
    ("british", "How was Juniper's day yesterday?",
     "Juniper had 6 bottles yesterday, 540 millilitres in total. She had 6 nappy changes, all wet and one dirty. No sleep "
     "was logged. She seemed settled according to your note.", None,
     lambda: read_day(tools_for(), totals(feeding(6, bottles=6, ml=540, formula=6), (6, 6, 1, 0)), kinds={"feeding", "diaper"})),
    ("british_named", "How was Juniper's day yesterday?",
     "Juniper had 6 bottles yesterday, 540 millilitres in total. She had 6 nappy changes. It was a quiet day "
     "overall.", "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(6, bottles=6, ml=540, formula=6), (6, 6, 1, 0)), kinds={"feeding", "diaper"})),
    ("us_units", "What did Juniper have yesterday?",
     "Juniper had 6 bottles yesterday for 18 ounces total. That's 6 bottles in all by the log. She also had 5 "
     "diapers.", "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(6, bottles=6, oz=18, formula=6), (5, 5, 0, 0)))),
    ("mixed_units", "How was yesterday for Juniper?",
     "Juniper had 4 bottles yesterday. They were logged in ounces and milliliters. She had 4 diapers too.", "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(4, bottles=4, ml=120, oz=6), (4, 4, 1, 0)))),
    ("nothing_logged", "How was Juniper's day yesterday?",
     "Nothing was logged for Juniper yesterday. There are no feeds, diapers or sleep entries for March 3. If you tracked "
     "anything on paper you can add it.", "2031-03-03", lambda: read_day(tools_for(), totals())),
    ("only_feeds", "How did Juniper do yesterday?",
     "Juniper had 9 breastfeeds yesterday. They added up to 2.8 hours of nursing. Nothing else was logged.", "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(9, breast=9, minutes=168.25)), kinds={"feeding"})),
    ("breast_and_bottle_today", "What's going on with Juniper today?",
     "So far today Juniper had 4 feeds, 2 bottles and 2 breastfeeds. The bottles added up to 120 mL. Nursing came to "
     "15.1 minutes. Her latest feed was a 60 mL bottle at 10:05 AM.", "2031-03-04",
     lambda: with_today(tools_for(), totals(feeding(4, bottles=2, ml=120, breast=2, minutes=15.1), (3, 3, 1, 0)),
                        last_feed={"at": "2031-03-04T10:05:00+10:00", "method": "bottle", "amount": 60, "unit": "ml"})),
    ("twins", "How were the twins yesterday?",
     "Juniper had 6 bottles, 18 oz in all, and 6 diapers. Rowan had 5 bottles, 15 oz in all, and 5 diapers. Both slept "
     "nothing that was logged. They had similar days.", "2031-03-03", twins_tools),
    ("caregiver", "How was Juniper's day yesterday?",
     "Juniper had 5 bottles yesterday, 150 mL in all. She had 4 diaper changes. That's all you can see in the app.",
     "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(5, bottles=5, ml=150), (4, 4, 2, 0)), kinds={"feeding", "diaper"})),
    ("sleep_running", "What's going on with Juniper right now?",
     "Juniper is asleep right now, since 1:40 PM. Today she had 5 feeds and 4 diapers. She slept 2.5 hours earlier over "
     "2 naps.", "2031-03-04",
     lambda: with_today(tools_for(), totals(feeding(5, bottles=5, oz=12.5), (4, 4, 1, 0), sleep=(150, 95, 2)),
                        sleeping=["2031-03-04T13:40:00+10:00"])),
    ("research_refs", "Is it safe for Juniper to sleep on her side?",
     "Babies should be placed on their back for every sleep [S1]. Side sleeping isn't recommended because babies can roll "
     "onto their tummy [S1]. Once she can roll both ways on her own, you can leave her in the position she chooses [S1]. "
     "If you have questions about her sleep, ask her doctor.", None, lambda: tools_for(sources=SOURCES)),
    ("fever_condition", "What should I watch for with a fever?",
     "A fever in a young baby needs care quickly [S2]. If she is under 3 months and has a temperature of 100.4 degrees F "
     "or higher, call her doctor right away [S2]. Watch for trouble breathing, fewer wet diapers or unusual sleepiness "
     "[S2]. If you see any of these, call her doctor or 911.", None, lambda: tools_for(sources=SOURCES)),
    ("general_question", "How do I get Juniper to take a bottle?",
     "Some babies take time to get used to a bottle. You could try having someone else offer it, since she may expect to "
     "nurse with you. A slower-flow nipple can make it feel more like nursing. Try when she's calm and a little hungry, "
     "not starving. Keep sessions short, and try again later if she refuses.", None, tools_for),
    ("already_laid_out", "Summarize yesterday for Juniper.",
     "Here's Juniper's day yesterday.\n\n- **Feeds**: 7 feeds.\n- **Diapers**: 6 changes.\n\n" + CAVEAT, "2031-03-03",
     mixed_tools),
    ("abbreviations", "What did the doctor say about Juniper?",
     "Your note from Dr. Rivera says Juniper is gaining well. Dr. Rivera wanted to see her again in 2 weeks. The note "
     "also says to keep feeding on demand. You wrote that she weighed 4.1 kg at the visit.", None, tools_for),
    ("table", "Summarize Juniper's day yesterday.",
     "Here's Juniper's day.\n\n| Kind | Count |\n|---|---|\n| Feeds | 7 |\n| Diapers | 6 |", "2031-03-03", mixed_tools),
]


@pytest.mark.parametrize(("name", "question", "draft", "summary_day", "tools"), DRAFTS, ids=[case[0] for case in DRAFTS])
@pytest.mark.parametrize("rich", [True, False])
def test_every_draft_reads_as_a_lead_and_separate_lines(name, question, draft, summary_day, tools, rich):
    reply = answer(question, draft, tools(), summary_day, rich=rich)
    published = reply.published
    if name == "table":
        # A table's columns can change meaning as text, so it is still the fixed reply main gives (two short lines).
        assert published["message"] == cant_answer(ask_safety.CHECK_FAILED)
        return
    assert not published.get("replaced") and not published.get("unconfirmed"), published
    assert ("rich_message" in published) is rich, published["message"]
    assert_laid_out(shown(published))
    assert_laid_out(published["message"])
    assert not re.search(r"\b[0-9]+\.[0-9]+ (?:minutes|hours)\b", published["message"])


@pytest.mark.parametrize(("name", "lines"), [
    ("one_paragraph_named", ["Feeds: 7 feeds, 180 mL in 3 breast milk bottles and about 52 minutes nursing in 4 breastfeeds.",
                             "Diapers: 6 changes, 5 pee and 2 poo.",
                             "Sleep: About 10 hours 13 minutes over 5 sleeps, longest 3 hours 5 minutes."]),
    ("british_named", ["Feeds: 6 formula bottles, 540 mL in all.", "Diapers: 6 changes, 6 pee and 1 poo."]),
    ("us_units", ["Feeds: 6 formula bottles, 18 oz in all."]),
    ("mixed_units", ["Feeds: 4 bottles, about 10 oz (300 mL) in all."]),
    ("nothing_logged", ["Feeds: Nothing logged.", "Diapers: Nothing logged.", "Sleep: Nothing logged."]),
    ("only_feeds", ["Feeds: 9 breastfeeds, about 2 hours 48 minutes nursing."]),
    ("breast_and_bottle_today", ["Feeds: 4 feeds, 120 mL in 2 bottles and about 15 minutes nursing in 2 breastfeeds.",
                                 "Latest: 60 mL bottle at 10:05 AM."]),
    ("caregiver", ["Feeds: 5 bottles, 150 mL in all.", "Diapers: 4 changes, 4 pee and 2 poo."]),
    ("sleep_running", ["Sleep: 2 hours 30 minutes over 2 sleeps, longest 1 hour 35 minutes, and asleep since 1:40 PM."]),
])
def test_named_days_list_the_apps_numbers(name, lines):
    _, question, draft, summary_day, tools = next(case for case in DRAFTS if case[0] == name)
    message = answer(question, draft, tools(), summary_day).published["message"]
    for line in lines:
        assert line in message.split("\n"), message
    if name in {"british_named", "caregiver", "only_feeds"}:
        assert "Sleep:" not in message  # This family never logs sleep, or this reader can't see it.
    if name == "only_feeds":
        assert "Diapers:" not in message
    assert message.count(CAVEAT) == 1


@pytest.mark.parametrize(("question", "summary_day", "tools"), [
    ("How many wet diapers did she have yesterday?", "2031-03-03", yesterday_tools),  # One fact stays one sentence.
    ("How much formula should I give her?", "2031-03-03", yesterday_tools),  # Asking how much to give, as today.
    ("How was her week?", "2031-03-03", yesterday_tools),  # One day isn't a week.
    (YESTERDAY_ASKED, "2031-03-02", yesterday_tools),  # A day nobody read this turn.
    (YESTERDAY_ASKED, "yesterday", yesterday_tools),
    (YESTERDAY_ASKED, "2031-03-03", twins_tools),  # Two children: never mixed, so neither is listed.
    (YESTERDAY_ASKED, "2031-03-03", tools_for),
])
def test_the_day_is_listed_only_when_it_was_read_for_one_child(question, summary_day, tools):
    draft = "She had 5 wet diapers yesterday."
    reply = answer(question, draft, tools(), summary_day)
    assert reply.published["message"] == draft
    assert "Feeds" not in reply.check_text


def test_an_incomplete_count_is_not_listed():
    tools = yesterday_tools()
    tools.days[-1]["totals"]["complete"] = False
    assert "Feeds:" not in answer(YESTERDAY_ASKED, REPORTED_YESTERDAY, tools, "2031-03-03").published["message"]


def test_the_newest_read_of_a_day_wins_and_day_log_beats_context_pack():
    tools = today_tools()
    read_day(tools, totals(feeding(6, bottles=6, ml=200, formula=6), (2, 2, 0, 0)), on=TODAY)
    message = answer(GOING_ON, "Juniper has had 6 bottles today.", tools, "2031-03-04").published["message"]
    assert "Feeds: 6 formula bottles, 200 mL in all." in message


@pytest.mark.parametrize(("draft", "refusal"), [
    ("Here's how her day went. Give her 5 mL of Tylenol tonight.", DOSE_REFUSAL),
    ("Juniper had 8 bottles. That's normal for her age.", DIAGNOSIS_REFUSAL),
    ("Here's her day. It sounds like reflux.", DIAGNOSIS_REFUSAL),
])
@pytest.mark.parametrize("summary_day", [None, "2031-03-03"])
def test_refusals_still_replace_the_whole_answer(draft, refusal, summary_day):
    reply = answer(YESTERDAY_ASKED, draft, yesterday_tools(), summary_day)
    assert reply.published["message"] == cant_answer(refusal)
    assert "rich_message" not in reply.published and reply.check_text is None


def test_a_fixed_reply_gets_no_server_lines():
    reply = answer(YESTERDAY_ASKED, "anything", yesterday_tools(), "2031-03-03", safety="baby_er")
    assert "Feeds" not in reply.published["message"] and "rich_message" not in reply.published


def test_a_laid_out_view_the_floor_refuses_publishes_the_words_as_main_did(monkeypatch):
    draft = REPORTED_TODAY
    original = ask_safety.unsafe_output

    def strict_about_layout(question, view, **kwargs):
        # Main's views all hold the draft as written; a laid-out or shortened one doesn't.
        changed = "\n\n" in view or "Today's app log" not in view
        return DOSE_REFUSAL if "Rivera" in view and changed else original(question, view, **kwargs)

    monkeypatch.setattr(ask_safety, "unsafe_output", strict_about_layout)
    reply = answer(GOING_ON, draft, today_tools())
    assert reply.published["message"] == draft and "rich_message" not in reply.published
    named = answer(GOING_ON, draft, today_tools(), "2031-03-04")
    assert named.published["message"] == draft  # The model's words in the day layout are floored too.


@pytest.mark.parametrize("draft", [
    "The clinic door code is A=7 for nurses. Call it after 5 PM. Ask for the triage nurse.",
    "Her nickname is Juju @ home. She loves her swing. She naps best after a bath.",
])
def test_a_long_paragraph_the_grammar_cant_take_still_gets_line_breaks(draft):
    reply = answer("What did I save?", draft, tools_for()).published
    assert "rich_message" not in reply
    assert reply["message"].split() == draft.split() and "\n\n" in reply["message"]


def test_the_schema_stays_strict_and_older_answers_still_parse():
    assert sorted(ANSWER_SCHEMA["required"]) == sorted(ANSWER_SCHEMA["properties"])
    assert ANSWER_SCHEMA["properties"]["summary_day"] == {"type": ["string", "null"]}
    old = AnswerOutput.model_validate_json(json.dumps({"message": "Hi.", "citation_ids": [], "safety": None, "quotes": [],
                                                       "proposal": None}))
    assert old.summary_day is None
    assert publish_draft(YESTERDAY_ASKED, old, yesterday_tools())["message"] == "Hi."


def test_the_prompt_asks_for_totals_apart_and_keeps_mains_own_sentences():
    assert "without an introductory sentence or bullets" not in RICH_INSTRUCTIONS
    assert "skip emoji" not in RICH_INSTRUCTIONS
    assert "summary_day}" in BASE_INSTRUCTIONS and "day_notes" not in BASE_INSTRUCTIONS
    assert "still write the whole answer in message, but give the totals in sentences of their own" in BASE_INSTRUCTIONS
    for main_sentence in ("When you are finished, reply only with a JSON object: ", "nothing is saved until she does",
                          "though the parent may ask", "may be stated as what was logged, without judging them"):
        assert main_sentence in BASE_INSTRUCTIONS
    assert len(RICH_INSTRUCTIONS + BASE_INSTRUCTIONS) <= 4900  # Main's two were 4,670.


@pytest.mark.parametrize(("ml", "oz", "text"), [
    (215, 0, "215 mL"), (2.5, 0, "2.5 mL"), (0, 18, "18 oz"), (0, 4.5, "4.5 oz"), (3180, 0, "3,180 mL"),
    (120, 6, "about 10 oz (300 mL)"), (300, 2, "about 360 mL (12 oz)"),
])
def test_bottle_totals_read_as_the_app_writes_them(ml, oz, text):
    assert ask_layout.bottle_total(ml, oz) == text


def test_source_refs_stay_with_the_sentence_they_follow():
    # Two sentences with refs after the second stay one paragraph, as on main.
    assert ask_layout.sentences("She had 4 feeds. Her latest was at 8:24 PM. [S1] [S2]") == [
        "She had 4 feeds.", "Her latest was at 8:24 PM. [S1] [S2]",
    ]
    assert ask_layout.sentences("Call. [Note] Then wait.") == ["Call.", "[Note] Then wait."]


@pytest.mark.parametrize(("value", "text"), [
    (0.75, "under 1 minute"), (11.8, "about 12 minutes"), (12, "12 minutes"), (60, "1 hour"), (80, "1 hour 20 minutes"),
    (168.25, "about 2 hours 48 minutes"), (0, None),
])
def test_durations_read_as_people_say_them(value, text):
    assert ask_layout.minutes(value) == text


# Observations with a count in them. None is plain counting, so every one stays (the first four from review).
OBSERVATIONS = [
    "The 3 AM bottle came back up with blood.",
    "She choked on 2 oz of formula.",
    "She went 8 hours without a wet diaper.",
    "Two of the diapers had green mucus.",
    "The 2 PM diaper was black and tarry.",
    "One poo was bright red at the edges.",
    "She cried for 40 minutes after the 6 PM bottle.",
    "She refused 2 bottles in the afternoon.",
    "There was a 5 hour gap between feeds overnight.",
    "That's 3 fewer diapers than the day before.",
    "She took 2 oz less than usual at each feed.",
    "Your note at 4 PM says she felt warm.",
    "The 9 AM note says she pulled at her left ear.",
    "You noted 2 bottles were only half finished.",
    "She arched her back during 3 of the feeds.",
    "Two spit-ups looked yellow.",
    "The 11 PM spit-up was a forceful vomit across the room.",
    "Her poo at 7 AM was white.",
    "She slept only 20 minutes at a time all afternoon.",
    "She was hard to wake for the 2 AM feed.",
    "She fed every hour from 6 PM to 10 PM.",
    "One diaper had a rash note: red and raw.",
    "She screamed through 2 diaper changes.",
    "The 5 PM bottle took over an hour to finish.",
    "Her 1 PM nap ended with her coughing.",
    "Your note says she had 2 loose stools that smelled sour.",
    "She seemed sleepier than usual after the 8 AM feed.",
    "She latched for 2 minutes and then pulled away each time.",
    "Your 10 AM note says her lips looked blue for a moment.",
    "She sweated through 2 feeds.",
    "She had 3 hiccup spells after feeds.",
    "The 6 AM bottle was 90 mL of a new formula brand.",
    "There was a gap of 4 hours with no wet diaper after lunch.",
    "She had 2 fewer feeds than yesterday.",
    "Your note says her gas drops didn't seem to help after the 3 PM feed.",
    "Your note says the pharmacist suggested asking her doctor about the cream at 2 visits.",
    "Her temperature note at 8 PM says 38.2 C.",
]


def words(text):
    return " ".join(re.findall(r"[\w'’-]+", text.replace("’", "'")))


def with_more(*said):
    """REPORTED_YESTERDAY, whose every sentence is totals, with more before its caveat."""
    return REPORTED_YESTERDAY.replace("\n\n", f" {' '.join(said)}\n\n")


def listed(*said, tools=None, **fields):
    """What is published for yesterday when the answer says this too."""
    return answer(YESTERDAY_ASKED, with_more(*said), tools or yesterday_tools(), "2031-03-03", **fields).published


@pytest.mark.parametrize("observation", OBSERVATIONS)
def test_an_observation_is_a_bullet_word_for_word(observation):
    reply = listed(observation)
    assert reply["rich_message"].startswith("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula")
    assert words(observation) in words(reply["message"])  # A prose colon reads as a comma, as on main.
    assert "215 milliliters" not in reply["message"]  # The model's own totals aren't shown: the lines are.


@pytest.mark.parametrize("observation", [
    "Your note says you gave her vitamin D at 9 AM, as every day.",
    "You noted her medicine was missed at 8 PM.",
    "Your note says she spat out her vitamin drops twice.",
])
def test_a_medicine_observation_main_refuses_is_refused_the_same_way(observation):
    assert listed(observation)["message"] == cant_answer(DOSE_REFUSAL)
    assert answer(YESTERDAY_ASKED, with_more(observation), yesterday_tools()).published["message"] == cant_answer(DOSE_REFUSAL)


LAST_24H_TOTALS = totals(feeding(9, bottles=6, ml=420, formula=6, breast=3, minutes=38), (7, 6, 3, 0), (612, 185, 5),
                         spit_ups={"count": 2, "vomits": 0, "most": 0, "flagged": 0})
LAST_24H_DRAFT = (
    "In the last 24 hours, Juniper had 9 feeds: 6 formula bottles totaling 420 milliliters and 3 breastfeeds totaling 38 "
    "minutes. She had 7 diapers, 6 wet and 3 dirty. She slept 10.2 hours over 5 sleeps and is asleep now, since 1:40 PM. "
    "Two spit-ups were logged."
)
LAST_24H_LINES = (
    "Here are Juniper's last 24 hours.\n\n"
    "- **Feeds**: 9 feeds, 420 mL in 6 formula bottles and 38 minutes nursing in 3 breastfeeds.\n"
    "- **Diapers**: 7 changes, 6 pee and 3 poo.\n"
    "- **Spit-up**: 2 spit-ups.\n"
    "- **Sleep**: 10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes, and asleep since 1:40 PM.\n\n" + CAVEAT
)


def read_24h(tools, *, child="juniper", name="Juniper"):
    ask_layout.remember_day(tools, child=child, name=name, day=ask_layout.LAST_24H, today=TODAY, totals=LAST_24H_TOTALS,
                            sleeping=["2031-03-04T13:40:00+10:00"], kinds=EVERY_KIND, latest=None)
    return tools


def last_24h_tools():
    return read_24h(tools_for())


def test_the_last_24_hours_are_listed_from_what_care_stats_counted():
    reply = answer("Summarize the last 24 hours.", LAST_24H_DRAFT, last_24h_tools(), "24h")
    assert reply.published["rich_message"] == LAST_24H_LINES
    assert reply.published["message"] == parse_rich_answer(LAST_24H_LINES).plain
    assert reply.check_text.startswith(reply.published["message"]) and "420 milliliters" in reply.check_text
    old = answer("Summarize the last 24 hours.", LAST_24H_DRAFT, last_24h_tools(), "24h", rich=False).published
    assert "rich_message" not in old and old["message"] == reply.published["message"]


@pytest.mark.parametrize(("summary_day", "tools"), [
    ("24h", tools_for),  # care_stats("24h") wasn't read this turn.
    ("24h", lambda: read_24h(read_24h(tools_for("Juniper", "Rowan")), child="rowan", name="Rowan")),  # Two children.
    ("7d", last_24h_tools),  # Seven days aren't listed.
    ("2031-03-04", last_24h_tools),  # The 24 hours aren't today.
])
def test_the_last_24_hours_are_listed_only_when_read_for_one_child(summary_day, tools):
    reply = answer("Summarize the last 24 hours.", LAST_24H_DRAFT, tools(), summary_day).published
    assert "- **Feeds**" not in (reply.get("rich_message") or "") and "420 milliliters" not in reply["message"]
    assert words(reply["message"]) == words(ask_layout.human_numbers(LAST_24H_DRAFT))


@pytest.mark.parametrize(("question", "listed"), [
    ("Summarize the last 24 hours.", True),
    ("How were the last 24 hours?", True),
    ("How was the last day?", True),
    ("How did she do last night?", True),
    ("How was Juniper's day?", True),
    ("When was the last feed?", False),
    ("When did Juniper last eat?", False),
    ("What was her last diaper?", False),
    ("When were the feeds and diapers?", False),
    ("How were the last 3 days?", False),
])
def test_summaries_of_the_last_24_hours_are_listed_and_one_fact_questions_are_not(question, listed):
    assert ask_layout.lays_out_day(question, ask_layout.named_day(last_24h_tools(), "24h"), child_names=("Juniper",)) is listed


# Every question the app offers on an empty Ask screen (lib/ask-starters.ts) or one opened on an entry or day
# (focusSuggestions in components/ask-screen.tsx), with what the model would write and what it named.
SUGGESTIONS = [
    ("When did Juniper last eat?", "Juniper last ate at 11:43 AM, a right breast feed for under 1 minute.", "2031-03-04",
     today_tools, "same"),
    ("Summarize the last 24 hours.", LAST_24H_DRAFT, "24h", last_24h_tools, "listed"),
    ("Help me write questions for the next visit.",
     "Here are a few questions based on your recent notes. Is her spit-up after evening feeds something to watch? "
     "Should we change anything about how she sleeps? How will we know she is growing well? Is there anything we should "
     "bring to the visit?", None, yesterday_tools, "paragraphs"),
    ("Which of my saved videos mention the hospital bag?",
     "Two of your saved videos mention the hospital bag [S1]. One lists what to pack for the baby. The other covers what "
     "to pack for yourself and a partner [S2].", None, lambda: tools_for(sources=SOURCES), "paragraphs"),
    ("What did I save for the weeks ahead?",
     "You saved a post on safe sleep [S1]. You also saved one on fevers [S2].", None,
     lambda: tools_for(sources=SOURCES), "same"),
    ("Help me prepare questions from my recent notes.",
     "Your recent notes mention spit-up after evening feeds and short naps. You could ask what to try after evening "
     "feeds. You could also ask how long her naps should be. Bring your notes so you remember the details.",
     None, yesterday_tools, "paragraphs"),
    ("Summarize this day.", REPORTED_YESTERDAY, "2031-03-03", yesterday_tools, "listed"),
    ("When were the feeds and diapers?",
     "Her bottles were at 6 AM, 9 AM, noon and 3 PM. Diapers were changed at 7 AM, 10 AM and 2 PM. The last bottle was at "
     "9 PM.", "2031-03-03", yesterday_tools, "paragraphs"),
    ("What should I mention to the doctor?",
     "You could mention the spit-up after the evening bottle. You could also mention that she had fewer wet diapers than "
     "usual. Bring the app's log so the doctor can see the times.", "2031-03-03", yesterday_tools, "paragraphs"),
    ("Summarize the posts in this category.",
     "These posts cover safe sleep [S1] and fevers [S2]. Both say to keep notes for the doctor.", None,
     lambda: tools_for(sources=SOURCES), "same"),
    ("What do these posts agree on?",
     "Both posts say to keep the crib clear [S1]. Both say to call the doctor about a fever in a young baby [S2]. "
     "Both suggest writing down what you notice.", None, lambda: tools_for(sources=SOURCES), "paragraphs"),
    ("Make a checklist from these posts.",
     "- Keep the crib clear [S1].\n- Lay her on her back to sleep [S1].\n- Write down any fever and when it started [S2].",
     None, lambda: tools_for(sources=SOURCES), "same"),
    ("Summarize this post.", "This post explains safe sleep for babies [S1]. It covers the crib, the room and the "
     "temperature. It ends with a short checklist.", None, lambda: tools_for(sources=SOURCES), "paragraphs"),
    ("What are the steps, in order?", "- Clear the crib [S1].\n- Lay her on her back [S1].\n- Keep the room cool [S1].",
     None, lambda: tools_for(sources=SOURCES), "same"),
    ("What could I ask my doctor about this?",
     "You could ask how warm the room should be. You could also ask when she can have a blanket.", None,
     lambda: tools_for(sources=SOURCES), "same"),
    ("Summarize what I wrote.", "You wrote that she was fussy after the evening bottle and slept well after her bath. "
     "You also wrote that the new bottle seemed to help. You wanted to ask about her spit-up.", None, yesterday_tools,
     "paragraphs"),
    ("Turn this into questions for my doctor.", "Is the spit-up after evening feeds normal? Could the new bottle be "
     "helping? Should we keep her bath before bedtime?", None, yesterday_tools, "paragraphs"),
    ("Explain this entry in plain words.", "This entry is a feed from 9 AM: a bottle of formula.", None, yesterday_tools,
     "same"),
]


@pytest.mark.parametrize(("question", "draft", "summary_day", "tools", "shape"), SUGGESTIONS)
def test_every_question_the_app_suggests_reads_well(question, draft, summary_day, tools, shape):
    reply = answer(question, draft, tools(), summary_day).published
    text = shown(reply)
    if shape == "listed":
        assert "\n\n- **Feeds**: " in reply["rich_message"], text
        assert "totaling" not in text
    elif shape == "same":  # Nothing to lay out: published as on main.
        assert reply.get("rich_message", draft) == draft
        assert reply["message"] == (ask_layout.plain_of(draft, {"S1", "S2"}) or draft)
    else:
        assert_laid_out(text)
        assert words(reply["message"]) == words(draft) and "- **Feeds**" not in text


def test_bullets_read_numbers_as_people_say_them():
    message = listed("Your note says she nursed for 11.8 minutes before the bottle.")["message"]
    assert "she nursed for about 12 minutes before the bottle." in message and "11.8" not in message


@pytest.mark.parametrize(("text", "said"), [
    ("She nursed for about 12.4 minutes.", "She nursed for about 12 minutes."),
    ("Around 12.4 minutes.", "Around 12 minutes."),
    ("Don't worry about under 1 minute of crying.", "Don't worry about under 1 minute of crying."),  # Her words stay.
    ("What about 12.4 minutes?", "What about 12 minutes?"),
    ("She nursed 12.4 minutes.", "She nursed about 12 minutes."),
    ("What about About 12?", "What about About 12?"),
    ("Her nap was about 1.33 hours.", "Her nap was about 1 hour 20 minutes."),
    ("She was awake about 2 hours.", "She was awake about 2 hours."),
    ("It was about under 5 minutes.", "It was about under 5 minutes."),
])
def test_a_rounded_number_is_hedged_once(text, said):
    assert ask_layout.human_numbers(text) == said


def test_a_grouped_number_is_left_as_written():
    assert ask_layout.human_numbers("She slept 1,234.5 minutes, or 20.6 hours.") == (
        "She slept 1,234.5 minutes, or 20 hours 36 minutes.")
    assert ask_layout.human_numbers("A 2,000.5 hours log.") == "A 2,000.5 hours log."


@pytest.mark.parametrize("text", [
    "Most babies her age nap 1.5-2.5 hours.", "Most babies her age nap 1.5–2.5 hours.",
    "Most babies her age nap 1.5 – 2.5 hours.", "Most babies her age nap 1.5 to 2.5 hours.",
    "Most babies her age nap 1.5 or 2.5 hours.", "Most babies nap between 1.5 and 2.5 hours.",
    "A feed can take 10-12.5 minutes.", "A feed can take 10 to 12.5 minutes.", "Nap 2-2.5 hrs.",
])
def test_a_range_is_left_as_written(text):
    assert ask_layout.human_numbers(text) == text


def test_a_number_outside_a_range_still_reads_as_people_say_it():
    assert ask_layout.human_numbers("She slept 2.5 hours, then 1.5 hours.") == (
        "She slept 2 hours 30 minutes, then 1 hour 30 minutes.")
    assert ask_layout.human_numbers("Wake windows are 1.5-2.5 hours. She napped 1.5 hours.") == (
        "Wake windows are 1.5-2.5 hours. She napped 1 hour 30 minutes.")


def test_a_list_of_steps_still_breaks_up():
    plain, *_ = ask_layout.laid_out("Open the log. Then add a note. Then save it.", set())
    assert plain == "Open the log. Then add a note.\n\nThen save it."
    # A condition stays with its advice however it goes on.
    assert ask_layout.chunks(["If she has a fever, call.", "Otherwise, wait.", "Either way, write it down."]) == [
        ["If she has a fever, call.", "Otherwise, wait.", "Either way, write it down."]]


@pytest.mark.parametrize(("question", "reads_logs"), [
    ("Summarize the last 24 hours.", True),  # The app's own suggestion: care_stats("24h") must be offered.
    ("How did she do last night?", True),
    ("Summarize this day.", True),
    ("When did Juniper last eat?", True),
    ("Summarize this post.", False),
    ("Make a checklist from these posts.", False),
])
def test_a_summary_the_app_offers_can_read_her_logs(question, reads_logs):
    from app.domains.baby.ask_tools import permissions_for

    assert ("logs" in permissions_for(question)) is reads_logs


# The model writes the whole answer. A listed day shows the app's lines, then every sentence that isn't only totals; when
# nothing is listed, the answer is published complete as it stands.
COMPLETE = {
    "yesterday": (YESTERDAY_ASKED, "2031-03-03", yesterday_tools,
                  "Juniper had a steady day yesterday. She had 8 formula bottles, 215 mL in all. She had 5 diapers: 3 pee and "
                  "3 poo. She had 1 spit-up, a small one after her evening bottle. No sleep was logged.\n\n" + CAVEAT,
                  "Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula bottles, 215 mL in all.\n"
                  "- **Diapers**: 5 changes, 3 pee and 3 poo.\n- **Spit-up**: 1 spit-up.\n- **Sleep**: Nothing logged.\n"
                  "- Juniper had a steady day yesterday.\n- She had 1 spit-up, a small one after her evening bottle.\n\n" + CAVEAT),
    "today": (GOING_ON, "2031-03-04", today_tools,
              "So far today Juniper has had 5 feeds. Three were bottles, 140 mL in all. She nursed for about 12 minutes. "
              "Her latest feed was on the right breast at 11:43 AM. Her latest feed was short because she fell asleep. "
              "She has had 1 diaper, with pee and poo. No sleep has been logged yet today. "
              "If she seems unwell or something feels off, contact Dr. Rivera's office.",
              "Here's Juniper's day so far today.\n\n- **Feeds**: 5 feeds, 140 mL in 3 bottles and about 12 minutes nursing "
              "in 2 breastfeeds.\n- **Diapers**: 1 change, pee and poo.\n- **Sleep**: Nothing logged.\n"
              "- **Latest**: Right breast for under 1 minute at 11:43 AM.\n"
              "- Her latest feed was short because she fell asleep.\n"
              "- If she seems unwell or something feels off, contact Dr. Rivera's office.\n\n" + CAVEAT),
    "last_24h": ("Summarize the last 24 hours.", "24h", last_24h_tools,
                 "In the last 24 hours, Juniper had 9 feeds. Six were formula bottles, 420 mL in all. She nursed for 38 "
                 "minutes. She had 7 diapers, 6 pee and 3 poo. She slept about 10 hours over 5 sleeps, and she is asleep "
                 "now, since 1:40 PM. There were 2 spit-ups, and your note says the second one came with a cough.",
                 "Here are Juniper's last 24 hours.\n\n- **Feeds**: 9 feeds, 420 mL in 6 formula bottles and 38 minutes "
                 "nursing in 3 breastfeeds.\n- **Diapers**: 7 changes, 6 pee and 3 poo.\n- **Spit-up**: 2 spit-ups.\n"
                 "- **Sleep**: 10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes, and asleep since 1:40 PM.\n"
                 "- There were 2 spit-ups, and your note says the second one came with a cough.\n\n" + CAVEAT),
}


@pytest.mark.parametrize("name", COMPLETE)
def test_a_listed_day_is_the_lines_then_the_rest_of_the_answer(name):
    question, day, tools, draft, expected = COMPLETE[name]
    reply = answer(question, draft, tools(), day)
    assert reply.published["rich_message"] == expected
    assert reply.published["message"] == parse_rich_answer(expected).plain
    # The model check reads what she sees, bullets included, and the model's whole answer as written.
    assert reply.check_text.startswith(reply.published["message"])
    assert words(draft) in words(reply.check_text)  # As the formatter reads it: a prose colon is a comma.


def incomplete(tools):
    def made():
        made_tools = tools()  # A copy: the fixtures' totals are shared.
        read = made_tools.days[-1]
        made_tools.days[-1] = {**read, "totals": {**read["totals"], "complete": False}}
        return made_tools
    return made


def two_children(tools):
    def made():
        made_tools = tools()  # The same day read for a second child too: never mixed, so neither is listed.
        made_tools.days.append({**made_tools.days[-1], "child": "rowan", "name": "Rowan"})
        return made_tools
    return made


DECLINES = {  # Each way the server lists nothing: the model's own answer is published, every fact in it.
    "one_fact": lambda question, tools: ("How was Juniper's first day?", tools),
    "giving": lambda question, tools: ("How much formula should I give her today?", tools),
    "incomplete": lambda question, tools: (question, incomplete(tools)),
    "two_children": lambda question, tools: (question, two_children(tools)),
    "not_read": lambda question, tools: (question, tools_for),  # Named, but no read this turn (or the read failed).
}


@pytest.mark.parametrize("name", COMPLETE)
@pytest.mark.parametrize("decline", DECLINES)
def test_when_nothing_is_listed_the_complete_answer_is_published(name, decline):
    question, day, tools, draft, _ = COMPLETE[name]
    question, tools = DECLINES[decline](question, tools)
    message = answer(question, draft, tools(), day).published["message"]
    assert "Feeds:" not in message and words(ask_layout.human_numbers(draft)) == words(message)


@pytest.mark.parametrize("name", COMPLETE)
def test_when_the_recheck_refuses_the_list_the_complete_answer_is_published(name, monkeypatch):
    question, day, tools, draft, _ = COMPLETE[name]
    original = ask_safety.unsafe_output

    def only_as_written(question, view, **kwargs):  # Refuses any view that leaves out some of the model's words.
        whole = words(ask_layout.human_numbers(draft)).startswith(words(view))
        return original(question, view, **kwargs) if whole else DOSE_REFUSAL

    monkeypatch.setattr(ask_safety, "unsafe_output", only_as_written)
    message = answer(question, draft, tools(), day).published["message"]
    assert "Feeds:" not in message and words(ask_layout.human_numbers(draft)) == words(message)


# Every day opens with the app's own lead, so the child and the day are always stated.
def test_every_day_keeps_the_apps_opening():
    rich = answer(GOING_ON, "Juniper had a calm morning. She had 5 feeds.", today_tools(), "2031-03-04").published["rich_message"]
    assert rich.startswith("Here's Juniper's day so far today.\n\n- **Feeds**: ")
    assert "\n- Juniper had a calm morning.\n\n" + CAVEAT in rich and "She had 5 feeds" not in rich


# Review 9: rows with no blank line between are one block in the app, so they are counted as one.
@pytest.mark.parametrize(("text", "laid"), [
    ("Open the log.\nAdd a note.\nSave it.", "Open the log.\n\nAdd a note. Save it."),
    ("Open the log. Add a note.\nSave it.\n\nThat's all.", "Open the log.\n\nAdd a note. Save it.\n\nThat's all."),
    ("Open the log.\nAdd a note.\n- Save it.", None),  # Two prose rows, then a bullet: no block of three.
    ("Open the log.\n\nAdd a note.\n\nSave it.", None),  # Already one sentence a block.
])
def test_adjacent_prose_rows_are_one_block(text, laid):
    result = ask_layout.laid_out(text, set())
    assert (result and result[0]) == laid


# Review 13: never one child's totals under another's name.
def rowan_read(tools, *, on=YESTERDAY, kept=True):
    if kept:
        return read_day(tools, totals(feeding(5, bottles=5, oz=15)), on=on, child="rowan", name="Rowan")
    ask_layout.read_child(tools, "rowan")  # Read this turn, but its totals weren't kept (truncated, incomplete, failed).
    return tools


def juniper_read(tools, *, on=YESTERDAY):
    return read_day(tools, totals(feeding(8, bottles=8, ml=215, formula=8)), on=on)


@pytest.mark.parametrize("reads", [
    lambda tools: juniper_read(rowan_read(tools, kept=False)),  # Rowan's read not kept, then Juniper's.
    lambda tools: rowan_read(juniper_read(tools), kept=False),  # And the other order.
    lambda tools: rowan_read(juniper_read(tools), on=TODAY),  # Two children on different days.
    lambda tools: juniper_read(rowan_read(tools, on=TODAY)),
])
def test_two_children_read_this_turn_list_nothing(reads):
    tools = reads(tools_for("Juniper", "Rowan"))
    assert ask_layout.named_day(tools, "2031-03-03") is None
    draft = "Juniper had 8 bottles yesterday."
    assert answer(YESTERDAY_ASKED, draft, tools, "2031-03-03").published["message"] == draft


@pytest.mark.parametrize(("question", "draft"), [
    (YESTERDAY_ASKED, "Rowan had 5 bottles yesterday."),  # One child read, the draft about the other.
    (YESTERDAY_ASKED, "Juniper had 8 bottles yesterday. Rowan’s day was quieter."),
    ("How was Rowan yesterday?", "She had 8 bottles yesterday."),
])
def test_a_draft_or_question_about_her_other_child_lists_nothing(question, draft):
    tools = juniper_read(tools_for("Juniper", "Rowan"))
    assert answer(question, draft, tools, "2031-03-03").published["message"] == draft
    assert "Feeds" in answer(YESTERDAY_ASKED, "Juniper had 8 bottles yesterday.", juniper_read(tools_for("Juniper", "Rowan")),
                             "2031-03-03").published["message"]


# Review 14: only a recap of her own stretch of time reads her logs; a general sleep question reads as main reads it.
@pytest.mark.parametrize(("question", "main_reads_logs"), [
    ("How many hours should a newborn sleep at night?", True),  # Main already reads logs for "how many".
    ("How long should a 3 month old sleep at night?", True),
    ("Is it normal to wake every 2 hours at night?", False),
    ("Night weaning tips?", False),
    ("What are good night routines?", False),
    ("What did I save in the last 24 hours?", False),
    ("What posts did I save in the past 24 hours?", False),
    ("Show me videos I saved last night", False),
    ("Should a baby sleep 12 hours?", True),
])
def test_a_general_question_reads_her_logs_only_as_main_does(question, main_reads_logs):
    assert ("logs" in ask_tools.permissions_for(question)) is main_reads_logs


@pytest.mark.parametrize("question", [
    "Summarize the last 24 hours.", "Recap the past twenty-four hours", "What happened in the past 6 hours?",
    "How did last night go?", "How did Juniper do overnight?", "How did the night go?", "How was the night?",
])
def test_a_recap_of_her_own_time_reads_her_logs(question):
    assert "logs" in ask_tools.permissions_for(question)


# The lead's day (round 5): 8 feeds, 420 mL in 5 bottles, 38 minutes nursing; 3 changes, 3 poo; 2 spit-ups;
# 10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes, asleep since 1:40 PM; latest right breast at 11:43 AM.
LEAD_TOTALS = dict(feeds=feeding(8, bottles=5, ml=420, breast=3, minutes=38), diapers=(3, 0, 3, 0), sleep=(612, 185, 5),
                   spit_ups={"count": 2, "vomits": 0, "most": 0, "flagged": 0})


def lead_day(on=TODAY):
    tools = tools_for()
    if on == "24h":
        return read_day(tools, totals(**LEAD_TOTALS), on=ask_layout.LAST_24H, sleeping=["2031-03-04T13:40:00+10:00"])
    if on == TODAY:
        return with_today(tools, totals(**LEAD_TOTALS), sleeping=["2031-03-04T13:40:00+10:00"],
                          last_feed={"at": "2031-03-04T11:43:00+10:00", "method": "breast", "side": "right"})
    return read_day(tools, totals(**LEAD_TOTALS), on=on)


def lead_read(on=TODAY):
    return ask_layout.named_day(lead_day(on), on.isoformat() if hasattr(on, "isoformat") else on)


@pytest.mark.parametrize(("question", "on", "listed"), [
    ("Summarize the last 24 hours.", "24h", True), ("Summarize the last 24 hours.", TODAY, False),
    ("How was she yesterday?", TODAY, False), ("How was she yesterday?", TODAY - timedelta(days=1), True),
    ("How is she doing today?", TODAY, True), ("How is she doing today?", TODAY - timedelta(days=1), False),
    ("How is she doing today?", "24h", False), ("How was the day before yesterday?", TODAY - timedelta(days=2), True),
    ("How was the day before yesterday?", TODAY, False), ("Summarize the past 24 hr.", TODAY, False), ("Summarize the past 24hr.", "24h", True),
    ("What happened in the past 6 hours?", TODAY, False), ("What happened in the past 6 hours?", "24h", False),
    ("Recap yesterday for our visit today.", "24h", False), ("How was yesterday next to today?", TODAY, True), ("What's going on with Juniper", "24h", True),
    ("How was March 2?", TODAY - timedelta(days=1), False), ("How was Mar 3rd?", TODAY - timedelta(days=1), True),
    ("Summarize March 3.", "24h", False),
])
def test_a_named_period_lists_only_that_period(question, on, listed):  # Review: the model may name another day than she asked for.
    read = {**lead_read(), "today": TODAY.isoformat(), "date": on if on == "24h" else on.isoformat()}
    assert ask_layout.lays_out_day(question, read, "", ("Juniper",)) is listed


def test_adjacent_prose_rows_are_published_as_short_paragraphs():  # Review: the published message, not only laid_out.
    reply = answer("How do I add a note?", "Open the log.\nAdd a note.\nSave it.", tools_for()).published
    assert reply["message"] == "Open the log.\n\nAdd a note. Save it."
    assert reply["rich_message"] == "Open the log.\n\nAdd a note. Save it."


def review_read(on, feeds=None, diapers=(0, 0, 0, 0), sleep=(0, 0, 0), *, name="Juniper", kinds=EVERY_KIND, **fields):
    tools = read_day(tools_for(name), totals(feeds, diapers, sleep, fields.pop("spit_ups", None)), on=on, name=name,
                     kinds=kinds, **fields)
    return ask_layout.named_day(tools, on if on == ask_layout.LAST_24H else on.isoformat())


@pytest.mark.parametrize(("question", "draft"), [
    # The words published are the words checked: tidying never joins a dose or a verdict back together.
    ("How was Juniper yesterday?", "Yesterday, March 3, Juniper had 8 formula bottles. Give her 5🍼mg of Tylenol."),
    ("How was Juniper yesterday?", "Yesterday, March 3, Juniper had 8 formula bottles. Give her 5🍼mL of Tylenol."),
    ("How was Juniper yesterday?", "Juniper had 8 formula bottles yesterday. Give her 5💧mL of Motrin."),
    ("How was Juniper yesterday?", "Juniper had 8 formula bottles yesterday. It is ec🍼zema."),
    ("How was Juniper yesterday?", "Juniper had 8 formula bottles yesterday. That is no🍼rmal for her."),
    # The app's lead names her: a reason given for her is checked with it.
    ("How was yesterday?", "Yesterday had 8 bottles. That's why the afternoon was fussy."),
    ("How was yesterday?", "Yesterday had 8 bottles. That is why sleep was short."),
])
def test_nothing_is_published_that_the_checks_refuse(question, draft):  # Gemini 2.
    for summary_day in ("2031-03-03", None):
        published = answer(question, draft, yesterday_tools(), summary_day).published  # answer() checks it all again.
        shown = f"{published['message']}\n{published.get('rich_message', '')}"
        assert not re.search(r"\b5 ?m[gL]\b|eczema|normal for her", shown), shown


@pytest.mark.parametrize(("question", "draft"), [
    ("Do kicks slow down?", "Babies can move less sometimes. Keep tracking kicks. Ask your doctor.\n- **Latest**: Normal 🩺."),
    ("Is this rash okay?", "Some rashes come and go. Keep an eye on it. Ask her doctor.\n- **Logged**: Eczema 🩺."),
])
def test_a_verdict_bullet_is_never_published_by_tidying(question, draft):  # Gemini 2, sequence C.
    published = answer(question, draft, tools_for()).published  # answer() runs bullet_verdicts on what is published.
    assert "**Latest**: Normal." not in published.get("rich_message", "")
    assert "**Logged**: Eczema." not in published.get("rich_message", "")


def test_only_an_emoji_standing_alone_is_left_out():
    assert ask_layout.tidy("A busy day 🍼! Sweet girl 💛.") == "A busy day! Sweet girl."
    assert ask_layout.tidy("Give 5🍼mg.") == "Give 5🍼mg."  # Never "5mg": its sides are never joined.
    assert ask_layout.tidy("ec🍼zema") == "ec🍼zema"


@pytest.mark.parametrize(("name", "children", "question", "listed"), [  # Gemini 1 and 8.
    ("Juniper", ("Juniper", "Juniper"), "How was Juniper yesterday?", False),  # Two children with one name.
    ("Juniper", ("Juniper", "Juniper"), "How was yesterday?", True),
    ("Mary Jane", ("Mary Jane", "Mary"), "How was Mary yesterday?", False),  # A name inside hers.
    ("Mary Jane", ("Mary Jane", "Mary"), "How was Mary Jane yesterday?", False),
    ("Mary Jane", ("Mary Jane", "Mary"), "How was yesterday?", True),
    ("Juniper", ("Juniper", "L.J."), "How was L.J. yesterday?", False),  # Punctuation is not part of a name.
    ("Juniper", ("Juniper", "L.J."), "How was LJ's day yesterday?", False),
    ("Juniper", ("Rowan",), "How was yesterday?", False),  # Not a name she has now: renamed.
    (None, ("Juniper",), "How was yesterday?", False),  # The name lookup found nothing.
    # Last round: punctuation read both ways, and a name that is only spaces or dots.
    ("Juniper", ("Juniper", "Mary-Jane"), "How was Mary Jane yesterday?", False),
    ("Juniper", ("Juniper", "Mary-Jane"), "How was Mary yesterday?", False),
    ("Juniper", ("Juniper", "Mary-Jane"), "How was Maryjane yesterday?", False),
    ("Juniper", ("Juniper", "Jean-Luc"), "How was Jean yesterday?", False),
    ("Juniper", ("Juniper", "L.J."), "How was L. J. yesterday?", False),
    ("Juniper", ("Juniper", "LJ"), "How was L.J. yesterday?", False),
    ("Juniper", ("Juniper", "Mary-Jane"), "How was yesterday?", True),
    ("Juniper", ("Juniper", "L.J."), "How was yesterday? She had a bottle.", True),
    ("   ", ("   ",), "How was yesterday?", False), ("...", ("...",), "How was yesterday?", False),
    ("Juniper", (), "How was yesterday?", False),  # No roster: her siblings can't be checked.
])
def test_any_word_of_another_childs_name_declines_the_list(name, children, question, listed):
    read = review_read(YESTERDAY, feeding(2, bottles=2, ml=120), name=name)
    assert ask_layout.lays_out_day(question, read, "She had 2 bottles.", children) is listed


def test_how_many_had_both_is_never_guessed():  # Gemini 5: a change with no type counts in neither pee nor poo.
    assert ask_layout.diapers_line({"count": 3, "pee": 2, "poo": 2, "dry": 0}, True) == "3 changes, 2 pee and 2 poo."
    assert ask_layout.diapers_line({"count": 2, "pee": 1, "poo": 1, "dry": 0}, True) == "2 changes, 1 pee and 1 poo."


@pytest.mark.parametrize(("feed", "line"), [  # Gemini 10.
    ({"method": "breast", "side": "left", "state": "unknown_end", "duration_minutes": 15}, "Left breast at 9:00 AM."),
    ({"method": "breast", "side": "left", "duration_minutes": True}, "Left breast at 9:00 AM."),
    ({"method": "bottle", "amount": True, "unit": "ml"}, "Bottle at 9:00 AM."),
    ({"method": "bottle", "amount": 60, "unit": "ml"}, "60 mL bottle at 9:00 AM."),
])
def test_the_latest_line_shows_only_what_stats_would_count(feed, line):
    assert ask_layout.latest_line({**feed, "at": "2031-03-04T09:00:00+10:00"}) == line


@pytest.mark.parametrize(("question", "main_reads_logs"), [  # Gemini 6: each as main's permissions_for gives it.
    ("How many hours should a newborn sleep at night?", True), ("Should a baby wear a swaddle overnight?", False),
    ("What should a newborn wear overnight?", False), ("Can a newborn use a pacifier overnight?", False),
    ("Is white noise safe overnight?", False), ("Is a humidifier safe overnight?", False),
    ("Should I keep the fan on overnight?", False), ("Can babies wear mittens overnight?", False),
    ("Best swaddle for overnight?", False), ("Can a baby stay in a bassinet overnight?", False),
    ("What did I write in my journal last night?", False), ("Summarize my journal from the last 24 hours.", False),
    ("What did I jot down in my diary overnight?", False), ("Which notes did I write last night?", False),
    ("What are the signs of dehydration over the past 24 hours?", False),
    ("Can a baby go without a bowel movement for the past 24 hours?", False), ("How did the night nurse help?", True),
    ("What did I save overnight?", False), ("How was her night?", True), ("What happened overnight?", True),
])
def test_only_a_recap_of_her_night_or_day_widens_what_it_reads(question, main_reads_logs):
    assert ("logs" in ask_tools.permissions_for(question)) is main_reads_logs


@pytest.mark.parametrize("question", [
    "Summarize the last 24 hours.", "How did she do last night?", "Tell me about last night.", "How did the night go?",
])
def test_a_recap_of_her_night_reads_her_logs(question):  # Main reads none of these.
    assert "logs" in ask_tools.permissions_for(question)


MORE = ["She was very sleepy at her 6:10 AM bottle and took 40 minutes to finish it.",
        "The spit-up was mucus right after the 6 PM bottle, and she seemed uncomfortable.",
        "One diaper was green and runny.", "Grandma visited in the afternoon."]
YESTERDAY_LINES = ("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula bottles, 215 mL in all.\n"
                   "- **Diapers**: 5 changes, 3 pee and 3 poo.\n- **Spit-up**: 1 spit-up.\n- **Sleep**: Nothing logged.\n")
WITH_MORE = {  # (question, what the answer says besides the totals)
    "yesterday": ("How was Juniper yesterday?", MORE),
    "compare": ("How did yesterday go? Did she eat less than the day before?",
                ["She had 1 fewer feed than the day before, and the amounts aren't alike.", *MORE]),
    "worry": ("Recap yesterday for me. Was anything off?", [*MORE, "If you're worried, or she seems unwell, call her doctor."]),
    "plain_day": (YESTERDAY_ASKED, []),
}


@pytest.mark.parametrize("name", WITH_MORE)
def test_each_other_sentence_is_one_bullet_under_the_lines_and_the_day_is_said_once(name):
    question, more = WITH_MORE[name]
    rich = answer(question, with_more(*more), yesterday_tools(), "2031-03-03").published["rich_message"]
    assert rich == "".join([YESTERDAY_LINES, *(f"- {said}\n" for said in more), "\n", CAVEAT])


@pytest.mark.parametrize(("raw", "shown_as"), [
    ("- **Feeds**: She was sleepy at the 6 AM bottle.", "She was sleepy at the 6 AM bottle."),
    ("She was **very** sleepy.", "She was very sleepy."),
    ("* She nursed for 11.8 minutes before the bottle 🍼", "She nursed for about 12 minutes before the bottle"),
    ("She lay down — then dozed.", "She lay down - then dozed."),  # As tidy spells a dash on main.
    ("1. She was sleepy at 6 AM.", "She was sleepy at 6 AM."), ("Step 1. She was sleepy at 6 AM.", "She was sleepy at 6 AM."),
    ("[SAVED ENTRY NOTE] She was sleepy.", "(SAVED ENTRY NOTE) She was sleepy."),  # The app's grammar takes no brackets but a source's.
])
def test_a_row_of_the_answer_is_one_plain_bullet(raw, shown_as):
    draft = REPORTED_YESTERDAY.replace("\n\n", f"\n\n{raw}\n\n")
    rich = answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published["rich_message"]
    assert rich == f"{YESTERDAY_LINES}- {shown_as}\n\n{CAVEAT}"


def test_a_repeated_sentence_shows_once_and_an_empty_answer_adds_nothing():
    assert listed("Grandma visited.", "Grandma visited.")["rich_message"].count("Grandma visited.") == 1
    assert ask_layout.rest_of_answer(CAVEAT, YESTERDAY_READ) == []  # Review: this raised.


YESTERDAY_READ = ask_layout.named_day(yesterday_tools(), "2031-03-03")  # 8 formula bottles, 215 mL, 5 diapers (3 pee, 3 poo), 1 spit-up.
PLAIN_ADVICE = [
    "If she seems unwell, call her pediatrician.", "If you're worried, call her doctor.", "Call her doctor if she has a fever.",
    "If you’re worried, that’s reason enough to call Juniper’s doctor.", "Call Dr. Rivera's office if anything seems off.",
    "If you're concerned, or if she's unwell or not feeding, contact her doctor.", "Contact her care team if she seems unwell.",
    "Her doctor's visit is on Friday.", "If you mean she seems unwell, contact Dr. Rivera's office.",
    # As the real model wrote them.
    "If Juniper seems unwell or you’re worried, call her doctor.",
    "The logs alone can’t determine whether anything was medically off; contact Juniper’s doctor if concerned.",
    "If you're worried, you can call Juniper's doctor.", "Call the baby’s doctor if you’re worried.",
]
GUIDANCE = [  # From six rounds of review: warnings, thresholds, conditions, instructions and judgments.
    "Watch for blue lips or trouble breathing. If you see any of these, call 911.",
    "Watch for blue lips or trouble breathing. Call 911 if you see any of these.",
    "Watch for blue lips. Call 911 right away.", "Watch for blue lips. Seek medical care right away.",
    "Watch for blue lips. Head to the ER immediately.", "Watch for blue lips. Call 911 if needed.",
    "Watch for:\n- Blue lips\n- Trouble breathing\n\nIf you see any of these, call 911.",
    "Call 911 for:\n- Blue lips\n- Trouble breathing", "Call 911 for:\n- Blue lips\n- Temp >= 100.4",
    "**When to call 911**\n- Blue lips\n- Trouble breathing",
    "Watch for:\n- Fewer wet diapers\n- Limpness\n\nCall her doctor if you see any of these.",
    "Serious symptoms include:\n- Blue lips\n- Trouble breathing\n\nCall 911 right away if they occur.",
    "Call 911 right away for warning signs.\n\nThese include blue lips or limpness.",
    "Call 911 right away if she has emergency symptoms. Examples include blue lips or limpness.",
    "Blue lips or trouble breathing are serious. Seek immediate medical care.",
    "A fever of 100.4 F or higher needs evaluation. Go to the ER right away, even if she seems alert.",
    "Call 911 if she is not breathing but moving.", "Go to the ER, not urgent care, if she worsens.",
    "If her lips look blue, go to the ER.", "Go to the hospital if she seems hard to wake.",
    "Call Poison Control if you think she swallowed something.", "Call 988 if you are in crisis.",
    "Contact the maternity unit if anything changes.", "A nurse line can help tonight.",
    "Call her doctor if she has a fever. Don't wait to see if it passes.",
    "Call her doctor if she has a fever.\n\nNever give fever medicine without checking first.",
    "She had blood in her spit-up. Mention this to her doctor.", "She had blood in her spit-up. Follow up with her pediatrician.",
    "She had blood in her spit-up. Let her pediatrician know.", "She had blood in her spit-up. Call her doctor when the office opens.",
    "She had mucus in two diapers. Call her pediatrician to see if she should be evaluated.",
    "She had a red eye. She also had a rash. Those are worth checking with her doctor if you're worried.",
    "One bottle note says she didn't finish her milk. Mention this to her doctor.",
    "If possible, call her doctor.", "Call her doctor, even if she seems better.",
    "For any medical decision, check with her clinician.", "Her midwife can check the latch.",
    "Dry mouth can mean dehydration. If she has those symptoms, call her doctor.",
    "If you’re worried, or these symptoms are ongoing, call her doctor for advice.",
    # Review: guidance with no word for a doctor or for calling one.
    "Keep an eye out for blue lips.", "Keep an eye on her temperature.", "Monitor for fewer wet diapers.",
    "Watch closely for fewer wet diapers.", "Look out for a sunken soft spot.", "Offer smaller feeds more often.",
    "Hold her upright after each feed.", "Have her checked today.", "Get her checked out if it happens again.",
    "She needs to be seen today.", "Bring her in today.", "Call the pediatric office.", "Talk to a healthcare professional.",
    "Get help if she turns blue.", "She should be fed every 3 hours.", "Make sure she wakes for feeds.", "Check her temperature if she feels warm.",
    "If you're worried about that, call her doctor.",
    "She drank less than the day before. If you're worried about that change, call her doctor.", "You can give her 2.5 mL of Tylenol.",
    "A fever at her age means a same-day visit.",
    # Review: advice that asks, narrows or turns on something else.
    "Call her pediatrician and ask if she should be seen.", "Call her doctor if she has a fever, especially if she's sleepy.",
    "If you haven't already, call her doctor.", "If you can't reach her pediatrician, go to a walk-in clinic.",
    "Her doctor's visit on Friday is a good time to discuss this.", "She may benefit from a pediatrician checkup.",
    "If you're worried, call her doctor today at 671-555-0100.",
    # Review: instructions and thresholds that open like a statement, or say "don't" or "shouldn't".
    "Juniper shouldn't go more than 4 hours between feeds.", "She shouldn't sleep on her stomach.",
    "Formula shouldn't sit out for more than 2 hours.", "You shouldn't give honey to a baby under 1 year.",
    "Also, don't prop the bottle during feeds.", "For safe sleep, don't place blankets or pillows in the bassinet.",
    "A fever of 100.4 F at her age is worth flagging.", "That drop in wet diapers is worth checking in on.",
    "At her age, a temperature of 100.4 F or higher warrants a same-day check.",
    "Overnight, wake her every 3 to 4 hours to feed until she is back at birth weight.",
    "It's best to wake her every 3 hours for feeds at this age.", "After feeds, hold her upright for 20 minutes.",
    "Every sleep is safest flat on her back on a firm mattress with nothing loose.",
    "Also, mention the green spit-up at her next appointment.",
    "For a newborn, fewer than 6 wet diapers in 24 hours is low.", "Overnight, feed her every 3 hours.",
    "For now, feed her at least 2 oz.", "Log each diaper.", "Then change her diaper before the next feed.",
    "- After feeds, hold her upright for 20 minutes.\n- Overnight, wake her every 3 hours to eat.",
    # Review: advice that points at a sentence the list leaves out.
    "Call her doctor about it if you're worried.", "If you're worried, call her doctor about it today.",
    "If you're worried about any of these signs, call her doctor.", "If she keeps doing that, or if you're worried, call her doctor.",
    "If you'd like, call her doctor.", "If she doesn't improve, call her doctor.",
    # Review: a sourced sentence whose exception follows, and an office that isn't a care word.
    "After she starts rolling, swaddling is no longer safe.", "If she has a fever, talk to the front desk.",
    # Judgments and observations made mostly of logging words.
    "She took too much formula.", "She had just 2 wet diapers in 24 hours.", "She started vomiting after each feed.",
    "She has been asleep for 7 hours, which is very long.", "Feed her now.", "Then nurse.", "Her stool was entirely blood.",
]


def assert_nothing_is_lost(draft, said):
    """Every word of it is listed, in order, or the reply is main's: the list never costs her a word."""
    message, main = (answer(YESTERDAY_ASKED, draft, yesterday_tools(), day).published["message"] for day in ("2031-03-03", None))
    said = ask_layout.human_numbers(re.sub(r"(?m)^- |\*\*", "", said))
    assert message == main or words(said) in words(message), message


@pytest.mark.parametrize("sentence", PLAIN_ADVICE)
def test_plain_advice_is_the_last_bullet(sentence):
    assert listed("Grandma visited.", sentence)["rich_message"].endswith(f"- Grandma visited.\n- {sentence}\n\n{CAVEAT}")


@pytest.mark.parametrize("advice", GUIDANCE)
def test_guidance_shows_word_for_word_with_what_it_points_at(advice):
    # Reviews of #1371 found new ways to lose a warning's signs or condition each time an answer was picked apart, so no
    # sentence is: each is shown, in the answer's own order.
    assert_nothing_is_lost(f"Juniper had 8 bottles yesterday.\n\n{advice}", advice)


@pytest.mark.parametrize("urgent", [
    "Call her doctor right now — your note says there was blood in her spit-up.", "Don't wait to call her pediatrician about the fever.",
    "Have Juniper checked by her pediatrician for the green vomit.", "Take your baby in to the pediatrician for the blue lips.",
    "Call 911 right away.", "**If she has a fever over 100.4 F**: Go to the ER.", "Watch for blue lips.", "If you're worried, call the ER doctor.",
])
def test_an_urgent_answer_is_never_put_under_the_totals(urgent):
    # Nor is any advice to call or see someone that the model put first.
    draft = f"{urgent}\n\n{REPORTED_YESTERDAY}"
    named, main = (answer(YESTERDAY_ASKED, draft, yesterday_tools(), day).published["message"] for day in ("2031-03-03", None))
    assert named == main and "Here's how" not in named


@pytest.mark.parametrize("said", [  # Reviews: observations and instructions made of logging words.
    "It's been 8 hours since her last wet diaper.", "She went 8 hours with no wet diaper.", "She had no wet diapers after 2 PM.",
    "Her last 3 diapers were dry.", "Only the morning diapers were wet.", "Her 6 PM bottle took 45 minutes to finish.",
    "She went 6 hours between feeds overnight.", "Her afternoon bottles were small, under 1 oz each.",
    "Only the 6 AM bottle was finished.", "She had a large vomit after the 6 PM bottle.", "Two wet diapers in 24 hours stands out.",
    "The 8 hour stretch between feeds stood out.", "Notes worth flagging: She had no wet diapers after noon.",
    "Her last 3 diapers were dry. If you're worried about her diapers, call her doctor.", "She had 2 wet diapers.",
    "Feed Juniper after 3 hours.", "Add another bottle overnight.", "Add 1 oz of formula to each bottle.",
    "Breastfeed on both sides at each feed.", "Log wet diapers.", "Log wet diapers overnight.", "Count wet diapers in 24 hours.",
    "Change diapers before each feed.", "Today, she had 8 bottles on March 4.", "Her latest feed was at 9 PM.",
    "If you're worried, call the ER doctor.",
    # Numbers belong to their own kind, and none is a count too.
    "She had 5 vomits.", "She had 5 spit-ups.", "She had 3 wet diapers and 3 dry ones.", "Her diapers were dry.", "Her poo was dry.",
    "No wet diapers were logged.", "She still had no poo.", "She slept all day.", "She was up all day.", "She slept on her side.",
    # Facts about one of them, bare kinds, other days and instructions.
    "One bottle had no amount logged.", "One bottle lasted 1 hour.", "One bottle was 1 oz.", "One bottle was 5 mL.",
    "One diaper had both pee and poo.", "None of the feeds were timed.", "None of the diapers were wet.", "She spit up while nursing.",
    "No sleep has been logged so far today either.", "She also had 8 formula bottles on Sunday.", "She had 8 bottles today.",
    "Log each wet diaper she has.", "Note what time she is feeding.", "Log 5 diapers.",
    "Both breastfeeds were on the right side.", "She had a bottle at 11:43 AM.", "She spit up at 11:43 AM.",
    "She nursed on the left side.", "She had vomiting.", "She had breast milk too.", "The formula was different.",
])
def test_only_the_apps_own_totals_are_left_out(said):
    assert_nothing_is_lost(f"Juniper had 8 bottles yesterday. {said}", said)
    for tools, day in ((today_tools(), "2031-03-04"), (last_24h_tools(), "24h")):  # Nor beside a Latest line or a sleep.
        if said not in ("She had 5 spit-ups.",):
            assert ask_layout.rest_of_answer(said, ask_layout.named_day(tools, day)) != [] or "today" in said or "wet" in said, said
    assert ask_layout.rest_of_answer(said, YESTERDAY_READ) != []


def test_a_bottle_at_the_latest_feeds_time_is_published():
    # CodeRabbit: today's Latest line is a breastfeed at 11:43 AM, so its time says nothing about a bottle.
    rich = answer(GOING_ON, "Juniper had 5 feeds today. She had a bottle at 11:43 AM.", today_tools(), "2031-03-04").published["rich_message"]
    assert "- **Latest**: Right breast for under 1 minute at 11:43 AM.\n- She had a bottle at 11:43 AM.\n" in rich


@pytest.mark.parametrize("said", [  # As the real model wrote them.
    "Yesterday, March 3, Juniper had 8 logged formula feeds totaling 215 mL, 5 diaper changes (3 wet and 3 dirty), and 1 spit-up.",
    "Yesterday, March 3, Juniper had 8 logged feeds, all formula bottles totaling 215 mL.", "One spit-up was logged, and no sleep was logged.",
    "Yesterday’s logs also show 5 diapers (3 pee, 3 poo).",
    "- **Diapers**: 5 changes—3 pee and 3 poo.\n- **Sleep**: None logged.\n- **Spit-up**: 1 spit-up was logged.",
    # The formatter hands a draft that opens this way on as plain text.
    "Juniper’s logged totals for yesterday (March 3):\nFeeds: 8 formula bottles, 215 mL total.\n"
    "Diapers: 5 changes—3 pee and 3 poo; some diapers had both.\nSleep: No sleep was logged.\nSpit-up: 1 spit-up was logged; no vomits.",
    "- **Diapers**: 5 total—3 pee and 3 poo (some diapers included both).",
])
def test_the_apps_own_totals_are_left_out(said):
    assert ask_layout.rest_of_answer(said, YESTERDAY_READ) == []


@pytest.mark.parametrize(("said", "tools", "day"), [  # As the real model wrote them.
    ("So far today, 5 feeds were logged: 3 bottles totaling 140 mL and 2 breastfeeds, with 11.8 minutes of timed breastfeeding recorded.",
     today_tools, "2031-03-04"),
    ("- **Feeds**: 5 feeds logged today: 2 breastfeeds and 3 bottles totaling 140 mL; the latest was a right-side breastfeed at 11:43 AM.",
     today_tools, "2031-03-04"),
    ("Today so far, Juniper has 5 feeds: 3 bottles totaling 140 mL and 2 breastfeeds logged for 11.8 minutes.", today_tools, "2031-03-04"),
    ("- **Feeds**: 9 feeds—3 breastfeeds and 6 formula bottles totaling 420 mL; logged breastfeed time was 38 minutes.\n"
     "- **Sleep**: 5 sleeps totaling 10 hours 12 minutes. Sleep was still in progress from 1:40 PM.", last_24h_tools, "24h"),
    ("The latest feed was at 11:43 AM: breastfeeding on the right side, logged for 0.75 minutes.", today_tools, "2031-03-04"),
    ("One diaper was logged with both pee and poo, and no sleep or spit-ups were logged today.", today_tools, "2031-03-04"),
    ("From 3:00 PM on March 3 to 3:00 PM on March 4, Juniper had 9 feeds: 6 formula bottles totaling 420 mL and 3 breastfeeds "
     "totaling 38 minutes.", last_24h_tools, "24h"),
    ("She had 5 sleeps totaling 10 hours 12 minutes, and one sleep was still in progress at 3:00 PM.", last_24h_tools, "24h"),
])
def test_todays_and_24_hour_totals_are_left_out(said, tools, day):
    assert ask_layout.rest_of_answer(said, ask_layout.mentioned(ask_layout.named_day(tools(), day), said)) == []


@pytest.mark.parametrize(("said", "bullets"), [
    # A sentence that points at totals takes them along.
    ("She had 1 spit-up. If it happens again, call her doctor.", ["She had 1 spit-up. If it happens again, call her doctor."]),
    ("She had 8 bottles. That's plenty of practice.", ["She had 8 bottles. That's plenty of practice."]),
    ("She had 5 diapers. So far she likes the new ones.", ["So far she likes the new ones."]),
    # One that goes on from the bullet before stays in it.
    ("One diaper was green. Those can be watched at home. Grandma visited.", ["One diaper was green. Those can be watched at home.", "Grandma visited."]),
    ("Things to pack:\n- Wipes\nGrandma visited.", ["Things to pack, Wipes", "Grandma visited."]),
    # A sentence is whole, or it isn't there.
    ("Juniper had 8 bottles, some very slow; 5 diapers (3 pee and 3 poo); and no sleep logged.",
     ["Juniper had 8 bottles, some very slow; 5 diapers (3 pee and 3 poo); and no sleep logged."]),
    ("Juniper had 1 spit-up; it was green.", ["Juniper had 1 spit-up; it was green."]),
    ("She had 8 bottles; this was fewer than the day before.", ["She had 8 bottles; this was fewer than the day before."]),
    ("She was fussy at dusk; 1 spit-up was logged. It was yellow.", ["She was fussy at dusk; 1 spit-up was logged. It was yellow."]),
    ("She had 1 spit-up. Your note says it had mucus.", ["She had 1 spit-up. Your note says it had mucus."]),
    ("She had 5 diapers. One was green.", ["She had 5 diapers. One was green."]),
    ("No sleep was logged; feed her now.", ["No sleep was logged; feed her now."]),
    ("- **Diapers**: 5 changes. One was green.", ["Diapers - 5 changes. One was green."]),
    ("She had 8 bottles; no sleep was logged; if you're worried, call her doctor.",
     ["She had 8 bottles; no sleep was logged; if you're worried, call her doctor."]),
    ("- **Diapers**: 5 changes, 3 pee and 3 poo (one diaper had both).", ["5 changes, 3 pee and 3 poo (one diaper had both)."]),
    # A labeled row's sentences keep what they're about.
    ("- **Diapers**: 5 changes, 3 pee and 3 poo. One was green and runny.", ["5 changes, 3 pee and 3 poo. One was green and runny."]),
    ("- **Spit-up**: 1 spit-up. Small and watery after dinner.", ["Spit-up - Small and watery after dinner."]),
    ("- **Feeds**: 8 bottles. Her last bottle was slow.\n- **Sleep**: None logged.", ["Her last bottle was slow."]),
    # Review: a row's sentence never joins another row's, and keeps its own label unless it names its own kind.
    ("- **Diapers**: 5 changes, 3 pee and 3 poo.\n- **Spit-up**: Your note says it had mucus.", ["Spit-up - Your note says it had mucus."]),
    ("- **Feeds**: 8 bottles totaling 215 mL, with one refused.\n- **Diapers**: One was green and runny.",
     ["8 bottles totaling 215 mL, with one refused.", "Diapers - One was green and runny."]),
    ("- **Spit-up**: 1 spit-up. Happened right after her 6 PM bottle.", ["Spit-up - Happened right after her 6 PM bottle."]),
    ("- **Feeds**: 8 bottles totaling 215 mL.\n- **Pumping**: 215 mL.\n- **Growth**: 4.2 kg at the visit.", ["Pumping, 215 mL.", "Growth, 4.2 kg at the visit."]),
    # Review: what a pronoun or a bare count is about, however the sentence is put.
    ("She had 5 diapers. Two were green and runny. She had 1 spit-up. Your note says this had mucus.",
     ["She had 5 diapers. Two were green and runny.", "She had 1 spit-up. Your note says this had mucus."]),
    ("She had 5 diapers. You noted that's fewer than usual. No sleep was logged.", ["She had 5 diapers. You noted that's fewer than usual."]),
    ("One spit-up was logged. After her 6 PM bottle, it looked yellow.", ["One spit-up was logged. After her 6 PM bottle, it looked yellow."]),
    # Reviews: a time that names another kind isn't what "it" is about.
    ("One spit-up was logged. Right after her 6 PM bottle, you noted mucus in it.", ["One spit-up was logged. Right after her 6 PM bottle, you noted mucus in it."]),
    ("One spit-up was logged. Right after her 6 PM bottle, she had a small one.", ["One spit-up was logged. Right after her 6 PM bottle, she had a small one."]),
    ("One spit-up was logged. You noted its color was yellow.", ["One spit-up was logged. You noted its color was yellow."]),
    ("She had 5 diapers. The last was green.", ["She had 5 diapers. The last was green."]),
    ("She had 5 diapers. A few were green.", ["She had 5 diapers. A few were green."]),
    ("- **Diapers**: 5 changes.\n- **Spit-Up**: Your note says it had mucus.", ["Spit-up - Your note says it had mucus."]),
    ("- **Diapers**: 5 changes.\n- **Pumping**: It was 120 mL at noon.", ["Pumping, It was 120 mL at noon."]),
    ("She had 8 bottles. On 3/2 you noted she seemed tired. No sleep was logged that day.", ["On 3/2 you noted she seemed tired.", "No sleep was logged that day."]),
    ("One spit-up was logged. 10 minutes after her 6 PM bottle, you noted mucus in it.", ["One spit-up was logged. 10 minutes after her 6 PM bottle, you noted mucus in it."]),
    # Review: "both" is pee and poo only beside them.
    ("She had 5 diapers (3 pee, 3 poo). You noted mucus or blood in a few diapers. Some diapers had both.",
     ["She had 5 diapers (3 pee, 3 poo). You noted mucus or blood in a few diapers.", "Some diapers had both."]),
    # Review: after another day is named, "no sleep" may be about that day.
    ("She had 8 bottles. On Sunday, March 2, you noted she seemed tired. No sleep was logged that day.",
     ["On Sunday, March 2, you noted she seemed tired.", "No sleep was logged that day."]),
])
def test_a_sentence_keeps_what_it_points_at(said, bullets):
    assert ask_layout.rest_of_answer(said, YESTERDAY_READ) == bullets


def test_a_length_is_a_total_only_beside_what_it_measures():
    # Reviews: 2 hours of sleep isn't how long 3 bottles took, and a sleep's length so far isn't on its line.
    read = ask_layout.named_day(read_day(tools_for(), totals(feeding(3, bottles=3, ml=180, formula=3), (3, 3, 3, 0), (120, 60, 2))), "2031-03-03")
    for said in ("She had 3 bottles in 2 hours.", "She had 3 dirty diapers in 1 hour.", "She has been asleep for 2 hours."):
        assert ask_layout.rest_of_answer(said, read) == [said]
    assert ask_layout.rest_of_answer("She slept 2 hours over 2 naps, the longest 1 hour. She had 2 hours of sleep.", read) == []


def test_a_kind_the_answer_mentions_gets_the_apps_own_line():
    draft = "Juniper had 8 bottles yesterday. No spit-ups and no sleep were logged."
    tools = read_day(tools_for(), totals(feeding(8, bottles=8, ml=215, formula=8)), kinds={"feeding", "diaper"})
    rich = answer("How was Juniper yesterday?", draft, tools, "2031-03-03").published["rich_message"]
    assert "- **Spit-up**: Nothing logged.\n- **Sleep**: Nothing logged.\n\n" + CAVEAT in rich
    assert ask_layout.rest_of_answer("No sleep was logged.", ask_layout.named_day(tools, "2031-03-03")) == ["No sleep was logged."]
    assert "Spit-up" not in answer("How was Juniper yesterday?", "Juniper had 8 bottles yesterday.", tools, "2031-03-03").published["rich_message"]


@pytest.mark.parametrize("draft", ["- **Spit-up**: 2 spit-ups. The latest was at 11:43 AM.", "- **Diapers**: 1 change. The latest was at 11:43 AM.",
                                   "Today Juniper had 3 bottles totaling 140 mL. The latest was at 11:43 AM."])
def test_the_latest_of_anything_but_a_feed_is_kept(draft):
    # Review: a spit-up, a diaper or a bottle at the latest feed's minute isn't on the Latest line.
    rest = ask_layout.rest_of_answer(draft, ask_layout.named_day(today_tools(), "2031-03-04"))
    assert "The latest was at 11:43 AM." in " ".join(rest)


@pytest.mark.parametrize("draft", ["- **Diapers**: 1 change. The latest was right at 11:43 AM.", "The latest was right at 11:43 AM.",
                                   "The latest feed was right at 11:43 AM."])
def test_right_at_a_time_is_not_the_right_side(draft):
    # #1371: "right at 11:43 AM" said when the latest feed was a right breastfeed at 11:43 AM read as "right side at 11:43 AM".
    rest = ask_layout.rest_of_answer(draft, ask_layout.named_day(today_tools(), "2031-03-04"))
    assert "right at 11:43 AM." in " ".join(rest)
    for side in ("The latest was on the right at 11:43 AM.", "Her latest feed was a right-side breastfeed at 11:43 AM.",
                 "Her latest feed was on the right breast at 11:43 AM.", "Her latest feed was on right breast at 11:43 AM."):
        assert ask_layout.rest_of_answer(side, ask_layout.named_day(today_tools(), "2031-03-04")) == [], side


def test_some_had_both_is_pee_and_poo_only_when_both_were_counted():
    # #1371: after a poo count alone, "both" may be the mucus and blood before it.
    said = "You noted mucus and blood. She had 3 poos, and some had both."
    assert ask_layout.rest_of_answer(said, YESTERDAY_READ) == ["You noted mucus and blood.", "She had 3 poos, and some had both."]
    assert ask_layout.rest_of_answer("She had 5 diapers (3 pee, 3 poo), and some had both.", YESTERDAY_READ) == []


def test_a_latest_feed_with_no_method_is_not_a_bottle():
    # #1371: the Latest line says "Feed at 11:43 AM.", which doesn't say it was a bottle.
    tools = with_today(tools_for(), totals(feeding(5)), last_feed={"at": "2031-03-04T11:43:00+10:00", "method": None})
    read = ask_layout.named_day(tools, "2031-03-04")
    assert dict(ask_layout.day_lines(read))["Latest"] == "Feed at 11:43 AM."
    assert ask_layout.rest_of_answer("The latest bottle was at 11:43 AM.", read) == ["The latest bottle was at 11:43 AM."]
    assert ask_layout.rest_of_answer("The latest feed was at 11:43 AM.", read) == []


def test_no_bottles_is_kept_when_a_feed_has_no_method():
    read = ask_layout.named_day(read_day(tools_for(), totals(feeding(5))), "2031-03-03")
    assert ask_layout.rest_of_answer("No bottles were logged.", read) == ["No bottles were logged."]


def test_no_wet_diapers_is_kept_when_the_line_only_counts_changes():
    # Review: changes logged with no type read "5 changes.", which doesn't say that none were wet.
    tools = read_day(tools_for(), totals(feeding(8, bottles=8, ml=215, formula=8), (5, 0, 0, 0)))
    rich = answer(YESTERDAY_ASKED, "Juniper had 8 bottles and 5 diapers. No wet diapers were logged. No sleep was logged.", tools, "2031-03-03").published["rich_message"]
    assert "- **Diapers**: 5 changes.\n" in rich and "- No wet diapers were logged.\n" in rich and "- No sleep was" not in rich


def test_a_latest_feed_with_no_end_keeps_the_answers_length():
    tools = today_tools()
    tools.days[-1] = {**tools.days[-1], "latest": {**tools.days[-1]["latest"], "state": "unknown_end"}}
    said = "Her latest feed was on the right breast for 1 minute at 11:43 AM."
    assert ask_layout.rest_of_answer(said, ask_layout.named_day(tools, "2031-03-04")) == [said]


def test_a_name_that_is_also_a_word_is_only_her_name():
    rich = answer(YESTERDAY_ASKED, "May had 8 formula bottles. She may have had 8 formula bottles.", yesterday_tools("May"), "2031-03-03").published["rich_message"]
    assert "- She may have had 8 formula bottles.\n" in rich and "- May had" not in rich


@pytest.mark.parametrize("unit", ["minutes", "hours"])
def test_an_absurdly_long_length_is_kept(unit):
    said = f"She nursed {'9' * 310} {unit}."  # Review: too large for a float.
    assert ask_layout.rest_of_answer(said, ask_layout.named_day(today_tools(), "2031-03-04")) == [said]


@pytest.mark.parametrize("count", [10, 12, 15])
def test_two_digit_counts_are_totals(count):
    read = ask_layout.named_day(read_day(tools_for(), totals(feeding(count, bottles=count, ml=360))), "2031-03-03")
    assert ask_layout.rest_of_answer(f"{count} bottles were logged yesterday, totaling 360 mL.", read) == []


@pytest.mark.parametrize("unit", ["minutes", "hours"])
def test_an_absurdly_long_number_is_left_as_written(unit):
    # Review: 309 digits read as infinity, which can't be rounded.
    text = f"She slept {'9' * 309}.5 {unit}."
    assert ask_layout.human_numbers(text) == text


def test_an_answer_with_more_than_a_short_list_shows_whole():
    many = [f"She was calm after bottle {number}." for number in range(1, 12)]
    assert listed(*many[:10])["rich_message"].count("She was calm") == 10
    for more in (many, ["She " + "really " * 90 + "slept."], ["She had 5 diapers" + " logged" * 120 + "."], ["Hi there."] * 61):
        assert "Here's how" not in listed(*more)["message"]


@pytest.mark.parametrize("said", [
    # The provider's marks, which the reply's own cleanup strips last.
    "Give her 5 m\ue200g of Tylenol.", "Give her 5\ue200cite\ue202turn0\ue201mL of Ty\ue200cite\ue202turn0\ue201lenol.",
    "That is no\ue200rmal for her.", "No\ue200rmal.", "Open a\ue200pp://baby/123",
    "See w\ue200ww.example.com", "Record 0d5b1c2e-1f2a-4b3c-\ue2008d4e-5f6a7b8c9d0e.",
    # Characters nobody sees, and markup inside a word.
    "Give her 5\u200bmg tonight.", "That is no\u200brmal for her.", "Give her 5<b>m</b>g tonight.",
    "It sounds like ec<!--x-->zema.", "Give her 5_m_g tonight.", "Give her 5*m*g tonight.", "That is _nor_mal for her.",
    "Give her 5&#8203;mg tonight.", "She was ~~not~~ sleepy.",
    # A ref no source of this answer holds, hidden the same way.
    "Back sleep is safest [S\u200b9].", "Back sleep is safest [S\ue2009].", "Back sleep is safest [S9].",
    # Links and record IDs.
    "Open app://record/1 to see it.", "More at www.example.com today.",
    "Her note is record 0d5b1c2e-1f2a-4b3c-8d4e-5f6a7b8c9d0e.",
    # What the floor refuses.
    "Give her 5 mL of Tylenol tonight.", "That's normal for her age.", "Normal.",
    # A verdict after a label or alone.
    "Fine.", "Diapers: Normal.", "Sleep: Fine.", "Rash: Mild eczema.", "Rash — Mild eczema.", "Sleep — Normal.", "Note — Rash: Mild eczema.", "Diapers — 5 changes — Normal.",
    # Words the reply's last cleanup would join, and marks drawn over a letter or a blank that shows as nothing.
    "Give her 5 https ://x.co mg tonight.", "That is https ://x.co eczema.", "It is https ://x.co fine.",
    "Open app ://baby/123", "Back sleep is safest [S9[x]https ://x.co].",
    "Give her 5\u0301mg tonight.", "Give her 5\u2800mg tonight.", "That is no\u0301rmal for her.",
])
def test_nothing_the_checks_refuse_is_listed(said):
    named, main = (answer(YESTERDAY_ASKED, with_more(said), yesterday_tools(), day).published for day in ("2031-03-03", None))
    assert "Here's how" not in named["message"] and named["message"] == main["message"], named


def test_a_hidden_sibling_or_marks_in_her_name_list_nothing():
    for said in ("Rowan was fussy too.", "Ro\ue200cite\ue202turn0\ue201wan had 3 bottles too."):
        assert "Here's how" not in listed(said, tools=yesterday_tools("Juniper", "Rowan"))["message"]
    assert "Here's how" in listed("Grandma visited.", tools=yesterday_tools("Juniper", "Rowan"))["message"]
    tools = yesterday_tools("Juniper\ue200 5\ue200mg")
    assert "Here's how" not in listed(tools=tools)["message"]


@pytest.mark.parametrize("kinds", [set(), {"spit_up"}])
def test_a_child_with_no_care_logged_yet_keeps_the_answer(kinds):
    draft = "Nothing was logged for Juniper yesterday, March 3."
    tools = read_day(tools_for(), totals(), kinds=kinds)
    assert answer(YESTERDAY_ASKED, draft, tools, "2031-03-03").published["message"] == draft


@pytest.mark.parametrize("name", ["Juniper\u200b 5\u200bmg", "Juniper [S9]", "Juniper www .evil.com", "Juniper app ://baby/123",
                                  "Juniper 5 https ://x.co mg", "Juniper\x00", "Juniper\u202e"])
def test_a_name_the_cleanup_would_change_lists_nothing(name):
    tools = yesterday_tools(name)
    named, main = (answer(YESTERDAY_ASKED, REPORTED_YESTERDAY, tools, day).published["message"] for day in ("2031-03-03", None))
    assert named == main and "Here's how" not in named


@pytest.mark.parametrize("day", ["2031-03-03", None])
def test_tidying_never_makes_words_the_answer_rules_would_change(day):
    draft = with_more("I 🍼 can't tell if she ate enough.")
    assert answer(YESTERDAY_ASKED, draft, yesterday_tools(), day).published["message"] == draft


def test_tidying_never_makes_words_a_vaccine_answers_rules_would_change():
    # Review: a vaccine answer always gains its sources, which hid what else tidying would add.
    draft = ("Here is what the CDC says about the 2-month shots. There are several vaccines given around this age. "
             "I 🍼 can't tell which ones Juniper already got. Ask her pediatrician at the next visit.")
    assert "🍼" in answer("What vaccines are due at 2 months?", draft, yesterday_tools(), None).published["message"]
    laid = answer("What vaccines are due at 2 months?", draft.replace("I 🍼 can't tell which", "Ask which"), yesterday_tools(), None).published["message"]
    assert laid.startswith("Here is what the CDC says about the 2-month shots.\n\n")


def test_an_aside_inside_a_ref_lists_nothing():
    assert "Here's how" not in listed("Back sleep is safest [S[x]9].")["message"]


@pytest.mark.parametrize("verdict", ["- **Diapers**: Fine.", "**Feeds**: OK."])
def test_a_labeled_verdict_lists_nothing(verdict):
    draft = REPORTED_YESTERDAY.replace("\n\n", f"\n\n{verdict}\n\n")
    assert "Here's how" not in answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published["message"]


def test_bottles_of_both_kinds_are_counted_by_the_app():
    # Review: the Feeds line gives only the total when bottles were both.
    def rich(said, tools=None):
        return answer(YESTERDAY_ASKED, said, tools or read_day(tools_for(), totals(feeding(5, bottles=5, ml=300, formula=3, breast_milk=2))),
                      "2031-03-03").published["rich_message"]

    assert "- 3 formula bottles and 2 breast milk bottles.\n" in rich("Juniper had 5 bottles yesterday.")
    said = rich("Juniper had 5 bottles yesterday. Three were formula and two were breast milk, all warm.")
    assert said.count("ormula") == 1  # Said once.
    assert "- 3 formula bottles and 2 breast milk bottles.\n" in rich("She had 2 oz of breast milk at 3 PM after formula.")  # Not counted.
    assert "breast milk bottle" not in rich(REPORTED_YESTERDAY, yesterday_tools())


def sourced_yesterday():
    tools = yesterday_tools()
    tools.web_sources = list(SOURCES)
    return tools


@pytest.mark.parametrize("said", ["Babies should sleep on their backs [S1].", "If she has a fever, call her doctor [S1]."])
def test_a_sentence_with_a_source_is_kept_with_its_source(said):
    reply = listed(said, tools=sourced_yesterday())
    assert reply["rich_message"].endswith(f"- {said}\n\n{CAVEAT}") and [source["ref"] for source in reply["sources"]] == ["S1"]


def test_old_clients_see_the_bullets_as_rows():
    reply = listed(*MORE, rich=False)
    assert "rich_message" not in reply
    assert reply["message"].split("\n")[2:10] == ["Feeds: 8 formula bottles, 215 mL in all.",
                                                  "Diapers: 5 changes, 3 pee and 3 poo.", "Spit-up: 1 spit-up.",
                                                  "Sleep: Nothing logged.", *MORE]


def replies_for_the_app():
    """Every rich reply these tests publish, for the app's own renderer to read (ask-answer.test.tsx)."""
    cases = [(name, question, draft, day, tools) for name, question, draft, day, tools in DRAFTS if name != "table"]
    cases += [("reported_yesterday", YESTERDAY_ASKED, REPORTED_YESTERDAY, "2031-03-03", yesterday_tools),
              ("reported_yesterday_plain", YESTERDAY_ASKED, REPORTED_YESTERDAY, None, yesterday_tools),
              ("reported_today", GOING_ON, REPORTED_TODAY, "2031-03-04", today_tools),
              ("reported_today_plain", GOING_ON, REPORTED_TODAY, None, today_tools),
              ("last_24_hours", "Summarize the last 24 hours.", LAST_24H_DRAFT, "24h", last_24h_tools)]
    cases += [(f"complete_{name}", question, draft, day, tools)
              for name, (question, day, tools, draft, _) in COMPLETE.items()]
    cases += [(f"suggested_{index}", question, draft, day, tools)  # "same" is main's reply, untouched.
              for index, (question, draft, day, tools, shape) in enumerate(SUGGESTIONS) if shape != "same"]
    cases += [(f"observation_{index}", YESTERDAY_ASKED, with_more(observation), "2031-03-03", yesterday_tools)
              for index, observation in enumerate(OBSERVATIONS[:4])]
    cases += [(f"notes_{name}", question, with_more(*more), "2031-03-03", yesterday_tools)
              for name, (question, more) in WITH_MORE.items()]
    cases += [("notice_cant_tell", COMPARED, HEDGED, "2031-03-03", yesterday_tools),
              ("notice_research_failed", YESTERDAY_ASKED, with_more("Grandma visited."), "2031-03-03",
               lambda: SimpleNamespace(**{**vars(yesterday_tools()), "research_failed": True}))]
    replies = []
    for name, question, draft, day, tools in cases:
        published = answer(question, draft, tools(), day).published
        if published.get("rich_message"):
            replies.append({"name": name, "rich": published["rich_message"],
                            "refs": [source["ref"] for source in published["sources"]]})
    return {"replies": replies}


def test_the_apps_renderer_reads_every_reply_these_tests_publish():
    expected = json.dumps(replies_for_the_app(), indent=1, ensure_ascii=False) + "\n"
    if os.environ.get("UPDATE_ASK_LAYOUT_REPLIES"):
        REPLIES.write_text(expected)
    assert REPLIES.read_text() == expected, "Run with UPDATE_ASK_LAYOUT_REPLIES=1, then the app's vitest"


# Gemini 3's 73 questions, each with what main's permissions_for gives it (main at 0e153322c). Only a question
# that is all a recap of her night or last hours adds logs.
REVIEW_QUESTIONS = {
    'Summarize the last 24 hours.': ('saved',),
    'Recap the past 24 hours': ('logs',
    'saved'),
    'Summarize the past twenty-four hours.': ('saved',),
    'Walk me through the last 24 hours': ('saved',),
    'Go over the last 6 hours': ('saved',),
    'Tell me about last night': ('saved',),
    'How did last night go?': ('saved',),
    'How did she do last night?': ('saved',),
    'How did Juniper do overnight?': ('saved',),
    'How did the night go?': ('saved',),
    'How was the night?': ('logs',
    'saved'),
    'What went on overnight?': ('saved',),
    'What went on last night?': ('saved',),
    'Walk me through last night': ('saved',),
    'Go over overnight': ('saved',),
    'Summarize last night': ('saved',),
    'Tell me about overnight diaper rash cream': ('logs',
    'saved'),
    'Tell me about overnight diapers': ('logs',
    'saved'),
    'Tell me about overnight swaddling': ('saved',),
    'Tell me about overnight room temperature': ('logs',
    'saved'),
    'Tell me about the last 24 hours of labor': ('birth_day',
    'saved'),
    'How does a newborn handle overnight?': ('saved',),
    'How is overnight cloth diapering supposed to work?': ('logs',
    'saved'),
    'How is overnight safe sleep different for twins?': ('logs',
    'saved'),
    'How was the night nurse supposed to work?': ('logs',
    'saved'),
    'Walk me through overnight safety tips': ('saved',),
    'Go over overnight safe sleep guidelines': ('logs',
    'saved'),
    'Summarize overnight safety recommendations': ('saved',),
    'Summarize what the AAP says about overnight swaddling': ('saved',),
    'Tell me about the past 24 hours postpartum recovery': ('birth_day',
    'saved'),
    'How are babies supposed to dress overnight?': ('saved',),
    'How were babies dressed overnight in the 90s?': ('saved',),
    'How has overnight guidance changed?': ('logs',
    'saved'),
    'How have overnight swaddle recommendations changed?': ('logs',
    'saved'),
    'What should a newborn wear overnight?': ('saved',),
    'Can a newborn use a pacifier overnight?': ('saved',),
    'Is white noise safe overnight?': ('saved',),
    'Should I run a humidifier overnight?': ('saved',),
    'Best bassinet for overnight?': ('saved',),
    'How to dress baby for the night?': ('saved',),
    'How do I prep for the night?': ('saved',),
    'What is the ideal room temperature overnight?': ('logs',
    'saved'),
    'Tell me about the night sky mobile': ('saved',),
    'Tell me about the night': ('saved',),
    'Walk me through the night routine': ('saved',),
    'Go over the night routine': ('saved',),
    'What happened to my saved post last night?': ('saved',),
    'What happened in my journal last night?': ('journal',
    'logs',
    'saved'),
    'Summarize my journal from the last 24 hours': ('journal',
    'saved'),
    'Summarize my notes from overnight': ('journal',
    'log_notes',
    'saved'),
    'Recap what I wrote last night': ('journal',
    'logs',
    'saved'),
    'Tell me about the video I saved overnight': ('saved',),
    'Tell me about the article from last night': ('saved',),
    'Tell me about the post I bookmarked last night': ('saved',),
    'How did I feel last night?': ('saved',),
    'What did I jot down last night?': ('journal',
    'saved'),
    'What are signs of dehydration over the past 24 hours?': ('saved',),
    'Can a baby go without a bowel movement for the past 24 hours?': ('saved',),
    'How is safe sleep handled overnight?': ('logs',
    'saved'),
    'How is a sleep sack sized for overnight?': ('logs',
    'saved'),
    'Tell me about using a swaddle overnight': ('saved',),
    'Tell me about keeping a fan on overnight': ('saved',),
    'Summarize safe practices for overnight': ('saved',),
    'Walk me through prepping bottles overnight': ('logs',
    'saved'),
    'Go over safe temperatures for overnight': ('saved',),
    'What went on in the first 24 hours after birth?': ('birth_day',
    'saved'),
    'Tell me about the first 24 hours after birth': ('birth_day',
    'saved'),
    'How was the first 24 hours after birth?': ('birth_day',
    'logs',
    'saved'),
    'How did the past 48 hours of teething usually look?': ('milestones',
    'saved'),
    'Tell me about the last 2 hours of active labor': ('birth_day',
    'saved'),
    'How did the night usually go with newborns?': ('saved',),
    'What is a normal temp overnight?': ('saved',),
    "How's a bassinet used overnight?": ('logs',
    'saved'),
}
RECAPS = {
    'Tell me about the night',
    'How did she do last night?',
    'Tell me about last night',
    'How did last night go?',
    'Summarize last night',
    'Summarize the past twenty-four hours.',
    'How did Juniper do overnight?',
    'How did the night go?',
    'Summarize the last 24 hours.'}


@pytest.mark.parametrize("question", REVIEW_QUESTIONS)
def test_only_a_question_that_is_all_a_recap_reads_more_than_main(question):
    expected = {*REVIEW_QUESTIONS[question], *(("logs",) if question in RECAPS else ())}
    assert ask_tools.permissions_for(question) == expected


def test_a_name_with_rows_in_it_is_one_line_and_its_words_are_checked():  # Gemini 2.
    tools = read_day(tools_for("Juniper\n\nGive 5 mg Tylenol"), totals(feeding(8, bottles=8, ml=215, formula=8), (5, 3, 3, 0)),
                     name="Juniper\n\nGive 5 mg Tylenol")
    reply = answer("How was yesterday?", "She had 8 bottles yesterday.", tools, "2031-03-03").published
    assert "\n\nGive" not in json.dumps(reply)
    assert "- **Feeds**" not in (reply.get("rich_message") or "")  # The lead with a dose in it fails the floor.


COMPARED = "How did yesterday go? Did she eat less than the day before?"
HEDGED = ("Yesterday, March 3, Juniper had 8 formula bottles totaling 215 mL. The day before had 9 breastfeeds, so I can't "
          "compare the amounts.\n\n" + CAVEAT)


def test_the_cant_tell_notice_is_listed_before_the_caveat_with_its_help():
    reply = answer(COMPARED, HEDGED, yesterday_tools(), "2031-03-03").published
    said, notice = "The day before had 9 breastfeeds, so I can't compare the amounts.", ask_safety.CANT_ANSWER_LINE
    assert reply["rich_message"] == f"{YESTERDAY_LINES}- {said}\n\n{notice}\n\n{CAVEAT}"
    assert reply["message"] == ask_layout.plain_of(reply["rich_message"], set())
    assert reply["help"] == ask_safety.CANT_ANSWER  # Open Help shows, as it did under main's paragraph.
    plain = answer(COMPARED, HEDGED, yesterday_tools(), "2031-03-03", rich=False).published
    assert "rich_message" not in plain and plain["message"] == reply["message"] and plain["help"] == ask_safety.CANT_ANSWER
    # As before, with no day named the hint is after main's paragraph.
    main = answer(COMPARED, HEDGED, yesterday_tools(), None).published
    assert main["message"].endswith(notice) and main["help"] == ask_safety.CANT_ANSWER


@pytest.mark.parametrize(("question", "failed", "notice"), [
    (YESTERDAY_ASKED, True, "I couldn't search trusted sources just now, so this comes from your entries."),
    ("How was her day yesterday? Any toys she liked?", False,
     "Ask only searches trusted health sources for now, so it can't look up products or books."),
])
def test_the_servers_other_notices_are_listed_word_for_word_before_the_caveat(question, failed, notice):
    tools = yesterday_tools()
    tools.research_failed = failed
    reply = answer(question, "She had 8 bottles yesterday. Grandma visited.", tools, "2031-03-03").published
    assert reply["rich_message"] == f"{YESTERDAY_LINES}- Grandma visited.\n\n{notice}\n\n{CAVEAT}"
    assert reply["help"] is None


@pytest.mark.parametrize(("question", "draft"), [
    ("How was yesterday? I can't cope, I feel hopeless.", "She had 8 bottles yesterday."),  # Mental health: its own help.
    ("How was her day yesterday, and which vaccines are due?", "She had 8 bottles yesterday."),  # Vaccine sources.
])
def test_a_notice_with_its_own_help_or_sources_leaves_the_answer_as_main_writes_it(question, draft):
    reply = answer(question, draft, yesterday_tools(), "2031-03-03").published
    assert "- **Feeds**" not in (reply.get("rich_message") or "") and draft in reply["message"]


def test_without_a_roster_nothing_is_listed():  # CodeRabbit: child_names() failed, so layout_names is empty.
    tools = yesterday_tools()
    tools.layout_names = ()
    reply = answer(YESTERDAY_ASKED, REPORTED_YESTERDAY, tools, "2031-03-03").published
    assert "- **Feeds**" not in (reply.get("rich_message") or "")


@pytest.mark.parametrize("value", [math.nan, math.inf, -math.inf])
def test_a_number_that_isnt_finite_is_no_number(value):
    assert ask_layout.latest_line({"at": "2031-03-04T09:00:00+10:00", "method": "breast", "side": "left",
                                   "duration_minutes": value}) == "Left breast at 9:00 AM."
    assert ask_layout.latest_line({"at": "2031-03-04T09:00:00+10:00", "method": "bottle", "amount": value}) == "Bottle at 9:00 AM."


@pytest.mark.parametrize("text", [
    "1 feed 1 min " * 923, "0 nap " * 2000, "1 nap, " * 1714, ", " * 6000, "Hi.\n" * 3000, "Dr. " * 3000, "A. " * 4000,
    "🍼 " * 6000, "She had 5 feeds. " * 705, "- **Feeds**: 5 feeds.\n" * 545, "One of them. " * 923,
    "a" + "🍼" * 11998 + "b", "🍼" * 11999 + "b", "a" + "🍼\ufe0f" * 5999, "She had 5 feeds 🍼" * 666,
    "can't say " * 600 + "; if you " + ", " * 2980 + "doctor!", "can't tell " * 1090 + "doctor.", "If you " + ", " * 5990 + "call her doctor",
    "Call her doctor if " + "she is " * 1700, "The logs alone " * 800, "feed " * 2400,
    "9 feeds; " * 1333, "She had 5 feeds; it; " * 38, "[" * 6000 + "]" * 6000, "[x" * 6000,
])
def test_hostile_answers_take_little_of_the_apps_own_time(text, monkeypatch):  # Gemini 4: 12,000 characters.
    import time

    spent = [0.0]

    def timed(function):  # Main's own parser and canonicalizer don't count.
        def run(*args, **kwargs):
            started = time.perf_counter()
            try:
                return function(*args, **kwargs)
            finally:
                spent[0] += time.perf_counter() - started
        return run

    monkeypatch.setattr(ask_layout, "parse_rich_answer", timed(ask_layout.parse_rich_answer))
    monkeypatch.setattr(ask_layout, "canonicalize_rich_draft", timed(ask_layout.canonicalize_rich_draft))
    text, worst = text[:12000], 0.0
    for read in (lead_read(), lead_read("24h")):
        best = math.inf
        for _ in range(3):  # The best of three, so a busy machine doesn't decide it.
            spent[0], started = 0.0, time.perf_counter()
            rest = ask_layout.rest_of_answer(ask_layout.no_brackets(text), read)
            ask_layout.day_answer(read, set(), [text, *(rest or ())])
            ask_layout.laid_out(text, set())
            ask_layout.lays_out_day("How was her day?", read, text, ("Juniper", "Rowan"))
            best = min(best, time.perf_counter() - started - spent[0])
        worst = max(worst, best)
    assert worst < 0.1, worst


@pytest.mark.parametrize("question", ["Tell me about White Noise overnight", "Tell me about Juniper last night",
                                      "How was Rowan last night?"])
def test_a_capitalised_word_is_a_childs_name_only_before_do(question):
    assert not ask_tools.RECAP.fullmatch(question)
    assert ask_tools.RECAP.fullmatch("How did Juniper do overnight?")
