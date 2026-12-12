"""Seed the scratch screenshot database. Local only; refuses any other database.

Run from api/ with PYTHONPATH=. and the private api.env loaded.
"""

import asyncio
import json
import os
import urllib.parse
import urllib.request
import uuid
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import text

from app.db.database import AsyncSessionLocal, engine
from app.models.grocery import GroceryItem, GroceryList, GroceryListMember
from app.models.identity import AppUser, ClerkIdentity
from app.models.meal_plan import MealPlanEntry
from app.models.recipe import Recipe, SavedRecipe

EXPECTED_DB = "hafa_recipes_appstore_shots_20261212"
PHOTO_BASE = "https://localhost:8444/photos"
ISLAND = "demo_island_table"
WREN = "demo_wren"
KESTREL = "demo_kestrel"
ISSUER = "https://clerk.hafa-recipes.com"


def reviewer_identity() -> tuple[str, str]:
    email = None
    for line in open(os.path.expanduser("~/.local/state/hafa-recipes/app-review-demo-account.txt")):
        if line.startswith("username:"):
            email = line.split(":", 1)[1].strip()
    assert email
    url = "https://api.clerk.com/v1/users?" + urllib.parse.urlencode({"email_address": email})
    req = urllib.request.Request(url, headers={
        "authorization": "Bearer " + os.environ["CLERK_PRODUCTION_SECRET_KEY"],
        "user-agent": "hafa-screens-seed/1.0",
    })
    users = json.load(urllib.request.urlopen(req))
    assert len(users) == 1, "expected exactly one Clerk user"
    user = users[0]
    assert (user.get("external_id") or "").startswith("app_"), "external_id missing"
    return user["id"], user["external_id"]


def ing(q, u, n):
    return {"quantity": q, "unit": u, "name": n}


R = {}  # slug -> spec


def recipe(slug, title, photo, servings, prep, cook, ingredients, steps, tags, description=""):
    total = prep + cook
    R[slug] = dict(
        title=title, photo=photo, servings=servings, total=total,
        extracted={
            "title": title,
            "description": description,
            "servings": servings,
            "times": {"prep": f"{prep} min", "cook": f"{cook} min", "total": f"{total} min"},
            "components": [{"name": "Main", "ingredients": ingredients, "steps": steps}],
            "ingredients": ingredients,
            "steps": steps,
            "tags": tags,
        },
    )


recipe("kelaguen", "Chicken Kelaguen", "kelaguen", 4, 20, 15, [
    ing("1 1/2", "lb", "boneless chicken thighs"),
    ing("1/3", "cup", "lemon juice"),
    ing("3/4", "cup", "grated fresh coconut"),
    ing("4", "", "green onions, thinly sliced"),
    ing("2", "", "Thai chiles (donne'), minced"),
    ing("1/2", "tsp", "sea salt"),
], [
    "Grill the chicken over high heat until cooked through and lightly charred, about 6 minutes per side.",
    "Let it rest for 5 minutes, then chop it finely.",
    "Toss the chicken with the lemon juice, coconut, green onions, chiles and salt.",
    "Taste, adjust the lemon and salt, and serve with titiyas or rice.",
], ["CHamoru", "Grilled", "Party food"], "Grilled chicken with lemon, fresh coconut, green onion and hot pepper.")

recipe("red-rice", "CHamoru Red Rice", "red-rice", 6, 10, 30, [
    ing("3", "cups", "medium-grain rice"),
    ing("2", "tbsp", "achiote (annatto) seeds"),
    ing("3 1/2", "cups", "water"),
    ing("1/2", "", "onion, finely chopped"),
    ing("2", "cloves", "garlic, minced"),
    ing("1", "tbsp", "vegetable oil"),
    ing("1", "tsp", "salt"),
    ing("2", "", "green onions, sliced"),
], [
    "Soak the achiote seeds in the water for 10 minutes, squeeze them to release the color, then strain.",
    "Rinse the rice until the water runs clear.",
    "Soften the onion and garlic in the oil, add the rice and stir for a minute.",
    "Add the achiote water and salt, bring to a boil, then cover and simmer on low for 20 minutes.",
    "Rest 10 minutes, fluff, and top with green onions.",
], ["CHamoru", "Side dish", "Rice"], "Annatto-colored rice for every fiesta plate.")

