"""What a stretch of the plan still needs, once what's already on the grocery list is counted.

The list doesn't say which day a row was for. So a row counts first for the recipe it was added for, in date order:
last Wednesday's onion is not this Saturday's. What's left over can go to another recipe, unless a later meal needs it.
Amounts that can't be compared are never guessed.
"""

import re
from collections import Counter
from dataclasses import dataclass
from datetime import date
from fractions import Fraction

from app.grocery_measure import CHST
from app.plan_grocery_lines import (
    MISSING_NOTE,
    NO_AMOUNT,
    ROUNDING,
    SHARED_TITLE,
    _plural,
    _readable,
    _recipes,
    _total,
    _unit_key,
    recipe_name,
    shopping_key,
    shopping_lines,
)

# How a shared row writes one recipe's part: "1 1/2 cup for Rice", "2 + 2-3 cup + some for Stew", "some for Soup".
AMOUNT = r"\d(?:[\d./–-]| (?=[\d–-])| to (?=\d))*"


@dataclass
class _Portion:
    """What one list row holds for one recipe, or for nobody in particular."""

    kind: str  # "number", "range" (text that can't be added), "some", or "odd": it can't be compared at all.
    checked: bool
    day: date | None
    left: Fraction = Fraction(0)
    text: str = ""
    rounded: bool = False


def _amount(text):
    """(kind, number, text) of an amount as a row or a share writes it."""
    text = str(text or "").strip()
    if not text or text == NO_AMOUNT:
        return "some", Fraction(0), ""
    number, apart = _total([text])
    return ("range", Fraction(0), text) if apart else ("number", max(number, Fraction(0)), text)


def _share(part, unit):
    """One recipe's part of a shared row: the amounts, the unit, "+ some" and the recipe."""
    # The row's own unit first, then the same one spelled another way: "1 1/2 cup", or "1" and then "14 oz can".
    found = []
    for amount, unit_words in ((AMOUNT, re.escape(unit or "")), (AMOUNT, ".+?"), (f"{AMOUNT}?", ".+?")):
        amounts = rf"{NO_AMOUNT}|{amount}(?: \+ {amount})*"
        match = re.fullmatch(rf"({amounts})(?: ({unit_words}))?( \+ {NO_AMOUNT})? for (.+)", part)
        found += [match] if match else []
    return next((match for match in found if _unit_key(match[2]) == _unit_key(unit)), found[0] if found else None)


def _shared_parts(row):
    """[(recipe name, amounts)] of a shared row, or None when it doesn't say who it's for.

    Amounts are None when that part can't be relied on any more: someone lowered the row or changed its unit.
    """
    line = str(row.notes or "").split("\n")[0]
    if line.endswith("…"):  # Cut off: it could be for anyone.
        return None
    parts = []
    for part in line.split(" · "):
        match = _share(part, row.unit)
        if match:
            amounts = [_amount(amount) for amount in match[1].split(" + ")]
            stated = match[1] != NO_AMOUNT
            if _unit_key(match[2]) != (_unit_key(row.unit) if stated else ""):
                amounts = None
            elif match[3]:
                amounts.append(_amount(None))
            parts.append((recipe_name(match[4]), amounts))
        elif " for " in part:  # An amount in words. Its recipe's name can have a "for" in it too.
            names = part.split(" for ")
            parts += [(recipe_name(" for ".join(names[n:])), None) for n in range(1, len(names))]
        else:
            return None
    written = [amount for _, amounts in parts for amount in amounts or []]
    numbers = [(number, text) for kind, number, text in written if kind == "number"]
    kind, have, text = _amount(row.quantity)
    if numbers:
        rounded = ROUNDING * sum("." in text for _, text in numbers)
        edited = kind != "number" or have + rounded < sum(number for number, _ in numbers)
    else:
        edited = text != next((text for kind, _, text in written if kind == "range"), "")
    return [(name, None if edited else amounts) for name, amounts in parts]


def _own_amounts(row):
    """A recipe's own row, with the amounts that couldn't be added to it: "plus 2-3 tbsp"."""
    amounts = [_amount(row.quantity)]
    unit = f" {row.unit}" if row.unit else ""
    for part in str(row.notes or "").split("\n")[0].split(" · "):
        if part == MISSING_NOTE:
            amounts.append(_amount(None))
        elif part.startswith("plus ") and part.endswith(unit) and re.fullmatch(AMOUNT, part[5 : len(part) - len(unit)]):
            extra = _amount(part[5 : len(part) - len(unit)])
            # A plain number is the recipe talking ("plus 2 tbsp"): the list would have added it up.
            amounts += [extra] if extra[0] == "range" else []
    return amounts


def _portions(row, amounts):
    day = row.created_at.astimezone(CHST).date() if row.created_at else None
    if amounts is None:
        return [_Portion("odd", row.checked, day)]
    return [_Portion(kind, row.checked, day, number, text, "." in text) for kind, number, text in amounts]


