"""Patterns that read client or web text stay linear on hostile input (#965 follow-up)."""

import random
import re
import time

import pytest

from app.routers.extract import _parse_time_to_minutes as extract_minutes
from app.routers.recipes import parse_time_to_minutes
from app.services.llm_client import LLMService
from app.services.website import WebsiteService

TIME_PARSERS = [parse_time_to_minutes, extract_minutes]


@pytest.mark.parametrize("parse", TIME_PARSERS, ids=["recipes", "extract"])
@pytest.mark.parametrize(
    "value, minutes",
    [
        ("30 minutes", 30), ("1 hour", 60), ("1h 30m", 90), ("2 hrs 5 mins", 125), ("45", 45),
        ("1 month", 1), ("about 15min", 15), ("  3HOURS ", 180), ("", None), ("soon", None),
    ],
)
def test_time_parsing_is_unchanged(parse, value, minutes):
    assert parse(value) == minutes


@pytest.mark.parametrize("parse", TIME_PARSERS, ids=["recipes", "extract"])
@pytest.mark.parametrize(
    "hostile",
    ["1" * 4_000 + "x", "1" + " " * 200_000 + "x", "1 " * 100_000, "9" * 100_000 + " "],
    ids=["digits", "digit-then-spaces", "digit-space-pairs", "digits-then-space"],
)
def test_time_parsing_is_linear_on_hostile_input(parse, hostile):
    started = time.perf_counter()
    try:
        parse(hostile)
    except ValueError:
        pass  # Python's int() digit limit; the time is what is under test.
    assert time.perf_counter() - started < 0.1


def _old_sanitize_trailing_space(text: str) -> str:
    return re.sub(r"[^\S\n]+$", "", text, flags=re.MULTILINE)


def test_sanitizer_matches_the_old_trailing_space_rule():
    pieces = ["a", " ", "  ", "\t", " ", " ", "\f", "\v", "\x1c", "\n", "\n\n", "x y", "-"]
    rng = random.Random(966)
    for _ in range(3000):
        text = "".join(rng.choices(pieces, k=rng.randint(0, 12)))
        expected = re.sub(r"\n{3,}", "\n\n", _old_sanitize_trailing_space(text)).strip()
        assert LLMService._sanitize_pasted_text(text) == expected, repr(text)


@pytest.mark.parametrize(
    "hostile",
    [" " * 200_000 + "x", "x" + " " * 200_000, "a \n" * 70_000, "\t" * 200_000 + "\n"],
    ids=["leading-spaces", "trailing-spaces", "spaced-lines", "tabs"],
)
def test_sanitizer_is_linear_on_hostile_pasted_text(hostile):
    started = time.perf_counter()
    LLMService._sanitize_pasted_text(hostile)
    assert time.perf_counter() - started < 0.1


def page(text: str) -> str:
    return f"<html><body><h1>Soup</h1><p>{text}</p></body></html>"


@pytest.mark.parametrize("serving", ["Serves 4", "serves: 6", "Yields   12", "Makes :  2 cups", "SERVES\n8"])
def test_servings_line_is_still_picked_up(serving):
    content = WebsiteService._extract_main_content(
        f"<html><body><h1>Soup</h1><ul class='ingredients'><li>1 cup rice</li></ul>"
        f"<ol class='steps'><li>{'Stir the pot well. ' * 20}</li></ol><p>{serving}</p></body></html>"
    )
    assert content is not None and f"SERVINGS: {serving}" in content


@pytest.mark.parametrize(
    "hostile",
    ["serves" + " " * 200_000, "makes" + " :" * 100_000, "yield " * 30_000 + "x"],
    ids=["spaces", "colon-runs", "word-runs"],
)
def test_servings_search_is_linear_on_untrusted_html(hostile):
    WebsiteService._extract_main_content(page("warm up"))  # Keep parser start-up out of the timing.
    html = page(hostile)
    started = time.perf_counter()
    WebsiteService._extract_main_content(html)
    assert time.perf_counter() - started < 0.1
