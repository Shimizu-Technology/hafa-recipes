"""Trust-preserving planner-to-grocery coverage."""

from datetime import date, datetime, timezone
from fractions import Fraction
from random import Random
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.models.grocery import GroceryItem
from app.plan_grocery_lines import (
    SHARED_TITLE,
    list_rows,
    shopping_key,
    shopping_lines,
)
from app.plan_grocery_remainder import still_needed
from app.plan_quantities import parse_plan_quantity
from app.routers import meal_plans


@pytest.fixture(autouse=True)
def isolated_mock_list(monkeypatch):
    row = SimpleNamespace(id=uuid4(), revision=0)

    async def resolve(*_):
        return row

    monkeypatch.setattr(meal_plans, "get_or_create_user_list", resolve)
    monkeypatch.setattr(meal_plans, "_lock_grocery_list", resolve)


ADDED = datetime(2027, 1, 1, 1, tzinfo=timezone.utc)  # January 1 on Guam, before every meal here.


class _Result:
    def __init__(self, entries):
        self.entries = entries

    def scalars(self):
        return self

    def all(self):
        return self.entries


class _Session:
    info = {"grocery_measure_supported": False}

    def __init__(self, entries, listed=()):
        self.entries = entries
        self.listed = list(listed)
        self.added = []
        self.committed = False

    async def execute(self, statement):
        if statement.column_descriptions[0]["entity"] is GroceryItem:
            if len(statement.column_descriptions) == 2:  # The groups already on the list.
                return _Result(
                    [(item.recipe_title, item.recipe_id) for item in self.listed if item.recipe_id]
                )
            return _Result(self.listed)
        other_days = "BETWEEN" in str(statement)
        return _Result(
            [e for e in self.entries if (date(2027, 1, 1) <= getattr(e, "date", date(2027, 1, 1)) <= date(2027, 1, 3)) != other_days]
        )

    def add(self, item):
        self.added.append(item)

    async def commit(self):
        self.committed = True


@pytest.mark.asyncio
async def test_planner_grocery_handoff_reports_an_empty_plan():
    session = _Session([])

    result = await meal_plans.add_plan_to_grocery(
        meal_plans.AddToGroceryRequest(
            start_date=date(2026, 9, 1),
            end_date=date(2026, 9, 7),
        ),
        session,
        SimpleNamespace(id="stable-app-user", display_name="Cook"),
    )

    assert result["items_added"] == 0
    assert result["items_missing_amount"] == 0
    assert session.added == []
    assert session.committed is False


@pytest.mark.asyncio
async def test_planner_grocery_handoff_counts_and_normalizes_missing_amounts(
    monkeypatch,
):
    recipe_id = uuid4()
    entry = SimpleNamespace(
        recipe_id=recipe_id,
        recipe_title="Chicken kelaguen",
    )
    recipe = SimpleNamespace(
        id=recipe_id,
        extracted={
            "components": [
                {
                    "ingredients": [
                        {"name": "Chicken", "quantity": "2", "unit": "lb"},
                        {"name": "Salt", "quantity": None, "unit": None},
                        {"name": "Pepper", "quantity": " null ", "unit": None},
                        {"name": "Lime", "quantity": 2, "unit": None},
                    ]
                }
            ]
        },
    )
    session = _Session([entry])

    async def accessible_recipe(_db, requested_recipe_id, _user):
        assert requested_recipe_id == recipe_id
        return recipe

    stable_list = SimpleNamespace(id=uuid4())

    async def grocery_list(_db, _user):
        return stable_list

    monkeypatch.setattr(meal_plans, "get_accessible_recipe", accessible_recipe)
    monkeypatch.setattr(meal_plans, "get_or_create_user_list", grocery_list)
    monkeypatch.setattr(meal_plans, "_lock_grocery_list", grocery_list)

    result = await meal_plans.add_plan_to_grocery(
        meal_plans.AddToGroceryRequest(
            start_date=date(2026, 9, 1),
            end_date=date(2026, 9, 7),
        ),
        session,
        SimpleNamespace(id="stable-app-user", display_name="Cook"),
    )

    assert result["items_added"] == 4
    assert result["items_missing_amount"] == 2
    assert [item.quantity for item in session.added] == ["2", None, None, "2"]
    assert session.committed is True


@pytest.mark.asyncio
async def test_explicit_servings_scale_preview_and_add_but_legacy_entries_do_not(monkeypatch):
    recipe_id = uuid4()
    entries = [
        SimpleNamespace(recipe_id=recipe_id, recipe_title="Rice", planned_servings=8),
        SimpleNamespace(recipe_id=recipe_id, recipe_title="Rice", servings="8"),
    ]
    recipe = SimpleNamespace(
        id=recipe_id,
        extracted={
            "servings": 4,
            "components": [
                {
                    "ingredients": [
                        {"name": "Rice", "quantity": "1 1/2", "unit": "cup"},
                        {"name": "Salt", "quantity": None},
                        {"name": "Lime", "quantity": "2-3", "unit": "piece"},
                    ]
                }
            ],
        },
    )

    async def accessible(*_):
        return recipe

    stable_list = SimpleNamespace(id=uuid4())

    async def grocery(*_):
        return stable_list

    monkeypatch.setattr(meal_plans, "get_accessible_recipe", accessible)
    monkeypatch.setattr(meal_plans, "get_or_create_user_list", grocery)
    monkeypatch.setattr(meal_plans, "_lock_grocery_list", grocery)
    session = _Session(entries)
    user = SimpleNamespace(id="stable-user", display_name="Cook")
    request = meal_plans.AddToGroceryRequest(start_date=date(2026, 9, 1), end_date=date(2026, 9, 7))
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    assert [item["quantity"] for item in preview["items"]] == [
        "3",
        None,
        "2-3",
        "1 1/2",
        None,
        "2-3",
    ]
    assert preview["items_missing_amount"] == 2
    assert preview["items_unscaled"] == 1
    assert preview["totals"][0]["quantity"] == "4 1/2"
    assert preview["totals"][1]["missing"] == 2
    assert session.added == []
    request.preview_token = preview["preview_token"]
    result = await meal_plans.add_plan_to_grocery(request, session, user)
    assert result["preview_token"] == preview["preview_token"]
    assert [item.quantity for item in session.added] == [
        item["quantity"] for item in preview["items"]
    ]
    request.preview_token = "changed"
    with pytest.raises(meal_plans.HTTPException) as error:
        await meal_plans.add_plan_to_grocery(request, session, user)
    assert error.value.status_code == 409
    assert len(session.added) == 6