recipe("kadun-pika", "Kådun Pika", "kadun-pika", 4, 15, 35, [
    ing("2", "lb", "bone-in chicken thighs"),
    ing("1/2", "cup", "soy sauce"),
    ing("1/2", "cup", "white vinegar"),
    ing("1", "", "onion, sliced"),
    ing("4", "cloves", "garlic, crushed"),
    ing("3", "", "red chiles, sliced"),
    ing("1", "cup", "coconut milk"),
], [
    "Brown the chicken in a heavy pot.",
    "Add the onion, garlic and chiles and cook until fragrant.",
    "Pour in the soy sauce and vinegar, cover and simmer for 25 minutes.",
    "Stir in the coconut milk and simmer 10 minutes more, until the sauce coats the chicken.",
], ["CHamoru", "Stew", "Spicy"], "Spicy chicken stew with soy, vinegar and coconut milk.")

recipe("lumpia", "Crispy Lumpia", "lumpia", 6, 30, 20, [
    ing("1", "lb", "ground pork"),
    ing("2", "", "carrots, finely grated"),
    ing("1", "cup", "cabbage, finely shredded"),
    ing("1/2", "", "onion, minced"),
    ing("2", "tbsp", "soy sauce"),
    ing("25", "", "lumpia wrappers"),
    ing("", "", "oil for frying"),
], [
    "Mix the pork, vegetables and soy sauce.",
    "Roll 2 tablespoons of filling tightly in each wrapper and seal the edge with water.",
    "Fry at 350°F until deep golden, about 5 minutes.",
    "Drain and serve with sweet chili sauce.",
], ["Party food", "Fried"], "")

recipe("finadenne", "Fina'denne'", "finadenne", 8, 10, 0, [
    ing("1/2", "cup", "soy sauce"),
    ing("1/4", "cup", "lemon juice"),
    ing("1/2", "", "onion, diced"),
    ing("4", "", "Thai chiles (donne'), sliced"),
    ing("2", "", "green onions, sliced"),
], [
    "Stir the soy sauce and lemon juice together.",
    "Add the onion, chiles and green onions.",
    "Let it sit for 10 minutes before serving with rice, grilled meat or fish.",
], ["CHamoru", "Sauce"], "The soy, lemon and hot pepper sauce for every plate.")

recipe("banana-lumpia", "Banana Lumpia", "banana-lumpia", 6, 15, 15, [
    ing("6", "", "ripe saba or plantain bananas"),
    ing("1/2", "cup", "brown sugar"),
    ing("12", "", "lumpia wrappers"),
    ing("", "", "oil for frying"),
], [
    "Halve the bananas lengthwise and roll each half in brown sugar.",
    "Wrap each piece in a lumpia wrapper and seal the edge.",
    "Fry until golden and the sugar caramelizes, about 4 minutes.",
], ["Dessert", "Fried"], "")

recipe("lemon-salmon", "Lemon Herb Salmon", "lemon-salmon", 4, 10, 15, [
    ing("4", "", "salmon fillets"),
    ing("1", "", "lemon, sliced"),
    ing("2", "tbsp", "olive oil"),
    ing("1", "lb", "green beans"),
    ing("2", "tbsp", "fresh dill"),
    ing("1", "tsp", "salt"),
], [
    "Heat the oven to 425°F.",
    "Toss the green beans with half the oil and spread them on a sheet pan.",
    "Lay the salmon on top, brush with the rest of the oil, and season with salt and dill.",
    "Top with lemon slices and roast for 12 to 15 minutes.",
], ["Weeknight", "Seafood"], "")

recipe("chickpea-curry", "Coconut Chickpea Curry", "chickpea-curry", 4, 10, 25, [
    ing("2", "cans", "chickpeas, drained"),
    ing("1", "can", "coconut milk"),
    ing("2", "tbsp", "curry powder"),
    ing("1", "", "onion, chopped"),
    ing("4", "cups", "baby spinach"),
    ing("2", "cups", "cooked rice"),
], [
    "Soften the onion in a little oil, then stir in the curry powder.",
    "Add the chickpeas and coconut milk and simmer for 15 minutes.",
    "Fold in the spinach until wilted.",
    "Serve over rice with cilantro.",
], ["Vegetarian", "Weeknight"], "")

recipe("shrimp-tacos", "Charred Shrimp Tacos", "shrimp-tacos", 4, 15, 10, [
    ing("1", "lb", "shrimp, peeled"),
    ing("8", "", "corn tortillas"),
    ing("2", "cups", "red cabbage, shredded"),
    ing("2", "", "limes"),
    ing("1", "tsp", "smoked paprika"),
    ing("1/4", "cup", "cilantro"),
], [
    "Season the shrimp with paprika and salt.",
    "Sear in a very hot pan for 1 to 2 minutes per side.",
    "Warm the tortillas and fill with cabbage and shrimp.",
    "Finish with lime and cilantro.",
], ["Weeknight", "Seafood"], "")

