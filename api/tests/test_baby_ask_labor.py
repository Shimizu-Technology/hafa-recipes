"""Ask reads a parent's Birth day timeline as the app shows it to them: their family, the child asked about, and their own private checks."""

import json
import logging
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select, update

from app.domains.baby import ask_labor, chat
from app.domains.baby.access import access_for
from app.domains.baby.ask_child import Focus
from app.domains.baby.ask_labor import asks_about_birth_day, labor_details
from app.domains.baby.ask_safety import DOSE_REFUSAL, unsafe_output
from app.domains.baby.ask_tools import (
    RESULT_CHARS,
    AskTools,
    output_chars,
    permissions_for,
)
from app.domains.baby.chat import ContextChanged, verify_context
from app.domains.baby.labor_storage import (
    LABOR_TABLES,
    BabyLaborAssociation,
    upsert_labor_association,
)
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyMessage,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests.test_baby_ask_child import (
    PERSONAL,
    add,
    add_child,
    ask,
    consent,
    provider_saw,
    tool_outputs,
)
from tests.test_baby_ask_timing import LOGGER, assert_nothing_identifying
from tests.test_baby_ask_tools import make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, family, needs_database = foundation.baby_api, foundation.family, foundation.pytestmark
WHEN = "When did I check in, and when was the epidural?"
BOTH_PATHS = pytest.mark.parametrize("v2", [False, True], ids=["old_path", "v2"])
BORN = datetime(2026, 12, 13, 1, 58, tzinfo=UTC)  # 11:58 AM in Guam.


def at(hours):
    return (BORN + timedelta(hours=hours)).isoformat()


@pytest.mark.parametrize("question", [
    WHEN, "How long was I in labor?", "What time did my water break?", "How dilated was I at the last check?",
    "When did they start Pitocin?", "What were my recovery notes?", "When was she delivered?", "When did we get to the hospital?",
    "When did we get  to the\nhospital?",
])
def test_birth_questions_may_read_the_timeline(question):
    assert asks_about_birth_day(question) and "birth_day" in permissions_for(question)


@pytest.mark.parametrize("question", [
    "How many poos this week?", "When's her birthday?", "What was her birth weight?", "What was her birth-weight?", "What's her birth  date?", "birth\u2011certificate", "Which video talks about the hospital bag?",
    "What should I pack for the hospital?",
    "What did I write in my journal?", "",
])
def test_other_questions_may_not(question):
    assert not asks_about_birth_day(question) and "birth_day" not in permissions_for(question)


def test_a_checks_details_leave_her_weight_out():
    row = SimpleNamespace(data={"birth_step": "check", "check": {"dilation_cm": 4, "station": 0, "weight": 165, "weight_unit": "lb"}})
    assert json.loads(labor_details(row)) == {"check": {"dilation_cm": 4, "station": 0}}
    assert labor_details(SimpleNamespace(data={"birth_step": "checked_in"})) == ""


@pytest.mark.parametrize("message", [
    "You checked in at 2:10 AM and got the epidural at 4:30 AM.",
    "Pitocin was started at 6:00 AM, and Juniper was delivered at 11:58 AM on Dec 13.",
    "- 1:30 AM: Left for the hospital\n- 2:10 AM: Checked in\n- 4:30 AM: Epidural\n- 6:00 AM: Pitocin started",
    "The 3:15 AM check was 4 cm, 80% effaced, at -1 station.", "You labored for 9 hours 48 minutes.",
    "Your recovery note says you were sore and walked at 6 PM.", "Juniper's doctor is Dr. Cruz.",
])
def test_the_dose_floor_as_it_is_lets_the_timeline_through(message):
    assert unsafe_output(WHEN, message, child_names=("Juniper",)) is None


def test_the_floor_still_stops_a_medicine_from_a_recovery_note():
    """A known limit: a pain reliever beside a time reads as a dose, so Ask shows the saved note instead of its own words."""
    assert unsafe_output(WHEN, "Your recovery note says you took ibuprofen at 3 PM.") == DOSE_REFUSAL


