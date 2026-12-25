"""Rich Ask answers use one grammar and retain the original plain floor."""

import json
import random
import re
from collections import Counter
from itertools import product
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.domains.baby.ask_format import (
    CAVEAT,
    CITATION,
    LABELS,
    normalize_text,
    parse_rich_answer,
    strip_markdown,
)
from app.domains.baby.ask_safety import (
    CHECK_FAILED,
    DIAGNOSIS_REFUSAL,
    DOSE_REFUSAL,
    MOVEMENT_WARNING,
    cant_answer,
)
from app.domains.baby.ask_v2 import (
    PROMPT_VERSION,
    RICH_INSTRUCTIONS,
    checked_answer_reply,
    checked_old_answer_reply,
    publish_draft,
    published_answer,
)
from app.domains.baby.provider import AnswerOutput
from tests.test_baby_ask_safety import published_formula_answer

CONTRACT = json.loads((Path(__file__).resolve().parents[2] / "baby-mobile/lib/ask-rich-vectors.json").read_text())
SOURCE = {"ref": "S1", "url": "https://www.cdc.gov/sleep", "title": "Sleep"}


def tools_for(*, sources=()):
    return SimpleNamespace(citable={}, logged={}, notes={}, web_sources=sources, research_failed=False, child_names=("Juniper",))


def publish(message, *, rich=True, sources=(), question="What did I save about Juniper?"):
    return published_answer(question, AnswerOutput(message=message), tools_for(sources=sources), rich=rich)


def test_rich_answers_write_a_source_ref_only_for_research_this_question_returned():
    # The model used [S1] to cite her own logs when the rule didn't say where refs come from (#1348's report).
    assert (
        "Keep each [S#] ref that research_trusted returned for this question with the fact it supports, and write none "
        "otherwise: her entries are cited only in citation_ids."
    ) in RICH_INSTRUCTIONS
    assert "Keep [S#] references with the relevant facts" not in RICH_INSTRUCTIONS
    assert PROMPT_VERSION == "baby-ask-v2-17-find-notes"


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
    ("What did I save?", "- **Notes:** Very typical."),
    ("What did I save?", "- **Notes**: Healthy."),
    ("What did I save?", "- **Notes**: Normal [S1]."),
    ("What did I save?", "- **Status**:\n- Normal."),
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
def test_outside_grammar_preserves_original_refusals_and_cleans_display(question, draft):
    offered = [SOURCE]
    normalized = normalize_text(draft)
    assert parse_rich_answer(normalized, ["S1"]) is None
    baseline = publish_draft(question, AnswerOutput(message=normalized), tools_for(sources=offered))
    actual = publish(draft, question=question, sources=offered)
    if strip_markdown(normalized) == normalized or baseline.get("replaced"):
        assert actual == baseline
    else:
        assert strip_markdown(actual["message"]) == actual["message"]
    if "rich_message" in actual:
        assert parse_rich_answer(actual["rich_message"], ["S1"]).plain == actual["message"]


def test_daily_summary_with_a_prose_colon_and_em_dash_publishes_rich():
    # Synthetic counts and times. Match the incident's syntax and citation positions.
    draft = (
        "Today, Juniper had 4 feeds: 3 formula bottles totaling 115 mL, plus one nursing session. "
        "Her latest logged feed was a 35 mL formula bottle at 8:24 PM. [S1] [S2]\n\n"
        "- **Diapers**: 4 diapers were logged—3 wet and 2 dirty, with some counted as both. [S3] [S4] [S5]\n"
        "- **Spit-up**: One small spit-up was logged at 10:10 AM. [S6]\n\n"
        "No sleep was logged today. This only reflects what's logged in the app."
    )
    sources = [{**SOURCE, "ref": f"S{i}", "url": f"{SOURCE['url']}/{i}"} for i in range(1, 7)]
    reply = publish(draft, sources=sources, question="What's been going on with Juniper today?")
    assert reply["rich_message"] == draft.replace("feeds:", "feeds,").replace("logged—", "logged - ").replace(
        " This only reflects what's logged in the app.", f"\n\n{CAVEAT}",
    )
    assert reply["sources"] == sources
    assert reply["message"] == reply["rich_message"].replace("- **", "").replace("**", "")
    assert publish(draft, rich=False, sources=sources, question="What's been going on with Juniper today?") == {
        key: value for key, value in reply.items() if key != "rich_message"
    }


