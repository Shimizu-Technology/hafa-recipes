"""Optional estimates retain source provenance through review and older clients."""

import random
import re
import time
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.models.schemas import RecipeExtracted
from app.recipe_estimates import (
    LEGACY_INCOMPLETE_PATTERN,
    QuantityEstimate,
    is_diagnostic_note,
    normalize_recipe_estimates,
    source_is_incomplete,
)
from app.recipe_review import apply_recipe_review, assess_recipe_review, review_response_fields
from app.routers.recipes import RecipeEdit, _build_edited_extracted
from app.services.llm_client import ExtractionResult, LLMService
from app.services.prompts import (
    RECIPE_SCHEMA,
    get_multi_image_ocr_prompt,
    get_ocr_extraction_prompt,
    get_pasted_text_recipe_extraction_prompt,
    get_recipe_extraction_prompt,
    get_tiktok_slideshow_prompt,
    get_video_frame_extraction_prompt,
)

ESTIMATE = {
    "quantity": "1/2",
    "unit": "cup",
    "reason": "Enough liquid to loosen the sauce for four servings.",
}


def recipe():
    return {
        "title": "Rice with sauce",
        "sourceUrl": "https://example.test/recipe",
        "servings": 4,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "rice", "quantity": "2", "unit": "cups", "notes": None},
                    {
                        "name": "water",
                        "quantity": None,
                        "unit": None,
                        "notes": None,
                        "quantityEstimate": dict(ESTIMATE),
                    },
                ],
                "steps": ["Simmer rice and loosen the sauce with water."],
                "notes": None,
            }
        ],
        "notes": "Let the rice rest before serving.",
    }


def assess(value, **kwargs):
    return assess_recipe_review(
        value, source_type="instagram", extraction_method="video", content_revision=1, **kwargs
    )


def edit(value, **changes):
    payload = {
        "title": value["title"],
        "servings": value["servings"],
        "components": deepcopy(value["components"]),
        "notes": value["notes"],
    }
    return _build_edited_extracted(value, RecipeEdit.model_validate({**payload, **changes}))


def test_source_amount_wins_and_estimate_survives_public_schema():
    value = recipe()
    value["components"][0]["ingredients"][0]["quantityEstimate"] = ESTIMATE
    value["components"][0]["ingredients"][1]["quantityEstimate"]["raw_text"] = "private"
    response = RecipeExtracted.model_validate(value)
    rice, water = response.model_dump()["components"][0]["ingredients"]
    assert rice["quantity"] == "2" and rice["quantityEstimate"] is None
    assert water["quantity"] is None and water["unit"] is None
    assert water["quantityEstimate"] == ESTIMATE
    assert "raw_text" not in response.model_dump_json()


@pytest.mark.parametrize("amount", ["-1", "0", "1/0", "lots", "NaN", "1-2", "100001"])
def test_invalid_estimate_is_dropped_without_replacing_source(amount):
    with pytest.raises(ValidationError):
        QuantityEstimate.model_validate({**ESTIMATE, "quantity": amount})
    value = recipe()
    value["components"][0]["ingredients"][1]["quantityEstimate"]["quantity"] = amount
    ingredient = normalize_recipe_estimates(value)["components"][0]["ingredients"][1]
    assert ingredient["quantity"] is None and "quantityEstimate" not in ingredient


def test_estimate_is_optional_review_never_source_supported():
    value = recipe()
    assessment = assess(value)
    amount = next(
        field
        for field in assessment.evidence["fields"]
        if field["path"] == "components.0.ingredients.1.quantity"
    )
    assert amount == {
        "path": "components.0.ingredients.1.quantity",
        "status": "estimated",
        "quantityStatus": "estimated",
    }
    assert assessment.state == "needs_review"
    assert assessment.evidence["assessment"]["issues"][0]["code"] == "estimated_quantity"
    model = SimpleNamespace(
        source_type="instagram", extraction_method="video", content_revision=1, is_public=True
    )
    apply_recipe_review(model, value)
    assert model.is_public is True
    assert review_response_fields(model, include_evidence=False)["extraction_evidence"] is None
    verified = assess(
        value,
        previous_extracted=value,
        previous_evidence=assessment.evidence,
        verified_paths=["components.0.ingredients.1.quantity"],
    )
    assert verified.state == "ready"
    field = next(
        field
        for field in verified.evidence["fields"]
        if field["path"] == "components.0.ingredients.1.quantity"
    )
    assert field["quantityStatus"] == "estimated" and field["status"] == "user_verified"


