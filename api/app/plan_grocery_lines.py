"""Shopping lines for a planned stretch of days: the same thing to buy, once, with where it came from.

Two ingredients join only when both the thing and the unit match. "onion, minced" and "onion, finely chopped"
are the same onions; "crushed tomatoes" and "tomatoes, diced", or cups and pounds, stay apart.
"""

import re
import unicodedata

from app.plan_quantities import format_plan_quantity, parse_plan_quantity

# What people do to it at home. Words that change what is bought (dried, canned, ground, smoked, frozen) are not here.
PREPARATION = set(
    """
    beaten chopped cored crumbled crushed cubed cut deseeded deveined diced divided drained fluffed garnish grated
    halved juiced julienned melted minced optional patted peeled pitted pounded quartered rinsed scrubbed seeded
    separated serving shredded sliced slivered smashed softened squeezed stemmed taste temperature torn trimmed washed
    zested
    """.split()
)
# Say how or how much. Alone they don't make it preparation: "shrimp, large" is what to buy.
AROUND = set(
    """
    about and as at bite chunk cm coarsely crosswise cube desired extra finely for freshly from half if in inch into
    large lengthwise lightly matchstick more needed of or piece plus quarter ring room roughly round serve sized slice
    small strip the thick thickly thin thinly to wedge well with
    """.split()
)
UNITS = {
    alias: unit
    for unit, aliases in {
        "tbsp": "tbsp tbsps tablespoon tablespoons",
        "tsp": "tsp tsps teaspoon teaspoons",
        "cup": "cup cups c",
        "oz": "oz ounce ounces",
        "lb": "lb lbs pound pounds",
        "g": "g gram grams",
        "kg": "kg kilogram kilograms",
        "ml": "ml milliliter milliliters millilitre millilitres",
        "l": "l liter liters litre litres",
        "clove": "clove cloves",
        "can": "can cans",
        "slice": "slice slices",
        "piece": "piece pieces",
        "bunch": "bunch bunches",
        "pint": "pint pints",
        "quart": "quart quarts",
        "gallon": "gallon gallons",
        "stick": "stick sticks",
        "sprig": "sprig sprigs",
        "stalk": "stalk stalks",
        "head": "head heads",
        "pinch": "pinch pinches",
        "": "whole",
    }.items()
    for alias in aliases.split()
}
WATER = re.compile(
    r"(?:(?:cold|cool|warm|lukewarm|hot|boiling|ice|iced|tap|filtered|room|temperature)\s+)*water"
)


def _plain(text):
    decomposed = unicodedata.normalize("NFD", str(text or "").casefold())
    return "".join(c for c in decomposed if not unicodedata.combining(c)).replace("’", "'")


def _singular(word):
    if len(word) < 4 or not word.endswith("s") or word.endswith(("ss", "us")):
        return word
    if word.endswith("ies"):
        return f"{word[:-3]}y"
    if word.endswith("leaves"):
        return f"{word[:-3]}f"
    if word.endswith(("oes", "ches", "shes", "xes", "sses")):
        return word[:-2]
    return word[:-1]


def shopping_name(name):
    """The thing to buy: "onion, finely chopped" is "onion"; "tomatoes, canned" keeps its last word."""
    name = str(name or "").strip()
    head, separator, tail = name.partition(",")
    if separator and head.strip():
        words = {_singular(word) for word in re.findall(r"[a-z]+", _plain(tail))}
        if words & PREPARATION and words <= PREPARATION | AROUND:
            return head.strip()
    return name


def shopping_key(name):
    return " ".join(_singular(word) for word in re.findall(r"[\w']+", _plain(shopping_name(name))))


def _unit_key(unit):
    plain = _plain(unit).strip().rstrip(".")
    return UNITS.get(plain, plain)


def shopping_lines(items):
    """Group review items into lines. Each line lists the item positions it stands for, so it can be left out."""
    lines = {}
    for position, item in enumerate(items):
        key = (shopping_key(item["name"]), _unit_key(item["unit"]))
        line = lines.setdefault(
            key,
            {
                "name": item["name"],
                "unit": item["unit"],
                "quantity": None,
                "missing": 0,
                "uncombined": 0,
                "at_home": bool(WATER.fullmatch(key[0])),
                "items": [],
                "sources": [],
            },
        )
        if line["name"] != item["name"]:
            line["name"] = shopping_name(line["name"])
        line["items"].append(position)
        source = next((s for s in line["sources"] if s["recipe_id"] == item["recipe_id"]), None)
        if not source:
            source = {
                "recipe_id": item["recipe_id"],
                "recipe_title": item["recipe_title"],
                "meals": [],
            }
            line["sources"].append(source)
        if item["meal"] not in source["meals"]:
            source["meals"].append(item["meal"])
        if item["quantity"] is None:
            line["missing"] += 1
            continue
        try:
            total = parse_plan_quantity(line["quantity"] or "0") + parse_plan_quantity(
                item["quantity"]
            )
        except (ValueError, ZeroDivisionError):
            line["uncombined"] += 1
        else:
            line["quantity"] = format_plan_quantity(total)
    for line in lines.values():
        for source in line["sources"]:
            source["meals"] = len(source["meals"])
    return list(lines.values())


def lines_on_list(lines, grocery_items):
    """Lines that are already waiting on the list, and whether the same recipes put them there."""
    waiting = {}
    for item in grocery_items:
        waiting.setdefault(shopping_key(item.name), set()).add(
            str(item.recipe_id) if item.recipe_id else None
        )
    found = []
    for position, line in enumerate(lines):
        recipes = waiting.get(shopping_key(line["name"]))
        if recipes:
            found.append(
                {
                    "line": position,
                    "same_recipes": {source["recipe_id"] for source in line["sources"]} <= recipes,
                }
            )
    return found
