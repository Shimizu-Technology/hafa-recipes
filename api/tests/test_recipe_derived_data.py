import json

import pytest
from pydantic import ValidationError

from app.models.schemas import RecipeExtracted
from app.recipe_derived_data import (
    dependency_fingerprint,
    ensure_derived_metadata,
    invalidate_changed_inputs,
    mark_fresh,
)
from app.routers.recipes import RecipeEdit, _build_edited_extracted


def recipe(*, servings=4, ingredient="rice", nutrition=200, cost=5.0):
    return {
        "title": "Test",
        "servings": servings,
        "components": [
            {
                "name": "Main",
                "ingredients": [{"name": ingredient, "quantity": "1", "unit": "cup"}],
                "steps": ["Cook"],
            }
        ],
        "nutrition": {"perServing": {"calories": nutrition, "protein": 5, "carbs": 35, "fat": 4}, "total": {}},
        "totalEstimatedCost": cost,
        "tags": ["dinner"],
        "times": {"total": "20 min"},
    }


def test_fingerprint_is_stable_and_tracks_recipe_inputs():
    original = recipe()
    reordered = {**original, "components": [dict(original["components"][0])]}

    assert dependency_fingerprint(original) == dependency_fingerprint(reordered)
    assert dependency_fingerprint(original) != dependency_fingerprint(recipe(servings=6))
    assert dependency_fingerprint(original) != dependency_fingerprint(recipe(ingredient="noodles"))


def test_fingerprint_ignores_instruction_and_component_label_edits():
    original = recipe()
    relabeled = recipe()
    relabeled["components"][0]["name"] = "Sauce"
    relabeled["components"][0]["steps"] = ["Whisk well"]

    assert dependency_fingerprint(original) == dependency_fingerprint(relabeled)
    assert dependency_fingerprint(original, "times") != dependency_fingerprint(relabeled, "times")


def test_tag_and_time_metadata_stale_only_when_their_inputs_change():
    original = mark_fresh(recipe(), "tags", "times", source="ai_extraction")
    updated = recipe()
    updated["title"] = "Renamed"
    updated["components"][0]["steps"] = ["Cook slowly"]

    result = invalidate_changed_inputs(original, updated)

    assert result["derivedData"]["tags"]["status"] == "stale"
    assert result["derivedData"]["times"]["status"] == "stale"
    assert result["derivedData"]["nutrition"]["status"] == "unverified"


def test_legacy_estimates_are_labeled_unverified_not_current():
    metadata = ensure_derived_metadata(recipe())["derivedData"]

    assert metadata["nutrition"]["status"] == "unverified"
    assert metadata["cost"]["status"] == "unverified"
    assert metadata["nutrition"]["source"] == "unknown"


def test_editing_dependencies_marks_preserved_estimates_stale():
    old = mark_fresh(recipe(), "nutrition", "cost", source="ai_extraction")
    updated = recipe(servings=8)

    result = invalidate_changed_inputs(old, updated)

    assert result["nutrition"]["perServing"]["calories"] == 200
    assert result["derivedData"]["nutrition"]["status"] == "stale"
    assert result["derivedData"]["cost"]["status"] == "stale"


def test_explicit_nutrition_recalculation_marks_only_nutrition_current():
    old = mark_fresh(recipe(), "nutrition", "cost", source="ai_extraction")
    old["nutrition"]["perServing"]["fiber"] = 8
    old["nutrition"]["total"] = {"calories": 800, "fiber": 32}

    result = invalidate_changed_inputs(
        old,
        recipe(ingredient="noodles", nutrition=250),
        nutrition_recalculated=True,
    )

    assert result["derivedData"]["nutrition"]["status"] == "current"
    assert result["derivedData"]["nutrition"]["source"] == "ai_estimate"
    assert result["derivedData"]["cost"]["status"] == "stale"


def test_recipe_edit_clears_unsupported_nutrients_after_recalculation():
    old = recipe()
    old["nutrition"]["perServing"].update({"fiber": 8, "sugar": 4, "sodium": 250})
    old["nutrition"]["total"] = {"calories": 800, "fiber": 32}
    edit = RecipeEdit(
        title="Updated",
        servings=4,
        ingredients=[{"name": "rice"}],
        steps=["Cook"],
        nutrition={"calories": 210, "protein": 4, "carbs": 45, "fat": 1},
        nutrition_recalculated=True,
        nutrition_model="gpt-5.6-luna",
    )

    result = _build_edited_extracted(old, edit)

    assert result["nutrition"]["perServing"] == {
        "calories": 210,
        "protein": 4,
        "carbs": 45,
        "fat": 1,
        "fiber": None,
        "sugar": None,
        "sodium": None,
    }
    assert result["nutrition"]["total"] == {}
    assert result["derivedData"]["nutrition"]["status"] == "current"
    assert result["derivedData"]["nutrition"]["model"] == "gpt-5.6-luna"


