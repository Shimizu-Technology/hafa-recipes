"""API tests for the admin extraction-evidence summary endpoint (#800)."""

import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth import ClerkUser, get_current_user
from app.db import get_db
from app.db.database import Base
from app.models.recipe import Recipe
from app.recipe_review import apply_recipe_review
from app.routers import admin
from tests.database_safety import require_disposable_test_database

CHST = timezone(timedelta(hours=10))
EXPECTED_RESPONSE_KEYS = {
    "window_start",
    "window_end",
    "eligible_recipe_count",
    "excluded_recipe_count",
    "ingredient_count",
    "missing_quantity_count",
    "missing_quantity_rate",
}


def _make_user(*, role: str = "user") -> ClerkUser:
    return ClerkUser(
        id=f"user-{role}",
        clerk_user_id=f"clerk_{role}",
        clerk_issuer="https://development.clerk.test",
        clerk_environment="development",
        first_name=role,
        role=role,
    )


def _make_recipe(
    *,
    created_at: datetime,
    source_type: str = "tiktok",
    extraction_method: str | None = "whisper",
    extraction_evidence: object = None,
    extracted: dict | None = None,
) -> Recipe:
    return Recipe(
        id=uuid4(),
        source_url="https://example.com/video/1",
        source_type=source_type,
        extracted=extracted or {"title": "Private Test Recipe", "ingredients": [], "steps": []},
        extraction_method=extraction_method,
        extraction_evidence=extraction_evidence,
        created_at=created_at,
    )


@pytest.fixture
async def isolated_evidence_db():
    url = os.environ["TEST_DATABASE_URL"]
    require_disposable_test_database(url)
    expected_db = urlsplit(url).path.lstrip("/")
    assert "test" in expected_db.lower() or "disposable" in expected_db.lower()
    async_url = url.replace("postgresql://", "postgresql+asyncpg://")
    admin_engine = create_async_engine(async_url)
    schema = f"evidence_summary_{uuid4().hex}"
    async with admin_engine.begin() as db:
        assert await db.scalar(text("select current_database()")) == expected_db
        await db.execute(text(f"CREATE SCHEMA {schema}"))
    engine = create_async_engine(
        async_url, connect_args={"server_settings": {"search_path": schema}}
    )
    try:
        async with engine.begin() as db:
            assert await db.scalar(text("select current_database()")) == expected_db
            await db.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with admin_engine.begin() as db:
            await db.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        await admin_engine.dispose()


def _build_app(sessions, actor: ClerkUser | None) -> FastAPI:
    app = FastAPI()
    app.include_router(admin.router)

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = database
    if actor is not None:
        app.dependency_overrides[get_current_user] = lambda: actor
    return app


@pytest.mark.asyncio
async def test_admin_access_and_non_admin_rejection(isolated_evidence_db):
    start = datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc)
    end = datetime(2026, 11, 29, 0, 0, tzinfo=timezone.utc)
    params = {"start": start.isoformat(), "end": end.isoformat()}

    # Unauthenticated caller is rejected.
    unauth_app = _build_app(isolated_evidence_db, actor=None)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=unauth_app), base_url="http://test"
    ) as client:
        response = await client.get("/api/admin/extraction-evidence/summary", params=params)
        assert response.status_code == 401

    # Authenticated non-admin is rejected with 403.
    actor = _make_user(role="user")
    app = _build_app(isolated_evidence_db, actor=actor)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        denied = await client.get("/api/admin/extraction-evidence/summary", params=params)
        assert denied.status_code == 403

        # Admin is allowed and receives only aggregate keys (null rate on empty window).
        actor.role = "admin"
        allowed = await client.get("/api/admin/extraction-evidence/summary", params=params)
        assert allowed.status_code == 200
        body = allowed.json()
        assert set(body.keys()) == EXPECTED_RESPONSE_KEYS
        assert body["eligible_recipe_count"] == 0
        assert body["excluded_recipe_count"] == 0
        assert body["ingredient_count"] == 0
        assert body["missing_quantity_count"] == 0
        assert body["missing_quantity_rate"] is None


