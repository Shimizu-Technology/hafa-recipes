"""Pydantic schemas for API request/response validation.

These schemas match the TypeScript types from the Next.js app:
- RecipeJSON
- RecipeComponent
- Ingredient
- etc.
"""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.recipe_estimates import QuantityEstimate, SiteSuggestion, has_source_quantity

# ============================================================
# Nested Types (matching TypeScript interfaces)
# ============================================================

class Ingredient(BaseModel):
    """Single ingredient with optional cost estimate."""
    quantity: Optional[str] = None
    unit: Optional[str] = None
    name: str
    notes: Optional[str] = None
    estimatedCost: Optional[float] = None
    quantityEstimate: Optional[QuantityEstimate] = None
    # Offered from a recipe page linked in the post; never a source amount.
    siteSuggestion: Optional[SiteSuggestion] = None

    @model_validator(mode="after")
    def preserve_source_amount(self):
        """A supplied source amount always takes precedence over a suggestion."""
        if has_source_quantity(self.model_dump(exclude={"quantityEstimate", "siteSuggestion"})):
            self.quantityEstimate = None
            self.siteSuggestion = None
        return self

    @field_validator("quantity", mode="before")
    @classmethod
    def normalize_legacy_quantity(cls, value: object) -> str | None:
        """Coerce legacy JSON quantities to the nullable string contract."""
        if isinstance(value, str):
            normalized = value.strip()
            return normalized if normalized and normalized.lower() != "null" else None
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return str(value)
        return None


class RecipeComponent(BaseModel):
    """A component of a recipe (e.g., 'Main Dish', 'Sauce', 'Side')."""
    name: str
    ingredients: list[Ingredient]
    steps: list[str]
    notes: Optional[str] = None


class Times(BaseModel):
    """Cooking time breakdown."""
    prep: Optional[str] = None
    cook: Optional[str] = None
    total: Optional[str] = None


class NutritionValues(BaseModel):
    """Nutritional values (used for both per-serving and total)."""
    calories: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    protein: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)  # grams
    carbs: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)  # grams
    fat: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)  # grams
    fiber: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)  # grams
    sugar: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)  # grams
    sodium: Optional[float] = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)  # milligrams


class Nutrition(BaseModel):
    """Complete nutrition information."""
    perServing: NutritionValues = NutritionValues()
    total: NutritionValues = NutritionValues()
    sourceServingSize: Optional[str] = Field(default=None, max_length=200)
    sourcePerServing: Optional[NutritionValues] = None
    servingBasis: Optional[Literal["source", "recipe_servings", "whole_recipe"]] = None
    servingsUsed: Optional[int] = Field(default=None, ge=1, le=1_000)
    assumptions: list[str] = Field(default_factory=list)
    
    @classmethod
    def from_dict(cls, data: dict) -> "Nutrition":
        """Safely create Nutrition from a dict, handling empty/malformed data."""
        if not data or not isinstance(data, dict):
            return cls()
        return cls(
            perServing=NutritionValues(**(data.get("perServing") or {})),
            total=NutritionValues(**(data.get("total") or {}))
        )


class DerivedValueMetadata(BaseModel):
    """Freshness and provenance for a value computed from recipe inputs."""
    status: Literal["current", "stale", "unverified", "unavailable"]
    source: str = "unknown"
    reason: Optional[str] = None
    errorCode: Optional[str] = None
    servingBasis: Optional[Literal["source", "recipe_servings", "whole_recipe"]] = None
    servingsUsed: Optional[int] = Field(default=None, ge=1, le=1_000)
    assumptions: list[str] = Field(default_factory=list)
    model: Optional[str] = None
    dataVersion: str
    calculatedAt: Optional[datetime] = None
    dependencyFingerprint: str


class RecipeDerivedData(BaseModel):
    """Lifecycle state for estimates and other derived recipe fields."""
    nutrition: DerivedValueMetadata
    cost: DerivedValueMetadata
    tags: DerivedValueMetadata
    times: DerivedValueMetadata


class Media(BaseModel):
    """Media attachments for recipe."""
    thumbnail: Optional[str] = None


class SharedCopy(BaseModel):
    """Marks a private copy saved from a Håfa link. sharedBy is the sharer's public name, or None."""
    sharedBy: Optional[str] = None


# ============================================================
# Main Recipe Schema (the JSONB 'extracted' field)
# ============================================================

class RecipeExtracted(BaseModel):
    """
    The full extracted recipe data.
    This is what gets stored in the 'extracted' JSONB column.
    """
    title: str
    sourceUrl: str
    servings: Optional[int] = None
    times: Optional[Times] = None
    # New component-based structure
    components: list[RecipeComponent] = []
    # Legacy fields (kept for backward compatibility)
    ingredients: list[Ingredient] = []
    steps: list[str] = []
    equipment: Optional[list[str]] = None
    notes: Optional[str] = None
    tags: list[str] = []
    media: Optional[Media] = None
    mealTypes: list[str] = []
    totalEstimatedCost: Optional[float] = None
    costLocation: str = "US Average"
    nutrition: Nutrition = Nutrition()
    derivedData: Optional[RecipeDerivedData] = None
    # Confidence/quality indicators for low-quality extractions
    sourceIncomplete: bool = False
    lowConfidence: Optional[bool] = None
    confidenceWarning: Optional[str] = None
    # Set only on copies saved from a Håfa link; the original creator stays in sourceUrl.
    sharedCopy: Optional[SharedCopy] = None


