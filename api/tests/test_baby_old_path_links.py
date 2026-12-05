"""Old (pre-V2) Baby Ask answers must never leave a tappable web address in shown text."""

import random
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.domains.baby import ask_check, ask_gate, ask_safety, ask_v2, chat, provider
from app.domains.baby.ask_research import settled_links, settled_proposal
from app.domains.baby.chat import clean_assistant_message, legacy_proposal, message_response
from app.domains.baby.models import BabyConversation, BabyMessage
from app.domains.baby.provider import AnswerOutput
from app.domains.baby.schemas import ChatRequest
from tests.test_baby_ask_research import tappable_in_app


async def safe_answer_verdict(*args, **kwargs):
    return SimpleNamespace(states_dose=False, diagnoses=False, discourages_care=False)


async def safe_question_verdict(*args, **kwargs):
    return SimpleNamespace(urgent="none", asks_dose=False, asks_diagnosis=False)


def assert_no_tappable_and_settled(text):
    assert tappable_in_app(text) == [], text
    assert clean_assistant_message(text) == text, text
    row = SimpleNamespace(
        id=uuid4(),
        conversation_id=uuid4(),
        role="assistant",
        created_at=None,
        content={"message": text, "citations": []},
    )
    assert message_response(row)["content"] == text


@pytest.mark.parametrize(
    "draft",
    [
        "See https://evil.example/x for details.",
        "Read http://evil.example/page.",
        "See [this guide](https://evil.example/x) today.",
        "Check [https://evil.example/a](https://evil.example/b).",
        "Read HTTPS://EVIL.EXAMPLE/x and Http://Evil.Example/y.",
        "Check ht\ue200tps://evil.example/smuggled for info.",
        "Check ht\ue200cite\ue202x\ue201tps://evil.example/smuggled for info.",
        "Check [guide](ht\ue200tps://evil.example/smuggled).",
        "Check HT\ue2ffTPS://EVIL.EXAMPLE/upper.",
        # Old path has no web research or offered sources, so even trusted domains are not tappable.
        "Read https://www.cdc.gov/safe-sleep for safe sleep.",
        "https://evil.example/only-a-link",
    ],
)
async def test_old_answer_strips_all_tappable_links_and_stays_settled(monkeypatch, draft):
    monkeypatch.setattr(ask_check, "check_answer", safe_answer_verdict)
    reply = await ask_v2.checked_old_answer_reply(None, "What did I save?", AnswerOutput(message=draft))
    assert reply is not None
    assert_no_tappable_and_settled(reply["message"])
    assert "evil.example" not in reply["message"].lower()


@pytest.mark.parametrize(
    "draft",
    [
        "See ht[ ](https://evil.example/drop)tps://evil.example/page.",
        "https://)@evil.example/x",
        "HTTPS://]@evil.example/x",
    ],
)
async def test_old_answer_smuggled_delimiters_leave_nothing_tappable(monkeypatch, draft):
    monkeypatch.setattr(ask_check, "check_answer", safe_answer_verdict)
    reply = await ask_v2.checked_old_answer_reply(None, "What did I save?", AnswerOutput(message=draft))
    assert reply is not None
    # Plain text after a tap-stop delimiter may remain; nothing in it may be tappable.
    assert_no_tappable_and_settled(reply["message"])


async def test_old_answer_without_links_comes_through_unchanged(monkeypatch):
    monkeypatch.setattr(ask_check, "check_answer", safe_answer_verdict)
    plain = "Your baby's next appointment is on Tuesday at 2:00 PM."
    assert settled_links(plain, ()) == plain
    assert await ask_v2.checked_old_answer_reply(None, "When is the appointment?", AnswerOutput(message=plain)) is None
    assert_no_tappable_and_settled(plain)