@pytest.mark.asyncio
async def test_window_boundaries_and_validation(isolated_evidence_db):
    # Express window in ChST (+10:00) to verify timezone-aware handling.
    start_chst = datetime(2026, 11, 7, 0, 0, tzinfo=CHST)
    end_chst = datetime(2026, 12, 5, 0, 0, tzinfo=CHST)
    start_utc = start_chst.astimezone(timezone.utc)
    end_utc = end_chst.astimezone(timezone.utc)

    async with isolated_evidence_db() as db:
        db.add_all(
            [
                # Just before start -> excluded
                _make_recipe(
                    created_at=start_utc - timedelta(microseconds=1),
                    extraction_evidence={
                        "assessment": {"ingredientCount": 10, "missingQuantityCount": 9}
                    },
                ),
                # Exactly at start -> included
                _make_recipe(
                    created_at=start_utc,
                    extraction_evidence={
                        "assessment": {"ingredientCount": 4, "missingQuantityCount": 1}
                    },
                ),
                # Just before end -> included
                _make_recipe(
                    created_at=end_utc - timedelta(microseconds=1),
                    extraction_evidence={
                        "assessment": {"ingredientCount": 6, "missingQuantityCount": 2}
                    },
                ),
                # Exactly at end -> excluded (half-open [start, end))
                _make_recipe(
                    created_at=end_utc,
                    extraction_evidence={
                        "assessment": {"ingredientCount": 10, "missingQuantityCount": 8}
                    },
                ),
            ]
        )
        await db.commit()

    app = _build_app(isolated_evidence_db, actor=_make_user(role="admin"))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        ok = await client.get(
            "/api/admin/extraction-evidence/summary",
            params={"start": start_chst.isoformat(), "end": end_chst.isoformat()},
        )
        assert ok.status_code == 200
        body = ok.json()
        assert body["eligible_recipe_count"] == 2
        assert body["excluded_recipe_count"] == 0
        assert body["ingredient_count"] == 10
        assert body["missing_quantity_count"] == 3
        assert body["missing_quantity_rate"] == pytest.approx(0.3)

        # Validation failures: missing bounds, naive timestamps, inverted/empty, too wide.
        for bad_params in (
            {},
            {"start": start_chst.isoformat()},
            {"end": end_chst.isoformat()},
            {"start": "2026-11-07T00:00:00", "end": end_chst.isoformat()},
            {"start": start_chst.isoformat(), "end": "2026-12-05T00:00:00"},
            {"start": end_chst.isoformat(), "end": end_chst.isoformat()},
            {"start": end_chst.isoformat(), "end": start_chst.isoformat()},
            {
                "start": start_utc.isoformat(),
                "end": (start_utc + timedelta(days=367)).isoformat(),
            },
        ):
            res = await client.get(
                "/api/admin/extraction-evidence/summary", params=bad_params
            )
            assert res.status_code == 422, f"Expected 422 for {bad_params}, got {res.status_code}"


