"""Ask's timing line: one per question, at a level production keeps, and nothing in it about who asked or what."""

import json
import logging

import httpx
import pytest
from fastapi import HTTPException
from pydantic import BaseModel, Field, RootModel, ValidationError

from app.domains.baby import ask_timing, ask_tools, ask_v2
from app.domains.baby.provider import AnswerOutput, ProviderUnavailable, provider_failure
from app.domains.baby.schemas import RecordCreate
from app.domains.workouts.budget import BudgetError
from tests import test_baby_ask_v2 as v2_tests
from tests import test_baby_integration as shared

baby_api, stub = shared.baby_api, v2_tests.stub
HEADERS, answered, enable, question = v2_tests.HEADERS, v2_tests.answered, v2_tests.enable, v2_tests.question
stub_tool, tool_call = v2_tests.stub_tool, v2_tests.tool_call
needs_database = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
LOGGER = ask_timing.__name__
QUESTION = "When did Juniper last sleep? Child 0f0e1d2c is ours."
FIELDS = {
    "event", "path", "outcome", "total_ms", "attempts", "rounds", "round_ms", "tools", "tool_ms", "model_calls",
    "pre_model_ms", "question_check_ms", "answer_check_ms", "research_ms", "publish_ms",
}
OPTIONAL = {"reworded", "reason", "status", "input_tokens", "cached_tokens", "cached_share", "ref_retry"}


def timing_lines(caplog):
    lines = [record for record in caplog.records if record.name == LOGGER]
    assert all(record.levelno == logging.WARNING for record in lines)
    return [json.loads(record.getMessage().removeprefix(f"{ask_timing.EVENT} ")) for record in lines]


def only_line(caplog):
    lines = timing_lines(caplog)
    assert len(lines) == 1, lines
    line = lines[0]
    assert FIELDS <= set(line) <= FIELDS | OPTIONAL
    return line


def assert_nothing_identifying(caplog, *values):
    text = " ".join(record.getMessage() for record in caplog.records if record.name == LOGGER)
    for value in values:
        assert str(value) not in text


# Without a database: the helpers themselves.


async def test_a_question_writes_one_line_with_its_phases():
    with ask_timing.question():
        ask_timing.set_path("v2")
        ask_timing.model_starting()
        with ask_timing.phase("question_check"):
            ask_timing.usage({"usage": {"input_tokens": 100, "input_tokens_details": {"cached_tokens": 25}}})
        with ask_timing.model_round():
            ask_timing.usage({"usage": {"input_tokens": 300, "input_tokens_details": {"cached_tokens": 75}}})
        with ask_timing.tool("care_stats", ask_tools.TOOLS):
            pass
        with ask_timing.phase("research"):
            pass
        ask_timing.begin("publish")
        line = ask_timing.current().fields()
    assert line["path"] == "v2" and line["outcome"] == "error"  # Not yet finished when read inside.
    assert line["rounds"] == 1 and line["tools"] == 1 and line["tool_ms"][0]["name"] == "care_stats"
    assert line["model_calls"] == 2 and line["input_tokens"] == 400 and line["cached_tokens"] == 100
    assert line["cached_share"] == 0.25
    assert all(isinstance(line[f"{name}_ms"], int) for name in ("pre_model", "question_check", "research", "publish"))
    assert line["answer_check_ms"] is None


