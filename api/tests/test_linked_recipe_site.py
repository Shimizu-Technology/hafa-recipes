"""Regression tests for PR #867 (#802) linked recipe site review blockers."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from app.ai_governance import PROMPT_VERSIONS
from app.recipe_review import assess_recipe_review
from app.services import linked_recipe_site as linked_module
from app.services import website as website_module
from app.services.extractor import RecipeExtractor, _visual_recovery_improves
from app.services.linked_recipe_site import (
    LinkedSiteCandidate,
    extract_recipe_link_candidates,
    fill_missing_amounts_from_site,
    ingredients_match,
    is_non_recipe_url,
    linked_site_matches_post,
    parse_linked_site_html,
)
from app.services.llm_client import ExtractionResult
from app.services.openai_client import TranscriptionResult
from app.services.prompts import get_recipe_extraction_prompt
from app.services.video import AudioExtractionResult, VideoMetadata
from app.services.website import WebsiteService

_SIGN_OFF = "Thanks for watching, like and subscribe for more easy weeknight meals."


def _jsonld_html(payload: object, *, title: str = "Recipe Page") -> str:
    body = payload if isinstance(payload, str) else json.dumps(payload)
    return (
        f"<html><head><title>{title}</title>"
        f'<script type="application/ld+json">{body}</script>'
        f"</head><body><h1>{title}</h1></body></html>"
    )


def _recipe_jsonld_html(
    *,
    title: str,
    ingredients: list[str],
    steps: list[str],
) -> str:
    return _jsonld_html(
        {
            "@context": "https://schema.org",
            "@type": "Recipe",
            "name": title,
            "recipeIngredient": ingredients,
            "recipeInstructions": [{"@type": "HowToStep", "text": s} for s in steps],
        },
        title=title,
    )


def _patch_whisper_source(
    monkeypatch,
    tmp_path,
    *,
    title: str,
    description: str,
    transcript: str,
) -> None:
    audio_path = tmp_path / "audio.mp3"
    audio_path.write_bytes(b"synthetic-audio")
    monkeypatch.setattr(
        "app.services.extractor.video_service.get_video_metadata_ytdlp",
        AsyncMock(
            return_value=VideoMetadata(
                title=title,
                description=description,
                thumbnail="https://cdn.example/thumb.jpg",
            )
        ),
    )
    monkeypatch.setattr(
        "app.services.extractor.video_service.fetch_oembed",
        AsyncMock(return_value=VideoMetadata(title=title)),
    )
    monkeypatch.setattr(
        "app.services.extractor.video_service.download_audio",
        AsyncMock(return_value=AudioExtractionResult(success=True, file_path=str(audio_path))),
    )
    monkeypatch.setattr(
        "app.services.extractor.openai_service.transcribe_audio",
        AsyncMock(return_value=TranscriptionResult(success=True, text=transcript)),
    )


def _patch_frame_recovery(monkeypatch, *, title: str = "Recovered From Frames"):
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", True)
    extract_frames = AsyncMock(
        return_value=SimpleNamespace(
            success=True,
            frames=[SimpleNamespace(timestamp_seconds=2.5, image_base64="/9j/synthetic")],
            error_code=None,
        )
    )
    monkeypatch.setattr("app.services.extractor.video_service.extract_video_frames", extract_frames)
    vision_recipe = {
        "title": title,
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "chicken breast", "notes": None, "estimatedCost": 6.0},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "1", "unit": "tbsp", "name": "dill", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Season chicken with lemon juice and dill, then sear 6 minutes per side."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    vision = AsyncMock(return_value=ExtractionResult(success=True, recipe=vision_recipe))
    monkeypatch.setattr("app.services.extractor.llm_service.extract_from_video_frames", vision)
    return extract_frames, vision


def _candidate(
    *,
    title: str,
    ingredients: list[tuple[str, str, str]],
    domain: str = "recipes.example",
) -> LinkedSiteCandidate:
    parsed_ings = [
        {"name": name, "quantity": qty, "unit": unit, "notes": ""}
        for qty, unit, name in ingredients
    ]
    return LinkedSiteCandidate(
        url=f"https://{domain}/recipe",
        final_url=f"https://{domain}/recipe",
        domain=domain,
        title=title,
        ingredients=parsed_ings,
        steps=["Cook everything until done."],
        has_jsonld=True,
    )


# ---------------------------------------------------------------------------
# Blocker 1: Wrong recipe adopted (precision-first dish & ingredient matching)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_blocker1_different_protein_lemon_dill_chicken_rejects_lemon_dill_salmon(
    monkeypatch, tmp_path
):
    """A Lemon Dill Chicken post must never adopt '2 tbsp dill' from a Lemon Dill Salmon page."""

    salmon_candidate = _candidate(
        title="Lemon Dill Salmon Skillet",
        ingredients=[
            ("4", "fillets", "salmon"),
            ("2", "tbsp", "fresh dill"),
            ("2", "tbsp", "lemon juice"),
            ("2", "tbsp", "olive oil"),
            ("1", "tsp", "salt"),
        ],
    )
    chicken_draft = {
        "title": "Lemon Dill Chicken Skillet",
        "servings": 4,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "chicken breast", "notes": None, "estimatedCost": 6.0},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.5},
                    {"quantity": None, "unit": None, "name": "dill", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "1", "unit": "tbsp", "name": "olive oil", "notes": None, "estimatedCost": 0.3},
                ],
                "steps": ["Sear chicken breast with lemon juice, olive oil, and dill for 6 minutes."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": None,
    }

    assert (
        linked_site_matches_post(
            salmon_candidate,
            post_title="Lemon Dill Chicken Skillet",
            post_description="Easy Lemon Dill Chicken Skillet! https://recipes.example/lemon-dill-salmon",
            post_transcript="Sear chicken with lemon and dill.",
            draft_recipe=chicken_draft,
        )
        is False
    )

    # Also verify end-to-end extraction never imports "2 tbsp" dill from the salmon page.
    caption = (
        "Lemon Dill Chicken Skillet\nIngredients:\n1 lb chicken breast\n2 tbsp lemon juice\ndill\n1 tbsp olive oil\n"
        "Cook chicken breast with lemon juice and dill for 6 minutes. "
        "Full recipe: https://recipes.example/lemon-dill-salmon"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Lemon Dill Chicken Skillet",
        description=caption,
        transcript=f"Cook chicken breast with lemon and dill. {_SIGN_OFF}",
    )
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=chicken_draft)),
    )
    salmon_html = _recipe_jsonld_html(
        title="Lemon Dill Salmon Skillet",
        ingredients=[
            "4 salmon fillets",
            "2 tbsp fresh dill",
            "2 tbsp lemon juice",
            "2 tbsp olive oil",
            "1 tsp salt",
        ],
        steps=["Bake salmon with lemon juice, olive oil, and dill at 400F for 15 minutes."],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(salmon_html, "https://recipes.example/lemon-dill-salmon", None)),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", False)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8671")

    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["dill"]["quantity"] is None
    assert "linked_site" not in (result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (result.source_evidence or {})


def test_blocker1_different_main_base_or_protein_pairs_are_rejected():
    """Disagreeing main proteins or bases must be rejected even when other title words match."""

    pasta_vs_potato = _candidate(
        title="Garlic Herb Potatoes",
        ingredients=[
            ("2", "lbs", "potatoes"),
            ("4", "cloves", "garlic"),
            ("2", "tbsp", "parsley"),
            ("2", "tbsp", "olive oil"),
        ],
    )
    pasta_draft = {
        "title": "Garlic Herb Pasta",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "pasta", "quantity": "1", "unit": "lb"},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "parsley", "quantity": None, "unit": None},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Boil pasta and toss with garlic, parsley, and olive oil."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            pasta_vs_potato,
            post_title="Garlic Herb Pasta",
            post_description="Garlic Herb Pasta with parsley and olive oil",
            draft_recipe=pasta_draft,
        )
        is False
    )


def test_blocker1_same_protein_with_non_staple_overlap_is_accepted():
    """Matching dish type, protein, and >=70% non-staple ingredient overlap is accepted."""

    chicken_site = _candidate(
        title="Baked Lemon Dill Chicken Skillet",
        ingredients=[
            ("1", "lb", "chicken breasts"),
            ("2", "tbsp", "lemon juice"),
            ("2", "tbsp", "fresh dill"),
            ("2", "tbsp", "olive oil"),
            ("1", "tsp", "kosher salt"),
        ],
    )
    chicken_draft = {
        "title": "Lemon Dill Chicken Skillet",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "lemon juice", "quantity": "2", "unit": "tbsp"},
                    {"name": "dill", "quantity": None, "unit": None},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Bake chicken breast with lemon juice and dill."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            chicken_site,
            post_title="Lemon Dill Chicken Skillet",
            post_description="Weeknight Lemon Dill Chicken Skillet",
            draft_recipe=chicken_draft,
        )
        is True
    )


def test_blocker1_staple_only_overlap_is_rejected():
    """Shared title words with only pantry-staple ingredient overlap must be rejected."""

    staple_only_site = _candidate(
        title="Lemon Dill Chicken Skillet",
        ingredients=[
            ("1", "tsp", "kosher salt"),
            ("2", "tbsp", "unsalted butter"),
            ("2", "tbsp", "extra virgin olive oil"),
            ("1/2", "tsp", "black pepper"),
            ("1", "cup", "heavy cream"),
        ],
    )
    chicken_draft = {
        "title": "Lemon Dill Chicken Skillet",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "lemon juice", "quantity": None, "unit": None},
                    {"name": "dill", "quantity": None, "unit": None},
                    {"name": "salt", "quantity": "1", "unit": "tsp"},
                    {"name": "butter", "quantity": None, "unit": None},
                    {"name": "olive oil", "quantity": None, "unit": None},
                ],
                "steps": ["Cook chicken with butter, oil, salt, lemon juice, and dill."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            staple_only_site,
            post_title="Lemon Dill Chicken Skillet",
            post_description="Lemon Dill Chicken Skillet! https://recipes.example/lemon-dill-chicken",
            draft_recipe=chicken_draft,
        )
        is False
    )

    # Without a draft recipe either, there is no thin-caption bypass.
    assert (
        linked_site_matches_post(
            staple_only_site,
            post_title="Lemon Dill Chicken Skillet",
            post_description="Lemon Dill Chicken Skillet! https://recipes.example/lemon-dill-chicken",
            draft_recipe=None,
        )
        is False
    )


# ---------------------------------------------------------------------------
# Blocker 2: Malformed page aborts the import
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("case_name", "html"),
    [
        (
            "null_instructions",
            _jsonld_html(
                {
                    "@context": "https://schema.org",
                    "@type": "Recipe",
                    "name": "Lemon Dill Chicken",
                    "recipeIngredient": ["1 lb chicken breast", "2 tbsp dill"],
                    "recipeInstructions": None,
                },
                title="Lemon Dill Chicken",
            ),
        ),
        (
            "null_ingredients",
            _jsonld_html(
                {
                    "@context": "https://schema.org",
                    "@type": "Recipe",
                    "name": "Lemon Dill Chicken",
                    "recipeIngredient": None,
                    "recipeInstructions": ["Cook chicken."],
                },
                title="Lemon Dill Chicken",
            ),
        ),
        (
            "wrong_field_types",
            _jsonld_html(
                {
                    "@context": "https://schema.org",
                    "@type": "Recipe",
                    "name": None,
                    "recipeIngredient": {"bad": "dict"},
                    "recipeInstructions": 12345,
                    "prepTime": 30,
                    "cookTime": {"minutes": 15},
                    "recipeCategory": [None, 42],
                    "keywords": 999,
                    "author": [None],
                },
                title="Lemon Dill Chicken",
            ),
        ),
        (
            "null_graph",
            _jsonld_html(
                {
                    "@context": "https://schema.org",
                    "@graph": None,
                },
                title="Lemon Dill Chicken",
            ),
        ),
        (
            "garbage_jsonld",
            _jsonld_html("{not valid json!!! [", title="Lemon Dill Chicken"),
        ),
    ],
)
async def test_blocker2_malformed_jsonld_never_aborts_import_and_frames_run(
    monkeypatch, tmp_path, case_name, html
):
    """Null, wrong-type, and garbage JSON-LD must not raise and must allow frame fallback."""

    # Direct parser check must never raise.
    parse_linked_site_html(
        html,
        url="https://recipes.example/lemon-dill-chicken",
        final_url="https://recipes.example/lemon-dill-chicken",
        has_actionable_evidence=lambda _t: False,
    )

    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Lemon Dill Chicken Skillet",
        description=(
            "Lemon Dill Chicken Skillet\nIngredients:\n1 lb chicken breast\nlemon juice\ndill\n"
            "Cook chicken with lemon juice and dill for 6 minutes. "
            "https://recipes.example/lemon-dill-chicken"
        ),
        transcript="🎵 🎵 🎵",
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(html, "https://recipes.example/lemon-dill-chicken", None)),
    )
    extract_frames, vision = _patch_frame_recovery(monkeypatch, title="Lemon Dill Chicken Skillet")

    gap_draft = {
        "title": "Lemon Dill Chicken Skillet",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "chicken breast", "notes": None, "estimatedCost": 6.0},
                    {"quantity": None, "unit": None, "name": "lemon juice", "notes": None, "estimatedCost": 0.5},
                    {"quantity": None, "unit": None, "name": "dill", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear chicken with lemon juice and dill for 6 minutes."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": None,
    }
    llm_text = AsyncMock(return_value=ExtractionResult(success=True, recipe=gap_draft))
    monkeypatch.setattr("app.services.extractor.llm_service.extract_recipe", llm_text)

    result = await RecipeExtractor().extract(f"https://www.tiktok.com/@chef/video/8672{case_name}")

    assert result.success is True
    assert "video_frames" in result.source_evidence["modalities"]
    extract_frames.assert_awaited_once()
    vision.assert_awaited_once()


@pytest.mark.asyncio
async def test_blocker2_unexpected_exception_in_linked_site_step_logs_warning_and_runs_frames(
    monkeypatch, tmp_path, caplog
):
    """Any unexpected exception during linked-site fetch/parse/match logs a warning and falls back to frames."""

    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Lemon Dill Chicken Skillet",
        description=(
            "Lemon Dill Chicken Skillet\nIngredients:\n1 lb chicken breast\nlemon juice\ndill\n"
            "Cook chicken with lemon juice and dill for 6 minutes. "
            "https://recipes.example/lemon-dill-chicken"
        ),
        transcript="🎵 🎵 🎵",
    )
    gap_draft = {
        "title": "Lemon Dill Chicken Skillet",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "chicken breast", "notes": None, "estimatedCost": 6.0},
                    {"quantity": None, "unit": None, "name": "lemon juice", "notes": None, "estimatedCost": 0.5},
                    {"quantity": None, "unit": None, "name": "dill", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear chicken with lemon juice and dill for 6 minutes."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=gap_draft)),
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(side_effect=RuntimeError("unexpected parser explosion")),
    )
    extract_frames, vision = _patch_frame_recovery(monkeypatch, title="Lemon Dill Chicken Skillet")

    with caplog.at_level(logging.WARNING):
        result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8672err")

    assert result.success is True
    assert "video_frames" in result.source_evidence["modalities"]
    assert "linked_site" not in result.source_evidence["modalities"]
    extract_frames.assert_awaited_once()
    vision.assert_awaited_once()
    assert any(record.levelno >= logging.WARNING for record in caplog.records)


# ---------------------------------------------------------------------------
# Blocker 3: Final URL lost on browser retry
# ---------------------------------------------------------------------------


class _FakeCurlResponse:
    def __init__(self, status, headers=None, chunks=(), charset="utf-8"):
        self.status_code = status
        self.headers = headers or {}
        self._chunks = chunks
        self.charset_encoding = charset

    def iter_content(self):
        yield from self._chunks


class _FakeCurlSession:
    responses: list = []
    opened: list[str] = []

    @classmethod
    def reset(cls, responses):
        cls.responses = list(responses)
        cls.opened = []

    def __init__(self, url, total_timeout=None):
        _FakeCurlSession.opened.append(url)
        self.total_timeout = total_timeout

    def request(self, method, *, headers, data, timeout, impersonate):
        return _FakeCurlSession.responses.pop(0)

    def close(self):
        pass


@pytest.mark.asyncio
async def test_blocker3_403_browser_retry_redirect_to_shop_rejected_and_cross_domain_credits_final(
    monkeypatch, tmp_path
):
    """A 403 -> browser retry redirecting to /shop/ must be rejected; cross-domain retry credits final domain."""

    async def fake_resolve(_url: str):
        return ("example", 443, "93.184.216.34")

    monkeypatch.setattr("app.security.resolve_public_http_url", fake_resolve)
    monkeypatch.setattr("app.services.website.assert_public_http_url", fake_resolve)
    monkeypatch.setattr(
        website_module,
        "PublicHTTPTransport",
        lambda: httpx.MockTransport(lambda _req: httpx.Response(403, text="Bot wall")),
    )
    monkeypatch.setattr(website_module, "PublicCurlSession", _FakeCurlSession)
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", False)

    shrimp_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Scampi",
        ingredients=[
            "1 lb peeled shrimp",
            "3 tbsp unsalted butter",
            "4 cloves garlic, minced",
            "2 tbsp fresh parsley",
        ],
        steps=["Melt butter, cook garlic 30 seconds, sear shrimp 3 minutes."],
    ).encode("utf-8")

    def make_draft():
        return {
            "title": "Garlic Butter Shrimp Scampi",
            "servings": 2,
            "components": [
                {
                    "name": "Main",
                    "ingredients": [
                        {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                        {"quantity": None, "unit": None, "name": "butter", "notes": None, "estimatedCost": 0.5},
                        {"quantity": None, "unit": None, "name": "garlic", "notes": None, "estimatedCost": 0.25},
                    ],
                    "steps": ["Cook shrimp in butter and garlic for 3 minutes."],
                }
            ],
            "lowConfidence": True,
            "confidenceWarning": None,
        }

    caption = (
        "Garlic Butter Shrimp Scampi\nIngredients:\n1 lb shrimp\nbutter\ngarlic\n"
        "Cook shrimp in butter and garlic for 3 minutes. https://short.example/shrimp"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript=f"Sear shrimp in butter and garlic. {_SIGN_OFF}",
    )
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(side_effect=lambda **_kw: ExtractionResult(success=True, recipe=make_draft())),
    )

    # Case A: 403 -> browser retry redirects to /shop/ -> must be REJECTED.
    _FakeCurlSession.reset([
        _FakeCurlResponse(302, {"Location": "https://short.example/shop/garlic-press"}),
        _FakeCurlResponse(200, chunks=[shrimp_html]),
    ])
    rejected = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8673a")
    assert rejected.success is True
    assert "linked_site" not in (rejected.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (rejected.source_evidence or {})
    by_name_rej = {ing["name"]: ing for ing in rejected.recipe["components"][0]["ingredients"]}
    assert by_name_rej["butter"]["quantity"] is None
    assert by_name_rej["garlic"]["quantity"] is None

    # Case B: 403 -> browser retry redirects to a different recipe domain -> credits FINAL domain.
    _FakeCurlSession.reset([
        _FakeCurlResponse(302, {"Location": "https://finalkitchen.example/garlic-butter-shrimp"}),
        _FakeCurlResponse(200, chunks=[shrimp_html]),
    ])
    accepted = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8673b")
    assert accepted.success is True
    assert accepted.source_evidence["linkedSite"] == {"domain": "finalkitchen.example"}
    assert "linked_site" in accepted.source_evidence["modalities"]
    by_name_ok = {ing["name"]: ing for ing in accepted.recipe["components"][0]["ingredients"]}
    assert by_name_ok["butter"]["quantity"] == "3" and by_name_ok["butter"]["unit"] == "tbsp"


# ---------------------------------------------------------------------------
# Blocker 4: Too much fetching (single candidate + shared elapsed-time deadline)
# ---------------------------------------------------------------------------


def test_blocker4_selects_at_most_one_link_after_prefetch_filters():
    """Only the FIRST link that passes pre-fetch filters is selected per import."""

    caption = (
        "Bio: https://linktr.ee/chef "
        "Pan: https://amzn.to/3abcXYZ "
        "Shop: https://blog.example/shop/pan "
        "Home: https://blog.example/ "
        "Recipe 1: https://blog1.example/garlic-shrimp "
        "Recipe 2: https://blog2.example/garlic-shrimp "
        "Recipe 3: https://blog3.example/garlic-shrimp"
    )
    selected = extract_recipe_link_candidates(caption)
    assert selected == ["https://blog1.example/garlic-shrimp"]


@pytest.mark.asyncio
async def test_blocker4_slow_and_redirect_heavy_link_stops_at_deadline_and_frames_run(
    monkeypatch, tmp_path
):
    """A slow or redirect-heavy link stops at the shared deadline with bounded requests and frames still run."""

    async def fake_resolve(_url: str):
        return ("slow.example", 443, "93.184.216.34")

    monkeypatch.setattr("app.security.resolve_public_http_url", fake_resolve)
    monkeypatch.setattr("app.services.website.assert_public_http_url", fake_resolve)
    monkeypatch.setattr(linked_module, "LINKED_SITE_DEADLINE_SECONDS", 0.15)

    # Sub-case 1: Slow redirect-heavy chain on httpx + browser retry respects shared deadline & request cap.
    request_count = 0

    async def slow_redirect_handler(request: httpx.Request) -> httpx.Response:
        nonlocal request_count
        request_count += 1
        await asyncio.sleep(0.08)
        return httpx.Response(302, headers={"Location": f"https://slow.example/hop-{request_count}"})

    class _SlowAsyncTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            return await slow_redirect_handler(request)

    monkeypatch.setattr(website_module, "PublicHTTPTransport", lambda: _SlowAsyncTransport())

    def make_gap_draft():
        return {
            "title": "Lemon Dill Chicken Skillet",
            "servings": 2,
            "components": [
                {
                    "name": "Main",
                    "ingredients": [
                        {"quantity": "1", "unit": "lb", "name": "chicken breast", "notes": None, "estimatedCost": 6.0},
                        {"quantity": None, "unit": None, "name": "lemon juice", "notes": None, "estimatedCost": 0.5},
                        {"quantity": None, "unit": None, "name": "dill", "notes": None, "estimatedCost": 0.5},
                    ],
                    "steps": ["Sear chicken with lemon juice and dill for 6 minutes."],
                }
            ],
            "lowConfidence": True,
            "confidenceWarning": None,
        }

    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(side_effect=lambda **_kw: ExtractionResult(success=True, recipe=make_gap_draft())),
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Lemon Dill Chicken Skillet",
        description=(
            "Lemon Dill Chicken Skillet\nIngredients:\n1 lb chicken breast\nlemon juice\ndill\n"
            "Cook chicken with lemon juice and dill for 6 minutes. "
            "https://slow.example/r1 https://slow.example/r2 https://slow.example/r3"
        ),
        transcript="🎵 🎵 🎵",
    )
    extract_frames, vision = _patch_frame_recovery(monkeypatch, title="Lemon Dill Chicken Skillet")

    started = time.monotonic()
    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8674a")
    elapsed = time.monotonic() - started

    assert result.success is True
    assert "video_frames" in result.source_evidence["modalities"]
    assert "linked_site" not in result.source_evidence["modalities"]
    extract_frames.assert_awaited_once()
    vision.assert_awaited_once()
    assert 1 <= request_count <= 6
    assert elapsed < 1.0

    # Sub-case 2: 403 followed by slow browser retry shares the SAME deadline and stops promptly.
    curl_requests = 0

    class _SlowCurlSession:
        def __init__(self, url, total_timeout=None):
            nonlocal curl_requests
            curl_requests += 1
            self.total_timeout = total_timeout

        def request(self, method, *, headers, data, timeout, impersonate):
            time.sleep(0.09)
            return _FakeCurlResponse(302, {"Location": f"https://slow.example/curl-hop-{curl_requests}"})

        def close(self):
            pass

    httpx_requests = 0

    async def blocked_handler(request: httpx.Request) -> httpx.Response:
        nonlocal httpx_requests
        httpx_requests += 1
        return httpx.Response(403, text="Bot wall")

    class _BlockedAsyncTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            return await blocked_handler(request)

    monkeypatch.setattr(website_module, "PublicHTTPTransport", lambda: _BlockedAsyncTransport())
    monkeypatch.setattr(website_module, "PublicCurlSession", _SlowCurlSession)

    started_retry = time.monotonic()
    retry_result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8674b")
    elapsed_retry = time.monotonic() - started_retry

    assert retry_result.success is True
    assert "video_frames" in retry_result.source_evidence["modalities"]
    assert httpx_requests == 1
    assert 1 <= curl_requests <= 4
    assert elapsed_retry < 1.0


# ---------------------------------------------------------------------------
# Blocker 5: False attribution (only emit linked_site when amounts came from site)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_blocker5_no_attribution_when_caption_stated_every_amount_and_site_only_supplied_steps(
    monkeypatch, tmp_path
):
    """When caption stated every ingredient amount, nothing is filled and NO linked_site attribution is emitted."""

    caption = (
        "Garlic Butter Shrimp Scampi\n"
        "Ingredients:\n"
        "1 lb shrimp\n"
        "3 tbsp butter\n"
        "4 cloves garlic\n"
        "2 tbsp parsley\n"
        "Cook shrimp in butter and garlic for 3 minutes and top with parsley. "
        "Instructions on my blog: https://mykitchen.example/garlic-butter-shrimp-scampi"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript="🎵 🎵 🎵 ♪",
    )
    site_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Scampi",
        ingredients=[
            "1 lb peeled shrimp",
            "3 tbsp unsalted butter",
            "4 cloves garlic, minced",
            "2 tbsp fresh parsley",
        ],
        steps=[
            "Melt butter in a skillet over medium heat.",
            "Add garlic and cook 30 seconds, then sear shrimp for 3 minutes and top with parsley.",
        ],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(site_html, "https://mykitchen.example/garlic-butter-shrimp-scampi", None)),
    )
    extracted = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "3", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.75},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": [
                    "Sear shrimp in butter and garlic for 3 minutes and top with parsley.",
                ],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=extracted)),
    )

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8675")

    assert result.success is True
    assert "linked_site" not in (result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (result.source_evidence or {})

    review = assess_recipe_review(
        result.recipe,
        source_type="video",
        extraction_method=result.extraction_method,
        content_revision=1,
        source_evidence=result.source_evidence,
    )
    assert "linkedSite" not in review.evidence.get("source", {})
    assert "linked_site" not in review.evidence.get("source", {}).get("modalities", [])


@pytest.mark.asyncio
async def test_blocker5_attribution_is_emitted_when_site_supplies_at_least_one_missing_amount(
    monkeypatch, tmp_path
):
    """Positive counterpart: when deterministic gap-fill supplies at least one missing amount, emit linked_site attribution."""

    caption = (
        "Garlic Butter Shrimp Scampi\n"
        "Ingredients:\n"
        "1 lb shrimp\n"
        "butter\n"
        "4 cloves garlic\n"
        "2 tbsp parsley\n"
        "Cook shrimp in butter and garlic for 3 minutes and top with parsley. "
        "Instructions on my blog: https://mykitchen.example/garlic-butter-shrimp-scampi"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript="🎵 🎵 🎵 ♪",
    )
    site_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Scampi",
        ingredients=[
            "1 lb peeled shrimp",
            "3 tbsp unsalted butter",
            "4 cloves garlic, minced",
            "2 tbsp fresh parsley",
        ],
        steps=[
            "Melt butter in a skillet over medium heat.",
            "Add garlic and cook 30 seconds, then sear shrimp for 3 minutes and top with parsley.",
        ],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(site_html, "https://mykitchen.example/garlic-butter-shrimp-scampi", None)),
    )
    extracted = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": None, "unit": None, "name": "butter", "notes": None, "estimatedCost": 0.75},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": [
                    "Cook shrimp in butter and garlic for 3 minutes and top with parsley.",
                ],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": "AI-estimated amounts are marked.",
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=extracted)),
    )

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/8675pos")

    assert result.success is True
    assert "linked_site" in (result.source_evidence or {}).get("modalities", [])
    assert (result.source_evidence or {}).get("linkedSite") == {"domain": "mykitchen.example"}
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["butter"]["quantity"] == "3" and by_name["butter"]["unit"] == "tbsp"


# ---------------------------------------------------------------------------
# R3 Item 1: Attribution on the final recipe & preserving site-filled amounts
# ---------------------------------------------------------------------------


def _late_fill_shrimp_setup(monkeypatch, tmp_path):
    """Set up a late-site-fill video where site fills butter, leaving parsley missing for frames."""

    caption = (
        "Garlic Butter Shrimp Scampi\n"
        "Ingredients:\n"
        "1 lb shrimp\n"
        "4 cloves garlic\n"
        "2 tbsp lemon juice\n"
        "butter\n"
        "parsley\n"
        "Cook shrimp in butter, garlic, and lemon juice and top with parsley for 3 minutes. "
        "Full recipe: https://recipes.example/garlic-butter-shrimp-scampi"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript=f"Sear shrimp in butter, garlic, and lemon juice and finish with parsley. {_SIGN_OFF}",
    )
    draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.25},
                    {"quantity": None, "unit": None, "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": None, "unit": None, "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear shrimp in butter, garlic, and lemon juice for 3 minutes and finish with parsley."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": "AI-estimated amounts are marked.",
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=draft)),
    )
    # Site supplies butter (3 tbsp), NOT parsley -> parsley remains missing so frame recovery runs.
    site_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Scampi",
        ingredients=[
            "2 lbs peeled shrimp",
            "3 tbsp unsalted butter",
            "4 cloves garlic, minced",
            "2 tbsp lemon juice",
        ],
        steps=["Melt butter, cook garlic, add lemon juice, and sear shrimp for 3 minutes."],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(site_html, "https://recipes.example/garlic-butter-shrimp-scampi", None)),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", True)
    extract_frames = AsyncMock(
        return_value=SimpleNamespace(
            success=True,
            frames=[SimpleNamespace(timestamp_seconds=2.5, image_base64="/9j/synthetic")],
            error_code=None,
        )
    )
    monkeypatch.setattr("app.services.extractor.video_service.extract_video_frames", extract_frames)
    return extract_frames


@pytest.mark.asyncio
async def test_r3_1_frame_candidate_dropping_site_filled_amount_is_rejected_and_draft_kept(
    monkeypatch, tmp_path
):
    """If frame reconciliation drops a site-filled amount, reject the candidate and keep the pre-frame draft."""

    _late_fill_shrimp_setup(monkeypatch, tmp_path)
    # Frame candidate drops butter back to null while clearing lowConfidence (would pass non-linked guard).
    dropped_candidate = {
        "title": "Garlic Butter Shrimp",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.25},
                    {"quantity": None, "unit": None, "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": None, "unit": None, "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear shrimp in butter and garlic for 3 minutes and finish with parsley."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_from_video_frames",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=dropped_candidate)),
    )

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r3a")

    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["butter"]["quantity"] == "3" and by_name["butter"]["unit"] == "tbsp"
    assert "video_frames" not in result.source_evidence["modalities"]
    assert "linked_site" in result.source_evidence["modalities"]
    assert result.source_evidence["linkedSite"] == {"domain": "recipes.example"}


@pytest.mark.asyncio
async def test_r3_1_frame_candidate_overwriting_site_filled_amount_is_rejected_and_draft_kept(
    monkeypatch, tmp_path
):
    """If frame reconciliation changes a site-filled amount while filling another gap, reject it and keep the draft."""

    _late_fill_shrimp_setup(monkeypatch, tmp_path)
    # Frame candidate fills parsley (fewer missing amounts), but overwrites site-filled butter 3 tbsp -> 2 tbsp.
    overwritten_candidate = {
        "title": "Garlic Butter Shrimp",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "2", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear shrimp in butter and garlic for 3 minutes and finish with parsley."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_from_video_frames",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=overwritten_candidate)),
    )

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r3b")

    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["butter"]["quantity"] == "3" and by_name["butter"]["unit"] == "tbsp"
    assert by_name["parsley"]["quantity"] is None
    assert "video_frames" not in result.source_evidence["modalities"]
    assert "linked_site" in result.source_evidence["modalities"]
    assert result.source_evidence["linkedSite"] == {"domain": "recipes.example"}


@pytest.mark.asyncio
async def test_r3_1_frame_candidate_preserving_site_filled_amount_is_adopted_with_attribution(
    monkeypatch, tmp_path
):
    """When frame reconciliation preserves site-filled amounts and fills another gap, adopt it with both modalities."""

    _late_fill_shrimp_setup(monkeypatch, tmp_path)
    preserved_candidate = {
        "title": "Garlic Butter Shrimp",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "3", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear shrimp in butter and garlic for 3 minutes and finish with parsley."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    vision = AsyncMock(return_value=ExtractionResult(success=True, recipe=preserved_candidate))
    monkeypatch.setattr("app.services.extractor.llm_service.extract_from_video_frames", vision)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r3c")

    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["butter"]["quantity"] == "3" and by_name["butter"]["unit"] == "tbsp"
    assert by_name["parsley"]["quantity"] == "2" and by_name["parsley"]["unit"] == "tbsp"
    assert "video_frames" in result.source_evidence["modalities"]
    assert "linked_site" in result.source_evidence["modalities"]
    assert result.source_evidence["linkedSite"] == {"domain": "recipes.example"}
    assert result.extraction_method == "whisper+video-frames"
    assert "LINKED RECIPE SITE" not in vision.await_args.kwargs["source_context"]


@pytest.mark.asyncio
async def test_r3_1_final_recipe_without_site_amount_drops_attribution_and_non_linked_guard_unchanged(
    monkeypatch,
):
    """Attribution is decided on the final recipe; non-linked _visual_recovery_improves stays unchanged."""

    # Non-linked imports (no site_filled_amounts): _visual_recovery_improves behavior is unchanged.
    non_linked_initial = {
        "title": "Garlic Butter Shrimp",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp"},
                    {"quantity": None, "unit": None, "name": "butter"},
                ],
                "steps": ["Sear shrimp."],
            }
        ],
        "lowConfidence": True,
    }
    non_linked_candidate = {
        "title": "Garlic Butter Shrimp",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "2", "unit": "lb", "name": "shrimp"},
                    {"quantity": "2", "unit": "tbsp", "name": "butter"},
                ],
                "steps": ["Sear shrimp."],
            }
        ],
        "lowConfidence": False,
    }
    assert _visual_recovery_improves(non_linked_initial, non_linked_candidate) is True

    # Final-recipe attribution guard: even if visual recovery adopts a recipe with no site-derived amount
    # remaining on it, linkedSite and linked_site modality must NOT be emitted.
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", True)
    monkeypatch.setattr(
        "app.services.extractor.video_service.extract_video_frames",
        AsyncMock(
            return_value=SimpleNamespace(
                success=True,
                frames=[SimpleNamespace(timestamp_seconds=1.0, image_base64="/9j/synthetic")],
                error_code=None,
            )
        ),
    )
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_from_video_frames",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=non_linked_candidate)),
    )
    visual_result = await RecipeExtractor()._attempt_video_frame_recovery(
        url="https://www.tiktok.com/@chef/video/867r3d",
        platform="tiktok",
        location="Guam",
        source_context="VIDEO TITLE: Garlic Butter Shrimp",
        initial_recipe=non_linked_initial,
        base_method="whisper",
        thumbnail_url=None,
        has_audio_transcript=True,
        progress_callback=None,
        enabled=True,
        linked_site_domain="recipes.example",
    )
    assert visual_result is not None
    assert "linked_site" not in visual_result.source_evidence["modalities"]
    assert "linkedSite" not in visual_result.source_evidence
    assert visual_result.extraction_method == "whisper+video-frames"


# ---------------------------------------------------------------------------
# R3 Item 2: Keep cooked/uncooked, raw/cooked, dry/cooked forms distinct
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("left", "right"),
    [
        ("cooked rice", "uncooked rice"),
        ("uncooked rice", "cooked rice"),
        ("dry rice", "cooked rice"),
        ("cooked rice", "dry rice"),
        ("raw rice", "cooked rice"),
        ("cooked rice", "raw rice"),
        ("cooked rice", "rice"),
        ("uncooked rice", "rice"),
        ("dry rice", "rice"),
        ("dried beans", "cooked beans"),
        ("raw chicken", "cooked chicken"),
        ("dried basil", "fresh basil"),
    ],
)
def test_r3_2_measurement_altering_forms_do_not_match(left, right):
    """Cooked/uncooked, raw/cooked, and dry/cooked forms must not match for amount transfer."""

    assert ingredients_match(left, right) is False


@pytest.mark.parametrize(
    ("left", "right"),
    [
        ("minced garlic", "garlic"),
        ("chopped garlic", "minced garlic"),
        ("fresh minced garlic", "garlic, peeled"),
        ("cooked rice", "warm cooked rice"),
        ("unsalted butter", "butter"),
    ],
)
def test_r3_2_preparation_only_differences_still_match(left, right):
    """Preparation-only differences like minced vs chopped garlic should still match."""

    assert ingredients_match(left, right) is True


def test_r3_2_fill_missing_amounts_never_copies_between_cooked_and_uncooked_or_dry():
    """'1 cup uncooked rice' must not fill 'cooked rice', and '2 cups cooked rice' must not fill 'dry rice'."""

    recipe_cooked = {
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "cooked rice", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                ],
                "steps": ["Stir-fry cooked rice with garlic."],
            }
        ]
    }
    site_uncooked = [
        {"name": "uncooked rice", "quantity": "1", "unit": "cup"},
        {"name": "minced garlic", "quantity": "3", "unit": "cloves"},
    ]
    filled = fill_missing_amounts_from_site(recipe_cooked, site_uncooked)
    assert filled == 1
    by_name = {ing["name"]: ing for ing in recipe_cooked["components"][0]["ingredients"]}
    assert by_name["cooked rice"]["quantity"] is None
    assert by_name["garlic"]["quantity"] == "3" and by_name["garlic"]["unit"] == "cloves"

    recipe_dry = {
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "dry rice", "quantity": None, "unit": None},
                    {"name": "raw rice", "quantity": None, "unit": None},
                    {"name": "chopped garlic", "quantity": None, "unit": None},
                ],
                "steps": ["Rinse rice and cook with garlic."],
            }
        ]
    }
    site_cooked = [
        {"name": "cooked rice", "quantity": "2", "unit": "cups"},
        {"name": "minced garlic", "quantity": "4", "unit": "cloves"},
    ]
    filled_dry = fill_missing_amounts_from_site(recipe_dry, site_cooked)
    assert filled_dry == 1
    by_name_dry = {ing["name"]: ing for ing in recipe_dry["components"][0]["ingredients"]}
    assert by_name_dry["dry rice"]["quantity"] is None
    assert by_name_dry["raw rice"]["quantity"] is None
    assert by_name_dry["chopped garlic"]["quantity"] == "4"


# ---------------------------------------------------------------------------
# R3 Item 3: Malformed caption URL (fullwidth colon) never aborts extraction
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_r3_3_malformed_fullwidth_colon_url_is_skipped_and_never_aborts_extraction(
    monkeypatch, tmp_path
):
    """A fullwidth-colon URL must be treated as non-recipe, allow scanning later links, and never abort extraction."""

    malformed = "https://example.com\uff1a443/recipe"
    assert is_non_recipe_url(malformed) is True
    assert extract_recipe_link_candidates(f"Check {malformed}") == []
    assert extract_recipe_link_candidates(
        f"Broken {malformed} and working https://recipes.example/garlic-butter-shrimp"
    ) == ["https://recipes.example/garlic-butter-shrimp"]

    # End-to-end: caption has malformed link BEFORE a valid recipe link -> import succeeds & uses valid link.
    caption = (
        "Garlic Butter Shrimp Scampi\nIngredients:\n1 lb shrimp\nbutter\ngarlic\n"
        f"Cook shrimp in butter and garlic for 3 minutes. {malformed} https://recipes.example/garlic-butter-shrimp-scampi"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript=f"Cook shrimp in butter and garlic. {_SIGN_OFF}",
    )
    draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": None, "unit": None, "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": None, "unit": None, "name": "garlic", "notes": None, "estimatedCost": 0.25},
                ],
                "steps": ["Cook shrimp in butter and garlic for 3 minutes."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": "AI-estimated amounts are marked.",
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=draft)),
    )
    site_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Scampi",
        ingredients=["1 lb peeled shrimp", "3 tbsp unsalted butter", "4 cloves garlic, minced"],
        steps=["Sear shrimp in butter and garlic for 3 minutes."],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(site_html, "https://recipes.example/garlic-butter-shrimp-scampi", None)),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", False)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r3url")

    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["butter"]["quantity"] == "3" and by_name["butter"]["unit"] == "tbsp"
    assert result.source_evidence["linkedSite"] == {"domain": "recipes.example"}

    # Also verify a caption with ONLY the malformed URL does not abort the main model call.
    only_malformed_dir = tmp_path / "only_malformed"
    only_malformed_dir.mkdir(parents=True, exist_ok=True)
    _patch_whisper_source(
        monkeypatch,
        only_malformed_dir,
        title="Garlic Butter Shrimp",
        description=(
            "Garlic Butter Shrimp\nIngredients:\n1 lb shrimp\n3 tbsp butter\n4 cloves garlic\n"
            f"Cook shrimp in butter and garlic for 3 minutes. {malformed}"
        ),
        transcript=f"Cook shrimp in butter and garlic. {_SIGN_OFF}",
    )
    complete_draft = {
        "title": "Garlic Butter Shrimp",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "3", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.25},
                ],
                "steps": ["Cook shrimp in butter and garlic for 3 minutes."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=complete_draft)),
    )
    only_bad_result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r3url2")
    assert only_bad_result.success is True
    assert "linked_site" not in (only_bad_result.source_evidence or {}).get("modalities", [])


# ---------------------------------------------------------------------------
# Prompt restored to origin/main (no LINKED RECIPE SITE prompt rule)
# ---------------------------------------------------------------------------


def test_r5_prompt_has_no_linked_site_rule_and_version_is_restored():
    """Linked page text never enters any model prompt; prompts.py and prompt version stay on origin/main."""

    prompt = get_recipe_extraction_prompt("https://example.test/v", "caption text")
    assert "LINKED RECIPE SITE" not in prompt
    assert PROMPT_VERSIONS["recipe_extraction"] == "recipe-extraction-v5"
    assert not hasattr(linked_module, "collect_site_derived_amounts")
    assert not hasattr(linked_module, "site_supplied_any_amount")


# ---------------------------------------------------------------------------
# R4 Item A: Strict precision-first adoption rule (dish type, protein, >=70% coverage)
# ---------------------------------------------------------------------------


def test_r4_a_strict_adoption_rejects_same_title_different_protein_skewers():
    """Honey Garlic Skewers with chicken breast in the post must reject a salmon page with the same title."""

    salmon_skewers = _candidate(
        title="Honey Garlic Skewers",
        ingredients=[
            ("1", "lb", "salmon"),
            ("3", "tbsp", "honey"),
            ("4", "cloves", "garlic"),
            ("2", "tbsp", "soy sauce"),
            ("1", "tbsp", "olive oil"),
        ],
    )
    chicken_skewers_draft = {
        "title": "Honey Garlic Skewers",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "honey", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "soy sauce", "quantity": None, "unit": None},
                ],
                "steps": ["Thread chicken onto skewers and glaze with honey garlic sauce."],
            }
        ],
    }

    assert (
        linked_site_matches_post(
            salmon_skewers,
            post_title="Honey Garlic Skewers",
            post_description="Honey Garlic Skewers! https://recipes.example/honey-garlic-skewers",
            draft_recipe=chicken_skewers_draft,
        )
        is False
    )
    # Also rejected when no draft exists yet and protein is only in caption.
    assert (
        linked_site_matches_post(
            salmon_skewers,
            post_title="Honey Garlic Skewers",
            post_description="Honey Garlic Skewers\n1 lb chicken breast\nhoney\ngarlic\nsoy sauce",
            draft_recipe=None,
        )
        is False
    )


def test_r4_a_strict_adoption_rejects_different_dish_type_soup_vs_pasta():
    """Lemon Chicken Soup must reject a Lemon Chicken Pasta page even with shared chicken and ingredients."""

    pasta_page = _candidate(
        title="Lemon Chicken Pasta",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("12", "oz", "spaghetti pasta"),
            ("3", "tbsp", "lemon juice"),
            ("4", "cloves", "garlic"),
            ("2", "cups", "chicken broth"),
            ("2", "tbsp", "olive oil"),
        ],
    )
    soup_draft = {
        "title": "Lemon Chicken Soup",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "lemon juice", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "chicken broth", "quantity": "4", "unit": "cups"},
                ],
                "steps": ["Simmer chicken breast in chicken broth with lemon juice and garlic."],
            }
        ],
    }

    assert (
        linked_site_matches_post(
            pasta_page,
            post_title="Lemon Chicken Soup",
            post_description="Cozy Lemon Chicken Soup! https://recipes.example/lemon-chicken-pasta",
            draft_recipe=soup_draft,
        )
        is False
    )


def test_r4_a_strict_adoption_rejects_garlic_butter_shrimp_vs_chicken_and_weak_coverage():
    """Garlic Butter Shrimp vs Chicken, staple-only overlap, and <70% non-staple coverage are rejected."""

    chicken_page = _candidate(
        title="Garlic Butter Chicken Scampi",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("3", "tbsp", "butter"),
            ("4", "cloves", "garlic"),
            ("2", "tbsp", "parsley"),
        ],
    )
    shrimp_draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": "1", "unit": "lb"},
                    {"name": "butter", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "parsley", "quantity": None, "unit": None},
                ],
                "steps": ["Sear shrimp with butter, garlic, and parsley."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            chicken_page,
            post_title="Garlic Butter Shrimp Scampi",
            post_description="Garlic Butter Shrimp Scampi with butter, garlic, and parsley.",
            draft_recipe=shrimp_draft,
        )
        is False
    )

    # Weak non-staple coverage: only 2 of 4 draft non-staples (50% < 70%) appear on the page.
    partial_chicken_page = _candidate(
        title="Lemon Chicken Soup",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("3", "tbsp", "lemon juice"),
            ("2", "tbsp", "olive oil"),
            ("1", "tsp", "salt"),
            ("1/2", "tsp", "black pepper"),
        ],
    )
    rich_soup_draft = {
        "title": "Lemon Chicken Soup",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "lemon juice", "quantity": None, "unit": None},
                    {"name": "carrots", "quantity": None, "unit": None},
                    {"name": "celery", "quantity": None, "unit": None},
                    {"name": "salt", "quantity": "1", "unit": "tsp"},
                    {"name": "black pepper", "quantity": "1/2", "unit": "tsp"},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Simmer chicken, carrots, celery, and lemon juice."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            partial_chicken_page,
            post_title="Lemon Chicken Soup",
            post_description="Lemon Chicken Soup with carrots and celery",
            draft_recipe=rich_soup_draft,
        )
        is False
    )

    # Staple-only overlap on a meatless dish (no protein gate involved) is rejected.
    staple_only_pasta = _candidate(
        title="Weeknight Garlic Pasta",
        ingredients=[
            ("1", "tsp", "salt"),
            ("1/2", "tsp", "black pepper"),
            ("2", "tbsp", "olive oil"),
            ("1", "cup", "water"),
            ("1", "tsp", "sugar"),
        ],
    )
    pasta_draft = {
        "title": "Weeknight Garlic Pasta",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "spaghetti", "quantity": "1", "unit": "lb"},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "parmesan", "quantity": None, "unit": None},
                    {"name": "salt", "quantity": "1", "unit": "tsp"},
                    {"name": "black pepper", "quantity": None, "unit": None},
                    {"name": "olive oil", "quantity": None, "unit": None},
                ],
                "steps": ["Toss spaghetti with garlic, parmesan, and olive oil."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            staple_only_pasta,
            post_title="Weeknight Garlic Pasta",
            post_description="Weeknight Garlic Pasta",
            draft_recipe=pasta_draft,
        )
        is False
    )


def test_r4_a_strict_adoption_accepts_exact_same_recipe_page():
    """An exact same-recipe page with matching dish type, protein, and >=70% non-staple coverage is accepted."""

    exact_soup_page = _candidate(
        title="Homemade Lemon Chicken Soup",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("3", "tbsp", "fresh lemon juice"),
            ("2", "medium", "carrots"),
            ("2", "stalks", "celery"),
            ("4", "cups", "chicken broth"),
            ("2", "tbsp", "olive oil"),
            ("1", "tsp", "salt"),
        ],
    )
    soup_draft = {
        "title": "Lemon Chicken Soup",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "lemon juice", "quantity": None, "unit": None},
                    {"name": "carrots", "quantity": None, "unit": None},
                    {"name": "celery", "quantity": None, "unit": None},
                    {"name": "chicken broth", "quantity": "4", "unit": "cups"},
                    {"name": "salt", "quantity": "1", "unit": "tsp"},
                ],
                "steps": ["Simmer chicken, carrots, celery, broth, and lemon juice."],
            }
        ],
    }

    assert (
        linked_site_matches_post(
            exact_soup_page,
            post_title="Lemon Chicken Soup",
            post_description="Cozy Lemon Chicken Soup! https://recipes.example/lemon-chicken-soup",
            draft_recipe=soup_draft,
        )
        is True
    )


# ---------------------------------------------------------------------------
# R4 Item B: Parenthesized state forms preserved for linked-site matching
# ---------------------------------------------------------------------------


def test_r4_b_parenthesized_state_forms_never_fill_mismatched_rice_and_keep_direct_import_unchanged():
    """'2 cups rice (cooked)' keeps '(cooked)' for linked-site identity without altering direct website imports."""

    # Direct website import rendering stays unchanged.
    direct = WebsiteService._parse_ingredient_string("2 cups rice (cooked)")
    assert direct["name"] == "rice"
    assert direct["quantity"] == "2"

    # Linked-site parsing keeps state words in parentheses as part of ingredient identity.
    site_html = _recipe_jsonld_html(
        title="Garlic Fried Rice",
        ingredients=[
            "2 cups rice (cooked)",
            "1 tbsp basil (dried)",
            "3 cloves garlic, minced",
            "2 tbsp soy sauce",
        ],
        steps=["Stir-fry cooked rice with garlic, soy sauce, and dried basil."],
    )
    parsed = parse_linked_site_html(
        site_html,
        url="https://recipes.example/garlic-fried-rice",
        final_url="https://recipes.example/garlic-fried-rice",
        has_actionable_evidence=lambda _t: True,
    )
    assert parsed is not None
    rice_entry = next(ing for ing in parsed.ingredients if "rice" in ing["name"].lower())
    assert "cooked" in rice_entry["name"].lower()

    # "rice (cooked)" must NEVER fill uncooked rice, dry rice, raw rice, or plain rice.
    uncooked_draft = {
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "uncooked rice", "quantity": None, "unit": None},
                    {"name": "dry rice", "quantity": None, "unit": None},
                    {"name": "rice", "quantity": None, "unit": None},
                    {"name": "fresh basil", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                ],
                "steps": ["Cook rice with garlic and basil."],
            }
        ]
    }
    filled_uncooked = fill_missing_amounts_from_site(uncooked_draft, parsed.ingredients)
    assert filled_uncooked == 1
    by_name = {ing["name"]: ing for ing in uncooked_draft["components"][0]["ingredients"]}
    assert by_name["uncooked rice"]["quantity"] is None
    assert by_name["dry rice"]["quantity"] is None
    assert by_name["rice"]["quantity"] is None
    assert by_name["fresh basil"]["quantity"] is None
    assert by_name["garlic"]["quantity"] == "3"

    # Positive check: "rice (cooked)" DOES fill "cooked rice", and "basil (dried)" fills "dried basil".
    cooked_draft = {
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "cooked rice", "quantity": None, "unit": None},
                    {"name": "dried basil", "quantity": None, "unit": None},
                ],
                "steps": ["Stir-fry cooked rice with dried basil."],
            }
        ]
    }
    filled_cooked = fill_missing_amounts_from_site(cooked_draft, parsed.ingredients)
    assert filled_cooked == 2
    by_name_cooked = {ing["name"]: ing for ing in cooked_draft["components"][0]["ingredients"]}
    assert by_name_cooked["cooked rice"]["quantity"] == "2" and by_name_cooked["cooked rice"]["unit"] == "cup"
    assert by_name_cooked["dried basil"]["quantity"] == "1" and by_name_cooked["dried basil"]["unit"] == "tbsp"


# ---------------------------------------------------------------------------
# R4 Item C: Component-scoped preservation and attribution
# ---------------------------------------------------------------------------


def test_r4_c_frame_guard_and_attribution_reject_swapped_or_moved_component_amounts():
    """Swapping or moving site-filled amounts across Marinade and Glaze components is rejected and unattributed."""

    initial_recipe = {
        "title": "Honey Garlic Chicken",
        "components": [
            {
                "name": "Marinade",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "honey", "quantity": None, "unit": None},
                    {"name": "soy sauce", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Marinate chicken in honey and soy sauce."],
            },
            {
                "name": "Glaze",
                "ingredients": [
                    {"name": "honey", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": "3", "unit": "cloves"},
                    {"name": "sesame seeds", "quantity": None, "unit": None},
                ],
                "steps": ["Simmer honey and garlic glaze, top with sesame seeds."],
            },
        ],
        "lowConfidence": True,
    }
    site_ingredients = [
        {"name": "honey", "quantity": "2", "unit": "tbsp", "component": "Marinade"},
        {"name": "honey", "quantity": "3", "unit": "tbsp", "component": "Glaze"},
    ]
    filled_records: list[linked_module.SiteFilledAmount] = []
    filled_count = fill_missing_amounts_from_site(
        initial_recipe, site_ingredients, filled_out=filled_records
    )
    assert filled_count == 2
    assert len(filled_records) == 2

    # Swapped candidate: Marinade gets 3 tbsp and Glaze gets 2 tbsp while filling sesame seeds.
    swapped_candidate = {
        "title": "Honey Garlic Chicken",
        "components": [
            {
                "name": "Marinade",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "honey", "quantity": "3", "unit": "tbsp"},
                    {"name": "soy sauce", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Marinate chicken in honey and soy sauce."],
            },
            {
                "name": "Glaze",
                "ingredients": [
                    {"name": "honey", "quantity": "2", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "3", "unit": "cloves"},
                    {"name": "sesame seeds", "quantity": "1", "unit": "tbsp"},
                ],
                "steps": ["Simmer honey and garlic glaze, top with sesame seeds."],
            },
        ],
        "lowConfidence": False,
    }
    assert (
        _visual_recovery_improves(
            initial_recipe, swapped_candidate, site_filled_amounts=filled_records
        )
        is False
    )
    assert (
        linked_module.recipe_has_any_site_filled_amount(swapped_candidate, filled_records)
        is False
    )

    # Moved candidate: Marinade honey 2 tbsp moved into Glaze only.
    single_filled = [filled_records[0]]
    moved_candidate = {
        "title": "Honey Garlic Chicken",
        "components": [
            {
                "name": "Marinade",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "honey", "quantity": "1", "unit": "tbsp"},
                    {"name": "soy sauce", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Marinate chicken."],
            },
            {
                "name": "Glaze",
                "ingredients": [
                    {"name": "honey", "quantity": "2", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "3", "unit": "cloves"},
                    {"name": "sesame seeds", "quantity": "1", "unit": "tbsp"},
                ],
                "steps": ["Simmer glaze."],
            },
        ],
        "lowConfidence": False,
    }
    assert (
        _visual_recovery_improves(
            initial_recipe, moved_candidate, site_filled_amounts=single_filled
        )
        is False
    )
    assert (
        linked_module.recipe_has_any_site_filled_amount(moved_candidate, single_filled)
        is False
    )

    # Preserved candidate: keeps Marinade 2 tbsp and Glaze 3 tbsp and fills sesame seeds -> adopted.
    preserved_candidate = {
        "title": "Honey Garlic Chicken",
        "components": [
            {
                "name": "Marinade",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "honey", "quantity": "2", "unit": "tbsp"},
                    {"name": "soy sauce", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Marinate chicken in honey and soy sauce."],
            },
            {
                "name": "Glaze",
                "ingredients": [
                    {"name": "honey", "quantity": "3", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "3", "unit": "cloves"},
                    {"name": "sesame seeds", "quantity": "1", "unit": "tbsp"},
                ],
                "steps": ["Simmer honey and garlic glaze, top with sesame seeds."],
            },
        ],
        "lowConfidence": False,
    }
    assert (
        _visual_recovery_improves(
            initial_recipe, preserved_candidate, site_filled_amounts=filled_records
        )
        is True
    )
    assert (
        linked_module.recipe_has_any_site_filled_amount(preserved_candidate, filled_records)
        is True
    )


# ---------------------------------------------------------------------------
# R4 Item D: Attribution only for real pre-site gaps
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_r4_d_no_attribution_for_caption_each_of_butter_and_olive_oil_when_page_supplies_only_steps(
    monkeypatch, tmp_path
):
    """Caption '2 tbsp each of butter and olive oil' with all amounts stated fills nothing and emits NO attribution."""

    caption = (
        "Garlic Butter Shrimp Scampi\n"
        "Ingredients:\n"
        "1 lb shrimp\n"
        "2 tbsp each of butter and olive oil\n"
        "4 cloves garlic\n"
        "2 tbsp parsley\n"
        "Cook shrimp in butter, olive oil, and garlic for 3 minutes. "
        "Steps on my blog: https://mykitchen.example/garlic-butter-shrimp-scampi"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript="🎵 🎵 🎵 ♪",
    )
    site_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Scampi",
        ingredients=[
            "1 lb peeled shrimp",
            "2 tbsp unsalted butter",
            "2 tbsp olive oil",
            "4 cloves garlic, minced",
            "2 tbsp fresh parsley",
        ],
        steps=[
            "Heat butter and olive oil in a skillet over medium heat.",
            "Add garlic and cook 30 seconds, then sear shrimp for 3 minutes and top with parsley.",
        ],
    )
    fetch_mock = AsyncMock(
        return_value=(site_html, "https://mykitchen.example/garlic-butter-shrimp-scampi", None)
    )
    monkeypatch.setattr(WebsiteService, "fetch_public_html", fetch_mock)
    extracted = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "2", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "olive oil", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": [
                    "Sear shrimp in butter, olive oil, and garlic for 3 minutes.",
                ],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=extracted)),
    )

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r4d")

    assert result.success is True
    assert "linked_site" not in (result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (result.source_evidence or {})
    fetch_mock.assert_not_awaited()


def test_r4_d_deterministic_filler_records_only_real_empty_slots():
    """Amounts already present in the draft are never overwritten or recorded as site-filled."""

    draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "butter", "quantity": "2", "unit": "tbsp"},
                    {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
                    {"name": "parsley", "quantity": None, "unit": None},
                ],
                "steps": ["Cook shrimp."],
            }
        ],
    }
    site_ingredients = [
        {"name": "butter", "quantity": "2", "unit": "tbsp"},
        {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
        {"name": "parsley", "quantity": "2", "unit": "tbsp"},
    ]

    filled_records: list[linked_module.SiteFilledAmount] = []
    filled_count = fill_missing_amounts_from_site(
        draft,
        site_ingredients,
        filled_out=filled_records,
    )
    assert filled_count == 1
    assert [(item.component, item.name, item.quantity, item.unit) for item in filled_records] == [
        ("Main", "parsley", "2", "tbsp")
    ]


# ---------------------------------------------------------------------------
# R4 Item E: extraction_method never signals linked recovery publicly
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_r4_e_extraction_method_does_not_signal_linked_site_recovery(monkeypatch, tmp_path):
    """Linked-site recovery stays private in source_evidence/extraction_evidence, never in extraction_method."""

    _late_fill_shrimp_setup(monkeypatch, tmp_path)
    preserved_candidate = {
        "title": "Garlic Butter Shrimp",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "2", "unit": "tbsp", "name": "lemon juice", "notes": None, "estimatedCost": 0.25},
                    {"quantity": "3", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear shrimp in butter, garlic, and lemon juice for 3 minutes and finish with parsley."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_from_video_frames",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=preserved_candidate)),
    )

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r4e")

    assert result.success is True
    assert result.extraction_method == "whisper+video-frames"
    assert "site" not in result.extraction_method
    assert "linked" not in result.extraction_method
    assert result.source_evidence["linkedSite"] == {"domain": "recipes.example"}
    assert "linked_site" in result.source_evidence["modalities"]


# ---------------------------------------------------------------------------
# R5: Final lead-scope regressions (no model-first path, fill-only attribution,
#     unknown-means-reject on every gate)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_r5_rejects_lemon_chicken_soup_vs_creamy_lemon_chicken_fettuccine_page(
    monkeypatch, tmp_path
):
    """Lemon Chicken Soup must reject a 'Creamy Lemon Chicken' fettuccine page whose title omits a dish type."""

    fettuccine_page = _candidate(
        title="Creamy Lemon Chicken",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("12", "oz", "fettuccine"),
            ("3", "tbsp", "lemon juice"),
            ("4", "cloves", "garlic"),
            ("1", "cup", "chicken broth"),
            ("1/2", "cup", "heavy cream"),
            ("1", "tsp", "salt"),
        ],
    )
    soup_draft = {
        "title": "Lemon Chicken Soup",
        "servings": 4,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb", "notes": None, "estimatedCost": 6.0},
                    {"name": "lemon juice", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                    {"name": "garlic", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.25},
                    {"name": "chicken broth", "quantity": "4", "unit": "cups", "notes": None, "estimatedCost": 2.0},
                    {"name": "heavy cream", "quantity": None, "unit": None, "notes": None, "estimatedCost": 1.0},
                ],
                "steps": ["Simmer chicken breast in chicken broth with garlic, lemon juice, and heavy cream."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": None,
    }

    assert (
        linked_site_matches_post(
            fettuccine_page,
            post_title="Lemon Chicken Soup",
            post_description="Cozy Lemon Chicken Soup! https://recipes.example/creamy-lemon-chicken",
            draft_recipe=soup_draft,
        )
        is False
    )

    # Also verify a dishless post title cannot adopt a dish-typed page (unknown on either side rejects).
    soup_page = _candidate(
        title="Lemon Chicken Soup",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("3", "tbsp", "lemon juice"),
            ("4", "cloves", "garlic"),
            ("4", "cups", "chicken broth"),
            ("1/2", "cup", "heavy cream"),
        ],
    )
    dishless_draft = json.loads(json.dumps(soup_draft))
    dishless_draft["title"] = "Creamy Lemon Chicken"
    assert (
        linked_site_matches_post(
            soup_page,
            post_title="Creamy Lemon Chicken",
            post_description="Creamy Lemon Chicken! https://recipes.example/lemon-chicken-soup",
            draft_recipe=dishless_draft,
        )
        is False
    )

    # End-to-end check: never fills amounts or credits the fettuccine page.
    caption = (
        "Lemon Chicken Soup\nIngredients:\n1 lb chicken breast\n4 cups chicken broth\n"
        "lemon juice\ngarlic\nheavy cream\n"
        "Simmer chicken in broth with garlic, lemon juice, and heavy cream for 20 minutes. "
        "https://recipes.example/creamy-lemon-chicken"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Lemon Chicken Soup",
        description=caption,
        transcript=f"Simmer chicken soup with lemon and cream. {_SIGN_OFF}",
    )
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=soup_draft)),
    )
    fettuccine_html = _recipe_jsonld_html(
        title="Creamy Lemon Chicken",
        ingredients=[
            "1 lb chicken breast",
            "12 oz fettuccine",
            "3 tbsp lemon juice",
            "4 cloves garlic",
            "1 cup chicken broth",
            "1/2 cup heavy cream",
        ],
        steps=["Boil fettuccine and toss with creamy lemon chicken sauce."],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(fettuccine_html, "https://recipes.example/creamy-lemon-chicken", None)),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", False)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r5a")
    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["lemon juice"]["quantity"] is None
    assert by_name["garlic"]["quantity"] is None
    assert by_name["heavy cream"]["quantity"] is None
    assert "linked_site" not in (result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (result.source_evidence or {})


@pytest.mark.asyncio
async def test_r5_rejects_garlic_butter_shrimp_scampi_vs_garlic_butter_shrimp_skillet(
    monkeypatch, tmp_path
):
    """Garlic Butter Shrimp Scampi must reject Garlic Butter Shrimp Skillet due to different dish types."""

    skillet_page = _candidate(
        title="Garlic Butter Shrimp Skillet",
        ingredients=[
            ("1", "lb", "peeled shrimp"),
            ("3", "tbsp", "unsalted butter"),
            ("4", "cloves", "garlic"),
            ("2", "tbsp", "lemon juice"),
            ("2", "tbsp", "fresh parsley"),
        ],
    )
    scampi_draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": "1", "unit": "lb", "notes": None, "estimatedCost": 7.0},
                    {"name": "butter", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                    {"name": "garlic", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.25},
                    {"name": "lemon juice", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.25},
                    {"name": "parsley", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Cook shrimp in a skillet with butter, garlic, lemon juice, and parsley."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": None,
    }

    assert (
        linked_site_matches_post(
            skillet_page,
            post_title="Garlic Butter Shrimp Scampi",
            post_description="10-Minute Garlic Butter Shrimp Scampi! https://recipes.example/shrimp-skillet",
            draft_recipe=scampi_draft,
        )
        is False
    )

    caption = (
        "Garlic Butter Shrimp Scampi\nIngredients:\n1 lb shrimp\nbutter\ngarlic\nlemon juice\nparsley\n"
        "Cook shrimp in a skillet with butter, garlic, and lemon juice for 3 minutes. "
        "https://recipes.example/shrimp-skillet"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript=f"Sear shrimp scampi with butter and garlic. {_SIGN_OFF}",
    )
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=scampi_draft)),
    )
    skillet_html = _recipe_jsonld_html(
        title="Garlic Butter Shrimp Skillet",
        ingredients=[
            "1 lb peeled shrimp",
            "3 tbsp unsalted butter",
            "4 cloves garlic, minced",
            "2 tbsp lemon juice",
            "2 tbsp fresh parsley",
        ],
        steps=["Sear shrimp in butter and garlic in a hot skillet."],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(skillet_html, "https://recipes.example/shrimp-skillet", None)),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", False)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r5b")
    assert result.success is True
    by_name = {ing["name"]: ing for ing in result.recipe["components"][0]["ingredients"]}
    assert by_name["butter"]["quantity"] is None
    assert by_name["garlic"]["quantity"] is None
    assert "linked_site" not in (result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (result.source_evidence or {})


def test_r5_rejects_fish_tacos_cod_vs_salmon_and_generic_vs_specific_proteins():
    """Fish Tacos with cod must reject Fish Tacos with salmon, and generic proteins cannot match specific ones."""

    salmon_tacos_page = _candidate(
        title="Fish Tacos",
        ingredients=[
            ("1", "lb", "salmon fillets"),
            ("2", "cups", "shredded cabbage"),
            ("2", "tbsp", "lime juice"),
            ("8", "", "corn tortillas"),
            ("1/2", "cup", "sour cream"),
        ],
    )
    cod_tacos_draft = {
        "title": "Fish Tacos",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "cod fillets", "quantity": "1", "unit": "lb"},
                    {"name": "shredded cabbage", "quantity": None, "unit": None},
                    {"name": "lime juice", "quantity": None, "unit": None},
                    {"name": "corn tortillas", "quantity": "8", "unit": None},
                ],
                "steps": ["Cook cod fillets and serve in corn tortillas with cabbage and lime juice."],
            }
        ],
    }

    # Cod vs salmon -> reject!
    assert (
        linked_site_matches_post(
            salmon_tacos_page,
            post_title="Fish Tacos",
            post_description="Crispy Fish Tacos with cod, cabbage, and lime juice.",
            draft_recipe=cod_tacos_draft,
        )
        is False
    )

    # Generic "white fish" on post vs specific "salmon" on page -> reject!
    generic_fish_draft = {
        "title": "Fish Tacos",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "white fish", "quantity": "1", "unit": "lb"},
                    {"name": "shredded cabbage", "quantity": None, "unit": None},
                    {"name": "lime juice", "quantity": None, "unit": None},
                    {"name": "corn tortillas", "quantity": "8", "unit": None},
                ],
                "steps": ["Cook white fish and serve in corn tortillas with cabbage and lime juice."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            salmon_tacos_page,
            post_title="Fish Tacos",
            post_description="Crispy Fish Tacos with white fish, cabbage, and lime juice.",
            draft_recipe=generic_fish_draft,
        )
        is False
    )

    # Specific "cod" on post vs generic "white fish" on page -> reject!
    generic_fish_page = _candidate(
        title="Fish Tacos",
        ingredients=[
            ("1", "lb", "white fish fillets"),
            ("2", "cups", "shredded cabbage"),
            ("2", "tbsp", "lime juice"),
            ("8", "", "corn tortillas"),
        ],
    )
    assert (
        linked_site_matches_post(
            generic_fish_page,
            post_title="Fish Tacos",
            post_description="Crispy Fish Tacos with cod, cabbage, and lime juice.",
            draft_recipe=cod_tacos_draft,
        )
        is False
    )

    # Generic poultry/meat/seafood cannot satisfy specific chicken/beef/shrimp.
    chicken_soup_page = _candidate(
        title="Chicken Soup",
        ingredients=[("1", "lb", "chicken breast"), ("2", "medium", "carrots"), ("2", "stalks", "celery")],
    )
    poultry_soup_draft = {
        "title": "Poultry Soup",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "poultry", "quantity": "1", "unit": "lb"},
                    {"name": "carrots", "quantity": None, "unit": None},
                    {"name": "celery", "quantity": None, "unit": None},
                ],
                "steps": ["Simmer poultry with carrots and celery."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            chicken_soup_page,
            post_title="Poultry Soup",
            post_description="Homemade Poultry Soup",
            draft_recipe=poultry_soup_draft,
        )
        is False
    )

    beef_stew_page = _candidate(
        title="Beef Stew",
        ingredients=[("2", "lbs", "beef chuck"), ("3", "medium", "carrots"), ("2", "cups", "potatoes")],
    )
    meat_stew_draft = {
        "title": "Meat Stew",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "stew meat", "quantity": "2", "unit": "lbs"},
                    {"name": "carrots", "quantity": None, "unit": None},
                    {"name": "potatoes", "quantity": None, "unit": None},
                ],
                "steps": ["Simmer stew meat with carrots and potatoes."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            beef_stew_page,
            post_title="Meat Stew",
            post_description="Hearty Meat Stew",
            draft_recipe=meat_stew_draft,
        )
        is False
    )

    shrimp_pasta_page = _candidate(
        title="Shrimp Pasta",
        ingredients=[("1", "lb", "shrimp"), ("12", "oz", "linguine"), ("4", "cloves", "garlic")],
    )
    seafood_pasta_draft = {
        "title": "Seafood Pasta",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "seafood", "quantity": "1", "unit": "lb"},
                    {"name": "linguine", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                ],
                "steps": ["Cook linguine with seafood and garlic."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            shrimp_pasta_page,
            post_title="Seafood Pasta",
            post_description="Quick Seafood Pasta",
            draft_recipe=seafood_pasta_draft,
        )
        is False
    )


@pytest.mark.asyncio
async def test_r5_rejects_music_only_lemon_chicken_soup_seven_ingredients_vs_orzo_page_sharing_two(
    monkeypatch, tmp_path
):
    """A music-only Lemon Chicken Soup with 7 caption ingredients must reject an orzo page sharing only 2."""

    orzo_ingredients = [
        ("1", "lb", "chicken breast"),
        ("3", "tbsp", "lemon juice"),
        ("1", "cup", "orzo"),
        ("1/2", "cup", "parmesan"),
        ("2", "cups", "spinach"),
    ]
    orzo_page = _candidate(
        title="Lemon Chicken Orzo",
        ingredients=orzo_ingredients,
    )
    # Even if the orzo page were also titled "Lemon Chicken Soup", 2/7 non-staple coverage (28.6%) must reject.
    orzo_soup_titled_page = _candidate(
        title="Lemon Chicken Soup",
        ingredients=orzo_ingredients,
    )
    seven_ing_draft = {
        "title": "Lemon Chicken Soup",
        "servings": 4,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb", "notes": None, "estimatedCost": 6.0},
                    {"name": "lemon juice", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                    {"name": "carrots", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.75},
                    {"name": "celery", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.75},
                    {"name": "yellow onion", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                    {"name": "garlic", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.25},
                    {"name": "fresh dill", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Simmer chicken, carrots, celery, onion, garlic, lemon juice, and dill."],
            }
        ],
        "lowConfidence": True,
        "confidenceWarning": None,
    }
    music_only_caption = (
        "Lemon Chicken Soup\n"
        "chicken breast, lemon juice, carrots, celery, yellow onion, garlic, fresh dill\n"
        "Full recipe: https://recipes.example/lemon-chicken-orzo"
    )

    # No thin-caption / no-draft bypass.
    assert (
        linked_site_matches_post(
            orzo_page,
            post_title="Lemon Chicken Soup",
            post_description=music_only_caption,
            post_transcript="🎵 🎵 🎵 ♪",
            draft_recipe=None,
        )
        is False
    )
    assert (
        linked_site_matches_post(
            orzo_soup_titled_page,
            post_title="Lemon Chicken Soup",
            post_description=music_only_caption,
            post_transcript="🎵 🎵 🎵 ♪",
            draft_recipe=None,
        )
        is False
    )
    # With a 7-ingredient draft, both the orzo-titled page and the soup-titled orzo page (2/7 < 70%) are rejected.
    assert (
        linked_site_matches_post(
            orzo_page,
            post_title="Lemon Chicken Soup",
            post_description=music_only_caption,
            post_transcript="🎵 🎵 🎵 ♪",
            draft_recipe=seven_ing_draft,
        )
        is False
    )
    assert (
        linked_site_matches_post(
            orzo_soup_titled_page,
            post_title="Lemon Chicken Soup",
            post_description=music_only_caption,
            post_transcript="🎵 🎵 🎵 ♪",
            draft_recipe=seven_ing_draft,
        )
        is False
    )
    # A draft with zero non-staple ingredients must also reject.
    staples_only_draft = {
        "title": "Lemon Chicken Soup",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "salt", "quantity": None, "unit": None},
                    {"name": "black pepper", "quantity": None, "unit": None},
                    {"name": "olive oil", "quantity": None, "unit": None},
                    {"name": "water", "quantity": "4", "unit": "cups"},
                ],
                "steps": ["Simmer water with oil, salt, and pepper."],
            }
        ],
    }
    assert (
        linked_site_matches_post(
            orzo_soup_titled_page,
            post_title="Lemon Chicken Soup",
            post_description="Lemon Chicken Soup",
            draft_recipe=staples_only_draft,
        )
        is False
    )

    # End-to-end music-only without cooking verbs: model-first path is gone, site is never fetched or attributed.
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Lemon Chicken Soup",
        description=music_only_caption,
        transcript="🎵 🎵 🎵 ♪",
    )
    fetch_mock = AsyncMock(side_effect=AssertionError("Model-first linked fetch must not run without a draft"))
    monkeypatch.setattr(WebsiteService, "fetch_public_html", fetch_mock)
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", False)

    no_draft_result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r5d1")
    assert no_draft_result.success is False
    assert no_draft_result.error_code == "VIDEO_ANALYSIS_UNAVAILABLE"
    assert no_draft_result.source_evidence is None
    fetch_mock.assert_not_awaited()

    # End-to-end music-only WITH cooking action (draft produced): orzo page sharing 2/7 is fetched and rejected.
    with_action_dir = tmp_path / "with_action"
    with_action_dir.mkdir(parents=True, exist_ok=True)
    _patch_whisper_source(
        monkeypatch,
        with_action_dir,
        title="Lemon Chicken Soup",
        description=(
            "Lemon Chicken Soup\nIngredients:\n1 lb chicken breast\nlemon juice\ncarrots\ncelery\n"
            "yellow onion\ngarlic\nfresh dill\n"
            "Simmer chicken and vegetables for 20 minutes. https://recipes.example/lemon-chicken-orzo"
        ),
        transcript="🎵 🎵 🎵 ♪",
    )
    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(return_value=ExtractionResult(success=True, recipe=seven_ing_draft)),
    )
    orzo_html = _recipe_jsonld_html(
        title="Lemon Chicken Soup",
        ingredients=[
            "1 lb chicken breast",
            "3 tbsp lemon juice",
            "1 cup orzo",
            "1/2 cup parmesan",
            "2 cups spinach",
        ],
        steps=["Simmer chicken, orzo, spinach, and lemon juice."],
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(orzo_html, "https://recipes.example/lemon-chicken-orzo", None)),
    )

    draft_result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r5d2")
    assert draft_result.success is True
    by_name = {ing["name"]: ing for ing in draft_result.recipe["components"][0]["ingredients"]}
    assert by_name["lemon juice"]["quantity"] is None
    assert "linked_site" not in (draft_result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (draft_result.source_evidence or {})


@pytest.mark.asyncio
async def test_r5_no_attribution_for_complete_caption_with_multiline_each_bullets(
    monkeypatch, tmp_path
):
    """A caption giving every amount including multiline '2 tbsp each:' bullets emits NO attribution because nothing was filled."""

    caption = (
        "Garlic Butter Shrimp Scampi\n"
        "Ingredients:\n"
        "1 lb shrimp\n"
        "2 tbsp each:\n"
        "- butter\n"
        "- olive oil\n"
        "4 cloves garlic\n"
        "2 tbsp parsley\n"
        "Cook shrimp in butter, olive oil, and garlic for 3 minutes and top with parsley.\n"
        "Full recipe: https://mykitchen.example/garlic-butter-shrimp-scampi"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Garlic Butter Shrimp Scampi",
        description=caption,
        transcript="🎵 🎵 🎵 ♪",
    )
    complete_draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "servings": 2,
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"quantity": "1", "unit": "lb", "name": "shrimp", "notes": None, "estimatedCost": 7.0},
                    {"quantity": "2", "unit": "tbsp", "name": "butter", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "olive oil", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "4", "unit": "cloves", "name": "garlic", "notes": None, "estimatedCost": 0.5},
                    {"quantity": "2", "unit": "tbsp", "name": "parsley", "notes": None, "estimatedCost": 0.5},
                ],
                "steps": ["Sear shrimp in butter, olive oil, and garlic for 3 minutes and top with parsley."],
            }
        ],
        "lowConfidence": False,
        "confidenceWarning": None,
    }
    llm_call = AsyncMock(return_value=ExtractionResult(success=True, recipe=complete_draft))
    monkeypatch.setattr("app.services.extractor.llm_service.extract_recipe", llm_call)
    fetch_mock = AsyncMock(side_effect=AssertionError("Should not fetch linked site when draft has no empty slots"))
    monkeypatch.setattr(WebsiteService, "fetch_public_html", fetch_mock)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r5e")
    assert result.success is True
    assert "linked_site" not in (result.source_evidence or {}).get("modalities", [])
    assert "linkedSite" not in (result.source_evidence or {})
    assert "LINKED RECIPE SITE" not in llm_call.await_args.kwargs["content"]
    fetch_mock.assert_not_awaited()

    # Even if deterministic filler is called directly on the complete draft, it writes 0 slots -> no attribution.
    site_ingredients = [
        {"name": "peeled shrimp", "quantity": "1", "unit": "lb"},
        {"name": "unsalted butter", "quantity": "2", "unit": "tbsp"},
        {"name": "olive oil", "quantity": "2", "unit": "tbsp"},
        {"name": "garlic", "quantity": "4", "unit": "clove"},
        {"name": "fresh parsley", "quantity": "2", "unit": "tbsp"},
    ]
    filled_records: list[linked_module.SiteFilledAmount] = []
    assert fill_missing_amounts_from_site(complete_draft, site_ingredients, filled_out=filled_records) == 0
    assert filled_records == []
    assert linked_module.recipe_has_any_site_filled_amount(complete_draft, filled_records) is False


@pytest.mark.asyncio
async def test_r5_component_scoped_marinade_glaze_honey_attribution_and_no_swap_credit(
    monkeypatch, tmp_path
):
    """Marinade honey 2 tbsp / Glaze honey 3 tbsp credits only exact filled component amounts; swaps are never credited."""

    # Multi-component HTML page with WPRM groups so parse_linked_site_html captures Marinade vs Glaze components.
    wprm_jsonld = json.dumps(
        {
            "@context": "https://schema.org",
            "@type": "Recipe",
            "name": "Honey Garlic Chicken Skewers",
            "recipeIngredient": [
                "1 lb chicken breast",
                "2 tbsp honey",
                "2 tbsp soy sauce",
                "3 tbsp honey",
                "3 cloves garlic",
            ],
            "recipeInstructions": [
                {"@type": "HowToStep", "text": "Marinate chicken in honey and soy sauce, thread on skewers, and glaze."}
            ],
        }
    )
    multi_component_html = (
        "<html><head><title>Honey Garlic Chicken Skewers</title>"
        f'<script type="application/ld+json">{wprm_jsonld}</script></head><body>'
        "<h1>Honey Garlic Chicken Skewers</h1>"
        '<div class="wprm-recipe-ingredient-group">'
        '<h4 class="wprm-recipe-group-name">Marinade</h4>'
        "<ul>"
        '<li class="wprm-recipe-ingredient">1 lb chicken breast</li>'
        '<li class="wprm-recipe-ingredient">2 tbsp honey</li>'
        '<li class="wprm-recipe-ingredient">2 tbsp soy sauce</li>'
        "</ul></div>"
        '<div class="wprm-recipe-ingredient-group">'
        '<h4 class="wprm-recipe-group-name">Glaze</h4>'
        "<ul>"
        '<li class="wprm-recipe-ingredient">3 tbsp honey</li>'
        '<li class="wprm-recipe-ingredient">3 cloves garlic</li>'
        "</ul></div></body></html>"
    )

    # Case 1 (unit): ONLY Marinade honey was empty; Glaze honey 3 tbsp was already in draft.
    # Deterministic filler fills ONLY Marinade honey 2 tbsp; swapping Marinade/Glaze is never credited.
    parsed = parse_linked_site_html(
        multi_component_html,
        url="https://recipes.example/honey-garlic-chicken-skewers",
        final_url="https://recipes.example/honey-garlic-chicken-skewers",
        has_actionable_evidence=lambda _t: True,
    )
    assert parsed is not None
    partial_draft = {
        "title": "Honey Garlic Chicken Skewers",
        "components": [
            {
                "name": "Marinade",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "honey", "quantity": None, "unit": None},
                    {"name": "soy sauce", "quantity": "2", "unit": "tbsp"},
                ],
                "steps": ["Marinate chicken in honey and soy sauce."],
            },
            {
                "name": "Glaze",
                "ingredients": [
                    {"name": "honey", "quantity": "3", "unit": "tbsp"},
                    {"name": "garlic", "quantity": "3", "unit": "cloves"},
                    {"name": "sesame seeds", "quantity": None, "unit": None},
                ],
                "steps": ["Simmer honey and garlic glaze, top with sesame seeds."],
            },
        ],
        "lowConfidence": True,
    }
    filled_only_marinade: list[linked_module.SiteFilledAmount] = []
    assert fill_missing_amounts_from_site(partial_draft, parsed.ingredients, filled_out=filled_only_marinade) == 1
    assert [(f.component, f.name, f.quantity, f.unit) for f in filled_only_marinade] == [
        ("Marinade", "honey", "2", "tbsp")
    ]
    # Swapped candidate moves 2 tbsp to Glaze and puts 3 tbsp in Marinade -> rejected AND never credited.
    swapped = json.loads(json.dumps(partial_draft))
    swapped["components"][0]["ingredients"][1]["quantity"] = "3"
    swapped["components"][1]["ingredients"][0]["quantity"] = "2"
    swapped["components"][1]["ingredients"][2]["quantity"] = "1"
    swapped["components"][1]["ingredients"][2]["unit"] = "tbsp"
    swapped["lowConfidence"] = False
    assert _visual_recovery_improves(partial_draft, swapped, site_filled_amounts=filled_only_marinade) is False
    assert linked_module.recipe_has_any_site_filled_amount(swapped, filled_only_marinade) is False

    # Even if Glaze keeps 3 tbsp (matching page) while Marinade changes to 1 tbsp, Glaze was NOT filled -> uncredited.
    changed_marinade = json.loads(json.dumps(partial_draft))
    changed_marinade["components"][0]["ingredients"][1]["quantity"] = "1"
    changed_marinade["components"][1]["ingredients"][2]["quantity"] = "1"
    changed_marinade["components"][1]["ingredients"][2]["unit"] = "tbsp"
    changed_marinade["lowConfidence"] = False
    assert _visual_recovery_improves(partial_draft, changed_marinade, site_filled_amounts=filled_only_marinade) is False
    assert linked_module.recipe_has_any_site_filled_amount(changed_marinade, filled_only_marinade) is False

    # Case 2 (end-to-end): Both Marinade honey and Glaze honey are empty; site fills 2 tbsp / 3 tbsp;
    # frame candidate swapping them is rejected so exact filled draft is returned with site attribution.
    caption = (
        "Honey Garlic Chicken Skewers\n"
        "Ingredients:\n1 lb chicken breast\n2 tbsp soy sauce\n3 cloves garlic\nhoney\nsesame seeds\n"
        "Marinate chicken, thread onto skewers, and brush with honey garlic glaze. "
        "https://recipes.example/honey-garlic-chicken-skewers"
    )
    _patch_whisper_source(
        monkeypatch,
        tmp_path,
        title="Honey Garlic Chicken Skewers",
        description=caption,
        transcript=f"Grill honey garlic chicken skewers and brush with glaze. {_SIGN_OFF}",
    )

    def make_both_empty_draft():
        return {
            "title": "Honey Garlic Chicken Skewers",
            "servings": 4,
            "components": [
                {
                    "name": "Marinade",
                    "ingredients": [
                        {"name": "chicken breast", "quantity": "1", "unit": "lb", "notes": None, "estimatedCost": 6.0},
                        {"name": "honey", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                        {"name": "soy sauce", "quantity": "2", "unit": "tbsp", "notes": None, "estimatedCost": 0.25},
                    ],
                    "steps": ["Marinate chicken in honey and soy sauce."],
                },
                {
                    "name": "Glaze",
                    "ingredients": [
                        {"name": "honey", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.5},
                        {"name": "garlic", "quantity": "3", "unit": "cloves", "notes": None, "estimatedCost": 0.25},
                        {"name": "sesame seeds", "quantity": None, "unit": None, "notes": None, "estimatedCost": 0.25},
                    ],
                    "steps": ["Simmer honey and garlic glaze, top with sesame seeds."],
                },
            ],
            "lowConfidence": True,
            "confidenceWarning": None,
        }

    monkeypatch.setattr(
        "app.services.extractor.llm_service.extract_recipe",
        AsyncMock(side_effect=lambda **_kw: ExtractionResult(success=True, recipe=make_both_empty_draft())),
    )
    monkeypatch.setattr(
        WebsiteService,
        "fetch_public_html",
        AsyncMock(return_value=(multi_component_html, "https://recipes.example/honey-garlic-chicken-skewers", None)),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", True)
    monkeypatch.setattr(
        "app.services.extractor.video_service.extract_video_frames",
        AsyncMock(
            return_value=SimpleNamespace(
                success=True,
                frames=[SimpleNamespace(timestamp_seconds=2.0, image_base64="/9j/synthetic")],
                error_code=None,
            )
        ),
    )
    swapped_frame = make_both_empty_draft()
    swapped_frame["components"][0]["ingredients"][1]["quantity"] = "3"
    swapped_frame["components"][0]["ingredients"][1]["unit"] = "tbsp"
    swapped_frame["components"][1]["ingredients"][0]["quantity"] = "2"
    swapped_frame["components"][1]["ingredients"][0]["unit"] = "tbsp"
    swapped_frame["components"][1]["ingredients"][2]["quantity"] = "1"
    swapped_frame["components"][1]["ingredients"][2]["unit"] = "tbsp"
    swapped_frame["lowConfidence"] = False
    vision_mock = AsyncMock(return_value=ExtractionResult(success=True, recipe=swapped_frame))
    monkeypatch.setattr("app.services.extractor.llm_service.extract_from_video_frames", vision_mock)

    result = await RecipeExtractor().extract("https://www.tiktok.com/@chef/video/867r5f")
    assert result.success is True
    assert "LINKED RECIPE SITE" not in vision_mock.await_args.kwargs["source_context"]
    # Swapped frame candidate was rejected; exact filled Marinade=2 tbsp and Glaze=3 tbsp survive!
    assert "video_frames" not in result.source_evidence["modalities"]
    assert "linked_site" in result.source_evidence["modalities"]
    assert result.source_evidence["linkedSite"] == {"domain": "recipes.example"}
    marinade_honey = result.recipe["components"][0]["ingredients"][1]
    glaze_honey = result.recipe["components"][1]["ingredients"][0]
    assert marinade_honey["quantity"] == "2" and marinade_honey["unit"] == "tbsp"
    assert glaze_honey["quantity"] == "3" and glaze_honey["unit"] == "tbsp"


def test_r5_exact_same_recipe_pages_are_accepted_and_fill_gaps():
    """At least 3 distinct exact same-recipe pages (soup, scampi/prawns, cod tacos, pasta) pass all gates and fill gaps."""

    # 1. Lemon Chicken Soup
    soup_page = _candidate(
        title="Homemade Lemon Chicken Soup",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("3", "tbsp", "fresh lemon juice"),
            ("2", "medium", "carrots"),
            ("2", "stalks", "celery"),
            ("4", "cups", "chicken broth"),
        ],
    )
    soup_draft = {
        "title": "Lemon Chicken Soup",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "lemon juice", "quantity": None, "unit": None},
                    {"name": "carrots", "quantity": None, "unit": None},
                    {"name": "celery", "quantity": None, "unit": None},
                    {"name": "chicken broth", "quantity": "4", "unit": "cups"},
                ],
                "steps": ["Simmer chicken, carrots, celery, broth, and lemon juice."],
            }
        ],
    }
    assert linked_site_matches_post(
        soup_page,
        post_title="Lemon Chicken Soup",
        post_description="Cozy Lemon Chicken Soup",
        draft_recipe=soup_draft,
    ) is True
    filled_soup: list[linked_module.SiteFilledAmount] = []
    assert fill_missing_amounts_from_site(soup_draft, soup_page.ingredients, filled_out=filled_soup) == 3
    assert len(filled_soup) == 3

    # 2. Garlic Butter Shrimp Scampi vs Prawns Scampi (synonym protein + same dish type)
    prawns_scampi_page = _candidate(
        title="Garlic Butter Prawns Scampi",
        ingredients=[
            ("1", "lb", "prawns"),
            ("3", "tbsp", "unsalted butter"),
            ("4", "cloves", "garlic"),
            ("2", "tbsp", "fresh parsley"),
        ],
    )
    shrimp_scampi_draft = {
        "title": "Garlic Butter Shrimp Scampi",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "shrimp", "quantity": "1", "unit": "lb"},
                    {"name": "butter", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "parsley", "quantity": None, "unit": None},
                ],
                "steps": ["Sear shrimp in butter, garlic, and parsley."],
            }
        ],
    }
    assert linked_site_matches_post(
        prawns_scampi_page,
        post_title="Garlic Butter Shrimp Scampi",
        post_description="10-minute Garlic Butter Shrimp Scampi",
        draft_recipe=shrimp_scampi_draft,
    ) is True
    filled_scampi: list[linked_module.SiteFilledAmount] = []
    assert fill_missing_amounts_from_site(
        shrimp_scampi_draft, prawns_scampi_page.ingredients, filled_out=filled_scampi
    ) == 3
    assert len(filled_scampi) == 3

    # 3. Fish Tacos with cod vs Crispy Fish Tacos with cod
    cod_tacos_page = _candidate(
        title="Crispy Fish Tacos",
        ingredients=[
            ("1", "lb", "cod fillets"),
            ("2", "cups", "shredded cabbage"),
            ("2", "tbsp", "lime juice"),
            ("8", "", "corn tortillas"),
        ],
    )
    cod_tacos_draft = {
        "title": "Fish Tacos",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "cod fillets", "quantity": "1", "unit": "lb"},
                    {"name": "shredded cabbage", "quantity": None, "unit": None},
                    {"name": "lime juice", "quantity": None, "unit": None},
                    {"name": "corn tortillas", "quantity": "8", "unit": None},
                ],
                "steps": ["Cook cod and serve in corn tortillas with cabbage and lime juice."],
            }
        ],
    }
    assert linked_site_matches_post(
        cod_tacos_page,
        post_title="Fish Tacos",
        post_description="Crispy cod Fish Tacos!",
        draft_recipe=cod_tacos_draft,
    ) is True
    filled_tacos: list[linked_module.SiteFilledAmount] = []
    assert fill_missing_amounts_from_site(cod_tacos_draft, cod_tacos_page.ingredients, filled_out=filled_tacos) == 2
    assert len(filled_tacos) == 2

    # 4. Creamy Lemon Chicken Pasta vs Creamy Lemon Chicken Fettuccine (pasta shape mapped to pasta)
    fettuccine_titled_page = _candidate(
        title="Creamy Lemon Chicken Fettuccine",
        ingredients=[
            ("1", "lb", "chicken breast"),
            ("12", "oz", "fettuccine"),
            ("3", "tbsp", "lemon juice"),
            ("4", "cloves", "garlic"),
            ("1/2", "cup", "parmesan"),
        ],
    )
    pasta_draft = {
        "title": "Creamy Lemon Chicken Pasta",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken breast", "quantity": "1", "unit": "lb"},
                    {"name": "fettuccine", "quantity": "12", "unit": "oz"},
                    {"name": "lemon juice", "quantity": None, "unit": None},
                    {"name": "garlic", "quantity": None, "unit": None},
                    {"name": "parmesan", "quantity": None, "unit": None},
                ],
                "steps": ["Toss fettuccine with chicken, lemon juice, garlic, and parmesan."],
            }
        ],
    }
    assert linked_site_matches_post(
        fettuccine_titled_page,
        post_title="Creamy Lemon Chicken Pasta",
        post_description="Creamy Lemon Chicken Pasta!",
        draft_recipe=pasta_draft,
    ) is True
    filled_pasta: list[linked_module.SiteFilledAmount] = []
    assert fill_missing_amounts_from_site(
        pasta_draft, fettuccine_titled_page.ingredients, filled_out=filled_pasta
    ) == 3
    assert len(filled_pasta) == 3