@pytest.mark.asyncio
async def test_review_addition_reuses_a_durable_receipt(monkeypatch):
    from app.models.grocery import GroceryMutationReceipt

    recipe_id = uuid4()
    entry = SimpleNamespace(recipe_id=recipe_id, recipe_title="Rice", planned_servings=4)
    recipe = SimpleNamespace(
        id=recipe_id,
        extracted={
            "servings": 4,
            "components": [{"ingredients": [{"name": "Rice", "quantity": "1"}]}],
        },
    )
    grocery_list = SimpleNamespace(id=uuid4(), revision=0)

    async def accessible(*_):
        return recipe

    async def grocery(*_):
        return grocery_list

    monkeypatch.setattr(meal_plans, "get_accessible_recipe", accessible)
    monkeypatch.setattr(meal_plans, "get_or_create_user_list", grocery)
    monkeypatch.setattr(meal_plans, "_lock_grocery_list", grocery)
    session = _Session([entry])

    async def get_receipt(*_):
        return next(
            (item for item in session.added if isinstance(item, GroceryMutationReceipt)), None
        )

    session.get = get_receipt
    user = SimpleNamespace(id="stable-user", display_name="Cook")
    request = meal_plans.AddToGroceryRequest(
        start_date=date(2026, 9, 1), end_date=date(2026, 9, 7), mutation_id=uuid4()
    )
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    request.list_id = grocery_list.id
    request.review = preview
    request.preview_token = preview["preview_token"]
    first = await meal_plans.add_plan_to_grocery(request, session, user)
    second = await meal_plans.add_plan_to_grocery(request, session, user)
    assert first["items_added"] == second["items_added"] == 1
    assert second["replayed"] is True
    assert len(session.added) == 2  # one ingredient plus its receipt
    assert grocery_list.revision == 1


RECIPE_A, RECIPE_B = uuid4(), uuid4()


def _planned(monkeypatch, meals, listed=()):
    """A session, user and request for a plan of (recipe id, title, ingredients) meals."""
    recipes = {}
    entries = []
    for recipe_id, title, ingredients, *day in meals:
        recipes[recipe_id] = SimpleNamespace(
            id=recipe_id, extracted={"servings": 4, "components": [{"ingredients": ingredients}]}
        )
        entries.append(
            SimpleNamespace(
                recipe_id=recipe_id,
                recipe_title=title,
                planned_servings=4,
                date=day[0] if day else date(2027, 1, 2),
            )
        )

    async def accessible(_db, recipe_id, _user):
        return recipes[recipe_id]

    monkeypatch.setattr(meal_plans, "get_accessible_recipe", accessible)
    session = _Session(entries, listed)

    async def get_receipt(*_):
        return next((row for row in session.added if not isinstance(row, GroceryItem)), None)

    session.get = get_receipt
    user = SimpleNamespace(id="stable-user", display_name="Cook")
    request = meal_plans.AddToGroceryRequest(
        start_date=date(2027, 1, 1), end_date=date(2027, 1, 3), mutation_id=uuid4()
    )
    return session, user, request


def _confirm(request, preview, skip=()):
    request.list_id, request.review = UUID(preview["list_id"]), preview
    request.preview_token, request.skip = preview["preview_token"], list(skip)


KELAGUEN = [
    {"name": "boneless chicken thighs", "quantity": "1 1/2", "unit": "lb"},
    {"name": "onion, finely chopped", "quantity": "1/2", "unit": ""},
    {"name": "green onions, sliced", "quantity": "4", "unit": ""},
    {"name": "water", "quantity": "1", "unit": "cup"},
]
RICE = [
    {"name": "Onions, minced", "quantity": "1 1/2", "unit": None},
    {"name": "onion", "quantity": "2", "unit": "cups"},
    {"name": "salt", "quantity": None, "unit": None},
]


@pytest.mark.asyncio
async def test_review_lines_join_only_the_same_thing_in_the_same_unit(monkeypatch):
    session, user, request = _planned(
        monkeypatch,
        [
            (RECIPE_A, "Kelaguen", KELAGUEN),
            (RECIPE_B, "Rice", RICE),
            (RECIPE_A, "Kelaguen", KELAGUEN),
        ],
    )
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    lines = {(line["name"], line["unit"]): line for line in preview["lines"]}
    assert list(lines) == [
        ("boneless chicken thighs", "lb"),
        ("Onions", ""),
        ("green onions, sliced", ""),
        ("water", "cup"),
        ("onion", "cups"),
        ("salt", None),
    ]
    onions = lines["Onions", ""]
    assert (onions["quantity"], onions["items"]) == ("2 1/2", [1, 4, 8])
    assert [(s["recipe_title"], s["meals"]) for s in onions["sources"]] == [
        ("Kelaguen", 2),
        ("Rice", 1),
    ]
    # Every line from a recipe planned twice says so, not only some of them.
    assert all(
        s["meals"] == 2
        for line in preview["lines"]
        for s in line["sources"]
        if s["recipe_title"] == "Kelaguen"
    )
    assert [line["name"] for line in preview["lines"] if line["at_home"]] == ["water"]
    assert lines["salt", None]["missing"] == 1
    assert sorted(i for line in preview["lines"] for i in line["items"]) == list(
        range(preview["items_added"])
    )


@pytest.mark.asyncio
async def test_unticked_lines_stay_off_the_list_and_replay_the_same(monkeypatch):
    session, user, request = _planned(
        monkeypatch, [(RECIPE_A, "Kelaguen", KELAGUEN), (RECIPE_B, "Rice", RICE)]
    )
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    _confirm(request, preview, skip=[3, 6])
    first = await meal_plans.add_plan_to_grocery(request, session, user)
    added = [row.name for row in session.added if isinstance(row, GroceryItem)]
    assert added == ["boneless chicken thighs", "Onions", "green onions, sliced", "onion"]
    # The list shows the newest first, so the reviewed order needs each a moment older than the last.
    times = [row.created_at for row in session.added if isinstance(row, GroceryItem)]
    assert times == sorted(set(times), reverse=True)
    assert (first["items_added"], first["items_missing_amount"]) == (4, 0)
    assert first["message"] == "Added 4 ingredients to grocery list"

    replay = await meal_plans.add_plan_to_grocery(request, session, user)
    assert replay == {**first, "replayed": True}
    request.skip = [6, 3, 3]  # The same choice, written another way.
    assert (await meal_plans.add_plan_to_grocery(request, session, user)) == replay
    assert len([row for row in session.added if isinstance(row, GroceryItem)]) == 4

    for other in ([3], []):  # The same request can't come back meaning something else.
        request.skip = other
        with pytest.raises(meal_plans.HTTPException) as error:
            await meal_plans.add_plan_to_grocery(request, session, user)
        assert error.value.status_code == 409


@pytest.mark.asyncio
@pytest.mark.parametrize("skip", [[0, 1, 2, 3], [4], [-1]])
async def test_an_addition_needs_something_left_and_real_positions(monkeypatch, skip):
    session, user, request = _planned(monkeypatch, [(RECIPE_A, "Kelaguen", KELAGUEN)])
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    _confirm(request, preview, skip)
    with pytest.raises(meal_plans.HTTPException) as error:
        await meal_plans.add_plan_to_grocery(request, session, user)
    assert error.value.status_code == 400
    assert session.added == []