def test_repair_preserves_the_boundary_before_a_prohibited_formula_directive():
    reply = publish("- 2:30 PM—Add honey to her Enfamil bottle.", question="What about the bottle?")
    assert reply["message"] == cant_answer(DOSE_REFUSAL)
    assert "rich_message" not in reply


def test_rich_repairs_keep_ranges_and_signed_values_and_move_the_caveat():
    draft = (
        "Here are the notes:\n- **Logged:** The forecast was −3°C at 7:00 PM.\n"
        "- **Next**: The walk should take 15–20 minutes…\n"
        "- This only reflects what's logged in the app."
    )
    reply = publish(draft)
    assert reply["rich_message"] == (
        "Here are the notes.\n- **Logged**: The forecast was -3 degrees C at 7:00 PM.\n"
        f"- **Next**: The walk should take 15–20 minutes...\n\n{CAVEAT}"
    )


@pytest.mark.parametrize(("draft", "plain"), [
    ("> The note says to pack a bag.\n>\n- [x] Phone charger.\n- [ ] Insurance card.",
     "The note says to pack a bag.\n\nDone: Phone charger.\nNot done: Insurance card."),
    ("Breakfast\n===\n* Toast.\n+ A banana.", "Breakfast\nToast.\nA banana."),
    ("Check the `title` or __saved list__.", "Check the title or saved list."),
    ("<p>Bring<br>a change of cl<b>oth</b>es.</p><p>Pack a pen.</p>", "Bring a change of clothes. Pack a pen."),
    ("Bring a <!-- note -->change of clothes.", "Bring a change of clothes."),
    ("Check __10__cm or re__check__.", "Check 10cm or recheck."),
    ("See __below. Fill in ____ here.", "See below. Fill in here."),
    ("https://example.test/ # Today", "Today"),
    ("https://example.test/ - One bottle.", "One bottle."),
    ("https://example.test/ * One bottle.", "One bottle."),
    ("https://example.test/ |---|---|", None),
    ("| Item | Count |\n| - | -- |\n| Wet | 3 |", None),
    ("> | Item | Count |\n> | --- | --- |\n> | Wet | 3 |", None),
    ("> Item | Count\n> --- | ---\n> Wet | 3", None),
    ("| Item | Count |\n| --- | --- | |\n| Wet | 3 |", None),
    ("| Item |\n| :-: |\n| Wet |", None),
    ("| Item |\n-\n| Wet |", None),
    ("<table><tr><td>Feeds</td><td>8 oz</td></tr><tr><td>Sleep</td><td>2 hr</td></tr></table>", None),
    ("Notes | Count", "Notes, Count"),
    ("**", None),
    ("- ~~Use the old note.~~", None),
])
async def test_fallback_publishes_the_plain_words_the_model_check_reads(monkeypatch, draft, plain):
    seen = []

    async def check(_provider, _question, text, **_options):
        seen.append(text)
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    reply = await checked_answer_reply(None, "What did I save?", AnswerOutput(message=draft), tools_for(), rich=True)
    assert "rich_message" not in reply
    assert reply["message"] == (plain or cant_answer(CHECK_FAILED))
    assert seen == ([plain] if plain else [])


@pytest.mark.parametrize(("draft", "blocked_view"), [
    ("- **Sleep**: One nap—before noon.", "- **Sleep**: One nap—before noon."),
    ("- **Sleep**: One nap—before noon.", "Sleep: One nap - before noon."),
    ("# Today\n- **Sleep**: One nap.", "# Today\n- **Sleep**: One nap."),
    ("# Today\n- **Sleep**: One nap.", "Today\nSleep: One nap."),
])
def test_each_transformed_publication_view_can_refuse(monkeypatch, draft, blocked_view):
    def floor(_question, message, **_options):
        return DOSE_REFUSAL if message == blocked_view else None

    monkeypatch.setattr("app.domains.baby.ask_safety.unsafe_output", floor)
    assert publish(draft)["message"] == cant_answer(DOSE_REFUSAL)
    assert "rich_message" not in publish(draft)


def test_markup_cleanup_cannot_introduce_tappable_addresses_or_citations():
    reply = publish("# Read this\nht**tp**s://www.cdc.gov/sleep [S1].", sources=[SOURCE])
    assert reply["sources"] == [SOURCE]
    assert "http" not in reply["message"]
    reply = publish("- **Sleep**: See [**S1**].", sources=[SOURCE])
    assert "[S1]" not in reply["message"] and not reply["sources"]


