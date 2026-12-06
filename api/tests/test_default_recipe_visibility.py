"""Account default visibility for new recipes: column, endpoints, create default, disclosure, migration 071."""

import importlib
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.auth import ClerkUser, get_current_user
from app.db import get_db
from app.models.identity import AppUser
from app.models.recipe import ExtractionJob, Recipe
from app.publishing import PUBLISHING_DISCLOSURE_VERSION, PublishingDisclosureRequired
from app.recipe_visibility import chosen_default_visibility, new_recipe_is_public
from app.routers import extract, recipes, users
from app.routers.extract import ExtractRequest
from app.routers.recipes import (
    CaptureRecipeCreate,
    ManualRecipeCreate,
    OCRRecipeCreate,
    _save_captured_recipe,
)
from app.routers.users import RecipeDefaultsUpdate, get_recipe_defaults, update_recipe_defaults

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
needs_database = pytest.mark.skipif(
    not TEST_DATABASE_URL, reason="TEST_DATABASE_URL is required for PostgreSQL integration tests",
)
migration = importlib.import_module("migrations.071_add_default_recipe_visibility")


@pytest.fixture
async def database():
    assert TEST_DATABASE_URL
    schema = f"default_visibility_{uuid4().hex}"
    admin = create_async_engine(TEST_DATABASE_URL)
    engine = create_async_engine(TEST_DATABASE_URL, connect_args={"server_settings": {"search_path": schema}})
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    try:
        async with engine.begin() as connection:
            await connection.run_sync(AppUser.__table__.create)
            await connection.run_sync(Recipe.__table__.create)
            await connection.run_sync(ExtractionJob.__table__.create)
            await connection.execute(text("CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text)"))
            await connection.execute(AppUser.__table__.insert(), [
                {"id": "agreed", "publishing_disclosure_version": PUBLISHING_DISCLOSURE_VERSION},
                {"id": "new_cook", "publishing_disclosure_version": 0},
            ])
        await migration.run_migration(configured=SimpleNamespace(environment="test"), migration_engine=engine)
        yield engine
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


def _user(owner):
    return ClerkUser(id=owner, clerk_user_id=f"clerk_{owner}", clerk_environment="test",
                     clerk_issuer="https://visibility.clerk.example.test")


def _capture(**overrides):
    return CaptureRecipeCreate(**{
        "source_type": "text",
        "extracted": {"title": "Rice", "components": [{"name": "Main", "ingredients": [
            {"name": "rice", "quantity": 1, "unit": "cup"},
        ], "steps": ["Cook the rice."]}]},
        **overrides,
    })


async def _set_default(engine, owner, visibility):
    async with engine.begin() as connection:
        await connection.execute(text("UPDATE app_users SET default_recipe_visibility = :v WHERE id = :id"),
                                 {"v": visibility, "id": owner})


async def _save(engine, capture, owner):
    async with AsyncSession(engine, expire_on_commit=False) as db:
        return await _save_captured_recipe(capture, db, _user(owner))


def test_create_requests_leave_visibility_unset_when_omitted():
    assert ExtractRequest(url="https://example.com/r").is_public is None
    assert ManualRecipeCreate(title="Rice", ingredients=[], steps=[]).is_public is None
    assert CaptureRecipeCreate(extracted={}).is_public is None
    # The legacy photo endpoint keeps the private default older clients were built for.
    assert OCRRecipeCreate(extracted={}).is_public is False


@pytest.mark.asyncio
async def test_an_explicit_request_wins_without_reading_the_account():
    class NoDatabase:
        info = {}

        async def scalar(self, *_):
            raise AssertionError("explicit visibility must not read the account")

    assert await new_recipe_is_public(NoDatabase(), "anyone", True) is True
    assert await new_recipe_is_public(NoDatabase(), "anyone", False) is False


@needs_database
@pytest.mark.asyncio
async def test_column_starts_unset_and_rejects_unknown_values(database):
    async with AsyncSession(database) as db:
        assert await chosen_default_visibility(db, "new_cook") is None
    with pytest.raises(Exception, match="ck_app_users_default_recipe_visibility"):
        await _set_default(database, "new_cook", "friends")


