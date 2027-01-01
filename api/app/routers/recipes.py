"""Recipe API endpoints - CRUD operations with user authentication."""

import hashlib
import json
import re
from copy import deepcopy
from typing import Annotated, List, Literal, Optional
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from sqlalchemy import Row, String, and_, case, cast, delete, desc, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import ClerkUser, get_current_user, get_optional_user
from app.config import get_settings
from app.cover_jobs import cover_pending_until
from app.database_invariants import next_recipe_version_number
from app.db import get_db
from app.deletion_cleanup import deletion_cleanup_worker
from app.extraction_quota import consume_extraction_quota
from app.image_validation import ImageValidationError, ValidatedImage, validate_image_bytes
from app.media_lifecycle import acquire_recipe_media_lock
from app.models.deletion import DeletionCleanupJob
from app.models.meal_plan import MealPlanEntry
from app.models.recipe import (
    CollectionRecipe,
    ExtractionJob,
    Recipe,
    RecipeNote,
    RecipeVersion,
    SavedRecipe,
)
from app.models.schemas import (
    IngredientMatchResult,
    IngredientSearchResponse,
    RecipeExtracted,
    RecipeListItem,
    RecipeResponse,
)
from app.moderation import is_publicly_viewable, public_recipe_conditions
from app.public_identity import public_contributor_id, visible_recipe_user_id
from app.publishing import require_current_publishing_disclosure
from app.recipe_corrections import build_recipe_correction_event
from app.recipe_derived_data import (
    ensure_derived_metadata,
    invalidate_changed_inputs,
    mark_fresh,
)
from app.recipe_estimates import (
    QuantityEstimate,
    SiteSuggestion,
    drop_site_suggestions,
    normalize_recipe_estimates,
    preserve_unchanged_estimates,
    source_is_incomplete,
)
from app.recipe_review import (
    apply_recipe_review,
    assess_recipe_review,
    evidence_source_method,
    evidence_source_provenance,
    evidence_user_verified_paths,
    evidence_uses_field_review,
    evidence_was_user_reviewed,
    reject_shared_copy_publish,
    require_recipe_publishable,
    review_response_fields,
    reviewable_recipe_paths,
    validate_resolved_issue_ids,
)
from app.recipe_visibility import new_recipe_is_public
from app.services.extraction_confidence import normalize_extraction_confidence
from app.services.nutrition import (
    NutritionUnavailable,
    enrich_nutrition,
    ingredients_for_nutrition,
    nutrition_fingerprint,
    sanitized_nutrition,
)
from app.services.recipe_costs import (
    PENDING_FIELD,
    cost_estimate_pending_until,
    finish_recipe_cost,
    prepare_recipe_cost,
)
from app.services.storage import storage_service
from app.services.video import video_service
from app.source_urls import canonicalize_source

MAX_RECIPE_UPLOAD_BYTES = 10 * 1024 * 1024
settings = get_settings()


def preserve_current_thumbnail(
    extracted: dict,
    thumbnail_url: str | None,
) -> dict:
    """Restore recipe content without reviving a stale historical image URL."""
    restored = deepcopy(extracted)
    media = restored.get("media")
    if not isinstance(media, dict):
        media = {}
    media["thumbnail"] = thumbnail_url
    restored["media"] = media
    return restored


def normalized_recipe_extracted(recipe: Recipe) -> dict:
    """
    Normalize recipe data to ensure all required fields have valid values.
    This prevents validation errors when returning recipes.
    """
    if not recipe.extracted:
        return {}

    extracted = dict(recipe.extracted)
    if source_is_incomplete(extracted, extraction_method=recipe.extraction_method):
        extracted["sourceIncomplete"] = True
    extracted = normalize_recipe_estimates(
        extracted, clean_import_notes=recipe.extraction_method not in (None, "manual"),
        infer_source_incomplete=False,
    )

    # Ensure nutrition has proper structure
    nutrition = extracted.get("nutrition")
    if not nutrition or not isinstance(nutrition, dict):
        extracted["nutrition"] = {"perServing": {}, "total": {}}
    elif not nutrition.get("perServing") or not nutrition.get("total"):
        extracted["nutrition"] = {
            **nutrition,
            "perServing": nutrition.get("perServing") or {},
            "total": nutrition.get("total") or {}
        }

    # Ensure times has proper structure
    if extracted.get("times") is None:
        extracted["times"] = {}

    result = ensure_derived_metadata(extracted)
    entry = result["derivedData"]["nutrition"]
    if entry["status"] == "unavailable" and not entry.get("reason"):
        if result.get("sourceIncomplete") is True:
            entry.update(errorCode="incomplete_recipe", reason="Complete the ingredient list before estimating nutrition.")
        elif not ingredients_for_nutrition(result):
            entry.update(errorCode="missing_ingredients", reason="Add ingredients before estimating nutrition.")
    return result


def generate_change_summary(old_extracted: dict, new_extracted: dict, *, removed_photo: bool = False) -> str:
    """
    Compare old and new recipe data to generate a detailed human-readable change summary.

    Shows specific changes like:
    - Title: "Old" → "New"
    - Modified: ingredient name
    - Added: 2 ingredients
    - Removed: 1 step
    """
    if not old_extracted or not new_extracted:
        return "Recipe updated"

    changes = []

    # Compare title
    old_title = old_extracted.get("title", "")
    new_title = new_extracted.get("title", "")
    if old_title != new_title:
        # Truncate long titles
        old_short = old_title[:30] + "..." if len(old_title) > 30 else old_title
        new_short = new_title[:30] + "..." if len(new_title) > 30 else new_title
        changes.append(f'Title: "{old_short}" → "{new_short}"')

    # Compare servings
    old_servings = old_extracted.get("servings")
    new_servings = new_extracted.get("servings")
    if old_servings != new_servings:
        changes.append(f"Servings: {old_servings or 'none'} → {new_servings or 'none'}")

    # Compare times
    old_times = old_extracted.get("times") or {}
    new_times = new_extracted.get("times") or {}
    if old_times != new_times:
        time_changes = []
        for key, label in [("prep", "prep"), ("cook", "cook"), ("total", "total")]:
            if old_times.get(key) != new_times.get(key):
                time_changes.append(label)
        if time_changes:
            changes.append(f"Times: {', '.join(time_changes)}")

    # Compare ingredients in detail
    old_ingredients = old_extracted.get("ingredients", [])
    new_ingredients = new_extracted.get("ingredients", [])
    if old_ingredients != new_ingredients:
        ingredient_changes = _compare_ingredients(old_ingredients, new_ingredients)
        changes.extend(ingredient_changes)

    # Compare steps in detail
    old_steps = old_extracted.get("steps", [])
    new_steps = new_extracted.get("steps", [])
    if old_steps != new_steps:
        step_changes = _compare_steps(old_steps, new_steps)
        changes.extend(step_changes)

    # Compare notes
    old_notes = old_extracted.get("notes") or ""
    new_notes = new_extracted.get("notes") or ""
    if old_notes != new_notes:
        if not old_notes and new_notes:
            changes.append("Added notes")
        elif old_notes and not new_notes:
            changes.append("Removed notes")
        else:
            changes.append("Modified notes")

    if removed_photo:
        changes.append("Removed photo")

    # Compare tags
    old_tags = set(old_extracted.get("tags") or [])
    new_tags = set(new_extracted.get("tags") or [])
    if old_tags != new_tags:
        added_tags = new_tags - old_tags
        removed_tags = old_tags - new_tags
        if added_tags:
            changes.append(f"Added tags: {', '.join(list(added_tags)[:3])}")
        if removed_tags:
            changes.append(f"Removed tags: {', '.join(list(removed_tags)[:3])}")

    # Compare nutrition
    old_nutrition = old_extracted.get("nutrition", {}).get("perServing", {})
    new_nutrition = new_extracted.get("nutrition", {}).get("perServing", {})
    if old_nutrition != new_nutrition:
        changes.append("Updated nutrition info")

    if not changes:
        return "Minor updates"

    # Join with newlines for readability (up to 5 changes shown)
    if len(changes) > 5:
        return "\n".join(changes[:5]) + f"\n... and {len(changes) - 5} more changes"
    return "\n".join(changes)


def _compare_ingredients(old_ingredients: list, new_ingredients: list) -> list:
    """Compare ingredient lists and return detailed changes."""
    changes = []

    # Build lookup by name for comparison
    old_by_name = {ing.get("name", "").lower(): ing for ing in old_ingredients}
    new_by_name = {ing.get("name", "").lower(): ing for ing in new_ingredients}

    old_names = set(old_by_name.keys())
    new_names = set(new_by_name.keys())

    # Find added ingredients
    added = new_names - old_names
    if added:
        if len(added) == 1:
            name = list(added)[0]
            # Find the actual name with proper casing
            for ing in new_ingredients:
                if ing.get("name", "").lower() == name:
                    changes.append(f"Added ingredient: {ing.get('name')}")
                    break
        else:
            changes.append(f"Added {len(added)} ingredients")

    # Find removed ingredients
    removed = old_names - new_names
    if removed:
        if len(removed) == 1:
            name = list(removed)[0]
            for ing in old_ingredients:
                if ing.get("name", "").lower() == name:
                    changes.append(f"Removed ingredient: {ing.get('name')}")
                    break
        else:
            changes.append(f"Removed {len(removed)} ingredients")

    # Find modified ingredients (same name but different details)
    common = old_names & new_names
    modified_count = 0
    modified_example = None
    for name in common:
        old_ing = old_by_name[name]
        new_ing = new_by_name[name]
        if old_ing != new_ing:
            modified_count += 1
            if modified_example is None:
                # Find the actual ingredient name with proper casing
                for ing in new_ingredients:
                    if ing.get("name", "").lower() == name:
                        modified_example = ing.get("name")
                        break

    if modified_count > 0:
        if modified_count == 1 and modified_example:
            changes.append(f"Modified ingredient: {modified_example}")
        else:
            changes.append(f"Modified {modified_count} ingredients")

    return changes


def _compare_steps(old_steps: list, new_steps: list) -> list:
    """Compare step lists and return detailed changes."""
    changes = []

    old_count = len(old_steps)
    new_count = len(new_steps)

    if new_count > old_count:
        changes.append(f"Added {new_count - old_count} step(s)")
    elif new_count < old_count:
        changes.append(f"Removed {old_count - new_count} step(s)")

    # Check for modified steps (comparing by position)
    min_count = min(old_count, new_count)
    modified_steps = []
    for i in range(min_count):
        if old_steps[i] != new_steps[i]:
            modified_steps.append(i + 1)  # 1-indexed for display

    if modified_steps:
        if len(modified_steps) <= 3:
            changes.append(f"Modified step(s): {', '.join(map(str, modified_steps))}")
        else:
            changes.append(f"Modified {len(modified_steps)} steps")

    return changes


async def create_recipe_version(
    db: AsyncSession,
    recipe: Recipe,
    change_type: str,
    user_id: str,
    change_summary: str = None,
    new_extracted: dict = None,
    removed_photo: bool = False,
) -> RecipeVersion:
    """
    Create a new version snapshot of a recipe.

    Args:
        db: Database session
        recipe: The recipe to snapshot (current state before changes)
        change_type: Type of change ('initial', 'edit', 're-extract')
        user_id: ID of user making the change
        change_summary: Optional description of what changed (auto-generated if new_extracted provided)
        new_extracted: The new extracted data (for generating change summary)
        removed_photo: Whether this change takes the recipe's photo away

    Returns:
        The created RecipeVersion
    """
    next_version = await next_recipe_version_number(db, recipe.id)
    await db.refresh(recipe)

    # Auto-generate change summary if new_extracted is provided
    if change_summary is None and new_extracted is not None:
        change_summary = generate_change_summary(
            recipe.extracted if recipe.extracted else {},
            new_extracted,
            removed_photo=removed_photo and bool(recipe.thumbnail_url),
        )
    elif change_summary is None:
        change_summary = f"Recipe {change_type}"

    # Create the version
    version = RecipeVersion(
        recipe_id=recipe.id,
        version_number=next_version,
        extracted=dict(recipe.extracted) if recipe.extracted else {},
        thumbnail_url=recipe.thumbnail_url,
        review_state=recipe.review_state,
        extraction_evidence=recipe.extraction_evidence,
        content_revision=recipe.content_revision,
        change_type=change_type,
        change_summary=change_summary,
        created_by=user_id,
    )
    db.add(version)

    return version


# Each word adds a few LIKE clauses; a pasted paragraph shouldn't turn into hundreds of them.
MAX_SEARCH_TOKENS = 8


def search_tokens(q: str) -> list[str]:
    """Lower-cased words of a search query, all of which must match (first MAX_SEARCH_TOKENS only)."""
    return q.lower().split()[:MAX_SEARCH_TOKENS]


router = APIRouter(prefix="/api/recipes", tags=["recipes"])


# Paginated response model
class PaginatedRecipes(BaseModel):
    """Paginated response for recipe lists."""
    items: List[RecipeListItem]
    total: int
    limit: int
    offset: int
    has_more: bool

    model_config = ConfigDict(from_attributes=True)


class RecipeUpdate(BaseModel):
    """Request to update a recipe (partial update - old style)."""
    title: Optional[str] = None
    servings: Optional[int] = None
    notes: Optional[str] = None
    tags: Optional[list[str]] = None
    is_public: Optional[bool] = None


class RecipeSharingUpdate(BaseModel):
    """Explicit sharing state avoids accidental double-toggle races."""
    is_public: bool


