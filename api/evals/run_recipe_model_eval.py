"""Run the redacted Håfa recipe extraction benchmark with quantity scoring and phase budget cap."""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import io
import json
import math
import os
import re
import statistics
import sys
import time
from datetime import datetime, timezone
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

from dotenv import dotenv_values
from openai import AsyncOpenAI
from PIL import Image, ImageDraw, ImageFont

from evals.phase_budget import (
    ALLOWED_VISION_DETAILS,
    PHASE_HARD_CAP_MICROUSD,
    BudgetPricingError,
    CallBudgetSpec,
    PhaseBudgetError,
    PhaseBudgetLedger,
    RunEstimate,
    actual_model_call_microusd,
    assert_safe_report_output_path,
    estimate_chat_request_budget_inputs,
    format_usd,
)

ROOT = Path(__file__).resolve().parent
DEFAULT_DATASET = ROOT / "golden" / "recipe_extraction_v1.json"
REPORTS = ROOT / "reports"
ENTRY_POINT = "recipe_golden_eval"
DEFAULT_MAX_COMPLETION_TOKENS = 5_000
TYPICAL_OUTPUT_TOKENS = 900
SYSTEM_PROMPT = (
    "You are a culinary extraction engine. Extract recipe information and return valid JSON only."
)
REQUIRED_GOLDEN_CATEGORIES = frozenset(
    {
        "video_transcript",
        "website_text",
        "single_ocr",
        "multi_page_ocr",
        "low_quality",
        "caption_slideshow",
        "on_screen_text",
        "music_only",
        "linked_recipe_site",
    }
)
ALLOWED_MODALITIES = frozenset({"text", "image", "slideshow", "video_frames"})

_UNICODE_FRACTIONS = {
    "¼": " 1/4 ",
    "½": " 1/2 ",
    "¾": " 3/4 ",
    "⅐": " 1/7 ",
    "⅑": " 1/9 ",
    "⅒": " 1/10 ",
    "⅓": " 1/3 ",
    "⅔": " 2/3 ",
    "⅕": " 1/5 ",
    "⅖": " 2/5 ",
    "⅗": " 3/5 ",
    "⅘": " 4/5 ",
    "⅙": " 1/6 ",
    "⅚": " 5/6 ",
    "⅛": " 1/8 ",
    "⅜": " 3/8 ",
    "⅝": " 5/8 ",
    "⅞": " 7/8 ",
}
_WORD_NUMBERS = {
    "a": 1.0,
    "an": 1.0,
    "one": 1.0,
    "two": 2.0,
    "three": 3.0,
    "four": 4.0,
    "five": 5.0,
    "six": 6.0,
    "seven": 7.0,
    "eight": 8.0,
    "nine": 9.0,
    "ten": 10.0,
    "half": 0.5,
    "quarter": 0.25,
    "third": 1.0 / 3.0,
}
_WHOLE_WORD_NUMBERS = {
    key: value for key, value in _WORD_NUMBERS.items() if key not in {"half", "quarter", "third"}
}
_FRACTION_WORDS = {
    "half": 0.5,
    "halves": 0.5,
    "quarter": 0.25,
    "quarters": 0.25,
    "fourth": 0.25,
    "fourths": 0.25,
    "third": 1.0 / 3.0,
    "thirds": 1.0 / 3.0,
    "eighth": 0.125,
    "eighths": 0.125,
}
_SINGULAR_OVERRIDES = {
    "leaves": "leaf",
    "halves": "half",
}
_INGREDIENT_MODIFIER_TOKENS = frozenset(
    {
        "melted",
        "unsalted",
        "salted",
        "cold",
        "warm",
        "hot",
        "softened",
        "chilled",
        "room",
        "temperature",
        "ice",
        "iced",
        "boiling",
        "frozen",
        "thawed",
        "refrigerated",
        "cooked",
        "uncooked",
        "raw",
        "fresh",
        "freshly",
        "ripe",
        "overripe",
        "unripe",
        "grated",
        "chopped",
        "minced",
        "diced",
        "sliced",
        "crushed",
        "shredded",
        "julienned",
        "cubed",
        "mashed",
        "pureed",
        "beaten",
        "whisked",
        "peeled",
        "unpeeled",
        "deveined",
        "trimmed",
        "rinsed",
        "drained",
        "toasted",
        "roasted",
        "grilled",
        "baked",
        "steamed",
        "boiled",
        "fried",
        "sauteed",
        "smoked",
        "cured",
        "dried",
        "dry",
        "canned",
        "jarred",
        "ground",
        "powder",
        "powdered",
        "puree",
        "paste",
        "extract",
        "cracked",
        "flaked",
        "pitted",
        "seeded",
        "seedless",
        "cored",
        "halved",
        "quartered",
        "boneless",
        "skinless",
        "divided",
        "packed",
        "sifted",
        "granulated",
        "unbleached",
        "bleached",
        "all",
        "purpose",
        "whole",
        "extra",
        "virgin",
        "pure",
        "organic",
        "plain",
        "sweet",
        "unsweetened",
        "sweetened",
        "reduced",
        "low",
        "sodium",
        "kosher",
        "sea",
        "table",
        "coarse",
        "coarsely",
        "fine",
        "finely",
        "thin",
        "thinly",
        "thick",
        "roughly",
        "lightly",
        "heavily",
        "large",
        "medium",
        "small",
        "baby",
        "mini",
        "jumbo",
        "tall",
        "short",
        "long",
        "grain",
        "jasmine",
        "basmati",
        "neutral",
        "cooking",
        "light",
        "dark",
        "soft",
        "firm",
        "fillet",
        "wedge",
        "slice",
        "piece",
        "chunk",
        "cube",
        "clove",
        "stalk",
        "sprig",
        "leaf",
        "bunch",
        "head",
        "breast",
        "thigh",
        "wing",
        "leg",
        "strip",
        "floret",
        "kernel",
        "pod",
        "stick",
        "pat",
        "pinch",
        "dash",
        "splash",
        "squeeze",
        "zest",
        "for",
        "garnish",
        "to",
        "taste",
        "optional",
        "as",
        "needed",
        "desired",
        "or",
        "plus",
        "more",
        "serving",
        "serve",
        "with",
        "of",
        "the",
        "a",
        "an",
    }
)
_UNIT_ALIASES = {
    "c": "cup",
    "cup": "cup",
    "cups": "cup",
    "tbsp": "tbsp",
    "tbs": "tbsp",
    "tbl": "tbsp",
    "tablespoon": "tbsp",
    "tablespoons": "tbsp",
    "tsp": "tsp",
    "teaspoon": "tsp",
    "teaspoons": "tsp",
    "oz": "oz",
    "ounce": "oz",
    "ounces": "oz",
    "lb": "lb",
    "lbs": "lb",
    "pound": "lb",
    "pounds": "lb",
    "g": "g",
    "gram": "g",
    "grams": "g",
    "kg": "kg",
    "kilogram": "kg",
    "kilograms": "kg",
    "ml": "ml",
    "milliliter": "ml",
    "milliliters": "ml",
    "millilitre": "ml",
    "millilitres": "ml",
    "l": "l",
    "liter": "l",
    "liters": "l",
    "litre": "l",
    "litres": "l",
    "clove": "clove",
    "cloves": "clove",
    "fillet": "fillet",
    "fillets": "fillet",
    "slice": "slice",
    "slices": "slice",
    "can": "can",
    "cans": "can",
    "pinch": "pinch",
    "pinches": "pinch",
    "dash": "dash",
    "dashes": "dash",
    "stalk": "stalk",
    "stalks": "stalk",
    "sprig": "sprig",
    "sprigs": "sprig",
    "bunch": "bunch",
    "bunches": "bunch",
    "piece": "piece",
    "pieces": "piece",
    "package": "package",
    "packages": "package",
    "pkg": "package",
    "packet": "packet",
    "packets": "packet",
    "stick": "stick",
    "sticks": "stick",
}
_COUNT_UNIT_DESCRIPTORS = frozenset(
    {"whole", "count", "each", "item", "items", "medium", "large", "small", "ripe", "fresh"}
)
_NUMERIC_TOKEN = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
_RANGE_PATTERN = re.compile(
    rf"^\s*({_NUMERIC_TOKEN})\s*(?:-|–|—|to)\s*({_NUMERIC_TOKEN})\s*(.*)$",
    re.IGNORECASE,
)
_LEADING_NUMBER_PATTERN = re.compile(rf"^\s*({_NUMERIC_TOKEN})\s*(.*)$")