@needs_database
@pytest.mark.asyncio
@pytest.mark.parametrize("saved, expected", [(None, True), ("public", True), ("private", False)])
async def test_omitted_visibility_follows_the_account(database, saved, expected):
    await _set_default(database, "agreed", saved)
    async with AsyncSession(database) as db:
        assert await new_recipe_is_public(db, "agreed", None) is expected


@needs_database
@pytest.mark.asyncio
async def test_endpoints_read_and_save_the_account_default(database):
    async with AsyncSession(database, expire_on_commit=False) as db:
        unset = await get_recipe_defaults(db=db, user=_user("new_cook"))
        assert (unset.default_visibility, unset.chosen) == ("public", False)
        saved = await update_recipe_defaults(RecipeDefaultsUpdate(default_visibility="private"),
                                             db=db, user=_user("new_cook"))
        assert (saved.default_visibility, saved.chosen) == ("private", True)
    async with AsyncSession(database) as db:
        again = await get_recipe_defaults(db=db, user=_user("new_cook"))
        assert (again.default_visibility, again.chosen) == ("private", True)
        with pytest.raises(HTTPException) as error:
            await get_recipe_defaults(db=db, user=_user("ghost"))
        assert error.value.status_code == 404


@needs_database
@pytest.mark.asyncio
async def test_moving_a_phone_choice_never_overwrites_the_account(database):
    await _set_default(database, "new_cook", "public")
    async with AsyncSession(database, expire_on_commit=False) as db:
        kept = await update_recipe_defaults(
            RecipeDefaultsUpdate(default_visibility="private", only_if_unset=True), db=db, user=_user("new_cook"))
        assert (kept.default_visibility, kept.chosen) == ("public", True)
        moved = await update_recipe_defaults(
            RecipeDefaultsUpdate(default_visibility="private", only_if_unset=True), db=db, user=_user("agreed"))
        assert (moved.default_visibility, moved.chosen) == ("private", True)


@needs_database
@pytest.mark.asyncio
async def test_a_save_without_visibility_is_public_by_default(database):
    response = await _save(database, _capture(), "agreed")
    async with AsyncSession(database) as db:
        assert await db.scalar(select(Recipe.is_public).where(Recipe.id == response.id)) is True


@needs_database
@pytest.mark.asyncio
async def test_a_save_without_visibility_stays_private_for_someone_who_chose_private(database):
    await _set_default(database, "agreed", "private")
    response = await _save(database, _capture(), "agreed")
    async with AsyncSession(database) as db:
        assert await db.scalar(select(Recipe.is_public).where(Recipe.id == response.id)) is False


@needs_database
@pytest.mark.asyncio
async def test_a_default_public_save_without_the_agreement_is_refused_and_saves_nothing(database):
    with pytest.raises(PublishingDisclosureRequired) as error:
        await _save(database, _capture(), "new_cook")
    assert error.value.status_code == 409
    assert "publishing disclosure" in error.value.detail
    private = await _save(database, _capture(is_public=False), "new_cook")
    async with AsyncSession(database) as db:
        assert (await db.execute(select(Recipe.id, Recipe.is_public))).all() == [(private.id, False)]


@needs_database
@pytest.mark.asyncio
async def test_an_incomplete_source_stays_private_even_by_default(database):
    response = await _save(database, _capture(extracted={"title": "Just a title", "components": []}), "agreed")
    async with AsyncSession(database) as db:
        assert await db.scalar(select(Recipe.is_public).where(Recipe.id == response.id)) is False