def test_legacy_edit_carries_estimate_but_changed_context_invalidates_it():
    value = recipe()
    old_client = deepcopy(value["components"])
    old_client[0]["ingredients"][1].pop("quantityEstimate")
    changed = edit(value, title="Renamed rice", components=old_client)
    assert changed["ingredients"][1]["quantityEstimate"] == ESTIMATE
    assert changed["components"][0]["ingredients"][1]["quantityEstimate"] == ESTIMATE
    for modifications in [
        {"servings": 8},
        {"components": [{**value["components"][0], "steps": ["Make soup instead."]}]},
    ]:
        assert "quantityEstimate" not in edit(value, **modifications)["ingredients"][1]
    corrected = deepcopy(value["components"])
    corrected[0]["ingredients"][1]["quantity"] = "3/4"
    updated = edit(value, components=corrected)
    assert updated["ingredients"][1]["quantity"] == "3/4"
    assert "quantityEstimate" not in updated["ingredients"][1]


def test_incomplete_cookie_description_stays_private_without_estimates_or_diagnostic_notes():
    value = recipe()
    value["title"] = "Pumpkin Cheesecake Cookies"
    value["components"] = [
        {
            "name": "Pumpkin Spice Cookies",
            "ingredients": [
                {"name": "pumpkin", "quantity": None, "unit": None, "quantityEstimate": ESTIMATE},
                {"name": "spices", "quantity": None, "unit": None},
            ],
            "steps": ["Bake pumpkin spice cookies."],
        },
        {
            "name": "Cheesecake Filling",
            "ingredients": [{"name": "cream cheese", "quantity": None, "unit": None}],
            "steps": ["Fill the cookies with creamy cheesecake."],
        },
        {
            "name": "Spiced Sugar Coating",
            "ingredients": [
                {"name": "sugar", "quantity": None, "unit": None},
                {"name": "spices", "quantity": None, "unit": None},
            ],
            "steps": ["Roll the filled cookies in spiced sugar."],
        },
    ]
    value["notes"] = (
        "The description identifies the dish and broad preparation concept but does not provide a full ingredient list, measurements, temperatures, timings, or detailed instructions."
    )
    cleaned = LLMService()._post_process_recipe(value, value["sourceUrl"], "Guam")
    assert cleaned["notes"] is None and cleaned["sourceIncomplete"] is True
    assert all("quantityEstimate" not in item for item in cleaned["ingredients"])
    model = SimpleNamespace(
        source_type="instagram", extraction_method="video", content_revision=1, is_public=True
    )
    assert apply_recipe_review(model, cleaned).state == "source_incomplete"
    assert model.is_public is False
    assert edit(cleaned, title="Renamed cookies")["sourceIncomplete"] is True
    assert edit(cleaned, servings=12)["sourceIncomplete"] is True


def test_source_notes_and_flexible_amounts_remain_unchanged():
    value = recipe()
    value["components"][0]["ingredients"][1]["notes"] = "as needed"
    cleaned = normalize_recipe_estimates(value, clean_import_notes=True)
    assert cleaned["notes"] == value["notes"]
    assert cleaned["components"][0]["ingredients"][1]["notes"] == "as needed"
    assert "quantityEstimate" not in cleaned["components"][0]["ingredients"][1]


def test_all_prompt_paths_offer_separate_estimates_and_require_context():
    prompts = [
        get_pasted_text_recipe_extraction_prompt("source"),
        get_recipe_extraction_prompt("url", "source"),
        get_ocr_extraction_prompt(),
        get_multi_image_ocr_prompt(2),
        get_tiktok_slideshow_prompt(2, "url"),
        get_video_frame_extraction_prompt(
            source_url="url", source_context="source", initial_recipe=None, frame_timestamps=[1.0]
        ),
    ]
    for prompt in prompts:
        assert "quantityEstimate" in prompt and "Never replace a source measurement" in prompt
        assert "Reconcile source-specified totals" in prompt
        assert "Before returning JSON, check every ingredient" in prompt
        assert (
            "Set sourceIncomplete true" in prompt and "Never put extraction diagnostics" in prompt
        )
    ingredient = RECIPE_SCHEMA["properties"]["components"]["items"]["properties"]["ingredients"][
        "items"
    ]
    estimate = ingredient["properties"]["quantityEstimate"]
    assert estimate["additionalProperties"] is False
    assert set(estimate["required"]) == set(estimate["properties"])


