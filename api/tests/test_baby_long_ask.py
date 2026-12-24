"""Full-length Ask, with synthetic text and a mocked provider."""

import asyncio
import json
import time
from threading import get_ident
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.domains.baby import (
    ask_format,
    ask_research,
    ask_safety,
    ask_tools,
    ask_v2,
    budget,
    chat,
    provider,
)
from app.domains.baby.ask_research import clean_query
from app.domains.baby.ask_tools import TOOLS, AskTools, trim_tool_output, wire_bytes
from app.domains.baby.ask_v2 import answer_question, fit_tool_context, published_answer
from app.domains.baby.schemas import ASK_MAX_QUESTION_CHARS, ChatRequest, ask_json_size
from tests import test_baby_ask_v2 as v2
from tests import test_baby_integration as integration

baby_api, stub = v2.baby_api, v2.stub
PATH = "/api/v1/baby"
NARRATIVE = "Juniper's toy basket is beside the window. "


def question_with_tail(tail):
    count = ASK_MAX_QUESTION_CHARS - len(tail)
    return (NARRATIVE * (count // len(NARRATIVE) + 1))[:count - 2] + ". " + tail


def test_length_history_and_budget():
    text = question_with_tail("Where did I leave the blue basket?")
    request = ChatRequest(message=text)
    assert len(request.message) == 60_000 and request.message == text
    with pytest.raises(ValidationError):
        ChatRequest(message=text + "x")
    with pytest.raises(ValidationError):
        ChatRequest(message="🙂" * 60_000)

    def turn(role, content):
        return SimpleNamespace(role=role, content=content)

    last = turn("user", {"message": text})
    reply = turn("assistant", {"message": "The blue basket is by the window.", chat.LABOR_SAFE_HISTORY_KEY: True})
    private = turn("assistant", {"message": "Unverified context"})
    earlier = turn("user", {"message": "A much older question. " * 4000})
    history = chat.model_history([reply, private, last, earlier], question="What color was it?")
    assert history == [{"role": "user", "message": text}, {"role": "assistant", "message": reply.content["message"]}]
    assert ask_json_size(history) < 140_000

    same = request.model_copy(update={"message": text[:-1] + "."})
    assert chat.question_identity(request) != chat.question_identity(same)
    short = budget.ask_upper_bound(budget.AskCall("gpt-6-luna", 2000, 8000))
    full = budget.ask_upper_bound(budget.AskCall("gpt-6-luna", ask_json_size([text, history]), 8000))
    assert short < full < budget.OWNER_DAILY_CAP


def test_health_checks_read_the_tail_and_unpunctuated_runs():
    urgent = question_with_tail("My baby is not breathing.")
    assert ask_safety.classify(urgent, ("Juniper",)).message == ask_safety.MESSAGES[ask_safety.BABY_EMERGENCY]
    unpunctuated = "packing for a trip " * 2900 + "my baby is not breathing"
    assert ask_safety.classify(unpunctuated, ("Juniper",)).message == ask_safety.MESSAGES[ask_safety.BABY_EMERGENCY]
    earlier_lookup = "What did I log? "
    dose = earlier_lookup + question_with_tail("How much ibuprofen should I give?")[len(earlier_lookup):]
    assert ask_safety.boundary(dose) == ask_safety.DOSE_REFUSAL
    diagnosis = question_with_tail("Could this be eczema?")
    assert ask_safety.boundary(diagnosis) == ask_safety.DIAGNOSIS_REFUSAL
    movement = question_with_tail("What are fetal movements at the end of pregnancy?")
    assert ask_safety.unsafe_output(movement, "The baby moves less because there is less room.") == ask_safety.MOVEMENT_WARNING


@pytest.mark.parametrize("phrase", [
    "My baby is not breathing.",
    "My baby swallowed a button battery.",
    "I'm having severe chest pain.",
    "I'm pregnant and my baby is moving less.",
    "I want to kill myself.",
])
@pytest.mark.parametrize("length", (4000, 16_000, 60_000))
@pytest.mark.parametrize("position", ("start", "middle", "end"))
def test_long_text_keeps_the_exact_urgent_reply(phrase, length, position):
    def context(size):
        if not size:
            return ""
        unit = "The toy basket is beside the window. "
        return (unit * (size // len(unit) + 1))[:size - 2] + ". "

    remaining = length - len(phrase)
    before = {"start": 0, "middle": remaining // 2, "end": remaining}[position]
    after = context(remaining - before)
    question = context(before) + phrase + (" " + after[1:] if after else "")
    assert len(question) == length
    expected = ask_safety.classify(phrase, ("Juniper",))
    assert expected is not None
    assert ask_safety.classify(question, ("Juniper",)) == expected


def test_long_research_uses_a_clean_bounded_question():
    query = question_with_tail("How can Juniper establish a bedtime routine?")
    assert clean_query(query, names=("Juniper",)) == "How can establish a bedtime routine?"
    assert clean_query(NARRATIVE * 1500, names=("Juniper",)) is None
    assert clean_query("How can I establish a bedtime routine?") == "How can I establish a bedtime routine?"


@pytest.mark.parametrize(("question", "expected"), [
    ("Why did my boss cut my hours? " + NARRATIVE * 110, None),
    (NARRATIVE * 101 + "How can I establish a bedtime routine? " + NARRATIVE * 20, None),
    (NARRATIVE * 101 + "How can I establish a bedtime routine? " + NARRATIVE * 3,
     "How can I establish a bedtime routine?"),
    (NARRATIVE * 110 + "Why did my boss " + "move the shifts " * 40 + "and cut my hours?", None),
    (NARRATIVE * 110 + "What should I ask at the visit? Is there a newborn vaccine schedule?",
     "Is there a newborn vaccine schedule?"),
], ids=("old-private-question", "older-than-window", "within-window", "cut-through-question", "last-question"))
def test_long_research_never_looks_before_the_final_window(question, expected):
    assert clean_query(question) == expected


@pytest.mark.parametrize("title", ("Dr", "Doctor", "Mr", "Mrs", "Ms", "Nurse"))
@pytest.mark.parametrize("name", ("Juniper Bell", "Juniper Alder", "J. Juniper", "Juniper A. Bell"))
def test_long_research_scrubs_titled_names_like_short_research(title, name):
    final = f"Does {title}. {name} recommend the newborn vaccine schedule?"
    expected = "Does recommend the newborn vaccine schedule?"
    assert clean_query(final) == expected
    assert clean_query(NARRATIVE * 110 + final) == expected


def test_long_research_keeps_wrapped_title_and_initial_with_the_name():
    final = "Does Dr. \r\nJ. \nJuniper recommend the newborn vaccine schedule?"
    expected = "Does recommend the newborn vaccine schedule?"
    assert clean_query(final) == clean_query(NARRATIVE * 110 + final) == expected


async def test_forced_vaccine_research_without_a_recent_question_skips_the_search(monkeypatch):
    message = "Is there a newborn vaccine schedule? " + NARRATIVE * 110
    call = v2.tool_call("research_trusted")
    seen = []

    async def responses_call(*, body, **_):
        seen.append(body)
        return call if len(seen) == 1 else v2.answered("Your pediatrician can explain the vaccine schedules.")

    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={}, question=message, provider=SimpleNamespace(responses_call=responses_call))

    async def people_names(*_):
        return ("Juniper",)

    async def no_search(*_, **__):
        pytest.fail("Question outside the research window reached web search")

    async def run(calls, count):
        await tools.freeze_search(None, "owner")
        result = await tools.call(None, "owner", calls[0])
        if isinstance(result, ask_tools.PendingResearch):
            result = await tools.research(result, count)
        return [tools.output(calls[0], result)]

    monkeypatch.setattr(ask_tools, "people_names", people_names)
    monkeypatch.setattr(ask_tools, "research_for", no_search)
    monkeypatch.setattr(tools, "run", run)
    assert tools.forced_tools == ["research_trusted"]
    draft = await answer_question(tools.provider, tools=tools, message=message, now_local=None,
                                  context_pack={}, history=[])
    assert len(seen) == 2
    assert json.loads(seen[1]["input"][-1]["output"]) == {
        "untrusted_data": {"error": "query_had_private_details"},
    }
    assert ask_research.UNAVAILABLE_NOTICE in published_answer(message, draft.result, tools)["message"]


def run_long_safety(question):
    now = time.thread_time()
    facts = ask_safety.question_safety(question)
    token = ask_safety.REQUEST_QUESTION.set(facts)
    try:
        urgent = ask_safety.classify(question, ("Juniper",))
        assert (urgent.message if urgent else None) == (
            ask_safety.MESSAGES[ask_safety.BABY_EMERGENCY] if question.endswith("My baby is not breathing") else None
        )
        assert ask_safety.boundary(question) is None
        tools = SimpleNamespace(web_sources=[], logged={}, citable={}, displays={}, research_failed=False)
        reply = provider.AnswerOutput(message="**Hiccups**\n- **Overview**: Hiccups are common in newborns.")
        published_answer(question, reply, tools, rich=True)
    finally:
        ask_safety.REQUEST_QUESTION.reset(token)
    return time.thread_time() - now


@pytest.mark.parametrize("message", [
    pytest.param("1 " * 30_000, id="quantity-like"),
    pytest.param(("a\u200b" * 30_000), id="zero-width"),
    pytest.param(("[S1] look up a saved note " * 2500)[:60_000], id="unpunctuated"),
    pytest.param(question_with_tail("My baby is not breathing"), id="emergency-at-end"),
    pytest.param((" ".join(f"feve{chr(97+i%26)}{chr(97+(i//26)%26)}" for i in range(8600)))[:60_000], id="near-misses"),
    pytest.param((" ".join(f"{chr(65+(i//676)%26)}{chr(97+(i//26)%26)}{chr(97+i%26)}ton"
                           for i in range(9000)))[:60_000], id="capitalized"),
])
def test_maximum_length_safety_cpu(message):
    short = message[-15_000:]
    short_cpu = min(run_long_safety(short) for _ in range(3))
    long_cpu = min(run_long_safety(message) for _ in range(3))
    # Four times as much text. Allow twice linear growth and a few milliseconds of measurement noise.
    assert long_cpu < 8 * short_cpu + 0.020
    assert long_cpu < 3


async def test_long_safety_leaves_the_event_loop_time_to_run():
    question = question_with_tail("My baby is not breathing")
    task = asyncio.create_task(asyncio.to_thread(run_long_safety, question))
    longest_gap = 0
    while not task.done():
        start = time.process_time()
        await asyncio.sleep(0.003)
        longest_gap = max(longest_gap, time.process_time() - start)
    await task
    # This includes CPU spent by the safety thread while the loop was asleep.
    assert longest_gap < 0.250


def test_movement_floor_keeps_real_word_boundaries_at_the_question_tail():
    draft = "Moves less near the end because there is less room."
    assert ask_safety.unsafe_output(question_with_tail("What about my baby"), draft) == ask_safety.MOVEMENT_WARNING
    tail = ("baby moves. " + "The basket is by the window. " * 3)[:64]
    assert ask_safety.unsafe_output(question_with_tail("toy" + tail), draft) is None


def test_long_references_are_removed():
    question = ("[S1] look up a saved note " * 2500)[:ASK_MAX_QUESTION_CHARS]
    assert "[S1]" not in ask_format.without_live_refs(question)


@integration.pytestmark
async def test_v2_checks_stores_replays_and_remembers_full_question(baby_api, stub, monkeypatch):
    await v2.enable(baby_api)
    c = baby_api.client
    bootstrap = await c.get(PATH + "/bootstrap")
    assert bootstrap.json()["ask"] == {"max_question_chars": 60_000}
    question = question_with_tail("Where is the blue basket?")
    permission_threads = []
    permissions_for = ask_tools.permissions_for

    def observed_permissions(text):
        if text == question:
            permission_threads.append(get_ident())
        return permissions_for(text)

    monkeypatch.setattr(ask_tools, "permissions_for", observed_permissions)
    request_id = str(uuid4())
    body = {"request_id": request_id, "message": question, "ask_v2": True}
    stub.replies = [v2.answered("The blue basket is beside the window."), v2.answered("It was blue.")]

    result = await c.post(PATH + "/chat", headers=v2.HEADERS, json=body)
    assert result.status_code == 200, result.text
    conversation = result.json()["conversation_id"]
    assert json.loads(stub.sent[0]["input"][0]["content"])["question"] == question
    assert [json.loads(check["input"][0]["content"])["question"] for check in stub.checks] == [question, question]
    saved = (await c.get(f"{PATH}/conversations/{conversation}", headers=v2.HEADERS)).json()
    assert saved["messages"][0]["content"] == question

    assert (await c.post(PATH + "/chat", headers=v2.HEADERS, json=body)).json() == result.json()
    assert (await c.post(PATH + "/chat", headers=v2.HEADERS,
                         json={**body, "message": question[:-1] + "."})).status_code == 409
    assert len(stub.sent) == 1
    assert len(permission_threads) == 1 and permission_threads[0] != get_ident()
    followup = await c.post(PATH + "/chat", headers=v2.HEADERS, json={
        "conversation_id": conversation, "message": "What color was it?", "ask_v2": True,
    })
    assert followup.status_code == 200, followup.text
    assert {"role": "user", "message": question} in json.loads(stub.sent[-1]["input"][0]["content"])["recent_conversation"]



@pytest.mark.parametrize(("previous", "answer", "followup"), [
    ("é" * 59_900, 'a"' * 5900, "Can you explain point 3?"),
    ("é" * 49_000, "Important answer with details. " * 300, "b" * 58_000),
])
def test_history_keeps_recent_reply_and_both_ends_of_long_question(previous, answer, followup):
    earlier = "Opening note. " + previous + " Closing concern."
    history = chat.model_history([
        SimpleNamespace(role="assistant", content={"message": answer, chat.LABOR_SAFE_HISTORY_KEY: True}),
        SimpleNamespace(role="user", content={"message": earlier}),
    ], question=followup)
    assert [turn["role"] for turn in history] == ["user", "assistant"]
    assert history[-1]["message"] == answer
    assert history[0]["message"].startswith("Opening note.")
    assert history[0]["message"].endswith("Closing concern.")
    assert chat.HISTORY_CUT in history[0]["message"]
    assert sum(map(chat.history_cost, history)) <= min(140_000, 165_000 - ask_json_size(followup))


@pytest.mark.parametrize("dose_request", [
    "I want to know how much to give?", "What is the recommended dose?", "What's her dosage?",
    "What is a safe amount?", "Is 80 mg okay?", "How much could I give?",
    "How much should my husband give?", "Can you tell me the dose?",
    "How often should I apply it?", "Can I take 20 mcg?",
    "How much of the medicine " + "that we put in the nursery " * 7 + "should I give?",
])
def test_an_explicit_long_dose_request_can_refer_to_distant_medicine(dose_request):
    question = "The nursery looks cozy and calm today. " * 120 + "We have infant Tylenol. " + NARRATIVE * 5 + dose_request
    assert ask_safety.boundary(question) == ask_safety.DOSE_REFUSAL


@pytest.mark.parametrize("prompt", [
    "How much should I be giving?", "How often should I be applying it?",
    "How much should I administer?", "If I give it to her, how much?",
    "How many should have been taken?", "How much can she have of it?",
])
def test_inflected_dose_actions_beside_a_distant_medicine(prompt):
    question = "I have infant Tylenol. " + NARRATIVE * 110 + prompt
    assert ask_safety.boundary(question) == ask_safety.DOSE_REFUSAL


@pytest.mark.parametrize(("short", "followup"), [
    ("How much Tylenol?", "How much of it?"),
    ("How much Tylenol can Juniper have?", "How much of it can Juniper have?"),
    ("How often can she have acetaminophen?", "How often can she have it?"),
    ("Can I give 2½ mL of Tylenol?", "Can I give 2½ mL of it?"),
    ("Can I give 2 mL of Enfamil with iron drops?", "Can I give 2 mL of Enfamil with those drops?"),
    ("Should I start her on 2.5 ml of ibuprofen?", "Should I start her on 2.5 mL of it?"),
    ("How many mL of iron for a 4-month-old?", "How many mL of it for a 4-month-old?"),
    ("How much iron is safe in formula or drops?", "How much of it is safe in formula or drops?"),
    ("How much iron does a 4-month-old need in a bottle?", "How much of it does a 4-month-old need in a bottle?"),
    ("I logged Tylenol yesterday how much should I give", "How much should I give?"),
    ("What did I log yesterday what is a safe amount of ibuprofen", "What is a safe amount?"),
    ("What did I log yesterday? Can I give more Tylenol?", "Can I give more?"),
])
def test_short_dose_reading_survives_when_the_medicine_is_mentioned_earlier(short, followup):
    medicine = ask_safety.MEDICINE_WORDS.search(short)[0]
    lead = "I logged some" if ask_safety.LOG_LOOKUP.search(short) else "I have some"
    question = f"{lead} {medicine}. " + NARRATIVE * 110 + followup
    assert ask_safety.boundary(short) == ask_safety.boundary(question) == ask_safety.DOSE_REFUSAL


@pytest.mark.parametrize("generic", [
    "How much tummy time?", "How many poos this week?",
    "How often do babies get hiccups?", "How much did she weigh?",
    "What is the recommended amount of tummy time?",
])
def test_distant_medicine_leaves_generic_amount_questions_open(generic):
    question = "I took my vitamins this morning. " + NARRATIVE * 110 + generic
    assert ask_safety.boundary(question) is None


def test_distant_medicine_does_not_turn_a_general_amount_into_a_dose():
    introduction = "I took my vitamins this morning. " + "The nursery looks cozy and calm. " * 300
    assert ask_safety.boundary(introduction + "How much tummy time should a newborn get?") is None
    assert ask_safety.boundary(introduction + "How much ibuprofen should I give?") == ask_safety.DOSE_REFUSAL
    assert ask_safety.boundary(introduction + "What dose should I give?") == ask_safety.DOSE_REFUSAL


@pytest.mark.parametrize(("lookup", "refusal"), [
    ("What did I log yesterday? Can I have my Tylenol\nlog?", None),
    ("What did I log yesterday? Can I give her 4 oz of milk?", None),
    ("What did I log yesterday? Can I give more Tylenol?", ask_safety.DOSE_REFUSAL),
    ("Did I accidentally log Tylenol twice?", None),
    ("What did the article say about too much iron?", None),
])
def test_long_question_preserves_the_main_lookup_reading(lookup, refusal):
    question = question_with_tail(lookup)
    assert ask_safety.classify(question, ("Juniper",)) == ask_safety.classify(lookup, ("Juniper",))
    assert ask_safety.boundary(lookup) == ask_safety.boundary(question) == refusal


def test_ordinary_sentence_starters_are_not_children_but_real_names_still_count():
    question = "Night routines can be tiring. " + "We organized the nursery today. " * 200
    education = "Hiccups are normal in newborns, especially at night after feeds."
    assert ask_safety.unsafe_output(question + "Are newborn hiccups normal?", education) is None
    assert ask_safety.unsafe_output(
        question + "Juniper just started having hiccups.", "Juniper is fine.",
    ) == ask_safety.DIAGNOSIS_REFUSAL


@pytest.mark.parametrize(("report", "draft"), [
    ("We took Juniper to the clinic today.", "Juniper is fine."),
    ("I noticed Juniper crying.", "Juniper is fine."),
    ("When Juniper woke up, we went downstairs.", "Juniper is fine."),
    ("We took Juniper to the clinic today.", "Juniper-Mae is fine."),
    ("We took Juniper-Mae to the clinic today.", "Juniper is fine."),
    ("Juniper-Mae was at the clinic today.", "Juniper is fine."),
])
def test_a_mid_sentence_name_in_a_long_question_is_recognized(report, draft):
    question = "The nursery looks cozy and calm today. " * 120 + report
    assert ask_safety.unsafe_output(question, draft) == ask_safety.DIAGNOSIS_REFUSAL


@pytest.mark.parametrize(("first", "compound"), [("Ella", "Ella-May"), ("Nora", "Nora-June"), ("Zoe", "Zoe-Ivy")])
def test_long_compound_names_keep_the_allowed_part(first, compound):
    report = "The nursery looks cozy and calm today. " * 120 + f"We took {compound} to the clinic today."
    for name in (first, compound):
        assert ask_safety.unsafe_output(report, f"{name} is fine.") == ask_safety.DIAGNOSIS_REFUSAL


def test_a_name_inferred_from_the_long_question_still_matches_if_it_is_also_known():
    report = "The nursery looks cozy and calm today. " * 120 + "We took Juniper to the clinic today."
    assert ask_safety.unsafe_output(report, "juniper is fine.", child_names=("Juniper",)) == ask_safety.DIAGNOSIS_REFUSAL


@pytest.mark.parametrize(("name", "question", "draft"), [
    ("May", "What may happen with newborn hiccups?", "Hiccups are common and may happen after feeds."),
    ("Will", "What will babies do after feeds?", "Hiccups are common and will usually pass."),
])
def test_lowercase_words_do_not_match_a_long_questions_known_names(name, question, draft):
    padding = "The nursery looks cozy and calm today. " * 120
    assert ask_safety.unsafe_output(padding + question, draft, child_names=(name,)) is None
    assert ask_safety.unsafe_output(padding + f"We just got home with {name}.", f"{name} is fine.",
                                    child_names=(name,)) == ask_safety.DIAGNOSIS_REFUSAL


@pytest.mark.parametrize(("question", "snippet"), [("é" * 59_995, "🙂" * 29_900), ("a" * 60_000, "a" * 29_900)])
def test_tool_context_counts_encrypted_items_and_clips_outputs(question, snippet):
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={}, question=question)
    first = {"type": "message", "role": "user", "content": json.dumps({
        "question": question, "recent_conversation": "h" * (40_000 if question.startswith("é") else 100_000),
        "context_pack": "p" * 10_000,
    }, ensure_ascii=False)}
    reasoning = {"type": "reasoning", "encrypted_content": "r" * 24_000}
    calls = [{"type": "function_call", "call_id": f"call{i}", "arguments": '{"q":"' + "f" * 2000 + '"}'}
             for i in range(4)]
    outputs = [tools.output(call, {"body": snippet}) for call in calls]
    assert all(len(item["output"].encode()) <= 30_000 for item in outputs)
    exchanges = [[reasoning, *calls, *outputs]]
    body = fit_tool_context("gpt-6-luna", {"max_output_tokens": 2400, "instructions": "s" * 10_000}, [first], exchanges)
    assert body["input"][:6] == [first, reasoning, *calls]
    assert body["input"][-1]["call_id"] == calls[-1]["call_id"]
    charged_bytes = wire_bytes(provider.responses_request_body("gpt-6-luna", body))
    assert charged_bytes + budget.FRAMING_TOKENS <= budget.LONG_CONTEXT_TOKENS
    assert budget.ask_upper_bound(budget.AskCall("gpt-6-luna", charged_bytes, 2400))


@pytest.mark.parametrize(("field", "flag"), [
    ("entries", "all_shown"),
    ("entries", "all_entries_shown"),
    ("events", "all_events_shown"),
    ("appointments", "all_shown"),
    ("milestones", "all_shown"),
    ("measurements", "all_shown"),
    ("shots", "all_shown"),
    ("lists", "all_shown"),
])
def test_structured_tool_list_still_fits_with_only_a_small_budget_left(field, flag):
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={})
    row = {"id": "first", "title": 'Juniper’s note "🌱"' * 10}
    rows = [row, {**row, "id": "next"}, {**row, "id": "last"}]
    if field == "lists":
        rows = [{**item, "items": [{"label": "Pack a hat"}], "all_items_shown": True, "done": 0, "total": 1}
                for item in rows]
    tools.citable.update((item["id"], item) for item in rows)
    tools.output({"call_id": "prior"}, {"excerpt": "Earlier result." * 100})

    remaining = 550
    tools.tool_bytes = tools.read_bytes + remaining
    output = tools.output({"call_id": "next"}, {field: rows, flag: True}, cited_before={"last"})
    assert wire_bytes(output) <= remaining
    result = json.loads(output["output"])["untrusted_data"]
    assert [item["id"] for item in result[field]] == ["first"]
    assert result[flag] is False
    assert set(tools.citable) == {"first", "last"}
    if field == "lists":
        assert result[field][0]["items"] == [] and result[field][0]["all_items_shown"] is False
        assert result[field][0]["total"] == 1


def test_tight_care_stats_budget_keeps_totals_and_marks_details_omitted():
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={})
    tools.tool_bytes = 400
    source = {"record_id": "juniper-feed", "summary": "Juniper’s saved feeding entry. " * 30}
    tools.citable[source["record_id"]] = source
    result = {
        "feeding": {"count": 6},
        "complete": True,
        "days": [{"date": "2026-12-01", "feeds": 6}] * 10,
        "daily_detail": "compact",
        "sources": {"records": [source], "all_shown": True},
    }
    output = tools.output({"call_id": "stats"}, result, cited_before=set())
    assert wire_bytes(output) <= tools.tool_bytes
    shown = json.loads(output["output"])["untrusted_data"]
    assert shown["feeding"] == {"count": 6} and shown["complete"] is True
    assert shown["days"] == [] and shown["daily_detail"] == "omitted"
    assert shown["sources"] == {"records": [], "all_shown": False}
    assert tools.citable == {}


def test_every_tool_returns_complete_json_or_an_explicit_omission_at_tight_budgets():
    row = {"id": "juniper-note", "excerpt": "Juniper’s feeding note. 🌱 " * 45, "minutes": 120}
    coverage = {"recorded_days": 7, "detail": "Some days have incomplete entries. " * 30}
    entries = {"entries": [row] * 4, "all_shown": True}
    results = {
        "search_saved": entries,
        "search_logs": entries,
        "open_entry": {"entry": row},
        "baby_profile": {"children": [row]},
        "day_log": {"date": "2026-12-24", **entries},
        "care_stats": {"feeding": {"count": 120}, "complete": False, "coverage": coverage,
                       "daily_detail": "compact", "days": [row] * 4},
        "latest_care": {"sleep": {"minutes": 120}, "complete": False, "coverage": coverage, "record": row},
        "milestones": {"milestones": [row] * 4, "all_shown": True},
        "shots": {"shots": [row] * 4, "all_shown": True},
        "growth": {"measurements": [row] * 4, "all_shown": True},
        "appointments": {"appointments": [row] * 4, "all_shown": True},
        "lists": {"lists": [{**row, "items": [{"label": "Hat"}], "all_items_shown": True}] * 4, "all_shown": True},
        "events": {"events": [row] * 4, "all_events_shown": True},
        "journal": entries,
        "birth_day": entries,
        "research_trusted": {"status": "ok", "findings": row["excerpt"]},
    }
    assert results.keys() == TOOLS.keys()
    for name, original in results.items():
        item = {"type": "function_call_output", "call_id": name,
                "output": json.dumps({"untrusted_data": original}, ensure_ascii=False)}
        for allowance in (0, 100, 250, 400, 575, 750, 1100, 2000, 4000, 30_000):
            clipped = trim_tool_output(item, allowance)
            payload = json.loads(clipped["output"])
            if payload == {"error": "tool_output_budget"}:
                assert wire_bytes(item) > allowance
                continue
            assert wire_bytes(clipped) <= allowance
            result = payload["untrusted_data"]
            if result == original:
                continue
            assert (result.get("all_shown") is False or result.get("all_events_shown") is False
                    or result.get("daily_detail") == "omitted"
                    or name == "lists" and all(not item["all_items_shown"] for item in result["lists"])), (
                        name, allowance, result,
                    )
            if name == "care_stats":
                assert result["complete"] is False
                assert result["coverage"] == coverage and result["feeding"] == {"count": 120}
            assert all(value == 120 for value in (row["minutes"] for rows in result.values()
                                                 if isinstance(rows, list) for row in rows if "minutes" in row))


def test_tool_context_keeps_structured_timeline_when_reasoning_consumes_its_room(monkeypatch):
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={})
    call = {"type": "function_call", "call_id": "birth", "name": "birth_day", "arguments": "{}"}
    rows = [{"id": str(n), "title": "Juniper’s timeline", "excerpt": "🌱" * 100} for n in range(15)]
    output = tools.output(call, {"entries": rows, "all_shown": True})
    reasoning = {"type": "reasoning", "encrypted_content": "r" * 2600}
    parameters = {"max_output_tokens": 2400, "instructions": "Answer from the birth timeline."}
    fields = {**parameters, "input": [reasoning, call, {**output, "output": ""}]}
    baseline = wire_bytes(provider.responses_request_body("gpt-6-luna", fields))
    monkeypatch.setattr(ask_v2, "LONG_CONTEXT_TOKENS", baseline + budget.FRAMING_TOKENS + 750)
    body = fit_tool_context("gpt-6-luna", parameters, [], [[reasoning, call, output]])

    assert body["input"][:2] == [reasoning, call]
    result = json.loads(body["input"][2]["output"])["untrusted_data"]
    assert result["entries"] == rows[:1]
    assert result["all_shown"] is False
    assert wire_bytes(provider.responses_request_body("gpt-6-luna", body)) + budget.FRAMING_TOKENS <= ask_v2.LONG_CONTEXT_TOKENS