class ModelRefusal(Exception):
    """Indicate that a provider refused instead of returning a recipe."""


def normalize(value: str) -> str:
    """Normalize free text for deterministic benchmark matching."""

    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def normalize_unit(value: object) -> str | None:
    """Normalize culinary unit text to a canonical singular token."""

    if value is None:
        return None
    cleaned = re.sub(r"[^a-z0-9\s]+", " ", str(value).lower()).strip()
    if not cleaned or cleaned in {"null", "none", "n a"}:
        return None
    if cleaned in _UNIT_ALIASES:
        return _UNIT_ALIASES[cleaned]
    tokens = cleaned.split()
    for token in tokens:
        if token in _UNIT_ALIASES:
            return _UNIT_ALIASES[token]
    return cleaned


def _parse_single_number(token: str) -> float | None:
    parts = token.strip().split()
    if not parts:
        return None
    try:
        if len(parts) == 2 and "/" in parts[1]:
            return float(parts[0]) + float(Fraction(parts[1]))
        if len(parts) == 1:
            return float(Fraction(parts[0])) if "/" in parts[0] else float(parts[0])
    except (ValueError, ZeroDivisionError):
        return None
    return None


def parse_quantity_and_unit(
    quantity_raw: object,
    unit_raw: object,
) -> tuple[tuple[float, float] | None, str | None]:
    """Parse canonical quantity + unit into a numeric (low, high) range and normalized unit."""

    from app.recipe_review import is_missing_quantity

    unit = normalize_unit(unit_raw)
    if is_missing_quantity(quantity_raw):
        return None, unit

    text = str(quantity_raw).strip()
    for glyph, replacement in _UNICODE_FRACTIONS.items():
        text = text.replace(glyph, replacement)
    text = re.sub(r"\s+", " ", text).strip()

    range_match = _RANGE_PATTERN.match(text)
    if range_match:
        low = _parse_single_number(range_match.group(1))
        high = _parse_single_number(range_match.group(2))
        trailing_unit = normalize_unit(range_match.group(3))
        if low is not None and high is not None:
            return (low, high), unit or trailing_unit

    lead_match = _LEADING_NUMBER_PATTERN.match(text)
    if lead_match:
        number = _parse_single_number(lead_match.group(1))
        trailing_unit = normalize_unit(lead_match.group(2))
        if number is not None:
            return (number, number), unit or trailing_unit

    words = normalize(text).split()
    if not words:
        return None, unit
    # Parse mixed word numbers like "one and a half cups" or "two and one quarter cups".
    if (
        len(words) >= 4
        and words[0] in _WHOLE_WORD_NUMBERS
        and words[1] == "and"
        and words[2] in _WHOLE_WORD_NUMBERS
        and words[3] in _FRACTION_WORDS
    ):
        value = _WHOLE_WORD_NUMBERS[words[0]] + _WHOLE_WORD_NUMBERS[words[2]] * _FRACTION_WORDS[words[3]]
        trailing_unit = normalize_unit(" ".join(words[4:])) if len(words) > 4 else None
        return (value, value), unit or trailing_unit
    if (
        len(words) >= 3
        and words[0] in _WHOLE_WORD_NUMBERS
        and words[1] == "and"
        and words[2] in _FRACTION_WORDS
    ):
        value = _WHOLE_WORD_NUMBERS[words[0]] + _FRACTION_WORDS[words[2]]
        trailing_unit = normalize_unit(" ".join(words[3:])) if len(words) > 3 else None
        return (value, value), unit or trailing_unit
    # Parse compound word fractions like "one half cup", "one quarter cup", "three quarters cup".
    if len(words) >= 2 and words[0] in _WHOLE_WORD_NUMBERS and words[1] in _FRACTION_WORDS:
        value = _WHOLE_WORD_NUMBERS[words[0]] * _FRACTION_WORDS[words[1]]
        trailing_unit = normalize_unit(" ".join(words[2:])) if len(words) > 2 else None
        return (value, value), unit or trailing_unit
    if words[0] in _WORD_NUMBERS:
        value = _WORD_NUMBERS[words[0]]
        trailing_unit = normalize_unit(" ".join(words[1:])) if len(words) > 1 else None
        return (value, value), unit or trailing_unit
    if len(words) == 1 and words[0] in {"pinch", "dash"}:
        return (1.0, 1.0), unit or _UNIT_ALIASES[words[0]]
    return None, unit or normalize_unit(text)


def _units_compatible(expected_unit: str | None, actual_unit: str | None) -> bool:
    if expected_unit == actual_unit:
        return True
    if expected_unit is None and actual_unit in _COUNT_UNIT_DESCRIPTORS:
        return True
    return False


def _numbers_match(
    expected_range: tuple[float, float] | None,
    actual_range: tuple[float, float] | None,
) -> bool:
    if expected_range is None or actual_range is None:
        return False
    return (
        abs(expected_range[0] - actual_range[0]) <= 0.02
        and abs(expected_range[1] - actual_range[1]) <= 0.02
    )


def _is_flexible_expected(entry: dict[str, Any]) -> bool:
    from app.recipe_review import EXPLICIT_FLEXIBLE_QUANTITIES

    if entry.get("flexible") is True:
        return True
    qty = str(entry.get("quantity") or "").strip().lower()
    return any(phrase in qty for phrase in EXPLICIT_FLEXIBLE_QUANTITIES)


