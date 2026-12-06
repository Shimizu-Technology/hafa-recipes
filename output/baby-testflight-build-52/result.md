# Håfa Baby family build 1.2.0 (52) TestFlight record

Purpose: put People to call, the 3 a.m. usability changes, the running-sleep card with Undo, "Sign in again only when needed" and notification permission on Leon's and Kami's phones, and sign the widget extension for the first time.
Build source commit: `e832222bfaabf5e9397db363edec41368017132f` (`origin/main`, merge of #922; at or after the required `e832222b`).
Previous family build: `1.2.0 (51)` (c14876d2).

## What's in it (since build 51)

- #908 People to call.
- #910 / #912 / #913 usability: contraction timer first from 37 weeks with a pinned Call, Help on care screens, People to call at the top of Help, Baby's doctor cards.
- #915 running-sleep card and Undo on delete.
- #922 "Sign in again" only when sign-in is needed.
- #907 notification permission (merged as `ee60b9d2c`, in this build).
- #903 widget extension target `HafaBabyCareWidget`. This is the first full signed build with three targets (app, share extension, widget). The widget shows nothing yet (M2/M3 are still open).

## Build number

- App Store Connect's latest Håfa Baby build before this release: `1.2.0 (51)`, `VALID` (ASC build `22b4ed03-3bb0-4fd2-ab29-14061ef190d7`).
- Mechanism as before: `appVersionSource: "remote"` and `autoIncrement` on `production` (which `family` extends). EAS reported "Incremented buildNumber from 51 to 52". No repository file changed for the bump.

## Build

- `EXPO_NO_CAPABILITY_SYNC=1 eas build -p ios --profile family --local --non-interactive` from `baby-mobile` (eas-cli 19.1.0, Node 22.12.0 after `npm ci`, Xcode 26.6). 1-minute load average was 12.63 when the build started at 15:35 ChST (it was 28.7 at 15:30 and fell below 15 after about 5 minutes). First attempt failed in seconds because `node_modules` was not installed ("Failed to resolve plugin for module expo-router"); a second run after `npm ci` succeeded in about 9 minutes. EAS production environment variables were read, not changed.

## IPA verification (`hafa-baby-1.2.0-52.ipa`, deleted after upload)

| Target | Bundle id | Version | Provisioning profile | Profile UUID |
| --- | --- | --- | --- | --- |
| Main app | `com.shimizutechnology.hafababy` | 1.2.0 (52) | "Hafa Baby App Store Complete 20261020 Main" | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` (unchanged) |
| Share extension | `com.shimizutechnology.hafababy.share-extension` | 1.2.0 (52) | "Hafa Baby App Store Complete 20261020 Share" | `1e5288b6-be29-4089-bd62-82002601a09f` (unchanged) |
| Widget `PlugIns/HafaBabyCareWidget.appex` | `com.shimizutechnology.hafababy.care` | 1.2.0 (52) | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` (portal id `NLD8Z97828`) | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` |

- Widget signing: the embedded profile is the `.care` App Store profile `NLD8Z97828`. Its developer certificate is serial `31140B7985A4498C6E134D31A1D71D6F` ("iPhone Distribution: Leon Ambrosio Shimizu (4T358A5S74)", expires 2027-08-15), which is portal certificate `88CUWN8J2G`. `codesign -dvv` shows `TeamIdentifier=4T358A5S74` and the Apple WWDR chain; `codesign --verify --deep --strict` on the app passes.
- Widget entitlements (`codesign -d --entitlements`): `com.apple.security.application-groups = [group.com.shimizutechnology.hafababy]`, `keychain-access-groups = [4T358A5S74.com.shimizutechnology.hafababy.care]`, `application-identifier = 4T358A5S74.com.shimizutechnology.hafababy.care`, `get-task-allow = false`.
- Share extension and main app: same profile names and UUIDs as the widget-credentials record (`output/baby-widget-credentials-2026-12-06/`). Main app keeps App Group, `aps-environment: production`, associated domains and Sign in with Apple; its keychain groups now list both `.share` and `.care`.
- Production config: `EXConstants.bundle/app.config` has `extra.healthAudience: private-family`. `main.jsbundle` has the production API `https://recipe-api-x5na.onrender.com`. The one embedded Clerk key is `pk_live_…`, and it decodes to `clerk.hafa-recipes.com`. The only `pk_test_` text is Clerk's key-format error message.
- New strings present in `main.jsbundle`: `People to call`, `Sign in again`, `Undo`.
- Private release gate: `family` profile sets `EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family`; the build is not public or paid.

## TestFlight upload and distribution

- Uploaded with `xcrun altool --upload-app`, using the EAS-managed App Store Connect API key held in memory and written to an ephemeral `0600` key file in a `0700` temp directory outside the repo, deleted in a `finally` ("key dir removed: true"). The key was never printed. Delivery UUID / ASC build id `349184a1-1b2d-4e93-b548-95de8708030d`. Same iOS 26.5 SDK warning (90725) as builds 49 to 51.
- Processing state: **`VALID`** (about 4 minutes after upload).
- Group: **`Håfa Baby — Leon`** (internal). Build beta state: internal `IN_BETA_TESTING`, external `READY_FOR_BETA_SUBMISSION` (not submitted). Export compliance: `usesNonExemptEncryption: false`.
- What to Test (`betaBuildLocalizations`, `en-US`):

```
New in this build:
• People to call: add your own people (midwife, doctor, family) under Settings. They show on Help, one tap to call, along with Baby's doctor.
• Easier at 3 a.m.: from 37 weeks the contraction timer comes first on Today, with a Call button pinned at the bottom. Help is now on the care screens, and People to call sits at the top of Help.
• Sleep: a running sleep shows as a card on Today you can End. Deleting a log now offers Undo.
• Sign in again only shows in Settings when you actually need to sign in.
• Notifications: Håfa Baby asks permission from Settings or Today, once at a time.
• Under the hood: the home-screen widget is built in but shows nothing yet.

What to try:
1. Add a person under People to call, then tap their number from Help.
2. Start a sleep, check the card on Today, End it, then delete a log and tap Undo.
3. In Settings, turn on notifications and allow them when asked.
4. Check Today and Help on a small phone screen.
```

## Not done

No test, typecheck or simulator run was done for this release (the commit was already merged and gated through its own PRs). No API deploy, no migration, no production data writes, no App Store (non-TestFlight) submission, no external TestFlight submission, no EAS environment variable or credential changes. The widget has not been exercised on a device; it shows nothing until M2/M3.

## Teardown

Evidence kept outside Git at `~/.local/state/verify/baby/release-b52-2026-12-06/` (`eas-build.log`, `altool-upload.log`, `tf-attach.log`, `what-to-test.txt`). The IPA, its extracted copy and temp profile dumps were deleted. EAS cleaned its own working directory. No ASC key file, `~/.private_keys` directory or `baby-asc-*` directory remains. No processes or devices are left running.
