"""Shopping lines for a planned stretch of days: the same thing to buy, once, with where it came from.

Two ingredients join only when both the thing and the unit match. "onion, minced" and "onion, finely chopped"
are the same onions; "crushed tomatoes" and "tomatoes, diced", or cups and pounds, stay apart.
"""

import re
import unicodedata
from collections import Counter

from app.plan_quantities import format_plan_quantity, parse_plan_quantity

# What people do to it at home. Left out: words that can change what is bought, such as dried, ground, crushed (tomatoes,
# pepper), shredded, grated and crumbled (coconut, cheese), slivered (almonds) and drained (canned beans).
PREPARATION = set(
    """
    beaten chopped cored cubed cut deseeded deveined diced divided fluffed garnish halved juiced julienned
    melted minced optional patted peeled pounded pressed quartered rinsed scrubbed seeded separated serving sliced
    smashed softened squeezed stemmed taste temperature torn trimmed washed zested
    """.split()
)
# Say how or how much. Alone they don't make it preparation: "shrimp, large" is what to buy.
AROUND = set(
    """
    about and as at bite chunk cm coarsely crosswise cube desired dice extra finely for freshly from half if in inch into
    lengthwise lightly matchstick more needed of or piece plus quarter ring room roughly round serve size sized
    slice strip the thick thickly thin thinly to wedge well with
    """.split()
)
# "1/2-inch", "2 to 3 cm", "large chunks". Any other number or size, such as 2%, 80/20 or "large", says what to buy.
CUT_SIZE = re.compile(
    r"(?:\b(?:large|small|medium)\s+|[\d¼½¾⅓⅔⅛⅜⅝⅞][\d¼½¾⅓⅔⅛⅜⅝⅞\s./–-]*(?:to\s+[\d¼½¾⅓⅔⅛⅜⅝⅞\s./–-]+)?)"
    r"(?=(?:inch|cm|piece|wedge|strip|slice|chunk|cube|ring|round|quarter|dice))"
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
        "fl oz": "fluid_ounce fluid_ounces fl_oz",
        "pint": "pint pints pt pts",
        "quart": "quart quarts qt qts",
        "gallon": "gallon gallons gal gals",
        "package": "package packages pkg pkgs",
        "stick": "stick sticks",
        "sprig": "sprig sprigs",
        "stalk": "stalk stalks",
        "head": "head heads",
        "pinch": "pinch pinches",
        "": "whole",
    }.items()
    for alias in aliases.split()
}
WATER = set(
    "water cold cool warm lukewarm hot boiling ice iced tap filtered room temperature".split()
)
IRREGULAR = {
    "brownies": "brownie",
    "chilies": "chili",
    "chillies": "chili",
    "cookies": "cookie",
    "halves": "half",
    "loaves": "loaf",
}

# Bought by the piece, so two of them are "2 onions". Anything else keeps the word the recipe uses.
BY_THE_PIECE = set(
    "apple avocado banana beet breast carrot chile chili cucumber drumstick egg eggplant jalapeno leek lemon lime mango "
    "mushroom onion orange papaya parsnip peach pear pepper pineapple plum potato pumpkin radish scallion shallot tomato "
    "tortilla thigh turnip".split()
)


def _plain(text):
    decomposed = unicodedata.normalize("NFD", str(text or "").casefold())
    return "".join(c for c in decomposed if not unicodedata.combining(c)).replace("’", "'")


def _singular(word):
    if word in IRREGULAR:
        return IRREGULAR[word]
    if len(word) < 4 or not word.endswith("s") or word.endswith(("ss", "us")):
        return word
    if word.endswith("ies"):
        return f"{word[:-3]}y"
    if word.endswith("leaves"):
        return f"{word[:-3]}f"
    if word.endswith(("oes", "ches", "shes", "xes", "sses")):
        return word[:-2]
    return word[:-1]


def _words(text):
    return [_singular(word) for word in re.findall(r"[\w'%]+", _plain(text))]