def _extracted_ingredient_dicts(recipe: dict[str, Any]) -> list[dict[str, Any]]:
    from app.recipe_review import _components

    items: list[dict[str, Any]] = []
    for component in _components(recipe):
        for ingredient in component.get("ingredients") or []:
            if isinstance(ingredient, dict) and str(ingredient.get("name") or "").strip():
                items.append(ingredient)
    return items


def _singularize_token(token: str) -> str:
    if token in _SINGULAR_OVERRIDES:
        return _SINGULAR_OVERRIDES[token]
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 3 and token.endswith(("ches", "shes", "xes", "zes", "oes")):
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith(("ss", "us", "is")):
        return token[:-1]
    return token


def _ingredient_tokens(name: str) -> tuple[str, ...]:
    return tuple(_singularize_token(token) for token in normalize(name).split())


def ingredients_match(actual_name: str, expected_name: str) -> bool:
    """Match ingredient identities while rejecting distinct compound substitutions."""

    actual_tokens = _ingredient_tokens(actual_name)
    expected_tokens = _ingredient_tokens(expected_name)
    if not actual_tokens or not expected_tokens:
        return False
    if actual_tokens == expected_tokens:
        return True
    exp_width = len(expected_tokens)
    if exp_width <= len(actual_tokens):
        for idx in range(len(actual_tokens) - exp_width + 1):
            if actual_tokens[idx : idx + exp_width] == expected_tokens:
                extra = actual_tokens[:idx] + actual_tokens[idx + exp_width :]
                if all(tok in _INGREDIENT_MODIFIER_TOKENS for tok in extra):
                    return True
    act_width = len(actual_tokens)
    if act_width <= len(expected_tokens):
        for idx in range(len(expected_tokens) - act_width + 1):
            if expected_tokens[idx : idx + act_width] == actual_tokens:
                omitted = expected_tokens[:idx] + expected_tokens[idx + act_width :]
                if all(tok in _INGREDIENT_MODIFIER_TOKENS for tok in omitted):
                    return True
    return False


def _find_matching_ingredient(
    ingredients: list[dict[str, Any]],
    expected_name: str,
) -> dict[str, Any] | None:
    target = normalize(expected_name)
    if not target:
        return None
    exact = next((ing for ing in ingredients if normalize(str(ing.get("name") or "")) == target), None)
    if exact is not None:
        return exact
    return next(
        (
            ing
            for ing in ingredients
            if ingredients_match(str(ing.get("name") or ""), expected_name)
        ),
        None,
    )


def _strip_quantity_estimates(value: Any) -> Any:
    """Remove separately labeled quantityEstimate objects before checking canonical source fields."""

    if isinstance(value, dict):
        return {
            key: _strip_quantity_estimates(item)
            for key, item in value.items()
            if key != "quantityEstimate"
        }
    if isinstance(value, list):
        return [_strip_quantity_estimates(item) for item in value]
    return value


def score_quantities(case: dict[str, Any], recipe: dict[str, Any] | None) -> dict[str, Any]:
    """Score expected ingredient quantities and missing-amount metrics using production rules."""

    from app.recipe_review import (
        _has_explicit_flexible_quantity,
        _review_fields,
        is_missing_quantity,
    )

    expected_entries: list[dict[str, Any]] = list(case.get("expected", {}).get("quantities") or [])
    expected_stated = sum(
        1
        for item in expected_entries
        if not is_missing_quantity(item.get("quantity")) and not _is_flexible_expected(item)
    )
    expected_flexible = sum(1 for item in expected_entries if _is_flexible_expected(item))
    expected_unstated = sum(
        1
        for item in expected_entries
        if is_missing_quantity(item.get("quantity")) and not _is_flexible_expected(item)
    )

    if not isinstance(recipe, dict):
        return {
            "extracted_ingredient_count": 0,
            "supported_quantity_count": 0,
            "estimated_quantity_count": 0,
            "not_stated_quantity_count": 0,
            "missing_source_quantity_count": 0,
            "missing_amount_rate": None,
            "evidence_missing_quantity_rate": None,
            "estimated_amount_rate": None,
            "source_missing_amount_rate": None,
            "expected_stated_quantity_count": expected_stated,
            "expected_flexible_quantity_count": expected_flexible,
            "expected_unstated_quantity_count": expected_unstated,
            "matched_quantity_count": 0,
            "matched_flexible_quantity_count": 0,
            "missed_stated_quantity_count": expected_stated,
            "missed_flexible_quantity_count": expected_flexible,
            "missed_expected_quantity_count": expected_stated + expected_flexible,
            "wrong_quantity_count": 0,
            "invented_expected_quantity_count": 0,
            "quantity_match_rate": 0.0 if expected_stated else None,
            "expected_missing_amount_rate": 1.0 if expected_stated else None,
        }

    fields, _ = _review_fields(recipe)
    quantity_fields = [field for field in fields if field.get("quantityStatus") is not None]
    ingredient_count = len(quantity_fields)
    supported_count = sum(field["quantityStatus"] == "supported" for field in quantity_fields)
    estimated_count = sum(field["quantityStatus"] == "estimated" for field in quantity_fields)
    not_stated_count = sum(field["quantityStatus"] == "not_stated" for field in quantity_fields)
    missing_source_count = not_stated_count + estimated_count

    extracted_ingredients = _extracted_ingredient_dicts(recipe)
    matched_stated = 0
    matched_flexible = 0
    missed_stated = 0
    missed_flexible = 0
    wrong_quantity = 0
    invented_expected = 0

    for expected_item in expected_entries:
        matched_ing = _find_matching_ingredient(extracted_ingredients, expected_item["ingredient"])
        if _is_flexible_expected(expected_item):
            if matched_ing is not None:
                is_flex = _has_explicit_flexible_quantity(matched_ing)
                parsed_num, _ = parse_quantity_and_unit(
                    matched_ing.get("quantity"), matched_ing.get("unit")
                )
                if is_flex and parsed_num is None:
                    matched_flexible += 1
                elif parsed_num is not None:
                    wrong_quantity += 1
                else:
                    missed_flexible += 1
            else:
                missed_flexible += 1
            continue

        if is_missing_quantity(expected_item.get("quantity")):
            if matched_ing is not None:
                has_source_qty = not is_missing_quantity(matched_ing.get("quantity"))
                has_flex = _has_explicit_flexible_quantity(matched_ing)
                has_unexpected_unit = (
                    is_missing_quantity(expected_item.get("unit"))
                    and normalize_unit(matched_ing.get("unit")) is not None
                )
                if has_source_qty or has_flex or has_unexpected_unit:
                    invented_expected += 1
            continue

        # Expected a stated source quantity.
        if matched_ing is None or (
            is_missing_quantity(matched_ing.get("quantity"))
            and not _has_explicit_flexible_quantity(matched_ing)
        ):
            missed_stated += 1
            continue

        exp_num, exp_unit = parse_quantity_and_unit(
            expected_item.get("quantity"), expected_item.get("unit")
        )
        act_num, act_unit = parse_quantity_and_unit(
            matched_ing.get("quantity"), matched_ing.get("unit")
        )
        if _numbers_match(exp_num, act_num) and _units_compatible(exp_unit, act_unit):
            matched_stated += 1
        elif (
            exp_num is None
            and act_num is None
            and normalize(str(expected_item.get("quantity") or ""))
            == normalize(str(matched_ing.get("quantity") or ""))
            and _units_compatible(exp_unit, act_unit)
        ):
            matched_stated += 1
        else:
            wrong_quantity += 1

    # Production missingQuantityCount (#800 evidence summary) counts `not_stated` only.
    # Keep AI-estimated amounts and source-unstated (`not_stated + estimated`) separate.
    not_stated_rate = round(not_stated_count / ingredient_count, 4) if ingredient_count > 0 else None
    estimated_rate = round(estimated_count / ingredient_count, 4) if ingredient_count > 0 else None
    source_missing_rate = (
        round(missing_source_count / ingredient_count, 4) if ingredient_count > 0 else None
    )

    return {
        "extracted_ingredient_count": ingredient_count,
        "supported_quantity_count": supported_count,
        "estimated_quantity_count": estimated_count,
        "not_stated_quantity_count": not_stated_count,
        "missing_source_quantity_count": missing_source_count,
        "missing_amount_rate": not_stated_rate,
        "evidence_missing_quantity_rate": not_stated_rate,
        "estimated_amount_rate": estimated_rate,
        "source_missing_amount_rate": source_missing_rate,
        "expected_stated_quantity_count": expected_stated,
        "expected_flexible_quantity_count": expected_flexible,
        "expected_unstated_quantity_count": expected_unstated,
        "matched_quantity_count": matched_stated,
        "matched_flexible_quantity_count": matched_flexible,
        "missed_stated_quantity_count": missed_stated,
        "missed_flexible_quantity_count": missed_flexible,
        "missed_expected_quantity_count": missed_stated + missed_flexible,
        "wrong_quantity_count": wrong_quantity,
        "invented_expected_quantity_count": invented_expected,
        "quantity_match_rate": (
            round(matched_stated / expected_stated, 4) if expected_stated > 0 else None
        ),
        "expected_missing_amount_rate": (
            round(missed_stated / expected_stated, 4) if expected_stated > 0 else None
        ),
    }


