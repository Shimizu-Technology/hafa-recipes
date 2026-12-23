# Håfa Baby family build 1.2.0 (99) TestFlight record

**Build 99 · `VALID` · `Håfa Baby — Leon` (internal only)**

The release was built from `aa39f0b1c44e52be3db4c83f862d8d8bc9d4a259` on `origin/main` and followed the [build 98 release process](../baby-testflight-build-98/result.md). Build 98 came from `b2183e2bee4b747039e299c7a8422c22d353ad6b`.

## What families should notice

- The Saved card has an ×. Closing it keeps the entry and any note typed on the card. If a note can’t be saved, the card stays open with the note. The little message also closes with ×, a swipe or VoiceOver escape. (#1343)
- The diaper tile in Stats says “All per day.” The Wet diapers row shows wet diapers per logged day and gives the all-diaper average for comparison. The note shows how many logged days the average uses, and rounding matches the API. (#1344)
- Ask answers from the production API use short paragraphs, bullets and bold labels where they fit. The server cleans up stray dashes, tables and emoji. Urgent prompts still get the safety guidance. (#1342)
- The long-lock, two-phone feed sync and Tracker menu checks carry forward from build 98. #1345 changed CI only.

## Runtime fingerprint

The family runtime remains `43899e53548e9d548d5c2639f038bc6c4b8e4733`. The same value appeared in `publish-update.mjs family --dry-run`, EAS’s “Resolved runtime version” and the IPA’s `EXUpdates.bundle/fingerprint`. The signed app uses the `family` channel, checks on launch with a 0 ms wait and has the `private-family` audience. The OTA script ran in dry-run mode only.

## Build and counter

- `npm ci` and `npx tsc --noEmit` passed in the clean detached checkout with Node 22.14.0.
- The build 98 load gate cleared immediately. The five-minute load was 14.81, below the starting threshold of 80. EAS ran from 09:56:39 to 10:11:45 ChST on Dec 23.
- Command `FASTLANE_XCODEBUILD_SETTINGS_TIMEOUT=300 EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive --output <evidence>/baby-99.ipa`.
- EAS read back the remote counter at 98 before the build and incremented it once to 99.

## IPA checks

- IPA SHA-256 `e362a965bc1fc089647887a3c4d9fe827ebc991a72a5655cee8c4440c503d55c`. Embedded `main.jsbundle` SHA-256 `1199804624dc303d32670324d15fa466284ad4651ffa784aab9a987fa2b09f74`.
- `codesign --verify --deep --strict` passed and the archive dSYM UUID matched the signed executable. The app, widget and share extension all report `1.2.0 (99)`. After normalizing the build number and JS bundle hash, the signing, provisioning-profile, entitlement and production-configuration diff against build 98 was empty. This covers the production push entitlement, app and keychain groups, and the existing data protection entitlement.
- The Saved card’s new “Dismiss” control is present in build 99’s quick-log source and absent from that component in build 98. The IPA includes “Dismiss,” `savedRowFits` and “Your note isn't saved yet. Tap × to try again.” The stats strings “All per day,” “All diapers per day” and “a day in all” are new to the app source and present in the IPA.
- All seven build 98 JS markers, including `activeInterval`, `lockedStorage`, `X-Baby-Answer-Format` and `rich-v1`, are still present. All 13 build 97 additions and its 102 carried-forward markers passed too. The executable retains the build 98 file-protection and cache markers and Expo Router’s native link-preview module.

## Production API gate

Immediately before upload, at `2026-12-23T00:12:27Z`, Render’s `/release` reported `aa39f0b1c44e`. `/up` and `/health` returned 200. An unauthenticated `POST /api/v1/baby/chat` requesting `rich-v1` returned 401. Nothing was saved against production.

## Upload and distribution

- Immediately before upload, App Store Connect showed build 98 as the latest upload and build 99 as unused. `xcrun altool` ran from `2026-12-23T00:12:29Z` to `2026-12-23T00:16:30Z` using the same EAS-managed App Store Connect key. It exited successfully and its temporary key directory was removed. Apple returned the same SDK warning as build 98 (90725).
- App Store Connect confirmed iOS version `1.2.0` and processing reached `VALID` at `2026-12-23T00:20:07.300Z`.
- Attaching build 99 to **Håfa Baby — Leon**, the only beta group, returned 204. A fresh read confirmed membership and `IN_BETA_TESTING`. The group is internal with two testers. The external state is `READY_FOR_BETA_SUBMISSION`. Distribution was limited to the internal group.
- What to Test was read back verbatim:

```text
Please update both phones and check that your existing records look right. If you see the wrong child, stop before saving and tell us which screen you opened. Use test entries and delete them afterwards.

- Log a feed, diaper or sleep. Tap × on the Saved card to close it. If you typed a note, open the entry again to check that the note is still there. You can close the little message with × or swipe it away.
- In Stats, look for “All per day” on the diaper tile. The Wet diapers row counts wet diapers. The note below it shows how many diapers a day there were in all and how many logged days the average uses.
- In Ask, try “Summarize today” and a general question. Look for short paragraphs, bullets and bold labels, without stray dashes or symbols. A pretend urgent question should still get the usual safety guidance.
- Lock your phone for an hour or more (overnight is best). There should be no “Håfa Baby crashed” alert when you use it again, and the feed label and timers should be up to date when you reopen the app.
- On two phones, start a test feed and switch sides or stop it on one phone’s Lock Screen card. The other phone should show the change once it syncs.
- Hold a feed, diaper or sleep on the Tracker day list. Edit and Delete should still work, along with Spit up after this on a feed.

The checks from builds 94 to 98 still apply.

Settings shows "1.2.0 (99)" and "Built-in".

Please don't delete real entries or change family access for testing.
```

## Checks for real phones

The [device checklist](device-checks.md) covers dismissal, notes, diaper averages, Ask and the build 98 regressions. All seven physical-phone checks are pending.

## Teardown

The detached build worktree, signed IPA, extracted payload and Xcode archive were removed after verification. Logs and verification evidence are kept outside Git.
