"""What really changed between two saved copies of a recipe, for Version History.

Old copies hold whatever an import once saved: text where a list or an object belongs, or null. Writing this line
must never be what stops a recipe from being saved, so anything unreadable here counts as empty.
"""

import re
from collections import Counter


def plain(value: object) -> str:
    """Missing, null and blank all mean "nothing here", and 2, 2.0 and "2" are one amount."""
    if value is None or isinstance(value, bool):
        return ""
    text = re.sub(r"^(\d+)\.0+$", r"\1", str(value).strip())
    return "" if text.lower() == "null" else text


def as_list(value: object) -> list:
    return value if isinstance(value, list) else []


def as_dict(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def _lines_by_name(ingredients: object) -> dict[str, tuple[str, Counter]]:
    """Each name as written, with the lines that have it: salt can be in a recipe twice."""
    found: dict[str, tuple[str, Counter]] = {}
    for ingredient in as_list(ingredients):
        ingredient = {"name": ingredient} if isinstance(ingredient, str) else as_dict(ingredient)
        name = plain(ingredient.get("name"))
        details = tuple(plain(ingredient.get(field)) for field in ("quantity", "unit", "notes"))
        if not name and not any(details):
            continue
        name = name or "one with no name"
        _, lines = found.setdefault(name.lower(), (name, Counter()))
        # Only what a person can read on the line. Costs, guessed amounts and suggestions are the app's own.
        lines[(name, *details)] += 1
    return found


def ingredient_name_changes(old: object, new: object) -> tuple[list[str], list[str], list[str]]:
    """Names added, removed and modified, each in recipe order."""
    before, after = _lines_by_name(old), _lines_by_name(new)
    return (
        [name for key, (name, _) in after.items() if key not in before],
        [name for key, (name, _) in before.items() if key not in after],
        [name for key, (name, lines) in after.items() if key in before and lines != before[key][1]],
    )


def changed_times(old: object, new: object) -> list[str]:
    """Which of prep, cook and total differ. An empty time and no time are the same."""
    return [key for key in ("prep", "cook", "total") if plain(as_dict(old).get(key)) != plain(as_dict(new).get(key))]


def nutrition_facts(extracted: dict) -> dict:
    """The facts that are filled in: a save writes null beside each fact a recipe doesn't have."""
    per_serving = as_dict(as_dict(extracted.get("nutrition")).get("perServing"))
    return {key: plain(value) for key, value in per_serving.items() if plain(value)}