@needs_database
@pytest.mark.asyncio
async def test_before_071_runs_everything_still_works(database):
    await migration.revert_migration(migration_engine=database)
    async with AsyncSession(database) as db:
        unset = await get_recipe_defaults(db=db, user=_user("agreed"))
        assert (unset.default_visibility, unset.chosen) == ("public", False)
        with pytest.raises(HTTPException) as error:
            await update_recipe_defaults(RecipeDefaultsUpdate(default_visibility="private"), db=db, user=_user("agreed"))
        assert error.value.status_code == 503
        # Loading and creating accounts never selects the missing column.
        assert (await db.get(AppUser, "agreed")).publishing_disclosure_version == PUBLISHING_DISCLOSURE_VERSION
        db.add(AppUser(id="later_cook"))
        await db.commit()
    response = await _save(database, _capture(), "agreed")
    assert response.is_public is True


@needs_database
@pytest.mark.asyncio
async def test_migration_applies_replays_reverts_and_reapplies(database, capsys):
    await migration.revert_migration(migration_engine=database)
    configured = SimpleNamespace(environment="test")

    await migration.run_migration(dry_run=True, configured=configured, migration_engine=database)
    assert "default_recipe_visibility missing" in capsys.readouterr().out

    for _ in range(2):
        await migration.run_migration(configured=configured, migration_engine=database)
    await _set_default(database, "agreed", "private")
    with pytest.raises(Exception, match="ck_app_users_default_recipe_visibility"):
        await _set_default(database, "new_cook", "everyone")
    async with database.connect() as connection:
        assert await connection.scalar(text("SELECT name FROM schema_migrations WHERE version = 71")) == migration.MIGRATION_NAME
        assert await connection.scalar(text("SELECT count(*) FROM app_users")) == 2

    await migration.revert_migration(migration_engine=database)
    async with database.connect() as connection:
        assert await connection.scalar(text("SELECT count(*) FROM schema_migrations WHERE version = 71")) == 0
        assert await connection.scalar(text("""
            SELECT count(*) FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'app_users' AND column_name = 'default_recipe_visibility'
        """)) == 0
        assert await connection.scalar(text("SELECT count(*) FROM app_users")) == 2

    await migration.run_migration(configured=configured, migration_engine=database)
    await migration.run_migration(dry_run=True, configured=configured, migration_engine=database)
    assert "present" in capsys.readouterr().out


@needs_database
@pytest.mark.asyncio
async def test_migration_requires_a_production_restore_point_and_stops_on_drift(database, monkeypatch):
    await migration.revert_migration(migration_engine=database)
    monkeypatch.delenv(migration.RESTORE_POINT_ENV, raising=False)
    with pytest.raises(RuntimeError, match=migration.RESTORE_POINT_ENV):
        await migration.run_migration(configured=SimpleNamespace(environment="production"), migration_engine=database)
    async with database.begin() as connection:
        await connection.execute(text("ALTER TABLE app_users ADD COLUMN default_recipe_visibility text NOT NULL DEFAULT 'x'"))
    with pytest.raises(RuntimeError, match="schema drift"):
        await migration.run_migration(configured=SimpleNamespace(environment="test"), migration_engine=database)


@pytest.fixture
def no_providers(monkeypatch):
    """Keep entry points off the network and AI providers; everything else, including the database, is real."""
    passthrough = AsyncMock(side_effect=lambda recipe, **_: recipe)
    monkeypatch.setattr(recipes, "enrich_nutrition", passthrough)
    monkeypatch.setattr(extract, "enrich_nutrition", passthrough)
    monkeypatch.setattr(extract.video_service, "normalize_url", AsyncMock(side_effect=lambda url: url))
    monkeypatch.setattr("app.services.video.VideoService.normalize_url", AsyncMock(side_effect=lambda url: url))
    monkeypatch.setattr(extract.video_service, "detect_platform", lambda _url: "web")
    monkeypatch.setattr(extract.job_worker, "wake", lambda: None)
    quota = AsyncMock()
    monkeypatch.setattr(extract, "consume_extraction_quota", quota)
    site = AsyncMock(return_value=SimpleNamespace(
        success=True, recipe=_capture().extracted | {"sourceUrl": "https://example.com/rice"}, raw_text="Rice",
        thumbnail_url=None, extraction_method="website-jsonld", extraction_quality="good",
    ))
    monkeypatch.setattr("app.services.website.website_service.extract", site)
    return SimpleNamespace(quota=quota, site=site)


