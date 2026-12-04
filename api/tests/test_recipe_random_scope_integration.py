"""PostgreSQL integration tests for /api/recipes/discover/random scope=library."""

import os
from datetime import datetime, timezone

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth import ClerkUser, get_optional_user
from app.db import get_db
from app.db.database import Base
from app.models.identity import AppUser
from app.models.moderation import UserBlock
from app.models.recipe import Recipe, SavedRecipe
from app.routers.recipes import router
from tests.database_safety import require_disposable_test_database

DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


@pytest.fixture
async def random_database():
    require_disposable_test_database(DATABASE_URL)
    engine = create_async_engine(DATABASE_URL)
    async with engine.begin() as db:
        await db.execute(text("DROP SCHEMA public CASCADE"))
        await db.execute(text("CREATE SCHEMA public"))
        await db.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        yield sessions
    finally:
        async with engine.begin() as db:
            await db.execute(text("DROP SCHEMA public CASCADE"))
            await db.execute(text("CREATE SCHEMA public"))
        await engine.dispose()


def _make_extracted(title: str, meal_types: list[str]) -> dict:
    return {
        "title": title,
        "servings": 2,
        "times": {"total": "20 minutes"},
        "tags": list(meal_types),
        "mealTypes": list(meal_types),
        "components": [
            {
                "name": "Main",
                "ingredients": [{"name": "salt", "quantity": "1", "unit": "tsp"}],
                "steps": ["Cook it."],
            }
        ],
    }


def _make_app(sessions, user: ClerkUser | None) -> FastAPI:
    app = FastAPI()
    app.include_router(router)

    async def override_db():
        async with sessions() as db:
            yield db

    async def override_optional_user():
        return user

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_optional_user] = override_optional_user
    return app


def _clerk_user(user_id: str) -> ClerkUser:
    return ClerkUser(
        id=user_id,
        clerk_user_id=f"clerk_{user_id}",
        clerk_issuer="https://test.invalid",
        clerk_environment="test",
    )


async def _seed_recipes(sessions) -> dict[str, str]:
    async with sessions.begin() as db:
        db.add_all([
            AppUser(id="alice"),
            AppUser(id="bob"),
            AppUser(id="charlie"),
            AppUser(id="blocked_chef"),
        ])
        await db.flush()

        now = datetime(2026, 6, 1, tzinfo=timezone.utc)
        alice_private_breakfast = Recipe(
            user_id="alice",
            source_url="manual://alice-private-breakfast",
            source_type="manual",
            extraction_method="manual",
            extracted=_make_extracted("Alice Private Breakfast", ["breakfast"]),
            is_public=False,
            created_at=now,
        )
        bob_public_saved_dinner = Recipe(
            user_id="bob",
            source_url="manual://bob-public-dinner",
            source_type="youtube",
            extraction_method="manual",
            extracted=_make_extracted("Bob Public Saved Dinner", ["dinner"]),
            is_public=True,
            created_at=now,
        )
        bob_public_unsaved_breakfast = Recipe(
            user_id="bob",
            source_url="manual://bob-public-breakfast",
            source_type="tiktok",
            extraction_method="manual",
            extracted=_make_extracted("Bob Public Unsaved Breakfast", ["breakfast"]),
            is_public=True,
            created_at=now,
        )
        bob_public_unsaved_dessert = Recipe(
            user_id="bob",
            source_url="manual://bob-public-dessert",
            source_type="manual",
            extraction_method="manual",
            extracted=_make_extracted("Bob Public Unsaved Dessert", ["dessert"]),
            is_public=True,
            created_at=now,
        )
        bob_private_dinner = Recipe(
            user_id="bob",
            source_url="manual://bob-private-dinner",
            source_type="manual",
            extraction_method="manual",
            extracted=_make_extracted("Bob Private Dinner", ["dinner"]),
            is_public=False,
            created_at=now,
        )
        bob_unpublished_saved = Recipe(
            user_id="bob",
            source_url="manual://bob-unpublished-saved",
            source_type="manual",
            extraction_method="manual",
            extracted=_make_extracted("Bob Unpublished Saved", ["dinner"]),
            is_public=False,
            created_at=now,
        )
        bob_moderated_saved = Recipe(
            user_id="bob",
            source_url="manual://bob-moderated-saved",
            source_type="manual",
            extraction_method="manual",
            extracted=_make_extracted("Bob Moderated Saved", ["dinner"]),
            is_public=True,
            moderation_status="hidden",
            created_at=now,
        )
        blocked_public_saved = Recipe(
            user_id="blocked_chef",
            source_url="manual://blocked-public-saved",
            source_type="manual",
            extraction_method="manual",
            extracted=_make_extracted("Blocked Chef Saved", ["dinner"]),
            is_public=True,
            created_at=now,
        )

        db.add_all([
            alice_private_breakfast,
            bob_public_saved_dinner,
            bob_public_unsaved_breakfast,
            bob_public_unsaved_dessert,
            bob_private_dinner,
            bob_unpublished_saved,
            bob_moderated_saved,
            blocked_public_saved,
        ])
        await db.flush()

        db.add_all([
            SavedRecipe(user_id="alice", recipe_id=bob_public_saved_dinner.id),
            SavedRecipe(user_id="alice", recipe_id=bob_unpublished_saved.id),
            SavedRecipe(user_id="alice", recipe_id=bob_moderated_saved.id),
            SavedRecipe(user_id="alice", recipe_id=blocked_public_saved.id),
            UserBlock(blocker_user_id="alice", blocked_user_id="blocked_chef"),
        ])

        return {
            "alice_private_breakfast": str(alice_private_breakfast.id),
            "bob_public_saved_dinner": str(bob_public_saved_dinner.id),
            "bob_public_unsaved_breakfast": str(bob_public_unsaved_breakfast.id),
            "bob_public_unsaved_dessert": str(bob_public_unsaved_dessert.id),
            "bob_private_dinner": str(bob_private_dinner.id),
            "bob_unpublished_saved": str(bob_unpublished_saved.id),
            "bob_moderated_saved": str(bob_moderated_saved.id),
            "blocked_public_saved": str(blocked_public_saved.id),
        }