@pytest.mark.asyncio
@pytest.mark.parametrize("skip", [[0], []])
async def test_unticking_needs_a_reviewed_addition(monkeypatch, skip):
    session, user, _ = _planned(monkeypatch, [(RECIPE_A, "Kelaguen", KELAGUEN)])
    request = meal_plans.AddToGroceryRequest(
        start_date=date(2027, 1, 1), end_date=date(2027, 1, 3), skip=skip
    )
    with pytest.raises(meal_plans.HTTPException) as error:
        await meal_plans.add_plan_to_grocery(request, session, user)
    assert error.value.status_code == 400
    assert session.added == []


@pytest.mark.asyncio
async def test_review_says_what_is_already_on_the_list(monkeypatch):
    listed = [
        _listed("Boneless chicken thighs", RECIPE_A, "1 1/2", "lb"),
        _listed("onions", None, None, None),
        _listed("coffee", None, None, None),
    ]
    session, user, request = _planned(monkeypatch, [(RECIPE_A, "Kelaguen", KELAGUEN)], listed)
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    assert preview["on_list"] == [
        {"line": 0, "same_recipes": True},
        # Typed by hand without an amount, so it can't be set against half an onion.
        {"line": 1, "same_recipes": False, "unsure": True},
    ]
    # Someone in the household ticks one off while this is open: the addition still goes through.
    session.listed = []
    _confirm(request, preview)
    assert (await meal_plans.add_plan_to_grocery(request, session, user))["items_added"] == 4


def _listed(name, recipe_id, quantity, unit, recipe_title=None, notes=None, checked=False, added=ADDED):
    return SimpleNamespace(
        name=name,
        recipe_id=recipe_id,
        recipe_title=recipe_title,
        quantity=quantity,
        unit=unit,
        notes=notes,
        checked=checked,
        created_at=added,
    )


@pytest.mark.asyncio
async def test_a_second_batch_is_not_taken_for_the_one_on_the_list(monkeypatch):
    chicken = _listed("boneless chicken thighs", RECIPE_A, "1 1/2", "lb")
    twice = [(RECIPE_A, "Kelaguen", KELAGUEN)] * 2
    for listed, covered in ([chicken], False), ([chicken] * 2, True):
        session, user, request = _planned(monkeypatch, twice, listed)
        preview = await meal_plans.preview_plan_grocery(request, session, user)
        (entry,) = preview["on_list"]
        assert entry["same_recipes"] is covered
        assert ("still" in entry) is not covered
        if not covered:
            assert (entry["still"]["quantity"], entry["have"]) == ("1 1/2", "1 1/2")


async def _added(monkeypatch, meals, listed=()):
    """What an addition puts on the list, unticking what the app leaves unticked, and the review it came from."""
    session, user, request = _planned(monkeypatch, meals, listed)
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    before = {entry["line"] for entry in preview["on_list"] if entry["same_recipes"]}
    skip = [i for n, line in enumerate(preview["lines"]) if n in before for i in line["items"]]
    if len(skip) < len(preview["items"]):
        _confirm(request, preview, skip)
        await meal_plans.add_plan_to_grocery(request, session, user)
    rows = [row for row in session.added if isinstance(row, GroceryItem)]
    assert len(rows) == len(preview["lines"]) - len(before)
    return rows, preview


@pytest.mark.asyncio
async def test_the_list_gets_the_lines_the_review_shows(monkeypatch):
    meals = [
        (RECIPE_A, "Kelaguen", KELAGUEN),
        (RECIPE_A, "Kelaguen", KELAGUEN),
        (RECIPE_B, "Rice", RICE),
    ]
    rows, preview = await _added(monkeypatch, meals)
    assert [(r.name, r.quantity, r.unit, r.recipe_title, r.notes) for r in rows] == [
        ("boneless chicken thighs", "3", "lb", "Kelaguen", None),
        # Needed by two recipes, so it's in a group of its own and says how much is for each.
        ("Onions", "2 1/2", "", SHARED_TITLE, "1 for Kelaguen · 1 1/2 for Rice"),
        ("green onions, sliced", "8", "", "Kelaguen", None),
        ("water", "2", "cup", "Kelaguen", None),
        # Another unit stays apart, with its own recipe.
        ("onion", "2", "cups", "Rice", None),
        ("salt", None, None, "Rice", None),
    ]
    assert [r.recipe_id for r in rows] == [RECIPE_A, None, RECIPE_A, RECIPE_A, RECIPE_B, RECIPE_B]
    assert [(r.name, r.quantity) for r in rows] == [
        (line["name"], line["quantity"]) for line in preview["lines"]
    ]
    # Adding again, for all of it, one meal or one recipe, puts nothing on the list twice.
    for again in (meals, meals[:1], meals[2:]):
        assert (await _added(monkeypatch, again, rows))[0] == []


@pytest.mark.asyncio
async def test_a_shared_row_covers_only_what_it_was_added_for(monkeypatch):
    onions = lambda amount: [{"name": "onion", "quantity": amount, "unit": None}]  # noqa: E731
    rows, _ = await _added(
        monkeypatch, [(RECIPE_A, "Kelaguen", onions("1")), (RECIPE_B, "Rice", onions("4"))]
    )
    assert [(r.quantity, r.notes) for r in rows] == [("5", "1 for Kelaguen · 4 for Rice")]
    # A bigger batch of kelaguen, and a third recipe, still need theirs.
    for recipe, title, amount, more in (
        (RECIPE_A, "Kelaguen", "1", False),
        (RECIPE_A, "Kelaguen", "2", True),
        (uuid4(), "Stew", "1", True),
    ):
        added, _ = await _added(monkeypatch, [(recipe, title, onions(amount))], rows)
        assert [r.quantity for r in added] == ([amount] if more else [])
    # Notes someone rewrote can't be read, so it asks rather than leaving something out.
    rows[0].notes = "the sweet ones"
    assert len((await _added(monkeypatch, [(RECIPE_A, "Kelaguen", onions("1"))], rows))[0]) == 1


