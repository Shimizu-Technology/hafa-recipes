"""Exercise recipe saves, refreshes, and paid-call admission against local PostgreSQL."""

import asyncio
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import db as app_db
from app.auth import ClerkUser, get_current_user, get_optional_user
from app.db.database import Base
from app.models.ai import AIInvocation
from app.models.identity import AppUser
from app.models.recipe import ExtractionJob, Recipe, RecipeCorrectionEvent, RecipeVersion
from app.models.recipe_cost import RecipeIngredientCost
from app.routers.recipes import router
from app.services import recipe_costs

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not TEST_DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
OWNER = ClerkUser(
    id="cost_owner", clerk_user_id="cost_clerk", clerk_environment="test",
    clerk_issuer="https://clerk.example.test",
)


def payload(*ingredients, title="Rice"):
    return {"title": title, "ingredients": ingredients, "steps": ["Cook"]}


async def create(client, *ingredients):
    response = await client.post("/api/recipes/manual", data={"recipe_data": json.dumps(payload(*ingredients))})
    assert response.status_code == 200, response.text
    return response.json()


async def detail(client, recipe_id):
    response = await client.get(f"/api/recipes/{recipe_id}")
    assert response.status_code == 200, response.text
    return response.json()


def completion(cents):
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps({"cents": cents})))])


@pytest.fixture
async def costs_api(monkeypatch):
    engine = create_async_engine(TEST_DATABASE_URL)
    async with engine.begin() as connection:
        await connection.execute(text("DROP SCHEMA public CASCADE"))
        await connection.execute(text("CREATE SCHEMA public"))
        await connection.run_sync(Base.metadata.create_all, tables=[
            row.__table__ for row in (
                AppUser, Recipe, RecipeVersion, RecipeCorrectionEvent, ExtractionJob, AIInvocation, RecipeIngredientCost,
            )
        ])
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions.begin() as db:
        db.add(AppUser(id=OWNER.id))

    async def database():
        async with sessions() as db:
            yield db

    async def price(**kwargs):
        ingredients = json.loads(kwargs["messages"][-1]["content"])["ingredients"]
        return completion([100 * int(item["quantity"] or "1") for item in ingredients])

    paid = AsyncMock(side_effect=price)
    sdk = AsyncMock()
    sdk.__aenter__.return_value = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=paid)))
    monkeypatch.setattr(recipe_costs, "AsyncOpenAI", lambda **_: sdk)
    monkeypatch.setattr(recipe_costs, "_enabled", lambda: True)
    monkeypatch.setattr(recipe_costs, "AsyncSessionLocal", sessions)
    monkeypatch.setattr(app_db, "AsyncSessionLocal", sessions)
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides.update({app_db.get_db: database, get_current_user: lambda: OWNER, get_optional_user: lambda: OWNER})
    body_sent = asyncio.Event()

    async def observe_app(scope, receive, send):
        async def observe_send(message):
            await send(message)
            if scope["method"] == "POST" and message["type"] == "http.response.body":
                body_sent.set()
        await app(scope, receive, observe_send)

    try:
        async with AsyncClient(transport=ASGITransport(app=observe_app), base_url="http://test") as client:
            yield client, paid, body_sent, sessions
    finally:
        await engine.dispose()


async def test_manual_create_sends_response_before_estimating_and_persists_costs(costs_api):
    client, paid, body_sent, sessions = costs_api
    entered, finish = asyncio.Event(), asyncio.Event()

    async def provider(**_):
        entered.set()
        await finish.wait()
        return completion([125, 300, 20, 5, 50])

    paid.side_effect = provider
    task = asyncio.create_task(create(client, *[{"name": name} for name in ("rice", "beans", "oil", "salt", "onion")]))
    try:
        await asyncio.wait_for(entered.wait(), timeout=5)
        assert body_sent.is_set()
    finally:
        finish.set()
        saved = await task

    assert saved["cost_estimate_pending_until"] and saved["extracted"]["totalEstimatedCost"] is None
    reloaded = await detail(client, saved["id"])
    assert reloaded["cost_estimate_pending_until"] is None
    assert reloaded["extracted"]["totalEstimatedCost"] == 5
    assert reloaded["extracted"]["costLocation"] == "Guam"
    assert reloaded["extracted"]["ingredients"] == reloaded["extracted"]["components"][0]["ingredients"]
    assert [item["estimatedCost"] for item in reloaded["extracted"]["ingredients"]] == [1.25, 3, .2, .05, .5]
    assert saved["content_revision"] == reloaded["content_revision"]
    async with sessions() as db:
        assert (await db.scalar(select(AIInvocation))).status == "success"


