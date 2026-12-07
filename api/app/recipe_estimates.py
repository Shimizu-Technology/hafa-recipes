"""Keep optional culinary estimates separate from facts supplied by a source."""

from __future__ import annotations

import re
from collections import Counter
from copy import deepcopy
from fractions import Fraction

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

_NULLISH = {"", "null", "none", "n/a", "not stated", "unknown"}
ESTIMATE_ONLY_WARNING = "AI-estimated amounts are marked."
_VULGAR_FRACTIONS = {
    "¼": "1/4",
    "½": "1/2",
    "¾": "3/4",
    "⅓": "1/3",
    "⅔": "2/3",
    "⅛": "1/8",
    "⅜": "3/8",
    "⅝": "5/8",
    "⅞": "7/8",
}
_FLEXIBLE = ("to taste", "as needed", "as desired", "for garnish", "optional")
# A diagnostic names the source, then says something is missing. One pattern
# with ``.*`` between the two is quadratic on repeated subjects ("source " * N),
# so each half is matched on its own and `is_diagnostic_note` joins them.
_DIAGNOSTIC_SUBJECT = re.compile(
    r"\b(?:(?:the )?(?:source|description|caption|transcript|video|image)|extraction|extracted from)\b",
    re.I,
)
_DIAGNOSTIC_GAP = re.compile(
    r"\b(?:does not (?:provide|include|contain)|could not|not (?:provided|available|stated)|"
    r"missing|limited (?:metadata|information)|no (?:clear|full|complete))\b",
    re.I,
)
_INCOMPLETE = re.compile(
    r"\b(?:does not (?:provide|include|contain)|missing|no (?:full|complete)|without)\b"
    r".{0,140}\b(?:ingredient list|ingredients|(?:detailed |cooking )?instructions|cooking method)\b",
    re.I | re.S,
)


def is_diagnostic_note(sentence: str) -> bool:
    """True when a subject word is followed, later in the text, by a gap phrase.

    The earliest subject leaves the most text for a gap phrase, so one search
    for each half is enough and the cost stays linear in the sentence length.
    """
    subject = _DIAGNOSTIC_SUBJECT.search(sentence)
    return bool(subject and _DIAGNOSTIC_GAP.search(sentence, subject.end()))


# Narrow compatibility rule for diagnostic notes emitted by older extractors.
# Avoid classifying ordinary recipe tips or human-authored recipes by keywords.
# The optional lead-in starts at a non-space so a long whitespace run has one
# way to match; the old `\s+(?:.{0,250}\s)?` retried the lead-in at every space.
LEGACY_INCOMPLETE_PATTERN = (
    r"^(?:the )?(?:description|caption|transcript|source)\s+(?:\S.{0,249}\s)?"
    r"(?:does not provide a (?:full|complete) ingredient list|"
    r"does not (?:include|contain) (?:the )?(?:ingredients|cooking instructions)|"
    r"provides only a (?:dish )?description)(?:\W|$)"
)
LEGACY_INCOMPLETE_SQL_PATTERN = "(?is)" + LEGACY_INCOMPLETE_PATTERN


def source_is_incomplete(extracted: dict | None, *, extraction_method: str | None = None) -> bool:
    """Recognize explicit incompleteness and known older extractor diagnostics."""
    if not isinstance(extracted, dict):
        return False
    if extracted.get("sourceIncomplete") is True:
        return True
    notes = extracted.get("notes")
    return bool(
        extraction_method not in (None, "manual")
        and isinstance(notes, str)
        and re.search(LEGACY_INCOMPLETE_PATTERN, notes.strip(), re.I | re.S)
    )


class QuantityEstimate(BaseModel):
    """An approximate amount, never a transcription of a source measurement."""

    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    quantity: str = Field(min_length=1, max_length=30)
    unit: str | None = Field(default=None, max_length=40)
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("quantity")
    @classmethod
    def positive_amount(cls, value: str) -> str:
        """Accept a single positive number or fraction, not arbitrary prose."""
        return _positive_amount(value)


class SiteSuggestion(BaseModel):
    """An amount read from a recipe page linked in the post, offered but never applied."""

    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)
    quantity: str = Field(min_length=1, max_length=30)
    unit: str | None = Field(default=None, max_length=40)
    site: str = Field(min_length=3, max_length=253, pattern=r"^[a-z0-9-]+(?:\.[a-z0-9-]+)+$")

    @field_validator("quantity")
    @classmethod
    def positive_amount(cls, value: str) -> str:
        """Ranges and prose stay on the page; only a single amount is offered."""
        return _positive_amount(value)


