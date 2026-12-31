"""Shopping lines for a planned stretch of days: the same thing to buy, once, with where it came from.

Two ingredients join only when both the thing and the unit match. "onion, minced" and "onion, finely chopped"
are the same onions; "crushed tomatoes" and "tomatoes, diced", or cups and pounds, stay apart.
"""

import re
import unicodedata
from collections import Counter
from fractions import Fraction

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
# One recipe's part of a shared row: "1 1/2 cup for Rice", "some for Stew". Only its first line of notes holds these.
SHARE = rf"({NO_AMOUNT}|\d[\d ./]*)(?: ({{unit}}))? for (.+)"
ROUNDING = Fraction(1, 200)  # A share is written to two decimals at most.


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
    if amount.denominator <= 16 or amount < ROUNDING:
        return format_plan_quantity(amount)
    return f"{float(amount):.2f}".rstrip("0").rstrip(".")


def _title(title):
    """A recipe's name as a share writes it, on one line and without the mark between shares."""
    return " ".join(str(title or "").replace("·", "-").split()) or "a recipe"


def recipe_name(title):
    """What makes two copies one recipe to a shopper: a saved recipe and the one it came from have the same name.

    Nothing for a recipe without a name, which is only ever itself.
    """
    return _title(title).casefold() if str(title or "").strip() else ""


def _recipes(line, items, waiting=()):
    """The recipes a line is for: (ids, names, amounts). One recipe can have two copies or two names.

    Rows waiting on the list link copies too: a row added before a recipe was renamed has its id and another's
    name, and it must be counted once.
    """
    recipes = []
    asked = [
        (item["recipe_id"], item["recipe_title"], [item["quantity"]])
        for item in (items[i] for i in line["items"])
    ]
    for recipe_id, title, amounts in [*asked, *((row.recipe_id, row.recipe_title, []) for row in waiting)]:
        found = ({str(recipe_id)}, {recipe_name(title)} - {""}, amounts)
        apart = []
        for recipe in recipes:
            if recipe[0] & found[0] or recipe[1] & found[1]:
                found = (recipe[0] | found[0], recipe[1] | found[1], recipe[2] + found[2])
            else:
                apart.append(recipe)
        recipes = [*apart, found]
    return recipes


def _shares(line, items):
    """What each recipe needs of a line, as "1 1/2 lb for Kelaguen"."""
    needed = {}
    for item in (items[i] for i in line["items"]):
        title = _title(item["recipe_title"])
        needed.setdefault(title.casefold(), (title, []))[1].append(item["quantity"])
    shares = []
    for title, amounts in needed.values():
        total, apart = _total(amount for amount in amounts if amount is not None)
        words = " + ".join(([_readable(total)] if total is not None else []) + apart)
        unit = f" {line['unit']}" if words and line["unit"] else ""
        shares.append(f"{words or NO_AMOUNT}{unit} for {title}")
    return shares


def _notes(amounts, cooking):
    """The amounts first, on a line of their own, so nothing a recipe says can be taken for one."""
    lines = (" · ".join(amounts), " · ".join(dict.fromkeys(note for note in cooking if note)))
    notes = "\n".join(line for line in lines if line)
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
            shared = len(_recipes(line, items)) > 1
            # A sum stays a plain number, so it can still be edited, converted and moved to the pantry.
            amounts = ([line["quantity"]] if line["quantity"] else []) + line["apart"]
            unit = f" {line['unit']}" if line["unit"] else ""
            rest = [f"plus {amount}{unit}" for amount in amounts[1:]]
            missing = [MISSING_NOTE] if amounts and line["missing"] else []
            cooking = [" ".join(str(item.get("notes") or "").split()) for item in joined]
            if shared:
                shares = _shares(line, items)
                # "some for Stew" says it already; a recipe with both kinds doesn't.
                if line["missing"] > sum(share.startswith(f"{NO_AMOUNT} for") for share in shares):
                    cooking = missing + cooking
                notes = _notes(shares, cooking)
            else:
                notes = _notes(rest + missing, cooking)
            row.update(name=line["name"], quantity=amounts[0] if amounts else None, notes=notes)
            if shared:
                row.update(recipe_id=None, recipe_title=SHARED_TITLE)
        rows.append({**row, "unscaled": any(item["unscaled"] for item in joined)})
    return rows