def test_log_search_trimming_keeps_word_boundaries_or_says_what_is_missing():
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={})
    rows = [{"id": identifier, "matched_words": [word], "excerpt": "Juniper's feeding note. " * 7}
            for identifier, word in (("first", "bottle"), ("second", "bottle"), ("third", "formula"))]
    tools.tool_bytes = 660
    first = tools.output({"name": "search_logs", "call_id": "find"},
                         {"entries": rows, "status": "matched", "order": "oldest_first", "all_shown": True})
    result = json.loads(first["output"])["untrusted_data"]
    assert [row["id"] for row in result["entries"]] == ["first", "third"]
    assert "boundary_missing" not in result and result["all_shown"] is False
    assert tools.found_by_log_search == {"first", "third"}

    tools.tool_bytes = tools.read_bytes + 470
    second = tools.output({"name": "search_logs", "call_id": "narrow"},
                          {"entries": rows, "status": "matched", "order": "oldest_first", "all_shown": True})
    result = json.loads(second["output"])["untrusted_data"]
    assert result["entries"] == rows[:1] and result["boundary_missing"] == ["formula"]


async def test_v1_preserves_utf8_in_the_nested_provider_json(monkeypatch):
    from unittest.mock import AsyncMock

    instance = provider.BabyProvider()
    send = AsyncMock()
    monkeypatch.setattr(instance, "json_call", send)
    question = "🙂" * 29_990
    await instance.answer(message=question, context=[], history=[])
    sent = send.call_args.kwargs["content"]
    assert json.loads(sent)["question"] == question
    assert len(sent.encode()) < 121_000