@pytest.mark.asyncio
async def test_failed_provider_does_not_fabricate_estimates(monkeypatch):
    service = LLMService()
    service.openai_api_key = "test-key"
    call = AsyncMock(
        return_value=ExtractionResult(
            success=False, error="unavailable", error_code="provider_error"
        )
    )
    monkeypatch.setattr(service, "_try_extraction", call)
    result = await service.extract_from_text(
        "Rice: simmer two cups rice with water for twenty minutes."
    )
    assert result.success is False and result.recipe is None
    assert call.await_count == 2


def test_notes_filter_retains_cooking_advice_and_avoids_duplicate_estimate_review():
    value = recipe()
    value["notes"] = "The source does not provide measurements. Add the water gradually."
    cleaned = normalize_recipe_estimates(value, clean_import_notes=True)
    assert cleaned["notes"] == "Add the water gradually."
    assert cleaned.get("sourceIncomplete") is not True
    value["notes"] = "No additional notes."
    value["lowConfidence"] = True
    value["confidenceWarning"] = "AI-estimated amounts are marked."
    cleaned = LLMService()._post_process_recipe(value, value["sourceUrl"], "Guam")
    assert cleaned["notes"] is None
    assert [issue["code"] for issue in assess(cleaned).evidence["assessment"]["issues"]] == [
        "estimated_quantity"
    ]
    assert cleaned["ingredients"][1] == cleaned["components"][0]["ingredients"][1]


@pytest.mark.parametrize("route", ["/api/recipes/from-capture", "/api/recipes/from-ocr"])
def test_capture_routes_preserve_estimates_and_public_response_hides_evidence(route):
    from datetime import UTC, datetime
    from unittest.mock import Mock
    from uuid import uuid4

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.auth import ClerkUser, get_current_user
    from app.db import get_db
    from app.routers import recipes

    db = AsyncMock()
    captured = {}
    db.add = Mock(side_effect=lambda value: captured.update(recipe=value))

    async def refreshed(value):
        value.id = uuid4()
        value.created_at = datetime.now(UTC)
        value.moderation_status = "active"

    db.refresh.side_effect = refreshed
    app = FastAPI()
    app.include_router(recipes.router)
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: ClerkUser(
        id="stable-user",
        clerk_user_id="clerk-user",
        clerk_issuer="https://clerk.example.test",
        clerk_environment="test",
    )
    with TestClient(app) as client:
        response = client.post(
            route, json={"extracted": recipe(), "is_public": False, "source_type": "photo"}
        )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["extracted"]["components"][0]["ingredients"][1]["quantityEstimate"] == ESTIMATE
    saved = captured["recipe"]
    assert saved.user_id == "stable-user"
    public = recipes.recipe_to_detail_response(saved, None).model_dump()
    assert public["extraction_evidence"] is None and public["raw_text"] is None
    assert public["extracted"]["ingredients"][1]["quantity"] is None
    assert public["extracted"]["ingredients"][1]["quantityEstimate"] == ESTIMATE


LEGACY_DIAGNOSTIC = "Description identifies dish and broad preparation concept but does not provide a full ingredient list, measurements, temperatures, timings, or detailed instructions."