def _read_shares(item):
    """Each recipe's part of a shared row, or nothing unless every part is certain and the row still asks for them all."""
    found = {}
    total = None
    line = str(item.notes or "").split("\n")[0]
    if line.endswith("…"):  # Cut off, so some shares are missing.
        return {}
    for part in line.split(" · "):
        # The row's own unit first ("1 14 oz can"), then the same one spelled another way.
        match = re.fullmatch(SHARE.format(unit=re.escape(item.unit or "")), part) or re.fullmatch(
            SHARE.format(unit=".+?"), part
        )
        if not match:
            return {}
        amount = None if match[1] == NO_AMOUNT else match[1].strip()
        if _unit_key(match[2]) != (_unit_key(item.unit) if amount else ""):
            return {}
        if amount is not None:
            try:
                total = (total or 0) + parse_plan_quantity(amount)
            except (ValueError, ZeroDivisionError):
                return {}
        found.setdefault(recipe_name(match[3]), []).append(amount)
    if total is not None:
        have, _ = _total([item.quantity] if item.quantity else [])
        # Someone lowered the amount: what's left can't be shared out again.
        rounded = sum("." in amount for amounts in found.values() for amount in amounts if amount)
        if have is None or have + ROUNDING * rounded < total:
            return {}
    return found


def _covered(needed, own, shared):
    """Whether the amounts waiting are enough. A second batch or more servings isn't taken for the first one."""
    if not own and not shared:
        return False
    total, apart = _total(amount for amount in needed if amount is not None)
    have, have_apart = _total(amount for amount in own + shared if amount is not None)
    # Only a share written as a decimal was rounded.
    slack = ROUNDING if any("." in amount for amount in shared if amount) else 0
    enough = total is None or (have is not None and total <= have + slack)
    # An amount nobody stated is only covered by another like it: a stated one doesn't include it.
    unstated = needed.count(None) <= (own + shared).count(None)
    return enough and unstated and Counter(apart) <= Counter(have_apart)


def lines_on_list(lines, items, grocery_items):
    """Lines already waiting on the list, and whether everything in them was put there by these same recipes.

    When that isn't certain the line is offered again: buying twice is better than leaving something out.
    """
    names = {shopping_key(item.name) for item in grocery_items}
    own, shared, waiting = {}, {}, set()
    for item in grocery_items:
        key = (shopping_key(item.name), _unit_key(item.unit))
        waiting.add((*key, item.quantity, item.notes, item.recipe_title))
        if item.recipe_id:
            own.setdefault(key, []).append(item)
        elif item.recipe_title == SHARED_TITLE:
            for title, amounts in _read_shares(item).items():
                shared.setdefault((*key, title), []).extend(amounts)
    found = []
    for position, (line, row) in enumerate(zip(lines, list_rows(items))):
        name = shopping_key(line["name"])
        if not name or name not in names:
            continue
        key = (name, _unit_key(line["unit"]))
        # The very row this line would add, as long as its recipes and all its amounts are written on it.
        same = (
            len(line["items"]) > 1
            and bool(row["recipe_title"])
            and not str(row["notes"] or "").split("\n")[0].endswith("…")
            and (
                *key,
                row["quantity"],
                row["notes"],
                row["recipe_title"],
            )
            in waiting
        )
        found.append(
            {
                "line": position,
                "same_recipes": same
                or all(
                    _covered(
                        amounts,
                        [
                            item.quantity
                            for item in own.get(key, [])
                            if str(item.recipe_id) in ids
                            or recipe_name(item.recipe_title) in titles
                        ],
                        [amount for title in titles for amount in shared.get((*key, title), [])],
                    )
                    for ids, titles, amounts in _recipes(line, items, own.get(key, []))
                    if amounts
                ),
            }
        )
    return found