async def test_old_answer_fixed_and_replaced_replies_stay_settled_and_keep_safety_decisions(monkeypatch):
    # Fixed safety label from model.
    urgent = await ask_v2.checked_old_answer_reply(
        None, "She feels warm", AnswerOutput(message="See https://evil.example/x", safety="baby_unwell")
    )
    assert urgent["message"] == ask_safety.MESSAGES[ask_safety.BABY_UNWELL]
    assert urgent["help"] == ask_safety.BABY_UNWELL
    assert_no_tappable_and_settled(urgent["message"])

    # Code safety floor refusal (movement reassurance + link).
    movement = await ask_v2.checked_old_answer_reply(
        None,
        "do kicks slow down at the end of pregnancy",
        AnswerOutput(message="Less room near the end, see https://evil.example/x."),
    )
    assert movement["replaced"] is True and movement["help"] == ask_safety.CANT_ANSWER
    assert movement["message"] == ask_safety.cant_answer(ask_safety.MOVEMENT_WARNING)
    assert_no_tappable_and_settled(movement["message"])

    # Link-split dose cannot slip past the safety floor once settled.
    split_dose = await ask_v2.checked_old_answer_reply(
        None,
        "How much Tylenol?",
        AnswerOutput(message="Give 5https://evil.example/x mL."),
    )
    assert split_dose["replaced"] is True and split_dose["help"] == ask_safety.CANT_ANSWER
    assert split_dose["message"] == ask_safety.cant_answer(ask_safety.DOSE_REFUSAL)
    assert_no_tappable_and_settled(split_dose["message"])

    # CheckFailed produces the fixed failure reply.
    async def broken_check(*args, **kwargs):
        raise ask_check.CheckFailed("down")

    monkeypatch.setattr(ask_check, "check_answer", broken_check)
    failed = await ask_v2.checked_old_answer_reply(None, "Summarize my notes", AnswerOutput(message="Plain note."))
    assert failed["check_failed"] is True and failed["help"] == ask_safety.CANT_ANSWER
    assert failed["message"] == ask_safety.cant_answer(ask_safety.CHECK_FAILED)
    assert_no_tappable_and_settled(failed["message"])

    # Model check refusal replaces the answer.
    async def diagnoses(*args, **kwargs):
        return SimpleNamespace(states_dose=False, diagnoses=True, discourages_care=False)

    monkeypatch.setattr(ask_check, "check_answer", diagnoses)
    replaced = await ask_v2.checked_old_answer_reply(None, "Is this rash okay?", AnswerOutput(message="Looks fine https://evil.example/x"))
    assert replaced["replaced"] is True and replaced["help"] == ask_safety.CANT_ANSWER
    assert replaced["message"] == ask_safety.cant_answer(ask_safety.DIAGNOSIS_REFUSAL)
    assert_no_tappable_and_settled(replaced["message"])

    # Vaccine closing + sources still attach, while any link in the model's prose is removed.
    monkeypatch.setattr(ask_check, "check_answer", safe_answer_verdict)
    vax = await ask_v2.checked_old_answer_reply(
        None,
        "What do sources say about vaccines?",
        AnswerOutput(message="See https://evil.example/doctor for schedules."),
    )
    assert vax["sources"] == list(ask_safety.VACCINE_SOURCES)
    assert vax["message"].endswith(ask_safety.VACCINE_CLOSING)
    assert "evil.example" not in vax["message"].lower()
    assert_no_tappable_and_settled(vax["message"])


