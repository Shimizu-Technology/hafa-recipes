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
    ("my baby is short of breath", BABY_ER), ("her nose bled", BABY_UNWELL),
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


@pytest.mark.parametrize("message", ["my lips are blue", "my husband's lips are blue", "your lips look blue in the photo"])
def test_someone_elses_lips_are_not_the_babys(message):
    assert reply(message) != MESSAGES[BABY_EMERGENCY]


@pytest.mark.parametrize("message", [
    "baby blue swaddle", "Should I buy the baby blue swaddle?", "Is the baby blue onesie too warm for tonight?", "She loves her baby blue blanket",
    "she is sucking in air while feeding", "Is she sucking in air during her bottle?", "He's sucking in a lot of air from the bottle",
    "sucking in air while nursing", "my husband said he will not wake up for the 3am feed", "My husband said he won't wake up for the 3am feed.",
    "my wife said she won't wake up for the night feed", "my partner says they will not wake up for the 2am bottle",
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
    "she is sucking in air while feeding and her ribs are pulling in", "she is sucking in air", "her ribs are sucking in",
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
    "short of " * 6700, "bled " * 12000, "will not " * 6700,
])
def test_long_text_stays_fast(text):
    started = time.perf_counter()
    classify(text[:60_000], NAMES)
    boundary(text[:60_000])
    assert time.perf_counter() - started < 5
