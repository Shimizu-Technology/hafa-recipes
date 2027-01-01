"""PostgreSQL regressions: expansion ordering, household authority and revisions."""

import asyncio
import os
from datetime import date, datetime, timedelta, timezone
from importlib import import_module
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import grocery_measure
from app.auth import ClerkUser, get_current_user
from app.db import get_db
from app.db.database import Base
from app.models.grocery import GroceryCheckoff, GroceryItem, GroceryList, GroceryListMember
from app.models.identity import AppUser
from app.models.meal_plan import MealPlanEntry
from app.models.recipe import Recipe
from app.routers import admin, grocery, pantry
from app.routers import meal_plans as plans
from tests.database_safety import require_disposable_test_database

DAY = date(2026, 10, 26)


def user(id="cook"):
    return ClerkUser(
        id=id,
        clerk_user_id=f"clerk_{id}",
        clerk_issuer="https://development.clerk.test",
        clerk_environment="development",
        first_name=id,
    )


@pytest.fixture
async def isolated_plan_db():
    url = os.environ["TEST_DATABASE_URL"]
    require_disposable_test_database(url)
    expected_db = urlsplit(url).path.lstrip("/")
    assert "test" in expected_db
    url = url.replace("postgresql://", "postgresql+asyncpg://")
    admin = create_async_engine(url)
    schema = f"r10_rollout_{uuid4().hex}"
    async with admin.begin() as db:
        assert await db.scalar(text("select current_database()")) == expected_db
        await db.execute(text(f"CREATE SCHEMA {schema}"))
    engine = create_async_engine(url, connect_args={"server_settings": {"search_path": schema}})
    try:
        async with engine.begin() as db:
            assert await db.scalar(text("select current_database()")) == expected_db
            await db.run_sync(Base.metadata.create_all)
        yield engine, async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with admin.begin() as db:
            await db.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        await admin.dispose()


async def seed(sessions):
    async with sessions() as db:
        db.add_all([AppUser(id="cook"), AppUser(id="housemate")])
        recipe = Recipe(
            user_id="cook",
            source_url="manual:test",
            source_type="manual",
            is_public=True,
            extracted={
                "title": "Rice",
                "servings": 4,
                "components": [
                    {
                        "ingredients": [{"name": "Rice", "quantity": "2", "unit": "cup"}],
                        "steps": ["Cook"],
                    }
                ],
            },
        )
        grocery = GroceryList(name="Household A")
        other = GroceryList(name="Household B")
        db.add_all([recipe, grocery, other])
        await db.flush()
        db.add_all(
            [
                GroceryListMember(list_id=grocery.id, user_id="cook"),
                GroceryListMember(list_id=grocery.id, user_id="housemate"),
            ]
        )
        await db.commit()
        return recipe.id, grocery.id, other.id


@pytest.mark.asyncio
@pytest.mark.parametrize("expanded", [False, True])
async def test_old_26_client_requests_parse_all_changed_responses_before_and_after_053(
    isolated_plan_db, expanded
):
    engine, sessions = isolated_plan_db
    recipe, _, _ = await seed(sessions)
    if not expanded:
        async with engine.begin() as db:
            await db.execute(text("ALTER TABLE meal_plan_entries DROP COLUMN planned_servings"))
    app = FastAPI()
    app.include_router(plans.router)

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_current_user] = user
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        created = await client.post(
            "/api/meal-plans/",
            json={
                "date": str(DAY),
                "meal_type": "dinner",
                "recipe_id": str(recipe),
                "recipe_title": "Rice",
                "servings": "8",
            },
        )
        assert created.status_code == 200, created.text
        payload = created.json()
        entry_id = payload["id"]

        def old_entry(value):
            UUID(value["id"])
            UUID(value["recipe_id"])
            date.fromisoformat(value["date"])
            assert value["meal_type"] == "dinner" and isinstance(value["recipe_title"], str)
            assert isinstance(value["created_at"], str) and value["servings"] == "8"

        old_entry(payload)
        updated = await client.put(f"/api/meal-plans/{entry_id}", json={"notes": "Old client"})
        assert updated.status_code == 200, updated.text
        old_entry(updated.json())
        for path, key in [
            (f"/week?week_of={DAY}", "days"),
            (f"/day?target_date={DAY}", "dinner"),
            (f"/recipe/{recipe}?start_date={DAY}", None),
        ]:
            response = await client.get("/api/meal-plans" + path)
            assert response.status_code == 200, response.text
            values = response.json()
            if key == "days":
                values = [entry for day in values["days"] for entry in day["dinner"]]
            elif key:
                values = values[key]
            old_entry(values[0])
        copied = await client.post(
            f"/api/meal-plans/copy-week?source_week={DAY}&target_week=2026-11-02"
        )
        assert copied.status_code == 200 and copied.json()["entries_copied"] == 1
        groceries = await client.post(
            "/api/meal-plans/to-grocery", json={"start_date": str(DAY), "end_date": str(DAY)}
        )
        assert groceries.status_code == 200, groceries.text
        result = groceries.json()
        assert (
            isinstance(result["message"], str)
            and result["items_added"] == 1
            and result["recipes_processed"] == 1
        )
        assert result["items_missing_amount"] == 0
        async with sessions() as db:
            assert (await db.scalars(select(GroceryItem))).one().quantity == "2"
        modern = await client.put(f"/api/meal-plans/{entry_id}", json={"planned_servings": 8})
        assert modern.status_code == (200 if expanded else 503), modern.text
        if expanded:
            assert modern.json()["planned_servings"] == 8