@pytest.mark.parametrize("servings,basis", [(4, "recipe_servings"), (None, "whole_recipe")])
def test_recalculated_disclosure_survives_edit_storage_and_response_schema(servings, basis):
    old = mark_fresh(recipe(), "nutrition", source="source", model="old-model")
    old["derivedData"]["nutrition"].update(
        assumptions=["Old amount"], reason="Old failure", errorCode="old_error",
    )
    values = {"calories": 840, "protein": 16, "carbs": 180, "fat": 6}
    assumptions = ["Rice: used an estimated amount of 2 cups.", "Oil: assumed 1 tbsp."]
    edit = RecipeEdit(
        title="Updated", servings=servings,
        ingredients=[{"name": "rice"}], steps=["Cook"],
        nutrition={"calories": 210, "protein": 4, "carbs": 45, "fat": 1} if servings else {},
        nutrition_total=values, nutrition_serving_basis=basis,
        nutrition_assumptions=assumptions, nutrition_recalculated=True,
        nutrition_model="replacement-model",
    )

    saved = _build_edited_extracted(old, edit)
    # Exercise the JSONB-compatible payload and the actual response model that
    # used to insert an empty metadata assumptions array ahead of the real list.
    reloaded = json.loads(json.dumps(saved))
    reloaded["sourceUrl"] = "manual://test"
    response = RecipeExtracted.model_validate(reloaded).model_dump(mode="json")
    metadata = response["derivedData"]["nutrition"]

    assert metadata["assumptions"] == response["nutrition"]["assumptions"] == assumptions
    assert metadata["servingBasis"] == response["nutrition"]["servingBasis"] == basis
    assert metadata["servingsUsed"] == response["nutrition"]["servingsUsed"] == servings
    assert metadata["source"] == "ai_estimate"
    assert metadata["model"] == "replacement-model"
    assert metadata["status"] == "current"
    assert metadata["reason"] is None
    assert metadata["errorCode"] is None
    assert metadata["dependencyFingerprint"] == dependency_fingerprint(saved)
    assert metadata["calculatedAt"] is not None
    if not servings:
        assert all(value is None for value in response["nutrition"]["perServing"].values())


def test_new_calculation_without_assumptions_does_not_reuse_old_disclosure():
    old = mark_fresh(recipe(), "nutrition", source="source", model="old-model")
    old["derivedData"]["nutrition"].update(
        assumptions=["Old amount"], servingBasis="source", servingsUsed=8,
    )
    replacement = recipe(ingredient="noodles")

    result = invalidate_changed_inputs(old, replacement, nutrition_recalculated=True)
    metadata = result["derivedData"]["nutrition"]

    assert metadata["assumptions"] == []
    assert metadata["servingBasis"] is None
    assert metadata["servingsUsed"] is None
    assert "model" not in metadata
    # Editing only inputs keeps the previous estimate's disclosure and provenance,
    # but explicitly marks it stale rather than representing a new calculation.
    stale = invalidate_changed_inputs(old, replacement)["derivedData"]["nutrition"]
    assert stale["status"] == "stale"
    assert stale["assumptions"] == ["Old amount"]
    assert stale["source"] == "source"
    assert stale["model"] == "old-model"


@pytest.mark.parametrize(
    ("nutrition", "message"),
    [
        (None, "nutrition is required"),
        ({}, "nutrition is required"),
        (
            {"calories": 200, "protein": 5, "carbs": 40},
            "calories, protein, carbs, and fat are required",
        ),
        (
            {"calories": -1, "protein": 5, "carbs": 40, "fat": 2},
            "greater than or equal to 0",
        ),
    ],
)
def test_recalculation_flag_requires_complete_replacement_nutrition(nutrition, message):
    with pytest.raises(ValidationError, match=message):
        RecipeEdit(
            title="Invalid freshness claim",
            ingredients=[{"name": "rice"}],
            steps=["Cook"],
            nutrition=nutrition,
            nutrition_recalculated=True,
        )


def test_component_aware_edit_preserves_sections_and_legacy_flat_fields():
    old = recipe()
    old["mealTypes"] = ["dinner"]
    edit = RecipeEdit(
        title="Layered meal",
        servings=4,
        components=[
            {
                "name": "Sauce",
                "ingredients": [{"name": "soy sauce", "quantity": "2", "unit": "tbsp"}],
                "steps": ["Whisk sauce"],
                "notes": "Make ahead",
            },
            {
                "name": "Rice",
                "ingredients": [{"name": "rice", "quantity": "1", "unit": "cup"}],
                "steps": ["Steam rice"],
            },
        ],
    )

    result = _build_edited_extracted(old, edit)

    assert [component["name"] for component in result["components"]] == ["Sauce", "Rice"]
    assert result["components"][0]["notes"] == "Make ahead"
    assert [ingredient["name"] for ingredient in result["ingredients"]] == ["soy sauce", "rice"]
    assert result["steps"] == ["Whisk sauce", "Steam rice"]
    assert result["mealTypes"] == ["dinner"]


def test_legacy_flat_edit_is_normalized_to_main_component():
    edit = RecipeEdit(
        title="Simple",
        ingredients=[{"name": "egg"}],
        steps=["Cook egg"],
    )

    result = _build_edited_extracted(recipe(), edit)

    assert result["components"] == [
        {
            "name": "Main",
            "ingredients": [{"name": "egg", "quantity": None, "unit": None, "notes": None}],
            "steps": ["Cook egg"],
            "notes": None,
        }
    ]


def test_edit_keeps_equipment_for_older_apps_and_replaces_it_when_sent():
    old = {**recipe(), "equipment": ["Large pot"]}
    edit = {"title": "Rice", "components": [{"name": "Main", "ingredients": [], "steps": []}]}
    assert _build_edited_extracted(old, RecipeEdit(**edit))["equipment"] == ["Large pot"]
    sent = RecipeEdit(**edit, equipment=[" Rice cooker ", "", "Spoon"])
    assert _build_edited_extracted(old, sent)["equipment"] == ["Rice cooker", "Spoon"]
    assert _build_edited_extracted(old, RecipeEdit(**edit, equipment=[]))["equipment"] == []
