"""Meal planning API endpoints."""

import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from typing import List, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.auth import ClerkUser, get_current_user
from app.db import get_db
from app.grocery_measure import supports_grocery_measure, week_start
from app.models.grocery import GroceryItem, GroceryMutationReceipt
from app.models.meal_plan import MealPlanEntry
from app.models.recipe import Recipe
from app.moderation import accessible_recipe_conditions, is_publicly_viewable
from app.plan_grocery_lines import list_rows, recipe_name, shopping_key, shopping_lines
from app.plan_grocery_remainder import still_needed, with_only_missing
from app.plan_quantities import format_plan_quantity, parse_plan_quantity, scaled_plan_quantity
from app.plan_schema import (
    load_planned_servings,
    require_planned_servings,
    supports_planned_servings,
)
from app.recipe_review import review_response_fields
from app.routers.grocery import _lock_grocery_list, get_or_create_user_list
from app.services.storage import storage_service

router = APIRouter(prefix="/api/meal-plans", tags=["meal-plans"])


# ============================================================
# Pydantic Schemas
# ============================================================

class MealPlanEntryCreate(BaseModel):
    """Request to add a meal to the plan."""
    date: date
    meal_type: str  # breakfast, lunch, dinner, snack
    recipe_id: UUID
    recipe_title: str
    recipe_thumbnail: Optional[str] = None
    notes: Optional[str] = None
    servings: Optional[str] = None
    planned_servings: Optional[int] = Field(default=None, ge=1, le=1000)


class MealPlanEntryUpdate(BaseModel):
    """Request to update a meal plan entry."""
    meal_type: Optional[str] = None
    date: Optional[date] = None
    notes: Optional[str] = None
    servings: Optional[str] = None
    planned_servings: Optional[int] = Field(default=None, ge=1, le=1000)


class MealPlanEntryResponse(BaseModel):
    """Meal plan entry response."""
    id: UUID
    date: date
    meal_type: str
    recipe_id: UUID
    recipe_title: str
    recipe_thumbnail: Optional[str] = None
    notes: Optional[str] = None
    servings: Optional[str] = None
    planned_servings: Optional[int] = Field(default=None, ge=1, le=1000)
    recipe_review_state: Optional[
        Literal["source_incomplete", "needs_review", "ready"]
    ] = None
    created_at: datetime
    
    model_config = ConfigDict(from_attributes=True)


class DayMeals(BaseModel):
    """All meals for a single day."""
    date: date
    breakfast: List[MealPlanEntryResponse] = []
    lunch: List[MealPlanEntryResponse] = []
    dinner: List[MealPlanEntryResponse] = []
    snack: List[MealPlanEntryResponse] = []


class WeekPlanResponse(BaseModel):
    """A full week's meal plan."""
    week_start: date
    week_end: date
    days: List[DayMeals]


class AddToGroceryRequest(BaseModel):
    """Request to add meal plan ingredients to grocery list."""
    start_date: date
    end_date: date
    preview_token: Optional[str] = None
    mutation_id: Optional[UUID] = None
    list_id: Optional[UUID] = None
    review: Optional[dict] = None
    # Positions in the reviewed items the cook unticked. The review itself stays whole, so it can be checked.
    # Only an app that reviews joined lines sends it, even when it's empty.
    skip: Optional[List[int]] = Field(default=None, max_length=5000)
    # Add what the review's `on_list` says is still missing, rather than each ticked line in full.
    only_missing: bool = False


# ============================================================
# Helper Functions
# ============================================================

def get_week_bounds(target_date: date) -> tuple[date, date]:
    """Get the Monday and Sunday of the week containing target_date."""
    start = week_start(target_date)
    return start, start + timedelta(days=6)


def _normalized_quantity(quantity: object) -> Optional[str]:
    """Normalize stated quantities without preserving legacy null sentinels."""
    if isinstance(quantity, str):
        normalized = quantity.strip()
        return normalized if normalized and normalized.lower() != "null" else None
    if isinstance(quantity, (int, float)) and not isinstance(quantity, bool):
        return str(quantity)
    return None


