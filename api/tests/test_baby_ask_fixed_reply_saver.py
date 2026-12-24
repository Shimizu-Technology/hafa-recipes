"""A fixed reply is always said. It is kept only where an ordinary answer to the same request would be."""
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.domains.baby.ask_safety import classify
from app.domains.baby.models import BabyConversation, BabyMembership, BabyMessage, BabySpaceMember
from app.domains.baby.provider import AnswerOutput
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark

URGENT = "My baby is not breathing"


class Provider:
    enabled = True

    async def answer(self, **kwargs):
        return AnswerOutput(message="Ordinary answer", citation_ids=[])


@pytest.fixture
async def mine(baby_api, family, monkeypatch):
    """Her personal space, with Ask on and two children of her own."""
    c = baby_api.client
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    h = records.headers(personal, generation=1)
    assert (await c.patch("/api/v1/baby/profile", headers=h, json={"ai_consent": True})).status_code == 200
    children = []
    for name in ("Juniper", "Sibling"):
        child = {"id": str(uuid4()), "name": name}
        assert (await c.post("/api/v1/baby/children", headers=h, json=child)).status_code == 200
        children.append(child["id"])
    monkeypatch.setattr("app.domains.baby.chat.BabyProvider", Provider)
    return h, children


async def record(baby_api, h, kind="source", **fields):
    body = shared.payload(kind, **fields)
    assert (await baby_api.client.post("/api/v1/baby/records", headers=h, json=body)).status_code == 200, body
    return body["id"]


async def chat(baby_api, h, message, **fields):
    response = await baby_api.client.post("/api/v1/baby/chat", headers=h, json={
        "request_id": str(uuid4()), "message": message, "scope": "all", **fields})
    assert response.status_code == 200, response.text
    return response.json()


def assert_urgent(reply):
    expected = classify(URGENT, ())
    assert (reply["message"], reply["help"]) == (expected.message, expected.kind)


async def messages_in(baby_api, conversation_id):
    async with baby_api.sessions() as db:
        return await db.scalar(select(func.count()).select_from(BabyMessage).where(
            BabyMessage.conversation_id == UUID(str(conversation_id))))


@pytest.mark.parametrize("change", ["child", "scope", "record"])
async def test_a_fixed_reply_never_lands_in_a_chat_about_something_else(baby_api, mine, change):
    h, (juniper, sibling) = mine
    first = await chat(baby_api, h, "Overview", child_id=juniper)
    general = await record(baby_api, h)
    request = {"conversation_id": first["conversation_id"], "child_id": juniper,
               **{"child": {"child_id": sibling}, "scope": {"scope": "journal"}, "record": {"record_id": general}}[change]}
    reply = await chat(baby_api, h, URGENT, **request)
    assert_urgent(reply)
    assert reply["conversation_id"] not in (None, first["conversation_id"])
    assert await messages_in(baby_api, first["conversation_id"]) == 2
    saved = (await baby_api.client.get(f"/api/v1/baby/conversations/{reply['conversation_id']}", headers=h)).json()
    assert (saved["child_id"], saved["scope"], saved["record_id"]) == (
        request["child_id"], request.get("scope", "all"), request.get("record_id"))
    assert [row["role"] for row in saved["messages"]] == ["user", "assistant"]


async def test_a_fixed_reply_in_a_matching_chat_stays_in_it(baby_api, mine):
    h, (juniper, _) = mine
    first = await chat(baby_api, h, "Overview", child_id=juniper)
    reply = await chat(baby_api, h, URGENT, conversation_id=first["conversation_id"], child_id=juniper)
    assert_urgent(reply)
    assert reply["conversation_id"] == first["conversation_id"]
    assert await messages_in(baby_api, first["conversation_id"]) == 4


async def test_a_fixed_reply_never_lands_in_a_chat_she_can_no_longer_open(baby_api, family, mine):
    h, _ = mine
    await baby_api.client.post("/api/v1/baby/records", headers=records.headers(family), json=shared.payload("source"))
    first = await chat(baby_api, h, "Summarize everything")
    async with baby_api.sessions() as db:
        assert str(family) in (await db.get(BabyConversation, UUID(first["conversation_id"]))).context_space_ids
        (await db.get(BabySpaceMember, (family, "owner"))).status = "removed"
        await db.commit()
    reply = await chat(baby_api, h, URGENT, conversation_id=first["conversation_id"])
    assert_urgent(reply)
    assert reply["conversation_id"] not in (None, first["conversation_id"])
    assert await messages_in(baby_api, first["conversation_id"]) == 2
    assert (await baby_api.client.get(f"/api/v1/baby/conversations/{reply['conversation_id']}", headers=h)).status_code == 200


async def test_a_new_chat_keeps_a_record_only_for_its_own_child(baby_api, mine):
    h, (juniper, sibling) = mine
    theirs = await record(baby_api, h, "diaper", child_id=sibling, data={"type": "wet"})
    reply = await chat(baby_api, h, URGENT, child_id=juniper, record_id=theirs)
    assert_urgent(reply)
    assert reply["conversation_id"] is None
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyMessage)) == 0

    hers = await record(baby_api, h, "diaper", child_id=juniper, data={"type": "wet"})
    reply = await chat(baby_api, h, URGENT, child_id=juniper, record_id=hers)
    assert_urgent(reply)
    saved = (await baby_api.client.get(f"/api/v1/baby/conversations/{reply['conversation_id']}", headers=h)).json()
    assert (saved["child_id"], saved["record_id"]) == (juniper, hers)


async def test_a_new_chat_is_never_about_a_child_she_cannot_read(baby_api, mine):
    h, _ = mine
    reply = await chat(baby_api, h, URGENT, child_id=str(uuid4()))
    assert_urgent(reply)
    assert reply["conversation_id"] is None


async def test_the_day_she_picked_stays_with_a_fixed_reply(baby_api, mine):
    h, (juniper, _) = mine
    reply = await chat(baby_api, h, URGENT, child_id=juniper, ask_v2=True, focus_date="2026-10-20")
    assert_urgent(reply)
    saved = (await baby_api.client.get(f"/api/v1/baby/conversations/{reply['conversation_id']}", headers=h)).json()
    assert saved["focus_date"] == "2026-10-20"


async def test_a_fixed_reply_never_settles_a_different_question(baby_api, mine):
    h, (juniper, _) = mine
    request_id = str(uuid4())
    first = await baby_api.client.post("/api/v1/baby/chat", headers=h, json={
        "request_id": request_id, "message": "Overview", "scope": "all", "child_id": juniper})
    assert first.status_code == 200, first.text
    async with baby_api.sessions() as db:
        prior = await db.get(BabyMessage, UUID(request_id))
        await db.delete(await db.scalar(select(BabyMessage).where(
            BabyMessage.conversation_id == prior.conversation_id, BabyMessage.role == "assistant")))
        prior.content = {**prior.content, "status": "failed", "lease_until": None}
        await db.commit()
    reply = await baby_api.client.post("/api/v1/baby/chat", headers=h, json={
        "request_id": request_id, "message": URGENT, "scope": "all", "child_id": juniper})
    assert reply.status_code == 200, reply.text
    assert_urgent(reply.json())
    assert reply.json()["conversation_id"] is None
    async with baby_api.sessions() as db:
        prior = await db.get(BabyMessage, UUID(request_id))
        assert prior.content["status"] == "failed" and prior.content["message"] == "Overview"
        assert await messages_in(baby_api, first.json()["conversation_id"]) == 1
