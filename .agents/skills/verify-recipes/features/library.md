# Library, sharing, and offline recipes

Find and organize recipes, give someone a link, and keep a copy for offline use.

## Sub-features

- `find` covers Library search and the Discover **Surprise me** library pool.
- `collection` groups personal recipes and Discover saves.
- `share-link` checks private-link access, saved copies, and revocation.
- `offline` reopens a downloaded recipe and removes its local copy.

## How to get to it (user POV)

Use **Library** for search, filters, and Collections. Use **Discover** for
public recipes and **Surprise me**. On a recipe detail use **Share recipe** for
sharing, or the offline action in the recipe's menu. Open **Offline recipes**
and **Sharing links** from Settings.

## Driving it with agent-device

Preconditions: An owned private recipe from [manual capture](capture.md), a
synthetic discoverable recipe for save/search, and a second fixture
for link access. Use current snapshot refs for recipes and collection rows.

- **Find.** Search Library for a unique title and apply its source filter.
  Open the result and clear the filters. In Discover open **Surprise me**,
  select **From my recipes**, and pick a meal type present in your fixtures.
  Check each result is owned or saved, using `recipes` and `saved_recipes`.
- **Collection.** Create a collection with a synthetic name. Use **Add selected
  recipes to collection** in the Library or the recipe's collection action.
  Reopen the collection, remove one recipe, and verify `collection_recipes`
  changes while the recipe remains in Library.
- **Share link.** From an owned private recipe use
  `"$DEVICE" press 'label="Share recipe"'`. Create the link in the share sheet
  and open it independently as the second fixture using the local app's link
  route. Confirm attribution and scope. If saving a copy is offered, reopen
  the copy in the recipient's library and confirm separate ownership. Use
  **Sharing links** to turn off the original link and verify the old token
  cannot open it again. Keep the token out of evidence.
- **Offline.** Download an owned recipe and confirm its listing in
  **Offline recipes**. Stop the run's API only, confirm `/up` is unreachable,
  and leave Metro up. Open the cached recipe with **Open <title> offline**,
  check ingredients and steps, and enter Cook Mode. Restart the run's API
  with `start_api` and run Doctor. Remove the offline copy and verify it
  disappears from the offline list while the server recipe still exists.

## Gotchas

- Share links may use a public web hostname. Use the local API and local app
  route for the synthetic token. The public web resolver is outside this run.
- Before stopping the API, check its claim and listener PID. Release the
  exact stopped process before restarting.
- Avoid a sign-out or a fixture change during the offline case. That exercises
  a different ownership boundary from a network outage.
