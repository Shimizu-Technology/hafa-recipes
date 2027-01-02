/**
 * Recipe types matching the FastAPI backend schemas.
 */

export interface QuantityEstimate {
  quantity: string;
  unit: string | null;
  reason: string;
}

/** An amount from a recipe page linked in the post. Offered beside a blank amount, never applied. */
export interface SiteSuggestion {
  quantity: string;
  unit: string | null;
  site: string;
}

export interface Ingredient {
  quantity: string | null;
  unit: string | null;
  name: string;
  notes?: string | null;
  estimatedCost?: number | null;
  /** A suggested amount, never a quantity claimed to be in the source. */
  quantityEstimate?: QuantityEstimate | null;
  siteSuggestion?: SiteSuggestion | null;
}

export interface RecipeComponent {
  name: string;
  ingredients: Ingredient[];
  steps: string[];
  notes?: string | null;
}

export interface Times {
  prep: string | null;
  cook: string | null;
  total: string | null;
}

export interface NutritionValues {
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  fiber: number | null;
  sugar: number | null;
  sodium: number | null;
}

export interface Nutrition {
  perServing: NutritionValues;
  total: NutritionValues;
  servingBasis?: 'source' | 'recipe_servings' | 'whole_recipe';
  servingsUsed?: number | null;
  assumptions?: string[];
  sourceServingSize?: string;
  sourcePerServing?: Partial<NutritionValues> | null;
}

export type DerivedValueStatus = 'current' | 'stale' | 'unverified' | 'unavailable';

export interface DerivedValueMetadata {
  status: DerivedValueStatus;
  source: string;
  model?: string | null;
  dataVersion: string;
  calculatedAt?: string | null;
  dependencyFingerprint: string;
  reason?: string;
  errorCode?: string;
  assumptions?: string[];
  servingBasis?: 'source' | 'recipe_servings' | 'whole_recipe';
  servingsUsed?: number | null;
}

export interface RecipeDerivedData {
  nutrition: DerivedValueMetadata;
  cost: DerivedValueMetadata;
  tags: DerivedValueMetadata;
  times: DerivedValueMetadata;
}

export interface Media {
  thumbnail: string | null;
}

export interface RecipeExtracted {
  title: string;
  sourceUrl: string;
  servings: number | null;
  times: Times;
  components: RecipeComponent[];
  ingredients: Ingredient[];
  steps: string[];
  equipment: string[] | null;
  notes?: string | null;
  mealTypes?: string[];
  tags: string[];
  media: Media;
  totalEstimatedCost: number | null;
  costLocation: string;
  nutrition: Nutrition;
  derivedData?: RecipeDerivedData;
  // Confidence info (set when extraction quality is uncertain)
  sourceIncomplete?: boolean;
  lowConfidence?: boolean;
  confidenceWarning?: string | null;
  /** Set on a private copy saved from a Håfa link: the sharer's public name, or null. */
  sharedCopy?: { sharedBy: string | null } | null;
}

export interface Recipe {
  id: string;
  source_url: string;
  source_type: string;
  raw_text?: string | null;
  extracted: RecipeExtracted;
  thumbnail_url: string | null;
  thumbnail_pending?: boolean;
  thumbnail_pending_until?: string | null;
  cost_estimate_pending_until?: string | null;
  extraction_method: string | null;
  extraction_quality: string | null;
  has_audio_transcript: boolean;
  created_at: string;
  user_id: string | null;
  contributor_id?: string | null;
  is_owner?: boolean;
  extractor_display_name: string | null;
  is_public: boolean;
  moderation_status?: 'active' | 'hidden' | null;
  review_state?: RecipeReviewState | null;
  review_summary?: string | null;
  uncertainty_count?: number;
  extraction_evidence?: Record<string, unknown> | null;
  content_revision?: number | null;
}

export type RecipeReviewState = 'source_incomplete' | 'needs_review' | 'ready';

export interface RecipeListItem {
  id: string;
  title: string;
  source_url: string;
  source_type: string;
  thumbnail_url: string | null;
  extraction_quality: string | null;
  has_audio_transcript: boolean;
  tags: string[];
  meal_types?: string[];
  servings: number | null;
  total_time: string | null;
  created_at: string;
  user_id: string | null;
  contributor_id?: string | null;
  is_owner?: boolean;
  /** Undefined only while talking to an API version from before feed-level saved state. */
  is_saved?: boolean | null;
  extractor_display_name: string | null;
  is_public: boolean;
  moderation_status?: 'active' | 'hidden' | null;
  review_state?: RecipeReviewState | null;
  review_summary?: string | null;
  uncertainty_count?: number;
}

