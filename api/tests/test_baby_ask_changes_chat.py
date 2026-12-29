"""Ask's prepared changes in a chat: only for a phone that shows them, kept with the answer, and followed up from what was saved."""

import json
from uuid import uuid4

import pytest

from app.domains.baby import ask_changes, ask_gate
from app.domains.baby.ask_changes import SCHEMA
from app.domains.baby.ask_tools import CHANGE_TOOL, TOOLS
from tests.test_baby_ask_change_forms import form
from tests.test_baby_ask_changes import DAY, NOW, save
from tests.test_baby_ask_direct import direct, reply  # noqa: F401
from tests.test_baby_ask_tools import HEADERS, add, add_child, baby_api  # noqa: F401
from tests.test_baby_ask_v2 import enable, stub, tool_call  # noqa: F401
from tests.test_baby_spit_up import migrated, needs_database

pytestmark = [needs_database, migrated]
CAPABLE = {**HEADERS, "X-Baby-Answer-Format": "markdown-v1", "X-Baby-Ask-Changes": "changes-v1"}


@pytest.fixture
async def home(baby_api, direct, monkeypatch):  # noqa: F811
    baby_api.settings.baby_new_kinds_enabled = True
    direct.settings.baby_ask_changes_enabled = True
    monkeypatch.setattr(ask_changes, "now", lambda: NOW)
    monkeypatch.setattr(ask_gate, "get_settings", lambda: direct.settings)
    direct.settings.baby_health_release_audience = "private_family"
    await enable(baby_api)
    return await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")


async def ask(baby_api, message, headers=CAPABLE, **fields):  # noqa: F811
    response = await baby_api.client.post("/api/v1/baby/chat", headers=headers, json={
        "request_id": str(uuid4()), "message": message, "ask_v2": True, **fields})
    assert response.status_code == 200, response.text
    return response.json()


def prepares(*forms):
    return tool_call(CHANGE_TOOL, json.dumps({"changes": forms}))


def outputs(sent):
    return [json.loads(item["output"])["untrusted_data"] for item in sent["input"] if item.get("type") == "function_call_output"]


BOTTLE = form("feed", method="bottle", amount=40, unit="ml", at="2026-11-04T18:40:00+10:00")


async def test_a_prepared_change_comes_with_the_answer_and_stays_with_it(baby_api, direct, home):  # noqa: F811
    direct.replies = [prepares(BOTTLE), reply("Ready to save.")]
    body = await ask(baby_api, "She had 40 mL at 6:40")
    [change] = body["changes"]
    assert change["kind"] == "feeding" and change["entry"]["data"]["amount"] == 40 and body["message"] == "Ready to save."
    first, second = direct.sent
    assert first["tools"][-1] == SCHEMA and len(first["tools"]) == len(TOOLS) + 1
    assert "proposal" not in first["text"]["format"]["schema"]["properties"] and "tap Save" in first["instructions"]
    assert outputs(second)[0]["status"] == "ready_for_the_parent_to_save"
    path = f"/api/v1/baby/conversations/{body['conversation_id']}"
    assert (await baby_api.client.get(path, headers=CAPABLE)).json()["messages"][-1]["changes"] == body["changes"]
    # A phone that can't show the card isn't handed one.
    assert "changes" not in (await baby_api.client.get(path, headers=HEADERS)).json()["messages"][-1]


@pytest.mark.parametrize("off", ["the phone", "the switch", "a public release"])
async def test_without_the_phone_or_the_switch_nothing_can_be_prepared(baby_api, direct, home, off):  # noqa: F811
    if off == "the switch":
        direct.settings.baby_ask_changes_enabled = False
    if off == "a public release":
        direct.settings.baby_ask_direct_enabled = False
        assert not ask_gate.ask_changes_on("owner")
        return
    direct.replies = [prepares(BOTTLE), reply("I can't do that yet.")]
    body = await ask(baby_api, "She had 40 mL at 6:40", HEADERS if off == "the phone" else CAPABLE)
    assert "changes" not in body and outputs(direct.sent[1]) == [{"error": "unknown_tool"}]
    assert {item["name"] for item in direct.sent[0]["tools"]} == set(TOOLS) and "You can't add, change" in direct.sent[0]["instructions"]


async def test_the_next_question_knows_what_was_saved(baby_api, direct, home):  # noqa: F811
    direct.replies = [prepares(BOTTLE, form("diaper", type="wet")), reply("Both are ready to save.")]
    body = await ask(baby_api, "40 mL at 6:40 and a wet diaper")
    feed, _ = body["changes"]
    assert (await save(baby_api, feed)).status_code == 200
    direct.replies = [reply("The feed is in; the diaper isn't.")]
    after = await ask(baby_api, "Did those save?", conversation_id=body["conversation_id"])
    sent = json.dumps(direct.sent[-1]["input"], ensure_ascii=False)
    assert "40 mL): saved" in sent and "Pee): not saved" in sent
    # The note is for the model: what she reads stays as it was.
    messages = (await baby_api.client.get(f"/api/v1/baby/conversations/{after['conversation_id']}", headers=CAPABLE)).json()["messages"]
    assert "App note" not in json.dumps(messages)


async def test_a_turn_still_stands_once_its_own_change_is_saved_and_undone(baby_api, direct, home):  # noqa: F811
    identifier = await add(baby_api, HEADERS, kind="feeding", title="Feeding", body="", child_id=home, occurred_at=DAY,
                           data={"method": "bottle", "amount": 40, "unit": "ml"})
    direct.replies = [tool_call("open_entry", json.dumps({"record_id": identifier})), prepares(form("feed", amount=60, entry_id=identifier)),
                      reply("Ready to change to 60 mL.")]
    body = await ask(baby_api, "The 8 AM bottle was 60")
    [change] = body["changes"]
    saved = await save(baby_api, change)
    assert saved.status_code == 200, saved.text
    for note, undo in (("40 mL to 60 mL): saved", True), ("40 mL to 60 mL): not saved, or undone", False)):
        direct.replies = [reply("OK.")]
        await ask(baby_api, "Thanks", conversation_id=body["conversation_id"])
        assert note in json.dumps(direct.sent[-1]["input"], ensure_ascii=False)
        if undo:
            undone = await save(baby_api, {**change, "revision": saved.json()["revision"], "now": change["was"]})
            assert undone.status_code == 200, undone.text


async def test_a_change_with_a_problem_leaves_no_card(baby_api, direct, home):  # noqa: F811
    direct.replies = [prepares(form("feed", method="breast", minutes=10)), reply("Which side was it?")]
    body = await ask(baby_api, "She nursed 10 minutes")
    assert "changes" not in body and "which side" in outputs(direct.sent[1])[0]["problems"][0]["problem"]
