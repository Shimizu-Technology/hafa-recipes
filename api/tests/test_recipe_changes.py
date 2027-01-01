import pytest

from app.routers.extract import _generate_reextract_change_summary
from app.routers.recipes import generate_change_summary
from app.services.recipe_changes import ingredient_name_changes


def recipe(**changes):
    """As an import saves it: only the facts it found."""
    return {
        "title": "Red rice",
        "servings": 4,
        "times": {"prep": "10 min", "cook": "30 min"},
        "ingredients": [
            {"name": "Rice", "quantity": "2", "unit": "cups"},
            {"name": "Achote", "quantity": 1, "unit": "packet"},
            {"name": "Salt"},
        ],
        "steps": ["Cook the rice."],
        "nutrition": {"perServing": {"calories": 300}},
        **changes,
    }


def resaved(**changes):
    """The same recipe as the app sends it back: every field there, empty ones as null or blank."""
    return recipe(**{
        "times": {"prep": "10 min", "cook": "30 min", "total": None},
        "ingredients": [
            {"name": "Rice", "quantity": "2", "unit": "cups", "notes": None, "estimatedCost": 1.5, "quantityEstimate": None},
            {"name": "Achote", "quantity": "1", "unit": "packet", "notes": "", "estimatedCost": None, "quantityEstimate": None},
            {"name": "Salt", "quantity": None, "unit": "", "notes": None, "estimatedCost": None, "quantityEstimate": {"quantity": "1"}},
        ],
        "nutrition": {"perServing": {"calories": 300, "fiber": None}},
        **changes,
    })


def test_changing_only_the_prep_time_says_only_that():
    edited = resaved(times={"prep": "15 min", "cook": "30 min", "total": ""})
    assert generate_change_summary(recipe(), edited) == "Times: prep"
    assert _generate_reextract_change_summary(recipe(), edited) == "Re-extracted with AI:\nTimes: prep"


def test_saving_without_a_change_counts_nothing():
    assert generate_change_summary(recipe(), resaved()) == "Minor updates"


def test_counts_each_ingredient_a_person_changed():
    ingredients = resaved()["ingredients"]
    ingredients[0] = {**ingredients[0], "quantity": "3"}
    assert generate_change_summary(recipe(), resaved(ingredients=ingredients)) == "Modified ingredient: Rice"
    ingredients[2] = {**ingredients[2], "notes": "to taste"}
    assert generate_change_summary(recipe(), resaved(ingredients=ingredients)) == "Modified 2 ingredients"


def test_an_ingredient_listed_twice_is_compared_line_by_line():
    old = [{"name": "Salt", "quantity": "1", "unit": "tsp"}, {"name": "Salt", "notes": "to taste"}]
    assert ingredient_name_changes(old, [{**old[0], "quantity": "2"}, old[1]]) == ([], [], ["Salt"])
    assert ingredient_name_changes(old, [old[1], old[0]]) == ([], [], [])


def test_names_what_was_added_and_removed():
    old = recipe()["ingredients"]
    new = [old[0], old[1], {"name": "Onion"}]
    summary = generate_change_summary(recipe(), recipe(ingredients=new))
    assert summary == "Added ingredient: Onion\nRemoved ingredient: Salt"


@pytest.mark.parametrize("old", [
    {"title": None, "nutrition": None, "ingredients": None, "steps": None, "times": None},
    {"title": 123, "nutrition": "300 cal", "ingredients": "2 cups rice", "steps": "Cook the rice.", "times": "30 min", "tags": "dinner"},
    {"title": "Red rice", "nutrition": {"perServing": "300 cal"}, "ingredients": ["2 cups rice", None, 7, {"quantity": "1"}], "tags": [None, 3, {"name": "dinner"}]},
])
def test_an_old_or_odd_copy_never_stops_a_save(old):
    for before, after in ((old, recipe()), (recipe(), old)):
        assert generate_change_summary(before, after)
        assert _generate_reextract_change_summary(before, after)


def test_numbers_saved_as_numbers_read_the_same_as_text():
    old = recipe(ingredients=[{"name": "Rice", "quantity": 2.0, "unit": "cups"}], nutrition={"perServing": {"calories": "300", "fiber": ""}})
    old["servings"] = "4"
    old["ingredients"] += [None, {}, ""]
    new = recipe(ingredients=[{"name": "Rice", "quantity": "2.0", "unit": "cups"}], nutrition={"perServing": {"calories": 300, "fiber": None}})
    assert generate_change_summary(old, new) == "Minor updates"
    assert generate_change_summary(old, recipe(ingredients=[{"name": "Rice", "quantity": "2.5", "unit": "cups"}])) == "Modified ingredient: Rice"


def test_a_line_without_a_name_is_still_said_in_words():
    old = recipe(ingredients=[{"name": "Rice"}, {"quantity": "1"}])
    assert generate_change_summary(old, recipe(ingredients=[{"name": "Rice"}])) == "Removed ingredient: one with no name"