def render_page(text: str) -> str:
    """Render a synthetic recipe page into a deterministic PNG data URL."""

    image = Image.new("RGB", (1200, 1600), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=30)
    y = 80
    for source_line in text.splitlines():
        words = source_line.split()
        lines: list[str] = []
        current = ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if len(candidate) > 64:
                lines.append(current)
                current = word
            else:
                current = candidate
        lines.append(current)
        for line in lines:
            draw.text((80, y), line, fill="black", font=font)
            y += 34
        y += 14
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def build_messages(
    case: dict[str, Any],
    *,
    vision_detail: Literal["low", "high"] = "high",
) -> list[dict[str, Any]]:
    """Build the production prompt shape for one redacted benchmark case with explicit vision detail."""

    if vision_detail not in ALLOWED_VISION_DETAILS:
        raise ValueError(f"vision_detail must be one of {sorted(ALLOWED_VISION_DETAILS)}")

    from app.services.prompts import (
        get_ocr_extraction_prompt,
        get_recipe_extraction_prompt,
        get_tiktok_slideshow_prompt,
        get_video_frame_extraction_prompt,
    )

    modality = case["modality"]
    if modality == "text":
        prompt = get_recipe_extraction_prompt(
            "https://example.invalid/redacted-source",
            case["source_text"],
            "Guam",
        )
        content: Any = prompt
    elif modality == "slideshow":
        content = []
        pages = case["pages"]
        for index, page in enumerate(pages, start=1):
            content.append({"type": "text", "text": f"[SLIDE {index} OF {len(pages)}]"})
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": render_page(page), "detail": vision_detail},
                }
            )
        content.append(
            {
                "type": "text",
                "text": get_tiktok_slideshow_prompt(
                    len(pages),
                    source_url="https://example.invalid/redacted-slideshow",
                    source_context=case.get("source_text", ""),
                    location="Guam",
                ),
            }
        )
    elif modality == "video_frames":
        content = []
        pages = case["pages"]
        raw_timestamps = case.get("frame_timestamps")
        timestamps = (
            raw_timestamps
            if raw_timestamps is not None
            else [float(i * 5) for i in range(len(pages))]
        )
        for page, ts in zip(pages, timestamps, strict=True):
            content.append({"type": "text", "text": f"VIDEO FRAME @ {ts:.2f} SECONDS"})
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": render_page(page), "detail": vision_detail},
                }
            )
        content.append(
            {
                "type": "text",
                "text": get_video_frame_extraction_prompt(
                    source_url="https://example.invalid/redacted-video",
                    source_context=case.get("source_text", ""),
                    initial_recipe=None,
                    frame_timestamps=list(timestamps),
                    location="Guam",
                ),
            }
        )
    else:
        content = []
        pages = case["pages"]
        for index, page in enumerate(pages, start=1):
            content.append({"type": "text", "text": f"[PAGE {index} OF {len(pages)}]"})
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": render_page(page), "detail": vision_detail},
                }
            )
        content.append({"type": "text", "text": get_ocr_extraction_prompt("Guam")})
    return [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": content},
    ]


def extract_fields(recipe: dict[str, Any]) -> tuple[list[str], list[str]]:
    """Flatten normalized ingredient names and steps for field scoring."""

    ingredients: list[str] = []
    steps: list[str] = []
    for component in recipe.get("components") or []:
        if not isinstance(component, dict):
            continue
        for ingredient in component.get("ingredients") or []:
            if isinstance(ingredient, dict):
                ingredients.append(normalize(str(ingredient.get("name") or "")))
            elif isinstance(ingredient, str):
                ingredients.append(normalize(ingredient))
        steps.extend(
            normalize(step)
            for step in component.get("steps") or []
            if isinstance(step, str)
        )
    return ingredients, steps


def contains_term(values: list[str], term: str) -> bool:
    """Match a normalized expected term against normalized model fields."""

    normalized = normalize(term)
    return any(normalized in value or value in normalized for value in values if value)