def _has_stated_quantity(quantity: object) -> bool:
    return _normalized_quantity(quantity) is not None


async def get_accessible_recipe(
    db: AsyncSession,
    recipe_id: UUID,
    user: ClerkUser,
) -> Optional[Recipe]:
    """Return a recipe if the user owns it or it passes current public policy."""
    result = await db.execute(select(Recipe).where(Recipe.id == recipe_id))
    recipe = result.scalar_one_or_none()

    if not recipe:
        return None

    if recipe.user_id == user.id:
        return recipe
    return recipe if await is_publicly_viewable(db, recipe, user.id) else None


def meal_plan_entry_response(
    entry: MealPlanEntry,
    recipe: Recipe,
) -> MealPlanEntryResponse:
    """Attach the recipe's readiness and photo as they are now, not as they were when it was planned."""
    return MealPlanEntryResponse.model_validate(entry).model_copy(update={
        "recipe_review_state": review_response_fields(recipe, include_evidence=False)["review_state"],
        "recipe_thumbnail": storage_service.thumbnail_delivery_url(recipe.thumbnail_url, variant="list"),
    })


def organize_by_day(
    entries: List[tuple[MealPlanEntry, Recipe]],
    week_start: date,
    week_end: date,
) -> List[DayMeals]:
    """Organize entries into days with meal slots."""
    # Create a dict for quick lookup
    entries_by_date = {}
    for entry, recipe in entries:
        if entry.date not in entries_by_date:
            entries_by_date[entry.date] = {"breakfast": [], "lunch": [], "dinner": [], "snack": []}
        meal_type = entry.meal_type.lower()
        if meal_type in entries_by_date[entry.date]:
            entries_by_date[entry.date][meal_type].append(
                meal_plan_entry_response(entry, recipe)
            )
    
    # Build the response for each day of the week
    days = []
    current_date = week_start
    while current_date <= week_end:
        day_meals = entries_by_date.get(current_date, {"breakfast": [], "lunch": [], "dinner": [], "snack": []})
        days.append(DayMeals(
            date=current_date,
            breakfast=day_meals["breakfast"],
            lunch=day_meals["lunch"],
            dinner=day_meals["dinner"],
            snack=day_meals["snack"],
        ))
        current_date += timedelta(days=1)
    
    return days


# ============================================================
# Endpoints
# ============================================================


def _recipe_plan_entries_statement(
    recipe_id: UUID,
    user_id: str,
    first_date: date,
    limit: int,
):
    """Build the bounded, policy-scoped recipe relationship query."""
    return (
        select(MealPlanEntry, Recipe)
        .options(load_only(
            Recipe.review_state, Recipe.extracted, Recipe.extraction_evidence,
            Recipe.source_type, Recipe.extraction_method, Recipe.content_revision, Recipe.thumbnail_url,
        ))
        .join(Recipe, Recipe.id == MealPlanEntry.recipe_id)
        .where(
            MealPlanEntry.user_id == user_id,
            MealPlanEntry.recipe_id == recipe_id,
            MealPlanEntry.date >= first_date,
            *accessible_recipe_conditions(user_id),
        )
        .order_by(
            MealPlanEntry.date,
            MealPlanEntry.meal_type,
            MealPlanEntry.created_at,
        )
        .limit(limit)
    )

