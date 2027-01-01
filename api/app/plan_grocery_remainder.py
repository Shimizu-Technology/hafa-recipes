"""What a stretch of the plan still needs, once what's already on the grocery list is counted.

The list doesn't say which day a row was for. So a row counts first for the recipe it was added for, then for that
recipe's meals in date order: last Wednesday's onion is not this Saturday's. What can't be compared is never guessed.
"""

from collections import Counter
from fractions import Fraction

from app.grocery_measure import CHST
from app.plan_grocery_lines import (
    ROUNDING,
    SHARED_TITLE,
    _read_shares,
    _readable,
    _recipes,
    _total,
    _unit_key,
    lines_on_list,
    recipe_name,
    shopping_key,
    shopping_lines,
)


def _split(amounts):
    """(the sum, the amounts that can't be added, whether any was left unstated)"""
    total, apart = _total(amount for amount in amounts if amount is not None)
    return total or Fraction(0), Counter(apart), None in amounts


def _is_typed(row):
    """Typed in by someone, for no recipe in particular."""
    return not row.recipe_id and not str(row.recipe_title or "").strip()


class _Listed:
    """The list's rows by the thing to buy, and by who they're for."""

    def __init__(self, rows):
        self.names, self.open_names = {}, set()
        for row in rows:
            name = shopping_key(row.name)
            shares = _read_shares(row) if row.recipe_title == SHARED_TITLE and not row.recipe_id else None
            self.names.setdefault(name, []).append((row, _unit_key(row.unit), shares))
            if not row.checked:
                self.open_names.add(name)

    def for_recipe(self, name, unit, ids, titles):
        """This recipe's own rows and its part of shared ones: (amount, checked, row)."""
        found = []
        for row, row_unit, shares in self.names.get(name, ()):
            if row_unit != unit:
                continue
            if shares is not None:
                found += [(amount, row.checked, row) for title in titles for amount in shares.get(title, [])]
            elif (row.recipe_id and str(row.recipe_id) in ids) or recipe_name(row.recipe_title) in titles:
                found.append((row.quantity, row.checked, row))
        return found

    def unclear(self, name, units, ids, titles, unit):
        """Something on the list that may be this, in an amount that can't be set against what's needed."""
        for row, row_unit, shares in self.names.get(name, ()):
            if row.checked:
                continue
            ours = (row.recipe_id and str(row.recipe_id) in ids) or recipe_name(row.recipe_title) in titles
            rewritten = shares is not None and not shares
            if not (ours or rewritten or _is_typed(row)):
                continue
            # A row in a unit another line asks for belongs to that line.
            if row_unit != unit and row_unit not in units:
                return True
            if row_unit == unit and (rewritten or (_is_typed(row) and not _split([row.quantity])[0])):
                return True
        return False

    def typed(self, name, unit):
        return sum(
            (
                _split([row.quantity])[0]
                for row, row_unit, _ in self.names.get(name, ())
                if row_unit == unit and not row.checked and _is_typed(row)
            ),
            Fraction(0),
        )


def _meant_for(meals, name, unit, ids, titles, since=None):
    """What other planned meals of this recipe take of it. `meals`: (date, items)."""
    return _split(
        [
            item["quantity"]
            for day, items in meals
            if since is None or day >= since
            for item in items
            if (str(item["recipe_id"]) in ids or recipe_name(item["recipe_title"]) in titles)
            and shopping_key(item["name"]) == name
            and _unit_key(item["unit"]) == unit
        ]
    )


def _amounts(item, total, apart, missing):
    """A recipe's ingredient again, in the amounts still needed."""
    amounts = ([_readable(total)] if total else []) + list(apart.elements()) + ([None] if missing else [])
    return [{**item, "quantity": amount, "notes": item["notes"] if n == 0 else None} for n, amount in enumerate(amounts)]


