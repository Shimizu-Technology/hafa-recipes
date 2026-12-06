# Håfa Recipes 3.2.0 App Store submission record

Date: 2026-12-06. Leon installed 3.2.0 (129) from TestFlight, confirmed it, and approved sending it to the App Store.

## Result

- App Store version: **3.2.0** (iOS), ID `4eec69d3-56ff-43c4-8beb-bd0e3aef44ec`, created fresh (none existed).
- Build: **3.2.0 (129)**, ASC build `6af03b35-ea0f-4883-b2b9-681723fc67a1`, `VALID` (record: `output/recipes-testflight-3.2.0/result.md`).
- Release type: **`AFTER_APPROVAL`** (automatic release after approval), same as 3.1.0.
- Review submission: `95b940d4-763c-4b59-ba59-d3d920fba7b0`, submitted `2026-12-06T10:38:25Z`.
- State: **`WAITING_FOR_REVIEW`** (`appStoreState` and `appVersionState` on the version, and the review submission itself).
- 3.1.0 (`96c3b2e9-b57c-4305-ac49-6559d9a8145f`) is still `READY_FOR_SALE` and was not changed.

## What's New (`en-US`)

```
• A warm new Coffee & Cinnamon look, with a new app icon.
• New recipes now start public, so other cooks can find them in Discover, with credit to you. Prefer to keep yours to yourself? Pick Private as your default in Settings → Sharing.
• Recipes shared in from other apps have a one-tap "Make private".
• Fewer unexpected sign-outs.
```

## Carried over from 3.1.0 (ASC copied these into the new version; verified present)

- Description (1,705 characters), keywords, promotional text, marketing URL `https://hafa-recipes.com`, support URL `https://hafa-recipes.com/support`, copyright `2026 Shimizu Technology`.
- Screenshots: 6 iPhone 6.7" and 6 iPad 12.9" (same files as 3.1.0).
- App Information is app-level, not per version, and was not touched: name, subtitle, privacy policy URL `https://hafa-recipes.com/privacy`, categories, age rating declaration (`FOUR_PLUS`). App Privacy answers are unchanged because data collection did not change.
- App Review details: same contact and same dedicated reviewer demo account as 3.1.0 (copied by App Store Connect; no credentials were created, edited or recorded here). The notes are 3.1.0's, plus one added sentence: new recipes start Public by default and this is changeable in Settings → Sharing; the publishing agreement shows the first time a recipe is published, with "Save private instead"; a shared-in recipe can be made private from its Saved card.

## Flags for Leon

- **Screenshots are still the 3.1.0 set**, taken before the Coffee & Cinnamon colors and the new icon, so they most likely show the old teal look. Apple allows this. Replace them in App Store Connect whenever new ones are ready (a metadata edit; a new build is not needed).
- The description and promotional text do not mention the public-by-default change. That is accurate to 3.1.0 and was left as is. The What's New and review notes do cover it.
- The support email `support@shimizu-technology.com` is not stored as a field on the version. The listing's support URL is the support page above, as in 3.1.0. Nothing was changed about that.
- Because new recipes now start public, Apple may look closely at the user-generated-content controls. The review notes already point to the publishing agreement, Report and Block, and the Terms.

## Not done

No pricing, availability, TestFlight group or EAS variable changes, no new build, no changes to 3.1.0. App Privacy was not edited.

## Teardown

The App Store Connect key was read from EAS into memory and written only to ephemeral `0600` files in a `0700` temp directory outside the repo, deleted in a `finally`; it was never printed. Scratch request and response files were deleted. No processes, servers or devices were left running.

## Demo account password rotated (2026-12-06)

The review demo account's password was rotated on Dec 6 after an earlier read echoed it into a session's output. It was set on the production Clerk user, and the 3.2.0 review detail was updated while the version stayed `WAITING_FOR_REVIEW` (the submission was not pulled). Clerk's password check returned `verified: true`, and the review detail still shows the same username. The new password is stored in a private file (mode 600, outside any repo): `~/.local/state/hafa-recipes/app-review-demo-account.txt`. The value is not recorded here.