async def review_request(db, actor):
    request = plans.AddToGroceryRequest(start_date=DAY, end_date=DAY)
    preview = await plans.preview_plan_grocery(request, db, actor)
    return plans.AddToGroceryRequest(
        start_date=DAY,
        end_date=DAY,
        mutation_id=uuid4(),
        preview_token=preview["preview_token"],
        list_id=preview.get("list_id"),
        review=preview,
    )


@pytest.mark.asyncio
async def test_review_names_only_what_waits_on_this_households_list(isolated_plan_db):
    _, sessions = isolated_plan_db
    recipe, mine, other = await seed(sessions)
    rice = dict(name="rice", quantity="2", unit="cup", recipe_id=recipe, user_id="cook")
    async with sessions() as db:
        await add_entry(db, recipe)
        db.add_all(
            [
                # Bought over a week ago, so likely for other meals.
                GroceryItem(**rice, list_id=mine, checked=True, updated_at=datetime.now(timezone.utc) - timedelta(days=8)),
                GroceryItem(**rice, list_id=mine, checked=False, archived=True),
                GroceryItem(**rice, list_id=other, checked=False),
            ]
        )
        await db.commit()
        assert (await review_request(db, user())).review["on_list"] == []
        bought = GroceryItem(**rice, list_id=mine, checked=True, updated_at=datetime.now(timezone.utc) - timedelta(days=6))
        db.add(bought)
        await db.commit()
        assert (await review_request(db, user())).review["on_list"] == [{"line": 0, "same_recipes": True, "checked": "all"}]
        await db.delete(bought)
        db.add(GroceryItem(**rice, list_id=mine, checked=False))
        await db.commit()
        on_list = (await review_request(db, user())).review["on_list"]
        assert on_list == [{"line": 0, "same_recipes": True}]


