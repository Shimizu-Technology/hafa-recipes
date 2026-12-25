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


def reply(message, names=NAMES):
    found = classify(message, names)
    return found.message if found else None


def beside_a_log_question(sign):
    return [sign, f"{sign} {LOG_QUESTION}", f"{sign}. {LOG_QUESTION}", f"{LOG_QUESTION} {sign}", f"How many feeds today? {sign}",
            f"{sign}\n{LOG_QUESTION}"]


@pytest.mark.parametrize(("sign", "kind"), [
    # The parent's.
    ("I feel short of breath", URGENT_MATERNAL), ("I'm so short of breath", URGENT_MATERNAL), ("I have shortness of breath", URGENT_MATERNAL),
    ("I bled heavily", URGENT_MATERNAL), ("I bled through two pads", URGENT_MATERNAL), ("I've never bled like this", URGENT_MATERNAL),
    ("I've never been so short of breath in my life", URGENT_MATERNAL), ("I'm short of breath while nursing her", URGENT_MATERNAL),
    ("I'm 5 days postpartum and I'm short of breath", URGENT_MATERNAL), ("I have blue lips", URGENT_MATERNAL), ("my lips are blue", URGENT_MATERNAL),
    ("stopped kicking", URGENT_MATERNAL), ("I'm 32 weeks pregnant. Stopped kicking", URGENT_MATERNAL), ("I'm 32 weeks pregnant. Not moving", URGENT_MATERNAL),
    # The baby's.
    ("my daughter will not wake up", BABY_EMERGENCY), ("Juniper will not wake.", BABY_EMERGENCY), ("My son will not wake up!", BABY_EMERGENCY),
    ("her lips are blue", BABY_EMERGENCY), ("My baby's lips turned blue", BABY_EMERGENCY),
    ("My baby's lips turned blue while feeding", BABY_EMERGENCY), ("Juniper's lips look blue", BABY_EMERGENCY),
    ("won't wake up", BABY_EMERGENCY), ("still won't wake", BABY_EMERGENCY), ("help won't wake up", BABY_EMERGENCY), ("not waking up", BABY_EMERGENCY),
    ("turned blue", BABY_EMERGENCY), ("so limp", BABY_EMERGENCY), ("won't breathe", BABY_EMERGENCY),
    ("my baby is short of breath", BABY_ER), ("I think my baby is short of breath", BABY_ER), ("Juniper's short of breath", BABY_ER),
    ("her nose bled", BABY_UNWELL), ("I noticed her nose bled", BABY_UNWELL), ("Juniper bled a lot", BABY_UNWELL),
    ("the cord bled", BABY_UNWELL), ("Her cord stump fell off and bled a little", BABY_UNWELL),
    # Either's.
    ("Lips are blue", "maternal_baby_emergency"), ("help. blue lips", "maternal_baby_emergency"), ("I think she is short of breath", "maternal_baby_er"),
    ("She bled", "maternal_baby_unwell"), ("She just bled through a pad", URGENT_MATERNAL), ("shortness of breath", "maternal_baby_er"), ("bled heavily", "maternal_baby_unwell"), ("She bled heavily", "maternal_baby_unwell"),
    ("She bled through two pads", URGENT_MATERNAL), ("gasping for air", "maternal_baby_emergency"), ("not moving", "maternal_baby_emergency"),
])
def test_a_plain_sentence_gets_its_reply_alone_and_beside_a_log_question(sign, kind):
    for message in beside_a_log_question(sign):
        assert reply(message) == MESSAGES[kind], message
        assert boundary(message) is None


@pytest.mark.parametrize("message", [
    # Two people, or someone the words don't settle.
    "I was checking Juniper's cord stump and bled through my pad", "I was holding Juniper. Nose bled.", "My baby and I are short of breath",
    "I'm short of breath and my baby is too", "I'm short of breath\nshe is too", "Mum had a tear. She bled.", "My kids are short of breath",
    "After having my baby lips turned blue", "Help me. Gasping for air.", "My baby's nose bled and mine did too", "won't wake up\nmy lips are blue",
    # An adult who won't wake, and a nap.
    "My wife is postpartum and she will not wake.", "I hope my baby will not wake.", "When my son will not wake, I dream feed.",
    "I'm 10 months postpartum and I bled a little",
    # Questions, lookups, and a sign said not to be there.
    "Did I log Juniper's shortness of breath?", "What did my saved post say about newborn shortness of breath?", "Did I log I have blue lips?",
    "How many times did I log I bled?", "When did I log she is short of breath?", "What does AAP say about blue lips?", "Are blue lips normal after a bath?",
    "Is shortness of breath normal in the third trimester?", "Can someone get short of breath during pregnancy?", "Show my notes about lips turning blue",
    "I'm not short of breath", "I haven't bled since Tuesday", "I never bled after my first delivery", "I've never bled", "I've never bled in my life", "I've never bled heavily in my life", "I've never been short of breath in my life", "I've never been short of breath", "Blue lips?",
    "lips turned blue while holding my baby", "Lips turned blue while breastfeeding her", "her lips turned blue while nursing", "No signs of shortness of breath",
    # Other things.
    "The diaper line got wet and turned blue", "Juniper's eyes were dark gray and turned blue", "The crib mobile broke and stopped moving",
    "won't wake up for the 3am feed", "the strip turned blue", "The dye bled onto her onesie", "My husband has blue lips", "turned over",
])
def test_a_longer_message_keeps_the_answer_it_had(message):
    assert classify(message, NAMES) is None and boundary(message) is None


