# Håfa Baby family build 1.2.0 (98) TestFlight record

**Build 98 · `VALID` · `Håfa Baby — Leon` (internal only)**

Source commit `b2183e2bee4b747039e299c7a8422c22d353ad6b` on `origin/main` includes #1336 and the native archive fix in #1339. The previous family build was [1.2.0 (97)](../baby-testflight-build-97/result.md) from `f0c5f1b31`. This build followed its release process.

## What families should notice

- **After the phone has been locked** (#1332, #1334, #1335), Håfa Baby should reopen without the crash seen on build 97. The crash was a `SIGBUS` when iOS paged in the OTA Hermes bundle while `NSFileProtectionComplete` made that file unavailable. The app prepares `.expo-internal` with `completeUntilFirstUserAuthentication` and uses its embedded bundle for the launch if it cannot prepare the store. The device vault reads into memory. HTTP caching stays in memory and the legacy disk cache is removed when protected data is available. Feed card background delivery bypasses the HTTP cache.
- **Timers and sync** catch up when the app comes back to the front. The app pauses recurring JS timers and sync while inactive, gates reconnect and share-session work, handles locked keychain and storage, and avoids disk caching for Expo Image.
- **Ask** (#1336) now shows short paragraphs, bullet points and bold labels where the answer calls for them. The app requests `rich-v1` with `X-Baby-Answer-Format`. Urgent prompts still get the fixed safety guidance.
- **Tracker** keeps its day-list menus from build 97. The context menus from #1326 are also embedded in this build. The other Ask API changes in this range are #1328, #1329 and #1330. #1333 and #1338 are audit-only.

## Runtime fingerprint

The native changes in #1332 and #1334 changed the family runtime. Build 97 used `79babc9f768da197c73907f98e6924631a7f6220`. The signed retry, which also includes #1339, uses `43899e53548e9d548d5c2639f038bc6c4b8e4733`. The #1326 family OTA targets `79babc9f`, so it will not apply to build 98. Its code is in the embedded bundle.

The new fingerprint matched the `publish-update.mjs family --dry-run` output, EAS’s “Resolved runtime version” and the IPA’s `EXUpdates.bundle/fingerprint`. The IPA uses the `family` channel, checks on launch with a 0 ms wait and has the `private-family` audience.

## Build and counter

- The first clean archive at `c56ee6484` stopped at `ambiguous implicit access level for import of 'EXUpdates'; it is imported as 'internal' elsewhere`. EAS had already incremented its remote iOS counter from 97 to 98. App Store Connect still showed 97 as valid and had no 98. #1339 made the generated AppDelegate import explicitly internal so it matches Expo’s module provider.
- On the clean detached checkout at `b2183e2be`, `npm ci` and `npx tsc --noEmit` passed with Node 22.14.0. After a fresh App Store Connect check confirmed build 98 was unused, the EAS counter was restored to 97 and read back. The retry incremented it once, from 97 to 98.
- Command `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=300 EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-98.ipa`.
- The build 97 load gate allowed the retry to start immediately, with five-minute load 9.94. It ran from 21:11:14 to 21:20:01 ChST on Dec 22.

## IPA checks

- IPA SHA-256 `7a4f9c55b7bdba5a825ee813cb31309872b55edb00b8c3c7a3ba67c86ed47c0e`. Embedded `main.jsbundle` SHA-256 `a5db8abacd4ef9fdca11d65f205ad7765313254bc0b6e228d5d86d151e66278b`.
- `codesign --verify --deep --strict` passed. All three targets are `1.2.0 (98)`. The signing authorities, profiles, signed entitlement values and production configuration match build 97. This includes `NSFileProtectionComplete` where it was already set, the main app’s production push entitlement, and the app and keychain groups.
- The archive dSYM matches the IPA executable. The main binary contains `prepareExpoUpdatesProtection`, the `.expo-internal` path and the after-first-unlock protection class. The patched `overrideConfiguration` has a branch that installs `DisabledAppController` when `EXUpdatesEnabled` is false.
- The main binary sets a shared `URLCache` with 4 MiB memory, zero disk capacity and a nil directory before legacy cache cleanup. The background timer upload sets its URL cache to nil. Both are corroborated by the generated Swift and the linked call sites.
- `activeInterval`, `activeTimeoutAt`, `lockedStorage` and the iOS permission-error pattern from #1335, plus `X-Baby-Answer-Format`, `rich-v1` and the renderer’s “This only reflects what’s logged in the app.” from #1336, are absent from build 97’s source and present in the embedded JS. All 13 build 97 additions and its 102 carried-forward bundle markers are still present. The main executable still includes Expo Router’s native link-preview module.

## Production API gate

At `2026-12-22T11:26:19Z`, Render’s `/release` reported `c56ee64846a5`, which includes #1336. `/up` and `/health` returned 200. An unauthenticated `POST /api/v1/baby/chat` requesting `rich-v1` returned 401. The upload waited for those checks. Nothing was saved against production.

## Upload and distribution

- App Store Connect showed build 97 as the latest upload and no 98 immediately before upload. `xcrun altool` used the same EAS-managed App Store Connect key as build 97. It ran from `2026-12-22T11:26:33Z` to `2026-12-22T11:29:22Z` and exited successfully. The key stayed private and its temporary directory was removed. Apple returned the same SDK warning (90725) as for build 97.
- App Store Connect returned one build 98 for the app and confirmed iOS version `1.2.0`. Processing reached `VALID` at `2026-12-22T11:32:42.100Z`, with consecutive builds 97 and 98 in App Store Connect.
- The only beta group, **Håfa Baby — Leon**, is internal with two testers. Attaching build 98 returned 204, and readback confirmed membership and `IN_BETA_TESTING`. The external state is `READY_FOR_BETA_SUBMISSION`. Distribution was limited to the internal group.
- What to Test was read back verbatim:

```text
Please update both phones and check that your existing records look right. If you see the wrong child, stop before saving and tell us which screen you opened. Use test entries and delete them afterwards.

- Lock your phone for an hour or more (overnight is best), then use it normally. There should be no "Håfa Baby crashed" alert, and the app should open normally afterward.
- Two phones: start a test feed, then switch sides or stop it from the Lock Screen card on one phone. The other phone should show the change once it syncs.
- After the phone has been locked a while, open Håfa Baby. "Fed Xh ago" and any running timers should be right straight away.
- Hold a feed, diaper or sleep on the Tracker day list. Edit and Delete should still work, along with Spit up after this on a feed.
- Ask "Summarize today" and ask a general question. Look for short paragraphs, bullet points and bold labels. A pretend urgent question should still get the usual safety guidance.

The checks from builds 94 to 97 still apply.

Settings shows "1.2.0 (98)" and "Built-in".

Please don't delete real entries or change family access for testing.
```

## Checks for real phones

The [device checklist](device-checks.md) covers the locked-phone crash, two-phone feed card sync, timer catch-up, Tracker menus and Ask. Physical-phone checks are pending. This release verification covered the artifact, the API gate and TestFlight, with the OTA script run in dry-run mode.

## Teardown

The detached build worktree, signed IPA, extracted payload and successful Xcode archive were removed after verification. Release evidence is kept outside Git.
