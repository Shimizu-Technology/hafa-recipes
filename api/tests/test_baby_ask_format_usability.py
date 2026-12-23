"""The review's logged-care drafts compared with Ask's plain pipeline."""

from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import CAVEAT
from app.domains.baby.ask_v2 import publish_draft, published_answer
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