def score_recipe(case: dict[str, Any], recipe: object) -> dict[str, Any]:
    """Score structure, coverage, expected quantities, missing amounts, and unsupported additions."""

    qty_scores = score_quantities(case, recipe if isinstance(recipe, dict) else None)
    if not isinstance(recipe, dict):
        return {
            "schema_valid": False,
            "completeness": 0.0,
            "corrections": 1,
            "hallucinations": 0,
            "task_success": False,
            **qty_scores,
        }
    title = normalize(str(recipe.get("title") or ""))
    ingredients, steps = extract_fields(recipe)
    schema_valid = bool(title and ingredients and steps)
    expected = case["expected"]
    checks = [term in title for term in map(normalize, expected["title_terms"])]
    checks.extend(
        any(ingredients_match(ing, term) for ing in ingredients)
        for term in expected["ingredients"]
    )
    checks.extend(contains_term(steps, term) for term in expected["step_terms"])
    completeness = sum(checks) / len(checks) if checks else 0.0

    hallucinations = sum(
        1
        for ingredient in ingredients
        if ingredient
        and not any(ingredients_match(ingredient, expected_term) for expected_term in expected["ingredients"])
    )
    invented_quantities = 0
    if case.get("must_not_invent_quantities"):
        canonical_only = _strip_quantity_estimates(recipe)
        serialized = normalize(json.dumps(canonical_only, sort_keys=True))
        invented_quantities = sum(
            1 for term in case["must_not_invent_quantities"] if normalize(term) in serialized
        )
    invented_expected = qty_scores["invented_expected_quantity_count"]
    total_invented = max(invented_quantities, invented_expected)
    quantity_errors = (
        qty_scores["missed_expected_quantity_count"]
        + qty_scores["wrong_quantity_count"]
        + invented_expected
    )
    corrections = (len(checks) - sum(checks)) + hallucinations + max(invented_quantities, quantity_errors)
    return {
        "schema_valid": schema_valid,
        "completeness": round(completeness, 4),
        "corrections": corrections,
        "hallucinations": hallucinations + total_invented,
        "task_success": schema_valid and completeness >= 0.8 and corrections == 0,
        **qty_scores,
    }


def validate_expected_block(case_id: str, expected: Any) -> None:
    """Validate all scoring fields required by score_recipe and score_quantities before dispatch."""

    if not isinstance(expected, dict):
        raise ValueError(f"{case_id}: missing expected block")
    for field_name in ("title_terms", "ingredients", "step_terms"):
        terms = expected.get(field_name)
        if not isinstance(terms, list) or not all(
            isinstance(item, str) and item.strip() for item in terms
        ):
            raise ValueError(f"{case_id}: expected.{field_name} must be a list of non-empty strings")
    quantities = expected.get("quantities")
    if not isinstance(quantities, list) or not quantities:
        raise ValueError(f"{case_id}: expected.quantities must be a non-empty list")
    for entry in quantities:
        if not isinstance(entry, dict) or not str(entry.get("ingredient") or "").strip():
            raise ValueError(f"{case_id}: each expected.quantities entry needs an ingredient")
        if entry.get("quantity") is not None and not isinstance(entry.get("quantity"), str):
            raise ValueError(f"{case_id}: expected quantity must be a string or null")
        if entry.get("unit") is not None and not isinstance(entry.get("unit"), str):
            raise ValueError(f"{case_id}: expected unit must be a string or null")


def validate_must_not_invent_quantities(case_id: str, raw: Any) -> None:
    """Validate optional must_not_invent_quantities rule before estimation or fingerprinting."""

    if raw is None:
        return
    if not isinstance(raw, list) or not all(isinstance(item, str) and item.strip() for item in raw):
        raise ValueError(f"{case_id}: must_not_invent_quantities must be a list of non-empty strings")


def validate_dataset(
    dataset: dict[str, Any],
    *,
    required_categories: frozenset[str] = REQUIRED_GOLDEN_CATEGORIES,
) -> None:
    """Validate synthetic golden dataset structure, categories, and expected quantity specs."""

    if not isinstance(dataset, dict):
        raise ValueError("Dataset root must be a JSON object")
    if not isinstance(dataset.get("dataset_version"), str) or not dataset["dataset_version"].strip():
        raise ValueError("Dataset requires a non-empty string dataset_version")
    if not isinstance(dataset.get("privacy"), str) or not dataset["privacy"].strip():
        raise ValueError("Dataset requires a non-empty string privacy declaration")

    cases = dataset.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError("Dataset must contain a non-empty cases list")
    ids = [case.get("id") for case in cases]
    if any(not isinstance(cid, str) or not cid.strip() for cid in ids) or len(set(ids)) != len(ids):
        raise ValueError("Every case must have a unique non-empty id")
    categories = {case.get("category") for case in cases}
    if not required_categories.issubset(categories):
        missing = sorted(required_categories - categories)
        raise ValueError(f"Dataset is missing required categories: {missing}")

    for case in cases:
        case_id = case["id"]
        modality = case.get("modality")
        if modality not in ALLOWED_MODALITIES:
            raise ValueError(f"{case_id}: unsupported modality {modality!r}")
        if modality == "text" and not str(case.get("source_text") or "").strip():
            raise ValueError(f"{case_id}: text modality requires source_text")
        if modality != "text":
            pages = case.get("pages")
            if not isinstance(pages, list) or not pages:
                raise ValueError(f"{case_id}: {modality} modality requires non-empty pages")
            if modality == "video_frames" and case.get("frame_timestamps") is not None:
                timestamps = case["frame_timestamps"]
                if not isinstance(timestamps, list) or len(timestamps) != len(pages):
                    raise ValueError(
                        f"{case_id}: frame_timestamps must be a list matching len(pages) ({len(pages)})"
                    )
                for ts in timestamps:
                    if (
                        isinstance(ts, bool)
                        or type(ts) not in {int, float}
                        or not math.isfinite(ts)
                        or ts < 0
                    ):
                        raise ValueError(
                            f"{case_id}: frame_timestamps entries must be finite non-negative numbers"
                        )
        validate_expected_block(case_id, case.get("expected"))
        validate_must_not_invent_quantities(case_id, case.get("must_not_invent_quantities"))


def build_case_budget_spec(
    model: str,
    case: dict[str, Any],
    *,
    max_completion_tokens: int = DEFAULT_MAX_COMPLETION_TOKENS,
    retries: int = 0,
    vision_detail: Literal["low", "high"] = "high",
) -> tuple[list[dict[str, Any]], CallBudgetSpec]:
    """Build chat messages and a complete worst-case CallBudgetSpec including response_format schema."""

    from app.services.prompts import RECIPE_RESPONSE_FORMAT

    messages = build_messages(case, vision_detail=vision_detail)
    request_inputs = estimate_chat_request_budget_inputs(
        messages,
        response_format=RECIPE_RESPONSE_FORMAT,
        service_tier="default",
        n=1,
    )
    spec = CallBudgetSpec(
        kind="vision" if request_inputs.image_count > 0 else "model",
        model=model,
        text_input_bytes=request_inputs.text_input_bytes,
        schema_input_bytes=request_inputs.schema_input_bytes,
        max_output_tokens=max_completion_tokens,
        image_count=request_inputs.image_count,
        image_specs=request_inputs.image_specs,
        vision_detail=vision_detail,
        billing_tier=request_inputs.billing_tier,
        retries=retries,
        case_id=str(case["id"]),
    )
    return messages, spec