@pytest.mark.asyncio
async def test_legacy_diagnostic_is_private_on_owner_projection_and_loaded_public_policy():
    from app.moderation import is_publicly_viewable
    from app.recipe_estimates import source_is_incomplete

    value = recipe()
    value["notes"] = LEGACY_DIAGNOSTIC
    model = SimpleNamespace(
        extracted=value,
        extraction_method="whisper",
        source_type="instagram",
        review_state="needs_review",
        content_revision=1,
        is_public=True,
        moderation_status="active",
    )
    assert source_is_incomplete(value, extraction_method="whisper")
    assert not await is_publicly_viewable(AsyncMock(), model, None)
    assert (
        review_response_fields(model, include_evidence=True)["review_state"] == "source_incomplete"
    )
    # Reading the old recipe neither changes visibility nor rewrites saved data.
    assert model.is_public is True and model.extracted["notes"] == LEGACY_DIAGNOSTIC
    assert not source_is_incomplete(value, extraction_method="manual")
    value["notes"] = "This recipe does not need a full ingredient list. Use what you have."
    assert not source_is_incomplete(value, extraction_method="whisper")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("extracted", "method"),
    [
        ({"notes": LEGACY_DIAGNOSTIC}, "whisper"),
        ({"notes": "The " + LEGACY_DIAGNOSTIC.lower()}, "whisper"),
        ({"notes": LEGACY_DIAGNOSTIC}, "manual"),
        ({"notes": LEGACY_DIAGNOSTIC}, None),
        ({"notes": "This recipe does not need a full ingredient list."}, "whisper"),
        ({"notes": "Add the water gradually."}, "whisper"),
        ({"sourceIncomplete": True}, "whisper"),
        ({"sourceIncomplete": False}, "whisper"),
        ({"sourceIncomplete": "true"}, "whisper"),
        ({}, None),
    ],
)
async def test_postgres_and_python_completeness_policy_match(extracted, method):
    import os

    from sqlalchemy import String, literal, select
    from sqlalchemy.dialects.postgresql import JSONB
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.moderation import source_incomplete_condition
    from app.recipe_estimates import source_is_incomplete

    database_url = os.environ.get("TEST_DATABASE_URL")
    if not database_url:
        pytest.skip("PostgreSQL parity runs in the repository gate with TEST_DATABASE_URL")
    database_url = database_url.replace("postgresql://", "postgresql+asyncpg://", 1)
    engine = create_async_engine(database_url)
    try:
        async with engine.connect() as connection:
            actual = await connection.scalar(
                select(
                    source_incomplete_condition(
                        literal(extracted, type_=JSONB), literal(method, type_=String)
                    )
                )
            )
        assert actual is source_is_incomplete(extracted, extraction_method=method)
    finally:
        await engine.dispose()


@pytest.mark.parametrize(
    ("provided", "normalized"), [("½", "1/2"), ("1½", "1 1/2"), ("1⁄2", "1/2")]
)
def test_common_fraction_typography_does_not_drop_a_valid_estimate(provided, normalized):
    value = recipe()
    value["components"][0]["ingredients"][1]["quantityEstimate"]["quantity"] = provided
    cleaned = normalize_recipe_estimates(value)
    ingredient = cleaned["components"][0]["ingredients"][1]
    assert ingredient["quantityEstimate"]["quantity"] == normalized
    assert ingredient["quantity"] is None


@pytest.mark.parametrize(
    ("extracted", "method", "expected"),
    [
        ({"notes": LEGACY_DIAGNOSTIC}, "whisper", True),
        ({"notes": LEGACY_DIAGNOSTIC}, "manual", False),
        ({"sourceIncomplete": True}, "whisper", True),
        ({"sourceIncomplete": "true"}, "whisper", False),
        ({"notes": "Add the water gradually."}, "whisper", False),
    ],
)
def test_sqlite_completeness_policy_preserves_test_query_semantics(extracted, method, expected):
    from sqlalchemy import String, create_engine, literal, select
    from sqlalchemy.dialects.postgresql import JSONB

    from app.moderation import source_incomplete_condition

    engine = create_engine("sqlite://")
    try:
        with engine.connect() as connection:
            actual = connection.scalar(
                select(
                    source_incomplete_condition(
                        literal(extracted, type_=JSONB), literal(method, type_=String)
                    )
                )
            )
        assert actual is expected
    finally:
        engine.dispose()


