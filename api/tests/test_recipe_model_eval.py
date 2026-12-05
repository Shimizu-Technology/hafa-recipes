"""Zero-provider-call tests for golden and local real-import quantity evaluation."""

from __future__ import annotations

import argparse
import json
import logging
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from evals.phase_budget import (
    BudgetCapExceededError,
    BudgetModelMismatchError,
    BudgetRecordError,
    PhaseBudgetLedger,
)
from evals.run_real_import_eval import (
    MAX_SLIDESHOW_IMAGES,
    BudgetedExtractorGuard,
    RealImportRuntimeConfig,
    compare_real_import_reports,
    compute_manifest_fingerprint,
    estimate_real_import_run,
    evaluate_real_import_case,
    summarize_by_category,
    validate_real_import_manifest,
)
from evals.run_real_import_eval import run as run_real_import_eval
from evals.run_recipe_model_eval import (
    DEFAULT_DATASET,
    build_case_budget_spec,
    estimate_golden_run,
    evaluate_case,
    parse_quantity_and_unit,
    score_quantities,
    score_recipe,
    summarize,
    validate_dataset,
)
from evals.run_recipe_model_eval import run as run_golden_eval


def _init_ledger(path: Path, *, hard_cap_microusd: int = 10_000_000) -> PhaseBudgetLedger:
    ledger = PhaseBudgetLedger(
        hard_cap_microusd=hard_cap_microusd,
        _test_ledger_path=path,
    )
    ledger.init_ledger()
    return ledger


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
    assert len(dataset["cases"]) == 9
    for case in dataset["cases"]:
        assert case["expected"]["quantities"]


def test_linked_site_golden_case_enforces_caption_audio_site_precedence():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    linked_case = next(
        c for c in dataset["cases"] if c["id"] == "linked_site_music_only_honey_garlic_tofu"
    )
    assert linked_case["category"] == "linked_recipe_site"

    # Caption (14 oz tofu) > Audio (3 tbsp honey) > Linked site (remaining amounts).
    precedence_ok = {
        "title": "Crispy Honey Garlic Tofu",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "firm tofu", "quantity": "14", "unit": "oz"},
                    {"name": "cornstarch", "quantity": "2", "unit": "tbsp"},
                    {"name": "soy sauce", "quantity": "2", "unit": "tbsp"},
                    {"name": "honey", "quantity": "3", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "3", "unit": "cloves"},
                    {"name": "sesame oil", "quantity": "1", "unit": "tbsp"},
                ],
                "steps": [
                    "Press and cube the tofu, then toss with cornstarch.",
                    "Pan-fry tofu in sesame oil for 8 minutes until crispy.",
                    "Stir in garlic, soy sauce, and honey and simmer for 2 minutes until glazed.",
                ],
            }
        ],
    }
    scored_ok = score_recipe(linked_case, precedence_ok)
    assert scored_ok["task_success"] is True
    assert scored_ok["quantity_match_rate"] == 1.0
    assert scored_ok["wrong_quantity_count"] == 0

    # If the linked site overwrites caption (16 oz instead of 14 oz) or audio (2 tbsp instead of 3 tbsp), scoring fails.
    site_overwrote = json.loads(json.dumps(precedence_ok))
    site_overwrote["components"][0]["ingredients"][0]["quantity"] = "16"
    site_overwrote["components"][0]["ingredients"][3]["quantity"] = "2"
    scored_bad = score_recipe(linked_case, site_overwrote)
    assert scored_bad["task_success"] is False
    assert scored_bad["wrong_quantity_count"] == 2


def test_golden_budget_spec_includes_response_format_schema_and_pinned_image_detail():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    slideshow_case = next(c for c in dataset["cases"] if c["category"] == "caption_slideshow")

    messages_high, spec_high = build_case_budget_spec(
        "gpt-5.6-luna", slideshow_case, vision_detail="high"
    )
    messages_low, spec_low = build_case_budget_spec(
        "gpt-5.6-luna", slideshow_case, vision_detail="low"
    )

    assert spec_high.schema_input_bytes > 1_000
    assert spec_high.image_specs is not None
    assert len(spec_high.image_specs) == 2
    assert all(img.detail == "high" and (img.width, img.height) == (1200, 1600) for img in spec_high.image_specs)
    assert spec_low.image_specs is not None
    assert len(spec_low.image_specs) == 2
    assert all(img.detail == "low" for img in spec_low.image_specs)
    assert spec_high.worst_case_microusd() > spec_low.worst_case_microusd()

    # Verify outgoing message payloads carry explicit detail.
    image_parts_high = [p for p in messages_high[1]["content"] if p.get("type") == "image_url"]
    image_parts_low = [p for p in messages_low[1]["content"] if p.get("type") == "image_url"]
    assert len(image_parts_high) == 2
    assert len(image_parts_low) == 2
    assert all(p["image_url"]["detail"] == "high" for p in image_parts_high)
    assert all(p["image_url"]["detail"] == "low" for p in image_parts_low)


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
                {"ingredient": "black pepper", "quantity": "to taste", "unit": None},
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
    assert scored["estimated_amount_rate"] == 0.0
    assert scored["source_missing_amount_rate"] == 0.25


def test_score_quantities_penalizes_missing_wrong_and_invented_canonical_quantities():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    kelaguen = next(c for c in dataset["cases"] if c["id"] == "video_transcript_chicken_kelaguen")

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


def test_production_comparable_missing_amount_rate_counts_not_stated_only():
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
    # Production missingQuantityCount counts `not_stated` only (4/5 = 0.8).
    assert scored["missing_amount_rate"] == 0.8
    assert scored["evidence_missing_quantity_rate"] == 0.8
    assert scored["estimated_amount_rate"] == 0.2
    assert scored["source_missing_amount_rate"] == 1.0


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
        "supported_quantity_count": 0,
        "estimated_quantity_count": 1,
        "not_stated_quantity_count": 1,
        "missing_source_quantity_count": 2,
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
        "estimated_quantity_count": 0,
        "not_stated_quantity_count": 0,
        "missing_source_quantity_count": 0,
        "expected_stated_quantity_count": 8,
        "matched_quantity_count": 8,
        "missed_expected_quantity_count": 0,
    }

    agg = summarize("gpt-5.6-luna", [small, large])
    assert agg["total_ingredients"] == 10
    assert agg["total_evidence_missing_quantities"] == 1
    assert agg["total_estimated_quantities"] == 1
    assert agg["total_missing_source_quantities"] == 2
    assert agg["missing_amount_rate"] == 0.1
    assert agg["evidence_missing_quantity_rate"] == 0.1
    assert agg["estimated_amount_rate"] == 0.1
    assert agg["source_missing_amount_rate"] == 0.2
    assert agg["quantity_match_rate"] == 0.9
    assert agg["expected_missing_amount_rate"] == 0.1


