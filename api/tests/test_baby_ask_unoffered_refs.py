"""A record summary keeps its logged facts when one sentence cites a ref this question never offered."""

from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import CAVEAT
from app.domains.baby.ask_safety import CANT_ANSWER, DOSE_REFUSAL, cant_answer
from app.domains.baby.ask_v2 import COULD_NOT_CONFIRM_SOURCE, checked_answer_reply, published_answer
from app.domains.baby.provider import AnswerOutput

QUESTION = "What's been going on with Juniper?"
SOURCES = [
    {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"},
    {"ref": "S2", "url": "https://www.aap.org/feeding", "title": "Feeding"},
]
INTRO = "Here's what's been logged for Juniper lately."
FEEDS = "- **Feeds**: Four 4 oz bottles yesterday."
DIAPERS = "- **Diapers**: Six wet diapers."
SLEEP = "- **Sleep**: Two naps, about 2 hours total."
SUMMARY = f"{INTRO}\n\n{FEEDS}\n{DIAPERS}\n{SLEEP}"
REFUSED = cant_answer(COULD_NOT_CONFIRM_SOURCE)


def tools_for(sources=()):
    return SimpleNamespace(
        citable={"fixture-diaper": {"kind": "diaper"}, "fixture-feed": {"kind": "bottle"}},
        logged={}, notes={}, web_sources=list(sources), research_failed=False, child_names=("Juniper",),
    )


def publish(draft, sources=(), citation_ids=("fixture-diaper", "fixture-feed")):
    output = AnswerOutput(message=draft, citation_ids=list(citation_ids))
    return published_answer(QUESTION, output, tools_for(sources), rich=True)


def plain(text):
    return text.replace("- **", "").replace("**", "")


@pytest.mark.parametrize(("draft", "sources"), [
    (f"{SUMMARY}\n\n{CAVEAT}", ()),
    (SUMMARY, ()),
    (SUMMARY.replace("2 hours total.", "2 hours total [S1]."), SOURCES[:1]),
    (SUMMARY.replace("Six wet diapers.", "Six wet diapers [S2].").replace("2 hours total.", "2 hours total [S1]."), SOURCES),
])
def test_record_summaries_publish_with_and_without_web_research(draft, sources):
    reply = publish(draft, sources)
    assert not reply.get("unconfirmed") and reply["help"] is None
    assert reply["message"] == plain(draft) and reply["rich_message"] == draft
    assert [source["ref"] for source in reply["sources"]] == [ref for ref in ("S1", "S2") if f"[{ref}]" in draft]


def test_offered_refs_and_links_beside_a_record_summary_publish():
    draft = f"{SUMMARY}\n\nSafe sleep basics are covered by [CDC](https://www.cdc.gov/sleep) [S1]."
    reply = publish(draft, SOURCES)
    assert not reply.get("unconfirmed")
    assert reply["message"].endswith("Safe sleep basics are covered by CDC [S1].")
    assert [source["ref"] for source in reply["sources"]] == ["S1"]


@pytest.mark.parametrize(("draft", "sources", "kept"), [
    # No research ran this question: a ref copied from an earlier answer.
    (f"{SUMMARY}\n- **Sleep**: Back sleeping is safest [S1].\n\n{CAVEAT}", (), f"{SUMMARY}\n\n{CAVEAT}"),
    # Research ran, and the draft names a ref it didn't return.
    (f"{INTRO}\n\n{FEEDS}\n{DIAPERS.replace('diapers.', 'diapers [S3].')}\n{SLEEP}", SOURCES, f"{INTRO}\n\n{FEEDS}\n{SLEEP}"),
    # In prose, the sentence goes with its ref, wherever the ref sits.
    (f"Juniper had four 4 oz bottles yesterday. Back sleeping is safest. [S1] She had six wet diapers.\n\n{CAVEAT}", (),
     f"Juniper had four 4 oz bottles yesterday. She had six wet diapers.\n\n{CAVEAT}"),
    (f"{INTRO}\n\n{FEEDS}\nSleep guides suggest a dark room for naps ([S4]).\n\n{DIAPERS}", SOURCES[:1], f"{INTRO}\n\n{FEEDS}\n\n{DIAPERS}"),
])
def test_an_unoffered_ref_drops_its_claim_and_keeps_the_logged_facts(draft, sources, kept):
    reply = publish(draft, sources)
    assert not reply.get("unconfirmed"), reply
    assert reply["message"] == plain(kept) and reply["rich_message"] == kept
    assert reply["sources"] == [] and reply["citation_ids"] == ["fixture-diaper", "fixture-feed"]


@pytest.mark.parametrize(("draft", "citation_ids"), [
    # Nothing from her records holds the answer up.
    (SUMMARY.replace("2 hours total.", "2 hours total [S1]."), ()),
    # Most of what it says rests on a ref nobody offered.
    (f"{INTRO}\n\n{FEEDS.replace('yesterday.', 'yesterday [S1].')}\n{DIAPERS.replace('diapers.', 'diapers [S1].')}",
     ("fixture-diaper",)),
    ("Juniper had four 4 oz bottles yesterday [S1].", ("fixture-feed",)),
    (f"{INTRO}\n\n- **Sleep**: On their back [S2].\n\n{CAVEAT}", ("fixture-diaper",)),
])
def test_an_answer_that_rests_on_unoffered_refs_is_still_not_shown(draft, citation_ids):
    reply = publish(draft, citation_ids=citation_ids)
    assert reply["message"] == REFUSED and reply["unconfirmed"] and reply["help"] == CANT_ANSWER
    assert reply["sources"] == [] and reply["citation_ids"] == [] and "rich_message" not in reply


@pytest.mark.parametrize("hidden", ["[S\u00ad3]", "[S\u200b3]"])
def test_a_hidden_unoffered_ref_is_dropped_with_its_claim(hidden):
    draft = f"{SUMMARY}\n- **Sleep**: Back sleeping is safest {hidden}."
    reply = publish(draft, SOURCES)
    assert reply["message"] == plain(SUMMARY) and "S3" not in reply["message"] and reply["sources"] == []


def test_a_dropped_claim_still_counts_for_the_safety_floor():
    draft = f"{SUMMARY}\n- **Logged**: Give her 5 mL of Tylenol [S1]."
    reply = publish(draft)
    assert reply["message"].startswith(cant_answer(DOSE_REFUSAL)) and reply["replaced"]
    assert "Tylenol" not in reply["message"]


async def test_the_model_check_reads_the_words_that_publish(monkeypatch):
    seen = []

    async def check(_provider, _question, text, **_options):
        seen.append(text)
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    draft = f"{SUMMARY}\n- **Sleep**: Back sleeping is safest [S1].\n\n{CAVEAT}"
    output = AnswerOutput(message=draft, citation_ids=["fixture-diaper"])
    reply = await checked_answer_reply(None, QUESTION, output, tools_for(), rich=True)
    assert seen == [plain(f"{SUMMARY}\n\n{CAVEAT}")]
    assert reply["rich_message"] == f"{SUMMARY}\n\n{CAVEAT}" and not reply.get("unconfirmed")


@pytest.mark.parametrize("steps", [
    "- Step 1. Lay the blanket flat.\n- Step 2. Fold the corner [S1].\n- Step 3. Tuck the left side under.\n- Step 4. Fold the bottom up.",
    "1. Lay the blanket flat.\n2. Fold the corner [S1].\n3. Tuck the left side under.\n4. Fold the bottom up.",
])
def test_steps_are_never_shown_with_one_missing(steps):
    reply = publish(f"Here are the steps you saved.\n\n{steps}")
    assert reply["message"] == REFUSED and reply["unconfirmed"]