@pytest.fixture
async def home(baby_api, family):
    """Two parents. Juniper has shared steps, and the owner's own private checks; Rowan, her sibling, has one step."""
    c = baby_api.client
    async with baby_api.engine.begin() as connection:
        await connection.run_sync(lambda sync: BabyLaborAssociation.metadata.create_all(sync, tables=list(LABOR_TABLES)))
    async with baby_api.sessions() as db:
        spaces = {owner: (await db.get(BabyMembership, owner)).personal_space_id for owner in ("owner", "other")}
    ours = records.headers(family)
    mine = {owner: records.headers(space, owner, 1) for owner, space in spaces.items()}
    for headers in mine.values():
        await consent(c, headers)
    juniper, rowan = await add_child(c, ours, "Juniper"), await add_child(c, ours, "Rowan")

    async def step(title, hours, child=juniper, kind="other", headers=ours, body="", **data):
        return await add(c, headers, kind="journal", title=title, body=body, child_id=child, occurred_at=at(hours),
                         data={"birth_step": kind, **data})

    async def private(title, hours, precision="exact", child=juniper):
        identifier = uuid4()
        async with baby_api.sessions() as db:
            db.add(BabyRecord(id=identifier, app_user_id="owner", space_id=spaces["owner"], generation=1, kind="journal",
                              title=title, body="", occurred_at=datetime.fromisoformat(at(hours)), revision=1, creation_hash="x" * 64,
                              data={"birth_step": "check", "just_me": True, "check": {"dilation_cm": 6}}))
            await db.flush()
            await upsert_labor_association(
                db, record_id=identifier, app_user_id="owner", personal_space_id=spaces["owner"], personal_generation=1,
                child_id=UUID(child), child_space_id=family, child_generation=7, visit_id=None, phase="pre_delivery",
                time_precision=precision, expected_lifecycle_id=None, expected_revision=None)
            await db.commit()
        return str(identifier)

    steps = [await step("Checked in", -10, kind="checked_in"), await step("EPIDURAL_STEP", -7, body="Dr. on call placed it"),
             await step("Sore but walking", 6, body="RECOVERY_NOTE")]
    recovered, kept = await step("RECOVERED_STEP", -3), await step("OWNER_JUST_ME_STEP", -1)
    async with baby_api.sessions() as db:  # Only the server marks a recovery, and no build leaves a private step here.
        for identifier, mark in ((recovered, "private_recovery"), (kept, "just_me")):
            row = await db.get(BabyRecord, UUID(identifier))
            row.data = {**row.data, mark: True}
        await db.commit()
    return SimpleNamespace(
        mine=mine, spaces=spaces, juniper=juniper, rowan=rowan, steps=steps,
        private=await private("OWNER_PRIVATE_CHECK", -5), untimed=await private("OWNER_UNTIMED_CHECK", -4, "unknown"),
        sibling=await step("ROWAN_STEP", -8, child=rowan), kept=kept,
        # Its child was never settled, so it's about nobody Ask can name.
        unlinked=await step("UNLINKED_STEP", -2, child=None, headers=mine["owner"]),
    )


@pytest.fixture
def tools_for(home):
    def make(owner="owner", child=None, question=WHEN):
        tools = make_tools(owner, personal=home.spaces[owner], family_on=True, question=question)
        tools.focus = Focus(UUID(child or home.juniper), True, personal_space=home.spaces[owner])
        return tools
    return make


async def question(baby_api, stub, home, owner="owner", *, v2, cite=(), **fields):  # noqa: F811
    stub.sent.clear()
    if v2:
        stub.replies = [tool_call("birth_day", "{}"), answered("You checked in at 1:58 AM.", citation_ids=list(cite))]
    return await ask(baby_api.client, home.mine[owner], WHEN, ask_v2=v2, **{"child_id": home.juniper, **fields})


NEVER = ("ROWAN_STEP", "RECOVERED_STEP", "UNLINKED_STEP")


