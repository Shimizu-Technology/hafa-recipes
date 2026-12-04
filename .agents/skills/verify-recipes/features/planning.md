# Meal planning, groceries, and pantry

Plan meals from saved recipes, turn the week into groceries, and track what is
already at home.

## Sub-features

- `plan` adds a meal and adjusts planned servings.
- `shop` reviews and adds groceries, then checks and clears an item.
- `pantry` moves bought items to pantry and searches matching recipes.
- `grocery-household` confirms the shared list with two fixture accounts.

## How to get to it (user POV)

Use **Plan** to choose a day and meal and to review the week's groceries.
Use **Grocery** to shop, use its overflow for list actions, and open pantry
with **Open my pantry**. In Discover, **What can I make?** searches by
ingredient.

## Driving it with agent-device

Preconditions: A private recipe with a known measured ingredient and serving
count. Add a second synthetic recipe with overlapping ingredients for the
review totals. Use a separate synthetic account and list for household coverage.

- **Plan.** Use **Add meal for <day>**, pick a meal and select the fixture.
  Change **Planned servings** and tap **Save servings**. Reopen Plan and confirm
  the chosen day, meal, recipe, and serving count in `meal_plan_entries`.
- **Shop.** Tap `'label="Review week groceries"'`. Compare the ingredient
  totals with the planned servings, including overlapping items and any
  missing amounts. Tap **Add reviewed groceries**, find the items in Grocery,
  and check one. Use the overflow's **Clear checked** action and verify the
  corresponding change in `grocery_items`. Repeat from a recipe's
  add-to-grocery action for that entry point.
- **Pantry.** Check a different item and choose **Add … checked … to pantry**
  using the current snapshot. Verify the item and amount in pantry. Add a
  synthetic item with **Pantry items to add** and **Add pantry items**, then
  use **What can I make?** and check matching and missing ingredients against
  the saved fixtures.
- **Household.** Use the grocery overflow to invite the second fixture to
  the synthetic list. Open the invite on the second device through the local
  app and verify that one item added or checked on the first device appears
  on the other. Check the two memberships and the shared list's single item
  in the run DB. Keep invite codes out of screenshots and logs.

## Gotchas

- Use the same run API and database for both devices in a sync case. Stop the
  first device before booting the second when the case permits it.
- Verify whether Grocery or Pantry shows the personal or household scope
  before comparing counts. Treat future roadmap controls as blocked if absent.
