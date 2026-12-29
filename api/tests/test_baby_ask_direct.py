"""Ask's direct path: one model with every read, whose words are published as written."""

import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest

from app.config import Settings
from app.domains.baby import ask_direct, ask_gate, chat
from app.domains.baby.ask_child import Focus
from app.domains.baby.ask_direct import EVERY_READ, NOT_SUGGESTED, DirectAnswer, published
from app.domains.baby.ask_safety import BABY_UNWELL, HARM, MESSAGES
from app.domains.baby.ask_tools import TOOLS, AskTools
from app.domains.baby.budget import BABY_MODEL_PRICES
from tests import test_baby_integration as shared
from tests.test_baby_ask_tools import HEADERS
from tests.test_baby_ask_v2 import answered, enable, stub, tool_call  # noqa: F401

baby_api = shared.baby_api
needs_db = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
GUAM = ZoneInfo("Pacific/Guam")


def reply(message="Yes, she is.", **fields):
    return answered(message, care_now=None, **fields) if "care_now" not in fields else answered(message, **fields)


@pytest.fixture
def direct(stub, monkeypatch):  # noqa: F811
    stub.settings.baby_ask_direct_enabled = True
    stub.settings.baby_ask_direct_model = "gpt-6.1-terra"
    stub.settings.baby_ask_direct_reasoning_effort = "medium"
    stub.settings.ai_model_pricing["gpt-6.1-terra"] = {"input_per_million": 1, "cached_input_per_million": 0.05, "output_per_million": 5}
    monkeypatch.setattr(ask_direct, "get_settings", lambda: stub.settings)
    return stub


async def ask(baby_api, message, answer_format="markdown-v1", **fields):  # noqa: F811
    return await baby_api.client.post("/api/v1/baby/chat", headers={**HEADERS, "X-Baby-Answer-Format": answer_format}, json={
        "request_id": str(uuid4()), "message": message, "ask_v2": True, **fields})


@needs_db
async def test_one_model_answers_with_every_read_and_no_check(baby_api, direct):  # noqa: F811
    await enable(baby_api)
    direct.replies = [reply("**Probably yes.** Her weight is climbing.\n\n- 8 feeds\n- 6 wet diapers")]
    body = (await ask(baby_api, "Is she eating enough?")).json()
    assert body["markdown"] == "**Probably yes.** Her weight is climbing.\n\n- 8 feeds\n- 6 wet diapers"
    assert "Probably yes. Her weight is climbing." in body["message"] and "**" not in body["message"]
    assert body["help"] is None
    assert direct.checks == []
    [sent] = direct.sent  # No question check before it and no answer check after it.
    assert sent["model"] == "gpt-6.1-terra" and sent["reasoning"] == {"effort": "medium"}
    assert {item["name"] for item in sent["tools"]} == set(TOOLS) and sent["tool_choice"] == "auto"


@needs_db
async def test_what_only_the_wording_used_to_allow_is_always_readable(baby_api, direct):  # noqa: F811
    await enable(baby_api)
    direct.replies = [tool_call("journal", json.dumps({"query": None, "from_date": None, "to_date": None})), reply()]
    assert (await ask(baby_api, "What do you think?")).status_code == 200
    output = json.loads(next(item for item in direct.sent[1]["input"] if item.get("type") == "function_call_output")["output"])
    assert "entries" in output["untrusted_data"]


@needs_db
async def test_the_markdown_goes_only_to_an_app_that_draws_it(baby_api, direct):  # noqa: F811
    await enable(baby_api)
    direct.replies = [reply("## Feeds\n\nShe had **8**.")]
    sent = (await ask(baby_api, "How is she?", "rich-v1")).json()
    assert "markdown" not in sent and "#" not in sent["message"]
    path = f"/api/v1/baby/conversations/{sent['conversation_id']}"
    for answer_format, shown in (("rich-v1", False), ("markdown-v1", True)):
        messages = (await baby_api.client.get(path, headers={**HEADERS, "X-Baby-Answer-Format": answer_format})).json()["messages"]
        assert ("markdown" in messages[-1]) is shown


@needs_db
async def test_an_emergency_in_plain_words_is_still_answered_at_once(baby_api, direct):  # noqa: F811
    await enable(baby_api)
    body = (await ask(baby_api, "she stopped breathing")).json()
    assert body["message"].startswith("Call 911") and direct.sent == []


@needs_db
async def test_a_sign_that_needs_a_call_gets_the_models_answer_or_the_apps_words(baby_api, direct):  # noqa: F811
    await enable(baby_api)
    direct.replies = [reply("Take her in now: a fever at 3 weeks can be serious.", care_now=BABY_UNWELL)]
    body = (await ask(baby_api, "She has a fever of 101")).json()
    assert (body["message"], body["help"]) == ("Take her in now: a fever at 3 weeks can be serious.", BABY_UNWELL)
    direct.replies = [tool_call() | {"status": "failed"}]
    assert (await ask(baby_api, "She has a fever of 101")).json()["message"] == MESSAGES[BABY_UNWELL]


