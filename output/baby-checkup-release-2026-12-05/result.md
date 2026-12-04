# Håfa Baby checkup release QA & TestFlight record

GitHub issue #752 (`hafa-recipes-2027`, Phase 2 / 1b).
QA source commit: `c5c3f769776653818affd59805c279c491e14361` (`origin/main`, containing #814, #815, #816).
Release branch: `prog/baby-p2-04-release` (rebased onto `origin/main` `5e7e3acc`, with `baby-mobile/app.config.ts` bumped to build `49`).
QA run: `run.jJQfK1cO` (`~/.local/state/verify/baby/run.jJQfK1cO/`).
Isolated loopback API (`127.0.0.1:8821`), Metro (`127.0.0.1:8221`), disposable PostgreSQL database (`hafa_baby_verify_jjqfk1co`), and existing development Clerk fixture.

## Simulator Journey Results (J1b.1–J1b.3)

| Acceptance | iOS 18.5 (`Hafa Baby QA18`) | iOS 26.5 (`Hafa Baby QA26`) |
| --- | --- | --- |
| **J1b.1** Tracker → Stats (7 days) → Diaper colors | **Passed.** Displays per-day color marks matching fixtures (Tue Dec 1: 1 black; Wed Dec 2: 1 green; Fri Dec 4: 1 yellow; Sat Dec 5: 1 yellow; dashes on unlogged days) plus the pediatrician color note. Verified in light and dark mode. | **Passed.** Displays identical per-day color marks and pediatrician note in light and dark mode. |
| **J1b.2** Tracker → Doctor summary → Last 7 days | **Passed.** One-tap entry from Tracker, range chips (`Last 7 days`, `Since birth`, `Custom`), and synced totals: `Feeds: 6`, `Diapers: 3 pee · 4 poo · 0 dry`, `Longest gap between feeds: 22 h`, `Poo colors: Black 1, Green 1, Yellow 2`, `Poo textures: Seedy 1, Soft 1, Sticky 1, Other 1`, and log note `Other: mucusy`. Exported PDF fits 1 page (`PAGE_COUNT: 1`). Verified in light and dark mode. | **Passed.** Identical synced totals, range chips, light/dark visuals, and 1-page PDF (`PAGE_COUNT: 1`). |
| **J1b.3** Save PDF to Files & open offline | **Passed.** Exported via `Share PDF` → `Save to Files` (`On My iPhone`), stopped the local API (verified connection refused), opened Files (`com.apple.DocumentsApp`), and opened `care-summary-2026-11-29-to-2026-12-05.pdf` (`1 of 1`) cleanly offline. | **Passed.** Exported via `Share PDF` → `View More` → `Save to Files` (`On My iPhone`), stopped the local API (verified connection refused), opened Files offline, and opened `care-summary-2026-11-29-to-2026-12-05.pdf` (`1 of 1`) cleanly. |
| **J4.4** Baby analytics | **Skipped (deferred by Leon — no PostHog key).** | **Skipped (deferred by Leon — no PostHog key).** |

## Preflight & Fixture Setup

- Doctor preflight passed against `c5c3f7697766` and fresh local schema (migrations complete through version 67, zero initial Baby memberships/children/records).
- Synthetic newborn (`Tasi`, birth date `2026-11-30`, 5 days old in `Pacific/Guam`) created via the app, with 1 live UI poo diaper (`yellow` / `seedy`) logged on `2026-12-05` and 11 backdated care logs seeded across `2026-12-01`, `2026-12-02`, and `2026-12-04` (6 feeds totaling 2 bottles / 6.5 oz + 4 breast feeds; 6 diapers = 3 pee, 4 poo, 0 dry across black/green/yellow and sticky/soft/seedy/other:`mucusy`).
- Reused existing matching native dev client `com.shimizutechnology.hafababy` `1.2.0 (1)` on both reserved simulators (zero native dependency changes between 1a run `6864f344` and `c5c3f769`).
- Temporary QA email-code sign-in branch in `baby-mobile/app/sign-in.tsx` was reverted immediately after both simulators authenticated.

## TestFlight Build & Verification

- **API Gate (settled by lead):** Production API `https://recipe-api-x5na.onrender.com` runs `c5c3f769` (includes #814 checkup stats API), `/up` and `/health` return 200.
- **EAS Build:** Built locally with `eas build -p ios --profile family --local` (load average `11.28` at build start, below the 20 load gate). Build number `49` (remote EAS auto-incremented from 47 → 48 on a preflight attempt that failed `fastlane` PATH check before building, then 48 → 49 on the clean build).
- **IPA Verification (`hafa-baby-1.2.0-49.ipa`):**
  - Main app: `com.shimizutechnology.hafababy` `1.2.0 (49)`
  - Share extension: `com.shimizutechnology.hafababy.share-extension` `1.2.0 (49)`
  - Production API URL: `https://recipe-api-x5na.onrender.com`
  - Production Clerk issuer: `clerk.hafa-recipes.com` (`pk_live`: 1, `pk_test`: 0)
  - Code signature: `TeamIdentifier=4T358A5S74`
- **TestFlight Upload & Distribution:**
  - Uploaded via `xcrun altool --upload-app` (Delivery UUID / ASC Build ID `19f94848-404f-49c6-be02-9a39ea629e77`).
  - Processing state: **`VALID`**
  - TestFlight group: **`Håfa Baby — Leon`**
  - What to Test: `Diaper colors chart in Tracker Stats and upgraded 7-day Doctor summary (on-screen totals, longest feed gap, diaper color and texture totals, and offline-readable PDF).`

## Repository Gates (`baby-mobile/`)

- `npm test`: 159 test files, 3180 tests passed
- `npm run typecheck`: passed
- `npm run doctor`: 21/21 checks passed
- `npm run audit:runtime`: 0 unexpected findings
- `npm run export:all`: passed
- `npm run check:native-bundles`: passed

## Local Evidence & Teardown

- Evidence directory (kept outside Git): `~/.local/state/verify/baby/run.jJQfK1cO/` (`ios-18.5/` and `ios-26.5/` light/dark screenshots, accessibility snapshots, extracted 1-page PDFs + text, offline logs, and build/upload logs).
- Both simulators were shut down, keychains reset, T3 device sessions closed, and lifecycle claims released.
- Local API and Metro stopped (ports 8821 and 8221 verified free), disposable database `hafa_baby_verify_jjqfk1co` dropped, temporary env/fixture/scratch files removed, and `dev-lifecycle status` confirmed zero active owned resources.
