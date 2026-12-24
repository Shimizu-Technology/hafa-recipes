"""A fixed reply is always said. It is kept only where an ordinary answer to the same request would be."""
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select

from app.domains.baby.ask_child import CHILD_SCOPE_KEY
from app.domains.baby.ask_gate import ASK_CONSENT_VERSION
from app.domains.baby.ask_safety import classify
from app.domains.baby.models import BabyConversation, BabyMembership, BabyMessage, BabySpaceMember
from app.domains.baby.provider import AnswerOutput
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_ask_v2 import answered, stub  # noqa: F401

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark

URGENT = "My baby is not breathing"
DAY = "2026-10-20"


class Provider:
    enabled = True

    async def answer(self, **kwargs):
        return AnswerOutput(message="Ordinary answer", citation_ids=[])


@pytest.fixture
async def home(baby_api, family):
    """Her personal space, with Ask on and two children of her own."""
    c = baby_api.client
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    h = records.headers(personal, generation=1)
    body = {"ai_consent": True, "acknowledge_ai_consent_version": ASK_CONSENT_VERSION}
    assert (await c.patch("/api/v1/baby/profile", headers=h, json=body)).status_code == 200
    children = []
    for name in ("Juniper", "Sibling"):
        child = {"id": str(uuid4()), "name": name}
        assert (await c.post("/api/v1/baby/children", headers=h, json=child)).status_code == 200
        children.append(child["id"])
    return h, children


@pytest.fixture
def mine(home, monkeypatch):
    """The old path, answered locally."""
    monkeypatch.setattr("app.domains.baby.chat.BabyProvider", Provider)
    return home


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


async def focus_date_in(baby_api, h, reply):
    response = await baby_api.client.get(f"/api/v1/baby/conversations/{reply['conversation_id']}", headers=h)
    assert response.status_code == 200, response.text
    return response.json()["focus_date"]


@pytest.mark.parametrize(("fields", "kept"), [
    ({"ask_v2": True}, True), ({}, False), ({"ask_v2": True, "scope": "journal"}, False)])
async def test_the_day_she_picked_stays_with_a_fixed_reply_as_with_an_answer(baby_api, home, stub, fields, kept):  # noqa: F811
    h, (juniper, _) = home
    reply = await chat(baby_api, h, URGENT, child_id=juniper, focus_date=DAY, **fields)
    assert_urgent(reply)
    assert await focus_date_in(baby_api, h, reply) == (DAY if kept else None)


async def test_the_day_stays_with_a_which_child_reply(baby_api, home, stub):  # noqa: F811
    h, _ = home
    reply = await chat(baby_api, h, "Overview", ask_v2=True, focus_date=DAY)
    assert reply["message"].startswith("Which child is this about?")
    assert await focus_date_in(baby_api, h, reply) == DAY


@pytest.mark.parametrize("about", ["her", "sibling"])
async def test_a_follow_up_keeps_the_day_of_a_fixed_reply_about_her_only(baby_api, home, stub, about):  # noqa: F811
    h, (juniper, sibling) = home
    first = await chat(baby_api, h, URGENT, child_id=juniper, ask_v2=True, focus_date=DAY)
    if about == "sibling":
        # A turn in this chat recorded under another child: its day must not carry over.
        async with baby_api.sessions() as db:
            row = await db.scalar(select(BabyMessage).where(
                BabyMessage.conversation_id == UUID(first["conversation_id"]), BabyMessage.role == "user"))
            row.content = {**row.content, CHILD_SCOPE_KEY: sibling}
            await db.commit()
    stub.replies = [answered("Juniper napped.")]
    request_id = str(uuid4())
    await baby_api.client.post("/api/v1/baby/chat", headers=h, json={
        "request_id": request_id, "message": "What else did she do?", "scope": "all", "child_id": juniper,
        "ask_v2": True, "conversation_id": first["conversation_id"]})
    async with baby_api.sessions() as db:
        follow_up = await db.get(BabyMessage, UUID(request_id))
        assert follow_up.content.get("focus_date") == (DAY if about == "her" else None)