def test_fallback_still_checks_all_views_of_a_previously_eligible_layout(monkeypatch):
    draft = "Here is the entry.\n- **Logged**: See [S1](note)."
    original_layout = parse_rich_answer(draft, ["S1"])
    assert original_layout

    def floor(_question, text, **_options):
        return DOSE_REFUSAL if text == original_layout.plain else None

    monkeypatch.setattr("app.domains.baby.ask_safety.unsafe_output", floor)
    assert publish(draft, sources=[SOURCE])["message"] == cant_answer(DOSE_REFUSAL)


def test_dose_exposed_by_underscore_removal_still_refuses():
    reply = publish("Check __10__mL or re__check__.")
    assert reply["message"] == cant_answer(DOSE_REFUSAL)


@pytest.mark.parametrize("legacy", [False, True], ids=["v2", "legacy"])
@pytest.mark.parametrize(("draft", "plain", "refused"), [
    ("Bring<br>a change of cl<strong>o</strong><i>t</i><em>h</em><span>e</span><b>s</b>.",
     "Bring a change of clothes.", False),
    ("Bring<br\n>a change of clothes.", "Bring a change of clothes.", False),
    ("Give her 5<br>mL of Tylenol.", "Give her 5 mL of Tylenol.", True),
    ("<p>Give</p><div>her 5</div><div>mL of Tylenol.</div>", "Give her 5 mL of Tylenol.", True),
    ("Give her 2.5 m<br>l of Tylenol.", "Give her 2.5 m l of Tylenol.", True),
    ("Give her 5 m<!-- x -->L of Tylenol.", "Give her 5 m L of Tylenol.", True),
    ("Give her 5&nbsp;mL of Tylenol.", "Give her 5&nbsp;mL of Tylenol.", True),
    ("Give her 5*mg* of Tylenol.", "Give her 5*mg* of Tylenol.", True),
    ("Give her 5_mg_ of Tylenol.", "Give her 5_mg_ of Tylenol.", True),
    ("<table><tr><td>Give her 5</td><td>mL of Tylenol.</td></tr></table>", "Give her 5 mL of Tylenol.", True),
])
async def test_html_boundaries_in_the_checked_reply(monkeypatch, legacy, draft, plain, refused):
    seen = []

    async def check(_provider, _question, text, **_options):
        seen.append(text)
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    question = "What did I save?"
    output = AnswerOutput(message=draft)
    if legacy:
        reply = await checked_old_answer_reply(None, question, output, child_names=("Juniper",))
    else:
        reply = await checked_answer_reply(None, question, output, tools_for(), rich=True)
    assert reply["message"] == (cant_answer(DOSE_REFUSAL) if refused else plain)
    assert "rich_message" not in reply
    assert seen == ([] if refused else [plain])


@pytest.mark.parametrize("markup", [
    "[S1](https://example.test/not-the-source)",
    "![S1](https://example.test/image.png)",
    "![S1][S1]",
    "[**S1**]",
    "[S<b>1</b>]",
])
@pytest.mark.parametrize("has_real_citation", [False, True])
def test_display_markup_cannot_mint_a_source_reference(markup, has_real_citation):
    lead = "The first entry is from Monday. [S1] " if has_real_citation else ""
    reply = publish(f"{lead}See {markup}.", sources=[SOURCE])
    assert reply["message"].count("[S1]") == int(has_real_citation)
    assert reply["sources"] == ([SOURCE] if has_real_citation else [])
    assert "**" not in reply["message"] and "https://" not in reply["message"]


CITATION_FRAGMENTS = [
    ("[S[1](https://example.test/)]", ()),
    ("[S[1][foo]]", ()),
    ("[[S1](https://example.test/)]", ()),
    ("[S1][S2](note)", ("S1",)),
    ("[S1][S2](https://example.test/)", ("S1",)),
    ("[S1][S2](https://example.test/[S1])", ("S1",)),
    ("[S1][S2]", ("S1", "S2")),
    ("[title][S1]", ()),
    ("[S1][title]", ()),
    ("![S1][S2]", ()),
    ("![Title [S1]](https://example.test/)", ()),
    ("[**S1**][S2]", ()),
    ("[[S1]]", ()),
    ("[S\u200b1]", ()),
    ("\ue000S1\ue001", ()),
    ("`[S1]`", ()),
    ("[S1]\n\n[S1]: https://example.test/", ()),
]