# ============================================================
# API Response Schemas
# ============================================================

class RecipeResponse(BaseModel):
    """Full recipe response for API."""
    id: UUID
    source_url: str
    source_type: str
    raw_text: Optional[str] = None
    extracted: RecipeExtracted
    thumbnail_url: Optional[str] = None
    thumbnail_pending: bool = False
    thumbnail_pending_until: Optional[datetime] = None
    cost_estimate_pending_until: Optional[datetime] = None
    extraction_method: Optional[str] = None
    extraction_quality: Optional[str] = None
    has_audio_transcript: bool = False
    created_at: datetime
    user_id: Optional[str] = None
    contributor_id: Optional[str] = None
    is_owner: bool = False
    extractor_display_name: Optional[str] = None
    is_public: bool = False
    moderation_status: Optional[Literal["active", "hidden"]] = None
    review_state: Optional[Literal["source_incomplete", "needs_review", "ready"]] = None
    review_summary: Optional[str] = None
    uncertainty_count: int = 0
    extraction_evidence: Optional[dict] = None
    content_revision: Optional[int] = 1
    
    model_config = ConfigDict(from_attributes=True)


class RecipeListItem(BaseModel):
    """Simplified recipe for list views."""
    id: UUID
    title: str
    source_url: str
    source_type: str
    thumbnail_url: Optional[str] = None
    extraction_quality: Optional[str] = None
    has_audio_transcript: bool = False
    tags: list[str] = []
    meal_types: list[str] = []
    servings: Optional[int] = None
    total_time: Optional[str] = None
    created_at: datetime
    user_id: Optional[str] = None
    contributor_id: Optional[str] = None
    is_owner: bool = False
    is_saved: Optional[bool] = None
    is_public: bool = False
    extractor_display_name: Optional[str] = None  # For attribution on Discover
    moderation_status: Optional[Literal["active", "hidden"]] = None
    review_state: Optional[Literal["source_incomplete", "needs_review", "ready"]] = None
    review_summary: Optional[str] = None
    uncertainty_count: int = 0
    
    model_config = ConfigDict(from_attributes=True)


class RecipeSearchResult(BaseModel):
    """Recipe search result with relevance info."""
    recipe: RecipeListItem
    match_type: str = "title"  # title|ingredient|tag


class IngredientMatchResult(BaseModel):
    """Recipe with ingredient match information."""
    recipe: RecipeListItem
    matched_ingredients: list[str] = []  # Ingredients from recipe that matched
    total_ingredients: int = 0  # Total ingredients in the recipe
    match_count: int = 0  # Number of matched ingredients
    match_percentage: float = 0.0  # Percentage of recipe ingredients matched
    missing_ingredients: list[str] = []  # Ingredients needed but not provided


class IngredientSearchResponse(BaseModel):
    """Response for ingredient-based recipe search."""
    results: list[IngredientMatchResult]
    query_ingredients: list[str]  # The ingredients the user searched for
    total: int  # Total number of matching recipes


# ============================================================
# Extraction Job Schemas
# ============================================================

class ExtractionJobCreate(BaseModel):
    """Request to start a new extraction."""
    url: str
    location: str = "Guam"
    notes: str = ""


class ExtractionJobResponse(BaseModel):
    """Extraction job status response."""
    id: UUID
    url: str
    location: str
    notes: str
    status: str  # processing|completed|failed
    progress: int  # 0-100
    current_step: str
    message: str
    estimated_duration: int
    recipe_id: Optional[UUID] = None
    error_message: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    completed_at: Optional[datetime] = None
    
    model_config = ConfigDict(from_attributes=True)


# ============================================================
# Utility Schemas
# ============================================================

class HealthResponse(BaseModel):
    """Public process-liveness response with no dependency detail."""
    status: str = "ok"


class DiagnosticResponse(BaseModel):
    """Admin-only dependency configuration and reachability response."""
    status: str
    environment: str
    dependencies: dict[str, str]
    disabled_ai_capabilities: list[str]
    job_queue: dict[str, int] = Field(default_factory=dict)
    deletion_cleanup_queue: dict[str, int] = Field(default_factory=dict)
    ai_usage: dict[str, int] = Field(default_factory=dict)


class ErrorResponse(BaseModel):
    """Standard error response."""
    detail: str
    error_code: Optional[str] = None


class PaginatedResponse(BaseModel):
    """Generic paginated response wrapper."""
    items: list
    total: int
    page: int
    per_page: int
    has_more: bool