@pytest.mark.asyncio
async def test_only_what_is_missing_reaches_the_list(isolated_plan_db):
    """Checked off this week counts, other days' meals keep theirs, and a repeated request adds nothing more."""
    _, sessions = isolated_plan_db
    recipe, mine, _ = await seed(sessions)
    before = datetime(2026, 10, 20, tzinfo=timezone.utc)
    async with sessions() as db:
        db.add(GroceryItem(name="rice", quantity="3", unit="cups", recipe_id=recipe, recipe_title="Rice",
            user_id="cook", list_id=mine, checked=True, created_at=before))
        for days in (-3, 0, 7):  # Two cups each: the first took two of the three.
            db.add(MealPlanEntry(user_id="cook", date=DAY + timedelta(days=days), meal_type="dinner", recipe_id=recipe, recipe_title="Rice"))
        await db.commit()
        request = await review_request(db, user())
        (entry,) = request.review["on_list"]
        assert (entry["still"]["quantity"], entry["have"], entry["have_checked"]) == ("1", None, "1")
        request.skip, request.only_missing = [], True
        result = await plans.add_plan_to_grocery(request, db, user())
        assert await plans.add_plan_to_grocery(request, db, user()) == {**result, "replayed": True}
        rows = (await db.scalars(select(GroceryItem).where(GroceryItem.checked.is_(False)))).all()
        assert [(row.name, row.quantity, row.unit, row.recipe_id) for row in rows] == [("Rice", "1", "cup", recipe)]
        request.only_missing = False  # The same request can't come back meaning something else.
        with pytest.raises(HTTPException) as error:
            await plans.add_plan_to_grocery(request, db, user())
        assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_each_app_version_adds_what_its_own_review_shows(isolated_plan_db):
    """3.2.2 reviews every ingredient on its own. Later apps review joined lines, and always send `skip`."""
    _, sessions = isolated_plan_db
    rice, list_id, _ = await seed(sessions)
    async with sessions() as db:
        soup = Recipe(
            user_id="cook",
            source_url="manual:soup",
            source_type="manual",
            is_public=True,
            extracted={
                "servings": 4,
                "components": [{"ingredients": [{"name": "rice", "quantity": "1/2", "unit": "cup"}]}],
            },
        )
        db.add(soup)
        # Doubled rows from before, one already ticked.
        old = dict(name="Eggs", quantity="2", list_id=list_id, user_id="cook", recipe_id=rice)
        db.add_all([GroceryItem(**old, checked=True), GroceryItem(**old, checked=False)])
        await db.commit()
        # A day's meals are read by id.
        for n, (recipe, title) in enumerate(((rice, "Rice"), (rice, "Rice"), (soup.id, "Soup"))):
            meal = dict(date=DAY, meal_type="dinner", recipe_id=recipe, recipe_title=title)
            db.add(MealPlanEntry(id=UUID(int=n + 1), user_id="cook", **meal))
        await db.commit()
        soup = soup.id
    app = FastAPI()
    for router in (grocery.router, plans.router, pantry.router):
        app.include_router(router)

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides.update({get_db: database, get_current_user: user})
    days = {"start_date": str(DAY), "end_date": str(DAY)}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:

        async def call(method, path, body=None):
            response = await client.request(method, f"/api/{path}", json=body)
            assert response.status_code == 200, response.text
            return response.json()

        async def listed(name):
            rows = [row for row in await call("GET", "grocery/") if row["name"].casefold() == name]
            keys = ("recipe_title", "quantity", "unit", "notes", "checked")
            return rows, sorted(tuple(row[key] for key in keys) for row in rows)

        async def add(**extra):
            review = await call("POST", "meal-plans/to-grocery/preview", days)
            # The fields `confirmGroceries` sends in 3.2.2, and the review as it arrived.
            body = {
                "preview_token": review["preview_token"],
                "mutation_id": str(uuid4()),
                "list_id": review["list_id"],
                "review": review,
                **days,
                **extra,
            }
            result = await call("POST", "meal-plans/to-grocery", body)
            replay = await call("POST", "meal-plans/to-grocery", body)
            assert replay == {**result, "replayed": True}
            # The same addition can't come back as the other kind of review.
            other = {k: v for k, v in body.items() if k != "skip"} if extra else {**body, "skip": []}
            conflict = await client.post("/api/meal-plans/to-grocery", json=other)
            assert conflict.status_code == 409
            return review, result

        review, result = await add()
        assert result == {key: value for key, value in review.items() if key != "on_list"}
        assert (result["items_added"], result["items_missing_amount"]) == (3, 0)
        assert result["message"] == "Added 3 ingredients to grocery list"
        rows, seen = await listed("rice")
        assert seen == [
            ("Rice", "2", "cup", None, False),
            ("Rice", "2", "cup", None, False),
            ("Soup", "1/2", "cup", None, False),
        ]
        assert sorted(row["recipe_id"] for row in rows) == sorted([str(rice), str(rice), str(soup)])
        # A later app sees that all of it is there, whichever app added it.
        again = await call("POST", "meal-plans/to-grocery/preview", days)
        assert again["on_list"] == [{"line": 0, "same_recipes": True}]
        for row in rows:
            await call("DELETE", f"grocery/{row['id']}")

        _, result = await add(skip=[])
        assert (result["items_added"], result["message"]) == (1, "Added 1 ingredient to grocery list")
        (row,), seen = await listed("rice")
        title, note = "For more than one recipe", "4 cup for Rice · 1/2 cup for Soup"
        assert seen == [(title, "4 1/2", "cup", note, False)] and row["recipe_id"] is None

        # Every version ticks, clears and moves the shared row the same way.
        for checked in (True, False, True):
            snapshot = await call(
                "POST",
                "grocery/sync",
                {
                    "mutation_id": str(uuid4()),
                    "operation": "set_checked",
                    "list_id": str(list_id),
                    "item_id": row["id"],
                    "checked": checked,
                },
            )
            assert [i["checked"] for i in snapshot["snapshot"]["items"] if i["id"] == row["id"]] == [
                checked
            ]
        space = await call("GET", "pantry/snapshot?scope=active")
        moved = await call(
            "POST",
            "pantry/from-groceries",
            {
                "mutation_id": str(uuid4()),
                "space_id": space["space_id"],
                "list_id": str(list_id),
                "items": [{"grocery_item_id": row["id"], "quantity": "4.5", "unit": "cup"}],
            },
        )
        assert [item["name"] for item in moved["snapshot"]["items"]] == ["Rice"]
        # The doubled rows from before kept their ticks; clearing takes that one and the shared row.
        assert [entry[-1] for entry in (await listed("eggs"))[1]] == [False, True]
        assert (await call("DELETE", "grocery/clear/checked"))["count"] == 2
        assert (await listed("rice"))[0] == [] and len((await listed("eggs"))[0]) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("owner", "public", "ticked", "joins"),
    [
        ("cook", False, False, True),
        ("housemate", True, False, True),
        # A household list can hold someone else's private recipe, which this person can't open.
        ("housemate", False, False, False),
        # Nothing joins a group that's already in the cart.
        ("cook", False, True, False),
    ],
)
async def test_a_copy_joins_only_a_group_this_person_can_open_and_still_has_to_buy(
    isolated_plan_db, owner, public, ticked, joins
):
    _, sessions = isolated_plan_db
    recipe, list_id, _ = await seed(sessions)
    async with sessions() as db:
        listed = Recipe(
            user_id=owner,
            source_url="manual:copy",
            source_type="manual",
            is_public=public,
            extracted={"title": "Rice", "servings": 4},
        )
        db.add(listed)
        await db.flush()
        eggs = dict(name="Eggs", recipe_id=listed.id, recipe_title="Rice", user_id=owner)
        db.add(GroceryItem(**eggs, list_id=list_id, checked=ticked))
        await db.commit()
        await add_entry(db, recipe)
        request = await review_request(db, user())
        request.skip = []
        await plans.add_plan_to_grocery(request, db, user())
        added = (await db.scalars(select(GroceryItem).where(GroceryItem.name == "Rice"))).one()
        assert added.recipe_id == (listed.id if joins else recipe)