@pytest.mark.asyncio
async def test_golden_eval_init_ledger_dry_run_and_budgeted_execution_with_fake_client(
    tmp_path: Path,
):
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    budget_path = tmp_path / "phase-budget.json"
    test_ledger = PhaseBudgetLedger(_test_ledger_path=budget_path)

    base_args = dict(
        dataset=DEFAULT_DATASET,
        models=["gpt-5.6-luna"],
        reasoning_effort="none",
        vision_detail="high",
        max_completion_tokens=5_000,
        retries=0,
        output=None,
        env_file=None,
        hard_cap_microusd=10_000_000,
        record_estimate=True,
        dry_run=True,
        init_ledger=False,
    )

    # Missing ledger refuses dry-run before initialization.
    with pytest.raises(BudgetRecordError, match="missing"):
        await run_golden_eval(argparse.Namespace(**base_args), _test_ledger=test_ledger)

    # One-time --init-ledger creates it; second --init-ledger refuses.
    assert (
        await run_golden_eval(
            argparse.Namespace(**{**base_args, "init_ledger": True}),
            _test_ledger=test_ledger,
        )
        is None
    )
    with pytest.raises(BudgetRecordError, match="already exists"):
        await run_golden_eval(
            argparse.Namespace(**{**base_args, "init_ledger": True}),
            _test_ledger=test_ledger,
        )

    # Report output path targeting ledger or control files is refused immediately.
    with pytest.raises(BudgetRecordError, match="Refusing to write report"):
        await run_golden_eval(
            argparse.Namespace(**{**base_args, "output": budget_path}),
            _test_ledger=test_ledger,
        )

    # Dry run validates and prints/records estimate with zero provider calls.
    assert await run_golden_eval(argparse.Namespace(**base_args), _test_ledger=test_ledger) is None
    assert PhaseBudgetLedger(_test_ledger_path=budget_path).snapshot().runs_recorded == 1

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
        service_tier="default",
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
    tight_ledger = _init_ledger(tmp_path / "tight.json", hard_cap_microusd=tight_cap)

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
    assert create_mock.await_args.kwargs["service_tier"] == "default"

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


def test_real_import_estimate_covers_35_slide_default_caption_fallback_and_pinned_allowlist():
    manifest = _synthetic_real_manifest()

    # Slideshow-only manifest without max_slide_count defaults to 35 slides AND accounts for
    # the caption text-extraction fallback branch (model_microusd > 0).
    slideshow_only = {
        **manifest,
        "cases": [manifest["cases"][2]],
    }
    slideshow_cfg = RealImportRuntimeConfig(
        primary_model="gpt-5.6-luna",
        fallback_model="gpt-5.6-terra",
        ocr_model="gpt-5.6-luna",
        ocr_fallback_model="gpt-5.6-terra",
        allow_fallback=True,
    )
    est_slides = estimate_real_import_run(slideshow_only, config=slideshow_cfg)
    assert est_slides.max_frame_count == MAX_SLIDESHOW_IMAGES == 35
    assert est_slides.includes_vision is True
    assert est_slides.breakdown_microusd["vision_microusd"] > 0
    assert est_slides.breakdown_microusd["model_microusd"] > 0
    # Allowlist is ALWAYS non-empty even when fallback is enabled.
    assert slideshow_cfg.allowed_models == frozenset(
        {"gpt-5.6-luna", "gpt-5.6-terra", "whisper-1"}
    )

    no_fb_cfg = RealImportRuntimeConfig(
        primary_model="gpt-5.6-luna",
        fallback_model="gpt-5.6-terra",
        ocr_model="gpt-5.6-luna",
        ocr_fallback_model="gpt-5.6-terra",
        allow_fallback=False,
    )
    assert no_fb_cfg.allowed_models == frozenset({"gpt-5.6-luna", "whisper-1"})
    est_no_fb = estimate_real_import_run(slideshow_only, config=no_fb_cfg)
    assert est_no_fb.estimated_worst_case_microusd < est_slides.estimated_worst_case_microusd

    # Video frame recovery increases estimate from 8 to 12 frames.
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
    assert no_frames.includes_vision is True
    assert no_frames.includes_retries is True
    assert no_frames.breakdown_microusd["transcription_microusd"] > 0
    assert (
        frames_12.estimated_worst_case_microusd
        > frames_8.estimated_worst_case_microusd
        > no_frames.estimated_worst_case_microusd
    )

    # Single-pass video extraction budgets one text LLM pass per video (same as website_text).
    video_only = {**manifest, "cases": [manifest["cases"][0]]}
    website_only = {
        **manifest,
        "cases": [{**manifest["cases"][0], "id": "website-01", "category": "website_text"}],
    }
    est_video = estimate_real_import_run(video_only, config=slideshow_cfg)
    est_website = estimate_real_import_run(website_only, config=slideshow_cfg)
    assert est_video.breakdown_microusd["model_microusd"] == est_website.breakdown_microusd["model_microusd"]