@pytest.mark.asyncio
async def test_joined_rows_keep_what_could_not_be_added(monkeypatch):
    salt = [
        {"name": "salt", "quantity": "1", "unit": "tbsp", "notes": "sea salt"},
        {"name": "salt", "quantity": "2-3", "unit": "tablespoons"},
        {"name": "salt", "quantity": None, "unit": "tbsp", "notes": "sea salt"},
    ]
    broth = [{"name": "broth", "quantity": "35/24", "unit": "cup"}]
    meals = [(RECIPE_A, "Stew", salt + broth), (RECIPE_B, "Soup", broth)]
    rows, _ = await _added(monkeypatch, meals)
    assert [(r.quantity, r.notes) for r in rows] == [
        ("1", "plus 2-3 tbsp · plus some with no amount given\nsea salt"),
        ("2 11/12", "1.46 cup for Stew · 1.46 cup for Soup"),
    ]
    assert (await _added(monkeypatch, meals, rows))[0] == []
    # Two recipes and no amounts at all.
    plain = [{"name": "pepper", "quantity": None, "unit": None}]
    meals = [(RECIPE_A, "Stew", plain), (RECIPE_B, "Soup", plain)]
    rows, _ = await _added(monkeypatch, meals)
    assert [(r.quantity, r.notes) for r in rows] == [(None, "some for Stew · some for Soup")]
    assert (await _added(monkeypatch, meals, rows))[0] == []


def _item(quantity, title="Rice", recipe=None, unit=None, notes=None):
    return {
        "name": "onion",
        "quantity": quantity,
        "unit": unit,
        "notes": notes,
        "recipe_id": recipe or title,
        "recipe_title": title,
        "unscaled": False,
    }


def _again(added, items, **edits):
    """Whether what a review shows is taken as already there, once `added` went on the list and was edited."""
    (row,) = list_rows(added)
    listed = SimpleNamespace(**{"checked": False, "created_at": None, **row, **edits})
    lines = shopping_lines([{**item, "meal": 0} for item in items])
    (entry,) = still_needed(lines, items, [listed])
    return entry["same_recipes"]


@pytest.mark.parametrize("amount", ["2-3", "1/16", "1/12", "1/7", "1/32", "1/250", "35/24", "1.5"])
@pytest.mark.parametrize("recipes", [("A", "A", "A"), ("A", "B", "C"), ("A", "A", "B")])
def test_the_same_addition_is_known_whatever_its_amounts(amount, recipes):
    items = [_item(amount, title, unit="14 oz can") for title in recipes]
    assert _again(items, items)
    assert not _again(items, [*items, _item(amount, recipes[-1], unit="14 oz can")])
    (row,) = list_rows(items)
    if amount == "2-3":  # Every range is still there.
        assert row["notes"].count("2-3") == (2 if len(set(recipes)) == 1 else 3)


def test_a_shorter_stretch_of_the_same_days_is_known():
    items = [_item("1", "Kelaguen"), _item("4", "Rice"), _item("1/12", "Stew")]
    for part in (items[:1], items[1:], items[2:]):
        assert _again(items, part)
    assert not _again(items, [_item("1", "Soup")])


@pytest.mark.parametrize(
    ("needed", "covered"), [("500", True), ("501", False), ("500.004", False), ("510", False)]
)
def test_a_little_more_is_still_needed(needed, covered):
    assert _again([_item("500", unit="g")], [_item(needed, unit="g")]) is covered


@pytest.mark.parametrize(
    ("edits", "known"),
    [
        ({"quantity": "1"}, False),
        ({"quantity": None}, False),
        ({"quantity": "about 5"}, False),
        ({"notes": None}, False),
        ({"notes": "1 for Kelaguen"}, False),
        ({"unit": "cup"}, False),
        ({"quantity": "8"}, True),
        ({"unit": "lbs"}, True),
    ],
)
def test_an_edited_shared_row_counts_only_while_it_still_holds_every_share(edits, known):
    items = [_item("1", "Kelaguen", unit="lb"), _item("4", "Rice", unit="lb")]
    more = [{**items[1], "unit": edits.get("unit", "lb")}]
    assert _again(items, more, **edits) is known


def test_dots_in_a_name_or_unit_do_not_excuse_a_lowered_amount():
    items = [_item("1/8", f"{name}...", unit="fl. oz.") for name in ("Stew", "Chili")]
    assert _again(items, items[:1])
    assert not _again(items, items[:1], quantity="0.20")


def test_what_a_recipe_says_about_an_ingredient_is_never_an_amount():
    said = [_item("1", "Kelaguen", notes="2 for Rice"), _item("1", "Rice", notes="some for Stew")]
    assert not _again(said, [_item("3", "Rice")])
    assert not _again(said, [_item(None, "Stew")])
    oil = [_item("1", "Fry", unit="tbsp", notes="plus 2 tbsp")]
    assert not _again(oil, oil * 2)


def test_a_shared_row_says_when_part_of_an_amount_was_missing():
    items = [_item("1", "Stew"), _item(None, "Stew"), _item("1", "Soup"), _item(None, "Rice")]
    (row,) = list_rows(items)
    assert row["notes"] == "1 + some for Stew · 1 for Soup · some for Rice"
    assert _again(items, items)
    # One recipe's part is enough for that recipe. The same amounts for other recipes aren't these.
    assert _again(items, items[:2])
    assert not _again(items, [items[0], items[2], _item(None, "Soup"), items[3]])
    (row,) = list_rows([_item("1", "Stew", unit="tbsp"), _item(None, "Stew", unit="tbsp"), _item("1", "Soup", unit="tbsp")])
    assert row["notes"] == "1 tbsp + some for Stew · 1 tbsp for Soup"


def test_an_unstated_amount_is_not_covered_by_a_stated_one():
    stated, unstated = _item("1", "Stew"), _item(None, "Stew")
    assert not _again([stated], [stated, unstated])
    assert not _again([stated, _item("1", "Soup")], [stated, unstated])
    assert _again([unstated], [unstated]) and _again([stated, unstated], [stated, unstated])
    # Salt to taste, for a recipe cooked twice, is still one "some salt" to buy. Another recipe's isn't.
    assert _again([unstated], [unstated] * 2) and _again([unstated] * 2, [unstated] * 2)
    assert not _again([unstated], [unstated, _item(None, "Soup")])


def test_recipes_without_a_name_are_never_taken_for_each_other():
    def waiting(items):
        rows = [
            SimpleNamespace(**{**item, "recipe_id": f"r{n}", "recipe_title": None, "checked": False, "created_at": None})
            for n, item in enumerate([_item("1")] * 2, 1)
        ]
        lines = shopping_lines([{**item, "meal": 0} for item in items])
        return still_needed(lines, items, rows)[0]["same_recipes"]

    assert waiting([_item("1", "Kelaguen", "r1")])
    assert not waiting([_item("2", "Kelaguen", "r1")])
    for blank in (None, "   "):
        one, other = ({**_item("1", recipe=recipe), "recipe_title": blank} for recipe in ("r1", "r2"))
        assert not _again([one] * 2, [other] * 2)
        soup = _item("1", "Soup")
        assert not _again([one, soup], [other, soup])