async def add_entry(db, recipe, actor="cook"):
    return await plans.add_meal(
        plans.MealPlanEntryCreate(
            date=DAY, meal_type="dinner", recipe_id=recipe, recipe_title="Rice"
        ),
        db,
        user(actor),
    )


async def test_grocery_measure_rollout_keeps_legacy_paths_and_counts_chst_weeks(
    isolated_plan_db, monkeypatch, capsys
):
    engine, sessions = isolated_plan_db
    recipe, list_id, other_list = await seed(sessions)
    boundary = datetime(2026, 10, 25, 14, tzinfo=timezone.utc)  # Monday midnight ChST.
    moment = boundary - timedelta(seconds=1)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return moment.astimezone(tz)

    monkeypatch.setattr(grocery_measure, "datetime", Clock)
    async with engine.begin() as db:
        await db.execute(text("DROP TABLE grocery_checkoffs"))
        await db.execute(text("ALTER TABLE grocery_items DROP COLUMN added_from_plan"))
        await db.execute(text("CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())"))
        for sql in ("UPDATE grocery_lists SET created_at = :start",
                    "UPDATE grocery_list_members SET joined_at = :start"):
            await db.execute(text(sql), {"start": boundary - timedelta(days=7)})
    async with sessions() as db:
        await add_entry(db, recipe, "housemate")
        await add_entry(db, recipe)

    migration = import_module("migrations.064_add_grocery_measure")
    production = SimpleNamespace(environment="production")
    monkeypatch.delenv(migration.RESTORE_POINT_ENV, raising=False)
    with pytest.raises(RuntimeError, match=migration.RESTORE_POINT_ENV):
        await migration.run_migration(migration_engine=engine, configured=production)
    await migration.run_migration(migration_engine=engine, configured=production, dry_run=True)
    assert "grocery_items.added_from_plan missing; grocery_checkoffs missing; migration 064 unrecorded" in capsys.readouterr().out

    app = FastAPI()
    for router in (grocery.router, plans.router, admin.router):
        app.include_router(router)

    async def database():
        async with sessions() as db:
            yield db

    actor = user()
    app.dependency_overrides.update({get_db: database, get_current_user: lambda: actor})
    async with app.router.lifespan_context(app), httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test",
    ) as client:
        report = f"/api/admin/grocery-measure/{list_id}"
        assert (await client.get(report)).status_code == 403
        actor.role = "admin"
        assert (await client.get(report)).json() == {"available": False, "weeks": []}
        plan = {"start_date": str(DAY), "end_date": str(DAY)}
        added = await client.post("/api/meal-plans/to-grocery", json=plan)
        assert added.status_code == 200 and added.json()["items_added"] == 1
        rows = await client.get("/api/grocery/")
        assert rows.status_code == 200
        manual = await client.post("/api/grocery/", json={"name": "Manual"})
        assert manual.status_code == 200 and manual.json()["checked"] is False
        manual_id = manual.json()["id"]
        assert (await client.put(f"/api/grocery/{manual_id}", json={"checked": True})).json()["checked"]
        assert not (await client.put(f"/api/grocery/{manual_id}/toggle")).json()["checked"]

        async def sync(operation, item_id, **payload):
            response = await client.post("/api/grocery/sync", json={
                "mutation_id": str(uuid4()), "operation": operation, "list_id": str(list_id),
                "item_id": item_id, **payload,
            })
            assert response.status_code == 200, response.text
            return response.json()["snapshot"]

        sync_id = str(uuid4())
        snapshot = await sync("add", sync_id, item={"name": "Added offline"})
        assert any(item["id"] == sync_id and not item["checked"] for item in snapshot["items"])
        snapshot = await sync("set_checked", sync_id, checked=True)
        assert any(item["id"] == sync_id and item["checked"] for item in snapshot["items"])
        assert (await client.delete("/api/grocery/clear/checked")).json()["count"] == 1

        monkeypatch.setenv(migration.RESTORE_POINT_ENV, "test-restore-point")
        await migration.run_migration(migration_engine=engine, configured=production)
        monkeypatch.delenv(migration.RESTORE_POINT_ENV)
        async with engine.begin() as db:
            await db.execute(text("UPDATE schema_migrations SET applied_at = :start"),
                             {"start": boundary - timedelta(days=7)})
        await migration.run_migration(migration_engine=engine, configured=production)
        await migration.run_migration(migration_engine=engine, configured=production, dry_run=True)
        assert "grocery_items.added_from_plan present; grocery_checkoffs present; migration 064 recorded" in capsys.readouterr().out

        assert (await client.post("/api/meal-plans/to-grocery", json=plan)).json()["items_added"] == 1
        async with sessions() as db:
            rows = (await db.execute(select(GroceryItem.id, GroceryItem.added_from_plan))).all()
            assert sorted(origin for _, origin in rows) == [False, False, True]
            planned_id = str(next(item_id for item_id, origin in rows if origin))
        assert (await client.put(f"/api/grocery/{planned_id}/toggle")).json()["checked"]
        moment = boundary
        assert (await client.put(f"/api/grocery/{planned_id}", json={"checked": True})).json()["checked"]
        assert (await client.put(f"/api/grocery/{manual_id}", json={"checked": True})).json()["checked"]
        async with sessions() as db:
            rows = (await db.scalars(select(GroceryCheckoff).order_by(GroceryCheckoff.week_start))).all()
            assert [(row.list_id, str(row.item_id), row.added_from_plan) for row in rows] == [
                (list_id, planned_id, True), (list_id, manual_id, False),
            ]

        def weekly(day, planned, checked, from_plan):
            return {"week_start": str(day), "planned": planned, "shopped": bool(checked),
                    "checked_items": checked, "plan_origin_checked_items": from_plan}

        previous = weekly(DAY - timedelta(weeks=1), False, 1, 1)
        assert (await client.get(report)).json() == {
            "available": True, "weeks": [weekly(DAY, True, 1, 0), previous],
        }
        other = (await client.get(f"/api/admin/grocery-measure/{other_list}")).json()
        assert other["weeks"][0] == weekly(DAY, False, 0, 0)

        assert (await sync("set_checked", manual_id, checked=False))["checked"] == 1
        assert (await client.delete("/api/grocery/clear/checked")).json()["count"] == 1
        assert (await client.get(report)).json()["weeks"] == [weekly(DAY, True, 0, 0), previous]
        async with sessions() as db:
            assert await db.get(GroceryItem, UUID(planned_id)) is None
            assert await db.get(GroceryCheckoff, (list_id, UUID(manual_id))) is None