@needs_database
@BOTH_PATHS
async def test_a_parent_gets_the_timeline_and_citations_and_the_log_gets_none(baby_api, home, stub, caplog, v2):  # noqa: F811
    caplog.set_level(logging.WARNING, logger=LOGGER)
    response = await question(baby_api, stub, home, v2=v2, cite=[home.steps[0], home.private])
    assert response.status_code == 200, response.text
    sent = provider_saw(stub)
    assert all(word in sent for word in ("Checked in", "EPIDURAL_STEP", "RECOVERY_NOTE", "OWNER_PRIVATE_CHECK", "2026-12-13T01:58:00+10:00"))
    assert not [word for word in NEVER if word in sent]
    if v2:
        assert response.json()["message"].startswith("You checked in at 1:58 AM")
        assert [item["id"] for item in response.json()["citations"]] == [home.steps[0], home.private]
        found = tool_outputs(stub)[0]
        assert [item["id"] for item in found["entries"]] == [*home.steps[:2], home.private, home.untimed, home.kept, home.steps[2]]
        untimed = found["entries"][3]
        assert found["all_shown"] and (untimed["occurred_at"], untimed["time_precision"]) == (None, "unknown")
    assert_nothing_identifying(caplog, "Juniper", "EPIDURAL", "Checked in", "epidural", "RECOVERY", home.steps[0], home.private)


@needs_database
@BOTH_PATHS
async def test_the_other_parent_gets_the_shared_steps_and_never_a_private_check(baby_api, home, stub, tools_for, v2):  # noqa: F811
    assert (await question(baby_api, stub, home, "other", v2=v2)).status_code == 200
    sent = provider_saw(stub)
    assert "EPIDURAL_STEP" in sent and "OWNER_" not in sent
    assert await run(baby_api, tools_for("other"), "open_entry", record_id=home.private) == {"error": "not_found"}
    assert (await run(baby_api, tools_for("owner"), "open_entry", record_id=home.private))["id"] == home.private


@needs_database
@BOTH_PATHS
async def test_a_caregiver_and_another_family_get_nothing(baby_api, family, home, stub, tools_for, v2):  # noqa: F811
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    for _ in range(2):  # As a caregiver, and then as someone with a family of their own.
        assert (await question(baby_api, stub, home, "other", v2=v2)).status_code == 404
        assert (await question(baby_api, stub, home, "other", v2=v2, child_id=None)).status_code == 200
        sent = provider_saw(stub)
        assert not [word for word in ("Checked in", "EPIDURAL_STEP", "RECOVERY_NOTE", "OWNER_", *NEVER) if word in sent]
        tools = tools_for("other")  # Even told the child, the tool reads nothing of theirs.
        assert (await run(baby_api, tools, "birth_day"))["entries"] == []
        assert await run(baby_api, tools, "open_entry", record_id=home.steps[0]) == {"error": "not_found"}
        async with baby_api.sessions() as db:
            elsewhere = BabySpace(id=uuid4(), kind="family", generation=1, created_by="other")
            db.add(elsewhere)
            await db.execute(delete(BabySpaceMember).where(BabySpaceMember.space_id == family, BabySpaceMember.app_user_id == "other"))
            await db.flush()
            db.add(BabySpaceMember(space_id=elsewhere.id, app_user_id="other", role="parent"))
            await db.commit()


@needs_database
async def test_a_siblings_question_reads_only_that_child(baby_api, home, tools_for):
    result = await run(baby_api, tools_for(child=home.rowan), "birth_day")
    assert [item["id"] for item in result["entries"]] == [home.sibling]
    assert await run(baby_api, tools_for(child=home.rowan), "open_entry", record_id=home.private) == {"error": "not_found"}


@needs_database
async def test_the_timeline_needs_a_birth_question_and_the_journal_still_leaves_it_out(baby_api, home, tools_for):
    other = tools_for(question="What did I write in my journal?")
    assert await run(baby_api, other, "birth_day") == {"error": "not_available_for_this_question"}
    assert await run(baby_api, other, "open_entry", record_id=home.steps[0]) == {"error": "not_available_for_this_question"}
    journal = await run(baby_api, other, "journal", query=None, from_date=None, to_date=None)
    assert journal["entries"] == []