class ManualIngredient(BaseModel):
    """Ingredient for manual recipe entry."""
    name: str
    quantity: Optional[str] = None
    unit: Optional[str] = None
    notes: Optional[str] = None
    estimatedCost: Optional[float] = None
    quantityEstimate: Optional[QuantityEstimate] = None
    siteSuggestion: Optional[SiteSuggestion] = None


class ManualComponent(BaseModel):
    """Editable recipe section that keeps its ingredients and steps together."""
    name: str
    ingredients: List[ManualIngredient]
    steps: List[str]
    notes: Optional[str] = None


class ManualNutrition(BaseModel):
    """Nutrition data for manual recipe entry."""
    calories: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    protein: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    carbs: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    fat: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    fiber: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    sugar: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    sodium: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)


# One piece per item. Left out by app versions without the field, which must not clear what a recipe has.
EquipmentInput = Annotated[Optional[List[str]], Field(default=None, max_length=200)]


def _clean_equipment(items: list[str]) -> list[str]:
    return [item for item in (value.strip() for value in items) if item]


class RecipeEdit(BaseModel):
    """Full recipe edit request with component-aware and legacy inputs."""
    title: str
    servings: Optional[int] = None
    prep_time: Optional[str] = None
    cook_time: Optional[str] = None
    total_time: Optional[str] = None
    components: Optional[List[ManualComponent]] = None
    ingredients: Optional[List[ManualIngredient]] = None
    steps: Optional[List[str]] = None
    equipment: EquipmentInput
    notes: Optional[str] = None
    tags: Optional[List[str]] = None
    is_public: Optional[bool] = None
    # Takes the recipe's own photo away. Phones that don't know about it never send it, and a new photo wins over it.
    remove_photo: bool = False
    nutrition: Optional[ManualNutrition] = None
    nutrition_total: Optional[ManualNutrition] = None
    nutrition_serving_basis: Optional[Literal["source", "recipe_servings", "whole_recipe"]] = None
    nutrition_assumptions: list[str] = Field(default_factory=list, max_length=100)
    nutrition_recalculated: bool = False
    nutrition_model: Optional[str] = None
    review_content_revision: Optional[int] = Field(default=None, ge=1)
    verified_paths: Optional[List[str]] = Field(default=None, max_length=500)
    resolved_issue_ids: Optional[List[str]] = Field(default=None, max_length=10)

    @model_validator(mode="after")
    def validate_edit_contract(self) -> "RecipeEdit":
        """Validate the review pair and any recalculated nutrition claim."""
        if (self.review_content_revision is None) != (self.verified_paths is None):
            raise ValueError(
                "review_content_revision and verified_paths must be supplied together"
            )
        if self.resolved_issue_ids is not None and self.review_content_revision is None:
            raise ValueError("resolved_issue_ids requires review_content_revision and verified_paths")
        for issue_id in self.resolved_issue_ids or []:
            if not re.fullmatch(r"source-warning:[0-9a-f]{24}", issue_id):
                raise ValueError(f"invalid recipe review issue ID: {issue_id}")
        for path in self.verified_paths or []:
            if len(path) > 160 or not re.fullmatch(
                r"(?:title|servings|times\.(?:prep|cook|total)|"
                r"components\.\d+\.(?:steps\.\d+|"
                r"ingredients\.\d+\.(?:name|quantity|unit)))",
                path,
            ):
                raise ValueError(f"invalid recipe review path: {path}")
        # Empty JSON objects from older mobile clients represent absent values,
        # not an all-null per-serving replacement ahead of valid dish totals.
        for field in ("nutrition", "nutrition_total"):
            value = getattr(self, field)
            if value is not None and not any(item is not None for item in value.model_dump().values()):
                setattr(self, field, None)
        if self.nutrition_recalculated and self.nutrition is None and self.nutrition_total is None:
            raise ValueError("nutrition is required when nutrition_recalculated is true")
        if self.nutrition_recalculated and (self.nutrition is not None or self.nutrition_total is not None):
            replacement = self.nutrition or self.nutrition_total
            values = (replacement.calories, replacement.protein, replacement.carbs, replacement.fat)
            if any(value is None for value in values):
                raise ValueError(
                    "calories, protein, carbs, and fat are required for recalculated nutrition"
                )
        return self


def _review_paths_for_edit(edit: RecipeEdit, recipe: Recipe) -> set[str] | None:
    """Validate the optimistic review revision while preserving old clients."""

    if edit.verified_paths is None:
        return None
    current_revision = int(recipe.content_revision or 1)
    if edit.review_content_revision != current_revision:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "STALE_RECIPE_REVIEW",
                "message": "This recipe changed after review started. Reload it before saving.",
                "content_revision": current_revision,
            },
        )
    if edit.resolved_issue_ids:
        validate_resolved_issue_ids(
            edit.resolved_issue_ids,
            extracted=recipe.extracted or {},
            evidence=recipe.extraction_evidence,
        )
    return set(edit.verified_paths)


class ManualRecipeCreate(BaseModel):
    """Request to create a manual recipe."""
    title: str
    servings: Optional[int] = None
    prep_time: Optional[str] = None
    cook_time: Optional[str] = None
    total_time: Optional[str] = None
    ingredients: List[ManualIngredient]
    steps: List[str]
    # The recipe's parts. When sent, they are the recipe, and the flat lists above are only for an older API.
    components: Optional[List[ManualComponent]] = None
    equipment: EquipmentInput
    notes: Optional[str] = None
    tags: Optional[List[str]] = None
    # Omitted: the account's default for new recipes applies.
    is_public: Optional[bool] = None
    nutrition: Optional[ManualNutrition] = None
    nutrition_total: Optional[ManualNutrition] = None
    nutrition_serving_basis: Optional[Literal["source", "recipe_servings", "whole_recipe"]] = None
    nutrition_assumptions: list[str] = Field(default_factory=list, max_length=100)
    nutrition_source_serving_size: str | None = Field(default=None, max_length=200)
    nutrition_source_per_serving: ManualNutrition | None = None
    source_type: Optional[Literal["manual", "photo", "text"]] = "manual"


def _serialize_edit_components(edit: RecipeEdit) -> list[dict]:
    """Serialize canonical components while accepting the previous flat client."""
    def serialize_ingredient(ingredient: ManualIngredient) -> dict:
        value = ingredient.model_dump()
        for optional in ("quantityEstimate", "siteSuggestion"):
            if optional not in ingredient.model_fields_set:
                value.pop(optional, None)
        value.pop("estimatedCost", None)  # Older clients can echo prices for an edited amount.
        return value

    if edit.components is not None:
        components = [
            {
                "name": component.name,
                "ingredients": [serialize_ingredient(item) for item in component.ingredients],
                "steps": component.steps,
                "notes": component.notes,
            }
            for component in edit.components
        ]
    else:
        components = [
            {
                "name": "Main",
                "ingredients": [serialize_ingredient(ingredient) for ingredient in (edit.ingredients or [])],
                "steps": edit.steps or [],
                "notes": None,
            }
        ]

    return components


def _build_edited_extracted(
    old_extracted: dict,
    edit: RecipeEdit,
    *,
    thumbnail_url: str | None = None,
    extraction_method: str | None = None,
) -> dict:
    """Build an edited recipe without flattening component associations."""
    components = _serialize_edit_components(edit)
    ingredients = [item for component in components for item in component["ingredients"]]
    steps = [item for component in components for item in component["steps"]]
    old_nutrition = old_extracted.get("nutrition") or {}
    old_per_serving = old_nutrition.get("perServing") or {}

    new_extracted = {
        "title": edit.title,
        "sourceUrl": old_extracted.get("sourceUrl", ""),
        "servings": edit.servings,
        "times": {"prep": edit.prep_time, "cook": edit.cook_time, "total": edit.total_time},
        "components": components,
        # Keep flattened fields synchronized for older app versions and search.
        "ingredients": ingredients,
        "steps": steps,
        "equipment": old_extracted.get("equipment", []) if edit.equipment is None else _clean_equipment(edit.equipment),
        "notes": edit.notes,
        "tags": edit.tags or [],
        "mealTypes": old_extracted.get("mealTypes", []),
        "media": (
            {"thumbnail": thumbnail_url}
            if thumbnail_url is not None
            else {"thumbnail": None}
            if edit.remove_photo
            else old_extracted.get("media", {"thumbnail": None})
        ),
        "totalEstimatedCost": old_extracted.get("totalEstimatedCost"),
        "costLocation": old_extracted.get("costLocation", ""),
        "nutrition": {
            "perServing": {
                "calories": edit.nutrition.calories if edit.nutrition else old_per_serving.get("calories"),
                "protein": edit.nutrition.protein if edit.nutrition else old_per_serving.get("protein"),
                "carbs": edit.nutrition.carbs if edit.nutrition else old_per_serving.get("carbs"),
                "fat": edit.nutrition.fat if edit.nutrition else old_per_serving.get("fat"),
                "fiber": edit.nutrition.fiber if edit.nutrition else (None if edit.nutrition_recalculated else old_per_serving.get("fiber")),
                "sugar": edit.nutrition.sugar if edit.nutrition else (None if edit.nutrition_recalculated else old_per_serving.get("sugar")),
                "sodium": edit.nutrition.sodium if edit.nutrition else (None if edit.nutrition_recalculated else old_per_serving.get("sodium")),
            },
            "total": edit.nutrition_total.model_dump(exclude_none=True) if edit.nutrition_total else ({} if edit.nutrition_recalculated else old_nutrition.get("total") or {}),
            "servingBasis": edit.nutrition_serving_basis or old_nutrition.get("servingBasis"),
            "servingsUsed": edit.servings if edit.nutrition_recalculated else old_nutrition.get("servingsUsed"),
            "assumptions": edit.nutrition_assumptions if edit.nutrition_recalculated else old_nutrition.get("assumptions") or [],
        },
    }
    if not any(value is not None for value in new_extracted["nutrition"]["perServing"].values()):
        new_extracted["nutrition"]["perServing"] = {}
    # Keep the publisher portion attached to unchanged nutrition, including
    # edits from older clients that do not send these optional provenance fields.
    unchanged_nutrition = (
        {key: value for key, value in new_extracted["nutrition"]["perServing"].items() if value is not None}
        == {key: value for key, value in old_per_serving.items() if value is not None}
        and new_extracted["nutrition"]["total"] == (old_nutrition.get("total") or {})
    )
    if not edit.nutrition_recalculated and unchanged_nutrition:
        for key in ("sourceServingSize", "sourcePerServing"):
            if key in old_nutrition:
                new_extracted["nutrition"][key] = deepcopy(old_nutrition[key])
    if edit.nutrition_total and not edit.nutrition and edit.nutrition_recalculated:
        new_extracted["nutrition"]["perServing"] = {}
    estimate_basis = dict(old_extracted)
    if source_is_incomplete(old_extracted, extraction_method=extraction_method):
        estimate_basis["sourceIncomplete"] = True
    new_extracted = preserve_unchanged_estimates(estimate_basis, new_extracted)
    if old_extracted.get("sharedCopy"):
        # A saved copy keeps its "Shared by" credit through edits.
        new_extracted["sharedCopy"] = old_extracted["sharedCopy"]
    new_extracted = invalidate_changed_inputs(
        old_extracted,
        new_extracted,
        nutrition_recalculated=edit.nutrition_recalculated,
        nutrition_model=edit.nutrition_model,
    )
    return prepare_recipe_cost(new_extracted, old_extracted, extraction_method=extraction_method)


def recipe_card_columns():
    """Project card/review inputs in PostgreSQL, before asyncpg decodes JSON.

    Keep missing keys and explicit JSON null distinct. Legacy diagnostic notes
    remain available whenever the existing review code may inspect them,
    including a source method recovered from persisted evidence.
    """
    fields = func.jsonb_each(Recipe.extracted).table_valued("key", "value")
    needs_notes = or_(
        and_(Recipe.extraction_method.is_not(None), Recipe.extraction_method != "manual"),
        and_(Recipe.extraction_method.is_(None), Recipe.review_state.is_not(None),
             Recipe.extraction_evidence.is_not(None)),
    )
    projected = (
        select(func.jsonb_object_agg(fields.c.key, fields.c.value))
        .where(or_(
            fields.c.key.in_((
                "title", "servings", "times", "tags", "mealTypes", "sourceIncomplete",
                "components", "ingredients", "steps", "lowConfidence", "confidenceWarning",
            )),
            and_(fields.c.key == "notes", needs_notes),
        ))
        .correlate(Recipe)
        .scalar_subquery()
    )
    extracted = case(
        (func.jsonb_typeof(Recipe.extracted) == "object",
         func.coalesce(projected, cast({}, JSONB))),
        else_=Recipe.extracted,
    ).label("extracted")
    return (
        Recipe.id, Recipe.user_id, Recipe.source_url, Recipe.source_type,
        Recipe.thumbnail_url, Recipe.extraction_method, Recipe.extraction_quality,
        Recipe.has_audio_transcript, Recipe.created_at, Recipe.is_public,
        Recipe.extractor_display_name, Recipe.moderation_status, Recipe.review_state,
        Recipe.extraction_evidence, Recipe.content_revision, extracted,
    )