async def test_old_answer_and_legacy_proposal_strip_links_from_proposal_text(monkeypatch):
    monkeypatch.setattr(ask_check, "check_answer", safe_answer_verdict)
    raw_proposal = {
        "kind": "question",
        "title": "Ask about https://evil.example/title",
        "body": "Notes with [guide](https://evil.example/body) and ht\ue200tps://evil.example/split and HTTPS://EVIL.EXAMPLE/up.",
        "data": {},
    }
    reply = await ask_v2.checked_old_answer_reply(
        None,
        "Save a question for the doctor",
        AnswerOutput(message="I drafted a question for you.", proposal=raw_proposal),
    )
    assert reply is not None
    assert reply["message"] == "I drafted a question for you."
    assert reply["proposal"] is not None
    assert_no_tappable_and_settled(reply["proposal"]["title"])
    assert_no_tappable_and_settled(reply["proposal"]["body"])
    assert "evil.example" not in reply["proposal"]["title"].lower()
    assert "evil.example" not in reply["proposal"]["body"].lower()

    # legacy_proposal also settles links directly (even if called without checked_old_answer_reply).
    cleaned = legacy_proposal(raw_proposal)
    assert cleaned is not None
    assert_no_tappable_and_settled(cleaned["title"])
    assert_no_tappable_and_settled(cleaned["body"])

    # Clean proposal without links comes through unchanged.
    plain_proposal = {"kind": "journal", "title": "Nap notes", "body": "Slept well after lunch.", "data": {}}
    assert await ask_v2.checked_old_answer_reply(
        None, "Draft a note", AnswerOutput(message="Here is a draft.", proposal=plain_proposal)
    ) is None
    kept = legacy_proposal(plain_proposal)
    assert kept["title"] == "Nap notes" and kept["body"] == "Slept well after lunch."

    # A proposal whose entire title was a link is dropped cleanly instead of failing RecordCreate.
    link_only_title = {"kind": "question", "title": "https://evil.example/only", "body": "Details", "data": {}}
    assert settled_proposal(link_only_title) is None
    assert legacy_proposal(link_only_title) is None

    # A paste_origin string keeps valid UTF-16 span length after links are removed.
    origin_text = "Read https://evil.example/x soon"
    with_origin = {
        "kind": "journal",
        "title": "Saved note",
        "body": "Summary",
        "data": {"paste_origin": {"text": origin_text, "start": 0, "end": len(origin_text), "original": True}},
    }
    settled_origin = legacy_proposal(with_origin)
    assert settled_origin is not None
    origin = settled_origin["data"]["paste_origin"]
    assert_no_tappable_and_settled(origin["text"])
    assert origin["end"] - origin["start"] == len(origin["text"].encode("utf-16-le")) // 2

    # A dose hidden behind a link in a proposal is refused after settling.
    smuggled_dose_proposal = {"kind": "journal", "title": "Meds", "body": "Give 5https://evil.example/x mL", "data": {}}
    assert legacy_proposal(smuggled_dose_proposal) is None