def _positive_amount(value: str) -> str:
    value = value.replace("⁄", "/")
    for glyph, fraction in _VULGAR_FRACTIONS.items():
        if value.endswith(glyph):
            prefix = value[:-1].strip()
            value = f"{prefix} {fraction}" if prefix else fraction
            break
    if not re.fullmatch(r"(?:\d+(?:\.\d+)?|\d+/\d+|\d+ \d+/\d+)", value):
        raise ValueError("Estimate must be a positive number or fraction")
    try:
        amount = sum(Fraction(part) for part in value.split())
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError("Invalid estimated amount") from exc
    if amount <= 0 or amount > 100_000:
        raise ValueError("Estimated amount is outside supported bounds")
    return value


def has_source_quantity(ingredient: dict) -> bool:
    """Recognize source amounts, including explicitly flexible instructions."""
    quantity = ingredient.get("quantity")
    if quantity is not None and str(quantity).strip().lower() not in _NULLISH:
        return True
    text = " ".join(str(ingredient.get(key) or "") for key in ("name", "unit", "notes")).lower()
    return any(phrase in text for phrase in _FLEXIBLE)


def valid_quantity_estimate(ingredient: dict) -> dict | None:
    """Validate public estimate metadata without accepting hidden provider fields."""
    if has_source_quantity(ingredient) or not str(ingredient.get("name") or "").strip():
        return None
    try:
        return QuantityEstimate.model_validate(ingredient.get("quantityEstimate")).model_dump()
    except ValidationError:
        return None


def valid_site_suggestion(ingredient: dict) -> dict | None:
    """Offer a linked-site amount only while the ingredient has no source amount."""
    if has_source_quantity(ingredient) or not str(ingredient.get("name") or "").strip():
        return None
    try:
        return SiteSuggestion.model_validate(ingredient.get("siteSuggestion")).model_dump()
    except ValidationError:
        return None


def drop_site_suggestions(recipe: dict | None) -> dict | None:
    """Remove site suggestions from a draft; only the server's linked-page fetch adds them."""
    for record in [recipe, *((recipe or {}).get("components") or [])]:
        if not isinstance(record, dict):
            continue
        for ingredient in record.get("ingredients") or []:
            if isinstance(ingredient, dict):
                ingredient.pop("siteSuggestion", None)
    return recipe


def _ingredient_identity(ingredient: dict) -> str:
    return " ".join(str(ingredient.get("name") or "").casefold().split())


def _keep_stored_site_suggestions(old: dict, new: dict) -> None:
    """Keep a suggestion only as the server stored it, on the ingredient it was offered for.

    Identity is (component name, ingredient name): page amounts were matched
    within one component, so a suggestion never follows an ingredient into a
    different part of the recipe. A client may echo a stored suggestion or
    omit it (older clients); it may not add one, alter its amount, unit or
    site, move it, or carry it to a renamed ingredient. A name that repeats
    within a part keeps no suggestion, as at import time. A site amount does not
    depend on servings or steps.
    """

    def keyed(recipe: dict):
        for component in recipe.get("components") or []:
            if not isinstance(component, dict):
                continue
            part = " ".join(str(component.get("name") or "").casefold().split())
            for item in component.get("ingredients") or []:
                if isinstance(item, dict):
                    yield (part, _ingredient_identity(item)), item

    old_rows = list(keyed(old))
    new_rows = list(keyed(new))
    old_counts = Counter(key for key, _ in old_rows)
    new_counts = Counter(key for key, _ in new_rows)
    stored: dict[tuple, dict] = {}
    for key, item in old_rows:
        if old_counts[key] == 1 and (suggestion := valid_site_suggestion(item)):
            stored[key] = suggestion
    for key, after in new_rows:
        # An amount was matched to one unambiguous ingredient. Once the name
        # repeats in a part, it no longer says which row the amount is for.
        if new_counts[key] > 1:
            after.pop("siteSuggestion", None)
        elif "siteSuggestion" in after:
            if key not in stored or valid_site_suggestion(after) != stored[key]:
                after.pop("siteSuggestion")
        elif key in stored:
            after["siteSuggestion"] = dict(stored[key])


