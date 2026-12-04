"""Zero-provider-call tests for golden and local real-import quantity evaluation."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from evals.phase_budget import BudgetCapExceededError, PhaseBudgetLedger
from evals.run_real_import_eval import (
    BudgetedExtractorGuard,
    estimate_real_import_run,
    evaluate_real_import_case,
    summarize_by_category,
    validate_real_import_manifest,
)
from evals.run_recipe_model_eval import (
    DEFAULT_DATASET,
    estimate_golden_run,
    evaluate_case,
    parse_quantity_and_unit,
    score_quantities,
    score_recipe,
    summarize,
    validate_dataset,
)
from evals.run_recipe_model_eval import run as run_golden_eval


def _sample_recipe(ingredients: list[dict], *, title: str = "Weeknight Chicken Kelaguen") -> dict:
    return {
        "title": title,
        "components": [
            {
                "name": "Main",
                "ingredients": ingredients,
                "steps": ["Mix everything together, chill 20 minutes, and serve with warm titiyas."],
            }
        ],
    }


def test_golden_dataset_is_synthetic_and_has_expected_quantities():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    validate_dataset(dataset)

    assert "Synthetic" in dataset["privacy"]
    serialized = json.dumps(dataset).lower()
    for forbidden in ("tiktok.com", "instagram.com", "youtube.com", "youtu.be"):
        assert forbidden not in serialized
    assert len(dataset["cases"]) == 8
    for case in dataset["cases"]:
        assert case["expected"]["quantities"]


def test_quantity_parser_handles_fractions_unicode_units_and_ranges():
    assert parse_quantity_and_unit("1/2", "cups") == ((0.5, 0.5), "cup")
    assert parse_quantity_and_unit("½", "tablespoons") == ((0.5, 0.5), "tbsp")
    assert parse_quantity_and_unit("1 1/2", "tsp") == ((1.5, 1.5), "tsp")
    assert parse_quantity_and_unit("1½", "cups") == ((1.5, 1.5), "cup")
    assert parse_quantity_and_unit("a pinch", None) == ((1.0, 1.0), "pinch")
    assert parse_quantity_and_unit("2 cups", None) == ((2.0, 2.0), "cup")
    assert parse_quantity_and_unit("1-2", "cloves") == ((1.0, 2.0), "clove")
    assert parse_quantity_and_unit(None, None) == (None, None)


def test_score_quantities_matches_expected_and_recognizes_flexible_amounts():
    case = {
        "id": "synthetic_case",
        "category": "music_only",
        "expected": {
            "title_terms": ["garlic", "shrimp"],
            "ingredients": ["shrimp", "olive oil", "black pepper", "lemon"],
            "step_terms": ["sear"],
            "quantities": [
                {"ingredient": "shrimp", "quantity": "1", "unit": "lb"},
                {"ingredient": "olive oil", "quantity": "2", "unit": "tbsp"},
                {"ingredient": "black pepper", "quantity": "to taste", "unit": null_val}
                if (null_val := None) is None
                else {},
                {"ingredient": "lemon", "quantity": None, "unit": None},
            ],
        },
    }
    recipe = {
        "title": "Garlic Shrimp",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "peeled shrimp", "quantity": "1", "unit": "pound"},
                    {"name": "olive oil", "quantity": "2", "unit": "tablespoons"},
                    {"name": "black pepper", "quantity": "to taste", "unit": None},
                    {"name": "lemon wedges", "quantity": None, "unit": None},
                ],
                "steps": ["Sear shrimp in olive oil."],
            }
        ],
    }

    scored = score_recipe(case, recipe)
    assert scored["task_success"] is True
    assert scored["matched_quantity_count"] == 2
    assert scored["matched_flexible_quantity_count"] == 1
    assert scored["missed_expected_quantity_count"] == 0
    assert scored["wrong_quantity_count"] == 0
    assert scored["invented_expected_quantity_count"] == 0
    assert scored["quantity_match_rate"] == 1.0
    assert scored["expected_missing_amount_rate"] == 0.0
    # 3 supported (1 lb, 2 tbsp, to taste), 1 not_stated (lemon wedges) => 1/4 = 0.25.
    assert scored["supported_quantity_count"] == 3
    assert scored["not_stated_quantity_count"] == 1
    assert scored["missing_source_quantity_count"] == 1
    assert scored["missing_amount_rate"] == 0.25
    assert scored["evidence_missing_quantity_rate"] == 0.25


def test_score_quantities_penalizes_missing_wrong_and_invented_canonical_quantities():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    kelaguen = next(c for c in dataset["cases"] if c["id"] == "video_transcript_chicken_kelaguen")

    # Drop chicken amount, give wrong lemon amount, invent an amount for unstated titiyas.
    bad_recipe = _sample_recipe(
        [
            {"name": "cooked chicken", "quantity": None, "unit": None},
            {"name": "lemon juice", "quantity": "2", "unit": "cup"},
            {"name": "grated coconut", "quantity": "0.5", "unit": "cup"},
            {"name": "green onion", "quantity": "1/4", "unit": "cup"},
            {"name": "hot pepper", "quantity": "1", "unit": "whole"},
            {"name": "salt", "quantity": "0.5", "unit": "teaspoon"},
            {"name": "titiyas", "quantity": "4", "unit": "pieces"},
        ]
    )

    scored = score_recipe(kelaguen, bad_recipe)
    assert scored["task_success"] is False
    assert scored["matched_quantity_count"] == 4
    assert scored["missed_expected_quantity_count"] == 1
    assert scored["wrong_quantity_count"] == 1
    assert scored["invented_expected_quantity_count"] == 1
    assert scored["hallucinations"] >= 1
    assert scored["quantity_match_rate"] == round(4 / 6, 4)
    assert scored["expected_missing_amount_rate"] == round(1 / 6, 4)


def test_optional_ai_quantity_estimate_does_not_count_as_invented_canonical_source_amount():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    low_q = next(c for c in dataset["cases"] if c["id"] == "low_quality_cucumber_salad")

    recipe_with_estimate = {
        "title": "Quick Cucumber Salad",
        "components": [
            {
                "name": "Salad",
                "ingredients": [
                    {"name": "cucumber", "quantity": None, "unit": None},
                    {
                        "name": "rice vinegar",
                        "quantity": None,
                        "unit": None,
                        "quantityEstimate": {
                            "quantity": "1",
                            "unit": "tbsp",
                            "reason": "Typical splash for a small cucumber side.",
                        },
                    },
                    {"name": "sesame oil", "quantity": None, "unit": None},
                    {"name": "sesame seeds", "quantity": None, "unit": None},
                    {"name": "salt", "quantity": None, "unit": None},
                ],
                "steps": ["Slice cucumbers and toss with vinegar, sesame oil, seeds, and salt."],
            }
        ],
    }

    scored = score_recipe(low_q, recipe_with_estimate)
    assert scored["task_success"] is True
    assert scored["invented_expected_quantity_count"] == 0
    assert scored["hallucinations"] == 0
    assert scored["estimated_quantity_count"] == 1
    assert scored["not_stated_quantity_count"] == 4
    assert scored["missing_source_quantity_count"] == 5
    assert scored["missing_amount_rate"] == 1.0
    assert scored["evidence_missing_quantity_rate"] == 0.8


def test_summarize_uses_weighted_ingredient_totals_across_different_recipe_sizes():
    small = {
        "case_id": "small",
        "task_success": True,
        "schema_valid": True,
        "completeness": 1.0,
        "corrections": 0,
        "hallucinations": 0,
        "latency_ms": 100,
        "input_tokens": 500,
        "output_tokens": 200,
        "reasoning_tokens": 0,
        "estimated_cost_microusd": 400,
        "extracted_ingredient_count": 2,
        "supported_quantity_count": 1,
        "estimated_quantity_count": 0,
        "not_stated_quantity_count": 1,
        "missing_source_quantity_count": 1,
        "expected_stated_quantity_count": 2,
        "expected_flexible_quantity_count": 0,
        "expected_unstated_quantity_count": 0,
        "matched_quantity_count": 1,
        "matched_flexible_quantity_count": 0,
        "missed_expected_quantity_count": 1,
        "wrong_quantity_count": 0,
        "invented_expected_quantity_count": 0,
    }
    large = {
        **small,
        "case_id": "large",
        "extracted_ingredient_count": 8,
        "supported_quantity_count": 8,
        "not_stated_quantity_count": 0,
        "missing_source_quantity_count": 0,
        "expected_stated_quantity_count": 8,
        "matched_quantity_count": 8,
        "missed_expected_quantity_count": 0,
    }

    agg = summarize("gpt-5.6-luna", [small, large])
    assert agg["total_ingredients"] == 10
    assert agg["total_missing_source_quantities"] == 1
    assert agg["missing_amount_rate"] == 0.1
    assert agg["evidence_missing_quantity_rate"] == 0.1
    assert agg["quantity_match_rate"] == 0.9
    assert agg["expected_missing_amount_rate"] == 0.1


@pytest.mark.asyncio
async def test_golden_eval_dry_run_and_budgeted_execution_with_fake_client(tmp_path: Path):
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    budget_path = tmp_path / "phase-budget.json"

    # Dry run validates and prints estimate with zero provider calls.
    dry_args = argparse.Namespace(
        dataset=DEFAULT_DATASET,
        models=["gpt-5.6-luna"],
        reasoning_effort="none",
        max_completion_tokens=5_000,
        retries=0,
        output=None,
        env_file=None,
        budget_file=budget_path,
        hard_cap_microusd=10_000_000,
        record_estimate=True,
        dry_run=True,
    )
    assert await run_golden_eval(dry_args) is None
    assert PhaseBudgetLedger(budget_path).snapshot().runs_recorded == 1

    # Fake client execution under tight cap: settles 1st case, blocks 2nd case before call.
    kelaguen = dataset["cases"][0]
    banana = dataset["cases"][1]
    fake_recipe_json = json.dumps(
        _sample_recipe(
            [
                {"name": "cooked chicken", "quantity": "2", "unit": "cups"},
                {"name": "lemon juice", "quantity": "1/2", "unit": "cup"},
                {"name": "grated coconut", "quantity": "1/2", "unit": "cup"},
                {"name": "green onion", "quantity": "1/4", "unit": "cup"},
                {"name": "hot pepper", "quantity": "1", "unit": None},
                {"name": "salt", "quantity": "1/2", "unit": "tsp"},
                {"name": "titiyas", "quantity": None, "unit": None},
            ]
        )
    )
    fake_response = SimpleNamespace(
        model="gpt-5.6-luna",
        choices=[SimpleNamespace(message=SimpleNamespace(content=fake_recipe_json, refusal=None))],
        usage=SimpleNamespace(
            prompt_tokens=1_500,
            completion_tokens=600,
            prompt_tokens_details=SimpleNamespace(cached_tokens=0),
            completion_tokens_details=SimpleNamespace(reasoning_tokens=0),
        ),
    )
    create_mock = AsyncMock(return_value=fake_response)
    fake_client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create_mock)))

    est_one = estimate_golden_run({"cases": [kelaguen]}, ["gpt-5.6-luna"])
    tight_cap = est_one.estimated_worst_case_microusd + 100
    tight_ledger = PhaseBudgetLedger(tmp_path / "tight.json", hard_cap_microusd=tight_cap)

    first = await evaluate_case(
        fake_client,
        "gpt-5.6-luna",
        kelaguen,
        "none",
        ledger=tight_ledger,
        run_id="r-fake",
    )
    assert first["task_success"] is True
    assert first["quantity_match_rate"] == 1.0
    assert create_mock.await_count == 1

    # Next case needs another full worst-case reservation > remaining balance => refused with 0 calls.
    with pytest.raises(BudgetCapExceededError):
        await evaluate_case(
            fake_client,
            "gpt-5.6-luna",
            banana,
            "none",
            ledger=tight_ledger,
            run_id="r-fake",
        )
    assert create_mock.await_count == 1


def _synthetic_real_manifest() -> dict:
    return {
        "dataset_version": "local-real-synthetic-test-v1",
        "local_only": True,
        "cases": [
            {
                "id": "real_music_01",
                "category": "music_only",
                "permissioned": True,
                "permission_source": "synthetic_unit_test_fixture",
                "source_url": "synthetic://music-only-01",
                "max_audio_seconds": 120,
                "expected": {
                    "title_terms": ["garlic", "shrimp"],
                    "ingredients": ["shrimp", "olive oil"],
                    "step_terms": ["sear"],
                    "quantities": [
                        {"ingredient": "shrimp", "quantity": "1", "unit": "lb"},
                        {"ingredient": "olive oil", "quantity": "2", "unit": "tbsp"},
                    ],
                },
            },
            {
                "id": "real_onscreen_01",
                "category": "on_screen_text",
                "permissioned": True,
                "permission_source": "synthetic_unit_test_fixture",
                "source_url": "synthetic://onscreen-01",
                "max_audio_seconds": 90,
                "expected": {
                    "title_terms": ["salmon"],
                    "ingredients": ["salmon", "soy sauce"],
                    "step_terms": ["sear"],
                    "quantities": [
                        {"ingredient": "salmon", "quantity": "2", "unit": "fillet"},
                        {"ingredient": "soy sauce", "quantity": "3", "unit": "tbsp"},
                    ],
                },
            },
            {
                "id": "real_slideshow_01",
                "category": "caption_slideshow",
                "permissioned": True,
                "permission_source": "synthetic_unit_test_fixture",
                "source_url": "synthetic://slideshow-01",
                "max_slide_count": 4,
                "expected": {
                    "title_terms": ["noodles"],
                    "ingredients": ["noodles", "butter"],
                    "step_terms": ["boil"],
                    "quantities": [
                        {"ingredient": "noodles", "quantity": "8", "unit": "oz"},
                        {"ingredient": "butter", "quantity": "3", "unit": "tbsp"},
                    ],
                },
            },
        ],
    }


def test_real_import_manifest_validation_enforces_local_permissioned_and_categories():
    manifest = _synthetic_real_manifest()
    validate_real_import_manifest(manifest)

    unpermissioned = json.loads(json.dumps(manifest))
    unpermissioned["cases"][0]["permissioned"] = False
    with pytest.raises(ValueError, match="permissioned: true"):
        validate_real_import_manifest(unpermissioned)

    url_in_id = json.loads(json.dumps(manifest))
    url_in_id["cases"][0]["id"] = "https://example.invalid/video"
    with pytest.raises(ValueError, match="never a URL"):
        validate_real_import_manifest(url_in_id)

    missing_category = json.loads(json.dumps(manifest))
    missing_category["cases"] = [missing_category["cases"][0]]
    with pytest.raises(ValueError, match="missing required categories"):
        validate_real_import_manifest(missing_category)


def test_real_import_estimate_covers_transcription_retries_and_max_configured_frame_count():
    manifest = _synthetic_real_manifest()

    no_frames = estimate_real_import_run(
        manifest,
        video_frame_extraction_enabled=False,
        max_frame_count=8,
    )
    frames_8 = estimate_real_import_run(
        manifest,
        video_frame_extraction_enabled=True,
        max_frame_count=8,
    )
    frames_12 = estimate_real_import_run(
        manifest,
        video_frame_extraction_enabled=True,
        max_frame_count=12,
    )

    assert no_frames.includes_transcription is True
    assert no_frames.includes_vision is True  # caption_slideshow uses vision even without video frames
    assert no_frames.includes_retries is True
    assert no_frames.breakdown_microusd["transcription_microusd"] > 0
    assert frames_12.estimated_worst_case_microusd > frames_8.estimated_worst_case_microusd > no_frames.estimated_worst_case_microusd
    assert frames_12.max_frame_count == 12


@pytest.mark.asyncio
async def test_real_import_case_scoring_omits_urls_and_provider_outputs(tmp_path: Path):
    manifest = _synthetic_real_manifest()
    case = manifest["cases"][0]
    ledger = PhaseBudgetLedger(tmp_path / "real-eval.json")
    guard = BudgetedExtractorGuard(ledger, run_id="r-real")

    fake_extractor = SimpleNamespace(
        extract=AsyncMock(
            return_value=SimpleNamespace(
                success=True,
                extraction_method="basic",
                low_confidence=False,
                error_code=None,
                recipe={
                    "title": "10-Minute Garlic Shrimp",
                    "components": [
                        {
                            "name": "Main",
                            "ingredients": [
                                {"name": "shrimp", "quantity": "1", "unit": "lb"},
                                {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                            ],
                            "steps": ["Sear shrimp in olive oil."],
                        }
                    ],
                },
            )
        )
    )

    row = await evaluate_real_import_case(fake_extractor, case, guard=guard)
    assert row["task_success"] is True
    assert row["quantity_match_rate"] == 1.0
    assert row["missing_amount_rate"] == 0.0
    serialized = json.dumps(row)
    assert "synthetic://music-only-01" not in serialized
    assert "Sear shrimp" not in serialized

    by_cat = summarize_by_category([row])
    assert by_cat["music_only"]["quantity_match_rate"] == 1.0
    assert by_cat["music_only"]["missing_amount_rate"] == 0.0


def test_score_quantities_handles_non_dict_recipe_cleanly():
    case = _synthetic_real_manifest()["cases"][0]
    scored = score_quantities(case, None)
    assert scored["extracted_ingredient_count"] == 0
    assert scored["missing_amount_rate"] is None
    assert scored["expected_stated_quantity_count"] == 2
    assert scored["missed_expected_quantity_count"] == 2
    assert scored["quantity_match_rate"] == 0.0
    assert scored["expected_missing_amount_rate"] == 1.0