def test_a_cut_off_note_is_not_read_back():
    items = [_item("2", f"{n} " + "long name " * 6) for n in range(5)]
    # The last recipe was cut off, so another in its place would look the same.
    assert not _again(items, [*items[:4], _item("2", "5 another " + "long name " * 6)])
    assert not _again(items, items)
    assert not _again(items, items[:1], quantity="8")


def test_one_recipe_with_two_names_or_two_copies_counts_once():
    monday, renamed = _item("1", "Old", "r1"), _item("1", "New", "r1")
    assert not _again([monday], [monday, renamed])
    assert _again([monday, renamed], [monday, renamed])
    # Their own copy and the one it came from.
    mine, original = _item("1", "Red Rice", "r1"), _item("1", "red  rice", "r3")
    assert not _again([mine], [mine, original])
    assert _again([mine, original], [original])
    (row,) = list_rows([mine, original])
    assert (row["recipe_title"], row["quantity"], row["notes"]) == ("Red Rice", "2", None)
    # Added before their copy was renamed: this one row has their id and the original's name.
    renamed = _item("1", "Garlic Rice", "r1")
    assert not _again([mine], [renamed, original])
    assert _again([mine], [renamed]) and _again([mine], [original])
    assert _again([mine, original], [renamed, original])
    # The marks between shares, inside a name.
    dotted = [_item("1", "Pork · Rice"), _item("1", "Beans for\nSoup")]
    assert _again(dotted, dotted[:1]) and _again(dotted, dotted[1:])
    assert not _again(dotted, [_item("1", "Pork")])


@pytest.mark.asyncio
async def test_another_copy_of_a_recipe_joins_its_group_on_the_list(monkeypatch):
    """Two copies of Red Rice in the plan, and one of them already on the list (Neon, round 2)."""
    copy, title = uuid4(), "CHamoru Red Rice"
    rice = [{"name": n, "quantity": "2", "unit": "cup"} for n in ("rice", "oil", "salt", "achiote")]
    meals = [
        (copy, title, [*rice, {"name": "garlic", "quantity": "1", "unit": None}]),
        (RECIPE_A, title, rice),
        (RECIPE_B, "Kelaguen", rice[2:3]),
    ]
    waiting = [
        _listed("Medium-grain rice", RECIPE_A, "3", "cups", title),
        _listed("achiote", RECIPE_A, "2", "cup", title),
    ]
    rows, preview = await _added(monkeypatch, meals, waiting)
    assert len(rows) == len(preview["lines"]) == 5
    assert {(r.recipe_id, r.recipe_title) for r in rows} == {
        (RECIPE_A, title),
        (None, SHARED_TITLE),
    }
    assert [(r.name, r.quantity) for r in rows if r.recipe_id is None] == [("salt", "6")]
    assert (await _added(monkeypatch, meals, [*waiting, *rows]))[0] == []


def test_a_long_note_fits_its_column():
    item = {"name": "salt", "quantity": "1", "unit": None, "recipe_title": "S", "unscaled": False}
    items = [
        {**item, "recipe_id": n, "recipe_title": "Stew" * 30, "notes": f"{n}" * 200} for n in "ab"
    ]
    (row,) = list_rows(items)
    assert len(row["notes"]) == 255


@pytest.mark.asyncio
async def test_amounts_that_cannot_be_added_are_listed_next_to_the_sum(monkeypatch):
    odd = [
        {"name": "salt", "quantity": "1", "unit": "T"},
        {"name": "salt", "quantity": "1", "unit": "t."},
        {"name": "salt", "quantity": "1\u00a01/2", "unit": "Tbsp."},
        {"name": "salt", "quantity": "2-3", "unit": "tablespoons"},
        {"name": "salt", "quantity": None, "unit": "tbsp"},
        {"name": "cold water", "quantity": "1", "unit": "cup"},
        {"name": "warm water, divided", "quantity": "1/2", "unit": "cup"},
        {"name": "🍅", "quantity": "2", "unit": None},
        {"name": "🧅", "quantity": "3", "unit": None},
        {"name": None, "quantity": "1", "unit": 2},
    ]
    session, user, request = _planned(monkeypatch, [(RECIPE_A, "Odd", odd)])
    # Four servings of a four-serving recipe: the amounts stay as written.
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    assert [
        (line["name"], line["quantity"], line["apart"], line["missing"], line["at_home"])
        for line in preview["lines"]
    ] == [
        ("salt", "2 1/2", ["2-3"], 1, False),
        ("salt", "1", [], 0, False),
        ("water", "1 1/2", [], 0, True),
        ("🍅", "2", [], 0, False),
        ("🧅", "3", [], 0, False),
        ("Unknown", "1", [], 0, False),
    ]


@pytest.mark.parametrize(
    ("one", "other", "together"),
    [
        ("onion, minced", "Onions, finely chopped", True),
        ("garlic (minced)", "garlic", True),
        ("salt; to taste", "salt", True),
        ("beef, cut into 1 1/2-inch cubes", "beef", True),
        ("carrots, cut into 2 to 3 inch pieces", "carrot", True),
        ("chilies, seeded", "chili", True),
        ("carrots, cut into 3/8-inch dice", "carrot", True),
        ("carrots, ⅜-inch pieces, cut", "carrot", True),
        ("jalapeños, seeded and diced", "jalapeno", True),
        ("ginger, cut into large chunks", "ginger", True),
        ("bay leaves", "bay leaf", True),
        ("onion", "green onions", False),
        ("tomatoes, diced", "crushed tomatoes", False),
        ("tomatoes, canned", "tomatoes", False),
        ("shrimp, large", "shrimp", False),
        ("shrimp (large), peeled and deveined", "shrimp", False),
        ("feta (crumbled)", "feta", False),
        ("chiles, dried", "chiles", False),
        ("chicken thighs, bone-in", "chicken thighs", False),
        ("coconut milk", "milk", False),
        ("coconut water", "water", False),
        ("coconut, shredded", "coconut", False),
        ("tomatoes, crushed", "tomatoes", False),
        ("black beans, drained and rinsed", "black beans", False),
        ("milk, 2%, divided", "milk", False),
        ("beef, 80/20, cubed", "beef", False),
        ("tofu, 絹, sliced", "tofu", False),
        ("onion (red), chopped", "onion", False),
        ("🍅", "🧅", False),
    ],
)
def test_shopping_names_join_preparation_not_different_things(one, other, together):
    assert (shopping_key(one) == shopping_key(other)) is together


def test_a_size_in_the_unit_keeps_its_decimal_point():
    bags = [
        {
            "name": "rice",
            "quantity": "1",
            "unit": unit,
            "recipe_id": "a",
            "recipe_title": "A",
            "meal": 0,
        }
        for unit in ("1.5 lb bag", "15 lb bag", "1.5 lb. bags")
    ]
    assert [line["quantity"] for line in shopping_lines(bags)] == ["2", "1"]


