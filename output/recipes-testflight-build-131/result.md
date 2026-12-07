# Håfa Recipes 3.2.1 (131) TestFlight record

Purpose: put the UI-08 "one even gap under every header" work (#968) on Leon's and Kami's phones. TestFlight only: the App Store `3.2.0` submission was not touched. App-only build, no API deploy.

The build number that shipped is **131**, as expected.

Build source commit: `494dd49693bfa76a17784252cfa2bed1ec1a375f` (`origin/main` at the #968 merge, the required minimum). No local changes; the version bump (#972) was already on main.

## Version and build number

- Version `3.2.1` (`mobile/app.json` already said `3.2.1`; no version edits made).
- ASC's latest Recipes build before this was `3.2.1 (130)` (build id `03852f55-138a-43e0-8a80-8296c35c8ff6`). EAS logged "Incremented buildNumber from 130 to 131".

## Build

`EXPO_NO_CAPABILITY_SYNC=1 FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=120 FASTLANE_XCODEBUILD_SETTINGS_RETRIES=5 GYM_XCARGS="SDK_STAT_CACHE_ENABLE=NO" eas build -p ios --profile production --local --non-interactive` from `mobile/` (eas-cli 16.28.0, Node 22.23.5, Xcode 26.6 / iOS 26.5 SDK), after `npm ci`. Same `production` profile and EAS production environment as build 130; env was read, not changed. It succeeded and was not cancelled.

Load gate: the 1-minute load average sat above 15 (peaks above 50) for about 55 minutes, then read 14.91, and the build was started. One slip: my first launch carried a stray `EAS_NO_VCS=0` (EAS then ran in no-VCS mode). I stopped it about 15 seconds in, before the build number was incremented, and relaunched without the variable. That relaunch began at a 1-minute load of 19.5, which was my own aborted run's spike; the gate had been met on the poll that triggered the first launch. The shipped build used the standard environment.

## IPA verification (`hafa-recipes-3.2.1.ipa`, 39,646,129 bytes, SHA-256 `7d0095042fc67bff15132d60f3f71108b9e06c0b8878ebd8e56bab602635c413`; deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.recipeextractor` | 3.2.1 (131) | `*[expo] com.shimizutechnology.recipeextractor AppStore 2026-08-16T17:27:53.684Z` | `2d36f0c7-32be-4683-80a5-04a5bffa5eb9` (same as build 130) |
| `HafaGroceryWidget.appex` | `com.shimizutechnology.recipeextractor.grocery-widget` | 3.2.1 (131) | `*[expo] …grocery-widget AppStore 2026-08-23T00:08:47.543Z` | `270beddf-bfd4-4d03-9133-e6c035c69997` (same) |
| `ShareExtension.appex` | `com.shimizutechnology.recipeextractor.share-extension` | 3.2.1 (131) | `*[expo] …share-extension AppStore 2026-08-16T17:28:30.839Z` | `5f85febe-68af-469f-83b2-5be504aa9bab` (same) |

- All three targets have `TeamIdentifier=4T358A5S74`; `codesign --verify --deep --strict` passes on each.
- Production config: `main.jsbundle` (8.6 MB) contains `https://recipe-api-x5na.onrender.com` once and one Clerk key, `pk_live_Y2xl…`. The two `pk_test_` hits are both inside Clerk's own error text ("expected format: pk_test_... or pk_live_..."); no `pk_test_` key.
- Proof this build carries #968: the bundle contains the string `underHeader`, the `layout.underHeader` spacing token that #968 added in `mobile/constants/Colors.ts` (`git grep underHeader` at #968's first parent finds nothing). Hermes stores it overlapped with "No routes found", so a plain grep shows it inside "founderHeader"; it is the token's property name, not a coincidence of other text. This is a string-presence check only; no on-device spacing check was done.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app` using the EAS-managed App Store Connect API key (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) read from EAS into memory and written to an ephemeral `0600` file in a `0700` temp directory, deleted in a `finally` ("key dir removed: true"). Never printed. Delivery UUID / ASC build id `e9ad1207-e9f8-4fe3-96d8-b8b2ea30c4f7`. Same iOS 26.5 SDK warning (90725) as earlier builds.
- Processing: **`VALID`**, `expired: false`.
- Group: **`Team (Expo)`** (`fa7915c7-a77e-456f-a0c6-66c089a22ac3`, internal, `hasAccessToAllBuilds: true`); the build is in the group's build list. Beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted).
- What to Test (`betaBuildLocalizations`, `en-US`, read back and matches):

```
Even spacing under every header. Library's Recipes/Collections switch, Discover's search bar and Grocery's add field no longer sit right against the header: every tab now starts a small, even gap below it. On Grocery, the add field, the toolbar and the item count are evenly spaced, and "Collapse all" is easier to tap. With very large text it moves onto its own line instead of squeezing the count.

Everything from build 130 is unchanged.
```

## Not done

No simulator or device check of the build (none needed for this job); the spacing change is verified only by its source commit and the bundle string above. No API deploy, no migration, no App Store submission or version change, no external TestFlight submission, no EAS environment variable or credential changes.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/recipes/release-b131-2026-12-07/` (`eas-build.log`, `ship.log`, `load-wait.log`, `load-at-start.log`, `what-to-test.txt`). The IPA and its extracted copy were deleted. No ASC key file or `hafa-asc-*` directory remains. No simulators, servers or other processes were started.

## Amended What to Test (Dec 7)

Why it changed: CodeRabbit on this record (PR #975) pointed out that the original text ended with "Everything from build 130 is unchanged," which is wrong. Build 131 (from `494dd496`) also carries two mobile changes made after build 130 (`8fd2a6bcb`), not just the #968 spacing work:

- #963: amount suggestions from the linked recipe page on TikTok/Reel imports, shown in Check details and the editor, applied only by tapping **Use this amount** (tap again to undo; never filled in automatically).
- #967: edge cases for the above (no suggestion on a duplicated ingredient name; moving a blank ingredient to another part hides its suggestion), plus Check details fixes: "No unit" on its own counts as a change, and a unit correction is kept and can be saved after the amount is erased.

The spacing paragraph is unchanged. The last paragraph was replaced with two paragraphs about #963 and #967. The text is plain (no `**`) because TestFlight does not render Markdown. Nothing else about the build, its processing state or its tester group was touched.

Set through `betaBuildLocalizations` (`en-US`, the only locale) on build id `e9ad1207-e9f8-4fe3-96d8-b8b2ea30c4f7` (3.2.1 (131), `VALID`), using the same EAS-managed App Store Connect API key as the upload (`[Expo] EAS Submit 2fIHW5bJQY`, ADMIN) in an ephemeral `0600` file in a `0700` temp directory, deleted in a `finally` ("key dir removed: true"). Never printed. The text read back before the change matched the original record exactly. New text, read back from ASC after the change (matches what was sent, 918 characters):

```
Even spacing under every header. Library's Recipes/Collections switch, Discover's search bar and Grocery's add field no longer sit right against the header: every tab now starts a small, even gap below it. On Grocery, the add field, the toolbar and the item count are evenly spaced, and "Collapse all" is easier to tap. With very large text it moves onto its own line instead of squeezing the count.

Amount suggestions from the linked recipe page. When a TikTok or Reel import leaves an amount blank and the caption links a recipe page, Check details and the editor can show a suggestion like "From cookingsite.example · 3 cups". Tap Use this amount to fill that one amount, and tap again to undo. Nothing fills in on its own. Try a video whose caption links a recipe site.

Check details fixes. Pressing "No unit" by itself now counts as a change, and a unit correction you make is kept even if you erase the amount.
```

Evidence outside Git: `what-to-test-amended.txt` and `what-to-test-amended-readback.txt` in `~/.local/state/verify/recipes/release-b131-2026-12-07/`. No other ASC, EAS or App Store changes; no simulators started.