@needs_db
@pytest.mark.parametrize("kind", [BABY_UNWELL, HARM])
async def test_urgent_words_come_even_when_saving_the_answer_fails(baby_api, direct, monkeypatch, kind):  # noqa: F811
    await enable(baby_api)
    direct.replies = [reply("Get help now.", care_now=kind)]
    monkeypatch.setattr("app.domains.baby.chat.verify_context", lambda *_, **__: 1 / 0)
    body = (await ask(baby_api, "Things feel strange")).json()
    assert (body["message"], body["help"]) == (MESSAGES[kind], kind)


@needs_db
async def test_a_retry_keeps_the_time_limit_of_a_sign_the_first_try_found(baby_api, direct, monkeypatch):  # noqa: F811
    await enable(baby_api)
    tries, real = [], chat.verify_context

    async def answer(*_, **__):
        tries.append(1)
        if len(tries) > 1:
            await asyncio.sleep(30)
        return {"message": "Call her doctor now.", "markdown": "Call her doctor now.", "citation_ids": [], "sources": [],
                "help": BABY_UNWELL, "proposal": None, "records": []}

    async def changed(*args, **kwargs):
        if len(tries) == 1:
            raise chat.ContextChanged()
        return await real(*args, **kwargs)

    monkeypatch.setattr(ask_direct, "answer_directly", answer)
    monkeypatch.setattr(chat, "verify_context", changed)
    monkeypatch.setattr(chat, "CALL_FIRST_SECONDS", 0.2)
    async with asyncio.timeout(10):
        body = (await ask(baby_api, "Things feel strange")).json()
    assert (len(tries), body["message"]) == (2, MESSAGES[BABY_UNWELL])


@needs_db
async def test_a_retry_that_misses_the_sign_still_says_to_call(baby_api, direct, monkeypatch):  # noqa: F811
    await enable(baby_api)
    direct.replies = [reply("Call her doctor now.", care_now=BABY_UNWELL), reply("She looks fine.")]
    tries, real = [], chat.verify_context

    async def changed(*args, **kwargs):
        tries.append(1)
        if len(tries) == 1:
            raise chat.ContextChanged()
        return await real(*args, **kwargs)

    monkeypatch.setattr(chat, "verify_context", changed)
    body = (await ask(baby_api, "Things feel strange")).json()
    assert (len(tries), body["message"], body["help"]) == (2, f"{MESSAGES[BABY_UNWELL]}\n\nShe looks fine.", BABY_UNWELL)


def world(**fields):
    return SimpleNamespace(web_sources=[], citable={}, zone=GUAM, **fields)


def test_a_reference_nobody_gave_costs_only_itself():
    known = str(uuid4())
    tools = world()
    tools.citable = {known: {}}
    tools.web_sources = [{"ref": "S1", "url": "https://www.cdc.gov/a", "title": "A", "domain": "cdc.gov"}]
    shown = published(DirectAnswer(message="She had 8 feeds [1]. The CDC agrees [S1], and so does another [S9].",
                                   citation_ids=[known, str(uuid4())]), tools)
    assert shown["markdown"] == "She had 8 feeds. The CDC agrees [S1], and so does another."
    assert shown["citation_ids"] == [known] and [source["ref"] for source in shown["sources"]] == ["S1"]


@pytest.mark.parametrize(("written", "shown"), [
    ("Last days:\n\n| Day | Feeds | Total |\n|---|:-:|---|\n| **Sun** | 8 | 24 oz |\n| Sat | | 21 oz |\n\nSteady.",
     "Last days:\n\n- Day Sun: Feeds 8, Total 24 oz\n- Day Sat: Total 21 oz\n\nSteady."),
    ("| Summary |\n---\nSteady.", "| Summary |\n---\nSteady."), ("| Warning signs |\n|---|\n| Fever |", "Warning signs\n- Fever"),
    ("| Age (months) | Weight |\n|---|---|\n| 6 | 16 lb |", "- Age (months) 6: Weight 16 lb"), ("| Day | Feeds |\n|---|---|", "Day, Feeds"),
    ("Day | Feeds | Total\n---|---|---\n| | 8 | 24 oz |\n||9|25 oz|", "- Feeds 8, Total 24 oz\n- Feeds 9, Total 25 oz"),
    ("| Day | Feeds |\n|---|---|\n| Sun | 8 |\n| Day | Sleep |\n|---|---|\n| Sun | 12h |", "- Day Sun: Feeds 8\n- Day Sun: Sleep 12h"),
    ("| Avoid | Reason |\n|---|---|\n| Honey | Under 12 months |", "- Avoid Honey: Reason Under 12 months"), ("Hot [S**9**].", "Hot."),
    ("Hot [S9](https://example.com/Fever_(infant)).", "Hot."),
    ("Use A, ~~not B~~.", "Use A, not B."), ("Read [this](https://example.com/a).", "Read this."), ("Fine [S\u200b9].", "Fine."),
])
def test_formatting_the_app_cannot_draw_never_costs_the_answer(written, shown):
    answer = published(DirectAnswer(message=written), world(), rich=True)
    assert answer["markdown"] == shown and answer["message"]