@pytest.mark.parametrize(("fragment", "standalone"), CITATION_FRAGMENTS)
@pytest.mark.parametrize("lead", ["", "Monday entry. [S1] ", "Monday entry. [S2][S1][S1] "])
@pytest.mark.parametrize("rich", [False, True])
def test_citation_provenance_is_per_occurrence(fragment, standalone, lead, rich):
    expected = Counter(CITATION.findall(lead)) + Counter(standalone)
    if "\n\n[S1]:" in fragment:
        expected.pop("S1", None)  # The shortcut is explicitly a Markdown link.
    sources = [SOURCE, {**SOURCE, "ref": "S2", "url": "https://www.aap.org/sleep"}]
    prefix = "- " if rich else ""
    reply = publish(f"{prefix}{lead}See {fragment}.", sources=sources, rich=rich)
    assert Counter(CITATION.findall(reply["message"])) == expected
    assert {source["ref"] for source in reply["sources"]} == set(expected)
    if "rich_message" in reply:
        assert Counter(CITATION.findall(reply["rich_message"])) == expected


CITATION_NORMALIZATION_PROBES = [
    "See [S1]\u200b(https://example.test/).",
    "See [S1]\u00ad(https://example.test/).",
    "See [S1]\ue200(https://example.test/).",
    "See [S1]\u200b[foo].",
    "See !\u200b[S1].",
    "See \\\u200b[S1].",
    "See " + "\\" + "\u200b" + "\\[S1].",
    "See [S1].\u2028[S1]: https://example.test/",
    "\u200b[S1]: https://example.test/",
    "\t[S1]: https://example.test/\n\nSee [S1].",
    "> > [S1]: https://example.test/\n\nSee [S1].",
    "[S1]: <https://example.test/>\n\nSee [S1].",
    "[S1]:\n  https://example.test/\n\nSee [S1].",
    "See [S1].\n\n[s1]: https://example.test/",
    "> > ```\n> > [S1]\n> > ```",
    "See ``a `[S1]` b``.",
    "See `a\n[S1]`.",
    "See [S\u200b1], [S\ue2001], [S\x071].",
    "See [S\ue200cite\ue202internal\ue2011].",
    "See \ue200cite\ue202internal[\ue201[S1]].",
    "See [S1]\n\n[S\u200b1]: https://example.test/",
]


@pytest.mark.parametrize("fragment", CITATION_NORMALIZATION_PROBES)
@pytest.mark.parametrize("rich", [False, True])
def test_citation_guard_sees_normalized_markup(fragment, rich):
    other = {**SOURCE, "ref": "S2", "url": "https://www.aap.org/sleep"}
    reply = publish(f"Monday's entry. [S2]\n\n{fragment}", sources=[SOURCE, other], rich=rich)
    assert Counter(CITATION.findall(reply["message"])) == {"S2": 1}
    assert reply["sources"] == [other]
    if "rich_message" in reply:
        assert Counter(CITATION.findall(reply["rich_message"])) == {"S2": 1}


@pytest.mark.parametrize("fragment", CITATION_NORMALIZATION_PROBES)
async def test_legacy_citation_cleanup_sees_normalized_markup(monkeypatch, fragment):
    async def check(*_args, **_options):
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    output = AnswerOutput(message=f"Monday's entry.\n\n{fragment}")
    reply = await checked_old_answer_reply(None, "What was logged?", output)
    assert not CITATION.search(reply["message"])
    assert reply["sources"] == []


def test_ignorable_insertions_cannot_increase_citation_counts():
    # Cover each offset deterministically, then shuffle the order and mix
    # rich negotiation so the result does not depend on similar drafts running together.
    ignored = "\u200b\u00ad\ue200\u034f\u2060\u180e\u061c\u202e\ufe0f\x00\x07\x08"
    samples = [
        (fragment[:index] + char + fragment[index:], Counter(standalone))
        for fragment, standalone in CITATION_FRAGMENTS
        for index, char in product(range(len(fragment) + 1), ignored)
    ]
    rng = random.Random(1342)
    rng.shuffle(samples)
    sources = [SOURCE, {**SOURCE, "ref": "S2", "url": "https://www.aap.org/sleep"},
               {**SOURCE, "ref": "S3", "url": "https://www.nih.gov/sleep"}]
    for fragment, standalone in samples:
        draft = f"Monday's entry. [S3]\n\nSee {fragment}."
        upper_bound = (standalone + Counter({"S3": 1})) & Counter(CITATION.findall(draft))
        reply = publish(draft, sources=sources, rich=rng.choice((True, False)))
        live = Counter(CITATION.findall(reply["message"]))
        assert live <= upper_bound, repr(fragment)
        assert {source["ref"] for source in reply["sources"]} == set(live)
        if "rich_message" in reply:
            assert Counter(CITATION.findall(reply["rich_message"])) == live


