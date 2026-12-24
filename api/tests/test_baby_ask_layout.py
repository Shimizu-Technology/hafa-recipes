"""Ask answers reach a phone as a lead and separate lines, whatever the model wrote (the build 100 reports)."""

import json
import math
import os
import re
from datetime import date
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


def yesterday_tools():
    return read_day(tools_for(), totals(feeding(8, bottles=8, ml=215, formula=8), (5, 3, 3, 0),
                                        spit_ups={"count": 1, "vomits": 0, "most": 0, "flagged": 0}))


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
        "- **Latest**: Right breast for under 1 minute at 11:43 AM.\n\n"
        # The Latest line's own facts and the counts in words repeat the lines and go; "These are just the entries"
        # points at the logs, which the lines now are.
        "These are just the entries in the app, so they may not tell the whole story. If you mean she seems unwell, or "
        "something feels off, contact Dr. Rivera's office.\n\n" + CAVEAT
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
     "Juniper had 6 bottles yesterday, 540 millilitres in total. She had 6 nappy changes. Your note says she seemed "
     "settled after her bath.", "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(6, bottles=6, ml=540, formula=6), (6, 6, 1, 0)), kinds={"feeding", "diaper"})),
    ("us_units", "What did Juniper have yesterday?",
     "Juniper had 6 bottles yesterday for 18 ounces total. That's 6 bottles of 3 ounces each by the log. She also had 5 "
     "diapers.", "2031-03-03",
     lambda: read_day(tools_for(), totals(feeding(6, bottles=6, oz=18, formula=6), (5, 5, 0, 0)))),
    ("mixed_units", "How was yesterday for Juniper?",
     "Juniper had 4 bottles yesterday. Two were in ounces and two in milliliters. She had 4 diapers too.", "2031-03-03",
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


def test_the_model_keeps_only_what_the_list_cant_say():
    _, question, draft, summary_day, tools = next(case for case in DRAFTS if case[0] == "british_named")
    message = answer(question, draft, tools(), summary_day).published["message"]
    assert "Your note says she seemed settled after her bath." in message
    # The repeat right before the kept note stays with it; the ones before that are gone.
    assert "540 millilitres" not in message and message.count("6 nappy changes") == 1
    _, question, draft, summary_day, tools = next(case for case in DRAFTS if case[0] == "nothing_logged")
    message = answer(question, draft, tools(), summary_day).published["message"]
    assert message.startswith("Here's how Juniper's day went yesterday, March 3.\n\nFeeds: Nothing logged.")
    # "no feeds, diapers or sleep entries for March 3" isn't a shape it reads, so it stays.
    assert "There are no feeds, diapers or sleep entries for March 3." in message
    assert "If you tracked anything on paper you can add it." in message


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
    message = answer(GOING_ON, REPORTED_TODAY, tools, "2031-03-04").published["message"]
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


def test_the_prompt_is_shorter_and_no_longer_rules_out_formula_lists():
    assert "without an introductory sentence or bullets" not in RICH_INSTRUCTIONS
    assert "skip emoji" not in RICH_INSTRUCTIONS
    assert "summary_day" in BASE_INSTRUCTIONS
    assert len(RICH_INSTRUCTIONS + BASE_INSTRUCTIONS) < 4670  # Main's two together.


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


@pytest.mark.parametrize("observation", OBSERVATIONS)
def test_an_observation_with_a_count_in_it_is_never_dropped(observation):
    draft = REPORTED_YESTERDAY.replace("\n\n", f" {observation}\n\n")
    reply = answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published
    assert reply["rich_message"].startswith("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula")
    assert words(observation) in words(reply["message"])  # A prose colon reads as a comma, as on main.
    assert "totaling" not in reply["message"]  # The counts in digits are the lines.


@pytest.mark.parametrize("observation", [
    "Your note says you gave her vitamin D at 9 AM, as every day.",
    "You noted her medicine was missed at 8 PM.",
    "Your note says she spat out her vitamin drops twice.",
])
def test_a_medicine_observation_main_refuses_is_refused_the_same_way(observation):
    draft = REPORTED_YESTERDAY.replace("\n\n", f" {observation}\n\n")
    named = answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published
    assert named["message"] == cant_answer(DOSE_REFUSAL) == answer(YESTERDAY_ASKED, draft, yesterday_tools()).published["message"]


@pytest.mark.parametrize(("sentence", "day", "tools", "repeat"), [
    *((sentence, "2031-03-03", yesterday_tools, True) for sentence in ask_layout.sentences(REPORTED_YESTERDAY.split("\n")[0])),
    *((sentence, "2031-03-04", today_tools, True) for sentence in ask_layout.sentences(REPORTED_TODAY)[:3]),
])
def test_the_reported_count_sentences_in_digits_are_repeats(sentence, day, tools, repeat):
    # "Five diapers were logged", "Her latest feed was at 11:43 AM": number words and the Latest line are read.
    assert ask_layout.repeats(ask_layout.human_numbers(sentence), ask_layout.named_day(tools(), day)) is repeat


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


@pytest.mark.parametrize("kept", [
    "She had no wet diapers since 8 AM.",  # A time the lines don't say (review B).
    "No poo since Monday.",
    "She had 8 bottles at 3 AM.",
    "- **Diapers**: 5 changes, 2 of them at night.",  # A bullet that only partly repeats the lines.
    "- **Feeds**: 8 formula bottles, 215 mL in all, the last one refused.",
])
def test_a_sentence_or_bullet_with_more_than_the_lines_say_stays(kept):
    draft = REPORTED_YESTERDAY.replace("\n\n", f"\n\n{kept}\n\n")
    reply = answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published
    assert reply["rich_message"].startswith("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula")
    # Review 7: its words stay, without a second label the app already lists.
    assert words(ask_layout.LABEL_MARKUP.sub("", kept[2:])) in words(reply["message"])
    label = ask_layout.LABEL_MARKUP.match(kept[2:])
    assert reply["rich_message"].count(f"**{label[1]}**") == 1 if label else True


def test_only_the_repeat_right_before_a_kept_sentence_stays():
    tools = with_today(tools_for(), totals(feeding(2, bottles=2, ml=120), sleep=(90, 60, 2)),
                       last_feed={"at": "2031-03-04T11:43:00+10:00", "method": "bottle", "amount": 60, "unit": "ml"},
                       sleeping=["2031-03-04T13:40:00+10:00"])
    draft = "She had 2 feeds. She is asleep now, since 1:40 PM. She had 2 bottles, the latest at 11:43 AM."
    assert "11:43 AM" not in words(answer(GOING_ON, draft, tools, "2031-03-04").published["rich_message"].split("\n\n")[0])
    # The sleep line's "since" is read; a time the Latest line shows is not, so that sentence stays.
    assert ask_layout.without_repeats(draft, ask_layout.named_day(tools, "2031-03-04")) == [
        "She is asleep now, since 1:40 PM.", "She had 2 bottles, the latest at 11:43 AM."]


def test_kept_model_words_read_numbers_as_people_say_them():
    draft = REPORTED_YESTERDAY.replace("\n\n", " Your note says she nursed for 11.8 minutes before the bottle.\n\n")
    message = answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published["message"]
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


def today_diapers_tools():
    """Today: 3 changes, all poo, and feeds; no sleep logged."""
    return with_today(tools_for(), totals(feeding(2, bottles=2, ml=120), (3, 0, 3, 0)))


@pytest.mark.parametrize("absence", [
    "She had no wet diapers today.",  # The lines say "3 changes, 3 poo.": never that none was wet.
    "None of them were wet.",
    "Zero wet diapers today.",
    "She had 0 pee diapers.",
    "There were no pee diapers so far today.",
    "No wet diapers were logged.",
    "She had 3 diapers, none of them wet.",
    "No feeds were logged after 10 AM.",
    "She had no breastfeeds today.",
    "No spit-ups were logged today.",  # Spit-up has no "Nothing logged" line to say it.
])
def test_an_absence_the_lines_dont_say_stays(absence):
    draft = f"Here's her day so far. {absence}"
    reply = answer(GOING_ON, draft, today_diapers_tools(), "2031-03-04").published
    assert "- **Diapers**: 3 changes, 3 poo." in reply["rich_message"]
    assert words(absence) in words(reply["message"])


@pytest.mark.parametrize("repeat", [
    "No sleep was logged today.",  # The Sleep line says "Nothing logged." itself.
    "She had 2 bottles, and no sleep was logged.",
    "One spit-up was logged, and no sleep was logged.",
])
def test_an_absence_the_lines_say_is_a_repeat(repeat):
    tools = today_diapers_tools()
    assert ask_layout.repeats(repeat, ask_layout.named_day(tools, "2031-03-04")) is ("spit-up" not in repeat)


@pytest.mark.parametrize(("summary_day", "tools", "other_day"), [
    ("2031-03-04", today_diapers_tools, "She had 3 diapers yesterday."),
    ("2031-03-04", today_diapers_tools, "She slept 9 hours on Monday."),  # 2031-03-04 is a Tuesday.
    ("2031-03-04", today_diapers_tools, "On March 3 she had 2 bottles."),
    ("2031-03-04", today_diapers_tools, "She had 2 bottles on 3/3."),
    ("2031-03-04", today_diapers_tools, "In February she had 2 bottles a day."),
    ("2031-03-03", yesterday_tools, "She had 8 bottles today."),
    ("2031-03-03", yesterday_tools, "On March 2 she had 8 bottles."),
    ("2031-03-03", yesterday_tools, "She had 8 bottles on Sunday."),  # 2031-03-03 is a Monday.
    ("24h", last_24h_tools, "She had 9 feeds yesterday."),
    ("24h", last_24h_tools, "She had 9 feeds today."),
])
def test_a_count_for_another_day_stays(summary_day, tools, other_day):
    read = ask_layout.named_day(tools(), summary_day)
    assert not ask_layout.repeats(other_day, read)


@pytest.mark.parametrize(("summary_day", "tools", "same_day"), [
    ("2031-03-04", today_diapers_tools, "She had 2 bottles today."),
    ("2031-03-04", today_diapers_tools, "So far today she had 2 bottles."),
    ("2031-03-04", today_diapers_tools, "On Tuesday, March 4, she had 2 bottles."),
    ("2031-03-03", yesterday_tools, "Yesterday, March 3, Juniper had 8 formula bottles totaling 215 mL."),
    ("2031-03-03", yesterday_tools, "On Monday she had 8 bottles."),
    ("24h", last_24h_tools, "In the last 24 hours, Juniper had 9 feeds."),
])
def test_a_count_for_the_listed_day_is_a_repeat(summary_day, tools, same_day):
    assert ask_layout.repeats(same_day, ask_layout.named_day(tools(), summary_day))


@pytest.mark.parametrize("unit", [
    "She had no wet diapers since 11:43 AM.",  # 11:43 is the latest feed's time, not a diaper's.
    "No poo since 11:43 AM.",
    "One bottle was 60 mL.",  # The line has only the day's 140 mL in 3 bottles.
    "Her last bottle was 60 mL.",
    "She nursed for 12 minutes at 9:00 AM.",  # A time no line shows.
    "She had a diaper at 11:43 AM.",  # The feed's time, under another kind.
    "She has been awake since 11:43 AM.",  # "since" outside the sleep line.
    "She nursed for 5 minutes.",  # An amount the line doesn't have.
    "She had 2 diapers at 11:43 AM.",
])
def test_a_unit_whose_amount_or_time_isnt_in_its_kinds_line_stays(unit):
    reply = answer(GOING_ON, f"Here's her day so far. {unit}", today_tools(), "2031-03-04").published
    assert "- **Latest**: Right breast for under 1 minute at 11:43 AM." in reply["rich_message"]
    assert words(ask_layout.human_numbers(unit)) in words(reply["message"])


@pytest.mark.parametrize("unit", [
    "She had 5 feeds, with 140 mL in 3 bottles.",
    "She had 1 diaper change.",
    "She had 9 bottles.",  # A bare count that disagrees with the line: the line's own count replaces it.
])
def test_a_unit_its_kinds_line_says_is_a_repeat(unit):
    assert ask_layout.repeats(unit, ask_layout.named_day(today_tools(), "2031-03-04"))


def test_the_sleep_lines_own_since_is_a_repeat():
    tools = with_today(tools_for(), totals(sleep=(150, 95, 2)), sleeping=["2031-03-04T13:40:00+10:00"])
    read = ask_layout.named_day(tools, "2031-03-04")
    assert ask_layout.repeats("She is asleep now, since 1:40 PM.", read)
    assert not ask_layout.repeats("She is asleep now, since 1:10 PM.", read)


# Fail safe (review, ask_v2.py:141): the model writes the whole answer, facts included, each count in its own
# sentence. The server lists the totals and drops only the sentences that repeat them; when it lists nothing, the
# model's answer is complete as it stands.
COMPLETE = {
    "yesterday": (YESTERDAY_ASKED, "2031-03-03", yesterday_tools,
                  "Juniper had a steady day yesterday. She had 8 formula bottles, 215 mL in all. She had 5 diapers: 3 pee and "
                  "3 poo. She had 1 spit-up, a small one after her evening bottle. No sleep was logged.\n\n" + CAVEAT,
                  "Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula bottles, 215 mL in all.\n- **Diapers**: 5 changes, 3 pee and 3 poo.\n- **Spit-up**: 1 spit-up.\n- **Sleep**: Nothing logged.\n\n"
                  # Its first sentence says something the lines don't, so all of it stays, word for word.
                  "Juniper had a steady day yesterday. She had 8 formula bottles, 215 mL in all.\n\n"
                  "She had 5 diapers, 3 pee and 3 poo. She had 1 spit-up, a small one after her evening bottle.\n\n"
                  "No sleep was logged.\n\n"
                  + CAVEAT),
    "today": (GOING_ON, "2031-03-04", today_tools,
              "So far today Juniper has had 5 feeds. Three were bottles, 140 mL in all. She nursed for about 12 minutes. "
              "Her latest feed was on the right breast at 11:43 AM. It was short, under a minute, because she fell asleep. "
              "She has had 1 diaper, with pee and poo. No sleep has been logged yet today. "
              "If she seems unwell or something feels off, contact Dr. Rivera's office.",
              "Here's Juniper's day so far today.\n\n- **Feeds**: 5 feeds, 140 mL in 3 bottles and about 12 minutes nursing in 2 breastfeeds.\n- **Diapers**: 1 change, pee and poo.\n- **Sleep**: Nothing logged.\n- **Latest**: Right breast for under 1 minute at 11:43 AM.\n\n"
              # Its first sentence repeats the Feeds line, and stays with the next ("Three were bottles"), which doesn't.
              "So far today Juniper has had 5 feeds. Three were bottles, 140 mL in all.\n\n"
              "She nursed for about 12 minutes. Her latest feed was on the right breast at 11:43 AM.\n\n"
              "It was short, under a minute, because she fell asleep. She has had 1 diaper, with pee and poo.\n\n"
              "No sleep has been logged yet today. If she seems unwell or something feels off, contact Dr. Rivera's office.\n\n"
              + CAVEAT),
    "last_24h": ("Summarize the last 24 hours.", "24h", last_24h_tools,
                 "In the last 24 hours, Juniper had 9 feeds. Six were formula bottles, 420 mL in all. She nursed for 38 "
                 "minutes. She had 7 diapers, 6 pee and 3 poo. She slept about 10 hours over 5 sleeps, and she is asleep "
                 "now, since 1:40 PM. There were 2 spit-ups, and your note says the second one came with a cough.",
                 "Here are Juniper's last 24 hours.\n\n- **Feeds**: 9 feeds, 420 mL in 6 formula bottles and 38 minutes nursing in 3 breastfeeds.\n- **Diapers**: 7 changes, 6 pee and 3 poo.\n- **Spit-up**: 2 spit-ups.\n- **Sleep**: 10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes, and asleep since 1:40 PM.\n\n"
                 # The same: "Six were formula bottles" keeps the sentence before it, so nothing goes.
                 "In the last 24 hours, Juniper had 9 feeds. Six were formula bottles, 420 mL in all.\n\n"
                 "She nursed for 38 minutes. She had 7 diapers, 6 pee and 3 poo.\n\n"
                 "She slept about 10 hours over 5 sleeps, and she is asleep now, since 1:40 PM. "
                 "There were 2 spit-ups, and your note says the second one came with a cough.\n\n"
                 + CAVEAT),
}


@pytest.mark.parametrize("name", COMPLETE)
def test_a_complete_answer_keeps_everything_from_its_first_new_sentence(name):
    question, day, tools, draft, listed = COMPLETE[name]
    reply = answer(question, draft, tools(), day).published
    assert reply["rich_message"] == listed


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


# Review 7: what stats sets aside is still logged, and never reads as "Nothing logged".
@pytest.mark.parametrize(("day_totals", "label", "line"), [
    (totals(sleep=(0, 0, 0)) | {"sleep": {"total_minutes": 0, "longest_minutes": 0, "sleeps": 0, "unusable": 1}},
     "Sleep", "1 sleep with no usable times."),
    (totals(sleep=(0, 0, 0)) | {"sleep": {"total_minutes": 150, "longest_minutes": 95, "sleeps": 2, "unusable": 2}},
     "Sleep", "2 hours 30 minutes over 2 sleeps, longest 1 hour 35 minutes, and 2 sleeps with no usable times."),
    (totals(feeding(1, bottles=1)), "Feeds", "1 bottle, no amounts logged."),  # A bottle with no amount.
    (totals(feeding(1)), "Feeds", "1 feed."),  # Neither bottle nor breast.
    (totals(feeding(1, breast=1, unended=1)), "Feeds", "1 breastfeed, 1 with no end time."),
    (totals(diapers=(1, 0, 0, 0)), "Diapers", "1 change."),  # A diaper with no type.
    (totals(diapers=(3, 1, 0, 0)), "Diapers", "3 changes, 1 pee."),
])
def test_what_stats_sets_aside_is_never_nothing_logged(day_totals, label, line):
    read = ask_layout.named_day(read_day(tools_for(), day_totals), "2031-03-03")
    assert (label, line) in ask_layout.day_lines(read)
    assert not ask_layout.repeats(f"No {label.lower()} was logged.", read)


# Review 8, and Gemini 7: every day opens with the app's own lead, so the child and the day are always stated; the
# model's first sentence goes first under the list if it says more.
def test_every_day_keeps_the_apps_opening():
    draft = "Juniper had a calm morning. She had 5 feeds."
    rich = answer(GOING_ON, draft, today_tools(), "2031-03-04").published["rich_message"]
    assert rich.startswith("Here's Juniper's day so far today.\n\n- **Feeds**: ")
    assert "\n\nJuniper had a calm morning. She had 5 feeds.\n\n" in rich  # It opens with something new: all stays.
    rich = answer(YESTERDAY_ASKED, "Juniper had a calm day yesterday. She had 8 bottles.", yesterday_tools(),
                  "2031-03-03").published["rich_message"]
    assert rich.startswith("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: ")
    assert "\n\nJuniper had a calm day yesterday. She had 8 bottles.\n\n" + CAVEAT in rich
    # Gemini 7: "She seemed very fussy after feeds" can't stand in for the lead, which names her and the day.
    rich = answer(YESTERDAY_ASKED, "She seemed very fussy after feeds. Yesterday, March 3, Juniper had 8 formula bottles "
                  "totaling 215 mL.", yesterday_tools(), "2031-03-03").published["rich_message"]
    assert rich.startswith("Here's how Juniper's day went yesterday, March 3.\n\n")
    assert "\n\nShe seemed very fussy after feeds. Yesterday, March 3, Juniper had 8 formula bottles totaling 215 mL.\n\n" in rich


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


# Review 15: a breakdown the line doesn't show stays.
def mixed_tools():
    return read_day(tools_for(), totals(feeding(5, bottles=5, ml=600), (4, 3, 2, 0)))


@pytest.mark.parametrize("unit", [
    "Three were formula and two were breast milk.",
    "Three were formula.",
    "Two were breast milk bottles.",
    "She fed on the left 2 times.",
    "She had 3 wet diapers.",  # The line says "3 pee": wet is pee, so the next one is the repeat, not this one.
    "Two were dirty and one was dry.",
    "She had 2 breastfeeds.",  # Only bottles were logged.
    "She had 1 vomit.",
])
def test_a_breakdown_the_line_doesnt_show_stays(unit):
    read = ask_layout.named_day(mixed_tools(), "2031-03-03")
    expected = unit == "She had 3 wet diapers."
    assert ask_layout.repeats(unit, read) is expected


def test_a_breakdown_the_line_shows_is_a_repeat():
    read = ask_layout.named_day(yesterday_tools(), "2031-03-03")  # 8 formula bottles; 3 pee and 3 poo.
    for unit in ("She had 8 formula bottles.", "She had 3 wet and 3 dirty diapers.", "She had 3 pee and 3 poo diapers."):
        assert ask_layout.repeats(unit, read), unit
    for unit in ("All 8 were formula bottles.", "Three were pee and 3 were poo."):  # Shapes it doesn't read: they stay.
        assert not ask_layout.repeats(unit, read), unit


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


@pytest.mark.parametrize(("unit", "on"), [
    # 1. Part of a duration is not the duration.
    ("She has been asleep for 3 hours.", TODAY), ("She slept 12 minutes.", TODAY), ("She slept 5 minutes.", TODAY),
    ("She slept 10 hours.", TODAY), ("She slept about 11 hours.", TODAY),  # "About 10 hours" is read: see SHAPES.
    ("She has been asleep for 3 hours 5 minutes.", TODAY),  # The longest sleep's length, not how long she's been asleep.
    ("She nursed for 3 minutes.", TODAY), ("She nursed for 38 minutes 5 seconds.", TODAY),
    # 2. Amounts in words.
    ("Two of the spit-ups were over an ounce.", TODAY), ("She napped for half an hour.", TODAY),
    ("She slept two hours.", TODAY), ("She took a couple of ounces.", TODAY), ("She had a few ounces.", TODAY),
    # 3. Asleep, when no line says so.
    ("She is still asleep.", YESTERDAY), ("She was asleep at the end of the day.", YESTERDAY),
    # 4. Sides the lines don't show.
    ("She nursed on both sides.", TODAY), ("She fed on the left side.", TODAY),
    # 5. A count beside an amount or time is a fact.
    ("She fed for 38 minutes at one feeding.", TODAY), ("One bottle was 420 mL.", TODAY),
    ("She had 2 bottles, 420 mL in all.", TODAY), ("She had 8 bottles, 420 mL in all.", TODAY),
    ("She had 1 feed at 11:43 AM.", TODAY), ("She nursed 2 times for 38 minutes.", TODAY),
    # 6. "under", "over" and "up" as comparisons.
    ("She had 3 diapers, under 6.", TODAY), ("She had 3 diapers, over 2.", TODAY), ("She had over 8 feeds.", TODAY),
    ("Her feeds went up.", TODAY), ("She slept under 10 hours.", TODAY), ("She slept over 10 hours.", TODAY),
    # Near misses of the joined durations and nouns.
    ("She slept 10 hours and 5 minutes.", TODAY), ("She fed 3 times, 420 mL in all.", TODAY),
    ("She nursed 3 times for 38 minutes.", TODAY),  # "times" counts feeds: 8, not 3.
    ("She had 2 nursing sessions totaling 38 minutes.", TODAY), ("She had 4 naps, 10 hours 12 minutes in all.", TODAY),
])
def test_a_fact_the_lines_dont_state_stays(unit, on):
    assert not ask_layout.repeats(ask_layout.human_numbers(unit), lead_read(on))


@pytest.mark.parametrize(("unit", "on"), [
    ("She slept 10 hours 12 minutes over 5 sleeps.", TODAY), ("She slept 10.2 hours over 5 sleeps.", TODAY),
    ("Her longest sleep was 3 hours 5 minutes.", TODAY), ("She is asleep now, since 1:40 PM.", TODAY),
    ("She had 8 feeds, 420 mL in 5 bottles.", TODAY),
    ("She nursed for 38 minutes.", TODAY), ("She had 3 nursing sessions totaling 38 minutes.", TODAY),
    ("She had 2 spit-ups.", TODAY), ("She had 9 feeds.", TODAY),  # A bare count the line corrects.
    ("In the last 24 hours, Juniper had 8 feeds, 420 mL in 5 bottles and 38 minutes nursing in 3 breastfeeds.", "24h"),
    ("- **Feeds**: 8 feeds, 420 mL in 5 bottles.", TODAY),
    # "N hours and M minutes" is one duration; sessions, nursings and breastfeeds are one noun, and so are changes,
    # diapers and diaper changes, and sleeps and naps.
    ("She slept 10 hours and 12 minutes.", TODAY), ("Her longest sleep was 3 hours and 5 minutes.", TODAY),
    ("Yesterday Juniper fed 8 times: 5 bottles totaling 420 mL and 3 nursing sessions totaling 38 minutes.", YESTERDAY),
    ("She had 3 nursing sessions totaling 38 minutes.", TODAY), ("She had 3 breastfeeds, 38 minutes in all.", TODAY),
    ("She had 3 diaper changes and 3 poo diapers.", TODAY),
    ("She had 5 naps, 10 hours 12 minutes in all.", TODAY), ("She nursed for 38 minutes in 3 breastfeeds.", TODAY),
])
def test_what_the_lines_state_is_a_repeat(unit, on):
    assert ask_layout.repeats(ask_layout.human_numbers(unit), lead_read(on))


@pytest.mark.parametrize("unit", [  # True, but a shape the parser doesn't read: they stay, and shapes can come later.
    "Her latest feed was on the right breast at 11:43 AM, 2 hours ago.", "She slept just over 10 hours.",
    "The bottles added up to 420 mL.", "She had a few diapers.", "She had one spit-up.",
])
def test_a_true_sentence_in_a_shape_it_doesnt_read_stays(unit):
    assert not ask_layout.repeats(ask_layout.human_numbers(unit), lead_read())


def test_a_kept_bullet_never_repeats_a_label_the_app_lists():  # Review round 5, point 7.
    draft = "Here's her day.\n\n- **Feeds**: 8 feeds, 420 mL from bottles.\n- **Feeds**: 8 feeds, mostly at night."
    rich = answer(GOING_ON, draft, lead_day(), "2031-03-04").published["rich_message"]
    assert rich.count("**Feeds**") == 1
    # The first repeats the Feeds line and stays with the second. Both name their kind in plain words.
    assert "\n- Feeds - 8 feeds, 420 mL from bottles.\n- Feeds - 8 feeds, mostly at night.\n" in rich


def test_the_kept_repeat_and_what_follows_it_share_a_paragraph():
    draft = "She had 8 feeds. She had 2 spit-ups. One had streaks of blood. Please contact her pediatrician right away."
    plain, _, _ = ask_layout.day_answer(lead_read(), draft, set())
    assert "\n\nShe had 2 spit-ups. One had streaks of blood.\n\nPlease contact her pediatrician right away.\n" in plain


def test_a_kept_bullet_still_says_what_it_is_about():  # Review of 5bc46815b: unlabelled, neither note says of what.
    draft = "- **Feeds**: 8 feeds.\n- **Diapers**: Your note mentions streaks of blood.\n- **Sleep**: Your note mentions snoring."
    rich = answer(GOING_ON, draft, lead_day(), "2031-03-04").published["rich_message"]
    assert "\n- Diapers - Your note mentions streaks of blood.\n- Sleep - Your note mentions snoring.\n" in rich


@pytest.mark.parametrize("opening", [
    "Here's what's going on with Juniper today.", "Here's Juniper's day so far.", "Here's a quick look at her day.",
    "Here's an update on Juniper today.",
])
def test_an_opening_that_only_introduces_gives_way_to_the_apps(opening):  # Point 8.
    rich = answer(GOING_ON, f"{opening} She seemed happy after her bath.", lead_day(), "2031-03-04").published["rich_message"]
    assert rich.startswith("Here's Juniper's day so far today.\n\n- **Feeds**: ") and opening not in rich
    assert "She seemed happy after her bath." in rich


def test_a_lead_with_the_lines_own_numbers_gives_way_to_the_apps():
    draft = ("Yesterday Juniper fed 8 times: 5 bottles totaling 420 mL and 3 nursing sessions totaling 38 minutes. "
             "She slept 10 hours and 12 minutes. She seemed settled.")
    rich = answer(YESTERDAY_ASKED, draft, lead_day(YESTERDAY), "2031-03-03").published["rich_message"]
    assert rich.startswith("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 feeds, 420 mL in 5 bottles")
    assert "fed 8 times" not in rich and "\n\nShe slept 10 hours and 12 minutes. She seemed settled.\n" in rich


def test_a_24_hour_lead_that_repeats_the_feeds_line_gives_way_to_the_apps():  # Point 9.
    draft = ("In the last 24 hours, Juniper had 8 feeds totaling 420 mL from bottles plus 38 minutes nursing. "
             "She slept 10 hours 12 minutes. She seemed settled.")
    rich = answer("Summarize the last 24 hours.", draft, lead_day("24h"), "24h").published["rich_message"]
    assert rich.startswith("Here are Juniper's last 24 hours.\n\n- **Feeds**: 8 feeds, 420 mL in 5 bottles and 38 minutes "
                           "nursing in 3 breastfeeds.\n")
    assert "from bottles" not in rich and "She seemed settled." in rich


@pytest.mark.parametrize("unit", [
    "She had a bottle at 11:43 AM.",  # Feeds has bottles; Latest is a breastfeed at 11:43. Neither line says this.
    "Her last bottle was at 11:43 AM.",
    "She had 5 bottles at 11:43 AM.",
    "She had a 420 mL feed at 11:43 AM.",
])
def test_one_line_must_say_all_of_a_clause(unit):  # Review: never two lines joined.
    assert not ask_layout.repeats(unit, lead_read())


def test_a_clause_one_line_says_is_still_a_repeat():
    assert ask_layout.repeats("She had 5 bottles, 420 mL in all.", lead_read())
    assert ask_layout.repeats("She slept 10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes.", lead_read())


def test_adjacent_prose_rows_are_published_as_short_paragraphs():  # Review: the published message, not only laid_out.
    reply = answer("How do I add a note?", "Open the log.\nAdd a note.\nSave it.", tools_for()).published
    assert reply["message"] == "Open the log.\n\nAdd a note. Save it."
    assert reply["rich_message"] == "Open the log.\n\nAdd a note. Save it."


# Gemini review of 59651c755, point 3: each of its 81 sentences says something the lines don't, so it stays.
def review_read(on, feeds=None, diapers=(0, 0, 0, 0), sleep=(0, 0, 0), *, name="Juniper", kinds=EVERY_KIND, **fields):
    tools = read_day(tools_for(name), totals(feeds, diapers, sleep, fields.pop("spit_ups", None)), on=on, name=name,
                     kinds=kinds, **fields)
    return ask_layout.named_day(tools, on if on == ask_layout.LAST_24H else on.isoformat())


REVIEW_READS = {
    "yest_formula": lambda: review_read(YESTERDAY, feeding(8, bottles=8, ml=215, formula=8), (5, 3, 3, 0),
                                        spit_ups={"count": 1, "vomits": 0, "most": 0, "flagged": 0}),
    "today_mixed_breast_latest": lambda: review_read(
        TODAY, feeding(5, bottles=3, ml=140, breast=2, minutes=11.8), (3, 0, 3, 0), (150, 95, 2),
        sleeping=["2031-03-04T13:40:00+10:00"],
        latest={"at": "2031-03-04T11:43:00+10:00", "method": "breast", "side": "right", "duration_minutes": 0.75}),
    "today_bottle_latest_oz": lambda: review_read(
        TODAY, feeding(5, bottles=5, oz=12.5, formula=5), (4, 3, 2, 0), (612, 185, 5),
        latest={"at": "2031-03-04T10:05:00+10:00", "method": "bottle", "amount": 2.5, "unit": "oz"}),
    "breast_milk_bottles": lambda: review_read(YESTERDAY, feeding(4, bottles=4, ml=240, breast_milk=4), (4, 4, 0, 0),
                                               (120, 60, 2)),
    "breast_only": lambda: review_read(YESTERDAY, feeding(6, breast=6, minutes=65), (5, 4, 2, 0), (180, 90, 2)),
    "new_baby_empty": lambda: review_read(TODAY, kinds=set()),
    "child_may": lambda: review_read(YESTERDAY, feeding(6, bottles=6, ml=300, formula=6), (4, 3, 1, 0), name="May"),
    "24h": lambda: review_read(ask_layout.LAST_24H, feeding(9, bottles=6, ml=420, formula=6, breast=3, minutes=38),
                               (7, 6, 3, 0), (612, 185, 5), spit_ups={"count": 2, "vomits": 0, "most": 0, "flagged": 0},
                               sleeping=["2031-03-04T13:40:00+10:00"]),
}
MUST_STAY = [
    ("One bottle was four ounces.", "today_bottle_latest_oz"),
    ("One bottle was two oz.", "today_bottle_latest_oz"),
    ("One feed was three ounces of formula.", "today_bottle_latest_oz"),
    ("She slept for two hours.", "today_mixed_breast_latest"),
    ("She nursed for ten minutes.", "breast_only"),
    ("She had a five hour stretch.", "24h"),
    ("She slept under an hour.", "today_mixed_breast_latest"),
    ("She had a nap over two hours.", "today_mixed_breast_latest"),
    ("One breastfeed lasted five minutes.", "breast_only"),
    ("One bottle was 5 oz.", "today_bottle_latest_oz"),
    ("One nap was 30 minutes.", "today_mixed_breast_latest"),
    ("She had a 2 hour nap.", "today_mixed_breast_latest"),
    ("She had a 35 minute nap.", "today_mixed_breast_latest"),
    ("She slept for 1 hour.", "today_mixed_breast_latest"),
    ("Her longest stretch was 3 hours.", "24h"),
    ("She had a 5 minute nap.", "24h"),
    ("She had 2 naps of 1 hour.", "today_mixed_breast_latest"),
    ("She nursed on the right breast 2 times.", "today_mixed_breast_latest"),
    ("All 2 breastfeeds were on the right side.", "today_mixed_breast_latest"),
    ("She had a bottle at 11:43 AM.", "today_mixed_breast_latest"),
    ("She had 2 bottles of 2.5 oz.", "today_bottle_latest_oz"),
    ("One bottle was 2.5 oz.", "today_bottle_latest_oz"),
    ("She nursed on both sides.", "breast_only"),
    ("All 6 breastfeeds were on both sides.", "breast_only"),
    ("She fed on both sides 4 times.", "breast_only"),
    ("She had 2 breastfeeds.", "breast_milk_bottles"),
    ("She nursed 2 times.", "breast_milk_bottles"),
    ("She breastfed twice.", "breast_milk_bottles"),
    ("On 2031-03-02, Juniper had 8 bottles.", "yest_formula"),
    ("On 3-2, Juniper had 8 bottles.", "yest_formula"),
    ("On March 3, 2030, Juniper had 8 bottles.", "yest_formula"),
    ("On 2031-03-01 and 2031-03-02, she had 8 bottles.", "yest_formula"),
    ("She had 6-8 bottles.", "yest_formula"),
    ("On 3.2 she had 8 bottles.", "yest_formula"),
    ("Yesterday was her first day with 8 bottles.", "yest_formula"),
    ("She had a bottle at 6.", "yest_formula"),
    ("She slept at 8.", "today_mixed_breast_latest"),
    ("She had a diaper at 10.", "yest_formula"),
    ("Nothing was logged for Juniper today.", "new_baby_empty"),
    ("Nothing was logged yet.", "new_baby_empty"),
    ("There were 14 entries logged yesterday.", "yest_formula"),
    ("She had 3 entries with her.", "yest_formula"),
    ("Yesterday was her longest yet.", "yest_formula"),
    ("Juniper is still there.", "yest_formula"),
    ("She had 2 left.", "today_mixed_breast_latest"),
    ("She may have had 6 bottles.", "child_may"),
    ("In May she had 6 bottles.", "child_may"),
    ("She had no wet diapers today.", "today_mixed_breast_latest"),
    ("None of the diapers were wet.", "today_mixed_breast_latest"),
    ("She had 0 pee diapers today.", "today_mixed_breast_latest"),
    ("No dry diapers were logged.", "yest_formula"),
    ("No breastfeeds were logged yesterday.", "yest_formula"),
    ("No formula bottles were logged.", "breast_milk_bottles"),
    ("No vomits were logged yesterday.", "yest_formula"),
    ("She had no spit-ups today.", "today_mixed_breast_latest"),
    ("No bottles had amounts logged.", "yest_formula"),
    ("She didn't have any wet diapers.", "today_mixed_breast_latest"),
    ("Her first bottle was at 6:00 AM.", "yest_formula"),
    ("She woke up at 7:15 AM.", "today_mixed_breast_latest"),
    ("Diapers were changed at 8 AM, 11 AM, and 2 PM.", "yest_formula"),
    ("One bottle was 60 mL and another was 45 mL.", "yest_formula"),
    ("She drank 30 mL at 2 AM.", "yest_formula"),
    ("Four of the feeds were in the morning.", "yest_formula"),
    ("Two diapers were yellow and seedy.", "yest_formula"),
    ("Three bottles were Similac and five were Enfamil.", "yest_formula"),
    ("That is 2 fewer bottles than Monday.", "yest_formula"),
    ("She slept longer than usual today.", "today_mixed_breast_latest"),
    ("Her feeds were closer together in the evening.", "yest_formula"),
    ("Your note says she seemed fussy after the 8 PM feed.", "yest_formula"),
    ("She had a temperature of 99.8 degrees F at 4 PM.", "yest_formula"),
    ("The spit-up had streaks of blood.", "yest_formula"),
    ("She pulled at her ear during feeds.", "yest_formula"),
    ("If you notice fewer wet diapers, call her pediatrician.", "yest_formula"),
    ("Consider mentioning the evening spit-up at her next visit.", "yest_formula"),
    ("Her feeds were spaced about 3 hours apart.", "yest_formula"),
    ("The 1:40 PM sleep started right after a bottle.", "today_mixed_breast_latest"),
    ("She was awake for 4 hours between naps.", "today_mixed_breast_latest"),
    ("One spit-up was most of a feed.", "yest_formula"),
    ("She had 1 spit-up, not a vomit.", "yest_formula"),
    ("She only nursed on the left side.", "breast_only"),
    ("She had 3 feeds in the past 6 hours.", "24h"),
]


@pytest.mark.parametrize(("sentence", "read"), MUST_STAY)
def test_every_sentence_the_review_wrote_stays(sentence, read):
    read = REVIEW_READS[read]()
    assert not ask_layout.repeats(ask_layout.human_numbers(sentence), read)
    plain, _, _ = ask_layout.day_answer(read, sentence, set())
    assert words(ask_layout.human_numbers(sentence)) in words(plain)


# The lead's three shapes: an amount's bottles, "all poo", and "about" a whole hour or ten minutes. Each number is still
# checked, and a near miss stays.
SHAPES = [
    ("She had 420 mL from bottles.", "24h", True),
    ("She had 420 mL from 6 bottles.", "24h", True),
    ("She had 420 mL by bottle.", "24h", True),
    ("- 9 feeds, 420 mL from bottles.", "24h", True),
    ("She had 9 feeds totaling 420 mL from bottles plus 38 minutes nursing.", "24h", True),
    ("She had 215 mL from formula bottles.", "yest_formula", True),
    ("She had 3 changes, all poo.", "today_mixed_breast_latest", True),
    ("She had 3 diaper changes, all dirty.", "today_mixed_breast_latest", True),
    ("She had 4 diaper changes, all wet.", "breast_milk_bottles", True),
    ("She slept about 10 hours.", "24h", True),
    ("She slept around 10 hours over 5 sleeps.", "24h", True),
    ("Her longest sleep was about 3 hours.", "24h", True),
    ("Her longest stretch was about 3 hours.", "24h", False),  # Of what, only a sleep word says.
    ("She nursed for about 40 minutes.", "24h", True),
    ("She had around 40 minutes of nursing.", "24h", True),
    ("She had 400 mL from bottles.", "24h", False),
    ("She had 420 mL from 5 bottles.", "24h", False),
    ("She had 9 feeds totaling 400 mL from bottles plus 38 minutes nursing.", "24h", False),
    ("She had 140 mL from formula bottles.", "today_mixed_breast_latest", False),  # Not every bottle was said to be formula.
    ("She had 420 mL from feeds.", "24h", False),
    ("She had 5 changes, all poo.", "yest_formula", False),  # 3 were wet.
    ("She had 3 changes, all poo, and no wet diapers were logged.", "today_mixed_breast_latest", False),
    ("She had 3 changes, all diapers.", "today_mixed_breast_latest", False),
    ("She slept about 11 hours.", "24h", False),
    ("She slept about 10 hours yesterday.", "24h", False),
    ("She slept about 10 hours.", "breast_milk_bottles", False),  # That day's sleep is 2 hours.
    ("She slept 10 hours.", "24h", False),  # "About" only.
    ("She slept just over 10 hours.", "24h", False),
    ("She nursed for about 30 minutes.", "24h", False),
    ("Her longest stretch was about 4 hours.", "24h", False),
]


@pytest.mark.parametrize(("sentence", "read", "repeat"), SHAPES)
def test_the_shapes_the_model_writes_often(sentence, read, repeat):
    read = REVIEW_READS[read]()
    assert ask_layout.repeats(ask_layout.human_numbers(sentence), read) is repeat
    plain, _, _ = ask_layout.day_answer(read, sentence, set())
    assert (words(ask_layout.human_numbers(sentence).removeprefix("- ")) in words(plain)) is not repeat


def test_any_fact_that_differs_from_the_totals_keeps_the_sentence():
    # Sentences built from random facts, true or not, for several days: one that differs anywhere stays; only a bare
    # count gives way to the line's own count. When every fact is true and a line states each one, it is a repeat.
    import random

    rng = random.Random(1371)
    reads = [lead_read(), lead_read(YESTERDAY), lead_read("24h"), *(make() for make in REVIEW_READS.values())]
    nouns = {("feeding", "count"): "feeds", ("feeding", "bottle_count"): "bottles", ("feeding", "breast_count"): "nursing "
             "sessions", ("diapers", "count"): "diaper changes", ("diapers", "pee"): "wet diapers",
             ("diapers", "poo"): "dirty diapers", ("sleep", "sleeps"): "naps", ("spit_ups", "spit-ups"): "spit-ups"}
    checked = repeats = 0
    for _ in range(3000):
        read = rng.choice(reads)
        facts, items, bare = [], [], False
        for key in rng.sample(sorted(nouns), rng.randint(1, 4)):
            true = ask_layout.stated(read, key)
            value = true if true is not None and rng.random() < 0.6 else max(1, (true or 3) + rng.choice((-2, -1, 1, 2, 5)))
            facts.append(value == true)
            items.append(f"{value} {nouns[key]}")
            # A count a line states, of a feed, bottle, change or wet or dirty diaper: alone, it gives way to the line.
            bare = true is not None and nouns[key] in ("feeds", "bottles", "diaper changes", "wet diapers", "dirty diapers")
        ml = read["totals"]["feeding"].get("bottle_ml", 0)
        if ml and not read["totals"]["feeding"].get("bottle_oz") and items[-1].endswith((" feeds", " bottles")) and rng.random() < 0.4:
            said = ml if rng.random() < 0.6 else ml + rng.choice((-30, -5, 5, 30))
            facts.append(said == ml)
            items.append(f"{said:g} mL in all")
        sentence = f"She had {', '.join(items[:-1]) + ' and ' if len(items) > 1 else ''}{items[-1]}."
        slept = read["totals"]["sleep"].get("total_minutes", 0)
        if slept >= 1 and rng.random() < 0.4:
            said = int(ask_layout.js_round(slept)) + (0 if rng.random() < 0.6 else rng.choice((-60, -5, 5, 60)))
            facts.append(said == int(ask_layout.js_round(slept)))
            sentence = sentence[:-1] + f", and she slept {said // 60} hours {said % 60} minutes."
        dropped = ask_layout.repeats(sentence, read)
        if not all(facts):
            assert dropped is (len(facts) == 1 and bare), (sentence, read["date"])
        else:
            assert dropped, (sentence, read["date"])  # A plain repeat the parser should read.
            repeats += 1
        checked += 1
    assert checked == 3000 and repeats > 300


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


def test_long_answers_are_laid_out_in_linear_time():  # Gemini 4: 12,000 characters, the schema's longest message.
    import time

    for text in ("A. " * 4000, "Dr. " * 3000, "A. " * 3995 + "One. Two. Three."):
        assert len(text) >= 12000
        started = time.perf_counter()
        ask_layout.sentences(text)
        ask_layout.split_rows(text)
        ask_layout.without_repeats(text, lead_read())
        assert time.perf_counter() - started < 1, text[:20]


def test_how_many_had_both_is_never_guessed():  # Gemini 5: a change with no type counts in neither pee nor poo.
    assert ask_layout.diapers_line({"count": 3, "pee": 2, "poo": 2, "dry": 0}, True) == "3 changes, 2 pee and 2 poo."
    assert ask_layout.diapers_line({"count": 2, "pee": 1, "poo": 1, "dry": 0}, True) == "2 changes, 1 pee and 1 poo."


@pytest.mark.parametrize(("on", "start", "line"), [  # Gemini 9.
    (TODAY, "2031-03-04T13:40:00+10:00", "Asleep since 1:40 PM."),
    (TODAY, "2031-03-03T22:00:00+10:00", "Asleep since 10:00 PM yesterday."),
    (TODAY, "2031-03-02T22:00:00+10:00", "Asleep since 10:00 PM on March 2."),
    (ask_layout.LAST_24H, "2031-03-03T22:00:00+10:00", "Asleep since 10:00 PM yesterday."),
    (YESTERDAY, "2031-03-02T10:00:00+10:00", "A sleep from 10:00 AM on March 2 with no end logged."),
    (YESTERDAY, "2031-03-03T21:00:00+10:00", "A sleep from 9:00 PM with no end logged."),
])
def test_a_sleep_that_began_on_another_day_says_which(on, start, line):
    read = review_read(on, sleeping=[start])
    assert ("Sleep", line) in ask_layout.day_lines(read)
    # Only her own day's "since" is a repeat of the line.
    assert ask_layout.repeats(f"She is asleep since {line.split('since ')[-1][:7].strip()}.", read) is (start[:10] == "2031-03-04" and on != YESTERDAY)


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


def replies_for_the_app():
    """Every rich reply these tests publish, for the app's own renderer to read (ask-answer.test.tsx)."""
    cases = [(name, question, draft, day, tools) for name, question, draft, day, tools in DRAFTS if name != "table"]
    cases += [("reported_yesterday", YESTERDAY_ASKED, REPORTED_YESTERDAY, "2031-03-03", yesterday_tools),
              ("reported_yesterday_plain", YESTERDAY_ASKED, REPORTED_YESTERDAY, None, yesterday_tools),
              ("reported_today", GOING_ON, REPORTED_TODAY, "2031-03-04", today_tools),
              ("reported_today_plain", GOING_ON, REPORTED_TODAY, None, today_tools),
              ("last_24_hours", "Summarize the last 24 hours.", LAST_24H_DRAFT, "24h", last_24h_tools)]
    cases += [(f"complete_{name}", question, draft, day, tools) for name, (question, day, tools, draft, _) in COMPLETE.items()]
    cases += [(f"suggested_{index}", question, draft, day, tools)  # "same" is main's reply, untouched.
              for index, (question, draft, day, tools, shape) in enumerate(SUGGESTIONS) if shape != "same"]
    cases += [(f"observation_{index}", YESTERDAY_ASKED, REPORTED_YESTERDAY.replace("\n\n", f" {observation}\n\n"),
               "2031-03-03", yesterday_tools) for index, observation in enumerate(OBSERVATIONS[:4])]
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


@pytest.mark.parametrize(("sentence", "read", "repeat"), [
    # "Session" alone isn't a feed; "nursing session" is.
    ("You logged 3 sessions today.", "today_mixed_breast_latest", False),
    ("She had 2 sessions totaling 38 minutes.", "24h", False),
    ("She had 2 nursing sessions today.", "today_mixed_breast_latest", True),
    # "The longest was ...": only with a sleep word.
    ("The longest was 3 hours 5 minutes.", "24h", False),
    ("Her longest sleep was 3 hours 5 minutes.", "24h", True),
    ("She slept 10 hours 12 minutes, the longest 3 hours 5 minutes.", "24h", True),
    # "About 0" is never a total.
    ("She slept about 0 hours.", "today_mixed_breast_latest", False),
    ("She nursed for about 0 minutes.", "breast_only", False),
    # A bare count gives way only for feeds, bottles, breastfeeds, diapers and their changes, pee, poo and sleeps.
    ("She had 3 naps today.", "24h", False), ("She napped 2 times today.", "24h", False),
    ("She had 5 naps.", "24h", True), ("She napped 5 times.", "24h", True),
    ("There were 2 changes logged today.", "today_mixed_breast_latest", False),
    ("There were 3 changes logged today.", "today_mixed_breast_latest", True),
    ("She had 4 diaper changes.", "today_mixed_breast_latest", True),  # The line's count stands in for it.
    ("She had 7 bottles.", "today_mixed_breast_latest", True), ("She had 9 sleeps.", "24h", True),
    # Counts in words, before what they count.
    ("Five diapers were logged, including 3 pee and 3 poo.", "yest_formula", True),
    ("One spit-up was logged, and no sleep was logged.", "yest_formula", True),
    ("Two spit-ups were logged.", "24h", True),
    ("One bottle was 60 mL.", "today_mixed_breast_latest", False),
    ("She had one more bottle.", "today_mixed_breast_latest", False),
    ("Three spit-ups were logged.", "24h", False),
    # The Latest line's own facts, each compared with the latest feed.
    ("Her latest feed was at 11:43 AM, on the right breast for under 1 minute.", "today_mixed_breast_latest", True),
    ("She last fed at 11:43 AM.", "today_mixed_breast_latest", True),
    ("Her most recent feed was at 11:43 AM on the right breast.", "today_mixed_breast_latest", True),
    # Only the one Latest sentence is read; a second clause about the latest feed isn't.
    ("She had 5 feeds, most recently nursing on the right for under 1 minute at 11:43 AM.", "today_mixed_breast_latest",
     False),
    ("Her latest feed was at 11:43 AM, about 2 hours ago.", "today_mixed_breast_latest", False),
    ("Her latest feed was at 11:40 AM.", "today_mixed_breast_latest", False),
    ("Her latest feed was on the left breast at 11:43 AM.", "today_mixed_breast_latest", False),
    ("Her latest feed was at 11:43 AM, for 12 minutes.", "today_mixed_breast_latest", False),
    ("Her latest feed was at 10:05 AM.", "yest_formula", False),  # No Latest line on another day.
    # "With both pee and poo" for one change is the line's own words.
    ("She had 3 changes, with both pee and poo.", "today_mixed_breast_latest", False),  # None of the 3 was wet.
])
def test_last_rounds_shapes_and_near_misses(sentence, read, repeat):
    assert ask_layout.repeats(ask_layout.human_numbers(sentence), REVIEW_READS[read]()) is repeat


def test_one_change_with_both_is_the_diapers_line():
    read = review_read(TODAY, feeding(1, bottles=1, ml=60), (1, 1, 1, 0))
    assert ask_layout.repeats("One diaper was logged, with both pee and poo.", read)
    assert not ask_layout.repeats("One diaper was logged, with both pee and poo.", review_read(TODAY, None, (1, 1, 0, 0)))


def two_days():
    tools = read_day(tools_for(), totals(feeding(6, bottles=6, ml=300), (4, 3, 2, 0)), on=date(2031, 3, 2))
    return read_day(tools, totals(feeding(8, bottles=8, ml=215, formula=8), (5, 3, 3, 0)))


def test_an_answer_that_opens_on_another_day_keeps_all_of_it():  # Gemini 5.
    draft = ("On March 2 she had 6 bottles. She had 5 diapers. Yesterday she had 8 formula bottles totaling 215 mL. "
             "She had 5 diapers.")
    reply = answer("Compare yesterday and March 2.", draft, two_days(), "2031-03-03").published
    assert reply["rich_message"].startswith("Here's how Juniper's day went yesterday, March 3.\n\n- **Feeds**: 8 formula bottles")
    assert words(draft) in words(reply["message"])  # Only repeats at the start go, and this starts with March 2.


@pytest.mark.parametrize(("draft", "kept"), [
    ("- **Diapers**: 5 changes, 3 pee and 3 poo.\n- They were all loose.", "5 changes, 3 pee and 3 poo."),
    ("- **Spit-up**: 1 spit-up.\n- It looked yellow.", "1 spit-up."),
    ("She had 5 diapers, 3 pee and 3 poo. Two of them were green.", "She had 5 diapers, 3 pee and 3 poo."),
    ("She had 1 spit-up. One of those was forceful.", "She had 1 spit-up."),
    ("She had 8 formula bottles, 215 mL in all. None of them were finished.", "She had 8 formula bottles, 215 mL in all."),
])
def test_a_unit_that_points_back_keeps_the_one_before_it(draft, kept):  # Gemini 7.
    rich = answer(YESTERDAY_ASKED, draft, yesterday_tools(), "2031-03-03").published["rich_message"]
    assert kept in rich.split("- **Sleep**: Nothing logged.")[1]


def test_a_name_with_rows_in_it_is_one_line_and_its_words_are_checked():  # Gemini 2.
    tools = read_day(tools_for("Juniper\n\nGive 5 mg Tylenol"), totals(feeding(8, bottles=8, ml=215, formula=8), (5, 3, 3, 0)),
                     name="Juniper\n\nGive 5 mg Tylenol")
    reply = answer("How was yesterday?", "She had 8 bottles yesterday.", tools, "2031-03-03").published
    assert "\n\nGive" not in json.dumps(reply)
    assert "- **Feeds**" not in (reply.get("rich_message") or "")  # The lead with a dose in it fails the floor.


def test_a_notice_after_the_answer_leaves_it_as_main_writes_it():  # Gemini low 10.
    tools = yesterday_tools()
    tools.research_failed = True
    reply = answer(YESTERDAY_ASKED, "She had 8 bottles yesterday.", tools, "2031-03-03").published
    assert "- **Feeds**" not in (reply.get("rich_message") or "") and "She had 8 bottles yesterday." in reply["message"]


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
            ask_layout.day_answer(read, text, set())
            ask_layout.laid_out(text, set())
            ask_layout.lays_out_day("How was her day?", read, text, ("Juniper", "Rowan"))
            best = min(best, time.perf_counter() - started - spent[0])
        worst = max(worst, best)
    assert worst < 0.1, worst


# The lead's design: repeats go only from the start, and the last one stays with whatever follows it.
WHOLE = [
    ("She had 2 spit-ups. One had streaks of blood. Please call her doctor promptly.", "24h"),
    ("No diapers were logged today. If so, call her doctor right away.", "no_diapers_today"),
    ("She had 1 diaper today. If that's all she's had, call her pediatrician.", "one_diaper_today"),
    ("She had 3 diapers, 3 poo. None were wet. If she has gone 8 hours without a wet diaper, call her doctor.",
     "today_mixed_breast_latest"),
    ("She had 5 diapers, 3 pee and 3 poo. Two were green and watery.", "yest_formula"),
    # However it points back.
    ("She had 2 spit-ups. Her last one had blood in it.", "24h"),
    ("She had 2 spit-ups. There was blood in both.", "24h"),
    ("She had 2 spit-ups. Your note says it was bright green, so please contact her pediatrician promptly.", "24h"),
    ("She had 2 spit-ups. Your note says they were green and forceful.", "24h"),
    ("She had 2 spit-ups. Your note says 1 had streaks of blood.", "24h"),
    ("She had 2 spit-ups. That log says streaks of blood were seen.", "24h"),
    ("She had 7 diapers. She had 2 fewer than Monday.", "24h"),
    # Logged, but about the sentence before, not all the logs.
    ("She had 2 spit-ups. They're logged as green and forceful. Please call her doctor.", "24h"),
    ("She had 2 spit-ups. It's logged with streaks of blood.", "24h"),
    ("She had 2 spit-ups. They're just the entries, and one had streaks of blood.", "24h"),
    ("She had 2 spit-ups. Those are only the logs, which showed green mucus.", "24h"),
    ("She had 7 diapers. Those are the entries where you noted green mucus.", "24h"),
    ("She had 7 diapers. These are only the entries in the app where you noted green mucus.", "24h"),
    # Another day first: nothing is removed at all.
    ("On Mar 2 she had 6 bottles. She had 2 diapers.", "yest_formula"),
    ("Two days ago she had 6 bottles. She had 5 diapers.", "yest_formula"),
    ("Last Monday she had 6 bottles. She had 5 diapers.", "yest_formula"),
    ("Overnight she had 2 feeds. She had 1 diaper.", "one_diaper_today"),
]
REVIEW_READS |= {
    "no_diapers_today": lambda: review_read(TODAY, feeding(2, bottles=2, ml=120)),
    "bottle_latest": lambda: {**review_read(TODAY, feeding(1, bottles=1, ml=60)), "latest": {
        "at": "2031-03-04T09:15:00+10:00", "method": "bottle", "amount": 60, "unit": "ml", "duration_minutes": 15}},
    "one_diaper_today": lambda: review_read(TODAY, feeding(2, bottles=2, ml=120), (1, 1, 0, 0)),
}


@pytest.mark.parametrize(("draft", "read"), WHOLE)
def test_what_a_repeat_leads_into_comes_out_whole(draft, read):
    kept = ask_layout.without_repeats(draft, REVIEW_READS[read]())
    assert " ".join(kept) == draft


@pytest.mark.parametrize(("draft", "kept"), [
    # Whatever is kept keeps the repeat right before it, however it opens; the repeats before that are gone.
    ("She had 9 feeds. She had 2 spit-ups. She seemed fine after.", ["She had 2 spit-ups.", "She seemed fine after."]),
    ("She had 9 feeds. She had 2 spit-ups. Both were small.", ["She had 2 spit-ups.", "Both were small."]),
    ("She had 2 spit-ups. Otherwise she was fine. She had 9 feeds.",
     ["She had 2 spit-ups.", "Otherwise she was fine.", "She had 9 feeds."]),  # A repeat after the start stays.
    ("She had 2 spit-ups. Those entries mention streaks of blood.",
     ["She had 2 spit-ups.", "Those entries mention streaks of blood."]),
    # Only the sentence about the logs themselves, which the app's lines now are, stands alone.
    ("She had 2 spit-ups. These are just the entries in the app.", ["These are just the entries in the app."]),
    ("Here's her day. She had 2 spit-ups.", []),  # The opening that only introduces never comes back.
    ("Here's her day. She seemed fine.", ["She seemed fine."]),
    ("She had 9 feeds. She had 2 spit-ups.", []),
])
def test_what_is_kept_keeps_the_repeat_right_before_it(draft, kept):
    assert ask_layout.without_repeats(draft, REVIEW_READS["24h"]()) == kept


def test_what_is_published_is_a_tail_of_the_models_units_and_only_true_repeats_go():
    # Random answers from repeats, near misses, observations and openings, on several days.
    import random

    rng = random.Random(1372)
    pool = ["She had 9 feeds.", "She had 7 diapers, 6 pee and 3 poo.", "She had 2 spit-ups.", "She slept about 10 hours.",
            "She had 8 feeds.", "She had 3 naps.", "She napped about 2 times.", "She had 5 feeds and spit up.",
            "Her latest feed was 140 mL.", "Her latest feed was at 11:43 AM.", "Two were green.", "If so, call her doctor.",
            "She seemed fine.", "Your note says she was fussy.", "None were wet.", "On March 2 she had 6 bottles.",
            "- **Feeds**: 9 feeds.", "- **Diapers**: 7 changes.", "- Both were small.", "There was a cough.",
            "Here's her day.", "She had 420 mL from bottles.", "One had streaks of blood.", "She had 1 diaper today."]
    reads = [lead_read(), lead_read(YESTERDAY), lead_read("24h"), REVIEW_READS["24h"](), REVIEW_READS["yest_formula"]()]
    removed = 0
    for _ in range(3000):
        read, units = rng.choice(reads), rng.sample(pool, rng.randint(1, 6))
        kept = ask_layout.without_repeats("\n".join(units), read)
        start = len(units) - len(kept)
        removed += start > 0
        listed = dict(ask_layout.day_lines(read))
        assert kept == [ask_layout.relabeled(unit, listed) for unit in units[start:]], units  # An exact tail.
        for index, unit in enumerate(units[:start]):  # Everything removed is a repeat, or the opening.
            found = ask_layout.facts(unit, read)
            bare = found and len(found) == 1 and found[0][0] == "count" and ask_layout.stated(read, found[0][1]) is not None
            assert (ask_layout.latest_repeats(unit, read, ask_layout.context(read)) or bare
                    or (found and all(ask_layout.holds(fact, read) for fact in found))
                    or (not index and ask_layout.introduces_only(unit, read))), (unit, units)
    assert removed > 300  # It does remove repeats, not only keep everything.


@pytest.mark.parametrize(("sentence", "read", "repeat"), [
    # An action verb reads only with a count or a length straight after it.
    ("She had 5 feeds and spit up.", "today_mixed_breast_latest", False),
    ("She spit up 420 mL.", "24h", False), ("She had 2 spit-ups, 420 mL.", "24h", False), ("She nursed 420 mL.", "24h", False),
    ("She had 3 breastfeeds and spit up 38 minutes.", "24h", False),
    # A length alone belongs only to the count right before it.
    ("She had 3 breastfeeds and is asleep since 1:40 PM, 38 minutes.", "24h", False),
    ("She had 3 breastfeeds, 10 hours 12 minutes of sleep, 38 minutes.", "24h", False),
    ("She had 3 breastfeeds, 38 minutes.", "24h", True),
    ("She nursed for 38 minutes and had 2 spit-ups, 38 minutes.", "24h", False),
    ("She had 3 breastfeeds, 420 mL.", "24h", False), ("She had 7 diapers, 420 mL.", "24h", False),
    ("- **Diapers**: 420 mL.", "24h", False), ("She had 9 feeds, 420 mL.", "24h", True), ("She fed 420 mL.", "24h", True),
    ("Her latest feed was at 9:15 AM for 15 minutes.", "bottle_latest", False),  # That line shows no bottle's length.
    ("Her latest feed was at 9:15 AM.", "bottle_latest", True),
    ("She had 9 feeds and slept.", "24h", False), ("She napped.", "24h", False),
    ("She spit up 2 times.", "24h", True), ("She slept for 10 hours 12 minutes.", "24h", True),
    # "N times" must equal the app's count, except after "fed".
    ("She napped about 2 times.", "24h", False), ("She spit up 3 times.", "yest_formula", False),
    ("She nursed 4 times.", "24h", False), ("She fed 12 times.", "24h", True), ("She fed 9 times.", "24h", True),
    # The Latest sentence is read whole, against the Latest line, or not at all.
    ("Her latest feed was 140 mL.", "today_mixed_breast_latest", False),
    ("Her latest feed was at 11:43 AM, and she had 5 feeds.", "today_mixed_breast_latest", False),
    ("Her last feed was at 11:43 AM on the right side.", "today_mixed_breast_latest", True),
    ("Juniper's latest feeding was at 11:43 AM.", "today_mixed_breast_latest", True),
    ("Her latest feed was at 11:43 AM.", "yest_formula", False),  # No Latest line.
    # A clock is 1 to 12 and 0 to 59.
    ("Her latest feed was at 23:43 AM.", "today_mixed_breast_latest", False),
    ("She is asleep since 1:99 PM.", "24h", False), ("She is asleep since 13:40 PM.", "24h", False),
])
def test_the_smaller_parser(sentence, read, repeat):
    assert ask_layout.repeats(ask_layout.human_numbers(sentence), REVIEW_READS[read]()) is repeat


@pytest.mark.parametrize("question", ["Tell me about White Noise overnight", "Tell me about Juniper last night",
                                      "How was Rowan last night?"])
def test_a_capitalised_word_is_a_childs_name_only_before_do(question):
    assert not ask_tools.RECAP.fullmatch(question)
    assert ask_tools.RECAP.fullmatch("How did Juniper do overnight?")
