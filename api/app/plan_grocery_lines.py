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


# The list groups its rows by recipe, so a row that several recipes need gets a group of its own.
SHARED_TITLE = "For more than one recipe"
NO_AMOUNT = "some"
MISSING_NOTE = "plus some with no amount given"
NOTES_LIMIT = 255  # grocery_items.notes


def _total(amounts):
    """The sum of the amounts that can be added, and the rest as written."""
    total, apart = None, []
    for amount in amounts:
        try:
            total = (total or 0) + parse_plan_quantity(amount)
        except (ValueError, ZeroDivisionError):
            apart.append(str(amount).strip())
    return total, apart


def _readable(amount):
    """Scaled servings can leave 35/24 of a cup, which is 1.46 to a shopper."""
    if amount.denominator in (1, 2, 3, 4, 8):
        return format_plan_quantity(amount)
    return f"{float(amount):.2f}".rstrip("0").rstrip(".")


def _needed(line, items):
    """Each recipe's part of a line, by title: a list row has room for a name, not an id."""
    needed = {}
    for item in (items[i] for i in line["items"]):
        title = str(item["recipe_title"] or "").strip() or "a recipe"
        ids, amounts = needed.setdefault(title, (set(), []))
        ids.add(str(item["recipe_id"]))
        amounts.append(item["quantity"])
    return needed


def _shares(line, items):
    """What each recipe needs of a line, as "1 1/2 lb for Kelaguen"."""
    shares = []
    for title, (_, amounts) in _needed(line, items).items():
        total, apart = _total(amount for amount in amounts if amount is not None)
        words = " + ".join(([_readable(total)] if total is not None else []) + apart)
        unit = f" {line['unit']}" if words and line["unit"] else ""
        shares.append(f"{words or NO_AMOUNT}{unit} for {title}")
    return shares


def _notes(parts):
    notes = " · ".join(dict.fromkeys(part for part in parts if part))
    return (notes if len(notes) <= NOTES_LIMIT else f"{notes[: NOTES_LIMIT - 1]}…") or None


def list_rows(items):
    """One list row for each line the review shows, so "Add 22 items" adds 22 and one tick is the whole amount.

    A line with a single ingredient is saved as the recipe wrote it.
    """
    rows = []
    for line in shopping_lines([{**item, "meal": 0} for item in items]):
        joined = [items[i] for i in line["items"]]
        row = {
            key: joined[0].get(key)
            for key in ("name", "quantity", "unit", "notes", "recipe_id", "recipe_title")
        }
        if len(joined) > 1:
            shared = len(line["sources"]) > 1
            # A sum stays a plain number, so it can still be edited, converted and moved to the pantry.
            amounts = ([line["quantity"]] if line["quantity"] else []) + line["apart"]
            quantity = amounts[0] if amounts else None
            unit = f" {line['unit']}" if line["unit"] else ""
            row.update(
                name=line["name"],
                quantity=quantity,
                notes=_notes(
                    [f"plus {amount}{unit}" for amount in amounts[1:]]
                    + ([MISSING_NOTE] if amounts and line["missing"] else [])
                    + (_shares(line, items) if shared else [])
                    + [str(item.get("notes") or "").strip() for item in joined]
                ),
            )
            if shared:
                row.update(recipe_id=None, recipe_title=SHARED_TITLE)
        rows.append({**row, "unscaled": any(item["unscaled"] for item in joined)})
    return rows


def _stated(amount, unit):
    return amount.removesuffix(f" {unit}") if unit else amount


def _supply(grocery_items):
    """What recipes already put on the list: (thing, unit, recipe) to its amounts, None where none was given."""
    supply = {}
    for item in grocery_items:
        key, unit = shopping_key(item.name), _unit_key(item.unit)
        if item.recipe_id:
            waiting = supply.setdefault((key, unit, str(item.recipe_id)), [])
            waiting.append(item.quantity)
            # "plus 2-3 tbsp", which couldn't be added to the row's own amount.
            waiting.extend(
                _stated(part.removeprefix("plus "), item.unit)
                for part in str(item.notes or "").split(" · ")
                if part.startswith("plus ") and part != MISSING_NOTE
            )
        elif item.recipe_title == SHARED_TITLE:
            for share in str(item.notes or "").split(" · "):
                amount, found, title = share.partition(" for ")
                if found:
                    stated = _stated(amount, item.unit)
                    supply.setdefault((key, unit, f"title:{title}"), []).extend(
                        [None] if stated == NO_AMOUNT else stated.split(" + ")
                    )
    return supply


def _covered(needed, waiting):
    """Whether the amounts waiting are enough. A second batch or more servings isn't taken for the first one."""
    if not waiting:
        return False
    total, apart = _total(amount for amount in needed if amount is not None)
    have, have_apart = _total(amount for amount in waiting if amount is not None)
    # A share is written to two decimals at most.
    enough = total is None or (have is not None and have * 51 >= total * 50)
    return enough and Counter(apart) <= Counter(have_apart)


def lines_on_list(lines, items, grocery_items):
    """Lines already waiting on the list, and whether everything in them was put there by these same recipes."""
    names = {shopping_key(item.name) for item in grocery_items}
    supply = _supply(grocery_items)
    found = []
    for position, line in enumerate(lines):
        key = shopping_key(line["name"])
        if not key or key not in names:
            continue
        unit = _unit_key(line["unit"])
        found.append(
            {
                "line": position,
                "same_recipes": all(
                    _covered(
                        amounts,
                        [
                            amount
                            for source in (*ids, f"title:{title}")
                            for amount in supply.get((key, unit, source), [])
                        ],
                    )
                    for title, (ids, amounts) in _needed(line, items).items()
                ),
            }
        )
    return found