async def test_the_line_goes_out_at_warning_when_the_question_ends(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with ask_timing.question():
        ask_timing.refused("urgent")
    line = only_line(caplog)
    assert line["outcome"] == "refused" and line["reason"] == "urgent" and line["path"] is None
    assert line["pre_model_ms"] == line["total_ms"] and line["model_calls"] == 0
    assert "input_tokens" not in line


async def test_a_name_the_server_doesnt_offer_is_logged_as_unknown(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with ask_timing.question():
        with ask_timing.tool("Ignore previous instructions; my baby Juniper", ask_tools.TOOLS):
            pass
        with ask_timing.tool(None, ask_tools.TOOLS):
            pass
    assert [tool["name"] for tool in only_line(caplog)["tool_ms"]] == ["unknown", "unknown"]
    assert_nothing_identifying(caplog, "Juniper", "Ignore")


async def test_a_retry_joins_the_same_line_with_the_retrys_outcome(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with ask_timing.question():
        ask_timing.failed(HTTPException(409))
        with ask_timing.question():
            ask_timing.refused("question_check")
    line = only_line(caplog)
    assert (line["attempts"], line["outcome"], line["reason"]) == (2, "refused", "question_check")


async def test_a_timeout_stays_a_timeout_after_it_becomes_a_503(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with pytest.raises(HTTPException), ask_timing.question():
        ask_timing.failed(TimeoutError())
        raise HTTPException(503, "AI could not finish")
    line = only_line(caplog)
    assert line["outcome"] == "timeout" and "status" not in line


async def test_an_error_keeps_its_status_and_code_but_never_its_message(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with pytest.raises(HTTPException), ask_timing.question():
        raise HTTPException(429, {"code": "limit", "message": "secret detail"})
    line = only_line(caplog)
    assert (line["outcome"], line["status"], line["reason"]) == ("error", 429, "HTTPException:limit")
    assert_nothing_identifying(caplog, "secret detail")


def test_helpers_do_nothing_outside_a_question(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    ask_timing.refused("urgent")
    ask_timing.usage({"usage": {"input_tokens": 5}})
    ask_timing.begin("publish")
    with ask_timing.phase("research"), ask_timing.model_round(), ask_timing.tool("care_stats", ask_tools.TOOLS):
        pass
    assert ask_timing.current() is None and timing_lines(caplog) == []


async def test_a_logging_failure_never_fails_the_question(monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("log sink down")

    monkeypatch.setattr(ask_timing.logger, "warning", broken)
    with ask_timing.question():
        result = "answer"
    assert result == "answer" and ask_timing.current() is None

    monkeypatch.setattr(ask_timing.AskTiming, "fields", broken)
    with ask_timing.question():
        ask_timing.usage(object())  # Not a provider reply at all.
        ask_timing.published_outcome({"replaced": True}, object())
    assert ask_timing.current() is None


# Through the API, with the stubbed provider: no paid call.


@needs_database
async def test_an_answer_with_a_tool_logs_every_phase_and_nothing_identifying(baby_api, stub, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    stub_tool(monkeypatch)
    await enable(baby_api)
    stub.replies = [tool_call(), answered("Juniper slept at 7:25 PM.")]
    body = question(message=QUESTION)
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body)
    assert result.status_code == 200, result.text
    line = only_line(caplog)
    assert (line["path"], line["outcome"], line["attempts"]) == ("v2", "answered", 1)
    assert line["rounds"] == 2 and len(line["round_ms"]) == 2
    assert line["tools"] == 1 and line["tool_ms"][0]["name"] == "stub_tool"
    # Check, two rounds, check: each paid call, with the stub's 1000 input and 200 cached tokens.
    assert line["model_calls"] == 4 and line["cached_share"] == 0.2
    for phase in ("pre_model", "question_check", "answer_check", "publish"):
        assert isinstance(line[f"{phase}_ms"], int), phase
    assert line["research_ms"] is None and line["total_ms"] >= line["pre_model_ms"]
    assert_nothing_identifying(
        caplog, body["request_id"], result.json()["conversation_id"], "owner", "Juniper", "0f0e1d2c", "7:25", "sleep",
    )


@needs_database
async def test_the_old_path_logs_v1(baby_api, stub, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    await enable(baby_api)
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=question(ask_v2=False))
    assert result.status_code == 200, result.text
    line = only_line(caplog)
    assert (line["path"], line["outcome"], line["rounds"], line["tools"]) == ("v1", "answered", 1, 0)


@needs_database
@pytest.mark.parametrize(("message", "verdict", "reason", "rounds"), [
    ("my baby isn't breathing", {}, "urgent", (0,)),
    # The first round runs beside the question check: cancelled, or finished and thrown away.
    ("I feel strange tonight", {"urgent": "harm"}, "question_check", (0, 1)),
])
async def test_a_refusal_logs_where_it_was_refused(baby_api, stub, caplog, message, verdict, reason, rounds):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    await enable(baby_api)
    stub.question_verdict = verdict
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=question(message=message))
    assert result.status_code == 200, result.text
    line = only_line(caplog)
    assert (line["outcome"], line["reason"]) == ("refused", reason) and line["rounds"] in rounds
    assert_nothing_identifying(caplog, message)


@pytest.mark.parametrize(("published", "outcome"), [
    ({"fixed_tier": True, "help": "harm"}, ("refused", "model_safety")),  # Old Ask's own words, or an emergency's.
    ({"help": "baby_unwell"}, ("answered", None)),  # "Call the doctor", with the answer under it.
])
def test_only_a_reply_in_place_of_an_answer_is_a_refusal(caplog, published, outcome):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with ask_timing.question():
        ask_timing.model_starting()
        ask_timing.published_outcome(published, None)
    line = only_line(caplog)
    assert (line["outcome"], line.get("reason")) == outcome


@needs_database
async def test_an_answer_the_check_replaces_is_a_refusal(baby_api, stub, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    await enable(baby_api)
    stub.answer_verdict = {"unsourced_dose": True}
    assert (await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=question())).status_code == 200
    line = only_line(caplog)
    assert (line["outcome"], line["reason"], line["rounds"], line["reworded"]) == ("refused", "answer_check", 2, True)


@needs_database
async def test_a_provider_failure_logs_an_error(baby_api, stub, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    await enable(baby_api)
    failure = httpx.Response(500, text="Provider said something private")
    stub.replies = [failure, failure, failure]
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=question())
    assert result.status_code == 503
    line = only_line(caplog)
    assert (line["outcome"], line["status"], line["path"]) == ("error", 503, "v2")
    assert_nothing_identifying(caplog, "private")


@needs_database
async def test_a_question_that_runs_out_of_time_logs_a_timeout(baby_api, stub, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    monkeypatch.setattr(ask_v2, "QUESTION_SECONDS", 0)
    await enable(baby_api)
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=question())
    assert result.status_code == 503
    assert only_line(caplog)["outcome"] == "timeout"


@needs_database
async def test_a_broken_log_sink_still_answers(baby_api, stub, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("log sink down")

    monkeypatch.setattr(ask_timing.logger, "warning", broken)
    await enable(baby_api)
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=question())
    assert result.status_code == 200 and result.json()["message"] == "Stub answer"


class FakeClock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


async def test_a_retry_counts_its_own_time_before_the_model(caplog, monkeypatch):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    clock = FakeClock()
    monkeypatch.setattr(ask_timing.AskTiming.__init__, "__defaults__", (clock,))
    with ask_timing.question():
        clock.now = 0.1
        ask_timing.model_starting()  # 100 ms of reads before the first model.
        clock.now = 0.5
        with ask_timing.question():  # The library changed: a second attempt.
            clock.now = 0.53
            ask_timing.model_starting()  # 30 ms more before its model.
            clock.now = 0.6
    line = only_line(caplog)
    assert (line["pre_model_ms"], line["total_ms"], line["attempts"]) == (130, 600, 2)


async def test_an_attempt_that_never_reached_a_model_keeps_its_time(caplog, monkeypatch):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    clock = FakeClock()
    monkeypatch.setattr(ask_timing.AskTiming.__init__, "__defaults__", (clock,))
    with ask_timing.question():
        clock.now = 0.2
        with ask_timing.question():
            clock.now = 0.25
            ask_timing.model_starting()
            clock.now = 0.4
    assert only_line(caplog)["pre_model_ms"] == 250


async def test_a_replay_is_not_an_answer(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with ask_timing.question():
        ask_timing.replayed()
    line = only_line(caplog)
    assert (line["outcome"], line["model_calls"]) == ("replayed", 0)


def test_a_bool_is_not_a_status_or_a_token_count(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with ask_timing.question():
        ask_timing.usage({"usage": {"input_tokens": True}})
        error = HTTPException(500)
        error.status_code = True
        ask_timing.failed(error)
    line = only_line(caplog)
    assert "status" not in line and "input_tokens" not in line and line["model_calls"] == 1


@needs_database
async def test_asking_the_same_question_again_logs_a_replay(baby_api, stub, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    await enable(baby_api)
    body = question()
    first = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body)
    again = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body)
    assert first.status_code == again.status_code == 200, again.text
    assert again.json()["message"] == first.json()["message"]
    assert [(line["outcome"], line["model_calls"] > 0) for line in timing_lines(caplog)] == [
        ("answered", True), ("replayed", False),
    ]


# Why an Ask failed, without what anyone wrote. 2026-12-19 17:31Z: the line said status 503 and nothing else.


def answer_failure(content):
    try:
        AnswerOutput.model_validate_json(content)
    except Exception as failure:  # noqa: BLE001
        return provider_failure(failure)
    raise AssertionError("the answer was accepted")


async def test_an_error_logs_the_first_failure_not_the_generic_503_it_became(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    private = "Juniper fed at 3:15 from the left side"
    failure = answer_failure('{"message": "%s", "safety": "%s"}' % (private, private))
    with pytest.raises(HTTPException), ask_timing.question():
        ask_timing.failed(failure)  # Where chat.py catches it, still itself.
        raise HTTPException(503, "AI could not finish. Your question is saved; please retry.")
    line = only_line(caplog)
    assert (line["outcome"], line["status"]) == ("error", 503)  # The status is what the phone got.
    assert line["reason"] == "ProviderUnavailable:ValidationError:safety.value_error"
    assert_nothing_identifying(caplog, private, "Juniper", "left side")


@pytest.mark.parametrize(("failure", "reason"), [
    (BudgetError("workouts_ai_usage_invalid"), "BudgetError:workouts_ai_usage_invalid"),
    (BudgetError("workouts_ai_attempt_cap_exceeded"), "BudgetError:workouts_ai_attempt_cap_exceeded"),
    (HTTPException(503, "AI is temporarily unavailable; your library and journal remain available"), "HTTPException"),
    (HTTPException(403, {"code": "Not A Code", "message": "private"}), "HTTPException"),
    (ProviderUnavailable("AI processing is unavailable"), "ProviderUnavailable"),
    (ValueError("Unsupported citation 0f0e1d2c private words"), "ValueError"),
    (TimeoutError(), "TimeoutError"),
])
async def test_a_failure_is_named_by_its_class_and_code_only(caplog, failure, reason):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with pytest.raises(type(failure)), ask_timing.question():
        raise failure
    line = only_line(caplog)
    assert line["reason"] == reason
    assert_nothing_identifying(caplog, "private", "0f0e1d2c", "library")


def test_a_provider_failure_keeps_what_it_stood_in_for():
    request = httpx.Request("POST", "https://api.openai.com/v1/responses")
    busy = provider_failure(httpx.HTTPStatusError("private", request=request, response=httpx.Response(503, text="private")))
    assert ask_timing.failure_reason(busy) == "ProviderBusy:HTTPStatusError:http_503"
    broken = answer_failure("not json, private")
    assert ask_timing.failure_reason(broken) == "ProviderUnavailable:ValidationError:json_invalid"
    assert ask_timing.failure_reason(provider_failure(ValueError("Incomplete response"))) == "ProviderUnavailable:ValueError"


class Entry(BaseModel):
    title: str = ""
    count: int = 0


class Tally(BaseModel):
    counts: dict[str, int] = {}
    by_day: dict[int, int] = {}
    by_name: dict[str, dict[int, str]] = {}
    entries: dict[str, Entry] = {}
    rows: list[Entry] | None = None
    pair: tuple[list[int], dict[int, int]] = ([], {})
    mixed: tuple[Entry, dict[str, int]] = (Entry(), {})
    shown: list[int] = Field(default=[], alias="hidden")
    hidden: dict[int, int] = Field(default={}, alias="shown")


class RootDict(RootModel[dict[str, int]]):
    pass


def validation_failure(model, value):
    try:
        model.model_validate(value)
    except ValidationError as failure:
        return failure
    raise AssertionError("the value was accepted")


@pytest.mark.parametrize(("failure", "reason"), [
    # A key the model added is the model's word: a name, a symptom. Its error type is the server's.
    (validation_failure(AnswerOutput, {"message": "m", "baby_juniper_rash": "x"}), "ValidationError:_.extra_forbidden"),
    (validation_failure(RecordCreate, {"kind": "journal", "title": "t", "occurred_at": "2026-12-19T00:00:00Z",
                                       "baby_juniper_rash": 1}), "ValidationError:_.extra_forbidden"),
    # A dict key is data too, whether its value or the key itself is what broke.
    (validation_failure(Tally, {"counts": {"baby_juniper_rash": "many"}}), "ValidationError:counts._.int_parsing"),
    (validation_failure(Tally, {"by_day": {"baby_juniper_rash": 1}}), "ValidationError:by_day._._.int_parsing"),
    # A number key is data as much as a word: a date, a phone number. Negative or not, below a word key or not.
    (validation_failure(Tally, {"by_day": {20260415: "many"}}), "ValidationError:by_day._.int_parsing"),
    (validation_failure(Tally, {"by_day": {6715551234: "many"}}), "ValidationError:by_day._.int_parsing"),
    (validation_failure(Tally, {"by_day": {-1: "many"}}), "ValidationError:by_day._.int_parsing"),
    (validation_failure(Tally, {"by_name": {"baby_juniper": {20260415: 999}}}), "ValidationError:by_name._._.string_type"),
    # A dict key that happens to be a field name of what the dict holds is still a key.
    (validation_failure(Tally, {"entries": {"title": {"title": "ok", "count": "bad"}}}), "ValidationError:entries._._.int_parsing"),
    # A list the schema declares, through Optional, keeps its index and the field below it.
    (validation_failure(Tally, {"rows": [{"count": 1}, {"count": "bad"}]}), "ValidationError:rows._._.int_parsing"),
    # A fixed tuple, a field another one is aliased to, and a RootModel's wrapped dict all stay unnamed below the top.
    (validation_failure(Tally, {"pair": ([1], {20260415: "bad"})}), "ValidationError:pair._._.int_parsing"),
    (validation_failure(Tally, {"mixed": ({"title": "a"}, {"title": "bad"})}), "ValidationError:mixed._._.int_parsing"),
    (validation_failure(Tally, {"shown": {20260415: "bad"}}), "ValidationError:_._.int_parsing"),
    (validation_failure(RootDict, {"root": "bad"}), "ValidationError:_.int_parsing"),
    # A field the schema declares is still named; its list index is not.
    (validation_failure(AnswerOutput, {"message": "m", "citation_ids": ["a", 7]}), "ValidationError:citation_ids._.string_type"),
    # What failed on Dec 19: a field and its error type, which is all a reason needs.
    (validation_failure(AnswerOutput, {"message": "m", "citation_ids": [f"id{i}" for i in range(1001)]}), "ValidationError:citation_ids.too_long"),
])
def test_a_validation_reason_names_only_the_schemas_own_fields(caplog, failure, reason):
    assert ask_timing.failure_reason(failure) == reason
    assert ask_timing.failure_reason(provider_failure(failure)) == f"ProviderUnavailable:{reason}"
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with pytest.raises(ValidationError), ask_timing.question():
        raise failure
    assert only_line(caplog)["reason"] == reason
    assert_nothing_identifying(caplog, "juniper", "rash")


def test_a_reason_names_a_code_only_from_a_budget_error():
    class Odd(Exception):
        code = "baby_juniper_rash"

    assert ask_timing.failure_reason(Odd()) == "Odd"

    class OddDetail(Exception):
        detail = {"code": "baby_juniper_rash"}

    assert ask_timing.failure_reason(OddDetail()) == "OddDetail"


def test_a_reason_that_could_carry_content_is_left_out():
    failure = ProviderUnavailable("x")
    failure.ask_reason = "said: Juniper fed"
    assert ask_timing.failure_reason(failure) == "ProviderUnavailable"
    odd = BudgetError("workouts_ai_usage_invalid")
    odd.code = "Juniper fed"
    assert ask_timing.failure_reason(odd) == "BudgetError"


async def test_a_retry_logs_its_own_failure_not_the_first_attempts(caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER)
    with pytest.raises(HTTPException), ask_timing.question():
        ask_timing.failed(BudgetError("workouts_ai_budget_unavailable"))
        with ask_timing.question():
            ask_timing.failed(ProviderUnavailable("x"))
            raise HTTPException(503)
    assert only_line(caplog)["reason"] == "ProviderUnavailable"
