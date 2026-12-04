# Håfa Recipes Release Journeys — 3.1.0 (128)

- **Ticket:** Shimizu-Technology/hafa-recipes#763 (program `hafa-recipes-2027`)
- **Date:** 2026-12-05 (Guam / ChST)
- **Checkout:** `5e7e3accca4e0dd69ec5ec491c480f00e39a85fb` (`origin/main`, PR #847 — matches TestFlight release candidate `3.1.0 (128)`)
- **Native build:** `HfaRecipes.app` (`3.1.0` build `128`, `Debug`, `arm64`, `iphonesimulator`), served by local Metro (`127.0.0.1:8222`, `--no-dev --minify`)
- **Local API & DB:** Isolated loopback API (`127.0.0.1:8822`) on throwaway database `hafa_recipes_verify_beeq2oi7` (migrations complete through version 67; dropped on teardown)
- **Cost provider path (J4.3):** Local loopback OpenAI-compatible stub (`127.0.0.1:8823`, configured via `OPENAI_BASE_URL` and `ALLOW_PAID_AI_IN_DEVELOPMENT=true` in the run's private `api.env`; zero product code changes, no external OpenAI calls)
- **Auth fixture:** Existing development Clerk email-code fixture (authenticated via development Clerk test code; `clerk_identities` matched 1 row for the dev issuer; no fixture addresses or IDs recorded)
- **Verify run ID:** `run.BEeq2Oi7`

## Journey Summary

| Journey | Description | iOS 18.5 (`iPhone 16 Pro`) | iOS 26.5 (`iPhone 17 Pro`) |
| --- | --- | --- | --- |
| **J4.1** | Copy ingredients + long-press copy of one step (exact pasteboard text) | **PASS** | **PASS** |
| **J4.2** | Discover → Surprise me → "From my recipes", Dinner (excludes another fixture's public dinner) | **PASS** | **PASS** |
| **J4.3** | Save 5-ingredient manual recipe → estimated cost appears → edit 1 ingredient → total updates | **PASS** | **PASS** |
| **J4.4** | Usage analytics opt-out / opt-in (PostHog) | **Not run (deferred)** | **Not run (deferred)** |
| **J4.5** | Add plan entry + check off grocery item + Clear checked → ChST week counts as planned & shopped | **PASS** | **PASS** |

---

## Detailed Results

### J4.1 — Copy ingredients & long-press copy of one step

- **Expected:** Tapping **Copy ingredients** puts the exact ingredient list on the pasteboard; long-pressing a step and tapping **Copy** puts the exact step text on the pasteboard.
- **Observed (iOS 18.5 & iOS 26.5):**
  - **Copy ingredients** pasteboard readback (exact match on both runtimes):
    ```text
    1 lb chicken breast
    2 cups jasmine rice
    4 cloves garlic
    3 tbsp soy sauce
    2 stalks green onion
    ```
  - **Long-press Step 1 → Copy** pasteboard readback (exact match on both runtimes):
    ```text
    Sear chicken breast with garlic until golden.
    ```
- **Evidence:**
  - iOS 18.5: [j4.1-01-copy-ingredients.png](ios-18.5/j4.1-01-copy-ingredients.png), [j4.1-02-longpress-step-menu.png](ios-18.5/j4.1-02-longpress-step-menu.png)
  - iOS 26.5: [j4.1-01-copy-ingredients.png](ios-26.5/j4.1-01-copy-ingredients.png), [j4.1-02-longpress-step-menu.png](ios-26.5/j4.1-02-longpress-step-menu.png)

### J4.2 — Discover → Surprise me → "From my recipes", Dinner

- **Setup:** Seeded one public dinner recipe owned by a separate synthetic user (`QA Other Fixture Public Dinner`, `is_public = true`, `mealTypes = ["dinner"]`) and one private dinner recipe owned by the signed-in fixture (`QA Fixture Own Dinner 18.5` / `QA Fixture Own Dinner 26.5`, `is_public = false`, `mealTypes = ["dinner"]`). Confirmed `QA Other Fixture Public Dinner` is visible in public Discover and returned by `GET /api/recipes/discover/random?meal_type=dinner`.
- **Expected:** Choosing **Discover → Surprise me → From my recipes → Random Dinner** returns only the fixture's own or saved dinner recipes and excludes `QA Other Fixture Public Dinner`.
- **Observed:**
  - **iOS 18.5:** 4/4 draws (`GET /api/recipes/discover/random?meal_type=dinner&scope=library`) returned `QA Fixture Own Dinner 18.5` (`36a62674-9bba-4a71-a0e7-88eca8640e8a`); `QA Other Fixture Public Dinner` never appeared.
  - **iOS 26.5:** 3/3 draws returned `QA Fixture Own Dinner 26.5` (`6cf12e1f-201c-483e-9277-11d65683aea7`); `QA Other Fixture Public Dinner` never appeared.
- **Evidence:**
  - iOS 18.5: [j4.2-01-surprise-modal.png](ios-18.5/j4.2-01-surprise-modal.png), [j4.2-02-surprise-result.png](ios-18.5/j4.2-02-surprise-result.png)
  - iOS 26.5: [j4.2-01-surprise-modal.png](ios-26.5/j4.2-01-surprise-modal.png), [j4.2-02-surprise-result.png](ios-26.5/j4.2-02-surprise-result.png)

### J4.3 — 5-ingredient manual recipe cost estimate & update on edit

- **Expected:** Saving a manual recipe with 5 ingredients shows an estimated cost within a few seconds; editing one ingredient recalculates and updates the total.
- **Observed (identical on iOS 18.5 and iOS 26.5 against the deterministic local fake OpenAI provider):**
  - Initial 5-ingredient save (`1 lb chicken breast`, `2 cups jasmine rice`, `4 cloves garlic`, `3 tbsp soy sauce`, `2 stalks green onion`):
    - Individual ingredient prices populated within seconds: `$4.93`, `$8.49`, `$2.30`, `$7.65`, `$2.51`.
    - **Estimated Total Cost:** **`$25.88`** (confirmed in UI and `recipes.extracted->>'totalEstimatedCost'`).
  - Edited Ingredient 1 (`chicken breast` → `ribeye steak`, priced at `$4.40`; unchanged 4 ingredients reused their cached prices):
    - **Estimated Total Cost updated:** **`$25.88` → `$25.35`** (confirmed in UI and DB).
- **Evidence:**
  - iOS 18.5: [j4.3-01-manual-form.png](ios-18.5/j4.3-01-manual-form.png), [j4.3-02-estimated-cost-before.png](ios-18.5/j4.3-02-estimated-cost-before.png), [j4.3-03-estimated-cost-after.png](ios-18.5/j4.3-03-estimated-cost-after.png)
  - iOS 26.5: [j4.3-01-manual-form.png](ios-26.5/j4.3-01-manual-form.png), [j4.3-02-estimated-cost-before.png](ios-26.5/j4.3-02-estimated-cost-before.png), [j4.3-03-estimated-cost-after.png](ios-26.5/j4.3-03-estimated-cost-after.png)

### J4.4 — Usage analytics (PostHog)

- **Status:** **Not run — deferred by Leon** (no `EXPO_PUBLIC_POSTHOG_KEY` is configured for 3.1.0 (128); PostHog no-op behavior is covered by `mobile/lib/usageAnalytics.test.ts` recorded in `output/recipes-release-2026-12-04/RELEASE.md`).

### J4.5 — Weekly plan + grocery checkoff + Clear checked (ChST week)

- **Expected:** Adding a plan entry for the current ChST week, adding groceries from the plan, checking off one item, and tapping **Clear checked** removes the checked grocery item while preserving the check-off record so the current ChST week (`2026-11-30`) counts as both `planned: true` and `shopped: true`.
- **Observed (both iOS 18.5 and iOS 26.5):**
  - Added `QA Fixture Own Dinner` to Saturday, Dec 5 (`2026-12-05`, today in `Pacific/Guam` / ChST).
  - Reviewed week groceries (`3` items added), checked off `3 cloves garlic, minced`, opened overflow menu → **Clear checked (1)** → confirmed **Clear**.
  - Verified in DB (`grocery_items`, `meal_plan_entries`, `grocery_checkoffs`) and via the `grocery_measure` admin handler (`GET /api/admin/grocery-measure/{list_id}`):
    - `remaining_grocery_items = 2`, `remaining_checked_items = 0`
    - `week_start = "2026-11-30"`, `planned = true`, `shopped = true`, `checked_items = 1`, `plan_origin_checked_items = 1`
  - **Note observed during iOS 18.5 run:** `admin.py`'s `grocery_measure` filters `MealPlanEntry.date >= joined_day` (ChST date when the member joined the grocery list). Planning an earlier day of the same week (`2026-11-30`, before `joined_at = 2026-12-05`) does not count as `planned` for a brand-new list; planning today (`2026-12-05`) or later in the week counts as `planned: true`.
- **Evidence:**
  - iOS 18.5: [j4.5-01-plan-entry.png](ios-18.5/j4.5-01-plan-entry.png), [j4.5-02-grocery-checked.png](ios-18.5/j4.5-02-grocery-checked.png), [j4.5-03-grocery-cleared.png](ios-18.5/j4.5-03-grocery-cleared.png), [j4.5-db-check.txt](ios-18.5/j4.5-db-check.txt), [j4.5-admin-measure.json](ios-18.5/j4.5-admin-measure.json)
  - iOS 26.5: [j4.5-01-plan-entry.png](ios-26.5/j4.5-01-plan-entry.png), [j4.5-02-grocery-checked.png](ios-26.5/j4.5-02-grocery-checked.png), [j4.5-03-grocery-cleared.png](ios-26.5/j4.5-03-grocery-cleared.png), [j4.5-db-check.txt](ios-26.5/j4.5-db-check.txt), [j4.5-admin-measure.json](ios-26.5/j4.5-admin-measure.json)

---

## Teardown & Cleanup

- Cleared synthetic pasteboards and signed out the dev fixture on both simulators.
- Uninstalled `com.shimizutechnology.recipeextractor` from previously clean `iPhone 17 Pro` (iOS 26.5).
- Closed and shut down both simulators we booted (`iPhone 16 Pro` iOS 18.5, `iPhone 17 Pro` iOS 26.5) via T3 `device_close(shutdown=true)` and released their `dev-lifecycle` claims.
- Terminated all owned local processes (fake OpenAI stub `:8823`, local API `:8822`, Metro `:8222`); `dev-lifecycle status` reports `Active owned resources: none` and ports `8822`, `8222`, `8823` are free.
- Dropped throwaway loopback database `hafa_recipes_verify_beeq2oi7` on `127.0.0.1:5432`.
- Restored `mobile/app/(auth)/sign-in.tsx` to `origin/main`, removed `mobile/ios/` and private scratch env/fixture files.