@pytest.mark.parametrize(
    ("first", "second", "unit", "each", "expected"),
    [
        ("onion", "onion", None, "1", "onions"),
        ("onion, diced", "onion, diced", None, "1", "onions, diced"),
        ("red onion (large)", "red onion (large)", "", "1", "red onions (large)"),
        ("Tomato", "Tomato", None, "2", "Tomatoes"),
        ("jalapeño", "jalapeño", None, "1", "jalapeños"),
        ("avocado", "avocado", None, "1", "avocados"),
        ("onion", "onion", None, "1/2", "onion"),
        ("onion", "onion", "cup", "1", "onion"),
        ("onions", "onion", None, "1", "onions"),
        ("onion", "onion", "whole", "1", "onions"),
        ("onion", "onion", None, "2-3", "onions"),
        ("ONION", "ONION", None, "1", "ONIONS"),
        ("bell pepper", "bell pepper", None, "1", "bell peppers"),
        ("black pepper", "black pepper", None, "1", "black pepper"),
        ("rice", "rice", None, "1", "rice"),
        ("lemon juice", "lemon juice", None, "1", "lemon juice"),
        ("🍅", "🍅", None, "1", "🍅"),
    ],
)
def test_a_joined_line_reads_two_onions(first, second, unit, each, expected):
    items = [
        {
            "name": name,
            "quantity": each,
            "unit": unit,
            "recipe_id": name + str(meal),
            "recipe_title": "A",
            "meal": meal,
        }
        for meal, name in enumerate((first, second))
    ]
    assert [line["name"] for line in shopping_lines(items)] == [expected]
    # One recipe's own line keeps its words.
    assert shopping_lines(items[:1])[0]["name"] == first


PIKA = uuid4()


def _need(*amounts, name="onion", unit=None):
    return [{"name": name, "quantity": amount, "unit": unit} for amount in amounts]


async def _review(monkeypatch, meals, listed):
    session, user, request = _planned(monkeypatch, meals, listed)
    preview = await meal_plans.preview_plan_grocery(request, session, user)
    return session, user, request, preview


async def _add_missing(monkeypatch, meals, listed=()):
    """What the app does with the ticks it starts with: bring only what's missing. Returns the rows and the review."""
    session, user, request, preview = await _review(monkeypatch, meals, listed)
    off = {e["line"] for e in preview["on_list"] if e["same_recipes"] or e.get("unsure")}
    skip = [i for n, line in enumerate(preview["lines"]) if n in off for i in line["items"]]
    if len(skip) < len(preview["items"]):
        _confirm(request, preview, skip)
        request.only_missing = True
        result = await meal_plans.add_plan_to_grocery(request, session, user)
        assert await meal_plans.add_plan_to_grocery(request, session, user) == {**result, "replayed": True}
        assert result["items_added"] == len(preview["lines"]) - len(off)
    rows = [row for row in session.added if isinstance(row, GroceryItem)]
    for row in rows:
        row.checked = False
    return rows, preview


@pytest.mark.asyncio
async def test_another_meal_adds_only_the_onion_that_is_missing(monkeypatch):
    """Red Rice's onion is on the list, then Kadun Pika is planned for the same days (Claude, round 3)."""
    meals = [(RECIPE_A, "Red Rice", _need("1") + _need("2", name="rice", unit="cups"))]
    rows, _ = await _add_missing(monkeypatch, meals)
    meals.append((PIKA, "Kadun Pika", _need("1") + _need("3", name="rice", unit="cups")))
    more, preview = await _add_missing(monkeypatch, meals, rows)
    onion, rice = preview["on_list"]
    assert (onion["still"]["quantity"], onion["have"], onion["have_checked"]) == ("1", "1", None)
    assert [source["recipe_title"] for source in onion["still"]["sources"]] == ["Kadun Pika"]
    assert (rice["still"]["quantity"], rice["still"]["unit"], rice["have"]) == ("3", "cups", "2")
    assert [(r.name, r.quantity, r.recipe_title) for r in more] == [
        ("onion", "1", "Kadun Pika"),
        ("rice", "3", "Kadun Pika"),
    ]
    assert (await _add_missing(monkeypatch, meals, rows + more))[0] == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("listed", "needs", "entry"),
    [
        # Servings went up, or down, since it was added.
        ([("1", None, {})], ["2"], {"still": "1", "have": "1"}),
        ([("2", None, {})], ["1"], {"same_recipes": True}),
        # Checked off: bought already, all of it or part of it.
        ([("2", None, {"checked": True})], ["2"], {"same_recipes": True, "checked": "all"}),
        ([("1", None, {"checked": True})], ["2"], {"still": "1", "have_checked": "1"}),
        ([("1", None, {}), ("1", None, {"checked": True})], ["3"], {"still": "1", "have": "1", "have_checked": "1"}),
        ([("1", None, {}), ("1", None, {"checked": True})], ["2"], {"same_recipes": True, "checked": "some"}),
        # Typed by hand, with an amount that can be counted and ones that can't.
        ([("1", None, {"typed": True})], ["2"], {"still": "1", "have": "1"}),
        ([("2", None, {"typed": True})], ["2"], {"same_recipes": True}),
        ([(None, None, {"typed": True})], ["2"], {"unsure": True}),
        ([("1", "bag", {"typed": True})], ["2"], {"unsure": True}),
        ([("1", "bag", {"typed": True, "checked": True})], ["2"], None),
        # This recipe's own row, in another unit, without its amount or with a range.
        ([("1", "lb", {})], ["2"], {"unsure": True}),
        ([(None, None, {})], ["2"], {"unsure": True}),
        ([("2-3", None, {})], ["2"], {"unsure": True}),
        ([("2-3", None, {})], ["2-3"], {"same_recipes": True}),
        ([("2-3", None, {})], ["2-3", "1"], {"still": "1", "have": None}),
        # No amount asked for: what's there may do.
        ([(None, None, {})], [None], {"same_recipes": True}),
        ([("1", None, {})], [None], {"unsure": True}),
        ([("1", None, {"typed": True})], [None], {"unsure": True}),
        # For someone else's dinner.
        ([("2", None, {"other": True})], ["2"], {}),
        ([("2", None, {"other": True, "checked": True})], ["2"], None),
        ([("2", "lb", {"other": True})], ["2"], {}),
    ],
)
async def test_what_counts_as_already_there(monkeypatch, listed, needs, entry):
    rows = []
    for quantity, unit, how in listed:
        recipe, title = (None, None) if how.get("typed") else (RECIPE_B, "Stew") if how.get("other") else (RECIPE_A, "Red Rice")
        rows.append(_listed("Onions", recipe, quantity, unit, title, checked=how.get("checked", False)))
    _, _, _, preview = await _review(monkeypatch, [(RECIPE_A, "Red Rice", _need(*needs))], rows)
    if entry is None:
        assert preview["on_list"] == []
        return
    (found,) = preview["on_list"]
    if "still" in entry:
        assert found["still"]["quantity"] == entry["still"]
        assert (found["have"], found["have_checked"]) == (entry.get("have"), entry.get("have_checked"))
        assert found["same_recipes"] is False
    else:
        assert found == {"line": 0, "same_recipes": False, **entry}