@pytest.mark.asyncio
async def test_manifest_fingerprint_verified_at_comparison_and_before_run(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    manifest_v1 = _synthetic_real_manifest()
    fp_v1 = compute_manifest_fingerprint(manifest_v1)
    assert fp_v1.startswith("sha256:")

    # Changing a URL or expected quantity without changing dataset_version MUST change fingerprint.
    manifest_drifted = json.loads(json.dumps(manifest_v1))
    manifest_drifted["cases"][0]["source_url"] = "synthetic://music-only-01-changed"
    fp_drifted = compute_manifest_fingerprint(manifest_drifted)
    assert fp_drifted != fp_v1

    baseline_report = {
        "dataset_version": manifest_v1["dataset_version"],
        "manifest_fingerprint": fp_v1,
        "generated_at": "2026-12-01T00:00:00+00:00",
        "summary": {
            "missing_amount_rate": 0.4,
            "estimated_amount_rate": 0.1,
            "source_missing_amount_rate": 0.5,
            "quantity_match_rate": 0.6,
            "task_success_rate": 0.5,
        },
        "by_category": {
            "music_only": {
                "missing_amount_rate": 0.5,
                "estimated_amount_rate": 0.0,
                "quantity_match_rate": 0.5,
                "task_success_rate": 0.5,
            }
        },
    }
    candidate_report = {
        **baseline_report,
        "generated_at": "2026-12-02T00:00:00+00:00",
        "summary": {
            "missing_amount_rate": 0.2,
            "estimated_amount_rate": 0.2,
            "source_missing_amount_rate": 0.4,
            "quantity_match_rate": 0.85,
            "task_success_rate": 0.75,
        },
    }
    comparison = compare_real_import_reports(
        baseline_report,
        candidate_report,
        expected_manifest_fingerprint=fp_v1,
    )
    assert comparison["manifest_fingerprint"] == fp_v1
    assert comparison["missing_amount_rate_delta"] == -0.2
    assert comparison["quantity_match_rate_delta"] == 0.25

    with pytest.raises(ValueError, match="Manifest fingerprint mismatch"):
        compare_real_import_reports(
            baseline_report,
            {**candidate_report, "manifest_fingerprint": fp_drifted},
        )

    # Verify CLI run() checks baseline fingerprint and report path safety BEFORE starting.
    ledger_path = tmp_path / "fp-budget.json"
    fp_ledger = _init_ledger(ledger_path)

    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(json.dumps(manifest_drifted), encoding="utf-8")
    baseline_path = tmp_path / "baseline.json"
    baseline_path.write_text(json.dumps(baseline_report), encoding="utf-8")

    args = argparse.Namespace(
        manifest=manifest_path,
        primary_model="gpt-5.6-luna",
        fallback_model="gpt-5.6-terra",
        ocr_model="gpt-5.6-luna",
        ocr_fallback_model="gpt-5.6-terra",
        transcription_model="whisper-1",
        no_fallback=False,
        video_frames=False,
        max_frame_count=8,
        max_slide_count=35,
        vision_detail="high",
        label="",
        output=None,
        save_baseline=None,
        compare_baseline=baseline_path,
        env_file=None,
        hard_cap_microusd=10_000_000,
        init_ledger=False,
        allow_partial_categories=False,
        record_estimate=False,
        dry_run=True,
    )
    with pytest.raises(ValueError, match="Manifest fingerprint mismatch"):
        await run_real_import_eval(args, _test_ledger=fp_ledger)

    # Output or save_baseline targeting ledger/control files is refused immediately.
    bad_out_args = argparse.Namespace(**{**vars(args), "compare_baseline": None, "output": ledger_path})
    with pytest.raises(BudgetRecordError, match="Refusing to write report"):
        await run_real_import_eval(bad_out_args, _test_ledger=fp_ledger)
    bad_base_args = argparse.Namespace(
        **{**vars(args), "compare_baseline": None, "save_baseline": fp_ledger._control_path}
    )
    with pytest.raises(BudgetRecordError, match="Refusing to write report"):
        await run_real_import_eval(bad_base_args, _test_ledger=fp_ledger)


@pytest.mark.asyncio
async def test_real_import_sanitized_logging_boundary_hides_sentinels_on_success_and_error(
    tmp_path: Path,
    capfd: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
):
    """End-to-end RecipeExtractor + sanitized boundary emits zero sentinels on success and error."""

    from app.services import extractor as extractor_mod
    from app.services import llm_client

    url_sentinel = "https://example.invalid/SECRET_URL_SENTINEL_9182"
    location_sentinel = "SECRET_LOCATION_SENTINEL_4421"
    notes_sentinel = "SECRET_NOTES_SENTINEL_7731"
    provider_sentinel = "SECRET_PROVIDER_STEP_SENTINEL_5519"
    warning_sentinel = "SECRET_WARNING_SENTINEL_6604"
    subproc_sentinel = "SECRET_SUBPROC_SENTINEL_8832"
    error_sentinel = "SECRET_ERROR_SENTINEL_2290"
    all_sentinels = (
        url_sentinel,
        location_sentinel,
        notes_sentinel,
        provider_sentinel,
        warning_sentinel,
        subproc_sentinel,
        error_sentinel,
    )

    case = {
        "id": "real_sentinel_01",
        "category": "music_only",
        "permissioned": True,
        "permission_source": "synthetic_unit_test_fixture",
        "source_url": url_sentinel,
        "location": location_sentinel,
        "notes": notes_sentinel,
        "fast_mode": True,
        "expected": {
            "title_terms": ["garlic", "shrimp"],
            "ingredients": ["shrimp", "olive oil"],
            "step_terms": ["sear"],
            "quantities": [
                {"ingredient": "shrimp", "quantity": "1", "unit": "lb"},
                {"ingredient": "olive oil", "quantity": "2", "unit": "tbsp"},
            ],
        },
    }

    ledger = _init_ledger(tmp_path / "sentinel-budget.json")
    runtime_config = RealImportRuntimeConfig(
        primary_model="gpt-5.6-luna",
        fallback_model="gpt-5.6-terra",
        allow_fallback=False,
    )
    guard = BudgetedExtractorGuard(ledger, run_id="r-sentinel", runtime_config=runtime_config)

    # 1. Success path exercising real RecipeExtractor.extract() (which prints url & location!),
    # Python logging, subprocess inherited stdout/stderr, and BudgetedExtractorGuard chat settlement.
    fake_metadata = SimpleNamespace(
        title="Garlic Shrimp",
        description="1 lb shrimp, 2 tbsp olive oil. Sear shrimp in hot pan for 3 minutes.",
        thumbnail=None,
        photo_slides=[],
    )

    async def fake_acquire(_svc, _url, _platform):
        logging.getLogger("hafa.eval.test").warning(
            "leaked warning %s %s", url_sentinel, warning_sentinel
        )
        # Subprocess attempting to write directly to inherited stdout and stderr.
        subprocess.run(
            [
                sys.executable,
                "-c",
                f"import sys; print('{subproc_sentinel}'); print('{subproc_sentinel}', file=sys.stderr)",
            ],
            check=True,
        )
        return SimpleNamespace(metadata=fake_metadata, failures=[])

    recipe_payload = {
        "title": "10-Minute Garlic Shrimp",
        "sourceUrl": url_sentinel,
        "servings": 2,
        "times": {"prep": "5 min", "cook": "5 min", "total": "10 min"},
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": "1", "unit": "lb", "notes": None, "estimatedCost": 6.0, "quantityEstimate": None},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp", "notes": None, "estimatedCost": 0.5, "quantityEstimate": None},
                ],
                "steps": [f"Sear shrimp in olive oil ({provider_sentinel})."],
                "notes": None,
            }
        ],
        "equipment": ["skillet"],
        "notes": None,
        "mealTypes": ["dinner"],
        "tags": ["shrimp", "quick", "garlic", "dinner", "seafood"],
        "totalEstimatedCost": 6.5,
        "costLocation": location_sentinel,
        "sourceIncomplete": False,
        "lowConfidence": True,
        "confidenceWarning": warning_sentinel,
        "nutrition": {
            "perServing": {"calories": 250, "protein": 24, "carbs": 2, "fat": 14, "fiber": 0, "sugar": 0, "sodium": 400},
            "total": {"calories": 500, "protein": 48, "carbs": 4, "fat": 28, "fiber": 0, "sugar": 0, "sodium": 800},
        },
    }

    async def fake_httpx_post(self, url, *args, **kwargs):
        return httpx.Response(
            200,
            json={
                "model": "gpt-5.6-luna",
                "service_tier": "default",
                "choices": [{"message": {"content": json.dumps(recipe_payload)}}],
                "usage": {"prompt_tokens": 900, "completion_tokens": 300},
            },
            request=httpx.Request("POST", str(url)),
        )

    monkeypatch.setattr(extractor_mod, "acquire_video_metadata", fake_acquire)
    monkeypatch.setattr(llm_client.httpx.AsyncClient, "post", fake_httpx_post)
    monkeypatch.setattr(llm_client.llm_service, "openai_api_key", "test-only-never-dispatched")

    real_extractor = extractor_mod.RecipeExtractor()
    capfd.readouterr()  # Clear prior output.
    with guard.patch_services():
        success_row = await evaluate_real_import_case(real_extractor, case, guard=guard)

    success_captured = capfd.readouterr()
    success_combined = success_captured.out + success_captured.err + json.dumps(success_row)
    assert success_row["extraction_success"] is True
    assert success_row["task_success"] is True
    assert success_row["provider_calls"] == 1
    assert ledger.snapshot().settled_charges == 1
    for sentinel in all_sentinels:
        assert sentinel not in success_combined

    # 2. Error paths: both an extractor failure result with leaky error_code AND an unhandled
    # exception printing traceback with sentinels must emit zero sentinels.
    class _LeakyErrorExtractor:
        async def extract(self, *, url: str, location: str, notes: str, fast_mode: bool):
            print(f"Leaking on error: {url} {location} {notes}")
            print(f"stderr leak: {error_sentinel}", file=sys.stderr)
            subprocess.run(
                [sys.executable, "-c", f"print('{subproc_sentinel}')"],
                check=True,
            )
            return SimpleNamespace(
                success=False,
                extraction_method=f"bad/{url_sentinel}",
                low_confidence=False,
                error=f"{error_sentinel} {provider_sentinel}",
                error_code=f"BAD_{url_sentinel}",
                recipe=None,
            )

    capfd.readouterr()
    error_row = await evaluate_real_import_case(_LeakyErrorExtractor(), case, guard=guard)
    err_captured = capfd.readouterr()
    err_combined = err_captured.out + err_captured.err + json.dumps(error_row)
    assert error_row["extraction_success"] is False
    assert error_row["error_code"] == "extraction_failed"
    assert error_row["extraction_method"] == "unknown"
    for sentinel in all_sentinels:
        assert sentinel not in err_combined

    class _RaisingExtractor:
        async def extract(self, *, url: str, location: str, notes: str, fast_mode: bool):
            print(f"Before raise: {url} {location}")
            raise RuntimeError(f"boom {url} {error_sentinel} {provider_sentinel}")

    capfd.readouterr()
    raised_row = await evaluate_real_import_case(_RaisingExtractor(), case, guard=guard)
    raised_captured = capfd.readouterr()
    raised_combined = raised_captured.out + raised_captured.err + json.dumps(raised_row)
    assert raised_row["extraction_success"] is False
    assert raised_row["error_code"] == "RuntimeError"
    for sentinel in all_sentinels:
        assert sentinel not in raised_combined

    by_cat = summarize_by_category([success_row])
    assert by_cat["music_only"]["quantity_match_rate"] == 1.0
    assert by_cat["music_only"]["missing_amount_rate"] == 0.0