def _is_typed(row):
    """Typed in by someone, for no recipe in particular."""
    return not row.recipe_id and not str(row.recipe_title or "").strip()


class _Need:
    """One recipe's part of a line: what it asks for, and what the list holds for it."""

    def __init__(self, ids, titles, amounts, items):
        self.ids, self.titles, self.items = ids, titles, items
        total, apart = _total(amount for amount in amounts if amount is not None)
        self.total, self.apart, self.missing = total or Fraction(0), Counter(apart), None in amounts
        self.wants_some = self.missing
        self.portions, self.touched, self.unclear = [], False, False

    def owns(self, recipe_id, title):
        return (bool(recipe_id) and str(recipe_id) in self.ids) or recipe_name(title) in self.titles

    def numbers(self):
        return [p for p in self.portions if p.kind == "number" and p.left]

    def unmet(self):
        return bool(self.total or self.apart or self.missing)

    def amounts_of(self, meals, name, unit):
        """(date, number, ranges) of this recipe's other planned meals."""
        for day, items in meals:
            total, apart = _total(
                item["quantity"]
                for item in items
                if item["quantity"] is not None
                and self.owns(item["recipe_id"], item["recipe_title"])
                and shopping_key(item["name"]) == name
                and _unit_key(item["unit"]) == unit
            )
            if total or apart:
                yield day, total or Fraction(0), Counter(apart)


class _Tally:
    """How much of a line is there already, still open and checked off."""

    def __init__(self):
        self.used = {False: Fraction(0), True: Fraction(0)}
        self.seen = {False: False, True: False}
        self.exact = True  # Everything counted was a number.

    def note(self, portion, exact=False):
        self.seen[portion.checked] = True
        self.exact = self.exact and exact

    def take(self, portions, need):
        """What's still needed after using these up."""
        slack = Fraction(0)
        for portion in sorted(portions, key=lambda p: p.checked):
            used = min(portion.left, need)
            if used:
                _use(portion, used)
                need -= used
                self.used[portion.checked] += used
                self.note(portion, exact=True)
                slack += ROUNDING if portion.rounded else 0
        return need if need > slack else Fraction(0)

    def checked(self):
        return None if not self.seen[True] else "some" if self.seen[False] else "all"


def _use(portion, amount):
    portion.left -= amount
    if portion.rounded and portion.left <= ROUNDING:  # Dust from writing 1.46 for 35/24.
        portion.left = Fraction(0)


def _set_aside(need, earlier, later, name, unit):
    """Take out what this recipe's earlier meals used. Returns a step that keeps what later ones will need."""

    def eat(number, apart, portions):
        for portion in sorted(portions, key=lambda p: (p.day or date.min, not p.checked)):
            if portion.kind == "number" and number:
                used = min(portion.left, number)
                number -= used
                _use(portion, used)
            elif portion.kind == "range" and apart[portion.text] > 0:
                apart[portion.text] -= 1
                need.portions.remove(portion)

    for day, number, apart in need.amounts_of(earlier, name, unit):
        eat(number, apart, [p for p in need.portions if p.day is None or p.day <= day])
        # Bought before that meal, in an amount nobody can set against it: gone by now.
        need.portions = [
            p
            for p in need.portions
            if not (p.checked and p.day and p.day <= day)
            or p.kind == "number"
            or (p.kind == "some" and need.wants_some)
        ]
    return lambda: [eat(number, Counter(), need.portions) for _, number, _ in need.amounts_of(later, name, unit)]


def _use_own(need, tally):
    left = tally.take(need.numbers(), need.total)
    need.touched = left != need.total
    need.total = left
    for portion in sorted(need.portions, key=lambda p: p.checked):
        if portion.kind == "range" and need.apart[portion.text] > 0:
            need.apart[portion.text] -= 1
            need.portions.remove(portion)
        elif portion.kind == "some" and need.missing:  # Some is some, however often it's cooked.
            need.missing = False
        else:
            continue
        need.touched = True
        tally.note(portion)
    need.apart = +need.apart


def _cannot_compare(need):
    """This recipe's portions that may be what it still lacks."""
    if need.total or need.apart:
        return [
            p
            for p in need.portions
            if p.kind in ("odd", "range") or (p.kind == "some" and not need.wants_some) or (p.left and not need.total)
        ]
    # Only some with no amount: whatever is there for this recipe may do, if its earlier meals left any.
    return [p for p in need.portions if p.kind != "number" or p.left]


def _amounts(need):
    """A recipe's ingredient again, in the amounts still needed."""
    if not need.touched:
        return need.items
    item = need.items[0]
    name = _plural(item["name"]) if need.total > 1 and not _unit_key(item["unit"]) else item["name"]
    amounts = [_readable(need.total)] if need.total else []
    amounts += list(need.apart.elements()) + ([None] if need.missing else [])
    return [
        {**item, "name": name, "quantity": amount, "notes": item["notes"] if n == 0 else None}
        for n, amount in enumerate(amounts)
    ]


