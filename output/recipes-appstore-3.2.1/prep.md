# Håfa Recipes 3.2.1 App Store prep record

Date: 2026-12-12. **Metadata prepared; build 132's physical device checks were not run.** Leon chose on Dec 12 to submit without them (runbook step waived by the owner), after approving new screenshots. Submission record: `output/recipes-appstore-3.2.1/submission.md` (PR #1092).

## Result

- App Store version: **3.2.1** (iOS), ID `e28c9713-4b88-4618-ab52-8d7efbd0663f`, created today (none existed). State `PREPARE_FOR_SUBMISSION`. No review submission exists (the version's `appStoreVersionSubmission` returns 404).
- Build: **3.2.1 (132)**, ASC build `3093568c-4a43-43c9-b690-b9f220edfa68`, attached. `VALID`, `expired: false`, uploaded 2026-12-10T19:43:52-08:00, **expires 2027-03-10T19:43:52-08:00**. Built from `27d073aec` (record: `output/recipes-testflight-build-132/result.md`).
- Release type: **`AFTER_APPROVAL`** (automatic release after approval). **Phased release: off.** That matches 3.2.0 and 3.1.0, which both shipped without phased release. See "Flags" for the mismatch with the runbook.
- Copyright `2026 Shimizu Technology` (ASC copied it from 3.2.0).
- 3.2.0 (`4eec69d3-56ff-43c4-8beb-bd0e3aef44ec`) is still `READY_FOR_SALE` and was not changed.

## What's in 3.2.1 since 3.2.0 (129)

Checked with `git log --first-parent 91afc3a48..27d073aec -- mobile` (91afc3a48 is 3.2.0 (129)'s source). No `mobile/` change has landed on main since `27d073aec`.

| Merge | Change |
| --- | --- |
| #957, #961 (with #959's follow-ups) | UI-07: a tap never moves nearby buttons |
| #963, #967 | Amount suggestions from a linked recipe page (P2-04, #802), applied only by tapping Use this amount, plus Check details fixes |
| #972 | Version bump to 3.2.1 |
| #968 | UI-08: an even gap under every header; Grocery's Collapse all moves to its own line at large text |
| #1066 (includes `693382fc2`) | "Can't reach sign-in right now" with Try again and a read-only shelf of what's kept on the phone; paced sign-in retries; account deletion clears local copies and reports anything left; notes shown in kept recipes |

## What's New (`en-US`, set in ASC, read back and identical to `RELEASE_NOTES` in `mobile/store.config.js`, 743 characters)

```
• Buttons stay put when you tap them. A message or status change no longer shifts what's around them.
• Importing a TikTok or Reel whose caption links a recipe page? When an amount is missing, Håfa can suggest one from that page. Tap Use this amount to fill it in. Nothing changes unless you tap.
• An even gap under every header, and Grocery's Collapse all is easier to tap with large text.
• If Håfa can't reach its sign-in service, you'll see "Can't reach sign-in right now" with a Try again button instead of an endless loading screen. You can still read the grocery list and recipes saved on your phone, notes included.
• Deleting your account now clears everything Håfa kept on your phone, and tells you if something couldn't be removed.
```

Paced sign-in retries are left out because nobody sees them.

## Listing (carried over by ASC from 3.2.0, verified equal)

- Description (1,705 characters), keywords, promotional text, marketing URL `https://hafa-recipes.com` and support URL `https://hafa-recipes.com/support`. All are identical to 3.2.0.
- The live description and promotional text also match `APP_DESCRIPTION` and `PROMO_TEXT` in `store.config.js`. Neither needed a change: nothing in them became untrue in 3.2.1.
- App Information (name, subtitle, privacy URL, categories, age rating) and App Privacy were not touched.

## App Review details

- ASC copied 3.2.0's review detail (`84816c80-30dd-4e9f-9702-2441b9f8fccc`): same contact, demo account required, same demo username and password. The demo credentials match the private file (`~/.local/state/hafa-recipes/app-review-demo-account.txt`), compared in memory; neither was printed or recorded.
- Notes: 3.2.0's notes unchanged (1,413 characters), plus one sentence (1,690 total):

  > If the app cannot reach its sign-in service, after about 8 seconds it shows "Can't reach sign-in right now" with Try again and a read-only view of the grocery list and recipes saved on the phone; signing in with the review account works as usual once the service is reachable.

- `store.config.js` review notes had never picked up 3.2.0's added sentence (public by default, publishing agreement, Make private). They now hold both 3.2.0's sentence and the new one, and they match ASC exactly.

## Reviewer readiness

- **Demo account signs in.** Clerk production `verify_password` returned `verified: true`. The account is the only Clerk user with that email, the email is verified, a password is enabled, `external_id` has the production `app_…` format, and it is not locked or banned. Nothing on the account was changed.
- **Read-only readiness audit passed.** `cd api && python -m app.app_store_readiness audit --require-reviewer` ran as a Render one-off job on the production API service (`srv-d4l28evgi27c73es0ag0`, job `job-dceg1vvf3r2c73ck500g`, `succeeded`, exit 0). It used the service's own `APP_REVIEW_EMAIL`; nothing secret went on the command line. Output (counts only):

  ```
  {"durable_sign_in_users": 17, "email_recoverable_users": 28, "invalid_identity_users": 0, "mapped_users": 45, "oauth_redirect_status": "ready", "private_relay_recovery_users": 8, "reviewer_status": "ready"}
  ```

  A first attempt (`job-dceg1lafngtc73cvsm30`) failed before doing anything because it ran from the repo root instead of `api/` (`No module named 'app'`).

## Screenshots: still the 3.1.0 set

The 3.2.1 version has 6 iPhone (`APP_IPHONE_67`, 1320×2868) and 6 iPad (`APP_IPAD_PRO_3GEN_129`, 2048×2732) screenshots. All 12 checksums are identical to 3.1.0's. I looked at the Library and Grocery shots: deep teal background and green accents, from before Coffee & Cinnamon. They were not replaced.

What new ones would take:

- **Sizes:** one iPhone 6.9" set at 1320×2868 (as now) and one iPad 13" set at 2048×2732 (as now, or 2064×2752). Apple scales these down for smaller devices.
- **Screens (same six as now):** Library, Share card, Recipe, Plan, Grocery, Discover, each with a one-line headline, for both iPhone and iPad. That makes 12 images. They should use the Coffee & Cinnamon palette and new icon, with seeded demo data only.
- **Tooling:** nothing in the repo made the current set, so this is new work: seed a demo account, capture on simulators at those sizes, and compose the headline frames.
- **Timing:** screenshots can be swapped while 3.2.1 is in `PREPARE_FOR_SUBMISSION` with no new build. Once it's submitted they are locked until review finishes or the next version, so decide before submitting.

## Flags for Leon

1. **Phased release.** I set none, matching what 3.2.0 and 3.1.0 actually shipped with. But the runbook and `store.config.js` (`phasedRelease: true`) say releases roll out in phases over seven days. For a fix release, all at once seems right. If you want phased, it's one toggle in App Store Connect before you submit. I didn't change the runbook or the config's release block.
2. **Device checks for build 132 are not recorded.** `output/recipes-testflight-build-132/device-checks.md` lists four Airplane Mode checks as "Not run". The runbook asks for a physical TestFlight check before submitting.
3. **Render's `APP_REVIEW_PASSWORD` is stale.** It does not match the password rotated on Dec 6 (the file and ASC agree with each other; Render doesn't). The audit doesn't use it, but `provision-reviewer` and anything reading the review password from Render would. Not changed.
4. **Keyword drift in `store.config.js`.** Live keywords say `AI`; the config says `AI cooking`. A future `eas metadata:push` would change the live keywords. Not changed here.
5. **Screenshots** are the old teal set (above).

## Not done

No App Review submission, no release, no screenshot change. No pricing, availability, TestFlight, EAS variable or Render variable changes. No account changes. 3.2.0 untouched.

## Teardown

The App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) was read from EAS into process memory for each script and never written to disk or printed. The Clerk production secret and Render variables were also read into memory only. Scratch scripts, copy files and the two downloaded screenshot previews were deleted from the session scratchpad. No servers, simulators or devices were started.