def test_score_quantities_handles_non_dict_recipe_cleanly():
    case = _synthetic_real_manifest()["cases"][0]
    scored = score_quantities(case, None)
    assert scored["extracted_ingredient_count"] == 0
    assert scored["missing_amount_rate"] is None
    assert scored["estimated_amount_rate"] is None
    assert scored["source_missing_amount_rate"] is None
    assert scored["expected_stated_quantity_count"] == 2
    assert scored["missed_expected_quantity_count"] == 2
    assert scored["quantity_match_rate"] == 0.0
    assert scored["expected_missing_amount_rate"] == 1.0


@pytest.mark.asyncio
async def test_golden_eval_served_model_mismatch_settles_worst_case_and_halts(tmp_path: Path):
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    kelaguen = dataset["cases"][0]
    _, spec = build_case_budget_spec("gpt-5.6-terra", kelaguen)
    expected_worst = spec.worst_case_microusd()

    # Fake client reports Luna on a Terra request -> must settle at Terra worst-case and halt.
    fake_response = SimpleNamespace(
        model="gpt-5.6-luna",
        service_tier="default",
        choices=[SimpleNamespace(message=SimpleNamespace(content="{}", refusal=None))],
        usage=SimpleNamespace(
            prompt_tokens=100,
            completion_tokens=20,
            prompt_tokens_details=SimpleNamespace(cached_tokens=0),
            completion_tokens_details=SimpleNamespace(reasoning_tokens=0),
        ),
    )
    fake_client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=AsyncMock(return_value=fake_response)))
    )
    ledger_path = tmp_path / "golden-mismatch.json"
    ledger = _init_ledger(ledger_path)

    with pytest.raises(BudgetModelMismatchError, match="does not match reserved route"):
        await evaluate_case(
            fake_client,
            "gpt-5.6-terra",
            kelaguen,
            "none",
            ledger=ledger,
            run_id="r-golden-mismatch",
        )

    snap = PhaseBudgetLedger(_test_ledger_path=ledger_path).snapshot()
    assert snap.halted is True
    assert snap.settled_microusd == expected_worst