async def test_unauthenticated_scope_library_rejected_and_default_public_unchanged(random_database):
    ids = await _seed_recipes(random_database)
    app = _make_app(random_database, user=None)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        denied = await client.get("/api/recipes/discover/random?scope=library")
        assert denied.status_code == 401

        invalid = await client.get("/api/recipes/discover/random?scope=everyone")
        assert invalid.status_code == 422

        public_allowed = {
            ids["bob_public_saved_dinner"],
            ids["bob_public_unsaved_breakfast"],
            ids["bob_public_unsaved_dessert"],
            ids["blocked_public_saved"],
        }
        for _ in range(15):
            default_res = await client.get("/api/recipes/discover/random")
            assert default_res.status_code == 200
            assert default_res.json()["id"] in public_allowed


async def test_scope_library_returns_own_and_visible_saved_only_without_private_leak(random_database):
    ids = await _seed_recipes(random_database)
    alice_app = _make_app(random_database, user=_clerk_user("alice"))

    allowed_for_alice = {
        ids["alice_private_breakfast"],
        ids["bob_public_saved_dinner"],
    }
    seen_ids = set()

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=alice_app), base_url="http://testserver"
    ) as client:
        for _ in range(30):
            res = await client.get("/api/recipes/discover/random?scope=library")
            assert res.status_code == 200
            payload = res.json()
            assert payload["id"] in allowed_for_alice
            seen_ids.add(payload["id"])
            if payload["id"] == ids["alice_private_breakfast"]:
                assert payload["is_owner"] is True
                assert payload["is_saved"] is False
            else:
                assert payload["is_owner"] is False
                assert payload["is_saved"] is True

        # Default (no scope) stays public-only for signed-in users too.
        public_for_alice = {
            ids["bob_public_saved_dinner"],
            ids["bob_public_unsaved_breakfast"],
            ids["bob_public_unsaved_dessert"],
        }
        for _ in range(20):
            res = await client.get("/api/recipes/discover/random")
            assert res.status_code == 200
            assert res.json()["id"] in public_for_alice

    assert seen_ids <= allowed_for_alice


async def test_scope_library_no_private_leak_for_user_with_empty_library(random_database):
    await _seed_recipes(random_database)
    charlie_app = _make_app(random_database, user=_clerk_user("charlie"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=charlie_app), base_url="http://testserver"
    ) as client:
        res = await client.get("/api/recipes/discover/random?scope=library")
        assert res.status_code == 404

        # Public default still works for charlie.
        public_res = await client.get("/api/recipes/discover/random")
        assert public_res.status_code == 200


async def test_scope_library_with_meal_type_filter(random_database):
    ids = await _seed_recipes(random_database)
    alice_app = _make_app(random_database, user=_clerk_user("alice"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=alice_app), base_url="http://testserver"
    ) as client:
        # Breakfast in alice's library -> only her own private breakfast, never bob's unsaved public breakfast.
        for _ in range(5):
            res = await client.get("/api/recipes/discover/random?scope=library&meal_type=breakfast")
            assert res.status_code == 200
            assert res.json()["id"] == ids["alice_private_breakfast"]

        # Dinner in alice's library -> only bob's visible saved dinner, never bob's private/unpublished/moderated/blocked dinners.
        for _ in range(5):
            res = await client.get("/api/recipes/discover/random?scope=library&meal_type=dinner")
            assert res.status_code == 200
            assert res.json()["id"] == ids["bob_public_saved_dinner"]
            assert res.json()["is_saved"] is True

        # Dessert is public for bob, but not in alice's library -> 404.
        res = await client.get("/api/recipes/discover/random?scope=library&meal_type=dessert")
        assert res.status_code == 404

        # Default scope with meal_type=breakfast -> only bob's public breakfast, never alice's private breakfast.
        for _ in range(5):
            res = await client.get("/api/recipes/discover/random?meal_type=breakfast")
            assert res.status_code == 200
            assert res.json()["id"] == ids["bob_public_unsaved_breakfast"]
