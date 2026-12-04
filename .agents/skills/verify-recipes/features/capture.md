# Recipe capture and review

Save a recipe from its source, inspect the extracted content before it is
trusted, and reopen the saved result from Library.

## Sub-features

- `manual-copy` creates a private recipe, reopens its detail, and verifies
  **Copy ingredients** and the saved row.
- `import-link`, `import-text`, `import-image`, and `import-share` exercise
  link, pasted text, image, and iOS share-sheet entry points independently.
- `review` checks uncertain amounts, edits, save retries, and private drafts.

## How to get to it (user POV)

From Library tap **Import a recipe**. Use the link field and
**Import Recipe**, or under **Other ways to add** choose **Paste recipe text**,
**Scan photos or screenshots**, or **Write your own recipe**. For a native
share, open a fixture source in Safari or Photos and use the system Share
sheet to send it to Håfa Recipes. Reopen imported recipes through import
activity or the Library card.

## Driving it with agent-device

Preconditions: [Sign in](account.md) and pass Doctor. Use fresh synthetic
titles and source fixtures. Before each tap, use `"$DEVICE" snapshot -i` for
the current label or ref, then `"$DEVICE" press <ref-or-label>`.

- **Manual smoke.** Tap **Write your own recipe**. Fill **Recipe name** with
  `QA Lime Rice 18.5` or `QA Lime Rice 26.5` plus a suffix for a retry. Add
  `rice`, quantity `1`, unit `cup`, and a step such as `Stir and serve.`
  Choose private visibility and tap **Save private**. Confirm the saved
  detail opens. Return to Library and reopen the card with that title.
  Open **Ingredients** and press `'label="Copy ingredients"'`. Capture the
  **Ingredients copied** feedback and run `"$DEVICE" clipboard read` to
  verify `1 cup rice`. For a paste-specific check, paste into an unsent local
  text field. Clear the text and pasteboard after checking it.
  Query the saved effect in the same PostgreSQL environment as Doctor.

  Set `TITLE` to the exact title you entered. Export `FIXTURE_APP_USER_ID` privately
  to the signed-in fixture's application user ID. In the run database, look up
  `clerk_identities.app_user_id` by the development issuer in the run's
  `api.env` and the signed-in fixture's `clerk_user_id` saved during
  [fixture setup](account.md). Require exactly one matching row and keep
  identity values out of tool output and evidence.

  ```bash
  : "${TITLE:?set TITLE to the exact title entered, including any retry suffix}"
  : "${FIXTURE_APP_USER_ID:?set privately for the signed-in fixture}"
  psql -Xw -v ON_ERROR_STOP=1 -v title="$TITLE" <<'SQL'
  \getenv owner FIXTURE_APP_USER_ID
  SELECT r.id, r.source_type, r.review_state, r.is_public,
         (r.user_id::text = :'owner') AS owned_by_signed_in_fixture,
         r.extracted->>'title' AS title,
         r.extracted #> '{components,0,ingredients}' AS ingredients,
         r.extracted #> '{components,0,steps}' AS steps
  FROM recipes AS r
  WHERE r.extracted->>'title' = :'title';
  SQL
  ```

  Expect one manual row, private and owned by a dev fixture, with the exact
  title, ingredient, quantity, unit, and instruction.
- **Links and shares.** For URL capture, import a permitted fixture link via
  the app. Under the native share case, share a different permitted fixture
  via Safari, then inspect the queued entry in Recipes. Exercise website
  and video sources separately. Check the source attribution, ingredient
  amounts, and one saved row per completed capture. Reimport the same link
  and check the duplicate choice without creating an unintended extra row.
- **Text and images.** Paste synthetic recipe text in **Paste recipe text**
  and tap **Import Recipe**. Separately choose a synthetic image or ordered
  group of images using Photos, then import from the selection. Review the
  title, each quantity, the order of steps, and any missing values. For scan
  coverage on a simulator, use a fixture in Photos and record camera-only
  coverage as blocked if the device has no camera feed.
- **Review.** Choose a source whose instructions or amounts are incomplete.
  Check that the missing fields are identified without inventing values. Use
  **Edit** to fix one value, then save privately and reopen. Where a photo
  recovery offers **Save draft**, verify it stays private and flagged until the
  missing steps or ingredients are added. If a save response fails, inspect
  **Retry Save** and verify the retry produces a single owned row.

## Gotchas

- The smoke uses no extraction provider. Provider-backed cases need approved
  test credentials and fixture URLs or images. Keep live billing and customer
  sources out of verification. The default local API disables its job worker.
  If testing a permitted provider-backed job, confirm the dedicated database
  and test provider before enabling that worker for the run. Record which
  provider boundary was exercised.
- Load synthetic images with `xcrun simctl addmedia` only if needed, using the
  exact owned simulator. Drive Photos and the share sheet with agent-device.
- Long forms and the keyboard may put a visible accessibility ref offscreen.
  Scroll to the field and refresh the snapshot before pressing its ref.
  If the multiline instruction keyboard covers **Save private**, focus a
  visible single-line field such as the ingredient notes and use
  `"$DEVICE" keyboard enter` before tapping Save.