@pytest.mark.asyncio
async def test_recovered_video_frame_failure_surfaces_sanitized_error_code(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
):
    """When video frame recovery fails and caption draft succeeds, surface a sanitized error_code."""

    from app.services import extractor as extractor_mod
    from app.services import llm_client
    from app.services import video as video_mod

    url_sentinel = "https://www.tiktok.com/@secret/video/999888777"
    secret_detail = "SECRET_FRAME_ERR_4123"
    case = {
        "id": "real_frame_recovery_01",
        "category": "on_screen_text",
        "permissioned": True,
        "permission_source": "synthetic_unit_test_fixture",
        "source_url": url_sentinel,
        "location": "Guam",
        "fast_mode": False,
        "expected": {
            "title_terms": ["garlic", "shrimp"],
            "ingredients": ["shrimp", "olive oil"],
            "step_terms": ["sear"],
            "quantities": [
                {"ingredient": "shrimp", "quantity": "1", "unit": "lb"},
                {"ingredient": "olive oil", "quantity": "2", "unit": "tbsp"},
            ],
        },
    }

    fake_metadata = SimpleNamespace(
        title="Garlic Shrimp",
        description="Ingredients: 1 lb shrimp, 2 tbsp olive oil. Toss and cook in a hot skillet for 3 minutes.",
        thumbnail=None,
        photo_slides=[],
    )
    # Return a recipe missing quantities so _check_extraction_confidence marks low_confidence=True,
    # triggering _attempt_video_frame_recovery on the caption draft.
    caption_draft_recipe = {
        "title": "Garlic Shrimp",
        "sourceUrl": url_sentinel,
        "servings": 2,
        "times": {"prep": "5 min", "cook": "5 min", "total": "10 min"},
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": None, "unit": None, "notes": None, "estimatedCost": 6.0, "quantityEstimate": None},
                    {"name": "olive oil", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5, "quantityEstimate": None},
                ],
                "steps": ["Sear shrimp in olive oil."],
                "notes": None,
            }
        ],
        "equipment": ["skillet"],
        "notes": None,
        "mealTypes": ["dinner"],
        "tags": ["shrimp", "quick", "garlic", "dinner", "seafood"],
        "totalEstimatedCost": 6.5,
        "costLocation": "Guam",
        "sourceIncomplete": True,
        "lowConfidence": True,
        "confidenceWarning": "Missing quantities",
        "nutrition": {
            "perServing": {"calories": 250, "protein": 24, "carbs": 2, "fat": 14, "fiber": 0, "sugar": 0, "sodium": 400},
            "total": {"calories": 500, "protein": 48, "carbs": 4, "fat": 28, "fiber": 0, "sugar": 0, "sodium": 800},
        },
    }

    async def fake_acquire(_svc, _url, _platform):
        return SimpleNamespace(metadata=fake_metadata, failures=[])

    async def fake_httpx_post(self, url, *args, **kwargs):
        return httpx.Response(
            200,
            json={
                "model": "gpt-5.6-luna",
                "service_tier": "default",
                "choices": [{"message": {"content": json.dumps(caption_draft_recipe)}}],
                "usage": {"prompt_tokens": 500, "completion_tokens": 200},
            },
            request=httpx.Request("POST", str(url)),
        )

    async def fake_extract_frames(_url: str):
        return SimpleNamespace(
            success=False,
            frames=[],
            error=f"ffmpeg failed on {url_sentinel} ({secret_detail})",
            error_code="NO_VIDEO_FRAMES",
        )

    async def fake_download_audio(_url: str):
        return SimpleNamespace(
            success=False,
            file_path=None,
            error="audio unavailable",
            error_code="NO_AUDIO",
            friendly_error="audio unavailable",
        )

    async def fake_ytdlp_metadata(_url: str):
        return fake_metadata

    monkeypatch.setattr(extractor_mod, "acquire_video_metadata", fake_acquire)
    monkeypatch.setattr(video_mod.video_service, "download_audio", fake_download_audio)
    monkeypatch.setattr(video_mod.video_service, "get_video_metadata_ytdlp", fake_ytdlp_metadata)
    monkeypatch.setattr(llm_client.httpx.AsyncClient, "post", fake_httpx_post)
    monkeypatch.setattr(llm_client.llm_service, "openai_api_key", "test-only-never-dispatched")
    monkeypatch.setattr(
        extractor_mod,
        "settings",
        SimpleNamespace(video_frame_extraction_enabled=True),
    )
    monkeypatch.setattr(video_mod.video_service, "extract_video_frames", fake_extract_frames)

    ledger = _init_ledger(tmp_path / "frame-recovery.json")
    runtime_config = RealImportRuntimeConfig(
        primary_model="gpt-5.6-luna",
        fallback_model="gpt-5.6-terra",
        allow_fallback=False,
        video_frame_extraction_enabled=True,
        max_frame_count=8,
    )
    guard = BudgetedExtractorGuard(ledger, run_id="r-frame-rec", runtime_config=runtime_config)
    real_extractor = extractor_mod.RecipeExtractor()

    capsys.readouterr()
    with guard.patch_services():
        row = await evaluate_real_import_case(real_extractor, case, guard=guard)
    captured = capsys.readouterr()
    combined = captured.out + captured.err + json.dumps(row)

    # Caption draft still succeeds, AND the recovered frame failure surfaces a sanitized error_code.
    assert row["extraction_success"] is True
    assert row["error_code"] == "NO_VIDEO_FRAMES"
    assert any(
        ev["stage"] == "video_frame_extraction"
        and ev["status"] == "failed"
        and ev["error_code"] == "NO_VIDEO_FRAMES"
        for ev in row["stage_events"]
    )
    assert url_sentinel not in combined
    assert secret_detail not in combined

    # Unsafe/leaky raw error_code is sanitized to a safe fallback token.
    async def fake_leaky_frame_code(_url: str):
        return SimpleNamespace(
            success=False,
            frames=[],
            error=f"boom {url_sentinel}",
            error_code=f"FAIL:{url_sentinel}",
        )

    monkeypatch.setattr(video_mod.video_service, "extract_video_frames", fake_leaky_frame_code)
    capsys.readouterr()
    with guard.patch_services():
        row_sanitized = await evaluate_real_import_case(real_extractor, case, guard=guard)
    captured2 = capsys.readouterr()
    combined2 = captured2.out + captured2.err + json.dumps(row_sanitized)
    assert row_sanitized["extraction_success"] is True
    assert row_sanitized["error_code"] == "stage_failed"
    assert url_sentinel not in combined2


def test_spoken_compound_fractions_and_ingredient_identity_scoring():
    # Spoken fractions from kelaguen transcript parse before single leading number words.
    assert parse_quantity_and_unit("one half cup", None) == ((0.5, 0.5), "cup")
    assert parse_quantity_and_unit("one quarter cup", None) == ((0.25, 0.25), "cup")
    assert parse_quantity_and_unit("three quarters cup", None) == ((0.75, 0.75), "cup")
    assert parse_quantity_and_unit("one and a half cups", None) == ((1.5, 1.5), "cup")
    assert parse_quantity_and_unit("half a teaspoon", None) == ((0.5, 0.5), "tsp")
    assert parse_quantity_and_unit("one cup", None) == ((1.0, 1.0), "cup")

    # Distinct ingredient substitution ("peanut butter" for "butter") must NOT earn credit.
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    banana_case = next(c for c in dataset["cases"] if c["id"] == "website_text_banana_bread")
    base_ingredients = [
        {"name": "ripe bananas", "quantity": "3", "unit": None},
        {"name": "melted butter", "quantity": "1/3", "unit": "cup"},
        {"name": "brown sugar", "quantity": "3/4", "unit": "cup"},
        {"name": "beaten egg", "quantity": "1", "unit": None},
        {"name": "vanilla extract", "quantity": "1", "unit": "tsp"},
        {"name": "baking soda", "quantity": "1", "unit": "tsp"},
        {"name": "salt", "quantity": "a pinch", "unit": None},
        {"name": "all-purpose flour", "quantity": "1 1/2", "unit": "cups"},
    ]
    good_recipe = {
        "title": "Classic Banana Bread",
        "components": [
            {
                "name": "Main",
                "ingredients": base_ingredients,
                "steps": ["Mash bananas, fold in flour, and bake 55 minutes."],
            }
        ],
    }
    good_score = score_recipe(banana_case, good_recipe)
    assert good_score["task_success"] is True
    assert good_score["matched_quantity_count"] == 8
    assert good_score["hallucinations"] == 0

    substituted = [
        {"name": "peanut butter", "quantity": "1/3", "unit": "cup"}
        if ing["name"] == "melted butter"
        else ing
        for ing in base_ingredients
    ]
    bad_recipe = {
        "title": "Classic Banana Bread",
        "components": [
            {
                "name": "Main",
                "ingredients": substituted,
                "steps": ["Mash bananas, fold in flour, and bake 55 minutes."],
            }
        ],
    }
    bad_score = score_recipe(banana_case, bad_recipe)
    assert bad_score["task_success"] is False
    assert bad_score["matched_quantity_count"] == 7
    assert bad_score["missed_stated_quantity_count"] == 1
    assert bad_score["hallucinations"] >= 1