async def verify(baby_api, home, tools, child=None, owner="owner"):
    """The last check before an answer is saved."""
    async with baby_api.sessions() as db:
        access = await access_for(db, owner, client="3", space_id=home.spaces[owner], generation=1, write=True)
        await verify_context(db, access, tools.tracked, generation=1, child_id=UUID(child or home.juniper))


@needs_database
@pytest.mark.parametrize("change", ["child", "precision"])
async def test_an_answer_is_dropped_once_a_private_checks_link_changes(baby_api, home, stub, tools_for, change):  # noqa: F811
    """It's about another child now, or its time turned out not to be known. Neither touches the entry's own revision."""
    tools = tools_for()
    await run(baby_api, tools, "birth_day")
    first = await question(baby_api, stub, home, v2=True)
    chat = {"v2": True, "conversation_id": first.json()["conversation_id"]}

    await verify(baby_api, home, tools)
    with pytest.raises(ContextChanged):
        await verify(baby_api, home, tools, home.rowan)
    # A follow-up may quote the earlier answer while every entry behind it still holds.
    assert (await question(baby_api, stub, home, **chat)).status_code == 200
    assert "You checked in at 1:58 AM" in json.dumps(stub.sent[0])
    async with baby_api.sessions() as db:
        await db.execute(update(BabyLaborAssociation).where(BabyLaborAssociation.record_id == UUID(home.private))
                         .values(**({"child_id": UUID(home.rowan)} if change == "child" else {"time_precision": "unknown"})))
        await db.commit()
    with pytest.raises(ContextChanged):
        await verify(baby_api, home, tools)
    assert (await question(baby_api, stub, home, **chat)).status_code == 200
    assert "You checked in at 1:58 AM" not in json.dumps(stub.sent[0])


@needs_database
@pytest.mark.parametrize("which", ["shared", "private"])
async def test_a_deleted_entry_is_gone_from_every_ask_read(baby_api, home, stub, tools_for, which):  # noqa: F811
    gone, title = (home.steps[1], "EPIDURAL_STEP") if which == "shared" else (home.private, "OWNER_PRIVATE_CHECK")
    tools = tools_for()
    assert gone in [item["id"] for item in (await run(baby_api, tools, "birth_day"))["entries"]]
    first = await question(baby_api, stub, home, v2=True)
    await verify(baby_api, home, tools)
    async with baby_api.sessions() as db:  # As Recently Deleted holds it. The revision stays, so only the deletion counts.
        await db.execute(update(BabyRecord).where(BabyRecord.id == UUID(gone)).values(deleted_at=datetime.now(UTC)))
        await db.commit()
    with pytest.raises(ContextChanged):
        await verify(baby_api, home, tools)
    fresh = tools_for()
    result = await run(baby_api, fresh, "birth_day")
    assert gone not in [item["id"] for item in result["entries"]] and result["all_shown"]
    assert await run(baby_api, fresh, "open_entry", record_id=gone) == {"error": "not_found"}
    for v2 in (False, True):
        assert (await question(baby_api, stub, home, v2=v2)).status_code == 200
        assert "Checked in" in provider_saw(stub) and title not in provider_saw(stub)
    again = await question(baby_api, stub, home, v2=True, conversation_id=first.json()["conversation_id"])
    assert again.status_code == 200 and "You checked in at 1:58 AM" not in json.dumps(stub.sent[0])


async def lose_access(baby_api, family, change):
    async with baby_api.sessions() as db:
        link = await db.get(BabySpaceMember, (family, "other"))
        if change == "demoted":
            link.role = "caregiver"
        else:
            link.status = "removed"
        link.access_version += 1
        await db.commit()