def test_ingredient_note_cleanup_preserves_tips_without_repeating_missing_amount():
    value = recipe()
    value["components"][0]["ingredients"][1]["notes"] = "Amount omitted; add the water gradually."
    cleaned = normalize_recipe_estimates(value, clean_import_notes=True)
    ingredient = cleaned["components"][0]["ingredients"][1]
    assert ingredient["notes"] == "add the water gradually."
    assert ingredient["quantityEstimate"] == ESTIMATE
    assert cleaned["ingredients"][1]["notes"] == ingredient["notes"]
    for diagnostic in [
        "Amount omitted.",
        "Amount not stated.",
        "Quantity not provided in the source.",
    ]:
        value["components"][0]["ingredients"][1]["notes"] = diagnostic
        cleaned = normalize_recipe_estimates(value, clean_import_notes=True)
        assert cleaned["components"][0]["ingredients"][1]["notes"] is None
        assert not cleaned.get("confidenceWarning")


def test_relative_total_is_not_mistaken_for_unbounded_flexible_quantity():
    value = recipe()
    water = value["components"][0]["ingredients"][1]
    water["notes"] = "Add enough water for a total of 2 cups of cooking liquid."
    water["quantityEstimate"] = {
        "quantity": "1",
        "unit": "cup",
        "reason": "The stated total is 2 cups, with 1 cup already supplied by the other liquid.",
    }
    cleaned = normalize_recipe_estimates(value, clean_import_notes=True)
    result = cleaned["components"][0]["ingredients"][1]
    assert result["quantity"] is None and result["unit"] is None
    assert result["quantityEstimate"]["quantity"] == "1"
    assert result["notes"] == water["notes"]


def test_legacy_incomplete_projection_removes_estimates_before_serialization():
    from app.routers.recipes import normalized_recipe_extracted

    value = recipe()
    value["notes"] = LEGACY_DIAGNOSTIC
    value["ingredients"] = deepcopy(value["components"][0]["ingredients"])
    saved = SimpleNamespace(extracted=value, extraction_method="whisper")
    projected = normalized_recipe_extracted(saved)
    assert projected["sourceIncomplete"] is True
    assert all("quantityEstimate" not in ingredient for ingredient in projected["ingredients"])
    assert all(
        "quantityEstimate" not in ingredient
        for component in projected["components"]
        for ingredient in component["ingredients"]
    )
    assert saved.extracted["ingredients"][1]["quantityEstimate"] == ESTIMATE
    assert "sourceIncomplete" not in saved.extracted


def test_each_extraction_confidence_section_exempts_estimate_only_warnings():
    prompts = [
        get_pasted_text_recipe_extraction_prompt("source"),
        get_recipe_extraction_prompt("url", "source"),
        get_ocr_extraction_prompt(),
        get_multi_image_ocr_prompt(2),
        get_tiktok_slideshow_prompt(2, "url"),
        get_video_frame_extraction_prompt(
            source_url="url", source_context="source", initial_recipe=None, frame_timestamps=[1.0]
        ),
    ]
    for prompt in prompts:
        # Check the route-specific rule as well as the shared policy: no later
        # instruction may require a second warning about the estimated amount.
        assert "For estimate-only uncertainty, use exactly" in prompt
        assert prompt.count('"AI-estimated amounts are marked."') == 2
        value = recipe()
        value["lowConfidence"] = True
        value["confidenceWarning"] = "AI-estimated amounts are marked."
        normalized = LLMService()._post_process_recipe(value, value["sourceUrl"], "Guam")
        assert [issue["code"] for issue in assess(normalized).evidence["assessment"]["issues"]] == [
            "estimated_quantity"
        ]
    # Genuine additional uncertainty still gets its own optional source issue.
    value = recipe()
    value["lowConfidence"] = True
    value["confidenceWarning"] = "The cooking time is unclear."
    normalized = LLMService()._post_process_recipe(value, value["sourceUrl"], "Guam")
    assert [issue["code"] for issue in assess(normalized).evidence["assessment"]["issues"]] == [
        "estimated_quantity",
        "source_warning",
    ]


def test_positive_source_references_are_useful_notes_not_diagnostics():
    value = recipe()
    value["notes"] = "The video contains cooking tips. The video shows how to fold the dough."
    normalized = normalize_recipe_estimates(value, clean_import_notes=True)
    assert normalized["notes"] == value["notes"]
    assert not normalized.get("sourceIncomplete")