STEW = uuid4()


def _shared(quantity, notes, **how):
    return _listed("Onions", None, quantity, None, SHARED_TITLE, notes, **how)


def _rice(quantity, unit=None, **how):
    return _listed("onion", RECIPE_A, quantity, unit, "Red Rice", **how)


def _pika(quantity, **how):
    return _listed("onion", PIKA, quantity, None, "Kadun Pika", **how)


def _stew(quantity, unit=None, **how):
    return _listed("onion", STEW, quantity, unit, "Stew", **how)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("rows", "rice", "pika", "expected"),
    [
        # A shared row that holds a range, or "some", still says who each part is for (Neon, #1483).
        ([_shared("1", "2-3 for Red Rice · 1 for Kadun Pika")], ["2-3"], ["1"], {"same_recipes": True}),
        ([_shared("1", "2-3 for Red Rice · 1 for Kadun Pika")], ["2-3"], ["3"], "2"),
        ([_shared("1", "2-3 for Soup · 1 for Salad")], ["2"], [], {}),
        ([_shared("1", "1 + some for Soup · some for Salad")], ["2"], [], {}),
        # Lowered by hand: nobody can say whose is left, unless it was never for these.
        ([_shared("1", "2 for Red Rice · 1 for Salad")], ["2"], [], {"unsure": True}),
        ([_shared("1", "2 for Soup · 1 for Salad")], ["2"], [], {}),
        ([_shared("2", "about 2 for Red Rice · 1 for Salad")], ["2"], [], {"unsure": True}),
        # Spare from something checked off is checked off, not on the list.
        ([_rice("2", checked=True)], ["1"], ["2"], ("1", None, "2", "all")),
        ([_rice("1"), _rice("1", checked=True)], ["1"], ["1"], {"same_recipes": True, "checked": "some"}),
        ([_rice("2", checked=True), _stew("1")], ["1"], ["1"], {"same_recipes": True, "checked": "all"}),
        # One recipe's amount can't be compared. The other's is plainly missing.
        ([_rice(None)], ["1"], ["3"], ("3", None, None, None)),
        ([_rice("1", "lb")], ["1"], ["3"], ("3", None, None, None)),
        # Ranges and "some" know whether they were checked off, whatever else is on the list.
        ([_rice("2-3", checked=True), _stew("1")], ["2-3"], [], {"same_recipes": True, "checked": "all"}),
        ([_rice(None, checked=True), _stew("1")], [None], [], {"same_recipes": True, "checked": "all"}),
        ([_rice("2-3"), _pika("1", checked=True)], ["2-3"], ["1"], {"same_recipes": True, "checked": "some"}),
        ([_rice("2-3", checked=True)], ["2-3", "1"], [], ("1", None, None, "all")),
        # Its own row was bought without an amount, with or without someone else's dinner on the list.
        ([_rice(None, checked=True)], ["2"], [], {"unsure": True, "checked": "all"}),
        ([_rice(None, checked=True), _stew("1", "lb")], ["2"], [], {"unsure": True, "checked": "all"}),
        # Nothing depends on which row came first.
        ([_pika("3"), _rice("1")], ["1"], ["1"], {"same_recipes": True}),
        # A range that waits next to a sum isn't bought again when another recipe joins.
        ([_listed("onion", RECIPE_A, "1", None, "Red Rice", "plus 2-3")], ["1", "2-3"], ["1"], ("1", None, None, None)),
        # So does one written in words.
        ([_listed("onion", RECIPE_A, "1", None, "Red Rice", "plus 2 to 3")], ["1", "2 to 3"], [], {"same_recipes": True}),
        ([_shared("1", "1 for Red Rice · 2 to 3 for Kadun Pika")], ["1"], ["2 to 3"], {"same_recipes": True}),
        # A shared row nobody can read back counts for this recipe only while it's on the list.
        ([_shared("5", "1 for Soup · 1 for Salad…")], ["2"], [], {"unsure": True}),
        ([_shared("5", "1 for Soup · 1 for Salad…", checked=True)], ["2"], [], None),
        ([_shared("5", "get yellow ones", checked=True)], ["2"], [], None),
    ],
)
async def test_a_second_look_at_what_counts(monkeypatch, rows, rice, pika, expected):
    meals = [(RECIPE_A, "Red Rice", _need(*rice)), (PIKA, "Kadun Pika", _need(*pika))]
    (entry,) = (await _review(monkeypatch, meals, rows))[3]["on_list"] or [None]
    if expected is None:
        assert entry is None
    elif isinstance(expected, str):
        assert entry["still"]["quantity"] == expected
    elif isinstance(expected, tuple):
        assert (entry["still"]["quantity"], entry["have"], entry["have_checked"], entry.get("checked")) == expected
    else:
        assert entry == {"line": 0, "same_recipes": False, **expected}


@pytest.mark.asyncio
async def test_a_shared_range_belongs_to_the_day_it_was_added_for(monkeypatch):
    wednesday = date(2026, 12, 30)
    meals = [(RECIPE_A, "Red Rice", _need("2-3")), (PIKA, "Kadun Pika", _need("1"))]
    meals += [(*meal, wednesday) for meal in meals]
    row = _shared("1", "2-3 for Red Rice · 1 for Kadun Pika", added=datetime(2026, 12, 28, 1, tzinfo=timezone.utc))
    assert (await _review(monkeypatch, meals, [row]))[3]["on_list"] == [{"line": 0, "same_recipes": False}]


@pytest.mark.asyncio
async def test_an_earlier_meal_only_uses_what_was_there_by_then(monkeypatch):
    rice = (RECIPE_A, "Red Rice", _need("1"))
    meals = [rice, (*rice, date(2026, 12, 29)), (*rice, date(2026, 12, 30))]
    monday, thursday = (datetime(2026, 12, day, 1, tzinfo=timezone.utc) for day in (28, 31))
    rows = [_rice("1", checked=True, added=monday), _rice("1", added=thursday)]
    assert (await _review(monkeypatch, meals, rows))[3]["on_list"] == [{"line": 0, "same_recipes": True}]
    # Monday's onion went into Tuesday's dinner. None of it is left for "some onion" on Saturday.
    meals = [(RECIPE_A, "Red Rice", _need(None)), (*rice, date(2026, 12, 29))]
    assert (await _review(monkeypatch, meals, rows[:1]))[3]["on_list"] == []