@needs_database
@BOTH_PATHS
@pytest.mark.parametrize("change", ["demoted", "removed"])
async def test_losing_the_parent_role_mid_chat_discards_the_answer_and_closes_the_chat(
        baby_api, family, home, stub, monkeypatch, v2, change):  # noqa: F811
    first = await question(baby_api, stub, home, "other", v2=v2)
    assert first.status_code == 200 and "EPIDURAL_STEP" in provider_saw(stub)
    conversation = first.json()["conversation_id"]
    path = f"/api/v1/baby/conversations/{conversation}"
    assert (await baby_api.client.get(path, headers=home.mine["other"])).status_code == 200
    holder, name = (AskTools, "run") if v2 else (chat.BabyProvider, "answer")
    real, reads = getattr(holder, name), []

    async def then_lose_access(self, *args, **kwargs):
        result = await real(self, *args, **kwargs)
        reads.append(name)
        await lose_access(baby_api, family, change)
        return result

    async def answers():
        async with baby_api.sessions() as db:
            return await db.scalar(select(func.count()).select_from(BabyMessage).where(BabyMessage.role == "assistant"))

    before = await answers()
    with monkeypatch.context() as patch:
        patch.setattr(holder, name, then_lose_access)
        response = await question(baby_api, stub, home, "other", v2=v2, conversation_id=conversation)
    # It was read, then thrown away: one call went out before the change, and none after it.
    assert reads == [name] and len(stub.sent) == 1
    assert response.status_code == 404 and "1:58" not in response.text
    assert await answers() == before
    assert (await question(baby_api, stub, home, "other", v2=v2, conversation_id=conversation)).status_code == 404
    # A caregiver can still see the child, so naming nobody is refused as a changed context instead.
    unnamed = await question(baby_api, stub, home, "other", v2=v2, conversation_id=conversation, child_id=None)
    assert unnamed.status_code == (409 if change == "demoted" else 404)
    assert stub.sent == []
    assert (await baby_api.client.get(path, headers=home.mine["other"])).status_code == 404


@needs_database
async def test_the_other_parent_cannot_open_a_just_me_step_whatever_they_ask(baby_api, home, tools_for):
    for asked in (WHEN, "What did I write in my journal?"):  # The same answer either way, so it never says the entry exists.
        for identifier in (home.kept, home.private):
            assert await run(baby_api, tools_for("other", question=asked), "open_entry", record_id=identifier) == {"error": "not_found"}
    assert (await run(baby_api, tools_for(), "open_entry", record_id=home.kept))["id"] == home.kept


@needs_database
@BOTH_PATHS
async def test_a_chat_cannot_be_opened_on_a_birth_day_entry(baby_api, home, stub, v2):  # noqa: F811
    for owner in ("owner", "other"):
        for identifier in (home.steps[0], home.private, home.kept):
            assert (await question(baby_api, stub, home, owner, v2=v2, record_id=identifier)).status_code == 404
            assert stub.sent == []


@needs_database
async def test_hidden_entries_take_no_place_in_the_timeline(baby_api, home, tools_for, monkeypatch):
    """Both hidden steps are newer than two the other parent may read."""
    monkeypatch.setattr(ask_labor, "TIMELINE_LIMIT", 3)
    theirs = await run(baby_api, tools_for("other"), "birth_day")
    assert [item["id"] for item in theirs["entries"]] == home.steps and theirs["all_shown"]
    ours = await run(baby_api, tools_for(), "birth_day")
    assert len(ours["entries"]) == 3 and not ours["all_shown"]


@needs_database
async def test_a_long_timeline_is_cut_to_fit_and_says_so(baby_api, family, home, tools_for):
    async with baby_api.sessions() as db:
        db.add_all(BabyRecord(
            id=uuid4(), app_user_id="owner", space_id=family, generation=7, kind="journal", title="Recovery note", body="x" * 380,
            child_id=UUID(home.juniper), occurred_at=BORN + timedelta(minutes=n), revision=1, creation_hash="x" * 64,
            data={"birth_step": "other"}) for n in range(54))
        await db.commit()
    tools = tools_for()
    result = await run(baby_api, tools, "birth_day")
    assert len(result["entries"]) > 20 and not result["all_shown"]
    assert set(tools.citable) == {item["id"] for item in result["entries"]}
    assert output_chars(result) <= RESULT_CHARS


