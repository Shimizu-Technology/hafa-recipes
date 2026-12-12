# Håfa Recipes 3.2.1 App Review submission record

Submitted 2026-12-12 at 10:12:30 UTC (review submission `submittedDate`), with Leon's approval the same day. Companion to `prep.md` (PR #1090). Screenshots come from PR #1091 at `a6cbf1841e3f07aeaedb7c3e4f975cb970e0fe87`.

## Result

| | Before | After |
| --- | --- | --- |
| Version 3.2.1 (`e28c9713-4b88-4618-ab52-8d7efbd0663f`) | `PREPARE_FOR_SUBMISSION` | **`WAITING_FOR_REVIEW`** |
| Review submission | none | **`1987817e-c6f5-4a34-a8b4-fe84e122e2dd`**, `WAITING_FOR_REVIEW`, 1 item (the 3.2.1 version) |
| Build | 3.2.1 (132), `3093568c-4a43-43c9-b690-b9f220edfa68`, `VALID`, not expired | same |
| Release type | `AFTER_APPROVAL` | same |
| Phased release | off | off |
| en-US screenshots | old teal set, 6 iPhone + 6 iPad | new Coffee & Cinnamon set, 6 iPhone + 6 iPad |

The review submission was created in the app's IOS review-submission list (app `6755892896`, `com.shimizutechnology.recipeextractor`). No other review submission was in flight; all ten listed before it were `COMPLETE`.

## Screenshots (en-US only)

Both sets kept their IDs. The 12 old screenshots were deleted, then the 12 new files were reserved, uploaded and committed with their MD5 checksums, and ordered 01–06.

| Display type | Set ID | Count | Size | Files, in order |
| --- | --- | --- | --- | --- |
| `APP_IPHONE_67` | `05f7b720-5ce5-45dd-bb6b-ed03d57ba155` | 6 | 1320×2868 | `iphone-6.9/01-library.png` … `06-discover.png` |
| `APP_IPAD_PRO_3GEN_129` | `2a846e05-bd75-4d47-846e-e72a14863c99` | 6 | 2048×2732 | `ipad-13/01-library.png` … `06-discover.png` |

Read back after upload: every asset `COMPLETE`, none `FAILED`, sizes as above, order 01 Library, 02 Share, 03 Recipe, 04 Plan, 05 Grocery, 06 Discover, and the first 8 checksum characters of each match the source file.

## Rechecked right before submitting (10:12:19 UTC)

- Build 132 attached, `VALID`, `expired: false`.
- What's New unchanged: 743 characters, same hash as `RELEASE_NOTES` in `store.config.js` on PR #1090.
- Review notes unchanged: 1,690 characters, same hash as before the screenshot work. Review contact and demo account unchanged (demo account required, name and password present; compared by hash, never printed).
- Description, keywords and promotional text unchanged. Only the en-US localization exists.
- Phased release off, release `AFTER_APPROVAL`. 3.2.0 (`4eec69d3-56ff-43c4-8beb-bd0e3aef44ec`) still `READY_FOR_SALE`.

## Not done

No release, no merge, no change to metadata, pricing, availability, app information, EAS variables or credentials. The open flags in `prep.md` (device checks for build 132 not recorded, Render's stale `APP_REVIEW_PASSWORD`, keyword drift in `store.config.js`) are unchanged by this work.

## Notes

- The App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`) was read from EAS into process memory and never written to disk. Nothing ephemeral was created, so there was nothing to delete.
- One probe early in the session printed the full App Review detail record, including the demo account password, to the worker's own tool output. It went nowhere else. If you treat that as exposure, rotate the demo password in Clerk, App Store Connect and `~/.local/state/hafa-recipes/app-review-demo-account.txt` after review finishes (changing it during review would break the reviewer's sign-in).