async def _manual(engine, owner):
    async with AsyncSession(engine, expire_on_commit=False) as db:
        payload = {"title": "Rice", "ingredients": [{"name": "rice", "quantity": "1", "unit": "cup"}], "steps": ["Cook."]}
        return await recipes.create_manual_recipe(recipe_data=json.dumps(payload), image=None, db=db, user=_user(owner))


async def _extract(engine, owner, url):
    async with AsyncSession(engine, expire_on_commit=False) as db:
        return await extract.extract_recipe(ExtractRequest(url=url), db=db, user=_user(owner))


async def _start(engine, owner, url):
    async with AsyncSession(engine, expire_on_commit=False) as db:
        result = await extract.start_extraction_job(ExtractRequest(url=url), db=db, user=_user(owner))
        return await db.scalar(select(ExtractionJob.requested_is_public).where(ExtractionJob.id == result["job_id"]))


async def _visibility(engine, recipe_id):
    async with AsyncSession(engine) as db:
        return await db.scalar(select(Recipe.is_public).where(Recipe.id == recipe_id))


@needs_database
@pytest.mark.asyncio
@pytest.mark.parametrize("saved, expected", [(None, True), ("private", False)])
async def test_entry_points_without_visibility_take_the_account_default(database, no_providers, saved, expected):
    await _set_default(database, "agreed", saved)
    assert await _visibility(database, (await _manual(database, "agreed")).id) is expected
    assert await _visibility(database, (await _extract(database, "agreed", "https://example.com/rice")).id) is expected
    assert await _start(database, "agreed", "https://example.com/beans") is expected


@needs_database
@pytest.mark.asyncio
async def test_entry_points_refuse_a_default_public_save_without_the_agreement(database, no_providers):
    for attempt in (
        _manual(database, "new_cook"),
        _extract(database, "new_cook", "https://example.com/rice"),
        _start(database, "new_cook", "https://example.com/beans"),
    ):
        with pytest.raises(PublishingDisclosureRequired):
            await attempt
    # The sync import is refused before it spends quota or reads the site.
    no_providers.quota.assert_not_awaited()
    no_providers.site.assert_not_awaited()
    async with AsyncSession(database) as db:
        assert (await db.execute(select(Recipe.id))).all() == []
        assert (await db.execute(select(ExtractionJob.id))).all() == []


@needs_database
@pytest.mark.asyncio
async def test_a_quick_check_never_reads_the_account_default(database, no_providers, monkeypatch):
    monkeypatch.setattr(extract, "new_recipe_is_public", AsyncMock(side_effect=AssertionError("resolved visibility")))
    async with AsyncSession(database) as db:
        with pytest.raises(HTTPException) as error:
            await extract.extract_recipe(
                ExtractRequest(url="https://example.com/rice", quick_check=True), db=db, user=_user("new_cook"))
    assert error.value.status_code == 404


def _http(authenticated):
    app = FastAPI()
    app.include_router(users.router)
    app.dependency_overrides[get_db] = lambda: AsyncMock()
    if authenticated:
        app.dependency_overrides[get_current_user] = lambda: _user("agreed")
    return TestClient(app)


@pytest.mark.parametrize("method", ["GET", "PUT"])
def test_recipe_defaults_require_sign_in(method):
    with _http(authenticated=False) as client:
        response = client.request(method, "/api/users/me/recipe-defaults", json={"default_visibility": "private"})
    assert response.status_code == 401


@pytest.mark.parametrize("body", [
    {}, {"default_visibility": "friends"}, {"default_visibility": "private", "only_if_unset": "maybe"},
])
def test_recipe_defaults_reject_an_unknown_choice(body):
    with _http(authenticated=True) as client:
        response = client.put("/api/users/me/recipe-defaults", json=body)
    assert response.status_code == 422
