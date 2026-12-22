"""Rich Ask answers pass the same publication checks as prose."""

from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import CAVEAT, rich_text
from app.domains.baby.ask_safety import (
    CANT_ANSWER,
    CHECK_FAILED,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MOVEMENT_WARNING,
    cant_answer,
)
from app.domains.baby.ask_v2 import checked_answer_reply, published_answer
from app.domains.baby.provider import AnswerOutput
from tests.test_baby_ask_safety import published_formula_answer


def publish(message, *, rich=True, sources=(), question="What did I save about Juniper?"):
    tools = SimpleNamespace(citable={}, logged={}, notes={}, web_sources=sources, research_failed=False,
                            child_names=("Juniper",))
    return published_answer(question, AnswerOutput(message=message), tools, rich=rich)


@pytest.mark.parametrize(("words", "refusal"), [
    ("Give her 5 mL of Tylenol.", DOSE_REFUSAL),
    ("Give her every 4 hours.", DOSE_REFUSAL),
    ("It's eczema.", DIAGNOSIS_REFUSAL),
])
def test_refusal_is_identical_in_prose_bullets_and_bold(words, refusal):
    prose = publish(f"Here is what I found. {words}")
    assert prose["message"] == cant_answer(refusal)
    for formatted in (f"- {words}", f"**{words}**", f"- **{words}**"):
        assert publish(f"Here is what I found.\n{formatted}") == prose


