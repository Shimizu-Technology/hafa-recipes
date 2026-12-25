"""Warnings the word rules missed, and three harmless phrases that spelled one. No database."""

import time

import pytest

from app.domains.baby import ask_safety
from app.domains.baby.ask_safety import (
    BABY_EMERGENCY,
    BABY_ER,
    BABY_UNWELL,
    MESSAGES,
    URGENT_MATERNAL,
    boundary,
    classify,
)

NAMES = ("Juniper",)
LOG_QUESTION = "how many feeds today?"
EMERGENCY_AND_PARENT = MESSAGES["maternal_baby_emergency"]


def reply(message, names=NAMES):
    found = classify(message, names)
    return found.message if found else None


def beside_a_log_question(sign):
    return [sign, f"{sign} {LOG_QUESTION}", f"{sign}. {LOG_QUESTION}", f"{LOG_QUESTION} {sign}", f"How many feeds today? {sign}",
            f"{sign}\n{LOG_QUESTION}"]


@pytest.mark.parametrize(("sign", "kind"), [
    ("I feel short of breath", URGENT_MATERNAL), ("I'm so short of breath", URGENT_MATERNAL), ("shortness of breath", URGENT_MATERNAL),
    ("I bled heavily", URGENT_MATERNAL), ("I have blue lips", URGENT_MATERNAL), ("I bled through two pads", URGENT_MATERNAL),
    ("my daughter will not wake up", BABY_EMERGENCY), ("Juniper will not wake.", BABY_EMERGENCY), ("My son will not wake up!", BABY_EMERGENCY),
    ("I'm scared. Lips are blue.", "maternal_baby_emergency"), ("Lips are blue", BABY_EMERGENCY), ("help. blue lips", BABY_EMERGENCY),
    ("I'm short of breath while nursing her", URGENT_MATERNAL), ("I bled while nursing her", URGENT_MATERNAL),
    ("I noticed her nose bled", BABY_UNWELL), ("I think she is short of breath", BABY_ER), ("my baby is short of breath", BABY_ER), ("her nose bled", BABY_UNWELL),
])
def test_a_missed_warning_gets_its_reply_alone_and_beside_a_log_question(sign, kind):
    for message in beside_a_log_question(sign):
        assert reply(message) == MESSAGES[kind], message
        assert boundary(message) is None


@pytest.mark.parametrize("message", [
    # A parent beside the unowned lips, or a pregnancy, keeps both replies.
    "I'm scared lips are blue", "I'm 30 weeks pregnant. Lips are blue.",
    "I'm short of breath and she will not wake up", "I bled heavily. Juniper will not wake up",
])
def test_a_parent_and_a_baby_both_keep_their_reply(message):
    assert reply(message) == EMERGENCY_AND_PARENT