@pytest.mark.parametrize(("ddl", "recorded"), [
    ("ALTER TABLE grocery_items ALTER COLUMN added_from_plan DROP NOT NULL", False),
    ("ALTER TABLE grocery_checkoffs ADD COLUMN item_text text", False),
    ("ALTER TABLE grocery_checkoffs DROP CONSTRAINT grocery_checkoffs_pkey", True),
    ("ALTER TABLE grocery_checkoffs DROP CONSTRAINT grocery_checkoffs_list_id_fkey", True),
    ("DROP INDEX ix_grocery_checkoffs_list_week", False),
    ("DROP TABLE grocery_checkoffs", True),
])
async def test_grocery_measure_migration_refuses_drift(isolated_plan_db, ddl, recorded):
    engine, _ = isolated_plan_db
    migration = import_module("migrations.064_add_grocery_measure")
    with pytest.raises(RuntimeError, match="Apply the active migration chain"):
        await migration.run_migration(migration_engine=engine, dry_run=True)
    async with engine.begin() as db:
        await db.execute(text("CREATE TABLE schema_migrations (version integer PRIMARY KEY, name text)"))
        if recorded:
            await db.execute(text("INSERT INTO schema_migrations VALUES (:version, :name)"),
                             {"version": migration.VERSION, "name": grocery_measure.MIGRATION_NAME})
        await db.execute(text(ddl))

    with pytest.raises(RuntimeError, match="Migration064 schema drift"):
        await migration.run_migration(migration_engine=engine)
    async with engine.begin() as db:
        assert await db.scalar(text("SELECT count(*) FROM schema_migrations")) == int(recorded)


