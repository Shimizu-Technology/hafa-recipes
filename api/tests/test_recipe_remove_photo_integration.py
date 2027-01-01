"""Taking a recipe's saved photo away, replacing it, and phones that don't know how, against disposable PostgreSQL."""

import io
import json
import os
from datetime import date

import pytest
from fastapi import UploadFile
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.datastructures import Headers

from app.auth import ClerkUser
from app.db.database import Base
from app.models.identity import AppUser
from app.models.meal_plan import MealPlanEntry
from app.models.recipe import Recipe, RecipeVersion
from app.routers import recipes as recipes_router
from app.routers.meal_plans import get_week_plan
from app.routers.recipes import (
    RecipeEdit,
    edit_recipe,
    edit_recipe_with_image,
    get_recipe,
    restore_original_recipe,
    restore_recipe_version,
)
from app.services.storage import storage_service
from tests.database_safety import require_disposable_test_database

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")

PHOTO = "https://images.example.test/rice.jpg"
NEW_PHOTO = "https://images.example.test/rice-again.jpg"
OWNER = ClerkUser(id="photo_owner", clerk_user_id="clerk_photo_owner", clerk_issuer="https://clerk.example.test", clerk_environment="test")
# What a phone sends for a recipe nobody typed in.
SAME = {"title": "Rice", "servings": 4, "ingredients": [{"name": "rice", "quantity": "1", "unit": "cup"}], "steps": ["Cook"]}


@pytest.fixture
async def database():
    require_disposable_test_database(TEST_DATABASE_URL)
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as connection:
        await connection.execute(text("DROP SCHEMA public CASCADE"))
        await connection.execute(text("CREATE SCHEMA public"))
        await connection.run_sync(Base.metadata.create_all)
    try:
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        async with engine.begin() as connection:
            await connection.execute(text("DROP SCHEMA public CASCADE"))
            await connection.execute(text("CREATE SCHEMA public"))
        await engine.dispose()


@pytest.fixture(autouse=True)
def storage(monkeypatch):
    """Nothing here may delete a stored file: Version history and other people's copies can point at it."""
    def refuse(*_args, **_kwargs):
        raise AssertionError("A stored photo was deleted")

    for name in ("delete_thumbnail", "delete_prefix", "_delete_objects_confirmed"):
        monkeypatch.setattr(storage_service, name, refuse)

    async def upload(*_args, **_kwargs):
        return NEW_PHOTO

    monkeypatch.setattr(storage_service, "upload_thumbnail_from_bytes", upload)


async def add_recipe(database, **fields):
    extracted = {
        "title": "Rice", "sourceUrl": "https://example.test/rice", "servings": 4,
        "components": [{"name": "Main", "ingredients": SAME["ingredients"], "steps": ["Cook"]}],
        "ingredients": SAME["ingredients"], "steps": ["Cook"], "media": {"thumbnail": PHOTO},
    }
    async with database() as db:
        if not await db.get(AppUser, OWNER.id):
            db.add(AppUser(id=OWNER.id))
            await db.flush()
        recipe = Recipe(**{
            "source_url": "https://example.test/rice", "source_type": "website", "extraction_method": "website",
            "extracted": extracted, "user_id": OWNER.id, "is_public": False, "thumbnail_url": PHOTO, **fields,
        })
        db.add(recipe)
        await db.commit()
        return recipe.id


async def reopened(database, recipe_id):
    """What a fresh session reads back, and what is stored."""
    async with database() as db:
        response = await get_recipe(recipe_id, db, OWNER)
        stored = await db.get(Recipe, recipe_id)
        return response, stored


@pytest.mark.parametrize("multipart", [False, True])
async def test_a_removed_photo_is_gone_when_the_recipe_is_opened_again(database, multipart):
    recipe_id = await add_recipe(database)
    other_id = await add_recipe(database, source_url="https://example.test/same-photo")
    async with database() as db:
        if multipart:
            saved = await edit_recipe_with_image(recipe_id, json.dumps({**SAME, "remove_photo": True}), None, db, OWNER)
        else:
            saved = await edit_recipe(recipe_id, RecipeEdit(**SAME, remove_photo=True), db, OWNER)
    assert saved.thumbnail_url is None

    response, stored = await reopened(database, recipe_id)
    assert response.thumbnail_url is None and stored.thumbnail_url is None
    assert stored.extracted["media"]["thumbnail"] is None
    assert stored.extracted["title"] == "Rice"

    # Version history keeps the photo it had, and another recipe with the same file keeps its own.
    async with database() as db:
        version = (await db.execute(select(RecipeVersion).where(RecipeVersion.recipe_id == recipe_id))).scalar_one()
        assert version.thumbnail_url == PHOTO
        assert "Removed photo" in version.change_summary
    _, other = await reopened(database, other_id)
    assert other.thumbnail_url == PHOTO

    # The next save, and putting the words back as they were first imported, don't bring it back.
    async with database() as db:
        await edit_recipe(recipe_id, RecipeEdit(**{**SAME, "title": "Plain rice"}), db, OWNER)
    response, stored = await reopened(database, recipe_id)
    assert response.extracted.title == "Plain rice"
    assert stored.thumbnail_url is None and stored.extracted["media"]["thumbnail"] is None
    async with database() as db:
        await restore_original_recipe(recipe_id, db, OWNER)
    response, stored = await reopened(database, recipe_id)
    assert response.extracted.title == "Rice"
    assert stored.thumbnail_url is None and stored.extracted["media"]["thumbnail"] is None


