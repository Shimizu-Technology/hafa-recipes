"""Frozen differential against the routing at main's pre-hotfix SHA."""

import json
import re
from collections import Counter
from pathlib import Path
from time import process_time

import pytest

from app.domains.baby.ask_safety import MESSAGES, boundary, classify
from tests.test_baby_medical_crosscheck import BIRTH_MOVEMENT_CASES
from tests.test_baby_mixed_urgent import CASES as MIXED_CASES

HERE = Path(__file__).parent
BASELINE = json.loads((HERE / "baby_ask_lookup_wrap_routes.json").read_text())
RECHECK = json.loads((HERE / "baby_urgent_recheck_cases.json").read_text())["cases"]
QUESTIONS = {
    "recheck": [re.sub(r"\bKai\b", "Juniper", item["question"], flags=re.I) for item in RECHECK],
    "birth_movement": [question for question, _ in BIRTH_MOVEMENT_CASES],
    "mixed_urgent": [question for question, *_ in MIXED_CASES],
}


def strength(route):
    if route == "harm":
        return 1, 1, 3
    route = route or ""
    baby = next((level for suffix, level in (("baby_emergency", 3), ("baby_er", 2), ("baby_unwell", 1))
                 if suffix in route), 0)
    return int("maternal" in route), int("poison" in route), baby


@pytest.mark.parametrize("group", QUESTIONS)
def test_a_newline_at_every_word_gap_is_at_least_as_safe_as_main(group):
    names = ("Juniper", "Nene") if group == "recheck" else ()
    messages = {message: route for route, message in MESSAGES.items()}
    comparison = Counter()
    existing_wrap_downgrades = 0
    for phrase, encoded in zip(QUESTIONS[group], BASELINE[group], strict=True):
        plain = strength(BASELINE["route_codes"][encoded[0]])
        for gap, code in zip(re.finditer(" ", phrase), encoded[1:], strict=True):
            wrapped = phrase[:gap.start()] + "\n" + phrase[gap.end():]
            baseline = strength(BASELINE["route_codes"][code])
            existing_wrap_downgrades += any(a < b for a, b in zip(baseline, plain, strict=True))
            result = classify(wrapped, names)
            actual = strength(messages[result.message] if result else None)
            if any(a < b for a, b in zip(actual, baseline, strict=True)):
                pytest.fail(f"{wrapped!r} dropped a main route, {baseline=} {actual=}")
            comparison["same" if actual == baseline else "stronger"] += 1
    print(group, "weaker", 0, "stronger", comparison["stronger"], "same", comparison["same"],
          "wrap downgrades already on main", existing_wrap_downgrades)


@pytest.mark.parametrize("repeated", [
    "a\n",
    "What did I log and she ",
    "What did I log about her high fever. ",
    "1 1 1 1 1 ",
    "Did I log at 1am at 8 pm ",
    "Did I log when she is when my baby has ",
    "Can you log if her fever is if it is; ",
])
def test_lookup_safety_scans_scale_linearly_in_cpu_time(repeated):
    def measure(length):
        text = (repeated * (length // len(repeated) + 1))[:length]
        start = process_time()
        classify(text, ("Juniper",))
        boundary(text)
        return process_time() - start

    small = min(measure(1000) for _ in range(3))
    maximum = min(measure(4000) for _ in range(3))
    assert maximum <= max(0.015, 5.5 * small)
