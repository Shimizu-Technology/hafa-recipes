"""Warnings the word rules missed, and three harmless phrases that spelled one. No database."""

import time

import pytest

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
    ("I bled heavily", URGENT_MATERNAL), ("I bled through two pads", URGENT_MATERNAL),
    ("my daughter will not wake up", BABY_EMERGENCY), ("Juniper will not wake.", BABY_EMERGENCY), ("My son will not wake up!", BABY_EMERGENCY),
    ("I'm scared. Lips are blue.", BABY_EMERGENCY), ("Lips are blue", BABY_EMERGENCY), ("help. blue lips", BABY_EMERGENCY),
    ("I'm short of breath while nursing her", URGENT_MATERNAL), ("I bled while nursing her", URGENT_MATERNAL),
    ("I noticed her nose bled", BABY_UNWELL), ("I think she is short of breath", BABY_ER), ("my baby is short of breath", BABY_ER), ("her nose bled", BABY_UNWELL),
])
def test_a_missed_warning_gets_its_reply_alone_and_beside_a_log_question(sign, kind):
    for message in beside_a_log_question(sign):
        assert reply(message) == MESSAGES[kind], message
        assert boundary(message) is None


@pytest.mark.parametrize("message", [
    # A parent beside the unowned lips, or a pregnancy, keeps both replies.
    "I'm scared lips are blue", "I have blue lips", "I'm 30 weeks pregnant. Lips are blue.",
    "I'm short of breath and she will not wake up", "I bled heavily. Juniper will not wake up",
])
def test_a_parent_and_a_baby_both_keep_their_reply(message):
    assert reply(message) == EMERGENCY_AND_PARENT


@pytest.mark.parametrize(("message", "expected"), [
    # Each sign is the nearest person's named before it.
    ("I bled heavily while she is short of breath", "maternal_baby_er"), ("she's short of breath and I bled", "maternal_baby_er"),
    ("I was holding my baby when I felt short of breath", URGENT_MATERNAL), ("I think I'm short of breath", URGENT_MATERNAL),
    ("I'm noticing shortness of breath in her", BABY_ER), ("I've noticed shortness of breath in her", BABY_ER),
    ("I noticed shortness of breath in her", BABY_ER), ("the cord bled", BABY_UNWELL),
    # Not settled by the words: both.
    ("shortness of breath while nursing her", "maternal_baby_er"), ("I'm scared about shortness of breath in her", "maternal_baby_er"),
    ("I was feeding her and bled", "maternal_baby_unwell"),
    # Before birth, "not moving" is the maternity team's, unless a born baby is in the message too.
    ("I'm 32 weeks pregnant. Not moving", URGENT_MATERNAL), ("My newborn is asleep. I'm 32 weeks pregnant. not moving", "maternal_baby_emergency"),
    # Said not to be there, or asked of a source.
    (f"I am not short of breath. {LOG_QUESTION}", None), ("she never bled", None), ("I'm not short of breath but she is limp", BABY_ER),
    ("What does AAP say about newborn shortness of breath?", None),
])
def test_an_added_sign_belongs_to_who_the_words_say(message, expected):
    assert reply(message) == (MESSAGES[expected] if expected else None)


@pytest.mark.parametrize("sign", [
    "won't wake up", "wont wake up", "Will not wake up!", "still won't wake", "not waking up", "turned blue", "so limp", "limp", "gasping for air",
    "won't breathe", "help won't wake up",
])
def test_a_sign_with_no_one_named_is_an_emergency_when_it_is_the_whole_clause(sign):
    for message in [*beside_a_log_question(sign)[2:3], sign, f"She slept 5 hours. {sign}", f"sucking in air while feeding. {sign}",
                    f"baby blue swaddle. {sign}", f"My husband said he won't wake up for the 3am feed. {sign}"]:
        assert reply(message) == MESSAGES[BABY_EMERGENCY], message