def still_needed(lines, items, rows, earlier=(), later=()):
    """One entry for each line with something on the list. `rows`: what's waiting, and what was checked off lately.

    - same_recipes: there's enough already.
    - unsure: it's there, but the amounts can't be compared.
    - still: the part not there yet, as items to add and as a line to show. `have` and `have_checked` are the rest.
    - none of these: it's there for other meals, so all of it is still needed.
    """
    listed = _Listed(rows)
    strict = {entry["line"]: entry["same_recipes"] for entry in lines_on_list(lines, items, rows)}
    units = {}
    for line in lines:
        units.setdefault(shopping_key(line["name"]), set()).add(_unit_key(line["unit"]))
    found = []
    for position, line in enumerate(lines):
        if position not in strict:
            continue
        name, unit = shopping_key(line["name"]), _unit_key(line["unit"])
        recipes, credited, unclear, before = [], False, False, False
        on_list, checked_off, spare = Fraction(0), Fraction(0), listed.typed(name, unit)
        some = bool(spare)  # There's some for these meals, however much.
        linking = [row for row, row_unit, _ in listed.names[name] if row_unit == unit and row.recipe_id]
        for ids, titles, amounts in _recipes(line, items, linking):
            if not amounts:
                continue
            total, apart, missing = _split(amounts)
            mine = [
                items[i] for i in line["items"]
                if str(items[i]["recipe_id"]) in ids or recipe_name(items[i]["recipe_title"]) in titles
            ]
            there = listed.for_recipe(name, unit, ids, titles)
            unclear = unclear or listed.unclear(name, units[name], ids, titles, unit)
            if not there:
                recipes.append([mine, total, apart, missing, False])
                continue
            some = some or any(not checked for _, checked, _ in there)
            have, have_apart, have_some = _split([amount for amount, _, _ in there])
            dates = [row.created_at.astimezone(CHST).date() for _, _, row in there if row.created_at]
            taken, taken_apart, taken_some = _meant_for(earlier, name, unit, ids, titles, min(dates, default=None))
            before = before or bool(taken or taken_apart or taken_some)
            # A share written as a decimal was rounded.
            slack = ROUNDING * sum("." in str(amount) for amount, _, _ in there if amount)
            left = max(have - taken, Fraction(0))
            left_apart = have_apart - taken_apart
            used = min(left, total)
            total = total - used if total - used > slack else Fraction(0)
            unmatched = left_apart - apart
            credited = credited or bool(used or left_apart & apart or (missing and have_some))
            apart = apart - left_apart
            # The row lost its amount, or has another range on it.
            unclear = unclear or ((total or apart) and bool(have_some or unmatched))
            on_row = min(used, sum((_split([a])[0] for a, checked, _ in there if not checked), Fraction(0)))
            on_list, checked_off = on_list + on_row, checked_off + used - on_row
            meant = _meant_for(later, name, unit, ids, titles, min(dates, default=None))[0]
            spare += max(left - used - meant, Fraction(0)) if not before else 0
            recipes.append([mine, total, apart, missing and not have_some, True])
        for recipe in recipes:
            used = min(spare, recipe[1])
            if used:
                recipe[1], recipe[4], spare = recipe[1] - used, True, spare - used
                on_list, credited = on_list + used, True
        entry = {"line": position, "same_recipes": False}
        open_row = name in listed.open_names
        rest = [recipe for recipe in recipes if recipe[1] or recipe[2] or recipe[3]]
        measured = any(recipe[1] or recipe[2] for recipe in rest)
        if (strict[position] and not before) or (credited and not rest):
            entry["same_recipes"] = True
            if checked_off or not open_row:
                entry["checked"] = "some" if open_row and on_list else "all"
        elif (unclear or (some and not measured)) and open_row:
            entry["unsure"] = True
        elif credited and measured:
            more = [
                part
                for mine, total, apart, missing, touched in rest
                for part in (_amounts(mine[0], total, apart, missing) if touched else mine)
            ]
            shown = shopping_lines([{**item, "meal": 0} for item in more])[0]
            needing = {item["recipe_id"] for recipe in rest for item in recipe[0]}
            entry["still"] = {
                **{key: shown[key] for key in ("name", "unit", "quantity", "apart", "missing")},
                "items": more,
                "sources": [source for source in line["sources"] if source["recipe_id"] in needing],
            }
            entry["have"] = _readable(on_list) if on_list else None
            entry["have_checked"] = _readable(checked_off) if checked_off else None
        elif not open_row:
            continue  # Bought for something else.
        found.append(entry)
    return found


def with_only_missing(preview, on_list, skip):
    """The review's items, with each ticked line cut down to the part that isn't on the list yet."""
    items, left_out = list(preview["items"]), set(skip)
    for entry in on_list:
        positions = preview["lines"][entry["line"]]["items"]
        if "still" in entry and not left_out & set(positions):
            for position in positions:
                items[position] = None
            items[positions[0]] = entry["still"]["items"]
    kept = []
    for position, item in enumerate(items):
        if item is not None and position not in left_out:
            kept += item if isinstance(item, list) else [item]
    return kept