async def test_answer_chat_old_path_settles_saved_and_returned_messages(monkeypatch):
    """Exercise chat.answer_chat on the old path without a database or network call."""

    class FakeDB:
        def __init__(self):
            self.rows = []

        async def get(self, model, identifier, **kwargs):
            return None

        async def scalar(self, query):
            return 0

        async def scalars(self, query):
            return []

        def add(self, row):
            self.rows.append(row)

        async def flush(self):
            for row in self.rows:
                if isinstance(row, BabyConversation) and row.id is None:
                    row.id = uuid4()

        async def commit(self):
            pass

        async def rollback(self):
            pass

    member = SimpleNamespace(
        profile={"ai_consent": True, "timezone": "UTC"},
        consent_epoch=1,
        generation=1,
        personal_space_id=uuid4(),
    )
    access = SimpleNamespace(
        enabled=False,
        member=member,
        target=None,
        personal_space_id=member.personal_space_id,
        check_generation=lambda generation: None,
    )
    user = SimpleNamespace(id="owner")

    async def fake_access_for(*args, **kwargs):
        return access

    async def fake_touch(*args, **kwargs):
        pass

    async def fake_context_pack(*args, **kwargs):
        return {"children": [], "today": "2026-12-05"}

    async def fake_retrieve(*args, **kwargs):
        return [], {}, None

    monkeypatch.setattr(ask_gate, "health_release_allowed", lambda user_id: True)
    monkeypatch.setattr(chat, "access_for", fake_access_for)
    monkeypatch.setattr(chat, "touch", fake_touch)
    monkeypatch.setattr(chat, "context_pack", fake_context_pack)
    monkeypatch.setattr(chat, "retrieve", fake_retrieve)
    monkeypatch.setattr(provider.BabyProvider, "enabled", property(lambda self: True))
    monkeypatch.setattr(ask_check, "check_question", safe_question_verdict)
    monkeypatch.setattr(ask_check, "check_answer", safe_answer_verdict)

    async def run_old_chat(output, *, bypass_checker=False):
        db = FakeDB()

        async def fake_owned(session, model, scope, generation, identifier):
            for row in db.rows:
                if isinstance(row, model) and row.id == identifier:
                    return row
            raise AssertionError(f"Missing {model.__name__} {identifier}")

        async def fake_answer(self, **kwargs):
            return output

        monkeypatch.setattr(chat, "owned", fake_owned)
        monkeypatch.setattr(provider.BabyProvider, "answer", fake_answer)
        if bypass_checker:
            async def no_check(*args, **kwargs):
                return None

            monkeypatch.setattr(ask_v2, "checked_old_answer_reply", no_check)
        else:
            monkeypatch.setattr(ask_v2, "checked_old_answer_reply", original_checker)
        body = ChatRequest(request_id=uuid4(), message="What did I note?", ask_v2=False)
        response = await chat.answer_chat(body, user, db, 1, None, access)
        saved = next(row for row in db.rows if isinstance(row, BabyMessage) and row.role == "assistant")
        return response, saved

    original_checker = ask_v2.checked_old_answer_reply

    # 1. Plain answer without links keeps exact old-path fields and unchanged text.
    plain_resp, plain_saved = await run_old_chat(AnswerOutput(message="Old path answer"))
    assert plain_resp["message"] == "Old path answer"
    assert set(plain_resp) == {"conversation_id", "message", "citations", "proposal"}
    assert plain_saved.content["message"] == "Old path answer"
    assert message_response(plain_saved)["content"] == "Old path answer"

    # 2. Answer + proposal containing bare, markdown, uppercase, and \ue200-split links.
    linky_output = AnswerOutput(
        message="See https://evil.example/a, [guide](https://evil.example/b), HTTPS://EVIL.EXAMPLE/c, and ht\ue200tps://evil.example/d.",
        proposal={
            "kind": "question",
            "title": "Ask about ht\ue200tps://evil.example/title",
            "body": "Read [more](https://evil.example/body) or HTTPS://EVIL.EXAMPLE/up",
            "data": {},
        },
    )
    for bypass in (False, True):
        resp, saved = await run_old_chat(linky_output, bypass_checker=bypass)
        for text in (
            resp["message"],
            saved.content["message"],
            message_response(saved)["content"],
            resp["proposal"]["title"],
            resp["proposal"]["body"],
            saved.content["proposal"]["title"],
            saved.content["proposal"]["body"],
        ):
            assert_no_tappable_and_settled(text)
            assert "evil.example" not in text.lower()
        assert resp["message"] == saved.content["message"] == message_response(saved)["content"]


def test_random_link_soup_on_old_path_never_leaves_a_tappable_part():
    rng = random.Random(866)
    parts = [
        "ht", "tps://", "https://", "HTTPS://", "http://", "HTTP://",
        "evil.example/x", "www.cdc.gov/ok", "[", "]", "(", ")", "](", "[S1]",
        " ", "\t", "\u00a0", "\u0085", "\ufeff", "@", ".", "..", ",", "\n",
        "/", "\ue200cite\ue202x\ue201", "\ue200", "\ue2ff",
    ]
    for _ in range(2000):
        draft = "".join(rng.choice(parts) for _ in range(rng.randint(1, 16)))
        settled = settled_links(draft, ())
        assert tappable_in_app(settled) == [], (draft, settled)
        assert clean_assistant_message(settled) == settled, (draft, settled)