def test_no_kicks_with_no_one_named_calls_the_maternity_team():
    for message in ("stopped kicking", "She slept well. stopped kicking", "not kicking at all"):
        assert reply(message) == MESSAGES[URGENT_MATERNAL], message
    for message in ("stopped moving", "baby blue swaddle. not moving", "baby blue swaddle. stopped kicking"):
        assert reply(message) == EMERGENCY_AND_PARENT, message


@pytest.mark.parametrize("message", [
    "What does AAP say about blue lips?", "Are blue lips normal after a bath?", "won't wake up for the 3am feed", "the strip turned blue", "Do babies wake up on their own?", "turned over", "How do I wake her up for a feed?",
])
def test_a_longer_clause_is_not_an_unnamed_sign(message):
    assert classify(message, NAMES) is None


@pytest.mark.parametrize("message", ["my lips are blue", "my own lips are blue", "my husband's swollen lips are blue", "My husband has blue lips", "my husband's lips are blue", "your lips look blue in the photo"])
def test_someone_elses_lips_are_not_the_babys(message):
    assert classify(message, NAMES) is None


@pytest.mark.parametrize("message", [
    "baby blue swaddle", "Should I buy the baby blue swaddle?", "Is the baby blue onesie too warm for tonight?", "She loves her baby blue blanket",
    "she is sucking in air while feeding", "Is she sucking in air during her bottle?", "He's sucking in a lot of air from the bottle",
    "sucking in air while nursing", "my husband said he will not wake up for the 3am feed", "My husband said he won't wake up for the 3am feed.",
    "my husband said he wont wake up for the 3am feed", "my wife said she won't wake up for the night feed", "my partner says they will not wake up for the 2am bottle",
    "My husband said he won't wake up for the 3am feed, how many feeds did she have today?",
    f"baby blue swaddle. {LOG_QUESTION}", f"{LOG_QUESTION} she is sucking in air while feeding",
])
def test_a_harmless_phrase_goes_through_to_ask(message):
    assert classify(message, NAMES) is None and boundary(message) is None


@pytest.mark.parametrize("message", [
    # Anything else that is a sign keeps it, whatever comes first.
    "baby blue swaddle. she is limp", "baby blue swaddle and she's not breathing", "she is not breathing in the baby blue swaddle",
    "Juniper is limp. baby blue swaddle", "baby blue swaddle\nshe won't wake up", "is my baby blue", "my baby blue", "baby blue lips",
    "my baby blue swadle", "baby is blue swaddle her?", "baby turned blue in her swaddle", "baby blue \U0001fa78",
    "she is sucking in air while feeding, chest pulling in", "she is sucking in air while feeding. hard to wake",
    "sucking in air from the bottle my daughter is blue", "she hasn't peed today. sucking in air while feeding", "Juniper stopped kicking, sucking in air from the bottle",
    "baby blue swaddle, I turned blue", "Her chest is sucking in air while feeding", "her little neck is sucking in air while feeding", "Her breastbone is sucking in air while feeding", "Her chest looks odd. She is sucking in air while feeding", "she is sucking in air while feeding and her ribs are pulling in", "she is sucking in air", "her ribs are sucking in",
    "she is sucking in at the ribs while feeding", "she is sucking in air while breathing", "sucking in air while feeding. she is gasping",
    "my husband said he won't wake up", "my husband said she won't wake up for the 3am feed", "my husband said he won't wake up for his feed",
    "he will not wake up for the 3am feed", "My husband said he won't wake up for the 3am feed. Grunting with every breath",
    "my husband said he won't wake up for the 3am feed and she's limp", "my husbnd said he wont wake up for the 3am feed",
    "my husband said\nhe won't wake up for the 3am feed", "my husband said he won't wake her for the 3am feed",
])
def test_a_sign_beside_or_inside_a_harmless_phrase_keeps_its_reply(message):
    assert classify(message, NAMES) is not None, message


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