async def follow_up_day(baby_api, h, stub, conversation_id):  # noqa: F811
    """The day kept on a follow-up that names neither a child nor a day."""
    stub.replies = [answered("Juniper napped.")]
    request_id = str(uuid4())
    await baby_api.client.post("/api/v1/baby/chat", headers=h, json={
        "request_id": request_id, "message": "What else did she do?", "scope": "all",
        "ask_v2": True, "conversation_id": conversation_id})
    async with baby_api.sessions() as db:
        return (await db.get(BabyMessage, UUID(request_id))).content.get("focus_date")


async def remove_child(baby_api, h, child_id):
    deleted = await baby_api.client.delete(f"/api/v1/baby/children/{child_id}?revision=1", headers=h)
    assert deleted.status_code == 204, deleted.text


@pytest.mark.parametrize("replaced", [False, True])
async def test_the_day_of_an_only_child_never_passes_to_the_next_one(baby_api, home, stub, replaced):  # noqa: F811
    h, (juniper, sibling) = home
    await remove_child(baby_api, h, sibling)
    first = await chat(baby_api, h, URGENT, ask_v2=True, focus_date=DAY)
    assert_urgent(first)
    if replaced:
        await remove_child(baby_api, h, juniper)
        child = {"id": str(uuid4()), "name": "Another"}
        assert (await baby_api.client.post("/api/v1/baby/children", headers=h, json=child)).status_code == 200
    assert await follow_up_day(baby_api, h, stub, first["conversation_id"]) == (None if replaced else DAY)


async def test_the_day_of_a_which_child_reply_is_not_given_to_the_child_who_is_left(baby_api, home, stub):  # noqa: F811
    h, (_, sibling) = home
    first = await chat(baby_api, h, "Overview", ask_v2=True, focus_date=DAY)
    assert first["message"].startswith("Which child is this about?")
    await remove_child(baby_api, h, sibling)
    assert await follow_up_day(baby_api, h, stub, first["conversation_id"]) is None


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


async def test_a_refused_chat_never_hands_its_stale_child_to_a_new_one(baby_api, family, mine):
    h, _ = mine
    child = {"id": str(uuid4()), "name": "Family child"}
    assert (await baby_api.client.post("/api/v1/baby/children", headers=records.headers(family), json=child)).status_code == 200
    first = await chat(baby_api, h, "Overview", child_id=child["id"])
    # The other parent deletes the child. Her own chat still names it.
    deleted = await baby_api.client.delete(f"/api/v1/baby/children/{child['id']}?revision=1",
                                           headers=records.headers(family, "other"))
    assert deleted.status_code == 204
    reply = await chat(baby_api, h, URGENT, conversation_id=first["conversation_id"], child_id=child["id"], scope="journal")
    assert_urgent(reply)
    assert reply["conversation_id"] is None
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyConversation)) == 1


async def test_a_new_chat_keeps_only_a_record_its_scope_can_read(baby_api, mine):
    h, (juniper, _) = mine
    diaper = await record(baby_api, h, "diaper", child_id=juniper, data={"type": "wet"})
    reply = await chat(baby_api, h, URGENT, child_id=juniper, record_id=diaper, scope="journal")
    assert_urgent(reply)
    assert reply["conversation_id"] is None
    reply = await chat(baby_api, h, URGENT, child_id=juniper, record_id=diaper, scope="care")
    assert reply["conversation_id"] is not None


async def test_with_no_child_chosen_a_family_journal_is_not_general(baby_api, family, mine):
    h, _ = mine
    journal = shared.payload("journal")
    assert (await baby_api.client.post("/api/v1/baby/records", headers=records.headers(family), json=journal)).status_code == 200
    reply = await chat(baby_api, h, URGENT, record_id=journal["id"])
    assert_urgent(reply)
    assert reply["conversation_id"] is None