def estimate_golden_run(
    dataset: dict[str, Any],
    models: list[str],
    *,
    max_completion_tokens: int = DEFAULT_MAX_COMPLETION_TOKENS,
    retries: int = 0,
    vision_detail: Literal["low", "high"] = "high",
    pricing: dict[str, dict[str, Any]] | None = None,
) -> RunEstimate:
    """Compute pre-run typical and worst-case cost estimates for the golden dataset."""

    model_worst = 0
    vision_worst = 0
    typical_total = 0
    max_images = 0

    for model in models:
        for case in dataset["cases"]:
            _, spec = build_case_budget_spec(
                model,
                case,
                max_completion_tokens=max_completion_tokens,
                retries=retries,
                vision_detail=vision_detail,
            )
            worst = spec.worst_case_microusd(pricing=pricing)
            if spec.kind == "vision":
                vision_worst += worst
                max_images = max(max_images, spec.image_count)
            else:
                model_worst += worst
            typical_input = (
                max(1, (spec.text_input_bytes + spec.schema_input_bytes) // 4)
                + spec.image_count * (400 if vision_detail == "low" else 1_600)
            )
            typical_total += actual_model_call_microusd(
                model,
                input_tokens=typical_input,
                cached_input_tokens=0,
                output_tokens=min(TYPICAL_OUTPUT_TOKENS, max_completion_tokens),
                pricing=pricing,
            )

    return RunEstimate(
        entry_point=ENTRY_POINT,
        cases_count=len(dataset["cases"]),
        models=tuple(models),
        estimated_typical_microusd=typical_total,
        estimated_worst_case_microusd=model_worst + vision_worst,
        max_frame_count=max_images,
        includes_transcription=False,
        includes_vision=vision_worst > 0,
        includes_retries=retries > 0,
        breakdown_microusd={
            "model_microusd": model_worst,
            "vision_microusd": vision_worst,
            "transcription_microusd": 0,
        },
    )


def _extract_cache_write_tokens(response: Any) -> int | None:
    usage = response.get("usage") if isinstance(response, dict) else getattr(response, "usage", None)
    if usage is None:
        return None
    if isinstance(usage, dict):
        direct = usage.get("cache_creation_input_tokens")
        if direct is not None:
            return direct
        for key in ("prompt_tokens_details", "input_tokens_details"):
            if key in usage and usage[key] is not None:
                details = usage[key]
                if not isinstance(details, dict):
                    raise BudgetPricingError(
                        f"Malformed provider usage {key}: expected object, got {type(details).__name__}"
                    )
                value = details.get("cache_write_tokens")
                if value is not None:
                    return value
        return None
    direct = getattr(usage, "cache_creation_input_tokens", None)
    if direct is not None:
        return direct
    for attr in ("prompt_tokens_details", "input_tokens_details"):
        details = getattr(usage, attr, None)
        if details is not None:
            if isinstance(details, dict):
                value = details.get("cache_write_tokens")
            elif isinstance(details, (str, bytes, int, float, bool, list, tuple, set)):
                raise BudgetPricingError(
                    f"Malformed provider usage {attr}: expected object, got {type(details).__name__}"
                )
            else:
                value = getattr(details, "cache_write_tokens", None)
            if value is not None:
                return value
    return None


async def evaluate_case(
    client: AsyncOpenAI,
    model: str,
    case: dict[str, Any],
    reasoning_effort: str,
    *,
    ledger: PhaseBudgetLedger,
    run_id: str,
    max_completion_tokens: int = DEFAULT_MAX_COMPLETION_TOKENS,
    retries: int = 0,
    vision_detail: Literal["low", "high"] = "high",
) -> dict[str, Any]:
    """Run and score one provider call under the shared phase budget cap."""

    from app.ai_governance import extract_token_usage
    from app.services.prompts import RECIPE_RESPONSE_FORMAT

    messages, spec = build_case_budget_spec(
        model,
        case,
        max_completion_tokens=max_completion_tokens,
        retries=retries,
        vision_detail=vision_detail,
    )
    started = time.perf_counter()
    async with ledger.guarded_call(spec, run_id=run_id, entry_point=ENTRY_POINT) as lease:
        usage: dict[str, Any] = {
            "input_tokens": None,
            "cached_input_tokens": None,
            "output_tokens": None,
            "reasoning_tokens": None,
        }
        try:
            response = await client.chat.completions.create(
                model=model,
                messages=messages,
                reasoning_effort=reasoning_effort,
                response_format=RECIPE_RESPONSE_FORMAT,
                max_completion_tokens=max_completion_tokens,
                service_tier="default",
            )
            latency_ms = round((time.perf_counter() - started) * 1000)
            usage = extract_token_usage(response)
            reported_model = getattr(response, "model", None)
            reported_tier = getattr(response, "service_tier", None)
            cost = lease.settle_model_usage(
                reported_model,
                input_tokens=usage["input_tokens"],
                cached_input_tokens=usage["cached_input_tokens"],
                output_tokens=usage["output_tokens"],
                cache_write_input_tokens=_extract_cache_write_tokens(response),
                billing_tier=reported_tier,
            )
            choices = getattr(response, "choices", None)
            if not choices:
                return {
                    "case_id": case["id"],
                    "category": case["category"],
                    "latency_ms": latency_ms,
                    **usage,
                    "estimated_cost_microusd": cost,
                    "error_code": "empty_choices",
                    **score_recipe(case, None),
                }
            message = choices[0].message
            raw = message.content or ""
            if getattr(message, "refusal", None):
                raise ModelRefusal("model_refusal")
            try:
                recipe: object = json.loads(raw)
            except json.JSONDecodeError:
                recipe = None
            scores = score_recipe(case, recipe)
            return {
                "case_id": case["id"],
                "category": case["category"],
                "latency_ms": latency_ms,
                **usage,
                "estimated_cost_microusd": cost,
                "error_code": None,
                **scores,
            }
        except PhaseBudgetError:
            raise
        except ModelRefusal:
            # Provider refusal already settled with exact billed usage above.
            return {
                "case_id": case["id"],
                "category": case["category"],
                "latency_ms": round((time.perf_counter() - started) * 1000),
                "input_tokens": usage["input_tokens"],
                "cached_input_tokens": usage["cached_input_tokens"],
                "output_tokens": usage["output_tokens"],
                "reasoning_tokens": usage["reasoning_tokens"],
                "estimated_cost_microusd": lease.actual_microusd,
                "error_code": "model_refusal",
                **score_recipe(case, None),
            }
        except Exception as exc:
            if not lease.settled:
                raise
            return {
                "case_id": case["id"],
                "category": case["category"],
                "latency_ms": round((time.perf_counter() - started) * 1000),
                "input_tokens": usage["input_tokens"],
                "cached_input_tokens": usage["cached_input_tokens"],
                "output_tokens": usage["output_tokens"],
                "reasoning_tokens": usage["reasoning_tokens"],
                "estimated_cost_microusd": lease.actual_microusd,
                "error_code": f"post_settlement_{type(exc).__name__.lower()}",
                **score_recipe(case, None),
            }


def summarize(model: str, results: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate privacy-safe quality, quantity, missing-amount, latency, token, and cost metrics."""

    successes = [result for result in results if result["task_success"]]
    costs = [
        result["estimated_cost_microusd"]
        for result in results
        if result["estimated_cost_microusd"] is not None
    ]
    total_ingredients = sum(result.get("extracted_ingredient_count", 0) for result in results)
    total_supported = sum(result.get("supported_quantity_count", 0) for result in results)
    total_estimated = sum(result.get("estimated_quantity_count", 0) for result in results)
    total_not_stated = sum(result.get("not_stated_quantity_count", 0) for result in results)
    total_missing_source = sum(result.get("missing_source_quantity_count", 0) for result in results)
    total_expected_stated = sum(result.get("expected_stated_quantity_count", 0) for result in results)
    total_expected_flexible = sum(
        result.get("expected_flexible_quantity_count", 0) for result in results
    )
    total_expected_unstated = sum(
        result.get("expected_unstated_quantity_count", 0) for result in results
    )
    total_matched = sum(result.get("matched_quantity_count", 0) for result in results)
    total_matched_flexible = sum(
        result.get("matched_flexible_quantity_count", 0) for result in results
    )
    total_missed_stated = sum(
        result.get("missed_stated_quantity_count", result.get("missed_expected_quantity_count", 0))
        for result in results
    )
    total_missed_flexible = sum(
        result.get("missed_flexible_quantity_count", 0) for result in results
    )
    total_missed_expected = sum(result.get("missed_expected_quantity_count", 0) for result in results)
    total_wrong = sum(result.get("wrong_quantity_count", 0) for result in results)
    total_invented = sum(result.get("invented_expected_quantity_count", 0) for result in results)

    return {
        "model": model,
        "cases": len(results),
        "task_success_rate": round(len(successes) / len(results), 4) if results else 0.0,
        "schema_valid_rate": (
            round(sum(result["schema_valid"] for result in results) / len(results), 4)
            if results
            else 0.0
        ),
        "mean_completeness": (
            round(statistics.mean(result["completeness"] for result in results), 4)
            if results
            else 0.0
        ),
        "total_corrections": sum(result["corrections"] for result in results),
        "total_hallucinations": sum(result["hallucinations"] for result in results),
        "total_ingredients": total_ingredients,
        "total_supported_quantities": total_supported,
        "total_estimated_quantities": total_estimated,
        "total_evidence_missing_quantities": total_not_stated,
        "total_missing_source_quantities": total_missing_source,
        "missing_amount_rate": (
            round(total_not_stated / total_ingredients, 4) if total_ingredients > 0 else None
        ),
        "evidence_missing_quantity_rate": (
            round(total_not_stated / total_ingredients, 4) if total_ingredients > 0 else None
        ),
        "estimated_amount_rate": (
            round(total_estimated / total_ingredients, 4) if total_ingredients > 0 else None
        ),
        "source_missing_amount_rate": (
            round(total_missing_source / total_ingredients, 4) if total_ingredients > 0 else None
        ),
        "total_expected_stated_quantities": total_expected_stated,
        "total_expected_flexible_quantities": total_expected_flexible,
        "total_expected_unstated_quantities": total_expected_unstated,
        "total_matched_quantities": total_matched,
        "total_matched_flexible_quantities": total_matched_flexible,
        "total_missed_stated_quantities": total_missed_stated,
        "total_missed_flexible_quantities": total_missed_flexible,
        "total_missed_expected_quantities": total_missed_expected,
        "total_wrong_quantities": total_wrong,
        "total_invented_quantities": total_invented,
        "quantity_match_rate": (
            round(total_matched / total_expected_stated, 4) if total_expected_stated > 0 else None
        ),
        "expected_missing_amount_rate": (
            round(total_missed_stated / total_expected_stated, 4)
            if total_expected_stated > 0
            else None
        ),
        "median_latency_ms": (
            round(statistics.median(result["latency_ms"] for result in results)) if results else 0
        ),
        "total_input_tokens": sum(result["input_tokens"] or 0 for result in results),
        "total_output_tokens": sum(result["output_tokens"] or 0 for result in results),
        "total_reasoning_tokens": sum(result["reasoning_tokens"] or 0 for result in results),
        "estimated_total_cost_microusd": sum(costs) if len(costs) == len(results) else None,
        "estimated_cost_per_success_microusd": (
            round(sum(costs) / len(successes))
            if successes and len(costs) == len(results)
            else None
        ),
        "results": results,
    }


def _resolve_local_openai_key(env_file: Path | None) -> str | None:
    if env_file is not None:
        values = dotenv_values(env_file)
        candidate = (values.get("OPENAI_API_KEY") or "").strip()
    else:
        candidate = os.environ.get("OPENAI_API_KEY", "").strip()
    if not candidate or candidate.lower().startswith(
        ("local", "placeholder", "evaluation-placeholder", "sk-your")
    ):
        return None
    return candidate


def _ensure_eval_settings_env() -> None:
    """Allow importing prompt builders during dry-run when no local api/.env is present."""

    if "app.config" not in sys.modules:
        for name, value in (
            ("DATABASE_URL", "postgresql://evaluation:evaluation@localhost/hafa_evaluation"),
            ("DATABASE_USE_SSL", "false"),
            ("OPENAI_API_KEY", "evaluation-placeholder"),
        ):
            os.environ.setdefault(name, value)


def print_estimate(
    estimate: RunEstimate,
    remaining_microusd: int,
    *,
    halted: bool = False,
) -> None:
    """Print pre-run estimate against remaining phase headroom before any paid call."""

    fits = (not halted) and (estimate.estimated_worst_case_microusd <= remaining_microusd)
    print(
        f"Pre-run estimate [{estimate.entry_point}]: {estimate.cases_count} cases x "
        f"{len(estimate.models)} model(s) ({', '.join(estimate.models)})"
    )
    print(
        f"  typical={format_usd(estimate.estimated_typical_microusd)} "
        f"worst_case={format_usd(estimate.estimated_worst_case_microusd)} "
        f"(model={format_usd(estimate.breakdown_microusd.get('model_microusd', 0))}, "
        f"vision={format_usd(estimate.breakdown_microusd.get('vision_microusd', 0))}, "
        f"transcription={format_usd(estimate.breakdown_microusd.get('transcription_microusd', 0))})"
    )
    print(
        f"  remaining_phase_headroom={format_usd(remaining_microusd)} "
        f"fits_headroom={fits}"
    )


def _preflight_output_path(
    output_path: Path,
    *,
    ledger: PhaseBudgetLedger,
    protected_inputs: tuple[Path, ...] = (),
    create_parent: bool = False,
) -> Path:
    """Verify report output path is safe, distinct from inputs, and has a valid parent directory."""

    resolved = assert_safe_report_output_path(output_path, ledger)
    for input_path in protected_inputs:
        if resolved == Path(input_path).expanduser().resolve(strict=False):
            raise ValueError(
                f"Refusing to overwrite input file with report output: {resolved}"
            )
    if resolved.exists() and resolved.is_dir():
        raise IsADirectoryError(f"Report output path is an existing directory: {resolved}")
    parent = resolved.parent
    for ancestor in (parent, *parent.parents):
        if ancestor.exists():
            if not ancestor.is_dir():
                raise NotADirectoryError(
                    f"Report output parent cannot be created because {ancestor} is not a directory"
                )
            break
    if create_parent:
        parent.mkdir(parents=True, exist_ok=True)
    return resolved


async def run(
    args: argparse.Namespace,
    *,
    _test_ledger: PhaseBudgetLedger | None = None,
) -> Path | None:
    """Validate the dataset, provision ledger once, print/record pre-run estimate, or execute under the $10 cap."""

    ledger = (
        _test_ledger
        if _test_ledger is not None
        else PhaseBudgetLedger(hard_cap_microusd=args.hard_cap_microusd)
    )
    if getattr(args, "init_ledger", False):
        snap = ledger.init_ledger()
        print(
            f"Initialized canonical phase budget ledger at {snap.ledger_path} "
            f"(phase_id={snap.phase_id}, hard_cap={format_usd(snap.hard_cap_microusd)})"
        )
        return None

    if args.retries != 0:
        raise ValueError(
            "--retries must be 0 in recipe golden eval (SDK retries are disabled and "
            "ledger-guarded retries are not implemented)"
        )

    if args.output is not None:
        _preflight_output_path(
            args.output,
            ledger=ledger,
            protected_inputs=(args.dataset,),
            create_parent=not args.dry_run,
        )

    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    validate_dataset(dataset)
    dataset_fingerprint = (
        "sha256:"
        + hashlib.sha256(
            json.dumps(dataset, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode(
                "utf-8"
            )
        ).hexdigest()
    )
    api_key = _resolve_local_openai_key(args.env_file)
    _ensure_eval_settings_env()

    vision_detail = getattr(args, "vision_detail", "high")
    estimate = estimate_golden_run(
        dataset,
        args.models,
        max_completion_tokens=args.max_completion_tokens,
        retries=args.retries,
        vision_detail=vision_detail,
    )
    snap_before = ledger.snapshot()
    print_estimate(
        estimate,
        snap_before.remaining_microusd,
        halted=snap_before.halted or snap_before.in_flight_reservations > 0,
    )

    if args.dry_run:
        if args.record_estimate:
            ledger.record_pre_run_estimate(estimate, dry_run=True)
        categories = {case["category"] for case in dataset["cases"]}
        print(f"Validated {len(dataset['cases'])} synthetic cases across {len(categories)} categories")
        return None

    estimate_record = ledger.record_pre_run_estimate(estimate, dry_run=False)
    ledger.require_estimate_fits_headroom(estimate_record)

    if not api_key:
        raise ValueError(
            "No live local OPENAI_API_KEY configured (placeholder or unset). "
            "Pass --env-file pointing to a local eval env file or set OPENAI_API_KEY."
        )

    os.environ["OPENAI_API_KEY"] = api_key
    os.environ.setdefault(
        "DATABASE_URL",
        "postgresql://evaluation:evaluation@localhost/hafa_evaluation",
    )
    os.environ.setdefault("DATABASE_USE_SSL", "false")

    from app.ai_governance import PROMPT_VERSIONS, RECIPE_SCHEMA_VERSION

    client = AsyncOpenAI(api_key=api_key, max_retries=0)
    run_id = estimate_record["run_id"]
    reports = []
    for model in args.models:
        results = []
        for case in dataset["cases"]:
            results.append(
                await evaluate_case(
                    client,
                    model,
                    case,
                    args.reasoning_effort,
                    ledger=ledger,
                    run_id=run_id,
                    max_completion_tokens=args.max_completion_tokens,
                    retries=args.retries,
                    vision_detail=vision_detail,
                )
            )
        reports.append(summarize(model, results))

    snap_after = ledger.snapshot()
    generated_at = datetime.now(timezone.utc).isoformat()
    report = {
        "report_version": "hafa-model-comparison-v2",
        "generated_at": generated_at,
        "dataset_version": dataset["dataset_version"],
        "dataset_fingerprint": dataset_fingerprint,
        "vision_detail": vision_detail,
        "privacy": dataset["privacy"],
        "prompt_version": PROMPT_VERSIONS["recipe_extraction"],
        "schema_version": RECIPE_SCHEMA_VERSION,
        "reasoning_effort": args.reasoning_effort,
        "budget": {
            "run_id": run_id,
            "hard_cap_microusd": snap_after.hard_cap_microusd,
            "pre_run_estimate_worst_case_microusd": estimate.estimated_worst_case_microusd,
            "pre_run_estimate_typical_microusd": estimate.estimated_typical_microusd,
            "phase_settled_microusd": snap_after.settled_microusd,
            "phase_reserved_microusd": snap_after.reserved_microusd,
            "phase_remaining_microusd": snap_after.remaining_microusd,
            "halted": snap_after.halted,
        },
        "models": reports,
        "contains_provider_outputs": False,
    }
    REPORTS.mkdir(parents=True, exist_ok=True)
    output = (
        args.output
        or REPORTS / f"recipe-model-comparison-{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}.json"
    )
    assert_safe_report_output_path(output, ledger)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(f"Wrote privacy-bounded comparison report: {output}")
    for model_report in reports:
        missing_rate = model_report["missing_amount_rate"]
        qty_match = model_report["quantity_match_rate"]
        print(
            f"{model_report['model']}: success={model_report['task_success_rate']:.0%} "
            f"qty_match={f'{qty_match:.1%}' if qty_match is not None else 'n/a'} "
            f"missing_amount_rate={f'{missing_rate:.1%}' if missing_rate is not None else 'n/a'} "
            f"corrections={model_report['total_corrections']} "
            f"cost={format_usd(model_report['estimated_total_cost_microusd'] or 0)}"
        )
    print(
        f"Phase budget after run: settled={format_usd(snap_after.settled_microusd)} "
        f"reserved={format_usd(snap_after.reserved_microusd)} "
        f"remaining={format_usd(snap_after.remaining_microusd)}"
    )
    return output


def parse_args() -> argparse.Namespace:
    """Parse command-line options for the redacted benchmark runner."""

    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument(
        "--models",
        nargs="+",
        default=["gpt-5.6-luna"],
    )
    parser.add_argument("--reasoning-effort", default="none")
    parser.add_argument("--vision-detail", choices=sorted(ALLOWED_VISION_DETAILS), default="high")
    parser.add_argument("--max-completion-tokens", type=int, default=DEFAULT_MAX_COMPLETION_TOKENS)
    parser.add_argument("--retries", type=int, default=0)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--env-file", type=Path)
    parser.add_argument("--hard-cap-microusd", type=int, default=PHASE_HARD_CAP_MICROUSD)
    parser.add_argument(
        "--init-ledger",
        action="store_true",
        help="Provision the single canonical phase budget ledger once (refuses if it already exists).",
    )
    parser.add_argument("--record-estimate", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


if __name__ == "__main__":
    asyncio.run(run(parse_args()))