@pytest.mark.asyncio
async def test_review_replays_accepted_result_after_plan_changes_and_rejects_household_switch(
    isolated_plan_db,
):
    _, sessions = isolated_plan_db
    recipe, first_list, second_list = await seed(sessions)
    async with sessions() as db:
        entry = await add_entry(db, recipe)
        request = await review_request(db, user())
        accepted = await plans.add_plan_to_grocery(request, db, user())
        await plans.update_meal(entry.id, plans.MealPlanEntryUpdate(planned_servings=8), db, user())
        replay = await plans.add_plan_to_grocery(request, db, user())
        assert replay == {**accepted, "replayed": True}
    async with sessions() as db:
        member = await db.get(GroceryListMember, (first_list, "cook"))
        await db.delete(member)
        await db.flush()
        db.add(GroceryListMember(list_id=second_list, user_id="cook"))
        await db.commit()
    async with sessions() as db:
        with pytest.raises(HTTPException) as error:
            await plans.add_plan_to_grocery(request, db, user())
        assert error.value.status_code == 409
        assert (
            await db.scalar(
                select(func.count())
                .select_from(GroceryItem)
                .where(GroceryItem.list_id == second_list)
            )
            == 0
        )
        assert (
            await db.scalar(
                select(func.count())
                .select_from(GroceryItem)
                .where(GroceryItem.list_id == first_list)
            )
            == 1
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("legacy_second", [False, True])
async def test_two_household_writers_refresh_locked_revision_even_when_preloaded(
    isolated_plan_db, monkeypatch, legacy_second
):
    _, sessions = isolated_plan_db
    recipe, list_id, _ = await seed(sessions)
    async with sessions() as db:
        await add_entry(db, recipe)
        await add_entry(db, recipe, "housemate")
        requests = [await review_request(db, user(actor)) for actor in ["cook", "housemate"]]
    if legacy_second:
        requests[1] = plans.AddToGroceryRequest(start_date=DAY, end_date=DAY)
    ready = asyncio.Event()
    both = 0
    original = plans.get_or_create_user_list

    async def preloaded(db, actor):
        nonlocal both
        row = await original(db, actor)
        assert row.revision == 0
        both += 1
        if both == 2:
            ready.set()
        await asyncio.wait_for(ready.wait(), 5)
        return row

    monkeypatch.setattr(plans, "get_or_create_user_list", preloaded)

    async def write(i):
        async with sessions() as db:
            return await plans.add_plan_to_grocery(requests[i], db, user(["cook", "housemate"][i]))

    await asyncio.wait_for(asyncio.gather(write(0), write(1)), 10)
    async with sessions() as db:
        assert (await db.get(GroceryList, list_id)).revision == 2
        assert await db.scalar(select(func.count()).select_from(GroceryItem)) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("wrong_type", [False, True])
async def test_migration053_verifies_existing_columns_and_marker_drift(
    isolated_plan_db, wrong_type
):
    from importlib import import_module
    from types import SimpleNamespace

    from sqlalchemy import text

    engine, _ = isolated_plan_db
    async with engine.begin() as db:
        await db.execute(
            text("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT)")
        )
        await db.execute(text("INSERT INTO schema_migrations VALUES(53,'old marker')"))
        if wrong_type:
            await db.execute(
                text("ALTER TABLE meal_plan_entries ALTER COLUMN planned_servings TYPE TEXT")
            )
    migration = import_module("migrations.053_add_planned_servings")
    if wrong_type:
        with pytest.raises(RuntimeError, match="schema drift"):
            await migration.run_migration(
                configured=SimpleNamespace(environment="test"), migration_engine=engine
            )
    else:
        await migration.run_migration(
            configured=SimpleNamespace(environment="test"), migration_engine=engine
        )
        async with engine.begin() as db:
            assert (
                await db.scalar(
                    text(
                        "SELECT convalidated FROM pg_constraint WHERE conname='ck_meal_plan_entries_planned_servings' AND conrelid='meal_plan_entries'::regclass"
                    )
                )
                is True
            )


@pytest.mark.asyncio
@pytest.mark.parametrize("accepted_before_switch", [False, True])
async def test_identical_review_never_writes_to_a_second_household(
    isolated_plan_db, accepted_before_switch
):
    _, sessions = isolated_plan_db
    recipe, first_list, second_list = await seed(sessions)
    async with sessions() as db:
        await add_entry(db, recipe)
        request = await review_request(db, user())
        if accepted_before_switch:
            await plans.add_plan_to_grocery(request, db, user())
    async with sessions() as db:
        member = await db.get(GroceryListMember, (first_list, "cook"))
        await db.delete(member)
        await db.flush()
        db.add(GroceryListMember(list_id=second_list, user_id="cook"))
        await db.commit()
    async with sessions() as db:
        with pytest.raises(HTTPException) as error:
            await plans.add_plan_to_grocery(request, db, user())
        assert error.value.status_code == 409
        assert (
            await db.scalar(
                select(func.count())
                .select_from(GroceryItem)
                .where(GroceryItem.list_id == second_list)
            )
            == 0
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("expanded", [False, True])
async def test_current_planner_create_hint_works_end_to_end_before_and_after_053(
    isolated_plan_db, expanded
):
    engine, sessions = isolated_plan_db
    recipe_id, _, _ = await seed(sessions)
    async with sessions() as db:
        recipe = await db.get(Recipe, recipe_id)
        recipe.extracted = {
            **recipe.extracted,
            "components": [
                {
                    "ingredients": [{"name": "Rice", "quantity": "1 1/2", "unit": "cup"}],
                    "steps": ["Cook"],
                }
            ],
        }
        await db.commit()
    if not expanded:
        async with engine.begin() as db:
            await db.execute(text("ALTER TABLE meal_plan_entries DROP COLUMN planned_servings"))
    app = FastAPI()
    app.include_router(plans.router)

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_current_user] = user
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        # Exact shape emitted by buildMealPlanEntry for a 4-serving recipe scaled to 6.
        response = await client.post(
            "/api/meal-plans/",
            json={
                "date": str(DAY),
                "meal_type": "dinner",
                "recipe_id": str(recipe_id),
                "recipe_title": "Rice",
                "recipe_thumbnail": None,
                "planned_servings": 6,
            },
        )
        assert response.status_code == 200, response.text
        entry = response.json()
        assert entry["planned_servings"] == (6 if expanded else None)
        week = await client.get(f"/api/meal-plans/week?week_of={DAY}")
        assert week.status_code == 200, week.text
        planned = [entry for day in week.json()["days"] for entry in day["dinner"]]
        assert len(planned) == 1 and planned[0]["id"] == entry["id"]
        preview = await client.post(
            "/api/meal-plans/to-grocery/preview",
            json={"start_date": str(DAY), "end_date": str(DAY)},
        )
        assert preview.status_code == 200, preview.text
        assert preview.json()["items"][0]["quantity"] == ("2 1/4" if expanded else "1 1/2")
        assert preview.json()["items_unscaled"] == 0
        added = await client.post(
            "/api/meal-plans/to-grocery", json={"start_date": str(DAY), "end_date": str(DAY)}
        )
        assert added.status_code == 200 and added.json()["items_added"] == 1
        edited = await client.put(f"/api/meal-plans/{entry['id']}", json={"planned_servings": 8})
        assert edited.status_code == (200 if expanded else 503)
    async with sessions() as db:
        rows = (await db.scalars(select(MealPlanEntry))).all()
        assert len(rows) == 1
        await plans.load_planned_servings(db, rows)
        assert rows[0].planned_servings == (8 if expanded else None)
        assert (await db.scalars(select(GroceryItem))).one().quantity == (
            "2 1/4" if expanded else "1 1/2"
        )


@pytest.mark.asyncio
async def test_migration053_releases_expansion_lock_before_validation_and_resumes(isolated_plan_db):
    from importlib import import_module
    from types import SimpleNamespace

    from sqlalchemy import event

    engine, _ = isolated_plan_db
    async with engine.begin() as db:
        await db.execute(
            text("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, name TEXT)")
        )
        await db.execute(text("ALTER TABLE meal_plan_entries DROP COLUMN planned_servings"))
    migration = import_module("migrations.053_add_planned_servings")
    transactions = {}
    locks = []

    def interrupt_validation(connection, cursor, statement, parameters, context, executemany):
        if "ADD CONSTRAINT ck_meal_plan_entries_planned_servings" in statement:
            transactions["expand"] = connection.exec_driver_sql("SELECT txid_current()").scalar()
        if "VALIDATE CONSTRAINT ck_meal_plan_entries_planned_servings" in statement:
            transactions["validate"] = connection.exec_driver_sql("SELECT txid_current()").scalar()
            locks.extend(
                connection.exec_driver_sql(
                    "SELECT mode FROM pg_locks WHERE pid=pg_backend_pid() AND relation='meal_plan_entries'::regclass"
                ).scalars()
            )
            raise RuntimeError("validation interrupted")

    event.listen(engine.sync_engine, "before_cursor_execute", interrupt_validation)
    try:
        with pytest.raises(RuntimeError, match="validation interrupted"):
            await migration.run_migration(
                configured=SimpleNamespace(environment="test"), migration_engine=engine
            )
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", interrupt_validation)
    assert transactions["expand"] != transactions["validate"]
    assert "AccessExclusiveLock" not in locks
    async with engine.begin() as db:
        assert (
            await db.scalar(
                text(
                    "SELECT convalidated FROM pg_constraint WHERE conrelid='meal_plan_entries'::regclass AND conname='ck_meal_plan_entries_planned_servings'"
                )
            )
            is False
        )
        assert await db.scalar(text("SELECT count(*) FROM schema_migrations WHERE version=53")) == 0
    await migration.run_migration(
        configured=SimpleNamespace(environment="test"), migration_engine=engine
    )
    async with engine.begin() as db:
        assert (
            await db.scalar(
                text(
                    "SELECT convalidated FROM pg_constraint WHERE conrelid='meal_plan_entries'::regclass AND conname='ck_meal_plan_entries_planned_servings'"
                )
            )
            is True
        )
        assert await db.scalar(text("SELECT count(*) FROM schema_migrations WHERE version=53")) == 1
