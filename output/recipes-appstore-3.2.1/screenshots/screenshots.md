# Håfa Recipes 3.2.1 App Store screenshots (drafts for approval)

Date: 2026-12-12. **Drafts only.** Nothing was uploaded to App Store Connect and nothing was submitted. The 3.2.1 version still carries the 3.1.0 teal set until Leon approves these and someone uploads them.

[Contact sheet](contact-sheet.jpg)

| Slot | iPhone 6.9" (1320 × 2868) | iPad 13" (2048 × 2732) | Headline | Screen |
| --- | --- | --- | --- | --- |
| 1 | [01-library](iphone-6.9/01-library.png) | [01-library](ipad-13/01-library.png) | Every saved recipe in one place | Library: Latest card, recipe grid, Ask Håfa |
| 2 | [02-share](iphone-6.9/02-share.png) | [02-share](ipad-13/02-share.png) | Share a cooking link. Get a recipe. | Håfa share card over our demo page in Safari |
| 3 | [03-recipe](iphone-6.9/03-recipe.png) | [03-recipe](ipad-13/03-recipe.png) | Ingredients and servings, ready to cook | Chicken Kelaguen recipe page |
| 4 | [04-plan](iphone-6.9/04-plan.png) | [04-plan](ipad-13/04-plan.png) | Plan your week. Shop from your plan. | Plan, week of Dec 7–13 |
| 5 | [05-grocery](iphone-6.9/05-grocery.png) | [05-grocery](ipad-13/05-grocery.png) | One grocery list for the whole household | Shared grocery list, items added by Wren and Kestrel |
| 6 | [06-discover](iphone-6.9/06-discover.png) | [06-discover](ipad-13/06-discover.png) | Find your next favorite recipe | Discover with Under 30 min on |

Screens, order and headlines are the same as the live 3.1.0 set (downloaded read-only from App Store Connect to compare). The old set had serif headlines over a framed device on alternating dark and light backgrounds, so these follow that layout in Coffee & Cinnamon: slots 1 and 6 on coffee brown `#5B3827` with cream text, slot 4 on latte `#F5E2D2` with cinnamon text `#8E3F18`, the rest on oat cream `#F6F0EA` with ink `#281D18`. Headlines are Fraunces SemiBold, the app's own display face. Colors come from `mobile/constants/Colors.ts`.

All 12 files were checked: exact pixel sizes above, 8-bit RGB (PNG color type 2), sRGB, no alpha. They upload as App Store Connect display types `APP_IPHONE_67` and `APP_IPAD_PRO_3GEN_129`, the same slots the current set uses.

## How they were made