def test_flexible_and_stated_misses_and_unstated_canonical_unit_penalties():
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    slideshow_case = next(c for c in dataset["cases"] if c["category"] == "caption_slideshow")
    # 6 stated + 1 flexible ("green onion: for garnish").
    no_recipe = score_quantities(slideshow_case, None)
    assert no_recipe["missed_stated_quantity_count"] == 6
    assert no_recipe["missed_flexible_quantity_count"] == 1
    assert no_recipe["missed_expected_quantity_count"] == 7
    assert no_recipe["expected_missing_amount_rate"] == 1.0

    empty_recipe = {"title": "Garlic Noodles", "components": [{"name": "Main", "ingredients": [], "steps": ["Boil"]}]}
    empty_scored = score_quantities(slideshow_case, empty_recipe)
    assert empty_scored["missed_stated_quantity_count"] == 6
    assert empty_scored["missed_flexible_quantity_count"] == 1
    assert empty_scored["missed_expected_quantity_count"] == 7
    assert empty_scored["expected_missing_amount_rate"] == 1.0

    agg = summarize(
        "gpt-5.6-luna",
        [
            {
                "case_id": slideshow_case["id"],
                "task_success": False,
                "schema_valid": False,
                "completeness": 0.0,
                "corrections": 7,
                "hallucinations": 0,
                "latency_ms": 50,
                "input_tokens": 100,
                "output_tokens": 10,
                "reasoning_tokens": 0,
                "estimated_cost_microusd": 100,
                **empty_scored,
            }
        ],
    )
    assert agg["total_missed_stated_quantities"] == 6
    assert agg["total_missed_flexible_quantities"] == 1
    assert agg["total_missed_expected_quantities"] == 7
    assert agg["expected_missing_amount_rate"] == 1.0

    # Unstated expectation with canonical unit ("tbsp") is penalized, while quantityEstimate unit is allowed.
    music_case = next(c for c in dataset["cases"] if c["category"] == "music_only")
    invented_unit_recipe = {
        "title": "Garlic Shrimp",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": "1", "unit": "lb"},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "4", "unit": "cloves"},
                    {"name": "paprika", "quantity": "1/2", "unit": "tsp"},
                    {"name": "black pepper", "quantity": "to taste", "unit": None},
                    {"name": "lemon", "quantity": None, "unit": "tbsp"},
                ],
                "steps": ["Heat, sear, serve."],
            }
        ],
    }
    assert score_quantities(music_case, invented_unit_recipe)["invented_expected_quantity_count"] == 1

    estimated_unit_recipe = {
        "title": "Garlic Shrimp",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": "1", "unit": "lb"},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "4", "unit": "cloves"},
                    {"name": "paprika", "quantity": "1/2", "unit": "tsp"},
                    {"name": "black pepper", "quantity": "to taste", "unit": None},
                    {
                        "name": "lemon",
                        "quantity": None,
                        "unit": None,
                        "quantityEstimate": {"quantity": "1", "unit": "tbsp", "basis": "typical", "confidence": "medium"},
                    },
                ],
                "steps": ["Heat, sear, serve."],
            }
        ],
    }
    assert score_quantities(music_case, estimated_unit_recipe)["invented_expected_quantity_count"] == 0


@pytest.mark.asyncio
async def test_validation_rejects_incomplete_expected_metadata_timestamps_and_nonzero_retries(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))

    # Missing dataset_version or privacy is rejected before dispatch.
    no_privacy = {k: v for k, v in dataset.items() if k != "privacy"}
    with pytest.raises(ValueError, match="privacy"):
        validate_dataset(no_privacy)
    no_version = {k: v for k, v in dataset.items() if k != "dataset_version"}
    with pytest.raises(ValueError, match="dataset_version"):
        validate_dataset(no_version)

    # Mismatched or invalid frame_timestamps is rejected with the case id.
    bad_ts = json.loads(json.dumps(dataset))
    video_case = next(c for c in bad_ts["cases"] if c["modality"] == "video_frames")
    video_case["frame_timestamps"] = [1.0]
    with pytest.raises(ValueError, match=video_case["id"]):
        validate_dataset(bad_ts)

    # Missing expected.step_terms fails before any provider call.
    bad_expected = json.loads(json.dumps(dataset))
    del bad_expected["cases"][0]["expected"]["step_terms"]
    bad_dataset_path = tmp_path / "bad-dataset.json"
    bad_dataset_path.write_text(json.dumps(bad_expected), encoding="utf-8")
    ledger = _init_ledger(tmp_path / "val-ledger.json")

    base_golden_args = dict(
        dataset=bad_dataset_path,
        models=["gpt-5.6-luna"],
        reasoning_effort="none",
        vision_detail="high",
        max_completion_tokens=5_000,
        retries=0,
        output=None,
        env_file=None,
        hard_cap_microusd=10_000_000,
        record_estimate=False,
        dry_run=False,
        init_ledger=False,
    )
    with pytest.raises(ValueError, match="expected.step_terms"):
        await run_golden_eval(argparse.Namespace(**base_golden_args), _test_ledger=ledger)
    assert ledger.snapshot().settled_charges == 0
    assert ledger.snapshot().runs_recorded == 0

    # Nonzero --retries is rejected in golden eval before estimation/dispatch.
    with pytest.raises(ValueError, match="--retries must be 0"):
        await run_golden_eval(
            argparse.Namespace(**{**base_golden_args, "dataset": DEFAULT_DATASET, "retries": 1}),
            _test_ledger=ledger,
        )

    # Real-import manifest missing expected.title_terms fails before any provider call.
    bad_manifest = _synthetic_real_manifest()
    del bad_manifest["cases"][0]["expected"]["title_terms"]
    with pytest.raises(ValueError, match="expected.title_terms"):
        validate_real_import_manifest(bad_manifest)