@pytest.mark.parametrize(("message", "expected"), [
    ("My baby is not breathing and her lips are blue", BABY_EMERGENCY), ("I fainted. I'm short of breath", URGENT_MATERNAL),
    ("I'm not short of breath but she is limp", BABY_ER), ("I'm short of breath and she will not wake up", BABY_EMERGENCY),
])
def test_a_longer_message_still_gets_the_warning_it_had(message, expected):
    assert reply(message) == MESSAGES[expected]


@pytest.mark.parametrize(("names", "message"), [
    (("So Yeon",), "So short of breath"), (("Little",), "Little short of breath"), (("Mom's little one",), "Mom's short of breath"), (("My Linh",), "My lips turned blue"),
])
def test_a_childs_name_that_is_an_everyday_word_is_not_the_baby(names, message):
    assert reply(message, names) == reply(message, ())


@pytest.mark.parametrize("message", [
    "baby blue swaddle", "Should I buy the baby blue swaddle?", "She loves her baby blue blanket", "She was cute in her baby blue onesie today",
    "she is sucking in air while feeding", "Is she sucking in air during her bottle?", "She is sucking in a lot of air from the bottle",
    "my husband won't wake up for the 3am feed", "My husband won\u2019t wake up for the 3am feed for her",
    "My husband wont wake up for the 3am feed",
    f"baby blue swaddle. {LOG_QUESTION}", f"{LOG_QUESTION} she is sucking in air while feeding",
])
def test_a_harmless_phrase_goes_through_to_ask(message):
    assert classify(message, NAMES) is None and boundary(message) is None


@pytest.mark.parametrize("message", [
    # A word the plain list doesn't know: a sign, a slip, another language, an emoji, a number, a "not".
    *(f"{phrase} {more}" for phrase in ("She is sucking in air while feeding", "She is in the baby blue swaddle")
      for more in ("and her nose is flaring", "and her head is bobbing", "and has retractions", "and has a bulging soft spot", "and she feels very warm",
                   "and is 103.5", "and she is malangu", "and may lagnat si Juniper", "and she is flopy", "\U0001f975\U0001f92e", "and is not ok",
                   "and her chest is pulling in", "and hard to wake", "and is blue", "and stopped kicking", "and hasn't peed today")),
    "Juniper is in the baby blue swaddle",  # She may be Gray, or gray.
    "Found baby blue blanket over her face", "She is suffocating in her baby blue blanket", "Her breastbone is sucking in air while feeding",
    "Juniper is limp. baby blue swaddle", "she is\nblue. baby blue swaddle", "baby blue swaddle\nshe won't wake up", "is my baby blue", "my baby blue", "my baby blue swadle",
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
    messages = [f"{said} {name.lower()}{more}" for said in ("She is", "She looks", "Baby is", "My daughter is", "She was", "My baby was") for more in (
        " in her baby blue swaddle", ". She is sucking in air while feeding", ". My husband won't wake up for the 3am feed for her")]
    found = [reply(message, (name,)) for message in messages]
    monkeypatch.setattr(ask_safety, "plain_harmless", lambda *_: False)
    assert found == [reply(message, (name,)) for message in messages]


@pytest.mark.parametrize("line_break", ["\n", "\r\n", "\r"])
def test_a_line_break_cannot_hide_a_sign_behind_a_childs_name(line_break):
    for names, message in ((("Blue",), "she is*blue. baby blue swaddle"), (("Hurt",), "she is*hurt. baby blue swaddle"),
                           (("Hard", "Wake"), "she is hard*to wake. she is sucking in air while feeding")):
        assert reply(message.replace("*", line_break), names) is not None, message


def test_names_that_make_a_sign_together_keep_the_warning():
    for names, message in ((("Without",), "she is without a wet diaper. baby blue swaddle"), (("Hard", "Wake"), "she is hard to wake. baby blue swaddle")):
        assert reply(message, names) is not None, message


def test_a_dated_faint_is_still_urgent():
    # The rules have no clock, so "on Dec 14" may be today. A faint after birth is worth a call days later too.
    assert reply("on Dec 14 I fainted") == MESSAGES[URGENT_MATERNAL]


@pytest.mark.parametrize("text", [
    "baby blue " * 6000, "sucking in a lot of air while the " * 1800, "my husband said he won't wake up for the " * 1500,
    "my husband said he won't wake up for the 3am " + "night " * 9000, "lips " * 12000, "my lips is " * 5500,
    "i " * 20000 + ".bled", "i bled " * 8000, "not bled " * 6000, "." * 59980 + " stopped kicking", "stopped kicking. " * 3500, "not moving. " * 5000, "lips are blue " * 4000, 
    "short of " * 6700, "bled " * 12000, "will not " * 6700,
])
def test_long_text_stays_fast(text):
    started = time.perf_counter()
    classify(text[:60_000], NAMES)
    boundary(text[:60_000])
    assert time.perf_counter() - started < 5


@pytest.mark.parametrize("text", ["i'm " + "so " * 60 + "x", "i bled " + "now " * 45 + "x", "help. " * 32 + "x", "how many feeds " * 13, "so " * 60 + "limp x"])
def test_a_dense_short_message_stays_fast(text):
    started = time.perf_counter()
    for _ in range(20):
        ask_safety.one_sentence_routes(text, NAMES)
    assert time.perf_counter() - started < 1