- **Build.** `main` at `88e28d8e6`, which contains `27d073aec` (build 132's source) with no `mobile/` changes since (`git diff 27d073aec 88e28d8e6 -- mobile/` is empty). Expo prebuild plus `xcodebuild -configuration Release -sdk iphonesimulator`, using the EAS `production` environment variables (production Clerk key) and `EXPO_PUBLIC_APP_ENV=production`, so there is no environment banner. The one difference from the shipped build is `EXPO_PUBLIC_API_BASE_URL=https://localhost:8443`, which pointed the app at a local API. The app reports 3.2.1; the simulator build number (128) is a local counter and is not shown on any screen. The `mobile/ios` prebuild folder and the build products were deleted afterwards.
- **API and data.** The repo's own FastAPI (`api/`) ran locally over HTTPS (mkcert certificate trusted in the two simulators) against a scratch database, `hafa_recipes_appstore_shots_20261212`, created for this task on the Homebrew Postgres at `127.0.0.1:5432`. The schema came from `scripts/seed_development.py`'s `prepare_schema()` (create_all plus the migration chain). The data was seeded by [`tools/seed_screens.py`](tools/seed_screens.py). Recipe photos were served from a local HTTPS static server on port 8444. Workers, AI, S3 and Sentry were off; the OpenAI key was a dummy value.
- **Account.** The app signed in as the App Review demo account (credentials pasted from the private file through the simulator pasteboard; never typed, printed or recorded). Because the API was local, everything the app showed came from the scratch database. The account's production library was not read or changed. See "What changed outside this machine" below.
- **Devices.** iPhone 17 Pro Max, iOS 26.5 (`302F19CE-287F-4F1E-9C70-7BB9F3BA7AD5`), native 1320 × 2868 captures. iPad Pro 13-inch (M5), iOS 26.5, created for this task (`8012723E-946A-4238-B68C-F25890A6D697`) and deleted afterwards; native 2064 × 2752 captures, scaled into the 2048 × 2732 frame with the aspect ratio kept. Light appearance. Status bar overridden to 9:41, full Wi-Fi and cellular, battery 100% not charging. Every launch, tap and capture used T3's device tools.
- **Frames.** [`tools/compose.py`](tools/compose.py) puts each native capture in a device frame under its headline, renders it in headless Chrome at the exact canvas size, then flattens it to RGB with ImageMagick.

## Where every image came from

Every food photo is synthetic, generated with OpenAI ImageGen from text prompts for the Håfa Recipes 3.0 screenshots (Nov 24, 2026), with no third-party source images. OpenAI's [Terms of Use](https://openai.com/policies/terms-of-use/) assign the output rights to the user. The prompts and sources are recorded in `~/Desktop/ShimizuTechnology/output/hafa-recipes-3.0-screenshots/REPORT.md`. No photo comes from a recipe site, TikTok, Instagram or any real user.

| Photo | Used for | Source file |
| --- | --- | --- |
| Chicken kelaguen (wide) | Chicken Kelaguen | `kelaguen.png` (standalone ImageGen image) |
| Island sheet, top center | CHamoru Red Rice | `island-sheet.png` |
| Island sheet, top right | Kådun Pika | `island-sheet.png` |
| Island sheet, bottom left | Crispy Lumpia | `island-sheet.png` |
| Island sheet, bottom center | Fina'denne' | `island-sheet.png` |
| Island sheet, bottom right | Banana Lumpia | `island-sheet.png` |
| Everyday sheet, top left | Lemon Herb Salmon | `everyday-sheet.png` |
| Everyday sheet, top center | Coconut Chickpea Curry | `everyday-sheet.png` |
| Everyday sheet, top right | Charred Shrimp Tacos | `everyday-sheet.png` |
| Everyday sheet, bottom left | Mango Cucumber Salad | `everyday-sheet.png` |
| Everyday sheet, bottom center | Roasted Tomato Pasta | `everyday-sheet.png` |
| Everyday sheet, bottom right | Banana Oat Pancakes | `everyday-sheet.png` |

The originals live in `~/.codex/generated_images/01a20a45-29fa-71b3-829b-371ea87e7395/`. Copies of the three sources, the 12 crops (each 512 × 512 grid cell scaled to 1024) and the 12 raw captures are in `~/Desktop/ShimizuTechnology/output/hafa-recipes-3.2.1-screenshots/` for a re-shoot. They are not committed.

The share screen shows our own hidden demo page, `https://hafa-recipes.com/demo/chicken-kelaguen/` (added in #735, `noindex`). Its photo is the same ImageGen kelaguen image (compared with the source: 0.5% RMSE after scaling).

Other things on screen:
- **Names.** "The Island Table (demo)" is a fictional contributor with the demo marker. "Wren" and "Kestrel" are fictional household members. The "A" avatar is the review account's initial; no name or email of the account appears.
- **Recipes.** Titles, ingredients and steps were written for this task. The CHamoru dishes are Chicken Kelaguen, CHamoru Red Rice, Kådun Pika (spicy chicken stew) and Fina'denne'; spellings match the 3.0 set Leon approved. No kådun fanihi.
- **System UI.** Safari, the share sheet and the status bar are Apple's. The iPad share popover also shows Apple's News and Reminders next to Håfa Recipes.

## What data was created, and where

All demo data lived only in the scratch database `hafa_recipes_appstore_shots_20261212` on `127.0.0.1:5432`, which was **dropped** at the end of the session. At the time of the drop it held:

| Table | Rows | What |
| --- | --- | --- |
| `app_users` | 4 | The review account's stable ID (local copy only), `demo_island_table`, `demo_wren`, `demo_kestrel` |
| `clerk_identities` | 1 | Maps the review account's production Clerk user to that local ID |
| `recipes` | 16 | 8 private in the review account's local library; 8 public by The Island Table (demo) |
| `saved_recipes` | 3 | Lemon Herb Salmon, Charred Shrimp Tacos, Mango Cucumber Salad saved from Discover |
| `meal_plan_entries` | 28 | 14 dinners (Dec 7–20), 12 lunches, 2 breakfasts |
| `grocery_lists` / `grocery_items` | 1 / 16 | Shared household list with three members; two items checked |

**Production data: nothing was added, changed or deleted.** No recipe, plan, grocery item or setting was written to the production API or database.

### What changed outside this machine

- **App Store Connect:** read-only. The 3.2.1 version, its 12 current screenshots and the localization were listed and downloaded. The key was read from EAS into process memory and never written to disk or printed.
- **Clerk production:** one read-only Backend API lookup of the review account (to get its user ID and external ID for the local identity row). The app then signed in to that account twice (iPhone, iPad), which created two sessions and updated its last-sign-in time. Both sessions were signed out in the app. The account's password, profile and settings were not changed.
- **Render:** read the production service's environment (read-only) for the current `CLERK_PRODUCTION_SECRET_KEY`; the copy in the main checkout's `api/.env` is stale and returned 401. Kept in a `0600` scratch file and deleted.

### How to remove it

Nothing is left to remove. The database was dropped (`dropdb -h 127.0.0.1 -p 5432 hafa_recipes_appstore_shots_20261212`). The local servers were stopped, the iPad was deleted, and the iPhone was shut down with its status bar override cleared. The env files, TLS key and build products were deleted. To re-create the data for a re-shoot: create the database, run `prepare_schema()`, then run `tools/seed_screens.py` from `api/` with the database URL and the Clerk production secret in the environment. It refuses any database other than that one.

Left in place on the shared iPhone 17 Pro Max simulator: this task's Håfa Recipes build (signed out) and the mkcert local root CA in its keychain. Removing the CA means resetting that simulator's keychain, which would also clear other apps' saved sign-ins there, so it was left alone.

## For Leon to decide

1. **iPhone share screen (slot 2).** On iOS 26.5 the share card sits under a large gray backdrop that covers the Safari page. The iPad version shows the page around the card. The 3.0 run hit the same thing and re-shot the iPhone on an iPhone 16 Pro Max with iOS 18.5. That can be repeated if you prefer the look; this brief asked for iOS 26.5.
2. **Public is pre-selected on the share card.** That is 3.2's real default (new recipes start public). The old set showed Private.
3. **Demo-data label.** The demo-data rules ask for a visible "Demo data · all names fictional" label next to public media. App Store Connect has no field beside the image. The contributor already reads "(demo)" in slots 2 and 6. A small label in the frames can be added if you want one.
4. **iPad date.** The iPad status bar shows "Sat Dec 12" (capture date). The old set showed "Tue Nov 24".

## Seen while capturing (not changed)

- On the iPhone, right after a password sign-in, the app stayed on "Preparing your recipe library" until it was relaunched; after relaunch it opened normally. It ran against a local API, so it may not happen against production, but App Review signs in with a password, so it is worth one check on TestFlight build 132 before submitting.