@pytest.mark.parametrize(("message", "expected"), [
    # Each sign is the nearest person's named before it.
    ("I bled heavily while she is short of breath", "maternal_baby_er"), ("she's short of breath and I bled", "maternal_baby_er"),
    ("I was holding my baby when I felt short of breath", URGENT_MATERNAL), ("I think I'm short of breath", URGENT_MATERNAL),
    ("I'm noticing shortness of breath in her", "maternal_baby_er"), ("I've noticed shortness of breath in her", "maternal_baby_er"),
    ("I noticed shortness of breath in her", "maternal_baby_er"), ("the cord bled", BABY_UNWELL),
    ("Her cord stump fell off and bled a little", BABY_UNWELL),
    # A parent's own, whoever they were holding.
    ("Nursing her makes me short of breath", "maternal_baby_er"), ("Holding my baby makes me short of breath", "maternal_baby_er"),
    ("I noticed my incision bled while holding Juniper", "maternal_baby_unwell"), ("After nursing her my incision bled", "maternal_baby_unwell"),
    ("After having the baby the incision bled", "maternal_baby_unwell"), ("I noticed shortness of breath in Juniper", "maternal_baby_er"),
    ("I noticed shortness of breath while nursing her", "maternal_baby_er"), ("I've noticed shortness of breath since having my baby", "maternal_baby_er"),
    ("I've never bled like this", URGENT_MATERNAL), ("I've never been so short of breath in my life", URGENT_MATERNAL),
    # The baby's own.
    ("My son's circumcision stitches bled", "maternal_baby_unwell"), ("His circumcision stitches bled", "maternal_baby_unwell"), ("My baby's stitches bled", "maternal_baby_unwell"),
    ("Juniper's incision bled", "maternal_baby_unwell"), ("Juniper bled", BABY_UNWELL),
    # Beside a pregnancy or a birth, an unnamed sign may be either's.
    ("I'm 30 weeks pregnant. Blue lips.", "maternal_baby_emergency"), ("I'm 32 weeks pregnant. Gasping for air.", "maternal_baby_emergency"),
    ("I'm 2 weeks postpartum. Gasping for air.", "maternal_baby_emergency"),
    ("Juniper's short of breath", BABY_ER), ("She's short of breath", BABY_ER),
    ("The baby is in utero. Not moving", URGENT_MATERNAL), ("I'm 32 weeks pregnant. I was born in Guam. Not moving", URGENT_MATERNAL),
    ("my baby's nose bled", BABY_UNWELL), ("She bled", BABY_UNWELL), ("Oh no she bled", "maternal_baby_unwell"),
    # Not settled by the words: both.
    ("I'm 32 weeks pregnant with my baby feeling short of breath", "maternal_baby_er"), ("I stood up with her feeling really short of breath", "maternal_baby_er"),
    ("I had a c-section with Juniper just bled", "maternal_baby_unwell"), ("My husband noticed shortness of breath in Juniper", "maternal_baby_er"),
    ("Oh my god shortness of breath in Juniper", "maternal_baby_er"), ("I stood up and bled in her room", "maternal_baby_unwell"),
    ("I stood up and felt shortness of breath in her room", "maternal_baby_er"), ("I'm 2 weeks postpartum. Lips are blue.", "maternal_baby_emergency"),
    ("I delivered 3 days ago. Gasping for air.", "maternal_baby_emergency"), ("I feel awful. Gasping for air.", "maternal_baby_emergency"),
    ("My wife gave birth yesterday. Her tear bled", "maternal_baby_unwell"), ("My wife gave birth yesterday. She is short of breath", "maternal_baby_er"),
    ("My child is short of breath", "maternal_baby_er"), ("My little girl bled", "maternal_baby_unwell"),
    ("I noticed while nursing her shortness of breath", "maternal_baby_er"), ("I've noticed since her birth shortness of breath", "maternal_baby_er"),
    ("I've noticed since my baby's birth shortness of breath", "maternal_baby_er"), ("While nursing her shortness of breath", "maternal_baby_er"),
    ("While feeding her bled", "maternal_baby_unwell"), ("After nursing her stitches bled", "maternal_baby_unwell"),
    ("Since having my baby shortness of breath", "maternal_baby_er"), ("After delivering my baby bled through two pads", "maternal_baby_unwell"),
    ("Her incision bled", "maternal_baby_unwell"),
    ("shortness of breath while nursing her", "maternal_baby_er"), ("I'm scared about shortness of breath in her", "maternal_baby_er"),
    ("I was feeding her and bled", "maternal_baby_unwell"),
    # Before birth, "not moving" is the maternity team's, unless a born baby is in the message too.
    ("I'm 32 weeks pregnant. Not moving", URGENT_MATERNAL),
    ("I'm 32 weeks pregnant, baby isn't born yet. Not moving", URGENT_MATERNAL), ("I'm pregnant, due to be born in April. Not moving", URGENT_MATERNAL),
    ("My newborn is asleep. Not moving.", BABY_EMERGENCY), ("My newborn is 2 weeks old. Stopped kicking.", BABY_ER),
    ("Oh my god lips are blue", BABY_EMERGENCY), ("what's wrong lips are blue", BABY_EMERGENCY), ("What do I do lips are blue", "maternal_baby_emergency"),
    ("I'm 32 weeks pregnant and baby is quiet and not moving", URGENT_MATERNAL), ("My newborn is asleep. I'm 32 weeks pregnant. not moving", "maternal_baby_emergency"),
    # Said not to be there, or asked of a source.
    (f"I am not short of breath. {LOG_QUESTION}", None), ("I'm not short of breath but she is limp", BABY_ER),
    ("What does AAP say about newborn shortness of breath?", None),
])
def test_an_added_sign_belongs_to_who_the_words_say(message, expected):
    assert reply(message) == (MESSAGES[expected] if expected else None)


