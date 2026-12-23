"""Saved text never shows the Ask model a source tag that only research can offer."""

import json
import random
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby.ask_format import (
    LIVE_REF,
    normalize_text,
    without_live_refs,
)
from app.domains.baby.ask_research import invented_refs
from app.domains.baby.ask_tools import AskTools, without_saved_refs
from app.domains.baby.ask_v2 import question_input
from app.domains.baby.chat import excerpt_for, strip_assistant_control_markers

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


def live(text):
    """Whether the answer pipeline would read an [S#] ref in text, before or after its cleanup."""
    return any(invented_refs(view, ()) for view in (text, normalize_text(text), strip_assistant_control_markers(normalize_text(text))))


def tools_for(question="What's been going on with Juniper?"):
    return AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1, zone=GUAM,
                    tracked={"records": {}, "children": {}}, question=question, child_names=("Juniper",))


def model_reads(tools, name, result):
    return json.loads(tools.output({"call_id": "c", "name": name}, result)["output"])["untrusted_data"]


def test_saved_text_reaches_the_model_without_source_tags():
    tools = tools_for()
    read = model_reads(tools, "search_saved", SAVED)
    assert not live(json.dumps(read, ensure_ascii=False))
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
    ("safest [S1] and firm", "safest and firm"),
    ("Back sleeping\n[S1] firm mattress.", "Back sleeping\n firm mattress."),
    # Removing one tag can assemble another.
    ("Back sleeping [S[S2]1].", "Back sleeping."),
    ("Back sleeping [S1[S2]].", "Back sleeping."),
    ("Back sleeping [[S1]].", "Back sleeping."),
    # Digits other than ASCII are digits to the pipeline's ref pattern.
    ("Back sleeping [S\uff11].", "Back sleeping."),
    ("Back sleeping [S\u0661].", "Back sleeping."),
    # Normalization drops these, inside the brackets or between digits.
    ("Back sleeping [S\u00ad1].", "Back sleeping."),
    ("Back sleeping [S\u200b1][S2].", "Back sleeping."),
    ("Back sleeping [S1\u200b2].", "Back sleeping."),
    ("Back sleeping [S1\u00ad0].", "Back sleeping."),
    ("Back sleeping [S\u31641].", "Back sleeping."),
    ("Back sleeping [S\u115f1].", "Back sleeping."),
    ("Back sleeping [S\u11601].", "Back sleeping."),
    ("Back sleeping [S\uffa01].", "Back sleeping."),
    ("Back sleeping [S\x001].", "Back sleeping."),
    ("Back sleeping [S\ue200cite\ue202turn0\ue2011].", "Back sleeping."),
    # Cleanup removes a provider control marker whole, ref and all, but the text as written still holds it.
    ("\ue200cite\ue202[S1]\ue201", "\ue200cite\ue202\ue201"),
    ("x\ue200cite\ue202[S1]\ue201y", "x\ue200cite\ue202\ue201y"),
    # Between words, a space keeps them apart, judged by what's left once invisible characters go.
    ("sleep[S1]safe", "sleep safe"),
    ("sleep[S1]\u200bsafe", "sleep \u200bsafe"),
    ("sleep\u200b[S1]safe", "sleep\u200b safe"),
    ("[x[S1]y]", "[xy]"),
])
def test_every_spelling_the_pipeline_reads_as_a_ref_is_removed(saved, read):
    assert live(saved) and without_live_refs(saved) == read and not live(read)


@pytest.mark.parametrize("saved", [
    # The pipeline never reads these as refs, so they stay as written.
    "[S-1]", "[S/102]", "[S: 1]", "[S+1]", "[S#1]", "[ S12 ]", "[S\t1]",
    # Full-width brackets or letter, and a lowercase s.
    "\uff3bS1\uff3d", "[\uff331]", "[s1]",
    "Size [2] diapers, see [Sleep tips], [Step 1].",
])
def test_brackets_the_pipeline_does_not_read_as_a_ref_stay(saved):
    assert not live(saved) and without_live_refs(saved) == saved