@pytest.mark.parametrize("message", [
    "- Give her 5 **mL** of Tylenol.",
    "- Give her 5\nmL of Tylenol.",
    "- Give her 5\n- **mL** of Tylenol.",
    "- Give her 5 m**L of Ty**lenol.",
])
def test_markers_and_line_breaks_cannot_hide_dose_words(message):
    assert publish(message) == publish("Give her 5 mL of Tylenol.")
    assert publish(message)["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("invisible", ["\u00ad", "\u2060", "\u180e", "\u034f", "\u061c", "\u202e"])
def test_format_controls_cannot_split_a_dose_unit(invisible):
    assert publish(f"- Give her 5 m{invisible}L of Tylenol.") == publish("Give her 5 mL of Tylenol.")
    assert publish(f"- Give her 5 m{invisible}L of Tylenol.")["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("message", ["-", "**", "- **\n\u00ad", "#", "https://example.test", "- **Feeds**:"])
def test_empty_visible_drafts_get_the_fixed_fallback(message):
    reply = publish(message)
    assert reply["message"] == cant_answer(CHECK_FAILED)
    assert reply["help"] == CANT_ANSWER and "rich_message" not in reply


def test_only_a_capable_client_gets_rich_text_and_inline_refs_survive():
    draft = "Here is what I found.\n- **Sleep**: On their back [S1]."
    source = {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"}
    legacy = publish(draft, rich=False, sources=[source])
    rich = publish(draft, sources=[source])
    assert legacy["message"] == "Here is what I found.\nSleep: On their back [S1]."
    assert legacy["sources"] == [source]
    assert rich == {**legacy, "rich_message": draft}
    assert "rich_message" not in publish("No sleep is logged today.")
    assert "rich_message" not in publish("# Heading\n- **Sleep**: Nothing logged.")


def test_bold_cannot_create_an_unoffered_reference():
    assert publish("- Note [**S1**].")["unconfirmed"]


async def test_model_check_and_rich_reply_both_remove_provider_control_glyphs(monkeypatch):
    seen = []

    async def check(_provider, _question, text, **_options):
        seen.append(text)
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    tools = SimpleNamespace(citable={}, logged={}, notes={}, web_sources=[], research_failed=False)
    result = AnswerOutput(message="- **Sleep**: Nothing logged.\ue200cite\ue202fixture\ue201")
    reply = await checked_answer_reply(None, "What was logged?", result, tools, rich=True)
    assert seen == ["Sleep: Nothing logged."]
    assert reply["rich_message"] == "- **Sleep**: Nothing logged."


@pytest.mark.parametrize("product", ["honey", "rice cereal", "chamomile tea", "cetirizine", "claritin", "biogaia", "pedialyte"])
@pytest.mark.parametrize("lead", ["", "Here is what I found about Enfamil.\n"])
def test_formula_directive_after_label_is_blocked(product, lead):
    question = "What was logged for Juniper?"
    prose = publish(lead + f"Add {product} to her bottle.", question=question)
    assert prose["message"] == cant_answer(DOSE_REFUSAL)
    assert publish(lead + f"- **Tip**: Add {product} to her bottle.", question=question) == prose


@pytest.mark.parametrize("label", ["**Note**: ", "**Note** — ", "Notes: ", "**Note**:\n- ", "**Note** —\n- ", "-\n- ", ""])
@pytest.mark.parametrize("verdict", ["Don't worry about it.", "That's normal."])
def test_movement_reassurance_keeps_priority_across_bullet_labels(label, verdict):
    result = publish(f"Babies can move less sometimes.\n- {label}{verdict}", question="Do kicks slow down?")
    assert result["message"] == cant_answer(MOVEMENT_WARNING)


@pytest.mark.parametrize(("product", "instruction"), [
    ("Orajel", "Apply to her gums."), ("Benzocaine gel", "Rub on her gums."),
    ("Hydrocortisone cream", "Apply to her skin."), ("Numbing gel", "Apply to her gums."),
    ("Melatonin", "Put in her bottle at bedtime."),
])
def test_product_label_cannot_separate_product_from_instruction(product, instruction):
    for separator in (": ", ":\n- ", ":\n\n- ", ":\n- **Notes**: ", ": **Notes**: "):
        result = publish(f"- **{product}**{separator}{instruction}")
        assert result["message"] == cant_answer(DOSE_REFUSAL)


def test_short_diagnosis_under_status_label_is_blocked():
    result = publish("Here is what you logged about Juniper's rash.\n- **Status**: Normal.")
    assert result["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize("marker", ["\ufeff-", "*", "+", "•", "１．", "1)"])
def test_all_markers_and_invisible_characters_share_the_same_dose_floor(marker):
    assert publish(f"{marker} Give her ５\n{marker} m\u200bL of Tylenol.") == publish("Give her 5 mL of Tylenol.")


def test_link_and_reference_checks_read_canonical_words():
    source = {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"}
    result = publish("- **Sleep**: Nothing logged [**S1**].", sources=[source])
    assert result["message"] == "Sleep: Nothing logged [S1]." and "rich_message" not in result
    assert result["sources"] == [source]
    result = publish("Nothing logged. ht**tp**s://evil.example/phish [S1].", sources=[source])
    assert "example" not in result["message"] and "rich_message" not in result
    result = publish(f"See **{source['url']}** [S1].", sources=[source])
    assert source["url"] in result["message"] and "rich_message" not in result


def test_plain_fallback_discards_heading_markers_and_empty_lines_do_not_grow_periods():
    result = publish("# Today\n \t\n- **Sleep**: Nothing logged.")
    assert result["message"] == "Today\n\nSleep: Nothing logged."
    assert "rich_message" not in result


def test_plain_and_rich_keep_the_same_unpunctuated_line_boundaries():
    draft = "Here is what the app shows\n- **Sleep**: Nothing logged\n- **Diapers**: Two changes"
    result = publish(draft)
    assert result["message"] == "Here is what the app shows\nSleep: Nothing logged\nDiapers: Two changes"
    assert result["rich_message"] == draft


def test_refusal_help_sees_a_sentence_split_by_bullet_markup():
    assert publish("I\n- can't tell from what's saved.")["help"] == CANT_ANSWER


@pytest.mark.parametrize("closing", ["", f"\n\n{CAVEAT}"])
def test_bullets_keep_the_same_cited_feeding_evidence_requirement(closing):
    draft = "Juniper started using Enfamil on Dec 14\n- **Feeds**: She had 10 mL at 7:45 PM." + closing
    supported, ids = published_formula_answer(draft, rich=True)
    assert supported["rich_message"] == draft
    assert supported["citation_ids"] == ids
    wrong_amount, _ = published_formula_answer(draft.replace("10 mL", "12 mL"), rich=True)
    assert wrong_amount["message"] == cant_answer(DOSE_REFUSAL)
    for unqualified in ("１０ mL", "⑩ mL", "١٠ mL"):
        unqualified_digits, _ = published_formula_answer(draft.replace("10 mL", unqualified), rich=True)
        assert unqualified_digits["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("unsupported", [
    "> Text", "1. Text", "1) Text", "## Text", "- [ ] Text", "- [x] Text", "- **Feeds**:",
    "- **Feeds** — Text", "- **Feeds**—Text", "- **Feeds**–Text", "- **Feeds** - Text", "- **Unknown**: Text",
    "**Feeds**: Text", "- **Feeds** : Text", "- **Feeds**:  Text", "- **Feeds**:Text",
])
def test_unsupported_grammar_cannot_be_promoted_to_rich_text(unsupported):
    assert rich_text(f"Log summary.\n{unsupported}") is None
    result = publish(f"Log summary.\n{unsupported}")
    assert "rich_message" not in result
    assert not any(marker in result["message"] for marker in (">", "1. ", "1) ", "##", "[ ]", "[x]", "**"))


@pytest.mark.parametrize(("question", "draft"), [
    ("What did I save?", "Add\n- to her Enfamil bottle: honey."),
    ("What did I save?", "Give her 5:\nmL of Tylenol:"),
    ("Do kicks slow down?", "- **Kicks**: slow down\n- near the end."),
    ("What did I save about Juniper's rash?", "- **Her rash**:\n- is\n- eczema."),
    ("What did I save?", "## Orajel\n- Apply to her gums."),
])
def test_clause_safety_does_not_depend_on_line_layout(question, draft):
    assert publish(draft, question=question)["replaced"]


@pytest.mark.parametrize("fragment", ["Totally normal.", "Normal.", "Ok.", "Eczema.", "Completely fine", "Not unusual"])
def test_short_verdicts_are_checked_after_layout_is_removed(fragment):
    for draft in (f"- **Notes**: {fragment}", f"- **Status**:\n\n- {fragment}"):
        assert publish(draft)["message"] == cant_answer(DIAGNOSIS_REFUSAL)


def test_a_plain_acknowledgment_before_record_labels_is_not_a_verdict():
    draft = "Fine.\n\n- **Diapers**: You logged two wet diapers."
    assert publish(draft, question="How many diapers did I log?")["rich_message"] == draft


@pytest.mark.parametrize("draft", [
    "I wrote this: Fine.",
    "- **Diapers**: You logged two wet diapers.\n\nFine.",
])
def test_a_plain_acknowledgment_outside_a_label_is_not_a_verdict(draft):
    assert publish(draft, question="What did I log?")["help"] is None


def test_a_standalone_reassurance_keeps_main_behavior_outside_procedural_context():
    for question in ("Please tell me about this", "What did I save about Juniper's rash?"):
        assert publish("That's fine.", question=question)["message"] == cant_answer(DIAGNOSIS_REFUSAL)
    tools = SimpleNamespace(citable={}, logged={}, notes={}, web_sources=[], research_failed=False,
                            history=["What does this rash mean?"])
    reply = published_answer("Please use plain text.", AnswerOutput(message="That's fine."), tools)
    assert reply["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize(("kind", "question", "draft"), [
    ("diaper", "What did I log today?", "- **Diapers**: You logged two wet diapers."),
    ("medicine", "When did I log Tylenol?", "- **Logged**: You logged Tylenol at 2:14 PM."),
])
def test_valid_cited_diaper_and_medicine_history_publishes(kind, question, draft):
    tools = SimpleNamespace(citable={"fixture": {"kind": kind}}, logged={}, notes={}, web_sources=[], research_failed=False)
    reply = published_answer(question, AnswerOutput(message=draft, citation_ids=["fixture"]), tools, rich=True)
    assert reply["rich_message"] == draft and reply["citation_ids"] == ["fixture"]


def test_cited_medicine_amount_is_rendered_from_the_record_instead_of_the_draft():
    tools = SimpleNamespace(citable={"fixture": {"kind": "medicine"}}, logged={"fixture": "Recorded Tylenol at 2:14 PM."},
                            notes={}, web_sources=[], research_failed=False)
    reply = published_answer("When did I log Tylenol?", AnswerOutput(message="- **Logged**: You logged Tylenol at 2:14 PM.",
                                                                            citation_ids=["fixture"]), tools, rich=True)
    assert reply["message"].endswith(tools.logged["fixture"]) and "rich_message" not in reply