/** Owner view of a recipe's unlisted link. The link itself is only returned when it is created. */
export interface RecipeShareLinkStatus {
  active: boolean;
  created_at: string | null;
}

/** A recipe with an active unlisted link (GET /api/recipes/share-links). Never includes the link. */
export interface RecipeShareLinkSummary {
  recipe_id: string;
  title: string;
  thumbnail_url: string | null;
  created_at: string;
}

/** The allowlisted recipe a Håfa link opens (GET /public/r/{key}/data). */
export interface SharedRecipe {
  id: string;
  title: string;
  creator: string;
  servings: number | null;
  time: string | null;
  components: {
    name: string;
    ingredients: Pick<Ingredient, 'name' | 'quantity' | 'unit' | 'notes' | 'quantityEstimate'>[];
    steps: string[];
    notes?: string | null;
  }[];
  notes: string | null;
  source_url: string | null;
}

export interface PaginatedRecipes {
  items: RecipeListItem[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

// ============================================================
// Ingredient Search Types
// ============================================================

export interface IngredientMatchResult {
  recipe: RecipeListItem;
  matched_ingredients: string[];
  total_ingredients: number;
  match_count: number;
  match_percentage: number;
  missing_ingredients: string[];
}

export interface IngredientSearchResponse {
  results: IngredientMatchResult[];
  query_ingredients: string[];
  total: number;
}

export interface ExtractRequest {
  url: string;
  location?: string;
  notes?: string;
  is_public?: boolean;  // Defaults to private unless the user explicitly shares it
}

export interface ExtractResponse {
  id: string;
  recipe: RecipeExtracted;
  is_existing: boolean;
}

export interface JobStatus {
  id: string;
  url: string;
  job_kind?: 'extract' | 'reextract';
  location?: string;
  notes?: string;
  requested_is_public?: boolean;
  status: 'queued' | 'claimed' | 'processing' | 'completed' | 'failed' | 'cancelled' | 'expired';
  progress: number;
  current_step: string;
  message: string;
  recipe_id: string | null;
  error_message: string | null;
  error_code?: string | null;
  attempt_count?: number;
  max_attempts?: number;
  next_attempt_at?: string | null;
  low_confidence?: boolean;  // True if extraction quality is uncertain
  confidence_warning?: string | null;  // Warning message for user
  can_save_draft?: boolean;
  review_state?: RecipeReviewState | null;
  review_summary?: string | null;
  created_at?: string;
  updated_at?: string;
  completed_at?: string | null;
}

export interface Location {
  code: string;
  name: string;
  description: string;
}

// ============================================================
// Grocery List Types
// ============================================================

export interface GroceryItem {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  notes: string | null;
  checked: boolean;
  recipe_id: string | null;
  recipe_title: string | null;
  added_by_name: string | null;  // Who added this item (for shared lists)
  created_at: string;
  updated_at: string;
}

export interface GroceryItemCreate {
  name: string;
  quantity?: string | null;
  unit?: string | null;
  notes?: string | null;
  recipe_id?: string | null;
  recipe_title?: string | null;
}

export interface GroceryCount {
  total: number;
  unchecked: number;
  checked: number;
}

// ============================================================
// Shared Grocery List Types
// ============================================================

export interface GroceryListMember {
  user_id: string;
  display_name: string | null;
  joined_at: string;
  is_you: boolean;
  role?: 'manager' | 'member';
}

export interface GroceryListInfo {
  id: string;
  name: string;
  is_shared: boolean;
  household_enabled?: boolean;
  members: GroceryListMember[];
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface GrocerySnapshot {
  account_scope_id: string;
  list: GroceryListInfo;
  items: GroceryItem[];
  total: number;
  unchecked: number;
  checked: number;
  server_time: string;
}

export type GroceryMutationOperation = 'add' | 'update' | 'set_checked' | 'delete';

export type GroceryItemChanges = Partial<
  Pick<GroceryItemCreate, 'name' | 'quantity' | 'unit' | 'notes'>
>;

export interface GroceryMutationRequest {
  mutation_id: string;
  operation: GroceryMutationOperation;
  list_id: string;
  item_id: string;
  item?: GroceryItemCreate;
  changes?: GroceryItemChanges;
  checked?: boolean;
}

export interface GroceryMutationResponse {
  mutation_id: string;
  replayed: boolean;
  snapshot: GrocerySnapshot;
}

export interface GroceryWidgetCredential {
  credential_id: string;
  token: string;
  list_id: string;
  account_scope_id: string;
  scopes: string[];
  issued_at: string;
  expires_at: string;
}

export interface GroceryInvite {
  invite_code: string;
  deep_link: string;
  list_name: string;
  created_by_name: string | null;
}

export interface InvitePreview {
  list_name: string;
  member_count: number;
  members: string[];
  created_by_name: string | null;
  is_valid: boolean;
  already_member: boolean;
}

// ============================================================
// Chat Types
// ============================================================

export type ChatDeliveryStatus = 'sending' | 'sent' | 'failed' | 'cancelled';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  image_url?: string;  // Optional image URL for vision
  id?: string;
  status?: ChatDeliveryStatus;
  error_message?: string;
  request_content?: string;
  has_image?: boolean;
  /** Recipes the answer links to, kept with the saved conversation. */
  recipe_refs?: ChatRecipeRef[];
}

export interface ChatRequest {
  message: string;
  history?: ChatMessage[];
  image_base64?: string;  // Optional base64 image for vision
}

/** One of the user's own recipes that a chat answer mentions. */
export interface ChatRecipeRef {
  id: string;
  title: string;
  image_url: string | null;
}

export interface ChatResponse {
  response: string;
  /** Absent on servers older than library-aware chat; treat as none. */
  recipe_refs?: ChatRecipeRef[];
}

// ============================================================
// Collections
// ============================================================

export interface Collection {
  id: string;
  name: string;
  emoji: string | null;
  recipe_count: number;
  created_at: string;
  updated_at: string;
  preview_thumbnails?: (string | null)[];
}

export interface CollectionRecipe {
  id: string;
  title: string;
  source_type: string;
  thumbnail_url: string | null;
  tags: string[];
  total_time: string | null;
  servings: number | null;
  review_state?: RecipeReviewState | null;
  added_at: string;
}

// ============================================================
// Meal Planning Types
// ============================================================

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface MealPlanEntry {
  planned_servings?: number | null;
  id: string;
  date: string; // ISO date string (YYYY-MM-DD)
  meal_type: MealType;
  recipe_id: string;
  recipe_title: string;
  recipe_thumbnail: string | null;
  notes: string | null;
  servings: string | null;
  recipe_review_state?: RecipeReviewState | null;
  created_at: string;
}

/** One thing to buy for a stretch of the plan, joined across the meals that need it. */
export interface PlanGroceryLine {
  name: string;
  unit: string | null;
  /** The amounts that could be added up. */
  quantity: string | null;
  /** Amounts that can't be added, such as "2-3". */
  apart: string[];
  /** How many times a recipe gave no amount. */
  missing: number;
  /** Something every kitchen has, such as water. */
  at_home: boolean;
  /** Positions in the review's `items` this line stands for. */
  items: number[];
  sources: { recipe_id: string; recipe_title: string; meals: number }[];
}

export interface PlanGroceryReview {
  list_id: string;
  preview_token: string;
  items: { name: string; quantity: string | null; unit: string | null; recipe_title: string; unscaled: boolean }[];
  items_added: number;
  items_missing_amount: number;
  items_unscaled: number;
  recipes_processed: number;
  lines: PlanGroceryLine[];
  on_list?: PlanGroceryOnList[];
}

/** A review line with something on the grocery list. With none of the optional parts, it's there for other meals. */
export interface PlanGroceryOnList {
  line: number;
  /** There's enough already. */
  same_recipes: boolean;
  /** All or some of that was checked off lately. */
  checked?: 'all' | 'some';
  /** It's there, in an amount that can't be compared. */
  unsure?: boolean;
  /** Only part is there: what's still missing, and the amounts that aren't, when they're plain numbers. */
  still?: Pick<PlanGroceryLine, 'name' | 'unit' | 'quantity' | 'apart' | 'missing' | 'sources'>;
  have?: string | null;
  have_checked?: string | null;
}

export interface MealPlanEntryCreate {
  planned_servings?: number | null;
  date: string;
  meal_type: MealType;
  recipe_id: string;
  recipe_title: string;
  recipe_thumbnail?: string | null;
  notes?: string | null;
  servings?: string | null;
}

export interface DayMeals {
  date: string;
  breakfast: MealPlanEntry[];
  lunch: MealPlanEntry[];
  dinner: MealPlanEntry[];
  snack: MealPlanEntry[];
}

export interface WeekPlan {
  week_start: string;
  week_end: string;
  days: DayMeals[];
}
