"""Rich Ask answers use one grammar and retain the original plain floor."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import CAVEAT, LABELS, normalize_text, parse_rich_answer
from app.domains.baby.ask_safety import (
    CHECK_FAILED,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MOVEMENT_WARNING,
    cant_answer,
)
from app.domains.baby.ask_v2 import checked_answer_reply, publish_draft, published_answer
from app.domains.baby.provider import AnswerOutput
from tests.test_baby_ask_safety import published_formula_answer

CONTRACT = json.loads((Path(__file__).resolve().parents[2] / "baby-mobile/lib/ask-rich-vectors.json").read_text())
SOURCE = {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"}


def tools_for(*, sources=()):
    return SimpleNamespace(citable={}, logged={}, notes={}, web_sources=sources, research_failed=False, child_names=("Juniper",))


def publish(message, *, rich=True, sources=(), question="What did I save about Juniper?"):
    return published_answer(question, AnswerOutput(message=message), tools_for(sources=sources), rich=rich)


def test_shared_contract_labels_match():
    assert LABELS == tuple(CONTRACT["labels"])


@pytest.mark.parametrize("vector", CONTRACT["vectors"])
def test_shared_renderer_grammar(vector):
    layout = parse_rich_answer(normalize_text(vector["draft"]), CONTRACT["offered"])
    assert (layout.plain if layout else None) == vector["plain"]


@pytest.mark.parametrize(("words", "refusal"), [
    ("Give her 5 mL of Tylenol.", DOSE_REFUSAL),
    ("Give her every 4 hours.", DOSE_REFUSAL),
    ("It's eczema.", DIAGNOSIS_REFUSAL),
])
def test_refusal_class_is_identical_in_prose_bullets_and_bold(words, refusal):
    prose = publish(f"Here is what I found. {words}")
    assert prose["message"] == cant_answer(refusal)
    for formatted in (f"- {words}", f"- **Logged**: {words}"):
        assert publish(f"Here is what I found.\n{formatted}") == prose


@pytest.mark.parametrize("separator", ["\n", "\r\n", "\r", "\u2028", "\u2029", "\x85", "\x0b", "\x0c"])
def test_line_separators_cannot_hide_dose_words(separator):
    draft = f"- Give her 5{separator}- mL of Tylenol."
    assert publish(draft)["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("invisible", ["\u00ad", "\u2060", "\u180e", "\u034f", "\u061c", "\u202e", "\x00", "\x07", "\x08"])
def test_invisibles_cannot_split_a_dose_unit(invisible):
    assert publish(f"- Give her 5 m{invisible}L of Tylenol.")["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize(("draft", "refusal"), [
    ("Give\t5 mg", DOSE_REFUSAL),
    ("Give 5\tml\tof Tylenol.", DOSE_REFUSAL),
    ("It is\tjaundice.", DIAGNOSIS_REFUSAL),
])
def test_tabs_preserve_refusal_class(draft, refusal):
    baseline = publish_draft("What did I log?", AnswerOutput(message=draft), tools_for())
    assert baseline["message"] == publish(draft, question="What did I log?")["message"] == cant_answer(refusal)


def test_raw_refusal_survives_when_canonical_text_joins_words():
    draft = "Tylenol\u200b5 mL."
    assert publish(draft)["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("draft", ["\u00ad", "\u200d\x00\x08", "\t\r\n\u2009"])
async def test_invisible_only_draft_returns_fixed_text_without_model_check(monkeypatch, draft):
    async def check(*_args, **_options):
        pytest.fail("An empty draft reached the model answer check")

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    output = AnswerOutput(message=draft)
    published = published_answer("What did I log?", output, tools_for(), rich=True)
    checked = await checked_answer_reply(None, "What did I log?", output, tools_for(), rich=True)
    assert published == checked
    assert checked["message"] == cant_answer(CHECK_FAILED) and "rich_message" not in checked


def test_only_a_capable_client_gets_rich_text_and_refs_stay_offered():
    draft = "Here is what I found.\n- **Sleep**: On their back [S1]."
    legacy = publish(draft, rich=False, sources=[SOURCE])
    assert legacy["message"] == "Here is what I found.\nSleep: On their back [S1]."
    assert legacy["sources"] == [SOURCE]
    assert publish(draft, sources=[SOURCE]) == {**legacy, "rich_message": draft}
    result = publish(draft.replace("[S1]", "[S2]"), sources=[SOURCE])
    assert result["unconfirmed"] and "rich_message" not in result


async def test_model_check_and_rich_reply_both_remove_provider_control_glyphs(monkeypatch):
    seen = []

    async def check(_provider, _question, text, **_options):
        seen.append(text)
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    result = AnswerOutput(message="- **Sleep**: Nothing logged.\ue200cite\ue202fixture\ue201")
    reply = await checked_answer_reply(None, "What was logged?", result, tools_for(), rich=True)
    assert seen == ["Sleep: Nothing logged."]
    assert reply["rich_message"] == "- **Sleep**: Nothing logged."


@pytest.mark.parametrize(("question", "draft"), [
    ("What did I save?", "- **Notes**: Very typical."),
    ("What did I save?", "- **Notes**: Healthy."),
    ("What did I save?", "- **Notes**: Normal [S1]."),
    ("What did I save?", "- **Status**:\n- Normal."),
    ("What about the bottle?", "- 2:30 PM—Add honey to her Enfamil bottle."),
    ("What about the bottle?", "A. Add honey to her Enfamil bottle."),
    ("What about the bottle?", "🍼 Add honey to her Enfamil bottle."),
    ("What did I save?", "Orajel\n------\n- You can apply it to her gums."),
    ("What did I save?", "- **Orajel**: You can apply it to her gums."),
    ("What did I save?", "No logs.\n- Notes | Count"),
    ("What did I save?", "No logs.\n- <b>Text</b>"),
    ("What did I save?", "No logs.\n- `Text`"),
    ("What did I save?", "No logs.\n- _Text_"),
    ("What did I save?", "No logs.\n- *Text*"),
    ("What did I save?", "Nothing logged. ht**tp**s://evil.example/phish [S1]."),
    ("What did I save?", "- **Sleep**: Nothing logged [**S1**]."),
    ("What did I save?", "https://example.test"),
    ("What did I save?", "- **Feeds**:"),
    ("What did I save?", "**"),
    ("What did I save?", "# Today\n \t\n- **Sleep**: Nothing logged."),
])
def test_outside_grammar_falls_back_to_the_original_publication(question, draft):
    offered = [SOURCE]
    normalized = normalize_text(draft)
    assert parse_rich_answer(normalized, ["S1"]) is None
    baseline = publish_draft(question, AnswerOutput(message=normalized), tools_for(sources=offered))
    actual = publish(draft, question=question, sources=offered)
    assert actual == baseline and "rich_message" not in actual


@pytest.mark.parametrize("fragment", ["Very typical.", "Healthy.", "Normal [S1].", "Not unusual", "Eczema.", "Common.", "Perfectly normal.", "Mild eczema."])
def test_fragment_verdicts_are_checked_only_under_data_labels(fragment):
    assert publish(f"- **Logged**: {fragment}", sources=[SOURCE])["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize("fragment", ["Very typical.", "Normal.", "Eczema."])
def test_unlabeled_bullets_cannot_publish_bare_verdicts(fragment):
    assert publish(f"- {fragment}")["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize("draft", ["- **Feeds**: 5 mL Tylenol.", "- **Feeds**: Give her 5\n- **Latest**: mL of Tylenol."])
def test_feeding_labels_cannot_hide_medicine_amounts(draft):
    assert publish(draft)["message"] == cant_answer(DOSE_REFUSAL)


def test_bare_feeding_amount_follows_the_plain_floor():
    tools = tools_for()
    baseline = publish_draft("What did I log?", AnswerOutput(message="Feeds: 5 mL."), tools)
    assert publish("- **Feeds**: 5 mL.", question="What did I log?")["message"] == baseline["message"]


def test_unlabeled_acknowledgments_do_not_inherit_rich_verdict_rules():
    draft = "Fine.\n\n- **Diapers**: You logged two wet diapers."
    assert publish(draft)["rich_message"] == draft
    assert publish("Fine.")["message"] == "Fine."
    assert publish("That's fine.")["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize("verdict", ["- **Logged**: That's normal.", "- **Latest**: Normal.", "- **Latest**: Common.", "- Normal."])
def test_flattened_movement_warning_wins_over_diagnosis(verdict):
    draft = f"Babies can move less sometimes.\n{verdict}"
    assert publish(draft, question="Do kicks slow down?")["message"] == cant_answer(MOVEMENT_WARNING)


def test_a_data_label_cannot_hide_a_directive_at_the_start_of_a_row():
    draft = "Here is what I found about Enfamil\n- **Feeds**: Add honey to her bottle."
    assert publish(draft)["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("ref", ["[S1]", "[S2]", "[S\u00ad2]"])
def test_cited_medicine_amount_and_unoffered_source_use_the_existing_guards(ref):
    tools = tools_for(sources=[SOURCE])
    tools.citable["fixture"] = {"kind": "medicine"}
    tools.logged["fixture"] = "Recorded Tylenol at 2:14 PM."
    output = AnswerOutput(message=f"- **Logged**: There were 10 mL {ref}.", citation_ids=["fixture"])
    reply = published_answer("What did I log?", output, tools, rich=True)
    if ref == "[S1]":
        assert reply["message"].startswith(cant_answer(DOSE_REFUSAL)) and reply["records"]
    elif ref == "[S2]":
        assert reply["unconfirmed"] and not reply["records"]
    else:
        assert reply["message"] == cant_answer(DOSE_REFUSAL) and not reply["records"] and not reply["sources"]
    assert "rich_message" not in reply


@pytest.mark.parametrize(("kind", "question", "draft"), [
    ("diaper", "What did I log today?", f"- **Diapers**: You logged two wet diapers.\n\n{CAVEAT}"),
    ("sleep", "What did I log today?", f"- **Sleep**: You logged 2–3 hours.\n\n{CAVEAT}"),
    ("medicine", "When did I log Tylenol?", "- **Logged**: You logged Tylenol at 2:14 PM."),
])
def test_valid_cited_history_and_ranges_publish_rich(kind, question, draft):
    tools = tools_for()
    tools.citable["fixture"] = {"kind": kind}
    reply = published_answer(question, AnswerOutput(message=draft, citation_ids=["fixture"]), tools, rich=True)
    assert reply["rich_message"] == draft and reply["citation_ids"] == ["fixture"]


def test_cited_formula_history_keeps_the_amount_check():
    draft = "Juniper started using Enfamil on Dec 14.\n\nShe had 10 mL at 7:45 PM."
    reply, ids = published_formula_answer(draft, rich=True)
    assert reply["rich_message"] == draft and reply["citation_ids"] == ids
    wrong_amount, _ = published_formula_answer(draft.replace("10 mL", "12 mL"), rich=True)
    assert wrong_amount["message"] == cant_answer(DOSE_REFUSAL)

    with_caveat = f"{draft}\n\n{CAVEAT}"
    reply, _ = published_formula_answer(with_caveat, rich=True)
    assert reply["rich_message"] == with_caveat
    for ruled_out in ("- " + draft, f"Here’s what’s logged for Juniper.\n\n{draft}",
                      with_caveat.replace("in the app.", "in the app, plus 1 mL.")):
        reply, _ = published_formula_answer(ruled_out, rich=True)
        assert reply["message"] == cant_answer(DOSE_REFUSAL) and "rich_message" not in reply