def recipe_to_list_item(
    recipe: Recipe | Row,
    viewer_user_id: str | None = None,
    *,
    is_saved: bool | None = None,
) -> RecipeListItem:
    """Convert Recipe model to RecipeListItem schema."""
    extracted = recipe.extracted or {}
    times = extracted.get("times") or {}

    is_owner = bool(recipe.user_id and recipe.user_id == viewer_user_id)
    return RecipeListItem(
        id=recipe.id,
        title=extracted.get("title", "Untitled Recipe"),
        source_url=recipe.source_url,
        source_type=recipe.source_type,
        thumbnail_url=storage_service.thumbnail_delivery_url(
            recipe.thumbnail_url,
            variant="list",
        ),
        extraction_quality=recipe.extraction_quality,
        has_audio_transcript=recipe.has_audio_transcript or False,
        tags=extracted.get("tags", []),
        meal_types=extracted.get("mealTypes", []),
        servings=extracted.get("servings"),
        total_time=times.get("total"),
        created_at=recipe.created_at,
        is_public=recipe.is_public and not source_is_incomplete(
            extracted, extraction_method=recipe.extraction_method
        ),
        user_id=visible_recipe_user_id(recipe.user_id, viewer_user_id),
        contributor_id=public_contributor_id(recipe.user_id),
        is_owner=is_owner,
        is_saved=is_saved,
        extractor_display_name=recipe.extractor_display_name,
        # A moderation hold is private operational state. Owners need it to
        # understand why their recipe is absent from Discover and to appeal;
        # other viewers never receive it.
        moderation_status=recipe.moderation_status if is_owner else None,
        **{
            key: value
            for key, value in review_response_fields(recipe, include_evidence=False).items()
            if key != "extraction_evidence" and key != "content_revision"
        },
    )


async def saved_recipe_ids_for_viewer(
    db: AsyncSession,
    viewer_user_id: str | None,
    recipes: List[Recipe],
) -> set[UUID]:
    """Load one page's saved state without one request or query per card."""
    if not viewer_user_id or not recipes:
        return set()

    recipe_ids = [recipe.id for recipe in recipes]
    result = await db.execute(
        select(SavedRecipe.recipe_id).where(
            SavedRecipe.user_id == viewer_user_id,
            SavedRecipe.recipe_id.in_(recipe_ids),
        )
    )
    return set(result.scalars().all())


def recipe_to_detail_response(
    recipe: Recipe,
    viewer_user_id: str | None,
) -> RecipeResponse:
    """Shape a recipe for its viewer without leaking public-only internals."""
    response_data = {
        field_name: getattr(recipe, field_name)
        for field_name in RecipeResponse.model_fields
        if hasattr(recipe, field_name)
    }
    response_data["thumbnail_url"] = storage_service.thumbnail_delivery_url(
        recipe.thumbnail_url,
        variant="hero",
    )
    pending_until = cover_pending_until(recipe)
    response_data["thumbnail_pending"] = pending_until is not None
    response_data["thumbnail_pending_until"] = pending_until
    # Legacy rows can predate the column default and contain NULL. Keep the
    # public detail contract aligned with list responses instead of turning an
    # otherwise valid recipe into a response-validation 500.
    response_data["has_audio_transcript"] = bool(recipe.has_audio_transcript)
    response_data["extracted"] = normalized_recipe_extracted(recipe)
    is_owner = bool(recipe.user_id and recipe.user_id == viewer_user_id)
    if not is_owner:
        # Linked-site suggestions are the owner's review aids, not part of the recipe.
        drop_site_suggestions(response_data["extracted"])
    if is_owner:
        response_data["cost_estimate_pending_until"] = cost_estimate_pending_until(recipe.extracted or {})
    response = RecipeResponse.model_validate(response_data)

    return response.model_copy(
        update={
            # Extraction source text may include captions, OCR, author metadata,
            # or user-provided context. It is an owner/debug field, not part of
            # the public recipe contract.
            "raw_text": response.raw_text if is_owner else None,
            "is_public": recipe.is_public and not source_is_incomplete(recipe.extracted, extraction_method=recipe.extraction_method),
            "user_id": visible_recipe_user_id(recipe.user_id, viewer_user_id),
            "contributor_id": public_contributor_id(recipe.user_id),
            "is_owner": is_owner,
            "moderation_status": recipe.moderation_status if is_owner else None,
            **review_response_fields(recipe, include_evidence=is_owner),
        }
    )


async def _saved_recipe_response(
    db: AsyncSession, background_tasks: BackgroundTasks | None, recipe: Recipe, user_id: str, previous: dict,
) -> RecipeResponse:
    response = recipe_to_detail_response(recipe, user_id)
    marker = recipe.extracted.get(PENDING_FIELD)
    if background_tasks is not None and marker and marker != previous.get(PENDING_FIELD):
        background_tasks.add_task(finish_recipe_cost, recipe.id, user_id, marker)
        await db.rollback()  # Release the post-commit refresh transaction before background provider I/O.
    return response


async def resolve_public_contributor_filter(
    db: AsyncSession,
    contributor_id: str,
    viewer_user_id: str | None,
) -> str:
    """Resolve an opaque public contributor ID to an internal query subject."""
    if viewer_user_id and contributor_id == viewer_user_id:
        return viewer_user_id

    result = await db.execute(
        select(Recipe.user_id)
        .where(*public_recipe_conditions(viewer_user_id), Recipe.user_id.isnot(None))
        .distinct()
    )
    for candidate_user_id in result.scalars().all():
        if public_contributor_id(candidate_user_id) == contributor_id:
            return candidate_user_id

    # Clerk subjects never use this prefix. Returning a sentinel lets callers
    # keep a single SQL query that safely produces zero results.
    return "__no_public_contributor_match__"


@router.post("/manual", response_model=RecipeResponse)
async def create_manual_recipe(
    recipe_data: str = Form(..., description="JSON string of ManualRecipeCreate"),
    image: Optional[UploadFile] = File(None, description="Optional recipe image"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
    *,
    background_tasks: BackgroundTasks = None,
):
    """
    Create a recipe manually (not from video extraction).

    Accepts multipart form data with:
    - recipe_data: JSON string of the recipe details
    - image: Optional image file for the recipe thumbnail
    """
    try:
        # Parse the JSON recipe data
        data = json.loads(recipe_data)
        recipe_input = ManualRecipeCreate(**data)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON in recipe_data: {e}")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid recipe data: {e}")

    validated_upload: ValidatedImage | None = None
    if image and image.filename:
        try:
            validated_upload = validate_image_bytes(
                await image.read(),
                max_bytes=MAX_RECIPE_UPLOAD_BYTES,
                declared_content_type=image.content_type,
            )
        except ImageValidationError as e:
            raise HTTPException(status_code=422, detail=str(e)) from e

    # Build the extracted JSONB structure to match extracted recipes
    parts = recipe_input.components or [
        ManualComponent(name="Main", ingredients=recipe_input.ingredients, steps=recipe_input.steps)
    ]
    components = [
        {
            "name": part.name.strip() or "Main",
            "ingredients": [
                {
                    "name": ing.name,
                    "quantity": ing.quantity,
                    "unit": ing.unit,
                    "notes": ing.notes,
                    **({"quantityEstimate": ing.quantityEstimate.model_dump()} if ing.quantityEstimate else {}),
                }
                for ing in part.ingredients
            ],
            "steps": part.steps,
            **({"notes": part.notes.strip()} if part.notes and part.notes.strip() else {}),
        }
        for part in parts
    ]

    extracted = {
        "title": recipe_input.title,
        "sourceUrl": "",  # Manual recipes don't have a source URL
        "servings": recipe_input.servings,
        "times": {
            "prep": recipe_input.prep_time,
            "cook": recipe_input.cook_time,
            "total": recipe_input.total_time,
        },
        "components": components,
        # Kept flat too, for older app versions and search.
        "ingredients": [ing for part in components for ing in part["ingredients"]],
        "steps": [step for part in components for step in part["steps"]],
        "equipment": _clean_equipment(recipe_input.equipment or []),
        "notes": recipe_input.notes,
        "tags": recipe_input.tags or [],
        "media": {"thumbnail": None},
        "totalEstimatedCost": None,
        "costLocation": "",
        "nutrition": {
            "perServing": {
                "calories": recipe_input.nutrition.calories if recipe_input.nutrition else None,
                "protein": recipe_input.nutrition.protein if recipe_input.nutrition else None,
                "carbs": recipe_input.nutrition.carbs if recipe_input.nutrition else None,
                "fat": recipe_input.nutrition.fat if recipe_input.nutrition else None,
                "fiber": recipe_input.nutrition.fiber if recipe_input.nutrition else None,
                "sugar": recipe_input.nutrition.sugar if recipe_input.nutrition else None,
                "sodium": recipe_input.nutrition.sodium if recipe_input.nutrition else None,
            },
            "total": {
                "calories": None,
                "protein": None,
                "carbs": None,
                "fat": None,
                "fiber": None,
                "sugar": None,
                "sodium": None,
            },
        },
    }
    extracted = mark_fresh(
        extracted,
        "nutrition",
        "tags",
        "times",
        source="user_provided",
    )

    if recipe_input.nutrition_total:
        extracted["nutrition"]["total"] = recipe_input.nutrition_total.model_dump(exclude_none=True)
    extracted["nutrition"].update(servingBasis=recipe_input.nutrition_serving_basis,
                                  assumptions=recipe_input.nutrition_assumptions)
    if recipe_input.nutrition_source_serving_size:
        extracted["nutrition"]["sourceServingSize"] = recipe_input.nutrition_source_serving_size
    if recipe_input.nutrition_source_per_serving:
        extracted["nutrition"]["sourcePerServing"] = recipe_input.nutrition_source_per_serving.model_dump(exclude_none=True)
    extracted = await enrich_nutrition(extracted, user_id=user.id, source="user_provided",
                                      preserve_source=recipe_input.nutrition is not None)
    # Create the recipe
    # Preserve the capture origin when an imported draft is edited before saving.
    source_type = recipe_input.source_type or "manual"
    source_metadata = {
        "manual": ("manual://user-created", "manual"),
        "photo": ("photo-upload", "ocr"),
        "text": ("manual://pasted-text", "text-ai"),
    }
    source_url, extraction_method = source_metadata[source_type]
    if source_type != "manual":
        extracted["sourceUrl"] = source_url

    new_recipe = Recipe(
        source_url=source_url,
        source_type=source_type,
        raw_text=None,
        extracted=extracted,
        thumbnail_url=None,
        extraction_method=extraction_method,
        extraction_quality=None,
        has_audio_transcript=False,
        user_id=user.id,
        extractor_display_name=user.recipe_display_name,  # Store display name for attribution
        is_public=await new_recipe_is_public(db, user.id, recipe_input.is_public),
        total_minutes=compute_total_minutes(extracted),  # Compute for SQL filtering
    )
    apply_recipe_review(new_recipe, extracted, user_reviewed=True)
    new_recipe.extracted = prepare_recipe_cost(new_recipe.extracted, {}, extraction_method=extraction_method)
    if new_recipe.is_public:
        require_recipe_publishable(new_recipe)
        await require_current_publishing_disclosure(db, user.id)

    db.add(new_recipe)
    await db.commit()
    await db.refresh(new_recipe)

    # Upload image if provided
    if validated_upload:
        s3_url = await storage_service.upload_thumbnail_from_bytes(
            validated_upload.data,
            str(new_recipe.id),
            validated_upload.content_type,
        )

        if s3_url:
            new_recipe.thumbnail_url = s3_url
            new_recipe.extracted["media"]["thumbnail"] = s3_url
            await db.commit()
            await db.refresh(new_recipe)

    return await _saved_recipe_response(db, background_tasks, new_recipe, user.id, {})


class CaptureRecipeCreate(BaseModel):
    """Request to save a recipe draft extracted from a capture input."""

    extracted: dict
    is_public: bool | None = None
    source_type: Literal["photo", "text"] = "photo"
    capture_id: UUID | None = None


class OCRRecipeCreate(BaseModel):
    """Backward-compatible request for older photo-import clients."""

    extracted: dict
    # Older clients that omit it keep the private behavior they were built for.
    is_public: bool = False


async def _replay_captured_recipe(
    db: AsyncSession,
    *,
    owner_id: str,
    capture_id: UUID,
    request_hash: str,
) -> RecipeResponse | None:
    """Replay only the owner's identical capture; never overwrite a reused key."""
    recipe = await db.scalar(select(Recipe).where(
        Recipe.user_id == owner_id,
        Recipe.capture_id == capture_id,
    ))
    if recipe is None:
        return None
    if recipe.capture_request_hash != request_hash:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This capture was already saved with different content. Open the saved recipe to edit it.",
        )
    return recipe_to_detail_response(recipe, owner_id)