@router.get("/week", response_model=WeekPlanResponse)
async def get_week_plan(
    week_of: Optional[date] = Query(default=None, description="Any date in the target week (defaults to current week)"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """
    Get the meal plan for a specific week.
    
    Pass any date in the target week, or omit to get the current week.
    Returns Monday-Sunday with all meal slots.
    """
    target_date = week_of or date.today()
    week_start, week_end = get_week_bounds(target_date)
    
    # Fetch all entries for this week
    result = await db.execute(
        select(MealPlanEntry, Recipe)
        .options(load_only(
            Recipe.review_state, Recipe.extracted, Recipe.extraction_evidence,
            Recipe.source_type, Recipe.extraction_method, Recipe.content_revision, Recipe.thumbnail_url,
        ))
        .join(Recipe, Recipe.id == MealPlanEntry.recipe_id)
        .where(
            MealPlanEntry.user_id == user.id,
            MealPlanEntry.date >= week_start,
            MealPlanEntry.date <= week_end,
            *accessible_recipe_conditions(user.id),
        )
        .order_by(MealPlanEntry.date, MealPlanEntry.meal_type, MealPlanEntry.created_at)
    )
    entries = result.all()
    await load_planned_servings(db, [entry for entry, _ in entries])
    
    # Organize by day
    days = organize_by_day(entries, week_start, week_end)
    
    return WeekPlanResponse(
        week_start=week_start,
        week_end=week_end,
        days=days
    )


@router.get("/day", response_model=DayMeals)
async def get_day_plan(
    target_date: Optional[date] = Query(default=None, description="Target date (defaults to today)"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """Get the meal plan for a specific day."""
    target = target_date or date.today()
    
    result = await db.execute(
        select(MealPlanEntry, Recipe)
        .options(load_only(
            Recipe.review_state, Recipe.extracted, Recipe.extraction_evidence,
            Recipe.source_type, Recipe.extraction_method, Recipe.content_revision, Recipe.thumbnail_url,
        ))
        .join(Recipe, Recipe.id == MealPlanEntry.recipe_id)
        .where(
            MealPlanEntry.user_id == user.id,
            MealPlanEntry.date == target,
            *accessible_recipe_conditions(user.id),
        )
        .order_by(MealPlanEntry.meal_type, MealPlanEntry.created_at)
    )
    entries = result.all()
    await load_planned_servings(db, [entry for entry, _ in entries])
    
    # Organize into meal slots
    meals = {"breakfast": [], "lunch": [], "dinner": [], "snack": []}
    for entry, recipe in entries:
        meal_type = entry.meal_type.lower()
        if meal_type in meals:
            meals[meal_type].append(
                meal_plan_entry_response(entry, recipe)
            )
    
    return DayMeals(
        date=target,
        breakfast=meals["breakfast"],
        lunch=meals["lunch"],
        dinner=meals["dinner"],
        snack=meals["snack"],
    )


@router.get("/recipe/{recipe_id}", response_model=List[MealPlanEntryResponse])
async def get_recipe_plan_entries(
    recipe_id: UUID,
    start_date: Optional[date] = Query(
        default=None,
        description="Earliest planned date (defaults to today)",
    ),
    limit: int = Query(default=50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Return this user's upcoming meal-plan relationships for a recipe."""
    first_date = start_date or date.today()
    result = await db.execute(
        _recipe_plan_entries_statement(recipe_id, user.id, first_date, limit)
    )
    entries = result.all()
    await load_planned_servings(db, [entry for entry, _ in entries])
    return [meal_plan_entry_response(entry, recipe) for entry, recipe in entries]


@router.post("/", response_model=MealPlanEntryResponse)
async def add_meal(
    entry: MealPlanEntryCreate,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """Add a recipe to a meal slot."""
    # Validate meal_type
    valid_meal_types = ["breakfast", "lunch", "dinner", "snack"]
    if entry.meal_type.lower() not in valid_meal_types:
        raise HTTPException(
            status_code=400, 
            detail=f"Invalid meal_type. Must be one of: {', '.join(valid_meal_types)}"
        )
    
    recipe = await get_accessible_recipe(db, entry.recipe_id, user)
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    recipe_title = recipe.extracted.get("title") if recipe.extracted else entry.recipe_title

    # Creation remains available while code deploys ahead of expansion 053.
    # The response reports persisted legacy behavior until scaling is supported.
    planned = None
    if entry.planned_servings is not None and await supports_planned_servings(db):
        planned = entry.planned_servings
    new_entry = MealPlanEntry(
        user_id=user.id,
        date=entry.date,
        meal_type=entry.meal_type.lower(),
        recipe_id=entry.recipe_id,
        recipe_title=recipe_title or entry.recipe_title,
        recipe_thumbnail=entry.recipe_thumbnail,
        notes=entry.notes,
        servings=entry.servings,
        planned_servings=planned,
    )
    
    db.add(new_entry)
    await db.commit()
    await db.refresh(new_entry)
    await load_planned_servings(db, [new_entry])
    
    return meal_plan_entry_response(new_entry, recipe)


@router.put("/{entry_id}", response_model=MealPlanEntryResponse)
async def update_meal(
    entry_id: UUID,
    update: MealPlanEntryUpdate,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """Update a meal plan entry (e.g., change date, notes, servings)."""
    result = await db.execute(
        select(MealPlanEntry).where(
            MealPlanEntry.id == entry_id,
            MealPlanEntry.user_id == user.id
        )
    )
    entry = result.scalar_one_or_none()
    
    if not entry:
        raise HTTPException(status_code=404, detail="Meal plan entry not found")
    recipe = await get_accessible_recipe(db, entry.recipe_id, user)
    if recipe is None:
        raise HTTPException(status_code=404, detail="Meal plan entry not found")
    
    if update.meal_type is not None:
        valid_meal_types = ["breakfast", "lunch", "dinner", "snack"]
        if update.meal_type.lower() not in valid_meal_types:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid meal_type. Must be one of: {', '.join(valid_meal_types)}"
            )
        entry.meal_type = update.meal_type.lower()
    if update.date is not None:
        entry.date = update.date
    if update.notes is not None:
        entry.notes = update.notes
    await require_planned_servings(db, update.planned_servings)
    if update.planned_servings is not None:
        entry.planned_servings = update.planned_servings
    if update.servings is not None:
        entry.servings = update.servings
    
    await db.commit()
    await db.refresh(entry)
    await load_planned_servings(db, [entry])
    
    return meal_plan_entry_response(entry, recipe)


@router.delete("/{entry_id}")
async def delete_meal(
    entry_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """Remove a recipe from the meal plan."""
    result = await db.execute(
        select(MealPlanEntry).where(
            MealPlanEntry.id == entry_id,
            MealPlanEntry.user_id == user.id
        )
    )
    entry = result.scalar_one_or_none()
    
    if not entry:
        raise HTTPException(status_code=404, detail="Meal plan entry not found")
    
    await db.delete(entry)
    await db.commit()
    
    return {"message": "Meal removed from plan", "id": str(entry_id)}


@router.delete("/day/{target_date}")
async def clear_day(
    target_date: date,
    meal_type: Optional[str] = Query(default=None, description="Clear only this meal type"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """Clear all meals for a specific day (or just one meal type)."""
    query = delete(MealPlanEntry).where(
        MealPlanEntry.user_id == user.id,
        MealPlanEntry.date == target_date
    )
    
    if meal_type:
        query = query.where(MealPlanEntry.meal_type == meal_type.lower())
    
    result = await db.execute(query.returning(MealPlanEntry.id))
    deleted_ids = result.scalars().all()
    await db.commit()
    
    return {
        "message": f"Cleared {len(deleted_ids)} meals from {target_date}",
        "count": len(deleted_ids)
    }


def _meal_items(entry, recipe):
    """What one planned meal needs, in the servings it's planned for."""
    items = []
    if not recipe or not recipe.extracted:
        return items
    for component in recipe.extracted.get("components", []):
        for ingredient in component.get("ingredients", []):
            quantity, unscaled = scaled_plan_quantity(
                _normalized_quantity(ingredient.get("quantity")),
                getattr(entry, "planned_servings", None), recipe.extracted.get("servings"),
            )
            unit = ingredient.get("unit")
            items.append(dict(name=str(ingredient.get("name") or "Unknown"), quantity=quantity,
                unit=unit if isinstance(unit, str) else None, notes=ingredient.get("notes"),
                recipe_id=str(entry.recipe_id), recipe_title=entry.recipe_title, unscaled=unscaled))
    return items


async def plan_grocery_preview(request, db, user, grocery_list=None, recipes=None):
    """`recipes` is filled with the ones it loads, for `grocery_still_needed`."""
    grocery_list = grocery_list or await get_or_create_user_list(db, user)
    result = await db.execute(select(MealPlanEntry).where(
        MealPlanEntry.user_id == user.id, MealPlanEntry.date >= request.start_date,
        MealPlanEntry.date <= request.end_date,
    ).order_by(MealPlanEntry.date, MealPlanEntry.id))
    entries = result.scalars().all()
    await load_planned_servings(db, entries)
    recipes = {} if recipes is None else recipes
    for recipe_id in {entry.recipe_id for entry in entries}:
        recipe = await get_accessible_recipe(db, recipe_id, user)
        if recipe:
            recipes[recipe.id] = recipe
    items = []
    meals = []
    for meal, entry in enumerate(entries):
        found = _meal_items(entry, recipes.get(entry.recipe_id))
        items += found
        meals += [meal] * len(found)
    totals = {}
    for item in items:
        key = (item["name"].strip().casefold(), (item["unit"] or "").strip().casefold())
        total = totals.setdefault(key, dict(name=item["name"], unit=item["unit"], quantity=None, missing=0, uncombined=0))
        if item["quantity"] is None:
            total["missing"] += 1
        else:
            normalized, unknown = scaled_plan_quantity(item["quantity"], 1, 1)
            if unknown:
                total["uncombined"] += 1
            else:
                total["quantity"] = format_plan_quantity(
                    parse_plan_quantity(total["quantity"] or "0") + parse_plan_quantity(normalized)
                )
    lines = shopping_lines([{**item, "meal": meal} for item, meal in zip(items, meals)])
    token = hashlib.sha256(json.dumps([user.id, str(grocery_list.id), str(request.start_date), str(request.end_date), items], sort_keys=True).encode()).hexdigest()
    return dict(list_id=str(grocery_list.id), totals=list(totals.values()), lines=lines, message=f"Added {len(items)} ingredients to grocery list" if items else "No meals planned in this date range", items=items, items_added=len(items), items_missing_amount=sum(i["quantity"] is None for i in items),
                items_unscaled=sum(i["unscaled"] for i in items), recipes_processed=len(recipes), preview_token=token)


# Something checked off longer ago was bought for other meals, and is likely eaten.
CHECKED_OFF_COUNTS_FOR = timedelta(days=7)
# How far around the chosen days the same recipe's other meals are looked for.
OTHER_MEALS_WITHIN = timedelta(days=60)


async def grocery_still_needed(request, db, user, grocery_list, preview, recipes):
    """Each review line that has something on the list, and what's still missing from it."""
    rows = (await db.execute(select(GroceryItem).options(load_only(
        GroceryItem.name, GroceryItem.recipe_id, GroceryItem.recipe_title, GroceryItem.quantity, GroceryItem.unit,
        GroceryItem.notes, GroceryItem.checked, GroceryItem.created_at, GroceryItem.updated_at,
    )).where(
        GroceryItem.list_id == grocery_list.id, GroceryItem.archived.is_(False),
        or_(GroceryItem.checked.is_(False), GroceryItem.updated_at >= datetime.now(timezone.utc) - CHECKED_OFF_COUNTS_FOR),
    ).order_by(GroceryItem.created_at, GroceryItem.id))).scalars().all()
    if not rows or not preview["items"]:
        return []
    earlier, later = [], []
    recipe_ids = {item["recipe_id"] for item in preview["items"]}
    names = {recipe_name(item["recipe_title"]) for item in preview["items"]} - {""}
    wanted = {shopping_key(line["name"]) for line in preview["lines"]}
    # Other days only matter when a recipe's own row is one of these things.
    if any((row.recipe_id or row.recipe_title) and shopping_key(row.name) in wanted for row in rows):
        others = [entry for entry in (await db.execute(select(MealPlanEntry).where(
            MealPlanEntry.user_id == user.id,
            MealPlanEntry.date >= request.start_date - OTHER_MEALS_WITHIN,
            MealPlanEntry.date <= request.end_date + OTHER_MEALS_WITHIN,
            not_(MealPlanEntry.date.between(request.start_date, request.end_date)),
        ).order_by(MealPlanEntry.date, MealPlanEntry.id))).scalars().all()
            if str(entry.recipe_id) in recipe_ids or recipe_name(entry.recipe_title) in names]
        await load_planned_servings(db, others)
        recipes = dict(recipes)
        for recipe_id in {entry.recipe_id for entry in others} - recipes.keys():
            recipes[recipe_id] = await get_accessible_recipe(db, recipe_id, user)
        for entry in others:
            meal = (entry.date, _meal_items(entry, recipes[entry.recipe_id]))
            if entry.date < request.start_date:
                earlier.append(meal)
            elif entry.date > request.end_date:
                later.append(meal)
    return still_needed(preview["lines"], preview["items"], rows, earlier, later)


def _reviewed_addition(preview, skip, on_list=None):
    """The review with the unticked items left out, the rows that puts on the list, and its counts to match.

    With `on_list`, each line brings only what that says is still missing.
    """
    if skip is None:  # 3.2.2 and earlier review every ingredient on its own, and count them that way.
        return preview["items"], preview
    left_out = set(skip)
    if not left_out <= set(range(len(preview["items"]))):
        raise HTTPException(status_code=400, detail="Invalid grocery review")
    items = with_only_missing(preview, on_list or [], left_out)
    rows = list_rows(items)
    return rows, {**preview, "items": items, "items_added": len(rows),
        "items_missing_amount": sum(row["quantity"] is None for row in rows),
        "items_unscaled": sum(row["unscaled"] for row in rows),
        "message": f"Added {len(rows)} ingredient{'' if len(rows) == 1 else 's'} to grocery list"}


def _check_on_list(preview, on_list):
    """It comes back from the app, and a saved one is read again on every replay."""
    lines = preview.get("lines")
    if not isinstance(on_list, list) or not isinstance(lines, list) or not all(
        isinstance(entry, dict) and type(entry.get("line")) is int and 0 <= entry["line"] < len(lines)
        and ("still" not in entry or isinstance(entry["still"], dict) and isinstance(entry["still"].get("items"), list))
        for entry in on_list
    ) or len({entry["line"] for entry in on_list}) < len(on_list):
        raise HTTPException(status_code=400, detail="Invalid grocery review")


def _adds_the_same(preview, reviewed, current, left_out):
    """Whether each ticked line still adds what was reviewed. Checking something off in the store changes nothing here."""
    then, now = ({entry["line"]: entry for entry in on_list} for on_list in (reviewed, current))
    for position, line in enumerate(preview["lines"]):
        if left_out & set(line["items"]):
            continue
        before, after = then.get(position, {}), now.get(position, {})
        enough = [bool(entry.get("same_recipes") or entry.get("unsure")) for entry in (before, after)]
        # It got there since. Someone who ticked a line that was already there meant to.
        if before.get("still") != after.get("still") or enough == [False, True]:
            return False
    return True


@router.post("/to-grocery/preview")
async def preview_plan_grocery(request: AddToGroceryRequest, db: AsyncSession = Depends(get_db), user: ClerkUser = Depends(get_current_user)):
    """Read-only review of the same quantities the final addition will use."""
    grocery_list = await get_or_create_user_list(db, user)
    recipes = {}
    preview = await plan_grocery_preview(request, db, user, grocery_list, recipes)
    # The list can change while someone reads this, so only what an addition takes from it is checked again.
    return {**preview, "on_list": await grocery_still_needed(request, db, user, grocery_list, preview, recipes)}


@router.post("/to-grocery")
async def add_plan_to_grocery(request: AddToGroceryRequest, db: AsyncSession = Depends(get_db), user: ClerkUser = Depends(get_current_user)):
    modern = request.mutation_id is not None or request.list_id is not None or request.review is not None
    if modern and not (request.mutation_id and request.list_id and request.review and request.preview_token):
        raise HTTPException(status_code=400, detail="Review this grocery addition before confirming it.")
    if request.only_missing and request.skip is None:  # Only said about joined lines, which always send `skip`.
        raise HTTPException(status_code=400, detail="Invalid grocery review")
    grocery_list = await get_or_create_user_list(db, user)  # Holds the membership/account lock.
    if modern and request.list_id != grocery_list.id:
        raise HTTPException(status_code=409, detail="Your household changed. Review this list before adding groceries.")
    grocery_list = await _lock_grocery_list(db, grocery_list.id)  # Refresh even an already loaded identity.
    if modern:
        # The exact reviewed result is carried by the client, bound to its receipt.
        # A first acceptance compares it to the authoritative calculation below.
        # Replays need no mutable recipe/plan reads or additional schema columns.
        reviewed = {key: value for key, value in request.review.items() if key != "on_list"}
        on_list = request.review.get("on_list") or [] if request.only_missing else None
        if request.only_missing:
            _check_on_list(reviewed, on_list)
        try:
            bound = [user.id, str(request.list_id), str(request.start_date), str(request.end_date), request.preview_token, reviewed]
            # Only when used, so an addition sent before this field existed can still be replayed.
            if request.skip is not None:
                bound.append(sorted(set(request.skip)))
            if request.only_missing:
                bound.append(on_list)
            serialized = json.dumps(bound, sort_keys=True, allow_nan=False)
        except (ValueError, TypeError):
            raise HTTPException(status_code=400, detail="Invalid grocery review") from None
        if len(serialized) > 500_000:
            raise HTTPException(status_code=400, detail="This grocery review is too large.")
        request_hash = hashlib.sha256(serialized.encode()).hexdigest()
        receipt = await db.get(GroceryMutationReceipt, (grocery_list.id, request.mutation_id))
        if receipt:
            if receipt.actor_user_id != user.id or receipt.operation != "add" or receipt.request_hash != request_hash:
                raise HTTPException(status_code=409, detail="This grocery addition has different ingredients. Review again.")
            return {**_reviewed_addition(reviewed, request.skip, on_list)[1], "replayed": True}
    elif request.skip is not None or request.only_missing:
        raise HTTPException(status_code=400, detail="Review this grocery addition before confirming it.")
    recipes = {}
    preview = await plan_grocery_preview(request, db, user, grocery_list, recipes)
    if request.preview_token and request.preview_token != preview["preview_token"] or modern and reviewed != preview:
        raise HTTPException(status_code=409, detail="Your plan changed. Review the ingredients again.")
    if not preview["items"]:
        return preview
    if request.only_missing:
        # Someone may have added, edited or removed some of it since. What this adds has to be what was reviewed.
        current = await grocery_still_needed(request, db, user, grocery_list, preview, recipes)
        if not _adds_the_same(preview, on_list, current, set(request.skip)):
            raise HTTPException(status_code=409, detail="Your grocery list changed. Review the ingredients again.")
        on_list = current
    else:
        on_list = None
    rows, added = _reviewed_addition(preview, request.skip, on_list)
    if not rows:
        raise HTTPException(status_code=400, detail="Choose at least one ingredient to add.")
    if modern:
        db.add(GroceryMutationReceipt(list_id=grocery_list.id, mutation_id=request.mutation_id,
            actor_user_id=user.id, operation="add", request_hash=request_hash))
    from_plan = {"added_from_plan": True} if await supports_grocery_measure(db) else {}
    if request.skip is not None:
        # The list groups by recipe id, so another copy of a recipe joins the group still to buy. Never one this
        # person can't open: a household list can hold someone else's private recipe.
        waiting = [(recipe_name(title), str(recipe_id)) for title, recipe_id in (await db.execute(
            select(GroceryItem.recipe_title, GroceryItem.recipe_id).join(Recipe, Recipe.id == GroceryItem.recipe_id).where(
                GroceryItem.list_id == grocery_list.id, GroceryItem.archived.is_(False), GroceryItem.checked.is_(False),
                *accessible_recipe_conditions(user.id)).order_by(GroceryItem.created_at, GroceryItem.id))).all()]
        listed, groups = {recipe_id for _, recipe_id in waiting}, {}
        for name, recipe_id in waiting:
            groups.setdefault(name, recipe_id)
        for item in rows:
            name = recipe_name(item["recipe_title"])
            if name and item["recipe_id"] and str(item["recipe_id"]) not in listed:
                item["recipe_id"] = groups.setdefault(name, str(item["recipe_id"]))
    # The list shows the newest first, so each is a moment older than the one before it: the recipes' own order.
    added_at = datetime.now(timezone.utc)
    for position, item in enumerate(rows):
        db.add(GroceryItem(user_id=user.id, list_id=grocery_list.id, checked=False, added_by_name=user.display_name, created_at=added_at - timedelta(microseconds=position),
            **from_plan, **{key: UUID(value) if key == "recipe_id" and value else value for key, value in item.items() if key != "unscaled"}))
    grocery_list.revision = (getattr(grocery_list, "revision", 0) or 0) + 1
    await db.commit()
    return added


@router.post("/copy-week")
async def copy_week(
    source_week: date = Query(..., description="Any date in the source week"),
    target_week: date = Query(..., description="Any date in the target week"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user)
):
    """
    Copy a week's meal plan to another week.
    
    Useful for repeating a good week or planning ahead.
    """
    source_start, source_end = get_week_bounds(source_week)
    target_start, target_end = get_week_bounds(target_week)
    
    if source_start == target_start:
        raise HTTPException(status_code=400, detail="Source and target weeks are the same")
    
    # Get source week entries
    result = await db.execute(
        select(MealPlanEntry)
        .join(Recipe, Recipe.id == MealPlanEntry.recipe_id)
        .where(
            MealPlanEntry.user_id == user.id,
            MealPlanEntry.date >= source_start,
            MealPlanEntry.date <= source_end,
            *accessible_recipe_conditions(user.id),
        )
    )
    source_entries = result.scalars().all()
    await load_planned_servings(db, source_entries)
    
    if not source_entries:
        return {"message": "No meals to copy from source week", "entries_copied": 0}
    
    # Calculate the day offset
    day_offset = (target_start - source_start).days
    
    # Create new entries for target week
    entries_copied = 0
    for entry in source_entries:
        new_date = entry.date + timedelta(days=day_offset)
        new_entry = MealPlanEntry(
            user_id=user.id,
            date=new_date,
            meal_type=entry.meal_type,
            recipe_id=entry.recipe_id,
            recipe_title=entry.recipe_title,
            recipe_thumbnail=entry.recipe_thumbnail,
            notes=entry.notes,
            servings=entry.servings,
        planned_servings=entry.planned_servings,
        )
        db.add(new_entry)
        entries_copied += 1
    
    await db.commit()
    
    return {
        "message": f"Copied {entries_copied} meals from {source_start} to {target_start}",
        "entries_copied": entries_copied,
        "target_week_start": target_start
    }