def test_notes_cleanup_preserves_cooking_clause_after_comma():
    value = recipe()
    value["notes"] = "The source does not provide quantities, chill the dough overnight."
    value["components"][0]["ingredients"][1]["notes"] = "Amount omitted; use softened butter."
    normalized = normalize_recipe_estimates(value, clean_import_notes=True)
    assert normalized["notes"] == "chill the dough overnight."
    assert normalized["components"][0]["ingredients"][1]["notes"] == "use softened butter."


def test_recipes_3_0_0_whole_recipe_verification_fallback_preserves_honest_amounts():
    """Recipes 3.0.0 clients omit verified_paths/review_content_revision and still verify cleanly."""

    from app.routers.recipes import _review_paths_for_edit

    value = recipe()
    model = SimpleNamespace(
        source_type="tiktok",
        extraction_method="caption+whisper",
        content_revision=1,
        is_public=False,
        extracted=deepcopy(value),
        extraction_evidence=None,
    )
    initial = apply_recipe_review(model, value)
    assert initial.state == "needs_review"

    legacy_components = deepcopy(value["components"])
    legacy_components[0]["ingredients"][1].pop("quantityEstimate")
    legacy_edit = RecipeEdit.model_validate(
        {
            "title": "Rice with sauce (verified on 3.0.0)",
            "servings": value["servings"],
            "components": legacy_components,
            "notes": value["notes"],
        }
    )
    verified_paths = _review_paths_for_edit(legacy_edit, model)
    assert verified_paths is None

    updated = _build_edited_extracted(
        model.extracted, legacy_edit, extraction_method=model.extraction_method
    )
    reviewed = apply_recipe_review(
        model,
        updated,
        user_reviewed=verified_paths is None,
        increment_revision=True,
        previous_extracted=None,
        verified_paths=verified_paths,
    )
    assert reviewed.state == "ready"
    assert reviewed.evidence["assessment"]["userReviewed"] is True
    assert model.extracted["components"][0]["ingredients"][1]["quantity"] is None
    assert model.extracted["components"][0]["ingredients"][1]["quantityEstimate"] == ESTIMATE


# The pre-linear pattern, kept so the split matcher is checked against it.
_QUADRATIC_DIAGNOSTIC = re.compile(
    r"\b(?:(?:the )?(?:source|description|caption|transcript|video|image)|extraction|extracted from)\b"
    r".*\b(?:does not (?:provide|include|contain)|could not|not (?:provided|available|stated)|"
    r"missing|limited (?:metadata|information)|no (?:clear|full|complete))\b",
    re.I | re.S,
)
REALISTIC_NOTES = [
    LEGACY_DIAGNOSTIC,
    "The source does not provide the amount of salt.",
    "The caption is missing cooking times.",
    "Extraction could not read the on-screen text.",
    "Video has limited information about the sauce.",
    "The transcript does not include oven temperature.",
    "Extracted from the description; no complete ingredient list.",
    "Image quality was low; amounts not stated.",
    "The description is short. The measurements are missing.",
    "Missing from the source: the baking time.",
    "Could not hear the video clearly, the caption is fine.",
    "Serve warm with rice. Keeps 3 days in the fridge.",
    "Use the source of heat you prefer; a video of this helps.",
    "Add salt to taste. No clear winner between brands.",
    "The recipe is complete.",
    "",
]


@pytest.mark.parametrize("note", REALISTIC_NOTES)
def test_split_diagnostic_matcher_agrees_on_realistic_notes(note):
    assert is_diagnostic_note(note) is bool(_QUADRATIC_DIAGNOSTIC.search(note))


def test_split_diagnostic_matcher_agrees_on_shuffled_fragments():
    fragments = [
        "the source", "source", "Description", "the caption", "transcript", "video", "image",
        "extraction", "extracted from", "does not provide", "does not include", "could not",
        "not stated", "not available", "missing", "limited metadata", "no clear", "no full",
        "sourced", "missingness", "x", "the", "the  source", ",", ".", "\n", "from",
    ]
    rng = random.Random(965)
    for _ in range(4000):
        text = rng.choice([" ", "", "\n", "-"]).join(rng.choices(fragments, k=rng.randint(0, 7)))
        assert is_diagnostic_note(text) is bool(_QUADRATIC_DIAGNOSTIC.search(text)), text