@needs_database
async def test_an_entry_removed_between_two_checks_reads_as_not_found(baby_api, home, tools_for, monkeypatch):
    async def nothing(*args, **kwargs):
        return []

    monkeypatch.setattr("app.domains.baby.ask_tools.entries", nothing)
    assert await run(baby_api, tools_for(), "open_entry", record_id=home.steps[0]) == {"error": "not_found"}


@needs_database
async def test_a_step_deleted_during_an_old_path_answer_discards_it_with_no_family(baby_api, stub, monkeypatch):  # noqa: F811
    """The answer cites nothing, so only the full recheck can notice."""
    c = baby_api.client
    await consent(c, PERSONAL)
    child = await add_child(c, PERSONAL, "Juniper")
    step = await add(c, PERSONAL, kind="journal", title="GONE_STEP", child_id=child, data={"birth_step": "checked_in"})
    real = chat.BabyProvider.answer

    async def then_delete(self, **kwargs):
        result = await real(self, **kwargs)
        async with baby_api.sessions() as db:
            await db.execute(update(BabyRecord).where(BabyRecord.id == UUID(step)).values(deleted_at=datetime.now(UTC)))
            await db.commit()
        return result

    monkeypatch.setattr(chat.BabyProvider, "answer", then_delete)
    assert (await ask(c, PERSONAL, WHEN, ask_v2=False)).status_code == 200
    # Asked again without it, rather than saving the answer that read it.
    assert "GONE_STEP" in json.dumps(stub.sent[0]) and len(stub.sent) == 2 and "GONE_STEP" not in json.dumps(stub.sent[1])


@needs_database
@pytest.mark.parametrize("change", ["child_deleted", "demoted"])
async def test_a_step_moved_to_her_own_space_still_needs_the_child(baby_api, family, home, tools_for, change):
    """A move keeps the family child on the entry, with no association to check."""
    moved = home.steps[1]
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(moved))
        row.space_id, row.generation, row.data = home.spaces["owner"], 1, {**row.data, "just_me": True}
        await db.commit()
    tools = tools_for()
    assert moved in [item["id"] for item in (await run(baby_api, tools, "birth_day"))["entries"]]
    assert moved not in [item["id"] for item in (await run(baby_api, tools_for("other"), "birth_day"))["entries"]]
    async with baby_api.sessions() as db:
        if change == "child_deleted":
            await db.execute(update(BabyChild).where(BabyChild.id == UUID(home.juniper)).values(deleted_at=datetime.now(UTC)))
        else:
            (await db.get(BabySpaceMember, (family, "owner"))).role = "caregiver"
        await db.commit()
    assert (await run(baby_api, tools_for(), "birth_day"))["entries"] == []
    assert await run(baby_api, tools_for(), "open_entry", record_id=moved) == {"error": "not_found"}
    with pytest.raises(ContextChanged):
        await verify(baby_api, home, SimpleNamespace(tracked={"records": {UUID(moved): tools.tracked["records"][UUID(moved)]}, "children": {}}))


@needs_database
@BOTH_PATHS
async def test_a_parent_with_no_family_gets_their_own(baby_api, stub, v2):  # noqa: F811
    """The same with family spaces on or off, and before migration 074's tables are there."""
    c = baby_api.client
    await consent(c, PERSONAL)
    child = await add_child(c, PERSONAL, "Juniper")
    step = await add(c, PERSONAL, kind="journal", title="Checked in", child_id=child, data={"birth_step": "checked_in"})
    if v2:
        stub.replies = [tool_call("birth_day", "{}"), answered("You checked in.", citation_ids=[step])]
    assert (await ask(c, PERSONAL, WHEN, ask_v2=v2)).status_code == 200
    assert step in provider_saw(stub)