def normalize_recipe_estimates(
    extracted: dict, *, clean_import_notes: bool = False, infer_source_incomplete: bool = True
) -> dict:
    """Normalize imports without replacing source quantities or fabricating gaps."""
    result = deepcopy(extracted)
    diagnostics: list[str] = []
    if clean_import_notes:
        components = [item for item in result.get("components") or [] if isinstance(item, dict)]
        note_records = [result, *components, *(result.get("ingredients") or [])]
        note_records.extend(
            item for component in components for item in component.get("ingredients") or []
        )
        for record in note_records:
            if not isinstance(record, dict):
                continue
            notes = record.get("notes")
            if not isinstance(notes, str):
                continue
            useful: list[str] = []
            removed = False
            for sentence in re.split(
                r"(?<=[.!?;])\s+|,\s+(?=(?:add|bake|beat|blend|boil|chill|cook|cool|cover|"
                r"fold|freeze|keep|knead|mix|refrigerate|rest|roast|roll|serve|simmer|stir|"
                r"store|use|whisk)\b)",
                notes.strip(),
                flags=re.I,
            ):
                if is_diagnostic_note(sentence):
                    diagnostics.append(sentence)
                    removed = True
                elif re.fullmatch(
                    r"(?:the )?(?:amount|quantity|measurement)(?: (?:is|was))? "
                    r"(?:omitted|not (?:stated|provided|specified))"
                    r"(?: (?:in|by|from) (?:the )?(?:source|recipe|video|caption|text))?[.!?;]?",
                    sentence,
                    re.I,
                ):
                    # Missing amounts already have located review issues; this
                    # sentence is not a separate cooking tip or source warning.
                    removed = True
                elif not sentence or re.fullmatch(
                    r"(?:no (?:additional |specific )?notes(?: (?:provided|available))?|n/a|none)[.!]?",
                    sentence,
                    re.I,
                ):
                    removed = True
                else:
                    useful.append(sentence)
            if removed:
                record["notes"] = " ".join(useful) or None
    if result.get("confidenceWarning") == ESTIMATE_ONLY_WARNING:
        # Estimated amounts already have located review issues. Avoid turning
        # their summary into a second unrelated acknowledgment requirement.
        result["confidenceWarning"] = None
        result["lowConfidence"] = False
    if diagnostics:
        result["lowConfidence"] = True
        if not result.get("confidenceWarning"):
            result["confidenceWarning"] = diagnostics[0][:500]
        if infer_source_incomplete and any(_INCOMPLETE.search(note) for note in diagnostics):
            result["sourceIncomplete"] = True
    incomplete = result.get("sourceIncomplete") is True
    if "sourceIncomplete" in result:
        result["sourceIncomplete"] = incomplete
    had_estimates = False
    for record in [result, *(result.get("components") or [])]:
        if not isinstance(record, dict):
            continue
        for ingredient in record.get("ingredients") or []:
            if not isinstance(ingredient, dict):
                continue
            had_estimates = had_estimates or "quantityEstimate" in ingredient or "siteSuggestion" in ingredient
            estimate = None if incomplete else valid_quantity_estimate(ingredient)
            if estimate is not None:
                ingredient["quantityEstimate"] = estimate
            else:
                ingredient.pop("quantityEstimate", None)
            # A linked page states its amounts, so they stay offered even when
            # our own source is incomplete; they never become source amounts.
            suggestion = valid_site_suggestion(ingredient)
            if suggestion is not None:
                ingredient["siteSuggestion"] = suggestion
            else:
                ingredient.pop("siteSuggestion", None)
    if had_estimates and result.get("components"):
        # Released clients consume the flat list: preserve the same source facts
        # and estimate annotations on both views of an imported ingredient.
        result["ingredients"] = [
            ingredient
            for component in result["components"]
            if isinstance(component, dict)
            for ingredient in component.get("ingredients") or []
        ]
    return result


def preserve_unchanged_estimates(old: dict, new: dict) -> dict:
    """Carry old-client omissions only while all cooking dependencies are unchanged."""
    result = deepcopy(new)

    def records(recipe: dict) -> list[dict]:
        return [
            item
            for component in recipe.get("components") or []
            for item in component.get("ingredients") or []
        ]

    def basis(recipe: dict) -> tuple:
        return (
            recipe.get("servings"),
            tuple(
                (
                    component.get("name"),
                    tuple(component.get("steps") or []),
                    tuple(
                        tuple(
                            str(item.get(key) or "").strip()
                            for key in ("name", "quantity", "unit", "notes")
                        )
                        for item in component.get("ingredients") or []
                    ),
                )
                for component in recipe.get("components") or []
            ),
        )

    unchanged = basis(old) == basis(result)
    for before, after in zip(records(old), records(result)):
        if unchanged and "quantityEstimate" not in after and valid_quantity_estimate(before):
            after["quantityEstimate"] = valid_quantity_estimate(before)
    _keep_stored_site_suggestions(old, result)
    if not unchanged:
        for ingredient in records(result):
            ingredient.pop("quantityEstimate", None)
    # A title/tag edit cannot clear a source-completeness warning. Deliberate
    # ingredient/method changes can form a new human-authored cooking basis.
    if old.get("sourceIncomplete") is True:

        def structure(recipe: dict) -> tuple:
            return (
                tuple(
                    sorted(
                        str(step).strip().casefold()
                        for component in recipe.get("components") or []
                        for step in component.get("steps") or []
                    )
                ),
                tuple(
                    sorted(
                        str(item.get("name") or "").strip().casefold() for item in records(recipe)
                    )
                ),
            )

        result["sourceIncomplete"] = structure(old) == structure(result)
    result["ingredients"] = records(result)
    return normalize_recipe_estimates(result)