def shopping_name(name):
    """The thing to buy: "onion, finely chopped" is "onion"; "tomatoes, canned" keeps its last word."""
    name = str(name or "").strip()
    head, *tail = re.split(r"[,;(]", name, maxsplit=1)
    if tail and head.strip():
        words = set(_words(CUT_SIZE.sub(" ", _plain(tail[0]))))
        if words & PREPARATION and words <= PREPARATION | AROUND:
            name = head.strip()
    return "water" if _is_water(name) else name


def _is_water(name):
    words = set(_words(name))
    return "water" in words and words <= WATER


def _plural(name):
    """ "onion, diced" is "onions, diced"; "rice" stays "rice"."""
    head = re.match(r"[^,;(]*", name).group().rstrip()
    word = re.search(r"\w+$", head)
    if not word or _plain(word.group()) not in BY_THE_PIECE:
        return name
    if re.search(
        r"\b(black|white|cayenne|ground|cracked|lemon|szechuan|sichuan) pepper$", _plain(head)
    ):
        return name  # The spice.
    ending = (
        "es" if _plain(word.group()) in ("mango", "peach", "potato", "radish", "tomato") else "s"
    )
    if word.group().isupper():
        ending = ending.upper()
    return f"{head}{ending}{name[len(head) :]}"


def shopping_key(name):
    # A name without any letters, such as an emoji, still only matches itself.
    return " ".join(_words(shopping_name(name))) or _plain(name).strip()


def _unit_key(unit):
    text = re.sub(
        r"(?<=[A-Za-z])\.", "", str(unit or "")
    ).strip()  # "fl. oz.", but not "1.5 lb bag"
    if text in ("T", "t"):  # A tablespoon and a teaspoon.
        return "tbsp" if text == "T" else "tsp"
    plain = "_".join(_plain(text).split())
    return UNITS.get(plain, _singular(plain))


def shopping_lines(items):
    """Group review items into lines. Each line lists the item positions it stands for, so it can be left out.

    "quantity" is the sum. Amounts that can't be summed, such as "2-3", are listed in "apart".
    """
    lines = {}
    for position, item in enumerate(items):
        key = (shopping_key(item["name"]) or position, _unit_key(item["unit"]))
        line = lines.setdefault(
            key,
            {
                "name": item["name"],
                "unit": item["unit"],
                "quantity": None,
                "missing": 0,
                "apart": [],
                "at_home": key[0] == "water",
                "items": [],
                "sources": [],
            },
        )
        if line["name"] != item["name"]:
            # The longer spelling is the plural: "2 onions", not "2 onion".
            line["name"] = max(shopping_name(line["name"]), shopping_name(item["name"]), key=len)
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
            line["apart"].append(str(item["quantity"]))
        else:
            line["quantity"] = format_plan_quantity(total)
    for line in lines.values():
        if (
            len(line["items"]) > 1
            and not _unit_key(line["unit"])
            and (line["apart"] or parse_plan_quantity(line["quantity"] or "0") > 1)
        ):
            line["name"] = _plural(line["name"])
        for source in line["sources"]:
            source["meals"] = len(source["meals"])
    return list(lines.values())


def lines_on_list(lines, items, grocery_items):
    """Lines already waiting on the list, and whether everything in them was put there by these same recipes."""
    waiting = {}
    for item in grocery_items:
        waiting.setdefault(shopping_key(item.name), Counter())[
            str(item.recipe_id), item.quantity, item.unit
        ] += 1
    found = []
    for position, line in enumerate(lines):
        key = shopping_key(line["name"])
        on_list = waiting.get(key)
        if key and on_list:
            # Counted by amount, so a second batch or more servings isn't taken for the first one.
            needed = Counter(
                (items[i]["recipe_id"], items[i]["quantity"], items[i]["unit"])
                for i in line["items"]
            )
            found.append({"line": position, "same_recipes": needed <= on_list})
    return found