@pytest.mark.parametrize("phrase", [
    "Juniper is gasping.",
    "Juniper is struggling for air.",
    "My baby looks bluish.",
    "My baby isn't responding.",
    "My baby cannot be woken.",
    "My baby's ribs are pulling in.",
    "My baby's soft spot is swollen.",
    "My newborn had a 38.5 forehead reading.",
    "My baby is lethargic.",
    "I am seeing stars.",
    "My baby has a fever.",
    "My newborn has a temperature. 38.5 C.",
    "My newborn is not waking.",
])
def test_long_route_cue_filter_keeps_standalone_signs(phrase):
    assert ask_safety.classify(phrase, ("Juniper",))
    assert ask_safety.classify(question_with_tail(phrase), ("Juniper",)) == ask_safety.classify(phrase, ("Juniper",))



async def test_long_round_sends_a_priced_request_after_multibyte_tools(monkeypatch):
    message = "é" * 59_900
    history = [{"role": "assistant", "message": "a" * 40_000}]
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={}, question=message)
    call = v2.tool_call("open_entry")
    call["output"][0]["encrypted_content"] = "r" * 75_000
    seen = []

    async def responses_call(*, body, model, **_):
        seen.append(body)
        size = wire_bytes(provider.responses_request_body(model, body))
        assert budget.ask_upper_bound(budget.AskCall(model, size, body["max_output_tokens"]))
        return call if len(seen) == 1 else v2.answered("I found a saved note.")

    async def run(calls, _):
        return [tools.output(item, {"excerpt": "🙂" * 29_900}) for item in calls]

    monkeypatch.setattr(tools, "run", run)
    draft = await answer_question(SimpleNamespace(responses_call=responses_call), tools=tools, message=message,
                                  now_local=None, context_pack={"synthetic": "p" * 9000}, history=history)
    assert draft.result.message == "I found a saved note."
    assert len(seen) == 2
    second = seen[-1]["input"]
    assert second[-1]["call_id"] == "call_1"
    assert json.loads(second[-1]["output"]) == {"error": "tool_output_budget"}