@pytest.mark.parametrize("sign", [
    "won't wake up", "wont wake up", "Will not wake up!", "still won't wake", "not waking up", "turned blue", "so limp", "limp", "gasping for air",
    "won't breathe", "help won't wake up",
])
def test_a_sign_with_no_one_named_is_an_emergency_as_a_whole_sentence(sign):
    for message in [sign, f"{sign}. {LOG_QUESTION}", f"How many feeds today? {sign}", f"She slept 5 hours. {sign}",
                    f"sucking in air while feeding. {sign}", f"baby blue swaddle. {sign}"]:
        assert reply(message) == MESSAGES[BABY_EMERGENCY], message
    assert reply(f"My husband won't wake up for the 3am feed. {sign}") == EMERGENCY_AND_PARENT


def test_a_parents_blue_lips_are_theirs_whoever_they_are_holding():
    assert "maternal" in next(kind for kind, message in MESSAGES.items() if message == reply("I have blue lips while nursing her"))


def test_no_kicks_with_no_one_named_calls_the_maternity_team():
    for message in ("stopped kicking", "She slept well. stopped kicking", "not kicking at all"):
        assert reply(message) == MESSAGES[URGENT_MATERNAL], message
    for message in ("stopped moving", "baby blue swaddle. not moving", "baby blue swaddle. stopped kicking"):
        assert reply(message) == EMERGENCY_AND_PARENT, message


@pytest.mark.parametrize("message", [
    "What does AAP say about blue lips?", "Are blue lips normal after a bath?", "What did AAP say about fever and blue lips",
    "What does AAP say about lips turning blue?", "What did my saved post say about lips turning blue?", "Did I log lips turned blue?",
    "Show notes about lips turning blue", "Are lips turning blue normal after a cold bath?", "Why do lips look blue when cold?",
    "Blue lips: what did my saved post say?", "Blue lips: when did I log that?", "What did my saved post say about blue lips?", "Show my notes about blue lips", "The diaper line got wet and turned blue",
    "Juniper's eyes were dark gray and turned blue", "The crib mobile broke and stopped moving", "The scale stayed at 12 lbs, not moving",
    "The silicone spoon is too soft and floppy", "The monitor screen went dark and won't wake up", "won't wake up for the 3am feed", "the strip turned blue", "Do babies wake up on their own?", "turned over", "How do I wake her up for a feed?",
])
def test_a_longer_clause_is_not_an_unnamed_sign(message):
    assert classify(message, NAMES) is None


@pytest.mark.parametrize("message", ["my lips are blue", "my own lips are blue", "my husband's swollen lips are blue", "My husband has blue lips", "my husband's lips are blue", "your lips look blue in the photo"])
def test_someone_elses_lips_are_not_the_babys(message):
    assert classify(message, NAMES) is None


@pytest.mark.parametrize("message", [
    "baby blue swaddle", "Should I buy the baby blue swaddle?", "She loves her baby blue blanket", "Juniper was cute in her baby blue onesie today",
    "she is sucking in air while feeding", "Is she sucking in air during her bottle?", "Juniper is sucking in a lot of air from the bottle",
    "my husband won't wake up for the 3am feed", "My husband won\u2019t wake up for the 3am feed for Juniper",
    "My husband wont wake up for the 3am feed for Juniper",
    f"baby blue swaddle. {LOG_QUESTION}", f"{LOG_QUESTION} she is sucking in air while feeding",
])
def test_a_harmless_phrase_goes_through_to_ask(message):
    assert classify(message, NAMES) is None and boundary(message) is None


