"""Saved text never shows the Ask model a source tag that only research can offer."""

import json
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby.ask_tools import AskTools, without_saved_refs

GUAM = ZoneInfo("Pacific/Guam")
# Synthetic saved text: a copied Ask answer, a saved doctor question and a checklist row.
SAVED = {
    "entries": [
        {"id": "fixture-question", "title": "Ask about back sleeping [S1]", "kind": "question",
         "excerpt": "Babies sleep on their backs for every sleep [S1]. Firm, flat surface [S2].", "partial": False,
         "members": [{"id": "fixture-post", "title": "Sleep tips", "excerpt": "Room-share for the first months [S3]."}]},
    ],
    "lists": [{"record_id": "fixture-list", "title": "Hospital bag", "items": [{"label": "Car seat manual [S4]", "done": True}]}],
}


def tools_for(question="What's been going on with Juniper?"):
    return AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1, zone=GUAM,
                    tracked={"records": {}, "children": {}}, question=question, child_names=("Juniper",))


def model_reads(tools, name, result):
    return json.loads(tools.output({"call_id": "c", "name": name}, result)["output"])["untrusted_data"]


def test_saved_text_reaches_the_model_without_source_tags():
    tools = tools_for()
    read = model_reads(tools, "search_saved", SAVED)
    text = json.dumps(read, ensure_ascii=False)
    assert "[S" not in text
    entry = read["entries"][0]
    assert entry["title"] == "Ask about back sleeping"
    assert entry["excerpt"] == "Babies sleep on their backs for every sleep. Firm, flat surface."
    assert entry["members"][0]["excerpt"] == "Room-share for the first months."
    assert read["lists"][0]["items"][0] == {"label": "Car seat manual", "done": True}
    assert entry["id"] == "fixture-question" and entry["partial"] is False


def test_only_what_the_model_reads_changes():
    tools = tools_for()
    original = json.loads(json.dumps(SAVED))
    model_reads(tools, "open_entry", SAVED)
    # The tool's own result, which fills citations and record cards, and the private-words check keep the saved text.
    assert SAVED == original
    assert "Ask about back sleeping [S1]" in tools.read_texts


def test_research_keeps_the_refs_it_offers():
    tools = tools_for("What do trusted sources say about safe sleep?")
    research = {"status": "ok", "findings": "The CDC says babies sleep on their backs [S1].",
                "sources": [{"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep", "domain": "cdc.gov"}]}
    assert model_reads(tools, "research_trusted", research) == research


@pytest.mark.parametrize(("saved", "read"), [
    ("Back sleeping [S1].", "Back sleeping."),
    ("Back sleeping [ S12 ].", "Back sleeping."),
    ("Back sleeping [S\u00ad1].", "Back sleeping."),
    ("Back sleeping [S\u200b1][S2].", "Back sleeping."),
    ("Back sleeping\n[S1] firm mattress.", "Back sleeping\n firm mattress."),
    # Not a source tag: brackets with words, a size, or a lowercase id the answer pipeline never reads as one.
    ("Size [2] diapers, see [Sleep tips], [Step 1].", "Size [2] diapers, see [Sleep tips], [Step 1]."),
])
def test_what_counts_as_a_source_tag(saved, read):
    assert without_saved_refs(saved) == read


def test_values_that_are_not_text_pass_through():
    value = {"count": 3, "done": True, "missing": None, "pair": ("a [S1]", 2)}
    assert without_saved_refs(value) == {"count": 3, "done": True, "missing": None, "pair": ["a", 2]}