recipe("mango-salad", "Mango Cucumber Salad", "mango-salad", 4, 15, 0, [
    ing("2", "", "ripe mangoes, diced"),
    ing("1", "", "English cucumber, diced"),
    ing("1/4", "", "red onion, thinly sliced"),
    ing("1", "", "lime, juiced"),
    ing("2", "tbsp", "mint, chopped"),
], [
    "Combine the mango, cucumber and onion.",
    "Dress with lime juice and a pinch of salt.",
    "Top with mint and serve cold.",
], ["Salad", "No cook"], "")

recipe("tomato-pasta", "Roasted Tomato Pasta", "tomato-pasta", 4, 10, 30, [
    ing("2", "pints", "cherry tomatoes"),
    ing("4", "cloves", "garlic"),
    ing("12", "oz", "spaghetti"),
    ing("3", "tbsp", "olive oil"),
    ing("1/2", "cup", "parmesan, grated"),
    ing("1", "handful", "basil"),
], [
    "Roast the tomatoes and garlic with oil at 425°F for 20 minutes.",
    "Cook the spaghetti and save a cup of pasta water.",
    "Toss everything with parmesan and a splash of pasta water.",
    "Finish with basil.",
], ["Vegetarian", "Pasta"], "")

recipe("oat-pancakes", "Banana Oat Pancakes", "oat-pancakes", 4, 5, 15, [
    ing("2", "", "ripe bananas"),
    ing("1 1/2", "cups", "rolled oats"),
    ing("2", "", "eggs"),
    ing("3/4", "cup", "milk"),
    ing("1", "tsp", "baking powder"),
], [
    "Blend everything until smooth and rest for 5 minutes.",
    "Cook 1/4 cup portions on a buttered griddle until bubbles form, then flip.",
    "Serve with sliced banana and honey.",
], ["Breakfast"], "")

# Library: the signed-in cook's own recipes, newest first, then a few saved from Discover.
OWN = ["kelaguen", "red-rice", "kadun-pika", "lumpia", "finadenne", "banana-lumpia", "chickpea-curry", "tomato-pasta"]
# Discover: The Island Table (demo)'s public recipes.
PUBLIC = ["finadenne", "banana-lumpia", "lemon-salmon", "shrimp-tacos", "mango-salad", "oat-pancakes", "red-rice", "chickpea-curry"]
SAVED_FROM_DISCOVER = ["lemon-salmon", "shrimp-tacos", "mango-salad"]