@pytest.mark.asyncio
async def test_excluded_empty_evidence_and_manual_recipes(isolated_evidence_db):
    start = datetime(2026, 11, 7, 0, 0, tzinfo=timezone.utc)
    end = datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc)
    inside = start + timedelta(days=1)

    async with isolated_evidence_db() as db:
        db.add_all(
            [
                # Absent / empty / malformed evidence -> excluded
                _make_recipe(created_at=inside, extraction_evidence=None),
                _make_recipe(created_at=inside, extraction_evidence={}),
                _make_recipe(created_at=inside, extraction_evidence=[]),
                _make_recipe(created_at=inside, extraction_evidence={"assessment": None}),
                # Zero ingredients -> excluded from both totals
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={
                        "assessment": {"ingredientCount": 0, "missingQuantityCount": 0}
                    },
                ),
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={
                        "assessment": {"ingredientCount": 0, "missingQuantityCount": 2}
                    },
                ),
                # Unusable counts -> excluded from both totals
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={"assessment": {"ingredientCount": 5}},
                ),
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={
                        "assessment": {"ingredientCount": 3, "missingQuantityCount": 4}
                    },
                ),
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={
                        "assessment": {"ingredientCount": 3, "missingQuantityCount": -1}
                    },
                ),
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={
                        "assessment": {"ingredientCount": True, "missingQuantityCount": False}
                    },
                ),
                _make_recipe(
                    created_at=inside,
                    extraction_evidence={
                        "assessment": {"ingredientCount": "4", "missingQuantityCount": "1"}
                    },
                ),
                # Manual recipes -> not extracted recipes, ignored completely
                _make_recipe(
                    created_at=inside,
                    source_type="manual",
                    extraction_method="manual",
                    extraction_evidence={
                        "assessment": {"ingredientCount": 5, "missingQuantityCount": 0}
                    },
                ),
                _make_recipe(
                    created_at=inside,
                    source_type="text",
                    extraction_method="manual",
                    extraction_evidence={
                        "assessment": {"ingredientCount": 5, "missingQuantityCount": 0}
                    },
                ),
            ]
        )
        await db.commit()

    app = _build_app(isolated_evidence_db, actor=_make_user(role="admin"))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        res = await client.get(
            "/api/admin/extraction-evidence/summary",
            params={"start": start.isoformat(), "end": end.isoformat()},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["eligible_recipe_count"] == 0
        assert body["excluded_recipe_count"] == 11
        assert body["ingredient_count"] == 0
        assert body["missing_quantity_count"] == 0
        assert body["missing_quantity_rate"] is None


@pytest.mark.asyncio
async def test_aggregation_across_recipe_sizes_and_flexible_quantities(isolated_evidence_db):
    start = datetime(2026, 11, 7, 0, 0, tzinfo=timezone.utc)
    end = datetime(2026, 12, 5, 0, 0, tzinfo=timezone.utc)
    inside = start + timedelta(days=2)

    # Small recipe: 2 ingredients, 2 missing (100% missing).
    small_extracted = {
        "title": "Small Video Recipe",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "chicken", "quantity": None, "unit": None},
                    {"name": "soy sauce", "quantity": "", "unit": None},
                ],
                "steps": ["Cook chicken with soy sauce."],
            }
        ],
    }
    small_recipe = _make_recipe(
        created_at=inside,
        source_type="instagram",
        extraction_method="whisper",
        extracted=small_extracted,
    )
    apply_recipe_review(small_recipe, small_extracted)

    # Large recipe: 8 ingredients, 0 missing (including explicit "to taste" flexible quantity).
    large_extracted = {
        "title": "Large Website Recipe",
        "components": [
            {
                "name": "Main",
                "ingredients": [
                    {"name": "rice", "quantity": "2", "unit": "cups"},
                    {"name": "water", "quantity": "3", "unit": "cups"},
                    {"name": "garlic", "quantity": "4", "unit": "cloves"},
                    {"name": "onion", "quantity": "1", "unit": "medium"},
                    {"name": "ginger", "quantity": "1", "unit": "tbsp"},
                    {"name": "oil", "quantity": "2", "unit": "tbsp"},
                    {"name": "salt", "quantity": None, "unit": None, "notes": "to taste"},
                    {"name": "scallions", "quantity": None, "unit": None, "notes": "for garnish"},
                ],
                "steps": ["Combine and cook."],
            }
        ],
    }
    large_recipe = _make_recipe(
        created_at=inside,
        source_type="website",
        extraction_method="basic",
        extracted=large_extracted,
    )
    apply_recipe_review(large_recipe, large_extracted)

    # Sanity-check the underlying evidence classification: "to taste" / "for garnish" are not missing.
    assert small_recipe.extraction_evidence["assessment"]["ingredientCount"] == 2
    assert small_recipe.extraction_evidence["assessment"]["missingQuantityCount"] == 2
    assert large_recipe.extraction_evidence["assessment"]["ingredientCount"] == 8
    assert large_recipe.extraction_evidence["assessment"]["missingQuantityCount"] == 0

    # Also add an excluded recipe (absent evidence) to confirm it does not enter either total.
    excluded_recipe = _make_recipe(
        created_at=inside,
        source_type="youtube",
        extraction_evidence=None,
    )

    async with isolated_evidence_db() as db:
        db.add_all([small_recipe, large_recipe, excluded_recipe])
        await db.commit()

    app = _build_app(isolated_evidence_db, actor=_make_user(role="admin"))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        res = await client.get(
            "/api/admin/extraction-evidence/summary",
            params={"start": start.isoformat(), "end": end.isoformat()},
        )
        assert res.status_code == 200
        body = res.json()
        assert set(body.keys()) == EXPECTED_RESPONSE_KEYS
        assert body["eligible_recipe_count"] == 2
        assert body["excluded_recipe_count"] == 1
        assert body["ingredient_count"] == 10
        assert body["missing_quantity_count"] == 2
        # Weighted ingredient rate (2 / 10 = 0.2), NOT unweighted average of recipe rates (0.5).
        assert body["missing_quantity_rate"] == pytest.approx(0.2)
