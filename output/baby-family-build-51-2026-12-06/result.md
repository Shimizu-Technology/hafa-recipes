# Håfa Baby family build 1.2.0 (51) TestFlight record

Purpose: put "While you were away" and medicine / vitamin D last-given on Leon's and Kami's phones before the Dec 10, 2026 due date.
Build source commit: `c14876d27f3b667dc97b87400d53cc76b6b8c0d8` (`origin/main`, merge of #899). It includes #891 (While you were away, medicine and vitamin D) and #900 (revert of the native widget target).
Release branch: `release/baby-family-build-51` (off `origin/main` `c14876d2`).
Previous family build: `1.2.0 (50)` (#897).

## Build source check

- `baby-mobile/plugins/with-baby-care-widget.cjs` is absent at `c14876d2`, so the widget target #900 reverted is not in this build. The IPA has one extension, `ShareExtension.appex`.
- `origin/main` moved during this release: #890 and #903 (which re-lands the widget target) merged after `c14876d2`, now at `fb281138`. Build 51 does not contain them.
- #891 passed two-account simulator proof on iOS 18.5 and 26.5 before merge (evidence: `~/.local/state/verify/baby/run.1PTrLlKV/`).

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (50)`, `VALID` (ASC build `437af1b1-0829-4312-9d25-6f4ebbdcbe24`).
- EAS remote iOS build number before this release: `50` (`eas build:version:get -p ios --profile family`).
- Mechanism: same as #848 and #897. `baby-mobile/eas.json` uses `appVersionSource: "remote"` with `autoIncrement` on the production profile (which `family` extends), and `baby-mobile/app.config.ts` has no `buildNumber`. The build incremented the remote number `50 → 51`. No repository file changed for the bump.

## Private release gate

- `eas.json` `family` profile: `EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family`.
- `npx expo config` with `EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family`: allowed (`extra.healthAudience: private-family`).
- With `public`, `paid`, or unset: refused by `assertHealthRelease` (`Baby public/paid release blocked: record clinician review AND WHO chart permission in lib/health-release.cjs first.`).
- The built IPA's embedded `EXConstants.bundle/app.config` has `extra.healthAudience: private-family`.

## TestFlight Build & Verification

- **EAS Build:** `eas build -p ios --profile family --local --non-interactive` (eas-cli 19.1.0, Xcode 26.6, Node 22.12.0). 1-minute load average was `24.98` when the gate started at 08:52 and dropped to `14.56` at 08:53:24 ChST, when the build started (gate: under 15, wait up to 30 minutes). Finished 09:00:58 ChST, exit 0. The project was archived from Git this time (no `EAS_NO_VCS`). EAS production environment variables were read, not changed.
- **IPA Verification (`hafa-baby-1.2.0-51.ipa`):**
  - Main app: `com.shimizutechnology.hafababy` `1.2.0 (51)`
  - Share extension: `com.shimizutechnology.hafababy.share-extension` `1.2.0 (51)`
  - Production API URL: `https://recipe-api-x5na.onrender.com`
  - Production Clerk issuer: `clerk.hafa-recipes.com` (`pk_live`: 1, `pk_test`: 0; the only `pk_test_` text is Clerk's key-format error message)
  - Code signature: `TeamIdentifier=4T358A5S74`
  - New strings present in `main.jsbundle`: `While you were away`, `Got it`, `Log again`, `Vitamins & medicine`; build 50's `Timing began` and `Call your pediatrician now` are still present
- **TestFlight Upload & Distribution:**
  - Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file that was deleted in a `finally` (removal confirmed, along with the `~/.private_keys` directory created for it). Delivery UUID / ASC Build ID `22b4ed03-3bb0-4fd2-ab29-14061ef190d7`. Same iOS 26.5 SDK warning (90725) as builds 49 and 50.
  - Processing state: **`VALID`** (about 4 minutes after upload).
  - TestFlight group: **`Håfa Baby — Leon`** (internal group). Build beta state: internal `IN_BETA_TESTING`; external `READY_FOR_BETA_SUBMISSION` (not submitted).
  - What to Test:

    ```
    New in this build:
    • While you were away: when you open Today, a card shows what the other parent logged since you last looked (feeds, diapers, sleep, medicine). 'Got it' hides it.
    • Medicine and vitamin D: Today shows when each was last given and by whom, with 'Log again'. An optional daily check (off by default) can remind you; it never suggests a dose.
    Build 50's contraction timer, fever warning and small-screen fixes are included.
    ```

## Repository Gates (`baby-mobile/`, at `c14876d2`)

- `npm test`: 166 test files, 3322 tests passed
- `npm run typecheck`: passed
- `npm run doctor`: 21/21 checks passed
- `npm run audit:runtime`: 0 unexpected findings
- `npm run export:all`: passed
- `npm run check:native-bundles`: passed

## Not done

No API deploy, no migration, no production data writes, no App Store submission, no external TestFlight submission, no EAS environment variable changes. No simulator QA was run on this build. #891 was proven on simulators before merge (see above).

## Local Evidence & Teardown

- Evidence directory (kept outside Git): `~/.local/state/verify/baby/release-b51-2026-12-06/` (`load-wait.log`, `load.log`, `eas-build.log`, `altool-upload.log`, `asc-wait.log`, `tf-attach.log`, `what-to-test.txt`, gate logs).
- The IPA, its extracted copy and `baby-mobile/dist` were deleted after upload. EAS removed its local working directory itself. The ephemeral key file and the `~/.private_keys` directory created for it were removed. `dev-lifecycle status` showed no active owned resources.