@pytest.mark.parametrize("multipart", [False, True])
async def test_edit_reuses_unchanged_ingredients_and_recomputes_cost(costs_api, multipart):
    client, paid, _, _ = costs_api
    rice, beans = {"name": "rice", "quantity": "1"}, {"name": "beans", "quantity": "1"}
    saved = await create(client, rice, beans)
    path = f"/api/recipes/{saved['id']}"

    async def edit(data):
        if multipart:
            return await client.post(f"{path}/edit", data={"recipe_data": json.dumps(data)})
        return await client.patch(path, json=data)

    unchanged = await edit(payload(beans, rice, title="Dinner"))
    assert unchanged.status_code == 200 and unchanged.json()["extracted"]["totalEstimatedCost"] == 2
    assert paid.await_count == 1

    change = payload(beans, {**rice, "quantity": "3", "estimatedCost": 1}, {"name": "oil"})
    changed = await edit(change)
    assert changed.status_code == 200 and changed.json()["extracted"]["totalEstimatedCost"] is None
    requested = json.loads(paid.await_args.kwargs["messages"][-1]["content"])["ingredients"]
    assert [item["name"] for item in requested] == ["rice", "oil"]
    assert (await detail(client, saved["id"]))["extracted"]["totalEstimatedCost"] == 5
    assert (await edit(change)).json()["extracted"]["totalEstimatedCost"] == 5
    assert (await edit(payload(beans))).json()["extracted"]["totalEstimatedCost"] == 1
    assert paid.await_count == 2


async def test_concurrent_retried_create_pays_once(costs_api):
    client, paid, _, _ = costs_api
    ingredient = {"name": "rice", "quantity": "3"}
    first, second = await asyncio.gather(create(client, ingredient), create(client, ingredient))
    assert paid.await_count == 1
    for saved in (first, second):
        assert (await detail(client, saved["id"]))["extracted"]["totalEstimatedCost"] == 3


async def test_late_estimate_cannot_overwrite_a_newer_edit(costs_api):
    client, paid, _, sessions = costs_api
    entered, finish = asyncio.Event(), asyncio.Event()
    price = paid.side_effect

    async def delayed_price(**kwargs):
        entered.set()
        await finish.wait()
        return await price(**kwargs)

    paid.side_effect = delayed_price
    task = asyncio.create_task(create(client, {"name": "rice"}))
    try:
        await asyncio.wait_for(entered.wait(), timeout=5)
        async with sessions() as db:
            recipe_id = await db.scalar(select(Recipe.id))
        paid.side_effect = price
        edit = await client.patch(f"/api/recipes/{recipe_id}", json=payload({"name": "beans", "quantity": "3"}))
        assert edit.status_code == 200
    finally:
        finish.set()
        await task
    assert (await detail(client, recipe_id))["extracted"]["totalEstimatedCost"] == 3


async def test_daily_cap_keeps_saves_and_cached_prices_available(costs_api, monkeypatch):
    client, paid, _, _ = costs_api
    monkeypatch.setattr(recipe_costs, "DAILY_LIMIT", 1)
    first, second = await asyncio.gather(create(client, {"name": "rice"}), create(client, {"name": "beans"}))
    assert paid.await_count == 1
    results = [await detail(client, saved["id"]) for saved in (first, second)]
    assert all(saved["cost_estimate_pending_until"] is None for saved in results)
    assert {saved["extracted"]["totalEstimatedCost"] for saved in results} == {None, 1}
    ingredient = next(saved["extracted"]["ingredients"][0] for saved in results if saved["extracted"]["totalEstimatedCost"])
    repeat = await create(client, ingredient)
    assert (await detail(client, repeat["id"]))["extracted"]["totalEstimatedCost"] == 1
    assert paid.await_count == 1


async def test_provider_failure_leaves_cost_empty_and_records_attempt(costs_api):
    client, paid, _, sessions = costs_api
    paid.side_effect = RuntimeError("provider unavailable")
    saved = await create(client, {"name": "rice"})
    reloaded = await detail(client, saved["id"])
    assert reloaded["cost_estimate_pending_until"] is None
    assert reloaded["extracted"]["totalEstimatedCost"] is None
    assert reloaded["extracted"]["ingredients"][0]["estimatedCost"] is None
    async with sessions() as db:
        assert (await db.scalar(select(AIInvocation))).status == "provider_error"


async def test_save_works_before_cost_cache_migration(costs_api):
    client, paid, _, sessions = costs_api
    async with sessions.begin() as db:
        await db.execute(text("DROP TABLE recipe_ingredient_costs"))
    saved = await create(client, {"name": "rice"})
    reloaded = await detail(client, saved["id"])
    assert reloaded["cost_estimate_pending_until"] is None
    assert reloaded["extracted"]["totalEstimatedCost"] is None
    paid.assert_not_awaited()