def test_nothing_the_pipeline_reads_as_a_ref_survives():
    pieces = ["[", "]", "S", "s", "1", "2", "\uff11", "\u0661", "\u200b", "\u00ad", "\u3164", "\u115f", "\u1160",
              "\uffa0", "\x00", "\t", " ", "-", "\r\n", "\ue200cite\ue202t\ue201", "\ue200cite\ue202", "\ue201", "\ue200",
              "word", "."]
    shuffled = random.Random(1349)
    for _ in range(20_000):
        text = "".join(shuffled.choice(pieces) for _ in range(shuffled.randint(1, 12)))
        cleaned = without_live_refs(text)
        assert not live(cleaned), repr(text)
        if not live(text):
            assert cleaned == text, repr(text)


def test_keys_and_values_that_are_not_text():
    value = {"count": 3, "done": True, "missing": None, "pair": ("a [S1]", 2), "label [S2]": "kept"}
    assert without_saved_refs(value) == {"count": 3, "done": True, "missing": None, "pair": ["a", 2], "label": "kept"}


@pytest.mark.parametrize("control", ["\x00", "\x07", "\x0e", "\x7f"])
def test_a_log_field_is_cleaned_before_serializing_escapes_it(control):
    # json.dumps writes a control character as an escape, which would hide the tag from the cleanup after it.
    # (A tab or \x1f normalizes to a space, and [S 1] is no ref: test_brackets_the_pipeline_does_not_read_as_a_ref_stay.)
    record = SimpleNamespace(kind="diaper", title="Diaper", body="Wet", data={"note": f"Rash cream [S{control}1]", "type": "wet"})
    excerpt = excerpt_for(record, [])
    assert '"note": "Rash cream"' in excerpt and "\\u00" not in excerpt


def test_the_private_words_check_reads_the_saved_excerpt_and_the_cleaned_one():
    record = SimpleNamespace(kind="diaper", title="Diaper", body="Wet", data={"note": "Rash cream [S\x001]", "type": "wet"})
    read_texts = []
    excerpt = excerpt_for(record, [], raw_texts=read_texts)
    assert "\\u0000" not in excerpt and len(read_texts) == 1 and "\\u0000" in read_texts[0]
    tools = tools_for()
    model_reads(tools, "open_entry", {"id": "fixture-log", "title": "Diaper", "excerpt": excerpt})
    assert excerpt in tools.read_texts
    # Nothing to clean, nothing added.
    unchanged = []
    excerpt_for(SimpleNamespace(kind="diaper", title="Diaper", body="Wet", data={"type": "wet"}), [], raw_texts=unchanged)
    assert unchanged == []


def test_a_saved_child_name_reaches_the_model_without_a_tag():
    pack = {"children": [{"name": "Juniper [S1]", "stage": "baby", "profile": {"feeding": "bottle [S2]"}}], "today": "2026-11-04"}
    sent = json.loads(question_input(message="What's been going on with Juniper?", now_local="2026-11-04T20:00+10:00",
                                     context_pack=pack, history=[])[0]["content"])
    assert sent["context_pack"]["children"][0]["name"] == "Juniper"
    assert sent["context_pack"]["children"][0]["profile"] == {"feeding": "bottle"}
    assert pack["children"][0]["name"] == "Juniper [S1]"  # Safety checks and tools keep the saved name.


async def test_the_eval_world_shows_the_model_what_production_does():
    from evals.baby_ask_eval import WorldTools

    actor = {"children": [{"id": "fixture-child", "name": "Juniper"}], "journal": [], "logs": [],
             "saved": [{"id": "fixture-question", "kind": "question", "title": "Ask about back sleeping [S1]",
                        "excerpt": "Babies sleep on their backs [S\u200b1]."}]}
    tools = WorldTools(actor, question="What's been going on with Juniper?")
    call = {"call_id": "c", "name": "search_saved", "arguments": json.dumps({"query": "sleeping"})}
    output = json.loads((await tools.run([call], SimpleNamespace()))[0]["output"])["untrusted_data"]
    assert not live(json.dumps(output, ensure_ascii=False))
    assert output["entries"][0]["title"] == "Ask about back sleeping"
    assert LIVE_REF.search(tools.read_texts[0]) or "[S1]" in " ".join(tools.read_texts)