@pytest.mark.parametrize("first_removed", [False, True])
async def test_a_photo_can_still_be_replaced(database, monkeypatch, first_removed):
    recipe_id = await add_recipe(database)
    if first_removed:
        async with database() as db:
            await edit_recipe(recipe_id, RecipeEdit(**SAME, remove_photo=True), db, OWNER)
    monkeypatch.setattr(recipes_router, "validate_image_bytes", lambda data, **_kwargs: type("Image", (), {"data": data, "content_type": "image/jpeg"}))
    image = UploadFile(io.BytesIO(b"photo"), filename="rice.jpg", headers=Headers({"content-type": "image/jpeg"}))
    async with database() as db:
        # A new photo wins, even if something asks for both.
        await edit_recipe_with_image(recipe_id, json.dumps({**SAME, "remove_photo": True}), image, db, OWNER)
    response, stored = await reopened(database, recipe_id)
    assert stored.thumbnail_url == NEW_PHOTO and response.thumbnail_url is not None
    assert stored.extracted["media"]["thumbnail"] == NEW_PHOTO


@pytest.mark.parametrize("multipart", [False, True])
async def test_phones_that_do_not_ask_keep_the_photo(database, multipart):
    recipe_id = await add_recipe(database)
    async with database() as db:
        if multipart:
            await edit_recipe_with_image(recipe_id, json.dumps(SAME), None, db, OWNER)
        else:
            await edit_recipe(recipe_id, RecipeEdit(**SAME), db, OWNER)
    response, stored = await reopened(database, recipe_id)
    assert stored.thumbnail_url == PHOTO and response.thumbnail_url is not None
    assert stored.extracted["media"]["thumbnail"] == PHOTO


@pytest.mark.parametrize("owned", [True, False])
async def test_restoring_the_version_that_had_the_photo_brings_it_back(database, monkeypatch, owned):
    # Only a photo we keep ourselves: a link to someone else's picture may be long dead.
    monkeypatch.setattr(storage_service, "thumbnail_origin", lambda _url: "app_owned" if owned else "external")
    recipe_id = await add_recipe(database)
    async with database() as db:
        await edit_recipe(recipe_id, RecipeEdit(**SAME, remove_photo=True), db, OWNER)
        version = (await db.execute(select(RecipeVersion).where(RecipeVersion.recipe_id == recipe_id))).scalar_one()
        await restore_recipe_version(recipe_id, version.id, db, OWNER)
    response, stored = await reopened(database, recipe_id)
    assert stored.thumbnail_url == (PHOTO if owned else None)
    assert stored.extracted["media"]["thumbnail"] == stored.thumbnail_url
    assert (response.thumbnail_url is not None) is owned


async def test_restoring_an_older_version_keeps_the_photo_the_recipe_has_now(database, monkeypatch):
    monkeypatch.setattr(storage_service, "thumbnail_origin", lambda _url: "app_owned")
    recipe_id = await add_recipe(database)
    async with database() as db:
        await edit_recipe(recipe_id, RecipeEdit(**SAME), db, OWNER)
        version = (await db.execute(select(RecipeVersion).where(RecipeVersion.recipe_id == recipe_id))).scalar_one()
        recipe = await db.get(Recipe, recipe_id)
        recipe.thumbnail_url = NEW_PHOTO
        await db.commit()
        await restore_recipe_version(recipe_id, version.id, db, OWNER)
    _, stored = await reopened(database, recipe_id)
    assert stored.thumbnail_url == NEW_PHOTO


async def test_the_meal_plan_shows_the_photo_the_recipe_has_now(database):
    recipe_id, day = await add_recipe(database), date(2027, 1, 6)
    async with database() as db:
        db.add(MealPlanEntry(user_id=OWNER.id, date=day, meal_type="dinner", recipe_id=recipe_id, recipe_title="Rice", recipe_thumbnail=PHOTO))
        await db.commit()

    async def planned():
        async with database() as db:
            week = await get_week_plan(day, db, OWNER)
        return next(entry for one in week.days for entry in one.dinner).recipe_thumbnail

    assert await planned() == PHOTO
    async with database() as db:
        await edit_recipe(recipe_id, RecipeEdit(**SAME, remove_photo=True), db, OWNER)
    assert await planned() is None


async def test_a_new_photo_that_cannot_be_stored_never_costs_the_old_one(database, monkeypatch):
    async def fail(*_args, **_kwargs):
        return None

    monkeypatch.setattr(storage_service, "upload_thumbnail_from_bytes", fail)
    monkeypatch.setattr(recipes_router, "validate_image_bytes", lambda data, **_kwargs: type("Image", (), {"data": data, "content_type": "image/jpeg"}))
    recipe_id = await add_recipe(database)
    image = UploadFile(io.BytesIO(b"photo"), filename="rice.jpg", headers=Headers({"content-type": "image/jpeg"}))
    async with database() as db:
        await edit_recipe_with_image(recipe_id, json.dumps({**SAME, "remove_photo": True}), image, db, OWNER)
        version = (await db.execute(select(RecipeVersion).where(RecipeVersion.recipe_id == recipe_id))).scalar_one()
        assert "Removed photo" not in version.change_summary
    _, stored = await reopened(database, recipe_id)
    assert stored.thumbnail_url == PHOTO and stored.extracted["media"]["thumbnail"] == PHOTO


async def test_history_says_the_photo_went_even_when_only_the_row_had_it(database):
    recipe_id = await add_recipe(database, extracted={"title": "Rice", "servings": 4, "ingredients": SAME["ingredients"], "steps": ["Cook"], "media": {"thumbnail": None}})
    async with database() as db:
        await edit_recipe(recipe_id, RecipeEdit(**SAME, remove_photo=True), db, OWNER)
        version = (await db.execute(select(RecipeVersion).where(RecipeVersion.recipe_id == recipe_id))).scalar_one()
        assert "Removed photo" in version.change_summary
