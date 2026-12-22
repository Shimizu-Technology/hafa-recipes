"""Rich Ask answers pass the same publication checks as prose."""

from types import SimpleNamespace

import pytest

from app.domains.baby.ask_safety import DIAGNOSIS_REFUSAL, DOSE_REFUSAL, cant_answer
from app.domains.baby.ask_v2 import published_answer
from app.domains.baby.provider import AnswerOutput
from tests.test_baby_ask_safety import published_formula_answer


def publish(message, *, rich=True, sources=()):
    tools = SimpleNamespace(citable={}, logged={}, notes={}, web_sources=sources, research_failed=False,
                            child_names=("Juniper",))
    return published_answer("What did I save about Juniper?", AnswerOutput(message=message), tools, rich=rich)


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


def test_only_a_capable_client_gets_rich_text_and_inline_refs_survive():
    draft = "Here is what I found.\n- **Sleep**: On their back [S1]."
    source = {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"}
    legacy = publish(draft, rich=False, sources=[source])
    rich = publish(draft, sources=[source])
    assert legacy["message"] == "Here is what I found. Sleep: On their back [S1]."
    assert legacy["sources"] == [source]
    assert rich == {**legacy, "rich_message": draft}
    assert "rich_message" not in publish("No sleep is logged today.")
    assert "rich_message" not in publish("# Heading\n- **Sleep**: Nothing logged.")


def test_bold_cannot_create_an_unoffered_reference():
    assert publish("- Note [**S1**].")["unconfirmed"]


def test_bullets_keep_the_same_cited_feeding_evidence_requirement():
    draft = "Juniper started using Enfamil on Dec 14.\n- She had **10 mL** at 7:45 PM."
    supported, ids = published_formula_answer(draft)
    assert supported["message"] == "Juniper started using Enfamil on Dec 14. She had 10 mL at 7:45 PM."
    assert supported["citation_ids"] == ids
    wrong_amount, _ = published_formula_answer(draft.replace("10 mL", "12 mL"))
    assert wrong_amount["message"] == cant_answer(DOSE_REFUSAL)