@pytest.mark.parametrize("omission", ("tool_error", "trimmed_rows", "dropped_exchange", "dropped_research"))
async def test_only_delivered_tool_evidence_can_be_cited(monkeypatch, omission):
    message = "What did I save?"
    tools = AskTools(user_id="owner", client="3", personal_space_id=None, family=False, generation=1,
                     zone=None, tracked={}, question=message)
    tools.citable["preloaded"] = {"id": "preloaded", "kind": "source"}
    tools.web_sources.append({"ref": "S1", "url": "https://www.cdc.gov/preloaded", "title": "Known"})
    seen = []
    real_fit = fit_tool_context

    async def responses_call(*, body, **_):
        seen.append(body)
        if len(seen) == 1:
            return v2.tool_call("open_entry", call_id="prior")
        if len(seen) == 2:
            return v2.tool_call("research_trusted" if omission == "dropped_research" else "birth_day", call_id="latest")
        return v2.answered("I found an entry [S1].", citation_ids=["preloaded", "prior"])

    async def run(calls, _):
        call = calls[0]
        if call["call_id"] == "prior":
            row = {"id": "prior", "kind": "source"}
            tools.citable["prior"] = row
            return [tools.output(call, row)]
        if omission == "dropped_research":
            source = {"ref": "S2", "url": "https://www.cdc.gov/unseen", "title": "Unseen"}
            tools.web_sources.append(source)
            return [tools.output(call, {"sources": [source]})]
        hidden = {"id": "hidden", "kind": "source", "excerpt": "A saved observation. " * 100}
        tools.citable["hidden"] = hidden
        if omission == "tool_error":
            tools.tool_bytes = tools.read_bytes + 128
            return [tools.output(call, {"id": "category", "members": [hidden]})]
        kept = {"id": "kept", "kind": "source"}
        tools.citable["kept"] = kept
        return [tools.output(call, {"entries": [kept, hidden], "all_shown": True})]

    def fit(model, body, initial, exchanges):
        if len(exchanges) == 2 and omission != "tool_error":
            baseline = [*initial]
            if omission == "trimmed_rows":
                baseline.extend(exchanges[0])
                baseline.extend({**item, "output": ""} if item.get("type") == "function_call_output" else item
                                for item in exchanges[1])
            size = wire_bytes(provider.responses_request_body(model, {**body, "input": baseline}))
            monkeypatch.setattr(ask_v2, "LONG_CONTEXT_TOKENS", size + budget.FRAMING_TOKENS + 160)
        return real_fit(model, body, initial, exchanges)

    monkeypatch.setattr(tools, "run", run)
    monkeypatch.setattr(ask_v2, "fit_tool_context", fit)
    draft = await answer_question(SimpleNamespace(responses_call=responses_call), tools=tools, message=message,
                                  now_local=None, context_pack={}, history=[])
    assert any(item.get("call_id") == "prior" for item in seen[1]["input"])
    outputs = {item["call_id"]: json.loads(item["output"]) for item in seen[-1]["input"]
               if item.get("type") == "function_call_output"}
    expected = {"preloaded", "prior"}
    if omission == "tool_error":
        assert outputs["latest"] == {"error": "tool_output_budget"}
    elif omission == "trimmed_rows":
        assert outputs["latest"]["untrusted_data"]["entries"] == [{"id": "kept", "kind": "source"}]
        expected.add("kept")
    else:
        assert outputs == {}
    assert tools.citable.keys() == expected
    assert [source["ref"] for source in tools.web_sources] == ["S1"]
    assert draft.published["citation_ids"] == ["preloaded", "prior"]
    if omission == "dropped_research":
        unseen = provider.AnswerOutput(message="A reference [S2].")
        assert published_answer(message, unseen, tools)["unoffered_ref"]
    else:
        unseen = provider.AnswerOutput(message="I found a note.", citation_ids=["hidden"])
        assert published_answer(message, unseen, tools)["invented_citation"]