async def main():
    async with engine.connect() as conn:
        db = (await conn.execute(text("select current_database(), host(inet_server_addr()), inet_server_port()"))).one()
    print("seeding", db)
    if db[0] != EXPECTED_DB or db[1] != "127.0.0.1":
        raise SystemExit(f"refusing: unexpected database {db[0]} on {db[1]}")

    clerk_user_id, app_user_id = reviewer_identity()
    now = datetime.now(timezone.utc)
    async with AsyncSessionLocal() as s:
        for uid in (app_user_id, ISLAND, WREN, KESTREL):
            s.add(AppUser(id=uid, publishing_disclosure_version=1))
        await s.flush()
        s.add(ClerkIdentity(app_user_id=app_user_id, issuer=ISSUER, clerk_user_id=clerk_user_id))

        def make(slug, owner, public, minutes_ago, display):
            spec = R[slug]
            rid = uuid.uuid4()
            src = f"manual://screens-demo/{slug}/{owner}"
            r = Recipe(
                id=rid, source_url=src, source_type="manual", extraction_method="manual",
                extraction_quality="high", review_state="ready", user_id=owner,
                extractor_display_name=display, is_public=public,
                thumbnail_url=f"{PHOTO_BASE}/{spec['photo']}.jpg",
                total_minutes=spec["total"],
                extracted={**spec["extracted"], "sourceUrl": src},
                created_at=now - timedelta(minutes=minutes_ago),
            )
            s.add(r)
            return r

        mine = {}
        for i, slug in enumerate(OWN):
            mine[slug] = make(slug, app_user_id, False, 30 + i * 300, None)
        island = {}
        for i, slug in enumerate(PUBLIC):
            island[slug] = make(slug, ISLAND, True, 3000 + i * 400, "The Island Table (demo)")
        await s.flush()
        for i, slug in enumerate(SAVED_FROM_DISCOVER):
            s.add(SavedRecipe(user_id=app_user_id, recipe_id=island[slug].id, created_at=now - timedelta(minutes=200 + i * 500)))

        def lib(slug):
            return mine.get(slug) or island[slug]

        # Plan: dinners for the current week (Mon Dec 7) and next week.
        week = date(2026, 12, 7)
        dinners = ["lemon-salmon", "chickpea-curry", "kelaguen", "shrimp-tacos", "kadun-pika", "tomato-pasta", "red-rice",
                   "mango-salad", "kelaguen", "shrimp-tacos", "lemon-salmon", "kadun-pika", "chickpea-curry", "tomato-pasta"]
        for d, slug in enumerate(dinners):
            r = lib(slug)
            s.add(MealPlanEntry(user_id=app_user_id, date=week + timedelta(days=d), meal_type="dinner",
                                recipe_id=r.id, recipe_title=R[slug]["title"], recipe_thumbnail=r.thumbnail_url,
                                servings=str(R[slug]["servings"])))
        # A lunch and a breakfast so the week is not dinners only.
        for d, slug, mt in [(5, "oat-pancakes", "breakfast"), (12, "oat-pancakes", "breakfast"), (5, "red-rice", "lunch"), (12, "mango-salad", "lunch")]:
            r = island[slug]
            s.add(MealPlanEntry(user_id=app_user_id, date=week + timedelta(days=d), meal_type=mt,
                                recipe_id=r.id, recipe_title=R[slug]["title"], recipe_thumbnail=r.thumbnail_url,
                                servings=str(R[slug]["servings"])))

        # Shared household grocery list.
        gl = GroceryList(name="Grocery List", household_enabled=True)
        s.add(gl)
        await s.flush()
        s.add(GroceryListMember(list_id=gl.id, user_id=app_user_id, display_name=None, role="manager", joined_at=now - timedelta(days=30)))
        s.add(GroceryListMember(list_id=gl.id, user_id=WREN, display_name="Wren", role="member", joined_at=now - timedelta(days=29)))
        s.add(GroceryListMember(list_id=gl.id, user_id=KESTREL, display_name="Kestrel", role="member", joined_at=now - timedelta(days=28)))
        items = [
            ("kelaguen", "Chicken thighs", "1 1/2", "lb", WREN, "Wren", False),
            ("kelaguen", "Grated coconut", "3/4", "cup", WREN, "Wren", False),
            ("kelaguen", "Green onions", "1", "bunch", KESTREL, "Kestrel", False),
            ("kelaguen", "Lemons", "4", "", KESTREL, "Kestrel", False),
            ("kelaguen", "Thai chiles", "1", "pack", WREN, "Wren", True),
            ("red-rice", "Medium-grain rice", "3", "cups", WREN, "Wren", False),
            ("red-rice", "Achiote seeds", "1", "pack", KESTREL, "Kestrel", False),
            ("shrimp-tacos", "Shrimp", "1", "lb", KESTREL, "Kestrel", False),
            ("shrimp-tacos", "Corn tortillas", "1", "pack", KESTREL, "Kestrel", False),
            ("shrimp-tacos", "Red cabbage", "1", "head", WREN, "Wren", True),
            ("lemon-salmon", "Salmon fillets", "4", "", WREN, "Wren", False),
            ("lemon-salmon", "Green beans", "1", "lb", KESTREL, "Kestrel", False),
            ("chickpea-curry", "Coconut milk", "1", "can", KESTREL, "Kestrel", False),
            ("chickpea-curry", "Baby spinach", "1", "bag", WREN, "Wren", False),
            (None, "Paper towels", "", "", WREN, "Wren", False),
            (None, "Coffee beans", "1", "bag", KESTREL, "Kestrel", False),
        ]
        for i, (slug, name, q, u, uid, who, checked) in enumerate(items):
            r = lib(slug) if slug else None
            s.add(GroceryItem(user_id=uid, list_id=gl.id, name=name, quantity=q or None, unit=u or None,
                              checked=checked, recipe_id=r.id if r else None,
                              recipe_title=R[slug]["title"] if slug else None, added_by_name=who,
                              created_at=now - timedelta(minutes=500 - i * 10)))
        await s.commit()
    print("seeded: users 4, recipes", len(OWN) + len(PUBLIC), "saved", len(SAVED_FROM_DISCOVER),
          "plan", len(dinners) + 4, "grocery", len(items))


asyncio.run(main())