def still_needed(lines, items, rows, earlier=(), later=()):
    """One entry for each line with something on the list. `rows`: what's waiting, and what was checked off lately.

    - same_recipes: there's enough already.
    - unsure: it's there, but the amounts can't be compared.
    - still: the part not there yet, as items to add and as a line to show. `have` and `have_checked` are the rest,
      when all of it is a number.
    - none of these: it's there for other meals, so all of it is still needed.
    - checked: "all" or "some" of what's there was checked off.
    """
    listed, units = {}, {}
    for row in rows:
        listed.setdefault(shopping_key(row.name), []).append(row)
    for line in lines:
        units.setdefault(shopping_key(line["name"]), set()).add(_unit_key(line["unit"]))
    found = []
    for position, line in enumerate(lines):
        name, unit = shopping_key(line["name"]), _unit_key(line["unit"])
        entry = _entry(line, items, listed.get(name, []), (name, unit, units[name]), earlier, later)
        if entry is not None:
            found.append({"line": position, "same_recipes": False, **entry})
    return found


def _entry(line, items, rows, key, earlier, later):
    name, unit, units = key
    if not rows:
        return None
    asked = [items[i] for i in line["items"]]
    needs = []
    for ids, titles, amounts in _recipes(line, items, [r for r in rows if r.recipe_id and _unit_key(r.unit) == unit]):
        if amounts:
            mine = [i for i in asked if str(i["recipe_id"]) in ids or recipe_name(i["recipe_title"]) in titles]
            needs.append(_Need(ids, titles, amounts, mine))

    typed, other_meals = [], False
    for row in rows:
        row_unit = _unit_key(row.unit)
        # A row in a unit another line asks for belongs to that line. In any other, it can't be compared.
        elsewhere, here = row_unit != unit and row_unit in units, row_unit == unit
        if _is_typed(row):
            if not row.checked and not elsewhere:
                typed += _portions(row, [_amount(row.quantity)] if here else None)
            continue
        shares = _shared_parts(row) if row.recipe_title == SHARED_TITLE and not row.recipe_id else []
        ours = False
        for need in needs:
            if shares is None:  # Nobody can say who it's for. Once it's checked off, it's likely not this recipe.
                mine = [] if row.checked else [None]
            elif shares:
                mine = [amounts for title, amounts in shares if title in need.titles]
            else:
                mine = [_own_amounts(row)] if need.owns(row.recipe_id, row.recipe_title) else []
            ours = ours or bool(mine)
            if not elsewhere:
                for amounts in mine:
                    need.portions += _portions(row, amounts if here else None)
        other_meals = other_meals or (not row.checked and not (ours and elsewhere))

    tally = _Tally()
    keep = [_set_aside(need, earlier, later, name, unit) for need in needs]
    for need in needs:
        _use_own(need, tally)
    for keep_for_later in keep:
        keep_for_later()
    typed_numbers = [p for p in typed if p.kind == "number" and p.left]
    for need in needs:
        spare = typed_numbers + [p for other in needs for p in other.numbers()]
        left = tally.take(spare, need.total)
        need.touched, need.total = need.touched or left != need.total, left

    unmet = [need for need in needs if need.unmet()]
    if not unmet and any(tally.seen.values()):  # A recipe that asks for 0 of it counts nothing.
        return {"same_recipes": True, **_checked(tally)}
    for need in unmet:
        measured = bool(need.total or need.apart)
        doubtful = _cannot_compare(need) + [p for p in typed if p.kind != "number" or not measured]
        need.unclear = bool(doubtful)
        for portion in doubtful:
            tally.note(portion)
    there = any(tally.seen.values())
    clear = [need for need in unmet if not need.unclear]
    if there and any(need.total or need.apart for need in clear):
        more = [item for need in clear for item in _amounts(need)]
        shown = shopping_lines([{**item, "meal": 0} for item in more])[0]
        needing = {item["recipe_id"] for need in clear for item in need.items}
        have = {checked: _readable(used) if used and tally.exact else None for checked, used in tally.used.items()}
        return {
            "still": {
                **{part: shown[part] for part in ("name", "unit", "quantity", "apart", "missing")},
                "items": more,
                "sources": [source for source in line["sources"] if source["recipe_id"] in needing],
            },
            "have": have[False],
            "have_checked": have[True],
            **_checked(tally),
        }
    if there:
        return {"unsure": True, **_checked(tally)}
    return {} if other_meals else None


def _checked(tally):
    return {"checked": tally.checked()} if tally.checked() else {}


def with_only_missing(preview, on_list, skip):
    """The review's items, with each ticked line cut down to the part that isn't on the list yet."""
    items, left_out = list(preview["items"]), set(skip)
    for entry in on_list:
        if "still" not in entry:
            continue
        positions = preview["lines"][entry["line"]]["items"]
        if not left_out & set(positions):
            for position in positions:
                items[position] = None
            items[positions[0]] = entry["still"]["items"]
    kept = []
    for position, item in enumerate(items):
        if item is not None and position not in left_out:
            kept += item if isinstance(item, list) else [item]
    return kept