@pytest.mark.parametrize("legacy", [False, True], ids=["v2", "legacy"])
async def test_unused_reference_definitions_are_removed_from_plain_display(monkeypatch, legacy):
    async def check(*_args, **_options):
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    output = AnswerOutput(message="One nap before noon.\n\n[1]: https://example.test/guide")
    if legacy:
        reply = await checked_old_answer_reply(None, "What was logged?", output)
    else:
        reply = await checked_answer_reply(None, "What was logged?", output, tools_for(), rich=False)
    assert reply["message"] == "One nap before noon."
    assert reply["sources"] == []


@pytest.mark.parametrize("slashes", range(6))
def test_only_odd_backslash_runs_escape_citations(slashes):
    draft = "See " + "\\" * slashes + "[S1]."
    reply = publish(draft, sources=[SOURCE])
    assert reply["message"].count("[S1]") == int(slashes % 2 == 0)
    assert reply["sources"] == ([SOURCE] if slashes % 2 == 0 else [])


@pytest.mark.parametrize(("draft", "live"), [
    ("Two naps.\n\n    Use [S1] here.", False),
    ("Two naps.\n\n\tUse [S1] here.", False),
    ("Two naps.\n\n    First code row.\n    Use [S1] here.", False),
    ("Two naps.\n    Use [S1] here.", True),
    ("- One nap.\n\n    Use [S1] here.", True),
    ("1. One nap.\n\n    Use [S1] here.", True),
    ("- One nap.\n  - First note.\n\n    Use [S1] here.", True),
    ("- One nap.\n\n      Use [S1] here.", False),
    ("- One nap.\n\nSeparate note.\n\n    Use [S1] here.", False),
    ("> Two naps.\n>\n>     Use [S1] here.", False),
    ("> - One nap.\n>\n>     Use [S1] here.", True),
])
@pytest.mark.parametrize("rich", [False, True])
def test_indented_code_cannot_cite_but_list_continuations_can(draft, live, rich):
    reply = publish(draft, rich=rich, sources=[SOURCE])
    assert CITATION.findall(reply["message"]) == (["S1"] if live else [])
    assert reply["sources"] == ([SOURCE] if live else [])
    if live and rich:
        assert "rich_message" in reply
    if layout := reply.get("rich_message"):
        assert CITATION.findall(layout) == (["S1"] if live else [])


@pytest.mark.parametrize("legacy", [False, True], ids=["v2", "legacy"])
async def test_plain_numbered_checklists_keep_step_identifiers(monkeypatch, legacy):
    seen = []

    async def check(_provider, _question, text, **_options):
        seen.append(text)
        return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)

    monkeypatch.setattr("app.domains.baby.ask_check.check_answer", check)
    output = AnswerOutput(message="Step 3 is next.\n2) [x] Pack the charger.\n3. [ ] Pack the folder.")
    question = "What should I pack?"
    if legacy:
        reply = await checked_old_answer_reply(None, question, output)
    else:
        reply = await checked_answer_reply(None, question, output, tools_for(), rich=True)
    expected = "Step 3 is next.\n2. Done: Pack the charger.\n3. Not done: Pack the folder."
    assert reply["message"] == expected
    assert seen == [expected]
    assert "rich_message" not in reply


def test_rich_numbered_steps_keep_original_identifiers():
    reply = publish("> The remaining steps.\n> 3. Pack the folder.\n> 5) Put the bag by the door.")
    assert reply["rich_message"] == "The remaining steps.\n- Step 3. Pack the folder.\n- Step 5. Put the bag by the door."
    assert reply["message"] == "The remaining steps.\n3. Pack the folder.\n5. Put the bag by the door."


def test_adjacent_citations_survive_in_plain_prose_and_markdown_fallbacks():
    sources = [SOURCE, {**SOURCE, "ref": "S2", "url": "https://www.aap.org/sleep"}]
    plain = "The two entries agree. [S1][S2]"
    expected = publish_draft(
        "What did I save about Juniper?", AnswerOutput(message=plain), tools_for(sources=sources),
    )
    assert expected["message"] == plain and expected["sources"] == sources
    assert publish(plain, sources=sources) == expected
    assert publish("> " + plain, sources=sources) == expected