async def _save_captured_recipe(
    capture_data: CaptureRecipeCreate,
    db: AsyncSession,
    user: ClerkUser,
) -> RecipeResponse:
    """Save a capture once when its caller supplies an owner-scoped retry ID."""
    request_hash = None
    if capture_data.capture_id is not None:
        try:
            request_json = json.dumps(
                capture_data.model_dump(mode="json", exclude={"capture_id"}),
                sort_keys=True, separators=(",", ":"), allow_nan=False,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Invalid extracted recipe draft",
            ) from exc
        request_hash = hashlib.sha256(request_json.encode()).hexdigest()
        replay = await _replay_captured_recipe(
            db, owner_id=user.id, capture_id=capture_data.capture_id,
            request_hash=request_hash,
        )
        if replay is not None:
            return replay
    source_metadata = {
        "photo": ("photo-upload", "ocr"),
        "text": ("manual://pasted-text", "text-ai"),
    }
    source_url, extraction_method = source_metadata[capture_data.source_type]

    # Capture payloads come from a client-controlled review draft. Re-serialize
    # through the stored-recipe schema so unknown fields (including attempts to
    # smuggle the original capture text into JSONB) cannot be persisted.
    capture_draft = normalize_recipe_estimates(
        drop_site_suggestions(deepcopy(capture_data.extracted)), clean_import_notes=True
    )
    capture_draft["sourceUrl"] = source_url
    capture_draft["nutrition"] = sanitized_nutrition(capture_draft.get("nutrition"))
    low_confidence, _ = normalize_extraction_confidence(capture_draft)
    try:
        extracted = RecipeExtracted.model_validate(capture_draft).model_dump(mode="json")
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid extracted recipe draft",
        ) from exc
    extracted = await enrich_nutrition(extracted, user_id=user.id)

    new_recipe = Recipe(
        source_url=source_url,
        source_type=capture_data.source_type,
        raw_text=None,
        extracted=extracted,
        thumbnail_url=None,
        extraction_method=extraction_method,
        extraction_quality="low" if low_confidence else "good",
        has_audio_transcript=False,
        user_id=user.id,
        capture_id=capture_data.capture_id,
        capture_request_hash=request_hash,
        extractor_display_name=user.recipe_display_name,  # Store display name for attribution
        is_public=await new_recipe_is_public(db, user.id, capture_data.is_public),
        total_minutes=compute_total_minutes(extracted),  # Compute for SQL filtering
    )
    apply_recipe_review(new_recipe, extracted)
    if new_recipe.is_public:
        require_recipe_publishable(new_recipe)
        await require_current_publishing_disclosure(db, user.id)

    db.add(new_recipe)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if capture_data.capture_id is not None and request_hash is not None:
            replay = await _replay_captured_recipe(
                db, owner_id=user.id, capture_id=capture_data.capture_id,
                request_hash=request_hash,
            )
            if replay is not None:
                return replay
        raise
    await db.refresh(new_recipe)

    print(f"✅ Captured {capture_data.source_type} recipe saved (ID: {new_recipe.id})")

    return recipe_to_detail_response(new_recipe, user.id)