@pytest.mark.parametrize(
    ("unit", "written", "quantity", "notes"),
    [
        ("cup", "cups", "2 1/2", "1 1/2 cup for Rice · 1 cup for Stew"),
        ("14 oz can", "14 oz cans", "2", "1 14 oz can for Rice · 1 14 oz can for Stew"),
        ("14 oz can", "14 oz can", "2 1/2", "1 1/2 14 oz can for Rice · 1 14 oz can for Stew"),
    ],
)
def test_a_shared_amount_ends_where_its_unit_starts(unit, written, quantity, notes):
    first = notes.split(f" {unit}")[0]
    items = [_item(first, unit=unit), _item("1", "Stew", unit=unit)]
    assert _again(items, items, unit=written, quantity=quantity, notes=notes)


@pytest.mark.asyncio
async def test_a_row_another_line_counts_is_not_called_someone_elses(monkeypatch):
    needs = _need("2") + _need("1", unit="cup")
    for row in _rice("2"), _listed("onion", None, "2", None):
        preview = (await _review(monkeypatch, [(RECIPE_A, "Red Rice", needs)], [row]))[3]
        assert preview["on_list"] == [{"line": 0, "same_recipes": True}]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("needs", "unit", "listed", "still"),
    [
        (["1", "1", "1"], None, "1", ("onions", "2")),
        (["1", "1"], None, "1", ("onion", "1")),
        (["1/3"], "cup", "0.33", None),
        (["1/3", "1/3"], "cup", "0.33", ("onion", "17/50")),  # The app shows this as a kitchen fraction.
    ],
)
async def test_what_is_missing_reads_well(monkeypatch, needs, unit, listed, still):
    meals = [(RECIPE_A, "Red Rice", _need(need, unit=unit)) for need in needs]
    (entry,) = (await _review(monkeypatch, meals, [_listed("onion", None, listed, unit)]))[3]["on_list"]
    assert (entry["still"]["name"], entry["still"]["quantity"]) == still if still else entry["same_recipes"]


@pytest.mark.asyncio
async def test_another_day_keeps_its_own_onion(monkeypatch):
    wednesday, next_week = date(2026, 12, 30), date(2027, 1, 8)
    rice = (RECIPE_A, "Red Rice", _need("1"))

    async def found(others, added=ADDED, quantity="1"):
        row = _listed("onion", RECIPE_A, quantity, None, "Red Rice", added=added)
        meals = [rice, (PIKA, "Kadun Pika", _need("1")), *[(*rice, day) for day in others]]
        ((entry,)) = (await _review(monkeypatch, meals, [row]))[3]["on_list"]
        return entry.get("still", {}).get("quantity"), entry["same_recipes"]

    monday = datetime(2026, 12, 28, 1, tzinfo=timezone.utc)
    # Added before Wednesday, one onion was Wednesday's. Two cover Wednesday and one of these. Three cover all.
    assert await found([wednesday], monday) == (None, False)
    assert await found([wednesday], monday, "2") == ("1", False)
    # Added after Wednesday, it can't have been.
    assert await found([wednesday]) == ("1", False)
    # Next week's onion isn't spare for Kadun Pika. Without next week, it is.
    assert await found([next_week], quantity="2") == ("1", False)
    assert await found([], quantity="2") == (None, True)


@pytest.mark.asyncio
async def test_a_changed_list_is_reviewed_again(monkeypatch):
    meals = [(RECIPE_A, "Red Rice", _need("1")), (PIKA, "Kadun Pika", _need("1"))]
    onion = _listed("onion", RECIPE_A, "1", None, "Red Rice")
    session, user, request, preview = await _review(monkeypatch, meals, [onion])
    _confirm(request, preview)
    request.only_missing = True
    session.listed = []  # Someone took the other onion off.
    with pytest.raises(meal_plans.HTTPException) as error:
        await meal_plans.add_plan_to_grocery(request, session, user)
    assert (error.value.status_code, session.added) == (409, [])
    onion.checked, session.listed = True, [onion]  # Or only put it in the cart.
    assert (await meal_plans.add_plan_to_grocery(request, session, user))["items_added"] == 1
    session.added, session.listed = [], [onion, _listed("onion", PIKA, "1", None, "Kadun Pika")]
    request.mutation_id = uuid4()  # Someone else just added what's missing.
    with pytest.raises(meal_plans.HTTPException) as error:
        await meal_plans.add_plan_to_grocery(request, session, user)
    assert (error.value.status_code, session.added) == (409, [])
    session.listed = [onion]
    request.skip = None
    with pytest.raises(meal_plans.HTTPException) as error:
        await meal_plans.add_plan_to_grocery(request, session, user)
    assert error.value.status_code == 400
    request.skip = []
    for broken in ([{"line": 9, "still": {}}], [{"still": {}}], 5, [{"line": 9, "same_recipes": False}], [{"same_recipes": False}], ["x"], [{"line": 0, "still": {}}],
                   [{"line": 0, "same_recipes": False}] * 2):
        request.review, request.mutation_id = {**preview, "on_list": broken}, uuid4()
        session.added = []
        with pytest.raises(meal_plans.HTTPException) as error:
            await meal_plans.add_plan_to_grocery(request, session, user)
        assert error.value.status_code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize("seed", range(25))
async def test_planning_more_and_adding_again_never_buys_too_much_or_too_little(monkeypatch, seed):
    random = Random(seed)
    recipes = [
        (uuid4(), f"Dinner {n}", [
            {"name": name, "quantity": random.choice(["1", "2", "1/3", "3/4", "1 1/2"]), "unit": unit}
            for name, unit in random.sample([("onion", None), ("onions, diced", None), ("rice", "cup"), ("soy sauce", "tbsp")], 3)
        ])
        for n in range(4)
    ]
    plan, rows = [], []
    for _ in range(4):
        plan += random.choices(recipes, k=random.choice([1, 1, 2]))
        rows += (await _add_missing(monkeypatch, plan, rows))[0]
        if random.random() < 0.4 and rows:
            random.choice(rows).checked = True
        want, have = {}, {}
        for _, _, needs in plan:
            for need in needs:
                key = shopping_key(need["name"])
                want[key] = want.get(key, 0) + parse_plan_quantity(need["quantity"])
        for row in rows:
            key = shopping_key(row.name)
            have[key] = have.get(key, 0) + parse_plan_quantity(row.quantity)
        assert have.keys() == want.keys()
        assert all(abs(have[key] - want[key]) < Fraction(1, 20) for key in want), (want, have)
        # Everything is there now, and the review says truly where.
        preview = (await _review(monkeypatch, plan, rows))[3]
        for entry in preview["on_list"]:
            name = shopping_key(preview["lines"][entry["line"]]["name"])
            checked = {row.checked for row in rows if shopping_key(row.name) == name}
            assert entry["same_recipes"]
            assert entry.get("checked") == {(False,): None, (True,): "all", (False, True): "some"}[tuple(sorted(checked))]