@pytest.mark.asyncio
async def test_evaluate_case_empty_choices_recovers_after_settlement_and_malformed_usage_halts(
    tmp_path: Path,
):
    from evals.phase_budget import BudgetPricingError
    from evals.run_recipe_model_eval import _extract_cache_write_tokens

    # Malformed prompt_tokens_details raises BudgetPricingError in both dict and SDK branches.
    assert _extract_cache_write_tokens({"usage": {"prompt_tokens": 10}}) is None
    with pytest.raises(BudgetPricingError, match="Malformed provider usage"):
        _extract_cache_write_tokens({"usage": {"prompt_tokens_details": ["bad"]}})
    with pytest.raises(BudgetPricingError, match="Malformed provider usage"):
        _extract_cache_write_tokens(SimpleNamespace(usage=SimpleNamespace(prompt_tokens_details="bad")))

    dataset = json.loads(DEFAULT_DATASET.read_text(encoding="utf-8"))
    kelaguen = dataset["cases"][0]

    # 1. Empty choices after settlement returns an error row (not model_refusal) and keeps settled cost.
    empty_choices_response = SimpleNamespace(
        model="gpt-5.6-luna",
        service_tier="default",
        choices=[],
        usage=SimpleNamespace(
            prompt_tokens=1_000,
            completion_tokens=100,
            prompt_tokens_details=SimpleNamespace(cached_tokens=0),
            completion_tokens_details=SimpleNamespace(reasoning_tokens=0),
        ),
    )
    fake_client = SimpleNamespace(
        chat=SimpleNamespace(
            completions=SimpleNamespace(create=AsyncMock(return_value=empty_choices_response))
        )
    )
    ledger_ok = _init_ledger(tmp_path / "empty-choices.json")
    row = await evaluate_case(
        fake_client,
        "gpt-5.6-luna",
        kelaguen,
        "none",
        ledger=ledger_ok,
        run_id="r-empty",
    )
    assert row["error_code"] == "empty_choices"
    assert row["task_success"] is False
    assert row["estimated_cost_microusd"] > 0
    assert ledger_ok.snapshot().settled_charges == 1
    assert ledger_ok.snapshot().halted is False

    # 2. Pre-settlement provider error still propagates and leaves the reservation unresolved.
    failing_client = SimpleNamespace(
        chat=SimpleNamespace(
            completions=SimpleNamespace(create=AsyncMock(side_effect=RuntimeError("network drop")))
        )
    )
    ledger_err = _init_ledger(tmp_path / "pre-settle-err.json")
    with pytest.raises(RuntimeError, match="network drop"):
        await evaluate_case(
            failing_client,
            "gpt-5.6-luna",
            kelaguen,
            "none",
            ledger=ledger_err,
            run_id="r-fail",
        )
    assert ledger_err.snapshot().unresolved_charges == 1


def test_print_estimate_respects_halted_flag(capsys: pytest.CaptureFixture[str]):
    from evals.phase_budget import RunEstimate
    from evals.run_recipe_model_eval import print_estimate

    est = RunEstimate(
        entry_point="recipe_golden_eval",
        cases_count=1,
        models=("gpt-5.6-luna",),
        estimated_typical_microusd=100,
        estimated_worst_case_microusd=200,
    )
    print_estimate(est, 10_000, halted=True)
    out = capsys.readouterr().out
    assert "fits_headroom=False" in out

    print_estimate(est, 10_000, halted=False)
    out2 = capsys.readouterr().out
    assert "fits_headroom=True" in out2