@pytest.mark.parametrize(
    "hostile",
    [
        "source " * 40_000,
        "The source. " * 17_000,
        "missing " * 25_000,
        "extracted from video, " * 9_000,
        "caption " * 20_000 + "x",
        ", " * 100_000,
    ],
    ids=["source-repeat", "sentences", "missing-repeat", "extracted-from", "caption-tail", "commas"],
)
def test_diagnostic_matching_is_linear_on_hostile_notes(hostile):
    started = time.process_time()
    assert is_diagnostic_note(hostile) is False
    assert time.process_time() - started < 1.0
    # Notes on an imported recipe are normalized on every read.
    started = time.process_time()
    normalize_recipe_estimates({"notes": hostile, "components": []}, clean_import_notes=True)
    assert time.process_time() - started < 1.0


# The pre-fix pattern: `\s+` followed by an optional lead-in that may itself start with space.
_OLD_LEGACY_INCOMPLETE = re.compile(
    r"^(?:the )?(?:description|caption|transcript|source)\s+(?:.{0,250}\s)?"
    r"(?:does not provide a (?:full|complete) ingredient list|"
    r"does not (?:include|contain) (?:the )?(?:ingredients|cooking instructions)|"
    r"provides only a (?:dish )?description)(?:\W|$)",
    re.I | re.S,
)
LEGACY_NOTES = [
    LEGACY_DIAGNOSTIC,
    "The " + LEGACY_DIAGNOSTIC.lower(),
    "The caption does not provide a complete ingredient list.",
    "Transcript  does not include the ingredients.",
    "Source\tdoes not contain cooking instructions.",
    "Description\nprovides only a dish description.",
    "The source provides only a description of the dish.",
    "Caption " + "x" * 250 + " does not include ingredients.",
    "Caption " + "x" * 251 + " does not include ingredients.",
    "Caption " + "x " * 124 + "does not include ingredients.",
    "Caption " + "x " * 126 + "does not include ingredients.",
    "Caption    " + "x" * 249 + " does not include ingredients.",
    "Caption    " + "x" * 250 + " does not include ingredients.",
    "Source does not provide a full ingredient list, so amounts vary.",
    "Source of heat matters; the caption says nothing else.",
    "Serve with rice. The description is lovely.",
    "",
]


@pytest.mark.parametrize("note", LEGACY_NOTES)
def test_legacy_incomplete_pattern_still_matches_what_it_did(note):
    new = re.search(LEGACY_INCOMPLETE_PATTERN, note.strip(), re.I | re.S)
    assert bool(new) is bool(_OLD_LEGACY_INCOMPLETE.search(note.strip()))


def test_legacy_incomplete_pattern_agrees_on_shuffled_fragments():
    fragments = [
        "the", "The source", "caption", "Description", "transcript", "source", " ", "  ", "\n", "\t",
        "does not provide a full ingredient list", "does not include the ingredients",
        "does not contain cooking instructions", "provides only a dish description",
        "x" * 120, "x" * 240, "word", ".", ",",
    ]
    rng = random.Random(966)
    for _ in range(4000):
        text = "".join(rng.choices(fragments, k=rng.randint(1, 8))).strip()
        assert bool(re.search(LEGACY_INCOMPLETE_PATTERN, text, re.I | re.S)) is bool(
            _OLD_LEGACY_INCOMPLETE.search(text)
        ), text


@pytest.mark.parametrize(
    "hostile",
    [
        "source" + " " * 200_000 + ".",
        "The caption" + " " * 200_000 + "x",
        "transcript " + "a " * 100_000,
        "description\n" * 20_000,
        "source" + " \t" * 100_000,
    ],
    ids=["spaces", "spaces-after-the", "word-run", "newlines", "mixed-whitespace"],
)
def test_legacy_incomplete_check_is_linear_on_hostile_notes(hostile):
    # Read on every load of an imported recipe through normalized_recipe_extracted.
    started = time.process_time()
    assert source_is_incomplete({"notes": hostile}, extraction_method="whisper") is False
    assert time.process_time() - started < 1.0