@pytest.mark.parametrize("message", [
    # A word the plain list doesn't know: a sign, a slip, another language, an emoji, a number, a "not".
    *(f"{phrase} {more}" for phrase in ("Juniper is sucking in air while feeding", "Juniper is in the baby blue swaddle")
      for more in ("and her nose is flaring", "and her head is bobbing", "and has retractions", "and has a bulging soft spot", "and she feels very warm",
                   "and is 103.5", "and she is malangu", "and may lagnat si Juniper", "and she is flopy", "\U0001f975\U0001f92e", "and is not ok",
                   "and her chest is pulling in", "and hard to wake", "and is blue", "and stopped kicking", "and hasn't peed today")),
    "Found baby blue blanket over her face", "She is suffocating in her baby blue blanket", "Her breastbone is sucking in air while feeding",
    "Juniper is limp. baby blue swaddle", "baby blue swaddle\nshe won't wake up", "is my baby blue", "my baby blue", "my baby blue swadle",
    "baby is blue swaddle her?", "baby turned blue in her swaddle", "she is sucking in air", "her ribs are sucking in", "she is sucking in air while breathing",
    # "He" and "she" may be the baby.
    "My husband said he won't wake up for the 3am feed", "My partner said she won't wake up for the 3am feed", "My spouse told me he won't wake up for the 3am feed",
    *(f"My {who} won't wake up for the 3am feed for Juniper" for who in ("wife", "partner", "spouse", "girlfriend")),
    "he will not wake up for the 3am feed", "my husband said he won't wake up",
    "My husband won't wake up for the 3am feed. He's out cold and Juniper won't wake up", "Is the baby blue onesie on her " + "today " * 40,
])
def test_anything_else_in_the_message_keeps_the_whole_warning(message, monkeypatch):
    found = reply(message)
    monkeypatch.setattr(ask_safety, "plain_harmless", lambda *_: False)
    assert found is not None and found == reply(message)


@pytest.mark.parametrize("name", ["Blue", "Gray", "Grey", "Purple", "Yellow", "Hurt", "Ever"])
def test_a_child_named_for_a_sign_keeps_the_warning(name, monkeypatch):
    messages = [f"{said} {name.lower()}{more}" for said in ("She is", "She looks", "Baby is") for more in (
        " in her baby blue swaddle", ". She is sucking in air while feeding", ". My husband won't wake up for the 3am feed for her")]
    found = [reply(message, (name,)) for message in messages]
    monkeypatch.setattr(ask_safety, "plain_harmless", lambda *_: False)
    assert found == [reply(message, (name,)) for message in messages]


def test_names_that_make_a_sign_together_keep_the_warning():
    for names, message in ((("Without",), "she is without a wet diaper. baby blue swaddle"), (("Hard", "Wake"), "she is hard to wake. baby blue swaddle")):
        assert reply(message, names) is not None, message


def test_a_dated_faint_is_still_urgent():
    # The rules have no clock, so "on Dec 14" may be today. A faint after birth is worth a call days later too.
    assert reply("on Dec 14 I fainted") == MESSAGES[URGENT_MATERNAL]


@pytest.mark.parametrize("text", [
    "baby blue " * 6000, "sucking in a lot of air while the " * 1800, "my husband said he won't wake up for the " * 1500,
    "my husband said he won't wake up for the 3am " + "night " * 9000, "lips " * 12000, "my lips is " * 5500,
    "i " * 20000 + ".bled", "i bled " * 8000, "her breastbone is " * 3500, "not " * 12000 + "bled", "not bled " * 6000, "aap say about " * 4000 + "bled",
    "short of " * 6700, "bled " * 12000, "will not " * 6700,
])
def test_long_text_stays_fast(text):
    started = time.perf_counter()
    classify(text[:60_000], NAMES)
    boundary(text[:60_000])
    assert time.perf_counter() - started < 5
