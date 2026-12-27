"""A recap that cites every entry of a busy day is an answer, not a failure.

2026-12-19 17:31Z: "Summarize the last 24 hours" read 13 care logs, the answer cited all of them, and a
12-citation cap threw the whole answer away as a 503. The phone said a change could not be saved.
"""

import json
import logging
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from app.domains.baby import ask_timing, ask_v2, provider
from app.domains.baby.lifecycle import now
from app.domains.baby.provider import AnswerOutput
from tests import test_baby_ask_v2 as v2_tests
from tests import test_baby_integration as shared

baby_api, stub = shared.baby_api, v2_tests.stub
HEADERS, enable = v2_tests.HEADERS, v2_tests.enable
needs_database = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


def ids(count):
    return [str(uuid4()) for _ in range(count)]


def test_an_answer_may_cite_more_than_twelve_records():
    cited = ids(13)
    assert AnswerOutput(message="Here is the day", citation_ids=cited).citation_ids == cited


def test_a_record_cited_twice_is_one_citation_and_a_long_list_reaches_the_checks_whole():
    cited = ids(3)
    assert AnswerOutput(message="m", citation_ids=[*cited, cited[0], cited[1]]).citation_ids == cited
    many = ids(provider.MAX_CITATIONS + 20)
    assert AnswerOutput(message="m", citation_ids=many).citation_ids == many
    with pytest.raises(ValueError):
        AnswerOutput(message="m", citation_ids=ids(provider.MAX_CITATIONS_READ + 1))


def checked_tools(cited, *, logged=()):
    citable = {identifier: {"kind": "care_log", "title": "Feed"} for identifier in cited}
    return SimpleNamespace(citable=citable, logged={identifier: "Medicine: 5 mL" for identifier in logged}, notes={},
                           web_sources=[], research_failed=False, child_names=())


def test_an_invented_citation_late_in_a_long_list_is_still_caught():
    cited = ids(provider.MAX_CITATIONS)
    invented = str(uuid4())
    result = AnswerOutput(message="Here is the day.", citation_ids=[*cited, invented])
    published = ask_v2.published_answer("Summarize the last day", result, checked_tools(cited))
    assert published.get("invented_citation") and published["citation_ids"] == [] and "Here is the day" not in published["message"]


def test_a_medicine_log_late_in_a_long_list_still_gets_its_line():
    cited = ids(provider.MAX_CITATIONS + 1)
    result = AnswerOutput(message="The bottle was 4 oz at noon.", citation_ids=cited)
    published = ask_v2.published_answer("Summarize the last day", result, checked_tools(cited, logged=cited[-1:]))
    assert not published.get("replaced") and "Medicine: 5 mL" in published["message"]


def test_citations_are_still_strings():
    with pytest.raises(ValueError):
        AnswerOutput(message="m", citation_ids=[{"id": "x"}])


@needs_database
async def test_a_recap_of_thirteen_logs_that_cites_them_all_is_answered(baby_api, stub, caplog):
    caplog.set_level(logging.WARNING, logger=ask_timing.__name__)
    await enable(baby_api)
    logged = []
    for minutes in range(13):
        record = shared.payload(kind="journal", title=f"Note {minutes}",
                                occurred_at=(now() - timedelta(hours=1, minutes=minutes * 30)).isoformat())
        result = await baby_api.client.post("/api/v1/baby/records", headers=shared.GEN, json=record)
        assert result.status_code in {200, 201}, result.text
        logged.append(record["id"])
    handler = stub.handler

    def cites_everything(request):
        if "chat/completions" not in str(request.url):
            return handler(request)
        stub.urls.append(str(request.url))
        sent = json.loads(json.loads(request.content)["messages"][1]["content"])
        read = [item["id"] for item in sent["retrieved_records"]]
        content = json.dumps({"message": "Here is the last day.", "citation_ids": read, "proposal": None})
        return httpx.Response(200, json={
            "id": "chat_1", "usage": {"prompt_tokens": 4017, "completion_tokens": 489},
            "choices": [{"finish_reason": "stop", "message": {"content": content}}],
        })

    stub.handler = cites_everything
    body = {"request_id": str(uuid4()), "message": "Summarize the last 24 hours", "ask_v2": False}
    result = await baby_api.client.post("/api/v1/baby/chat", headers=HEADERS, json=body)
    assert result.status_code == 200, result.text
    assert sorted(citation["id"] for citation in result.json()["citations"]) == sorted(logged)
    line = [json.loads(record.getMessage().removeprefix(f"{ask_timing.EVENT} "))
            for record in caplog.records if record.name == ask_timing.__name__][-1]
    assert (line["path"], line["outcome"]) == ("v1", "answered")
