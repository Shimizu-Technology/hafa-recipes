# Håfa Baby widget extension signing record (2026-12-06)

Purpose: give the `HafaBabyCareWidget` extension (#903, bundle id `com.shimizutechnology.hafababy.care`) an App Store distribution profile, so the next family build can sign it.
Repository state used: `origin/main` `ee60b9d2c` (includes #903). eas-cli 19.1.0, Node 22.12.0.
All Apple calls used the EAS-managed App Store Connect API key (ADMIN, team `4T358A5S74`), held in memory. `eas` got it through an ephemeral `0600` key file that was deleted in a `finally` after each run (removal confirmed; no `baby-asc-*` directory, `.p8` or `~/.private_keys` left behind).

## App ID

| Field | Value |
| --- | --- |
| Identifier | `com.shimizutechnology.hafababy.care` |
| Name | Hafa Baby Care Widget |
| ASC bundle id | `4PZBV6FJ86` (team / seed `4T358A5S74`, platform `UNIVERSAL`) |
| Capabilities | `APP_GROUPS` (`4PZBV6FJ86_APP_GROUPS`), `IN_APP_PURCHASE` (Apple default) |
| App Group linked | `group.com.shimizutechnology.hafababy` (Leon linked it in the developer portal; the ASC API can't) |
| Keychain Sharing | No portal capability needed. App Store profiles carry `keychain-access-groups = 4T358A5S74.*` |

The App ID was registered and `APP_GROUPS` was enabled earlier today (notes: `~/.local/state/verify/baby/widget-credentials-2026-12-06/status.md`).

### How the App Group link was confirmed

The ASC API returns `settings: null` for `APP_GROUPS` on every App ID, the main app's (`5R779VWP4F`) included, so it never lists linked group identifiers. A profile's entitlements are the only place the link shows. I created a probe App Store profile `DH7U5UC82B` on `4PZBV6FJ86` with certificate `88CUWN8J2G`. Its decoded entitlements had `com.apple.security.application-groups = ["group.com.shimizutechnology.hafababy"]`, where the earlier probe `R9JLC85324` had `[]`. I deleted `DH7U5UC82B` (HTTP 204) before running EAS.

## Provisioning profile EAS created

Command, from `baby-mobile`:

```
EXPO_NO_CAPABILITY_SYNC=1 EXPO_APPLE_TEAM_TYPE=INDIVIDUAL EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family \
  eas credentials:configure-build -p ios -e family
```

The ASC key came from `with-asc.cjs run`. Answers given: "Reuse this distribution certificate?" yes, and "Generate a new Apple Provisioning Profile?" yes. `EXPO_APPLE_TEAM_TYPE=INDIVIDUAL` answers the team-type prompt; the team name is "Leon Ambrosio Shimizu (Individual)". Exit 0: "All credentials are ready to build @shimizutechnology/hafa-baby".

| Field | Value |
| --- | --- |
| Name | `*[expo] com.shimizutechnology.hafababy.care AppStore 2026-12-05T23:59:19.073Z` |
| Developer Portal id | `NLD8Z97828` |
| UUID | `b4cb4067-43cc-4ab5-860b-f84e927b6f12` |
| Type / state | `IOS_APP_STORE` / `ACTIVE` |
| Created | 2026-12-05 23:59:20 UTC (2026-12-06 09:59 ChST) |
| Expires | 2027-08-15 18:26:31 UTC (same as the certificate) |
| Certificate | `88CUWN8J2G`, "iOS Distribution: Leon Ambrosio Shimizu", serial `31140B7985A4498C6E134D31A1D71D6F`, expires 2027-08-15 (the existing certificate, reused) |

Entitlements decoded from the profile, read back through the ASC API:

```
application-identifier                  4T358A5S74.com.shimizutechnology.hafababy.care
com.apple.security.application-groups   [group.com.shimizutechnology.hafababy]
keychain-access-groups                  [4T358A5S74.*, com.apple.token]
com.apple.developer.team-identifier     4T358A5S74
beta-reports-active                     true
get-task-allow                          false
```

What the widget target asks for (`npx expo config`, family env, `extra.eas.build.experimental.ios.appExtensions`), and whether the profile covers it:

- `com.apple.security.application-groups: [group.com.shimizutechnology.hafababy]`: granted exactly.
- `keychain-access-groups: [$(AppIdentifierPrefix)com.shimizutechnology.hafababy.care]`, which resolves to `4T358A5S74.com.shimizutechnology.hafababy.care`: covered by `4T358A5S74.*`.

## Main app and share extension untouched

With `EXPO_NO_CAPABILITY_SYNC=1`, EAS reported "Synced capabilities: No updates" and "Synced capability identifiers: No updates" for all three targets, and reused the existing profiles. ASC profile lists before and after the run match:

| Target | App ID | Active profile (unchanged) | UUID |
| --- | --- | --- | --- |
| HfaBaby | `5R779VWP4F` | `3ZW2ULWN4P` "Hafa Baby App Store Complete 20261020 Main", ACTIVE | `125a6ba3-2daa-4d9a-8e0d-bcec7c3622ff` |
| ShareExtension | `66KH488CUA` | `6H2SZ47RP9` "Hafa Baby App Store Complete 20261020 Share", ACTIVE | `1e5288b6-be29-4089-bd62-82002601a09f` |

The old INVALID profiles (`9LUAS77J6S`, `SPUJW36456`, `92V8F978VH`) were already there and are unchanged. The EAS credentials summary lists the same certificate for all three targets, with main → `3ZW2ULWN4P`, share → `6H2SZ47RP9` and widget → `NLD8Z97828`.

## Signing verification

**Full local build: still to do.** The brief allows a local build only below a 1-minute load of 15. Load was 54 at 09:47 ChST, 101 at 09:59, and 59 at 10:19, when a 20-minute wait (checked every 30 s) ran out. Signing was checked through the ASC API and the `eas credentials` output instead (above).

When the full check runs, use a temporary profile that extends `family` with `"autoIncrement": false`. Otherwise `family` (which extends `production`: `autoIncrement: true`, `appVersionSource: remote`) bumps the EAS remote iOS build number. The remote number is `51` and was not changed. With `autoIncrement` off and a remote value present, eas-cli uses `51` without writing to the server (`build/ios/version.js:228`). iOS credentials are keyed by bundle id and distribution type, not by profile name, so a temporary profile signs with the same profiles. Then check that the IPA's `PlugIns/HafaBabyCareWidget.appex` has embedded profile UUID `b4cb4067-…` and `codesign -d --entitlements` shows the App Group and `4T358A5S74.com.shimizutechnology.hafababy.care`, and delete the IPA.

## Not done, on purpose

- No App Store Connect upload, TestFlight change or submission.
- No build-number change (EAS remote iOS build number still `51`).
- No EAS environment variable changes (production variables were read only, by `eas build:version:get`).
- No capability changes on the main or share App IDs.