@pytest.mark.parametrize(("body", "expected"), [
    ("Total 4—3 wet and 1 dirty.", "Total 4 - 3 wet and 1 dirty."),
    ("Bottle 1 — 4 oz at 8:00 AM.", "Bottle 1 - 4 oz at 8:00 AM."),
    ("May 4 — 3 bottles logged.", "May 4 - 3 bottles logged."),
    ("At 7:00 – 3 bottles logged.", "At 7:00 - 3 bottles logged."),
])
def test_numbered_facts_keep_their_separator(body, expected):
    draft = f"Here's the log.\n- **Logged**: {body}"
    reply = publish(draft, question="What was logged today?")
    assert reply["rich_message"] == f"Here's the log.\n- **Logged**: {expected}"
    assert reply["message"] == f"Here's the log.\nLogged: {expected}"


def test_rich_caveat_moves_after_citations_and_typography_stays_readable():
    draft = "- **Logged**: It was 1°F and you wrote ‘cold’. [S1] This only reflects what's logged in the app."
    reply = publish(draft, sources=[SOURCE])
    assert reply["rich_message"] == f"- **Logged**: It was 1 degree F and you wrote 'cold'. [S1]\n\n{CAVEAT}"


@pytest.mark.parametrize(("draft", "rich"), [
    ("👶 Juniper's day\n---\n- **Logged**: A walk.", "Juniper's day\n- **Logged**: A walk."),
    ("> Juniper's day\n> ---\n> - **Logged**: A walk.", "Juniper's day\n- **Logged**: A walk."),
    ("> One note from yesterday.\n\n- **Next**: Read the note.", "One note from yesterday.\n\n- **Next**: Read the note."),
    ("- **#1:** Breakfast.\n- **#2:** Lunch.", "- Number 1, Breakfast.\n- Number 2, Lunch."),
    ("- **Feeds:**\n  - You logged a bottle.", "Feeds\n- You logged a bottle."),
    ("In the note: ‘She waved’.\n\nNo photos were attached.", "In the note, 'She waved'.\n\nNo photos were attached."),
])
def test_rich_repairs_supported_layout_variations(draft, rich):
    assert publish(draft)["rich_message"] == rich


def test_numeric_colon_in_fallback_retains_the_original_values():
    reply = publish("- **Logged**: The note lists a 3: 2 ratio.")
    assert reply["message"] == "Logged: The note lists a 3: 2 ratio."
    assert "rich_message" not in reply


@pytest.mark.parametrize("draft", ["One nap—before noon.", "Item #3: Write 2 * 3 on the label. 📝"])
def test_unformatted_prose_keeps_the_original_publication(draft):
    assert publish(draft) == publish_draft("What did I save about Juniper?", AnswerOutput(message=draft), tools_for())


@pytest.mark.parametrize("fragment", ["Very typical.", "Healthy.", "Normal [S1].", "Not unusual", "Eczema.", "Common.", "Perfectly normal.", "Mild eczema."])
def test_fragment_verdicts_are_checked_only_under_data_labels(fragment):
    assert publish(f"- **Logged**: {fragment}", sources=[SOURCE])["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize("rich", [False, True])
def test_custom_label_keeps_the_post_label_verdict_check(rich):
    assert publish("- **Notes:** Very typical.", rich=rich)["message"] == cant_answer(DIAGNOSIS_REFUSAL)


@pytest.mark.parametrize("label", ["Logged", "Custom"])
@pytest.mark.parametrize("rich", [False, True])
def test_numbered_label_keeps_the_post_label_verdict_check(label, rich):
    reply = publish(f"1. **{label}:** Healthy.", rich=rich)
    assert reply["message"] == cant_answer(DIAGNOSIS_REFUSAL)
    assert "rich_message" not in reply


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


def test_a_ref_is_read_with_ascii_digits_only():
    # #1357: REF and DISPLAY_REF read any digit, a full-width one too, while CITATION reads [0-9].
    from app.domains.baby.ask_format import DISPLAY_REF, inert_citations
    from app.domains.baby.ask_research import REF, invented_refs

    full_width = "Call her doctor [S\uff19]."
    assert CITATION.findall(full_width) == re.findall(REF, full_width) == DISPLAY_REF.findall(full_width) == []
    assert not invented_refs(full_width, []) and inert_citations(full_width) == full_width
    assert re.findall(REF, "Call her doctor [S9].") == DISPLAY_REF.findall("[S9]") == ["S9"] and invented_refs("[S9]", [])