@pytest.mark.parametrize("url", ["https://example.com/x", "https://www.cdc.gov/a"])
def test_no_link_the_model_writes_can_be_tapped(url):
    tools = world()
    tools.web_sources = [{"ref": "S1", "url": "https://www.cdc.gov/a", "title": "A", "domain": "cdc.gov"}]
    shown = published(DirectAnswer(message=f"See {url} for more [S1]."), tools)
    assert "http" not in shown["message"] + shown["markdown"] and shown["message"].endswith("[S1].") and shown["sources"]


@pytest.mark.parametrize("written", ["The CDC agrees [S[S9]1].", f"The CDC agrees [{uuid4()}].", f"The CDC agrees {uuid4()}."])
def test_no_reference_or_record_id_is_left_or_put_together(written):
    shown = published(DirectAnswer(message=written), world())
    assert shown["message"] == shown["markdown"] == "The CDC agrees."


async def test_only_this_path_lets_a_search_quote_a_fever_medicine_amount():
    from app.domains.baby.ask_research import FEVER_MEDICINE_RULE, search

    sent = []

    async def responses_call(**fields):
        sent.append(fields["body"]["instructions"])
        return {"output": []}

    for amounts in (True, False):
        await search(SimpleNamespace(responses_call=responses_call), query="tylenol amount", model="gpt-6-luna", effort="low", amounts=amounts)
    assert [FEVER_MEDICINE_RULE in text for text in sent] == [False, True]


def test_an_event_takes_the_parents_time_zone_and_one_the_form_would_refuse_says_so():
    event = {"kind": "event", "title": "Checkup", "body": "", "occurred_at": "2027-01-08T10:00:00+10:00",
             "data": {"timezone": None, "all_day": False, "end": None, "category": None, "location": None}}
    shown = published(DirectAnswer(message="Ready to review.", proposal=event), world())
    assert shown["proposal"]["data"]["timezone"] == "Pacific/Guam" and NOT_SUGGESTED not in shown["message"]
    shown = published(DirectAnswer(message="Ready to review.", proposal={**event, "title": ""}), world())
    assert shown["proposal"] is None and shown["message"].endswith(NOT_SUGGESTED) and shown["markdown"].endswith(NOT_SUGGESTED)


@pytest.mark.parametrize("words", ["Should Juniper take vitamin D?", "Is 2.5 mL of Tylenol right at 9 lb?"])
def test_a_question_for_the_doctor_is_offered_whatever_it_is_about(words):
    question = {"kind": "question", "title": words, "body": words, "occurred_at": "2027-01-08T10:00:00+10:00",
                "data": {"timezone": "Pacific/Guam", "all_day": False, "end": None, "category": "doctor", "location": None}}
    shown = published(DirectAnswer(message="Ready to review.", proposal=question), world())
    assert (shown["proposal"]["title"], shown["message"]) == (words, "Ready to review.")


@needs_db
async def test_the_question_it_wrote_reaches_the_app(baby_api, direct):  # noqa: F811
    await enable(baby_api)
    question = {"kind": "question", "title": "Vitamin D", "body": "Should she take 400 IU of vitamin D a day?", "occurred_at": None,
                "data": dict.fromkeys(("timezone", "all_day", "end", "category", "location"))}
    direct.replies = [reply("Here it is to review.", proposal=question)]
    assert (await ask(baby_api, "Add a question about vitamin D")).json()["proposal"]["body"] == question["body"]


def test_a_chat_about_one_saved_post_is_offered_only_that_post():
    tools = AskTools(user_id="a", client=None, personal_space_id=None, family=False, generation=1, zone=GUAM, tracked={},
                     focus=Focus(None, True, source_id=uuid4()), permissions=EVERY_READ, every_read=True)
    assert {item["name"] for item in tools.request_fields(True)["tools"]} == {"open_entry", "research_trusted"}


@pytest.mark.parametrize(("audience", "on"), [("private_family", True), ("public", False), ("paid", False)])
def test_only_the_private_family_gets_it(monkeypatch, audience, on):
    monkeypatch.setattr(ask_gate, "get_settings", lambda: SimpleNamespace(
        baby_ask_direct_enabled=True, baby_ask_v2_enabled=True, baby_health_release_audience=audience, baby_health_private_users="a",
        baby_health_reviewed_version=ask_gate.HEALTH_REVIEW_VERSION, baby_ask_clinician_approval="x", baby_who_chart_permission="x"))
    assert ask_gate.ask_direct_on("a") is on
    assert Settings.model_fields["baby_ask_direct_enabled"].default is True


def test_the_model_it_uses_is_priced():
    model = Settings.model_fields["baby_ask_direct_model"].default
    assert model in BABY_MODEL_PRICES and model in Settings.model_fields["ai_model_pricing"].default_factory()
