"""What really changed between two saved copies of a recipe, for Version History."""

from collections import Counter


def plain(value: object) -> str:
    """Missing, null and blank all mean "nothing here", and 2, 2.0 and "2" are one amount."""
    if value is None or isinstance(value, bool):
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).strip()
    return "" if text.lower() == "null" else text


def _lines_by_name(ingredients: list | None) -> dict[str, tuple[str, Counter]]:
    """Each name as written, with the lines that have it: salt can be in a recipe twice."""
    found: dict[str, tuple[str, Counter]] = {}
    for ingredient in ingredients or []:
        name = plain(ingredient.get("name"))
        _, lines = found.setdefault(name.lower(), (name, Counter()))
        # Only what a person can read on the line. Costs, guessed amounts and suggestions are the app's own.
        lines[(name, *(plain(ingredient.get(field)) for field in ("quantity", "unit", "notes")))] += 1
    return found


def ingredient_name_changes(old: list | None, new: list | None) -> tuple[list[str], list[str], list[str]]:
    """Names added, removed and modified, each in recipe order."""
    before, after = _lines_by_name(old), _lines_by_name(new)
    return (
        [name for key, (name, _) in after.items() if key not in before],
        [name for key, (name, _) in before.items() if key not in after],
        [name for key, (name, lines) in after.items() if key in before and lines != before[key][1]],
    )


def changed_times(old: dict | None, new: dict | None) -> list[str]:
    """Which of prep, cook and total differ. An empty time and no time are the same."""
    return [key for key in ("prep", "cook", "total") if plain((old or {}).get(key)) != plain((new or {}).get(key))]


def nutrition_facts(extracted: dict) -> dict:
    """The facts that are filled in: a save writes null beside each fact a recipe doesn't have."""
    per_serving = (extracted.get("nutrition") or {}).get("perServing") or {}
    return {key: value for key, value in per_serving.items() if value is not None}