@router.post("/from-capture", response_model=RecipeResponse)
async def save_captured_recipe(
    capture_data: CaptureRecipeCreate,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Save a source-aware recipe draft from the current capture flow."""
    return await _save_captured_recipe(capture_data, db, user)


@router.post("/from-ocr", response_model=RecipeResponse)
async def save_ocr_recipe(
    ocr_data: OCRRecipeCreate,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Save a photo recipe for backward compatibility with released clients."""
    return await _save_captured_recipe(
        CaptureRecipeCreate(
            extracted=ocr_data.extracted,
            is_public=ocr_data.is_public,
            source_type="photo",
        ),
        db,
        user,
    )


@router.get("/", response_model=PaginatedRecipes)
async def get_my_recipes(
    limit: int = Query(default=20, le=100, description="Max recipes to return"),
    offset: int = Query(default=0, ge=0, description="Number of recipes to skip"),
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get current user's recipes with pagination, ordered by most recent first.

    Requires authentication.
    """
    base_query = select(Recipe).where(Recipe.user_id == user.id)

    # Apply source_type filter if provided
    if source_type and source_type != 'all':
        base_query = base_query.where(Recipe.source_type == source_type)

    # Get total count
    count_result = await db.execute(select(func.count()).select_from(base_query.subquery()))
    total_count = count_result.scalar() or 0

    # Execute paginated query
    result = await db.execute(
        base_query.with_only_columns(*recipe_card_columns())
        .order_by(Recipe.created_at.desc()).offset(offset).limit(limit)
    )
    recipes = result.all()

    items = [recipe_to_list_item(r, user.id) for r in recipes]
    has_more = offset + len(items) < total_count

    return PaginatedRecipes(
        items=items,
        total=total_count,
        limit=limit,
        offset=offset,
        has_more=has_more,
    )


@router.get("/discover", response_model=PaginatedRecipes)
async def get_public_recipes(
    limit: int = Query(default=20, le=100, description="Max recipes to return"),
    offset: int = Query(default=0, ge=0, description="Number of recipes to skip"),
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram"),
    sort: str = Query(default="recent", description="Sort order: recent, random, or popular"),
    extractor_id: Optional[str] = Query(default=None, description="Filter by public contributor ID"),
    meal_type: Optional[str] = Query(default=None, description="Filter by meal type: breakfast, lunch, dinner, snack, dessert"),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Get all public recipes (the shared library) with pagination.

    Works with or without authentication.

    Sort options:
    - recent: Newest first (default)
    - random: Randomized order (changes on each request)
    - popular: Most saved recipes first

    Meal type filter:
    - breakfast, lunch, dinner, snack, dessert
    """
    viewer_user_id = user.id if user else None
    base_query = select(Recipe).where(*public_recipe_conditions(viewer_user_id))

    # Filter by opaque public contributor ID if provided.
    if extractor_id:
        resolved_extractor_id = await resolve_public_contributor_filter(
            db, extractor_id, user.id if user else None
        )
        base_query = base_query.where(Recipe.user_id == resolved_extractor_id)

    # Apply source_type filter if provided
    if source_type and source_type != 'all':
        base_query = base_query.where(Recipe.source_type == source_type)

    # Apply meal_type filter if provided (search in JSONB array)
    if meal_type and meal_type != 'all':
        base_query = base_query.where(
            Recipe.extracted["mealTypes"].contains([meal_type])
        )

    # Get total count
    count_result = await db.execute(select(func.count()).select_from(base_query.subquery()))
    total_count = count_result.scalar() or 0

    # Apply sort order
    if sort == "random":
        # Use database random function for true randomization
        # Note: For PostgreSQL, use func.random()
        ordered_query = base_query.order_by(func.random())
    elif sort == "popular":
        # Order by save count (most saved first), then by recency
        # Use a scalar subquery to count saves for each recipe
        save_count_subquery = (
            select(func.count(SavedRecipe.id))
            .where(SavedRecipe.recipe_id == Recipe.id)
            .correlate(Recipe)
            .scalar_subquery()
        )
        ordered_query = base_query.order_by(
            Recipe.is_featured.desc(),
            Recipe.featured_order.asc().nullslast(),
            desc(save_count_subquery),
            Recipe.created_at.desc()
        )
    else:
        # Curated recipes lead the default feed in administrator-defined order.
        ordered_query = base_query.order_by(
            Recipe.is_featured.desc(),
            Recipe.featured_order.asc().nullslast(),
            Recipe.created_at.desc(),
        )

    # Execute paginated query
    result = await db.execute(
        ordered_query.offset(offset).limit(limit)
    )
    recipes = result.scalars().all()

    saved_recipe_ids = await saved_recipe_ids_for_viewer(db, viewer_user_id, list(recipes))
    items = [
        recipe_to_list_item(
            recipe,
            viewer_user_id,
            is_saved=(recipe.id in saved_recipe_ids) if viewer_user_id else None,
        )
        for recipe in recipes
    ]
    has_more = offset + len(items) < total_count

    return PaginatedRecipes(
        items=items,
        total=total_count,
        limit=limit,
        offset=offset,
        has_more=has_more,
    )


@router.get("/count")
async def get_recipe_count(
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Get total number of user's recipes."""
    query = select(func.count(Recipe.id)).where(Recipe.user_id == user.id)

    if source_type and source_type != 'all':
        query = query.where(Recipe.source_type == source_type)

    result = await db.execute(query)
    count = result.scalar()
    return {"count": count or 0}


@router.get("/discover/count")
async def get_public_recipe_count(
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram"),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """Get total number of public recipes."""
    query = select(func.count(Recipe.id)).where(
        *public_recipe_conditions(user.id if user else None)
    )

    if source_type and source_type != 'all':
        query = query.where(Recipe.source_type == source_type)

    result = await db.execute(query)
    count = result.scalar()
    return {"count": count or 0}


@router.get("/discover/random", response_model=RecipeListItem)
async def get_random_recipe(
    meal_type: Optional[str] = Query(default=None, description="Filter by meal type: breakfast, lunch, dinner, snack, dessert"),
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram, manual"),
    scope: Literal["public", "library"] = Query(
        default="public",
        description="Recipe pool: public (default) or library (caller's own and saved recipes)",
    ),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Get a single random recipe from Discover (default) or the caller's library.

    Optional filters:
    - scope: public (default) or library (caller's own and saved recipes; requires sign-in)
    - meal_type: breakfast, lunch, dinner, snack, dessert
    - source_type: tiktok, youtube, instagram, manual, website

    Returns 401 if scope=library is requested without authentication.
    Returns 404 if no matching recipes found.
    """
    if scope == "library":
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sign in to pick a random recipe from your library.",
            )
        saved = select(SavedRecipe.id).where(
            SavedRecipe.recipe_id == Recipe.id,
            SavedRecipe.user_id == user.id,
        ).exists()
        visible_saved = and_(saved, *public_recipe_conditions(user.id))
        base_query = select(Recipe).where(
            or_(Recipe.user_id == user.id, visible_saved)
        )
    else:
        base_query = select(Recipe).where(
            *public_recipe_conditions(user.id if user else None)
        )

    # Apply meal_type filter if provided
    if meal_type and meal_type != 'all':
        base_query = base_query.where(
            Recipe.extracted["mealTypes"].contains([meal_type])
        )

    # Apply source_type filter if provided
    if source_type and source_type != 'all':
        base_query = base_query.where(Recipe.source_type == source_type)

    # Get a random recipe
    query = base_query.order_by(func.random()).limit(1)
    result = await db.execute(query)
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(
            status_code=404,
            detail="No recipes found matching your filters. Try removing some filters."
        )

    if scope == "library":
        saved_ids = await saved_recipe_ids_for_viewer(db, user.id, [recipe])
        return recipe_to_list_item(recipe, user.id, is_saved=recipe.id in saved_ids)

    return recipe_to_list_item(recipe, user.id if user else None)


# Recipe.total_minutes is a 32-bit Integer column, and int() refuses very long digit strings.
MAX_TOTAL_MINUTES = 2_147_483_647


def _minutes_amount(digits: str) -> int:
    """Read a run of digits; anything too long to fit the column counts as out of range."""
    return int(digits) if len(digits) <= 10 else MAX_TOTAL_MINUTES + 1


def parse_time_to_minutes(time_str: str) -> Optional[int]:
    """Parse time string like '30 minutes', '1 hour', '1h 30m' to minutes."""
    if not time_str:
        return None

    time_str = time_str.lower().strip()
    total_minutes = 0

    # Handle "X hours" or "X hour"
    import re
    hours_match = re.search(r'(?<!\d)(\d+)\s*(?:hours?|hrs?|h)', time_str)
    if hours_match:
        total_minutes += _minutes_amount(hours_match.group(1)) * 60

    # Handle "X minutes" or "X min"
    mins_match = re.search(r'(?<!\d)(\d+)\s*(?:minutes?|mins?|m(?!onth))', time_str)
    if mins_match:
        total_minutes += _minutes_amount(mins_match.group(1))

    # Handle just a number (assume minutes)
    if total_minutes == 0:
        num_match = re.search(r'(\d+)', time_str)
        if num_match:
            total_minutes = _minutes_amount(num_match.group(1))

    return total_minutes if 0 < total_minutes <= MAX_TOTAL_MINUTES else None


def compute_total_minutes(extracted: dict) -> Optional[int]:
    """
    Compute total_minutes from extracted recipe data.
    Used when creating/updating recipes to populate the total_minutes column.
    """
    if not extracted:
        return None

    # Try to get total time from extracted data
    times = extracted.get("times") or {}
    total_time = times.get("total") or extracted.get("total_time")

    if total_time:
        return parse_time_to_minutes(str(total_time))

    return None


@router.get("/search", response_model=PaginatedRecipes)
async def search_recipes(
    q: str = Query(default="", description="Search query (searches title, ingredients, tags)"),
    limit: int = Query(default=20, le=100),
    offset: int = Query(default=0, ge=0),
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram, manual"),
    time_filter: Optional[str] = Query(default=None, description="Filter by time: quick (<30min), medium (30-60min), long (60min+)"),
    tags: Optional[str] = Query(default=None, description="Comma-separated tags to filter by"),
    meal_type: Optional[str] = Query(default=None, description="Filter by meal type: breakfast, lunch, dinner, snack, dessert"),
    ownership: Literal["own", "saved", "all"] = Query(default="own"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Search and filter user's recipes with pagination.
    - Search across title, ingredients, and tags
    - Filter by source type, time, tags, and meal type
    - Returns paginated results with total count
    """
    saved = select(SavedRecipe.id).where(
        SavedRecipe.recipe_id == Recipe.id, SavedRecipe.user_id == user.id,
    ).exists()
    visible_saved = and_(saved, *public_recipe_conditions(user.id))
    scope = Recipe.user_id == user.id
    if ownership == "saved":
        scope = visible_saved
    elif ownership == "all":
        scope = or_(scope, visible_saved)
    base_query = select(Recipe).where(scope)

    # Apply meal_type filter if provided (search in JSONB array)
    if meal_type and meal_type != 'all':
        base_query = base_query.where(
            Recipe.extracted["mealTypes"].contains([meal_type])
        )

    # Every word must match, in any order and across the existing fields.
    for token in search_tokens(q):
        search_term = f"%{token}%"
        base_query = base_query.where(
            or_(
                # Search in title
                func.lower(Recipe.extracted["title"].astext).like(search_term),
                # Search in tags array (cast to text)
                Recipe.extracted["tags"].astext.ilike(search_term),
                # Search in ingredients (JSONB contains - searches nested structure)
                func.lower(func.cast(Recipe.extracted["components"], String)).like(search_term),
                # Search in instructions
                func.lower(func.cast(Recipe.extracted["steps"], String)).like(search_term),
            )
        )

    # Filter by source type
    if source_type and source_type != 'all':
        base_query = base_query.where(Recipe.source_type == source_type)

    # Filter by tags (comma-separated)
    if tags:
        tag_list = [t.strip().lower() for t in tags.split(',') if t.strip()]
        for tag in tag_list:
            base_query = base_query.where(
                func.lower(Recipe.extracted["tags"].astext).like(f"%{tag}%")
            )

    # Filter by time in SQL using the total_minutes column
    if time_filter and time_filter != 'all':
        if time_filter == 'quick':
            base_query = base_query.where(Recipe.total_minutes < 30)
        elif time_filter == 'medium':
            base_query = base_query.where(Recipe.total_minutes >= 30, Recipe.total_minutes <= 60)
        elif time_filter == 'long':
            base_query = base_query.where(Recipe.total_minutes > 60)

    # Get total count AFTER all filters are applied
    count_result = await db.execute(select(func.count()).select_from(base_query.subquery()))
    total_count = count_result.scalar() or 0

    # Execute paginated query
    result = await db.execute(
        base_query.with_only_columns(*recipe_card_columns(), saved.label("saved_by_viewer"))
        .order_by(Recipe.created_at.desc(), Recipe.id.desc()).offset(offset).limit(limit)
    )
    recipes = result.all()

    items = [recipe_to_list_item(r, user.id, is_saved=bool(r.saved_by_viewer) if ownership != "own" else None)
             for r in recipes]
    has_more = offset + len(items) < total_count

    return PaginatedRecipes(
        items=items,
        total=total_count,
        limit=limit,
        offset=offset,
        has_more=has_more,
    )


def _normalize_ingredient_name(value: object) -> str:
    """Normalize an ingredient name for stable matching and deduplication."""
    return re.sub(r"[^\w]+", " ", str(value).casefold()).strip()


def extract_ingredient_names(recipe: Recipe) -> list[str]:
    """Extract unique ingredient names, preferring canonical components."""
    extracted = recipe.extracted or {}
    components = extracted.get("components") or []

    component_names: list[str] = []
    for component in components:
        if not isinstance(component, dict):
            continue
        ingredients = component.get("ingredients") or []
        for ing in ingredients:
            name = ing.get("name") if isinstance(ing, dict) else ing
            if name:
                normalized = _normalize_ingredient_name(name)
                if normalized:
                    component_names.append(normalized)

    # The flat ingredients field is a synchronized legacy representation. It
    # must be a fallback, not an additional source, or every ingredient is
    # counted twice in match percentages.
    ingredient_names = component_names
    if not ingredient_names:
        legacy_ingredients = extracted.get("ingredients") or []
        for ing in legacy_ingredients:
            name = ing.get("name") if isinstance(ing, dict) else ing
            if name:
                normalized = _normalize_ingredient_name(name)
                if normalized:
                    ingredient_names.append(normalized)

    return list(dict.fromkeys(ingredient_names))


def _ingredient_names_overlap(first: str, second: str) -> bool:
    """Return whether either normalized phrase contains the other by words."""
    if not first or not second:
        return False
    first_pattern = rf"(?<!\w){re.escape(first)}(?!\w)"
    second_pattern = rf"(?<!\w){re.escape(second)}(?!\w)"
    return bool(re.search(first_pattern, second) or re.search(second_pattern, first))


def match_ingredients(recipe_ingredients: list[str], query_ingredients: list[str]) -> tuple[list[str], list[str]]:
    """
    Match query ingredients against recipe ingredients.
    Returns (matched_ingredients, missing_ingredients).
    Uses word-aware phrase matching, so "chicken" matches both "chicken breast"
    and "chicken thighs" without matching unrelated words such as "kitchen".
    """
    normalized_queries = list(
        dict.fromkeys(
            normalized
            for query in query_ingredients
            if (normalized := _normalize_ingredient_name(query))
        )
    )
    matched = [
        recipe_ing
        for recipe_ing in recipe_ingredients
        if any(_ingredient_names_overlap(recipe_ing, query) for query in normalized_queries)
    ]

    # Find missing ingredients (recipe ingredients not matched by any query)
    matched_set = set(matched)
    missing = [ing for ing in recipe_ingredients if ing not in matched_set]

    return matched, missing


@router.get("/search/by-ingredients", response_model=IngredientSearchResponse)
async def search_by_ingredients(
    ingredients: str = Query(..., description="Comma-separated list of ingredients to search for"),
    include_saved: bool = Query(default=True, description="Include saved recipes from other users"),
    include_public: bool = Query(default=True, description="Include all public recipes from Discover"),
    limit: int = Query(default=20, le=100),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Search recipes by ingredients you have on hand.

    Returns recipes sorted by how many of the provided ingredients they use.
    Great for "what can I make with these leftovers?" scenarios.

    Searches:
    - Your own recipes when signed in
    - Saved recipes when signed in and include_saved=True
    - All public recipes (if include_public=True)

    Works with or without authentication. Signed-out users search the public
    recipe library only.
    """
    # Parse ingredients
    query_ingredients = list(
        dict.fromkeys(
            normalized
            for ingredient in ingredients.split(",")
            if (normalized := _normalize_ingredient_name(ingredient))
        )
    )

    if not query_ingredients:
        return IngredientSearchResponse(
            results=[],
            query_ingredients=[],
            total=0
        )

    # Get user's own recipes
    viewer_user_id = user.id if user else None
    own_recipes = []
    if user:
        own_recipes_result = await db.execute(
            select(Recipe).where(Recipe.user_id == user.id)
        )
        own_recipes = list(own_recipes_result.scalars().all())

    # Optionally get saved recipes
    saved_recipes = []
    if include_saved and user:
        saved_result = await db.execute(
            select(Recipe)
            .join(SavedRecipe, SavedRecipe.recipe_id == Recipe.id)
            .where(
                SavedRecipe.user_id == user.id,
                *public_recipe_conditions(user.id),
            )
        )
        saved_recipes = list(saved_result.scalars().all())

    # Optionally get all public recipes
    public_recipes = []
    if include_public:
        public_result = await db.execute(
            select(Recipe).where(*public_recipe_conditions(viewer_user_id))
        )
        public_recipes = list(public_result.scalars().all())

    # Combine and dedupe (own recipes take priority)
    all_recipes = list({r.id: r for r in own_recipes + saved_recipes + public_recipes}.values())

    # Score each recipe
    results = []
    for recipe in all_recipes:
        recipe_ingredients = extract_ingredient_names(recipe)
        if not recipe_ingredients:
            continue

        matched, missing = match_ingredients(recipe_ingredients, query_ingredients)

        if matched:  # Only include recipes with at least one match
            match_count = len(matched)
            total_ingredients = len(recipe_ingredients)
            match_percentage = (match_count / total_ingredients) * 100 if total_ingredients > 0 else 0

            results.append(IngredientMatchResult(
                recipe=recipe_to_list_item(recipe, viewer_user_id),
                matched_ingredients=matched,
                total_ingredients=total_ingredients,
                match_count=match_count,
                match_percentage=round(match_percentage, 1),
                # The mobile result can add these directly to the grocery list,
                # so this relationship must be complete rather than a preview.
                missing_ingredients=missing,
            ))

    # Sort by match percentage (highest first), then by match count
    results.sort(key=lambda x: (x.match_percentage, x.match_count), reverse=True)

    # Apply limit
    results = results[:limit]

    return IngredientSearchResponse(
        results=results,
        query_ingredients=query_ingredients,
        total=len(results)
    )


@router.get("/discover/search", response_model=PaginatedRecipes)
async def search_public_recipes(
    q: str = Query(default="", description="Search query (searches title, ingredients, tags)"),
    limit: int = Query(default=20, le=100),
    offset: int = Query(default=0, ge=0),
    source_type: Optional[str] = Query(default=None, description="Filter by source: tiktok, youtube, instagram, manual"),
    time_filter: Optional[str] = Query(default=None, description="Filter by time: quick (<30min), medium (30-60min), long (60min+)"),
    tags: Optional[str] = Query(default=None, description="Comma-separated tags to filter by"),
    extractor_id: Optional[str] = Query(default=None, description="Filter by public contributor ID"),
    meal_type: Optional[str] = Query(default=None, description="Filter by meal type: breakfast, lunch, dinner, snack, dessert"),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Search and filter public recipes with pagination.
    - Search across title, ingredients, and tags
    - Filter by source type, time, tags, extractor, and meal type
    - Returns paginated results with total count
    """
    # Start with base query
    base_query = select(Recipe).where(
        *public_recipe_conditions(user.id if user else None)
    )

    # Filter by opaque public contributor ID if provided.
    if extractor_id:
        resolved_extractor_id = await resolve_public_contributor_filter(
            db, extractor_id, user.id if user else None
        )
        base_query = base_query.where(Recipe.user_id == resolved_extractor_id)

    # Apply meal_type filter if provided (search in JSONB array)
    if meal_type and meal_type != 'all':
        base_query = base_query.where(
            Recipe.extracted["mealTypes"].contains([meal_type])
        )

    # Every word must match, in any order and across the existing fields.
    for token in search_tokens(q):
        search_term = f"%{token}%"
        base_query = base_query.where(
            or_(
                # Search in title
                func.lower(Recipe.extracted["title"].astext).like(search_term),
                # Search in tags array (cast to text)
                Recipe.extracted["tags"].astext.ilike(search_term),
                # Search in ingredients (JSONB contains - searches nested structure)
                func.lower(func.cast(Recipe.extracted["components"], String)).like(search_term),
                # Search in instructions
                func.lower(func.cast(Recipe.extracted["steps"], String)).like(search_term),
            )
        )

    # Filter by source type
    if source_type and source_type != 'all':
        base_query = base_query.where(Recipe.source_type == source_type)

    # Filter by tags (comma-separated)
    if tags:
        tag_list = [t.strip().lower() for t in tags.split(',') if t.strip()]
        for tag in tag_list:
            base_query = base_query.where(
                func.lower(Recipe.extracted["tags"].astext).like(f"%{tag}%")
            )

    # Filter by time in SQL using the total_minutes column
    if time_filter and time_filter != 'all':
        if time_filter == 'quick':
            base_query = base_query.where(Recipe.total_minutes < 30)
        elif time_filter == 'medium':
            base_query = base_query.where(Recipe.total_minutes >= 30, Recipe.total_minutes <= 60)
        elif time_filter == 'long':
            base_query = base_query.where(Recipe.total_minutes > 60)

    # Get total count AFTER all filters are applied
    count_result = await db.execute(select(func.count()).select_from(base_query.subquery()))
    total_count = count_result.scalar() or 0

    # Execute paginated query
    result = await db.execute(
        base_query.order_by(Recipe.created_at.desc()).offset(offset).limit(limit)
    )
    recipes = list(result.scalars().all())

    viewer_user_id = user.id if user else None
    saved_recipe_ids = await saved_recipe_ids_for_viewer(db, viewer_user_id, recipes)
    items = [
        recipe_to_list_item(
            recipe,
            viewer_user_id,
            is_saved=(recipe.id in saved_recipe_ids) if viewer_user_id else None,
        )
        for recipe in recipes
    ]
    has_more = offset + len(items) < total_count

    return PaginatedRecipes(
        items=items,
        total=total_count,
        limit=limit,
        offset=offset,
        has_more=has_more,
    )


@router.get("/tags/popular")
async def get_popular_tags(
    scope: str = Query(default="user", description="Scope: 'user' for user's tags, 'public' for all public recipe tags"),
    limit: int = Query(default=10, le=20),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Get popular tags with counts.
    - scope='user': Tags from user's own recipes (requires auth)
    - scope='public': Tags from all public recipes
    """
    from collections import Counter

    # Build query based on scope
    if scope == "user":
        if not user:
            return []
        query = select(Recipe.extracted["tags"]).where(Recipe.user_id == user.id)
    else:
        query = select(Recipe.extracted["tags"]).where(
            *public_recipe_conditions(user.id if user else None)
        )

    result = await db.execute(query)
    rows = result.all()

    # Count all tags
    tag_counter = Counter()
    for row in rows:
        tags = row[0]  # This is the JSONB tags array
        if tags and isinstance(tags, list):
            for tag in tags:
                if tag and isinstance(tag, str):
                    tag_counter[tag.lower()] += 1

    # Get top tags
    top_tags = tag_counter.most_common(limit)

    return [{"tag": tag, "count": count} for tag, count in top_tags]


@router.get("/discover/contributors")
async def get_top_contributors(
    limit: int = Query(default=8, le=100, description="Max contributors to return"),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Get top contributors who have shared the most public recipes.
    Returns opaque public IDs, display names, and recipe counts.
    """
    # Query to get user_id, count of public recipes, and extract display info from first recipe

    # First get the top user IDs by recipe count
    count_subquery = (
        select(
            Recipe.user_id,
            func.count(Recipe.id).label('recipe_count'),
            func.max(Recipe.extractor_display_name).label('display_name'),
        )
        .where(*public_recipe_conditions(user.id if user else None))
        .where(Recipe.user_id.isnot(None))
        .group_by(Recipe.user_id)
        .order_by(func.count(Recipe.id).desc())
        .limit(limit)
    )

    result = await db.execute(count_subquery)
    rows = result.all()

    contributors = []
    for row in rows:
        user_id, recipe_count, display_name = row
        if user_id and recipe_count > 0:
            contributors.append({
                # Keep the legacy key for currently shipped clients, but its
                # value is now a public contributor ID rather than a Clerk ID.
                "user_id": public_contributor_id(user_id),
                "contributor_id": public_contributor_id(user_id),
                "display_name": display_name or "Anonymous Chef",
                "recipe_count": recipe_count,
            })

    return contributors


@router.get("/similar/{recipe_id}", response_model=list[RecipeListItem])
async def get_similar_recipes(
    recipe_id: UUID,
    limit: int = Query(default=6, le=12, description="Max similar recipes to return"),
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Get recipes similar to the given recipe based on tags and ingredients.

    Algorithm:
    1. Get the target recipe's tags
    2. Find other public recipes that share the most tags
    3. Exclude the original recipe
    4. Optionally boost recipes from the same user
    """
    # Get the target recipe
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    target_recipe = result.scalar_one_or_none()

    if not target_recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    is_owner = bool(user and target_recipe.user_id and target_recipe.user_id == user.id)
    if not is_owner and not await is_publicly_viewable(
        db, target_recipe, user.id if user else None
    ):
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Extract tags from target recipe
    target_tags = []
    if target_recipe.extracted:
        target_tags = target_recipe.extracted.get("tags", [])

    if not target_tags:
        # If no tags, return recipes from same user or random public recipes
        query = (
            select(Recipe)
            .where(*public_recipe_conditions(user.id if user else None))
            .where(Recipe.id != recipe_id)
            .order_by(func.random())
            .limit(limit)
        )
        result = await db.execute(query)
        similar_recipes = result.scalars().all()
    else:
        # Find recipes with matching tags using JSONB containment
        # Count how many tags each recipe shares with the target
        all_public_recipes = await db.execute(
            select(Recipe)
            .where(*public_recipe_conditions(user.id if user else None))
            .where(Recipe.id != recipe_id)
        )
        candidates = all_public_recipes.scalars().all()

        # Score each recipe by tag overlap
        scored_recipes = []
        target_tags_lower = [t.lower() for t in target_tags]
        target_user_id = target_recipe.user_id

        for recipe in candidates:
            if not recipe.extracted:
                continue
            recipe_tags = recipe.extracted.get("tags", [])
            if not recipe_tags:
                continue

            recipe_tags_lower = [t.lower() for t in recipe_tags]

            # Count matching tags
            matching_tags = len(set(target_tags_lower) & set(recipe_tags_lower))

            if matching_tags > 0:
                # Bonus for same user (their other recipes)
                same_user_bonus = 0.5 if recipe.user_id == target_user_id else 0
                score = matching_tags + same_user_bonus
                scored_recipes.append((score, recipe))

        # Sort by score descending, take top N
        scored_recipes.sort(key=lambda x: x[0], reverse=True)
        similar_recipes = [r for _, r in scored_recipes[:limit]]

    return [recipe_to_list_item(recipe, user.id if user else None) for recipe in similar_recipes]


@router.get("/recent", response_model=list[RecipeListItem])
async def get_recent_recipes(
    limit: int = Query(default=10, le=20),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Get user's most recently created recipes."""
    result = await db.execute(
        select(Recipe)
        .where(Recipe.user_id == user.id)
        .order_by(Recipe.created_at.desc())
        .limit(limit)
    )
    recipes = result.scalars().all()

    return [recipe_to_list_item(r, user.id) for r in recipes]


@router.get("/check-duplicate")
async def check_duplicate(
    url: str = Query(..., description="Source URL to check"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Check if recipe with this URL already exists.

    First checks if current user has it, then checks for any public recipe.
    This prevents duplicate extractions and saves API costs.

    For TikTok, we match by video ID to handle different short URLs for the same video.
    """
    from app.services.video import VideoService

    print(f"🔍 Original URL: {url}")

    # Normalize the URL (resolve TikTok short URLs, etc.)
    normalized_url = await VideoService.normalize_url(url)
    canonical_source = canonicalize_source(normalized_url)
    print(f"🔍 Normalized URL: {normalized_url}")
    print(f"🔍 User ID: {user.id}")

    url_condition = or_(
        Recipe.canonical_source_key == canonical_source.key
        if canonical_source.key
        else Recipe.source_url == normalized_url,
        Recipe.source_url.in_({url, normalized_url}),
    )

    # First, check if the current user already has this recipe
    user_result = await db.execute(
        select(Recipe)
        .where(
            url_condition,
            Recipe.user_id == user.id,
        )
        .order_by(Recipe.canonical_source_key.is_(None), Recipe.created_at)
        .limit(1)
    )
    user_recipe = user_result.scalar_one_or_none()
    print(f"🔍 User recipe found: {user_recipe is not None}")

    if user_recipe:
        return {
            "exists": True,
            "owned_by_user": True,
            "is_public": user_recipe.is_public,
            "recipe_id": str(user_recipe.id),
            "title": user_recipe.extracted.get("title", "Untitled") if user_recipe.extracted else "Untitled",
        }

    # Check if any PUBLIC recipe exists with this URL (from any user)
    public_result = await db.execute(
        select(Recipe).where(
            url_condition,
            *public_recipe_conditions(user.id),
        ).limit(1)
    )
    public_recipe = public_result.scalar_one_or_none()
    print(f"🔍 Public recipe found: {public_recipe is not None}")

    if public_recipe:
        return {
            "exists": True,
            "owned_by_user": False,
            "is_public": True,
            "recipe_id": str(public_recipe.id),
            "title": public_recipe.extracted.get("title", "Untitled") if public_recipe.extracted else "Untitled",
        }

    return {"exists": False, "owned_by_user": False}


class NutritionRefreshRequest(BaseModel):
    expected_content_revision: Optional[int] = Field(default=None, ge=1)


@router.post("/{recipe_id}/nutrition", response_model=RecipeResponse)
async def refresh_recipe_nutrition(
    recipe_id: UUID,
    request: NutritionRefreshRequest = Body(default_factory=NutritionRefreshRequest),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """Recalculate only nutrition from the current owned recipe, without reimporting it."""
    recipe = (await db.execute(select(Recipe).where(Recipe.id == recipe_id))).scalar_one_or_none()
    if recipe is None:
        raise HTTPException(status_code=404, detail="Recipe not found")
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the recipe owner can recalculate nutrition")
    preserve_source_nutrition = recipe.extraction_method == "website-jsonld" and ((recipe.extracted or {}).get("derivedData") or {}).get("nutrition", {}).get("status") != "stale"
    revision = int(recipe.content_revision or 1)
    if request.expected_content_revision is not None and request.expected_content_revision != revision:
        raise HTTPException(status_code=409, detail="Recipe changed. Refresh it before recalculating nutrition.")
    snapshot = deepcopy(recipe.extracted or {})
    snapshot_method = recipe.extraction_method
    fingerprint = nutrition_fingerprint(snapshot)
    estimate_basis = deepcopy(snapshot)
    if source_is_incomplete(snapshot, extraction_method=snapshot_method):
        estimate_basis["sourceIncomplete"] = True
    await db.rollback()  # Do not hold a database transaction during provider work.
    try:
        updated = await enrich_nutrition(estimate_basis, user_id=user.id, force=True,
            preserve_source=preserve_source_nutrition, raise_on_failure=True)
    except NutritionUnavailable as exc:
        raise HTTPException(status_code=503, detail={"code": exc.code, "message": exc.reason}) from exc
    recipe = (await db.execute(select(Recipe).where(Recipe.id == recipe_id).with_for_update()
                              .execution_options(populate_existing=True))).scalar_one_or_none()
    if recipe is None or recipe.user_id != user.id:
        raise HTTPException(status_code=404, detail="Recipe not found")
    if int(recipe.content_revision or 1) != revision or nutrition_fingerprint(recipe.extracted or {}) != fingerprint or recipe.extracted != snapshot or recipe.extraction_method != snapshot_method:
        raise HTTPException(status_code=409, detail="Recipe changed while nutrition was calculated. Refresh and retry.")
    await create_recipe_version(db, recipe, "nutrition", user.id, change_summary="Recalculated nutrition")
    current = deepcopy(recipe.extracted or {})
    current["nutrition"] = updated["nutrition"]
    current.setdefault("derivedData", {})["nutrition"] = updated["derivedData"]["nutrition"]
    recipe.extracted = current
    await db.commit()
    await db.refresh(recipe)
    return recipe_to_detail_response(recipe, user.id)


@router.get("/{recipe_id}", response_model=RecipeResponse)
async def get_recipe(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: Optional[ClerkUser] = Depends(get_optional_user),
):
    """
    Get a single recipe by ID.

    Returns recipe if:
    - It's public, OR
    - It belongs to the current user
    """
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Owners always retain access. Everyone else must pass the complete public
    # visibility policy, including moderation and their own contributor blocks.
    is_owner = bool(user and recipe.user_id and recipe.user_id == user.id)
    if not is_owner and not await is_publicly_viewable(
        db, recipe, user.id if user else None
    ):
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Normalize recipe data to ensure valid structure
    return recipe_to_detail_response(recipe, user.id if user else None)


@router.put("/{recipe_id}", response_model=RecipeResponse)
async def update_recipe(
    recipe_id: UUID,
    update: RecipeUpdate,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Update a recipe's metadata.

    Only the recipe owner can update it.
    """
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id).with_for_update()
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Only owner can update
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only update your own recipes")

    target_is_public = update.is_public if update.is_public is not None else recipe.is_public
    if target_is_public:
        reject_shared_copy_publish(recipe.extracted)

    # Update the extracted JSONB with new values
    old_extracted = dict(recipe.extracted) if recipe.extracted else {}
    before_review_state = recipe.review_state
    before_evidence = dict(recipe.extraction_evidence or {})
    extracted = dict(old_extracted)
    if source_is_incomplete(old_extracted, extraction_method=recipe.extraction_method):
        extracted["sourceIncomplete"] = True

    if update.title is not None:
        extracted["title"] = update.title
    if update.servings is not None:
        extracted["servings"] = update.servings
    if update.notes is not None:
        extracted["notes"] = update.notes
    if update.tags is not None:
        extracted["tags"] = update.tags

    if old_extracted.get("servings") != extracted.get("servings"):
        extracted = preserve_unchanged_estimates(old_extracted, extracted)
    updated_extracted = invalidate_changed_inputs(old_extracted, extracted)
    recipe.is_public = target_is_public
    if recipe.review_state is None:
        # Released clients use this metadata-only route. Keep historical rows
        # outside the new trust contract until a full edit or re-extraction
        # produces evidence that can be assessed honestly.
        recipe.extracted = updated_extracted
        recipe.content_revision = int(recipe.content_revision or 1) + 1
    else:
        uses_field_review = evidence_uses_field_review(recipe.extraction_evidence)
        # A non-null title or servings value is a direct owner correction, not
        # implicit acceptance of an untouched field. Treat only the values this
        # request actually changed as verified and carry the rest conservatively.
        owner_edited_metadata_paths = set()
        if update.title is not None and old_extracted.get("title") != extracted.get("title"):
            owner_edited_metadata_paths.add("title")
        if (
            update.servings is not None
            and old_extracted.get("servings") != extracted.get("servings")
        ):
            owner_edited_metadata_paths.add("servings")
        owner_edited_metadata_paths &= reviewable_recipe_paths(updated_extracted)
        apply_recipe_review(
            recipe,
            updated_extracted,
            user_reviewed=(
                evidence_was_user_reviewed(recipe.extraction_evidence)
                if not uses_field_review
                else False
            ),
            increment_revision=True,
            previous_extracted=old_extracted if uses_field_review else None,
            verified_paths=owner_edited_metadata_paths if uses_field_review else None,
        )
    correction_event = build_recipe_correction_event(
        recipe=recipe,
        user_id=user.id,
        before_extracted=old_extracted,
        before_review_state=before_review_state,
        before_evidence=before_evidence,
    )
    if correction_event:
        db.add(correction_event)
    if recipe.is_public:
        require_recipe_publishable(recipe)
        await require_current_publishing_disclosure(db, user.id)

    await db.commit()
    await db.refresh(recipe)

    return recipe_to_detail_response(recipe, user.id)


@router.post("/{recipe_id}/share")
async def toggle_recipe_sharing(
    recipe_id: UUID,
    sharing: RecipeSharingUpdate | None = Body(default=None),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Toggle whether a recipe is shared to the public library.
    """
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only share your own recipes")

    # Older released app builds sent no body. Keep that path temporarily while
    # new clients use an explicit, retry-safe target state.
    target_is_public = sharing.is_public if sharing is not None else not recipe.is_public
    if target_is_public:
        require_recipe_publishable(recipe)
        await require_current_publishing_disclosure(db, user.id)
    recipe.is_public = target_is_public
    await db.commit()

    return {
        "is_public": recipe.is_public,
        "message": "Recipe shared to library" if recipe.is_public else "Recipe removed from library"
    }


@router.delete("/{recipe_id}", status_code=status.HTTP_202_ACCEPTED)
async def delete_recipe(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Delete a recipe by ID.

    Only the recipe owner can delete it.
    """
    await acquire_recipe_media_lock(db, recipe_id)
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id).with_for_update()
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Only owner can delete
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only delete your own recipes")

    storage_prefixes = storage_service.thumbnail_prefixes(recipe_id) + [f"recipe-originals/{recipe_id}/"]
    cleanup_job = DeletionCleanupJob(
        kind="recipe",
        app_user_id=user.id,
        storage_prefixes=storage_prefixes,
        storage_prefix_count=len(storage_prefixes),
        max_attempts=settings.deletion_cleanup_max_attempts,
    )
    db.add(cleanup_job)

    # Delete related records first to avoid foreign key constraint issues.
    # Delete recipe versions (has NOT NULL constraint on recipe_id)
    await db.execute(
        delete(RecipeVersion).where(RecipeVersion.recipe_id == recipe_id)
    )

    # Delete extraction jobs linked to this recipe
    await db.execute(
        delete(ExtractionJob).where(
            or_(
                ExtractionJob.recipe_id == recipe_id,
                ExtractionJob.target_recipe_id == recipe_id,
            )
        )
    )

    # Delete from saved_recipes
    await db.execute(
        delete(SavedRecipe).where(SavedRecipe.recipe_id == recipe_id)
    )

    # Delete from collection_recipes
    await db.execute(
        delete(CollectionRecipe).where(CollectionRecipe.recipe_id == recipe_id)
    )

    # Delete recipe notes
    await db.execute(
        delete(RecipeNote).where(RecipeNote.recipe_id == recipe_id)
    )

    await db.execute(
        delete(MealPlanEntry).where(MealPlanEntry.recipe_id == recipe_id)
    )

    # Now delete the recipe itself
    await db.delete(recipe)
    await db.commit()
    deletion_cleanup_worker.wake()

    return {
        "message": "Recipe deleted; media cleanup is being finalized",
        "id": str(recipe_id),
        "cleanup": {"id": str(cleanup_job.id), "status": cleanup_job.status},
    }


@router.patch("/{recipe_id}", response_model=RecipeResponse)
async def edit_recipe(
    recipe_id: UUID,
    edit: RecipeEdit,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
    *,
    background_tasks: BackgroundTasks = None,
):
    """
    Fully edit a recipe's content.

    Creates a version snapshot before applying changes.
    For extracted recipes: saves original to original_extracted on first edit.
    For manual recipes: just updates directly.
    Only the recipe owner can edit.
    """
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id).with_for_update()
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Only owner can edit
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only edit your own recipes")

    verified_paths = _review_paths_for_edit(edit, recipe)
    target_is_public = edit.is_public if edit.is_public is not None else recipe.is_public
    if target_is_public:
        reject_shared_copy_publish(recipe.extracted)

    # Preserve some fields from original extracted data
    old_extracted = dict(recipe.extracted or {})
    before_review_state = recipe.review_state
    before_evidence = dict(recipe.extraction_evidence or {})
    new_extracted = _build_edited_extracted(old_extracted, edit, extraction_method=recipe.extraction_method)

    # Create a version snapshot BEFORE applying changes (with change comparison)
    await create_recipe_version(
        db=db,
        recipe=recipe,
        change_type="edit",
        user_id=user.id,
        new_extracted=new_extracted,  # For generating change summary
        removed_photo=edit.remove_photo,
    )

    # For extracted recipes, save original on first edit
    if recipe.source_type != "manual" and recipe.original_extracted is None:
        recipe.original_extracted = dict(recipe.extracted) if recipe.extracted else {}

    recipe.is_public = target_is_public
    apply_recipe_review(
        recipe,
        new_extracted,
        user_reviewed=verified_paths is None,
        increment_revision=True,
        previous_extracted=old_extracted if verified_paths is not None else None,
        verified_paths=verified_paths,
        resolved_issue_ids=edit.resolved_issue_ids,
    )
    correction_event = build_recipe_correction_event(
        recipe=recipe,
        user_id=user.id,
        before_extracted=old_extracted,
        before_review_state=before_review_state,
        before_evidence=before_evidence,
    )
    if correction_event:
        db.add(correction_event)
    if edit.remove_photo:
        # Only this recipe lets go of it: the file stays for Version history and for anyone's copy.
        recipe.thumbnail_url = None
    recipe.total_minutes = compute_total_minutes(new_extracted)  # Update for SQL filtering
    if recipe.is_public:
        require_recipe_publishable(recipe)
        await require_current_publishing_disclosure(db, user.id)

    await db.commit()
    await db.refresh(recipe)

    return await _saved_recipe_response(db, background_tasks, recipe, user.id, old_extracted)


@router.post("/{recipe_id}/edit", response_model=RecipeResponse)
async def edit_recipe_with_image(
    recipe_id: UUID,
    recipe_data: str = Form(..., description="JSON string of RecipeEdit"),
    image: Optional[UploadFile] = File(None, description="Optional new recipe image"),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
    *,
    background_tasks: BackgroundTasks = None,
):
    """
    Edit a recipe with optional image upload.

    Creates a version snapshot before applying changes.
    Accepts multipart form data with:
    - recipe_data: JSON string of the edit details
    - image: Optional new image file for the recipe thumbnail
    """
    try:
        data = json.loads(recipe_data)
        edit = RecipeEdit(**data)
    except json.JSONDecodeError as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON in recipe_data: {e}")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid recipe data: {e}")

    # Authorize before external storage I/O without holding a recipe row lock.
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    authorized_recipe = result.scalar_one_or_none()

    if not authorized_recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if authorized_recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only edit your own recipes")

    # Fail an already-stale review before doing a needless upload, then close
    # the read transaction so external storage latency cannot extend it.
    _review_paths_for_edit(edit, authorized_recipe)
    await db.rollback()

    uploaded_url = None
    if image:
        try:
            validated_upload = validate_image_bytes(
                await image.read(),
                max_bytes=MAX_RECIPE_UPLOAD_BYTES,
                declared_content_type=image.content_type,
            )
        except ImageValidationError as e:
            raise HTTPException(status_code=422, detail=str(e)) from e

        uploaded_url = await storage_service.upload_thumbnail_from_bytes(
            validated_upload.data,
            str(recipe_id),
            validated_upload.content_type,
        )

    # Re-read under lock after the upload. New review-aware clients will fail
    # the revision check if another writer changed the recipe in the meantime.
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id).with_for_update()
    )
    recipe = result.scalar_one_or_none()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only edit your own recipes")

    verified_paths = _review_paths_for_edit(edit, recipe)
    target_is_public = edit.is_public if edit.is_public is not None else recipe.is_public
    if target_is_public:
        reject_shared_copy_publish(recipe.extracted)
    # A new photo that couldn't be stored never costs the recipe the one it has.
    removes_photo = edit.remove_photo and image is None
    thumbnail_url = uploaded_url or (None if removes_photo else recipe.thumbnail_url)

    old_extracted = dict(recipe.extracted or {})
    before_review_state = recipe.review_state
    before_evidence = dict(recipe.extraction_evidence or {})
    new_extracted = _build_edited_extracted(
        old_extracted,
        edit,
        thumbnail_url=thumbnail_url,
        extraction_method=recipe.extraction_method,
    )

    # Create a version snapshot BEFORE applying changes (with change comparison)
    await create_recipe_version(
        db=db,
        recipe=recipe,
        change_type="edit",
        user_id=user.id,
        new_extracted=new_extracted,  # For generating change summary
        removed_photo=removes_photo,
    )

    # For extracted recipes, save original on first edit
    if recipe.source_type != "manual" and recipe.original_extracted is None:
        recipe.original_extracted = dict(recipe.extracted) if recipe.extracted else {}

    recipe.is_public = target_is_public
    apply_recipe_review(
        recipe,
        new_extracted,
        user_reviewed=verified_paths is None,
        increment_revision=True,
        previous_extracted=old_extracted if verified_paths is not None else None,
        verified_paths=verified_paths,
        resolved_issue_ids=edit.resolved_issue_ids,
    )
    correction_event = build_recipe_correction_event(
        recipe=recipe,
        user_id=user.id,
        before_extracted=old_extracted,
        before_review_state=before_review_state,
        before_evidence=before_evidence,
    )
    if correction_event:
        db.add(correction_event)
    recipe.thumbnail_url = thumbnail_url
    recipe.total_minutes = compute_total_minutes(new_extracted)  # Update for SQL filtering
    if recipe.is_public:
        require_recipe_publishable(recipe)
        await require_current_publishing_disclosure(db, user.id)

    await db.commit()
    await db.refresh(recipe)

    return await _saved_recipe_response(db, background_tasks, recipe, user.id, old_extracted)


@router.post("/{recipe_id}/restore", response_model=RecipeResponse)
async def restore_original_recipe(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Restore an edited recipe to its original AI-extracted version.

    Only works for extracted recipes that have been edited.
    """
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id).with_for_update()
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Only owner can restore
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only restore your own recipes")

    # Check if there's an original to restore
    if recipe.original_extracted is None:
        raise HTTPException(
            status_code=400,
            detail="No original version available. This recipe hasn't been edited or is a manual recipe."
        )

    original_extracted = dict(recipe.original_extracted)
    original_version = await db.scalar(
        select(RecipeVersion)
        .where(
            RecipeVersion.recipe_id == recipe_id,
            RecipeVersion.extracted == original_extracted,
        )
        .order_by(RecipeVersion.version_number.asc())
        .limit(1)
    )
    original_evidence = (
        original_version.extraction_evidence if original_version is not None else None
    )
    original_field_review = evidence_uses_field_review(original_evidence)
    original_reviewed = evidence_was_user_reviewed(original_evidence)
    # Kept in Version history, as restoring any other version does, so nothing someone typed is lost.
    await create_recipe_version(
        db=db,
        recipe=recipe,
        change_type="edit",
        user_id=user.id,
        change_summary="Before restoring the original",
    )
    original_method = evidence_source_method(original_evidence)
    if original_method:
        recipe.extraction_method = original_method

    review_source_kwargs = (
        {"source_evidence": evidence_source_provenance(original_evidence)}
        if original_evidence is not None
        else {}
    )
    # Image selection is independent from content history. Preserve the current
    # canonical image so a restore cannot revive an expired legacy source URL.
    original_extracted = preserve_current_thumbnail(
        original_extracted,
        recipe.thumbnail_url,
    )
    # Restore the original content and its matching review evidence when available.
    apply_recipe_review(
        recipe,
        original_extracted,
        user_reviewed=original_reviewed,
        increment_revision=True,
        previous_extracted=original_extracted if original_field_review else None,
        previous_evidence=original_evidence,
        verified_paths=(
            evidence_user_verified_paths(original_evidence)
            if original_field_review
            else None
        ),
        **review_source_kwargs,
    )
    recipe.original_extracted = None  # Clear the backup

    await db.commit()
    await db.refresh(recipe)

    return recipe_to_detail_response(recipe, user.id)


@router.get("/{recipe_id}/has-original")
async def check_has_original(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Check if a recipe has an original version that can be restored.
    """
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Only owner can check
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="Access denied")

    return {
        "has_original": recipe.original_extracted is not None,
        "source_type": recipe.source_type,
    }


# ============================================================
# Saved/Bookmarked Recipes
# ============================================================

@router.post("/{recipe_id}/save")
async def save_recipe(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Save/bookmark a public recipe to the user's collection.
    """
    # Check if recipe exists and is public
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Can't save your own recipe
    if recipe.user_id == user.id:
        raise HTTPException(status_code=400, detail="You can't save your own recipe")

    if not await is_publicly_viewable(db, recipe, user.id):
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Check if already saved
    existing = await db.execute(
        select(SavedRecipe).where(
            SavedRecipe.user_id == user.id,
            SavedRecipe.recipe_id == recipe_id
        )
    )
    if existing.scalar_one_or_none():
        return {"saved": True, "message": "Recipe already saved"}

    # Create the save
    saved = SavedRecipe(user_id=user.id, recipe_id=recipe_id)
    db.add(saved)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raced = await db.scalar(
            select(SavedRecipe).where(
                SavedRecipe.user_id == user.id,
                SavedRecipe.recipe_id == recipe_id,
            )
        )
        if raced:
            return {"saved": True, "message": "Recipe already saved"}
        raise HTTPException(
            status_code=409,
            detail="The recipe or account changed while saving. Please refresh and try again.",
        ) from None

    return {"saved": True, "message": "Recipe saved to your collection"}


@router.delete("/{recipe_id}/save")
async def unsave_recipe(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Remove a saved recipe from the user's collection.
    """
    result = await db.execute(
        select(SavedRecipe).where(
            SavedRecipe.user_id == user.id,
            SavedRecipe.recipe_id == recipe_id
        )
    )
    saved = result.scalar_one_or_none()

    if not saved:
        return {"saved": False, "message": "Recipe was not saved"}

    await db.delete(saved)
    await db.commit()

    return {"saved": False, "message": "Recipe removed from your collection"}


@router.get("/{recipe_id}/saved")
async def check_recipe_saved(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Check if a recipe is saved by the current user.
    """
    result = await db.execute(
        select(SavedRecipe)
        .join(Recipe, Recipe.id == SavedRecipe.recipe_id)
        .where(
            SavedRecipe.user_id == user.id,
            SavedRecipe.recipe_id == recipe_id,
            *public_recipe_conditions(user.id),
        )
    )
    saved = result.scalar_one_or_none()

    return {"is_saved": saved is not None}


@router.get("/saved/list", response_model=PaginatedRecipes)
async def get_saved_recipes(
    limit: int = Query(default=20, le=100),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get all recipes saved by the current user with pagination.
    """
    # Get total count
    count_result = await db.execute(
        select(func.count())
        .select_from(SavedRecipe)
        .join(Recipe, Recipe.id == SavedRecipe.recipe_id)
        .where(SavedRecipe.user_id == user.id)
        .where(*public_recipe_conditions(user.id))
    )
    total_count = count_result.scalar() or 0

    # Join SavedRecipe with Recipe to get the actual recipe data
    result = await db.execute(
        select(Recipe)
        .join(SavedRecipe, SavedRecipe.recipe_id == Recipe.id)
        .where(
            SavedRecipe.user_id == user.id,
            *public_recipe_conditions(user.id),
        )
        .order_by(SavedRecipe.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    recipes = result.scalars().all()

    items = [recipe_to_list_item(recipe, user.id, is_saved=True) for recipe in recipes]
    has_more = offset + len(items) < total_count

    return PaginatedRecipes(
        items=items,
        total=total_count,
        limit=limit,
        offset=offset,
        has_more=has_more,
    )


@router.get("/saved/count")
async def get_saved_recipes_count(
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get count of saved recipes for the current user.
    """
    result = await db.execute(
        select(func.count(SavedRecipe.id))
        .join(Recipe, Recipe.id == SavedRecipe.recipe_id)
        .where(SavedRecipe.user_id == user.id)
        .where(*public_recipe_conditions(user.id))
    )
    count = result.scalar()

    return {"count": count}


class ReExtractRequest(BaseModel):
    """Request to re-extract a recipe."""
    location: str = "Guam"


class RecipeNoteRequest(BaseModel):
    """Request to create/update a personal note on a recipe."""
    note_text: str


class RecipeNoteResponse(BaseModel):
    """Response with a recipe note."""
    id: UUID
    recipe_id: UUID
    note_text: str
    created_at: Optional[str] = None
    updated_at: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


@router.post("/{recipe_id}/re-extract", response_model=RecipeResponse)
async def re_extract_recipe(
    recipe_id: UUID,
    request: ReExtractRequest,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Re-extract a recipe from its source URL.

    Only allowed for:
    - Recipe owners (can re-extract their own recipes)
    - Admin users (can re-extract any recipe) - set role: "admin" in Clerk public_metadata

    The recipe must have a valid source_url (not manual recipes).
    Updates the recipe with new extraction data while preserving the original.
    """
    from app.services import recipe_extractor, storage_service

    # Fetch the recipe
    result = await db.execute(select(Recipe).where(Recipe.id == recipe_id))
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Check permissions: owner or admin (admin role from Clerk public_metadata)
    is_owner = recipe.user_id == user.id

    if not is_owner and not user.is_admin:
        raise HTTPException(
            status_code=403,
            detail="You don't have permission to re-extract this recipe"
        )

    # Check if recipe can be re-extracted (has a valid source URL)
    if not recipe.source_url or recipe.source_url.startswith("manual://"):
        raise HTTPException(
            status_code=400,
            detail="Cannot re-extract manual recipes. Please edit them directly."
        )

    await consume_extraction_quota(user)

    # Run extraction
    try:
        extraction_result = await recipe_extractor.extract(
            url=recipe.source_url,
            location=request.location,
            notes=""  # Don't use old notes
        )

        if not extraction_result.success:
            raise HTTPException(
                status_code=500,
                detail=f"Re-extraction failed: {extraction_result.error}"
            )

        new_extracted = extraction_result.recipe
        candidate_review = assess_recipe_review(
            new_extracted,
            source_type=recipe.source_type,
            extraction_method=extraction_result.extraction_method,
            content_revision=(recipe.content_revision or 1) + 1,
        )
        if candidate_review.state == "source_incomplete":
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "SOURCE_INCOMPLETE",
                    "message": "The source did not contain enough recipe detail to replace your saved recipe.",
                },
            )

        uploaded_thumbnail_url = None
        keep_video_cover = bool(recipe.thumbnail_url and video_service.detect_platform(recipe.source_url) in video_service.SUPPORTED_PLATFORMS)
        if extraction_result.thumbnail_url and not keep_video_cover:
            uploaded_thumbnail_url = await storage_service.upload_thumbnail_from_url(
                extraction_result.thumbnail_url,
                str(recipe.id),
            )

        next_version = await next_recipe_version_number(db, recipe.id)
        await db.refresh(recipe)
        old_extracted = dict(recipe.extracted) if recipe.extracted else {}
        old_thumbnail = recipe.thumbnail_url
        if not recipe.original_extracted:
            recipe.original_extracted = (
                recipe.extracted.copy() if recipe.extracted else None
            )

        change_summary = generate_change_summary(old_extracted, new_extracted)
        if change_summary == "Minor updates":
            change_summary = "Re-extracted with AI (no significant changes detected)"
        else:
            change_summary = f"Re-extracted with AI:\n{change_summary}"

        version = RecipeVersion(
            recipe_id=recipe.id,
            version_number=next_version,
            extracted=old_extracted,  # Store the OLD state
            thumbnail_url=old_thumbnail,
            review_state=recipe.review_state,
            extraction_evidence=recipe.extraction_evidence,
            content_revision=recipe.content_revision,
            change_type="re-extract",
            change_summary=change_summary,
            created_by=user.id,
        )
        db.add(version)

        # Update the recipe with new data
        recipe.raw_text = extraction_result.raw_text
        recipe.extraction_method = extraction_result.extraction_method
        recipe.extraction_quality = extraction_result.extraction_quality
        recipe.has_audio_transcript = extraction_result.has_audio_transcript
        apply_recipe_review(recipe, new_extracted, increment_revision=True)

        # Decide from the refreshed, locked row: photo selection or a manual
        # replacement may have finished while extraction/upload was running.
        current_video_cover = (
            recipe.thumbnail_url
            if video_service.detect_platform(recipe.source_url) in video_service.SUPPORTED_PLATFORMS
            else None
        )
        recipe.thumbnail_url = current_video_cover or uploaded_thumbnail_url or recipe.thumbnail_url
        recipe.extracted = preserve_current_thumbnail(recipe.extracted, recipe.thumbnail_url)

        await db.commit()
        await db.refresh(recipe)

        return recipe_to_detail_response(recipe, user.id)

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=f"Re-extraction failed: {str(e)}"
        )


# ============================================================
# Personal Recipe Notes
# ============================================================

@router.get("/{recipe_id}/notes", response_model=Optional[RecipeNoteResponse])
async def get_recipe_note(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get the current user's personal note for a recipe.

    Returns the note if it exists, otherwise null.
    Users can add notes to any recipe they can view (own or public).
    """
    # First verify the recipe exists and user can access it
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.user_id != user.id and not await is_publicly_viewable(db, recipe, user.id):
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Get the user's note for this recipe
    result = await db.execute(
        select(RecipeNote).where(
            RecipeNote.user_id == user.id,
            RecipeNote.recipe_id == recipe_id
        )
    )
    note = result.scalar_one_or_none()

    if not note:
        return None

    return RecipeNoteResponse(
        id=note.id,
        recipe_id=note.recipe_id,
        note_text=note.note_text,
        created_at=note.created_at.isoformat() if note.created_at else None,
        updated_at=note.updated_at.isoformat() if note.updated_at else None,
    )


@router.put("/{recipe_id}/notes", response_model=RecipeNoteResponse)
async def update_recipe_note(
    recipe_id: UUID,
    request: RecipeNoteRequest,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Create or update the current user's personal note for a recipe.

    Notes are private - only visible to the user who created them.
    Users can add notes to any recipe they can view (own or public).
    """
    # First verify the recipe exists and user can access it
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.user_id != user.id and not await is_publicly_viewable(db, recipe, user.id):
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Check if note already exists
    result = await db.execute(
        select(RecipeNote).where(
            RecipeNote.user_id == user.id,
            RecipeNote.recipe_id == recipe_id
        )
    )
    note = result.scalar_one_or_none()

    if note:
        # Update existing note
        note.note_text = request.note_text
    else:
        # Create new note
        note = RecipeNote(
            user_id=user.id,
            recipe_id=recipe_id,
            note_text=request.note_text
        )
        db.add(note)

    await db.commit()
    await db.refresh(note)

    return RecipeNoteResponse(
        id=note.id,
        recipe_id=note.recipe_id,
        note_text=note.note_text,
        created_at=note.created_at.isoformat() if note.created_at else None,
        updated_at=note.updated_at.isoformat() if note.updated_at else None,
    )


@router.delete("/{recipe_id}/notes")
async def delete_recipe_note(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Delete the current user's personal note for a recipe.
    """
    result = await db.execute(
        select(RecipeNote).where(
            RecipeNote.user_id == user.id,
            RecipeNote.recipe_id == recipe_id
        )
    )
    note = result.scalar_one_or_none()

    if not note:
        return {"deleted": False, "message": "Note not found"}

    await db.delete(note)
    await db.commit()

    return {"deleted": True, "message": "Note deleted"}


# ============================================================
# Recipe Version History
# ============================================================

class RecipeVersionResponse(BaseModel):
    """Response with a recipe version."""
    id: UUID
    recipe_id: UUID
    version_number: int
    change_type: str
    change_summary: Optional[str] = None
    created_by: Optional[str] = None
    created_at: Optional[str] = None
    # Include title from extracted for display
    title: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


@router.get("/{recipe_id}/versions", response_model=List[RecipeVersionResponse])
async def get_recipe_versions(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get all versions of a recipe.

    Only accessible by the recipe owner.
    Returns versions in reverse chronological order (newest first).
    """
    # First verify the recipe exists and user owns it
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    # Only owner can view version history
    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the recipe owner can view version history")

    # Get all versions
    result = await db.execute(
        select(RecipeVersion)
        .where(RecipeVersion.recipe_id == recipe_id)
        .order_by(RecipeVersion.version_number.desc())
    )
    versions = result.scalars().all()

    return [
        RecipeVersionResponse(
            id=v.id,
            recipe_id=v.recipe_id,
            version_number=v.version_number,
            change_type=v.change_type,
            change_summary=v.change_summary,
            created_by=v.created_by,
            created_at=v.created_at.isoformat() if v.created_at else None,
            title=v.extracted.get("title") if v.extracted else None,
        )
        for v in versions
    ]


@router.get("/{recipe_id}/versions/count")
async def get_recipe_version_count(
    recipe_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get the count of versions for a recipe.
    """
    # First verify the recipe exists and user owns it
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the recipe owner can view version history")

    # Get version count
    result = await db.execute(
        select(func.count(RecipeVersion.id))
        .where(RecipeVersion.recipe_id == recipe_id)
    )
    count = result.scalar() or 0

    return {"count": count}


@router.get("/{recipe_id}/versions/{version_id}")
async def get_recipe_version_detail(
    recipe_id: UUID,
    version_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Get full details of a specific version.

    Returns the complete extracted data for that version.
    """
    # First verify the recipe exists and user owns it
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id)
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the recipe owner can view version history")

    # Get the specific version
    result = await db.execute(
        select(RecipeVersion).where(
            RecipeVersion.id == version_id,
            RecipeVersion.recipe_id == recipe_id
        )
    )
    version = result.scalar_one_or_none()

    if not version:
        raise HTTPException(status_code=404, detail="Version not found")

    return {
        "id": str(version.id),
        "recipe_id": str(version.recipe_id),
        "version_number": version.version_number,
        "extracted": version.extracted,
        "thumbnail_url": storage_service.thumbnail_delivery_url(
            version.thumbnail_url,
            variant="hero",
        ),
        "change_type": version.change_type,
        "change_summary": version.change_summary,
        "created_by": version.created_by,
        "created_at": version.created_at.isoformat() if version.created_at else None,
    }


@router.post("/{recipe_id}/versions/{version_id}/restore", response_model=RecipeResponse)
async def restore_recipe_version(
    recipe_id: UUID,
    version_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: ClerkUser = Depends(get_current_user),
):
    """
    Restore a recipe to a specific version.

    Creates a new version snapshot of the current state before restoring.
    """
    # First verify the recipe exists and user owns it
    result = await db.execute(
        select(Recipe).where(Recipe.id == recipe_id).with_for_update()
    )
    recipe = result.scalar_one_or_none()

    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.user_id != user.id:
        raise HTTPException(status_code=403, detail="Only the recipe owner can restore versions")

    # Get the version to restore
    result = await db.execute(
        select(RecipeVersion).where(
            RecipeVersion.id == version_id,
            RecipeVersion.recipe_id == recipe_id
        )
    )
    version_to_restore = result.scalar_one_or_none()

    if not version_to_restore:
        raise HTTPException(status_code=404, detail="Version not found")

    # Create a version snapshot of current state BEFORE restoring
    await create_recipe_version(
        db=db,
        recipe=recipe,
        change_type="edit",
        user_id=user.id,
        change_summary=f"Before restoring to version {version_to_restore.version_number}"
    )

    # Restore the recipe to the selected version
    restored_evidence = version_to_restore.extraction_evidence
    restored_field_review = evidence_uses_field_review(restored_evidence)
    restored_reviewed = evidence_was_user_reviewed(restored_evidence)
    restored_method = evidence_source_method(version_to_restore.extraction_evidence)
    if restored_method:
        recipe.extraction_method = restored_method
    # A removed photo comes back with the version that had it, from our own storage. One the recipe has now stays.
    earlier_photo = version_to_restore.thumbnail_url
    if not recipe.thumbnail_url and earlier_photo and storage_service.thumbnail_origin(earlier_photo) == "app_owned":
        recipe.thumbnail_url = earlier_photo
    restored_extracted = preserve_current_thumbnail(
        dict(version_to_restore.extracted),
        recipe.thumbnail_url,
    )
    apply_recipe_review(
        recipe,
        restored_extracted,
        user_reviewed=restored_reviewed,
        increment_revision=True,
        previous_extracted=(
            restored_extracted if restored_field_review else None
        ),
        previous_evidence=restored_evidence,
        verified_paths=(
            evidence_user_verified_paths(restored_evidence)
            if restored_field_review
            else None
        ),
        source_evidence=evidence_source_provenance(
            restored_evidence
        ),
    )
    if recipe.is_public:
        require_recipe_publishable(recipe)
        await require_current_publishing_disclosure(db, user.id)
    await db.commit()
    await db.refresh(recipe)

    return recipe_to_detail_response(recipe, user.id)
