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
    ["1" * 200_000 + "x", "1" + " " * 200_000 + "x", "1 " * 100_000, "9" * 100_000 + " "],
    ids=["digits", "digit-then-spaces", "digit-space-pairs", "digits-then-space"],
)
def test_time_parsing_is_linear_on_hostile_input(parse, hostile):
    started = time.process_time()
    parse(hostile)
    assert time.process_time() - started < 1.0


@pytest.mark.parametrize("parse", TIME_PARSERS, ids=["recipes", "extract"])
@pytest.mark.parametrize(
    "value",
    ["9" * 4_301, "9" * 4_301 + " minutes", "9" * 10 + " min", "99999999 hours", "2147483648", "9" * 11 + "h"],
    ids=["digits-over-int-limit", "minutes-over-int-limit", "ten-digit-minutes", "hours-overflow", "just-over", "eleven-hours"],
)
def test_time_that_does_not_fit_the_column_is_ignored(parse, value):
    assert parse(value) is None


@pytest.mark.parametrize("parse", TIME_PARSERS, ids=["recipes", "extract"])
def test_largest_time_that_fits_is_kept(parse):
    assert parse("2147483647") == 2_147_483_647
    assert parse("35791394 hours") == 2_147_483_640


@pytest.mark.parametrize(
    "total", ["9" * 4_301, "9" * 10, "1" * 200_000], ids=["over-int-limit", "ten-digits", "huge"]
)
def test_oversized_total_time_is_not_stored_through_create_or_edit(total):
    """Both write paths feed the extracted dict to compute_total_minutes for the Integer column."""
    from app.routers.extract import _compute_total_minutes
    from app.routers.recipes import RecipeEdit, _build_edited_extracted, compute_total_minutes

    created = {"title": "Soup", "times": {"prep": None, "cook": None, "total": total}}
    assert compute_total_minutes(created) is None
    assert _compute_total_minutes(created) is None
    old = {"title": "Soup", "servings": 2, "components": [{"name": "Main", "ingredients": [], "steps": []}]}
    edited = _build_edited_extracted(old, RecipeEdit.model_validate({"title": "Soup", "total_time": total}))
    assert compute_total_minutes(edited) is None
    ok = _build_edited_extracted(old, RecipeEdit.model_validate({"title": "Soup", "total_time": "1 hour"}))
    assert compute_total_minutes(ok) == 60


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
    started = time.process_time()
    LLMService._sanitize_pasted_text(hostile)
    assert time.process_time() - started < 1.0


def page(text: str) -> str:
    return f"<html><body><h1>Soup</h1><p>{text}</p></body></html>"


@pytest.mark.parametrize(
    "serving",
    ["Serves 4", "serves: 6", "Yields   12", "Makes :  2 cups", "SERVES\n8", "Serves:\n            4", "Serves" + " " * 40 + "4"],
    ids=["plain", "colon", "spaces", "colon-spaces", "newline", "indented-newline", "long-gap"],
)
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
    started = time.process_time()
    WebsiteService._extract_main_content(html)
    assert time.process_time() - started < 1.0