@pytest.mark.asyncio
async def test_real_import_partial_slides_cached_tokens_and_unresolved_cost_none(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from app.services import llm_client, photo_posts

    ledger = _init_ledger(tmp_path / "real-metrics.json")
    guard = BudgetedExtractorGuard(ledger, run_id="r-metrics")

    # 1. Partial photo slide download surfaces PHOTO_SLIDES_PARTIAL without leaking raw notes.
    async def fake_download_photo_images(slides, *args, **kwargs):
        return [(0, "ZmFrZQ==")], ["Read 1 of 2 slides; secret-note-123"]

    monkeypatch.setattr(photo_posts, "download_photo_images", fake_download_photo_images)

    case = _synthetic_real_manifest()["cases"][0]

    class _SlidesExtractor:
        async def extract(self, **_kwargs):
            imgs, _notes = await photo_posts.download_photo_images([["u1"], ["u2"]])
            assert len(imgs) == 1
            # Simulate one settled chat call with cached prompt tokens.
            async def fake_post(url, *, json, **_kw):
                return httpx.Response(
                    200,
                    json={
                        "model": "gpt-5.6-luna",
                        "service_tier": "default",
                        "choices": [{"message": {"content": "{}"}}],
                        "usage": {
                            "prompt_tokens": 500,
                            "completion_tokens": 100,
                            "prompt_tokens_details": {"cached_tokens": 120},
                        },
                    },
                    request=httpx.Request("POST", url),
                )

            await guard.execute_chat_post(
                fake_post,
                "https://api.openai.com/v1/chat/completions",
                payload={
                    "model": "gpt-5.6-luna",
                    "messages": [{"role": "user", "content": "Extract"}],
                    "max_completion_tokens": 500,
                },
                kwargs={},
            )
            return SimpleNamespace(
                success=True,
                extraction_method="photo_slideshow",
                low_confidence=False,
                error_code=None,
                recipe={
                    "title": "Garlic Shrimp",
                    "components": [
                        {
                            "name": "Main",
                            "ingredients": [
                                {"name": "shrimp", "quantity": "1", "unit": "lb"},
                                {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                            ],
                            "steps": ["Sear shrimp."],
                        }
                    ],
                },
            )

    with guard.patch_services():
        row = await evaluate_real_import_case(_SlidesExtractor(), case, guard=guard)

    assert row["error_code"] == "PHOTO_SLIDES_PARTIAL"
    assert "secret-note-123" not in json.dumps(row)
    assert row["cached_input_tokens"] == 120
    assert row["estimated_cost_microusd"] > 0

    # 2. A case with an HTTP 500 (unresolved charge) followed by a retry reports None total cost.
    class _RetryAfter500Extractor:
        async def extract(self, **_kwargs):
            attempts = 0

            async def fake_post(url, *, json, **_kw):
                nonlocal attempts
                attempts += 1
                if attempts == 1:
                    return httpx.Response(500, request=httpx.Request("POST", url))
                return httpx.Response(
                    200,
                    json={
                        "model": "gpt-5.6-luna",
                        "service_tier": "default",
                        "choices": [{"message": {"content": "{}"}}],
                        "usage": {"prompt_tokens": 200, "completion_tokens": 50},
                    },
                    request=httpx.Request("POST", url),
                )

            payload = {
                "model": "gpt-5.6-luna",
                "messages": [{"role": "user", "content": "Extract"}],
                "max_completion_tokens": 500,
            }
            r1 = await guard.execute_chat_post(
                fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
            )
            assert r1.status_code == 500
            r2 = await guard.execute_chat_post(
                fake_post, "https://api.openai.com/v1/chat/completions", payload=payload, kwargs={}
            )
            assert r2.status_code == 200
            return SimpleNamespace(
                success=False,
                extraction_method="caption",
                low_confidence=False,
                error_code="RETRY_PARTIAL",
                recipe=None,
            )

    unresolved_row = await evaluate_real_import_case(_RetryAfter500Extractor(), case, guard=guard)
    assert unresolved_row["estimated_cost_microusd"] is None
    assert summarize("gpt-5.6-luna", [row, unresolved_row])["estimated_total_cost_microusd"] is None
    _ = llm_client


@pytest.mark.asyncio
async def test_real_import_preflight_baseline_label_output_fingerprint_and_env_parsing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    from evals.run_real_import_eval import _runtime_config_from_args, parse_args

    manifest = _synthetic_real_manifest()
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    fp_original = compute_manifest_fingerprint(manifest)

    # 1. Changing only must_not_invent_quantities changes the fingerprint and rejects old baseline.
    manifest_modified = json.loads(json.dumps(manifest))
    manifest_modified["cases"][0]["must_not_invent_quantities"] = ["cup", "tbsp"]
    fp_modified = compute_manifest_fingerprint(manifest_modified)
    assert fp_modified != fp_original

    valid_baseline = {
        "dataset_version": manifest["dataset_version"],
        "manifest_fingerprint": fp_original,
        "generated_at": "2026-01-15T12:00:00Z",
        "summary": {"missing_amount_rate": 0.2},
        "by_category": {"music_only": {"missing_amount_rate": 0.2}},
    }
    with pytest.raises(ValueError, match="Manifest fingerprint mismatch"):
        compare_real_import_reports(
            valid_baseline,
            {**valid_baseline, "manifest_fingerprint": fp_modified},
            expected_manifest_fingerprint=fp_modified,
        )

    # 2. Malformed baseline summary and URL-bearing generated_at are rejected before paid work.
    ledger = _init_ledger(tmp_path / "preflight-ledger.json")
    bad_summary_path = tmp_path / "bad-summary.json"
    bad_summary_path.write_text(
        json.dumps({**valid_baseline, "summary": ["invalid"]}), encoding="utf-8"
    )
    bad_ts_path = tmp_path / "bad-ts.json"
    bad_ts_path.write_text(
        json.dumps({**valid_baseline, "generated_at": "https://tiktok.com/@secret/video/1"}),
        encoding="utf-8",
    )

    def _make_args(**overrides):
        base = dict(
            manifest=manifest_path,
            primary_model="gpt-5.6-luna",
            fallback_model="gpt-5.6-terra",
            ocr_model="gpt-5.6-luna",
            ocr_fallback_model="gpt-5.6-terra",
            transcription_model="whisper-1",
            no_fallback=False,
            video_frames=False,
            max_frame_count=None,
            max_slide_count=35,
            vision_detail="high",
            label="",
            output=None,
            save_baseline=None,
            compare_baseline=None,
            env_file=None,
            hard_cap_microusd=10_000_000,
            init_ledger=False,
            allow_partial_categories=False,
            record_estimate=False,
            dry_run=True,
        )
        base.update(overrides)
        return argparse.Namespace(**base)

    with pytest.raises(ValueError, match="summary must be a JSON object"):
        await run_real_import_eval(_make_args(compare_baseline=bad_summary_path), _test_ledger=ledger)
    with pytest.raises(ValueError, match="invalid ISO-8601 generated_at"):
        await run_real_import_eval(_make_args(compare_baseline=bad_ts_path), _test_ledger=ledger)

    # Valid comparison reserializes timestamp and leaves absent optional metrics as None deltas.
    cmp = compare_real_import_reports(
        valid_baseline,
        {**valid_baseline, "summary": {}},
        expected_manifest_fingerprint=fp_original,
    )
    assert cmp["baseline_generated_at"] == "2026-01-15T12:00:00+00:00"
    assert cmp["missing_amount_rate_delta"] is None

    # 3. Free-form URL --label is rejected before paid work; opaque label passes.
    with pytest.raises(ValueError, match="label must be an opaque identifier"):
        await run_real_import_eval(
            _make_args(label="https://tiktok.com/@creator/video/123"), _test_ledger=ledger
        )
    assert await run_real_import_eval(_make_args(label="baseline-v1"), _test_ledger=ledger) is None

    # 4. --output cannot overwrite --manifest or --compare-baseline, and impossible parent fails preflight.
    good_baseline_path = tmp_path / "good-baseline.json"
    good_baseline_path.write_text(json.dumps(valid_baseline), encoding="utf-8")
    with pytest.raises(ValueError, match="overwrite input file"):
        await run_real_import_eval(_make_args(output=manifest_path), _test_ledger=ledger)
    with pytest.raises(ValueError, match="overwrite input file"):
        await run_real_import_eval(
            _make_args(compare_baseline=good_baseline_path, output=good_baseline_path),
            _test_ledger=ledger,
        )
    file_blocker = tmp_path / "not-a-dir"
    file_blocker.write_text("x", encoding="utf-8")
    with pytest.raises(NotADirectoryError):
        await run_real_import_eval(
            _make_args(output=file_blocker / "report.json", dry_run=False),
            _test_ledger=ledger,
        )
    assert ledger.snapshot().runs_recorded == 0

    # Missing output parent is created before live preflight proceeds (no post-spend FileNotFoundError).
    new_parent_output = tmp_path / "nested-out" / "report.json"
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    with pytest.raises(ValueError, match="No live local OPENAI_API_KEY"):
        await run_real_import_eval(
            _make_args(output=new_parent_output, dry_run=False),
            _test_ledger=ledger,
        )
    assert new_parent_output.parent.is_dir()

    # 5. --video-frames with --max-frame-count 1 is rejected before paid work.
    with pytest.raises(ValueError, match="max_frame_count must be between 6 and 12"):
        await run_real_import_eval(
            _make_args(video_frames=True, max_frame_count=1), _test_ledger=ledger
        )

    # 6. Empty VIDEO_FRAME_MAX_COUNT does not break parse_args (--init-ledger) and falls back cleanly.
    monkeypatch.setenv("VIDEO_FRAME_MAX_COUNT", "")
    monkeypatch.setattr(sys, "argv", ["run_real_import_eval.py", "--init-ledger"])
    parsed = parse_args()
    assert parsed.init_ledger is True
    assert parsed.max_frame_count is None
    assert _runtime_config_from_args(parsed).max_frame_count == 8

    monkeypatch.setenv("VIDEO_FRAME_MAX_COUNT", "not-an-int")
    with pytest.raises(ValueError, match="VIDEO_FRAME_MAX_COUNT must be an integer"):
        _runtime_config_from_args(parsed)
    parsed_override = argparse.Namespace(**{**vars(parsed), "max_frame_count": 7})
    assert _runtime_config_from_args(parsed_override).max_frame_count == 7


@pytest.mark.asyncio
async def test_slideshow_download_capped_at_runtime_ceiling(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from app.services import photo_posts

    ledger = _init_ledger(tmp_path / "slide-cap.json")
    cfg = RealImportRuntimeConfig(max_slide_count=8, video_frame_extraction_enabled=False)
    guard = BudgetedExtractorGuard(ledger, run_id="r-slide-cap", runtime_config=cfg)
    received: list[int] = []

    async def fake_download_photo_images(slides, *args, **kwargs):
        received.append(len(slides))
        return [(i, "ZmFrZQ==") for i in range(len(slides))], []

    monkeypatch.setattr(photo_posts, "download_photo_images", fake_download_photo_images)
    with guard.patch_services():
        downloaded, _notes = await photo_posts.download_photo_images([[f"u{i}"] for i in range(9)])
    assert received == [8]
    assert len(downloaded) == 8
    assert {
        "stage": "photo_slide_download",
        "status": "capped",
        "error_code": "PHOTO_SLIDES_CAPPED",
    } in guard.stage_channel.events()
