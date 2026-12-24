# Håfa Baby 1.2.0 (100) TestFlight record

**VALID · IN_BETA_TESTING · Håfa Baby — Leon (internal)**

| Release evidence | Value |
| --- | --- |
| Source | `a3db082bdec16c6ec6c7e3e8977c39dda40d72be` |
| App Store Connect build ID | `7b116ea3-601a-497b-905e-2254869adfd1` |
| IPA SHA-256 | `e2335fb04f5798968bf1600fd1f6d42d6abb1f40d96dc60ef5ac7a3f68bb0b78` |
| Embedded Hermes SHA-256 | `5e04941dcda273864a91baa618f5e0a4afc9e1093d30f561bc504a22562ed803` |
| Runtime fingerprint | `4338cf5994c3bb7cdc4cd72ef0d21f506b75be23` |

## What testers should notice

Build 100 includes the background file-lock fix for running feeds and private video uploads. Done in the full-screen player sits below the status bar, and tapping it returns to the entry or Photos. Ask answers use short paragraphs, bullets and bold labels where they fit.

## Build and signing

- The rollout branch contains records only. The archive came from a clean detached checkout at the #1367 merge. `npm ci` and `tsc --noEmit` passed with Node 22.14.0, and the packaged Baby mobile source matched that commit. Expo prebuild added a root postinstall metadata flag to the generated lockfile. Dependency versions and integrity hashes were identical. EAS excluded the generated TypeScript declaration.
- App Store Connect showed build 99 as valid and build 100 unused. The EAS iOS counter was 100 from the superseded local archive. It was set to 99, read back, and incremented once to 100 by the family build. The production profile uses the `family` channel and `private-family` release audience.
- EAS CLI 19.1.0 ran `eas build -p ios --profile family --local --non-interactive` from 2026-12-24 01:42:46 to 2026-12-24 01:59:04 UTC. The fingerprint matched in the local dry run, EAS runtime resolution, and the signed IPA. Compared with the superseded archive, the Baby mobile diff is the video player’s TypeScript fix and its regression test. Native inputs were identical. The OTA script ran in dry-run mode.
- The app (`com.shimizutechnology.hafababy`), widget, and share extension all report 1.2.0 (100). Strict code signing verification passed. Their App Store provisioning profiles, distribution signing identity, and exact signed entitlements match build 99. The app has production push, and all three targets share the signed app group. The archive dSYM matches the signed app executable.
- The embedded Hermes bundle uses the production API and production Clerk settings. The signed app has no development launcher classes or resources and boots from bundled JavaScript without Metro. It retains the generated Expo URL alias also present in the superseded build 100.
- Hermes disassembly confirmed the signed full-screen player reads root insets and applies all four padding edges. The previous signed player used native SafeAreaView inside the Modal. The native app, widget and share extension retain `BabyLockProtection`. The archived AppDelegate imports `HafaBabyVideo`. There is no dictation module, microphone usage description, or speech recognition usage description.

## Release simulator evidence

The extended embedded Release run at `7c6b31701` passed 15 background-and-return cycles with one running feed. The feed retained its state, and the simulator logs had no matching crash or `0xdead10cc` termination. The loopback upload passed through backgrounding, reconnect, cancel, and delete with local cleanup. Playback worked from the entries and Photos, including after a relaunch. Today, Tracker, Stats, Saved dismissal, and a scripted Ask answer passed. Full-screen Done overlapped the status bar and failed to dismiss the player. Debug probes that reopened the development launcher were excluded from the 15 returns. See the [extended simulator runbook](release-simulator-runbook.md).

The Release simulator retest on #1367 head `0e0b74b59` passed Done from both the 65-second Journal clip and the 185-second Milestone clip, from each entry and from Photos. Each clip reopened from the same screen. Done also worked during loading and after a controlled playback error. The native scrubber cleared the home indicator. A short Home-screen return kept the running feed in the same process. Screenshots were inspected and are held privately. The simulator, API, and disposable database were cleaned up.

Physical iPhone lock suspension, two-phone feed actions, and video transfer while locked against production storage are pending. The Ask formatting smoke test used a local scripted answer. See the [device checks](device-checks.md).

## Production rollout

- [Migration 078, backup, and restore point](../baby-video-production/migration-078.md)
- [Private Baby S3 prefix, multipart permissions, and lifecycle rule](../baby-video-production/s3.md)
- [Render video flag and health checks](../baby-video-production/render-flag.md)

Immediately before uploading, production `/release` reported `977b70c7ee1e`, whose API tree matches the signed source. `/up` and `/health` returned 200. Unauthenticated Baby bootstrap and Ask requests returned 401. Ask actions and the roster rollout received no configuration changes.

## Upload and distribution

- `xcrun altool` used the existing EAS-managed App Store Connect key. The upload ran from 2026-12-24 02:00:56 to 2026-12-24 02:04:38 UTC. The private key file was removed. Apple accepted the upload with SDK warning 90725, as for build 99.
- App Store Connect identified version 1.2.0 (100) and returned `VALID`. The signed export compliance declaration was read back as `usesNonExemptEncryption: false`.
- The build was assigned to **Håfa Baby — Leon**. App Store Connect confirmed the build in that group, internal state `IN_BETA_TESTING`, and external state `READY_FOR_BETA_SUBMISSION`. The app had one beta group, and it was internal. No Beta App Review or App Store submission was made.
- What to Test was read back from the English (US) localization:

```text
- Start a test feed and lock your phone. When you come back, the app should open without crashing and the feed timer should still be right.
- Add a test video to a Journal note and to a Milestone. Leave the app or lock your phone while it uploads. When you come back, check that it finishes. Play the video, then tap Done to return to your entry.
- Try a test question in Ask. Check that the answer is easy to read, with short paragraphs and bullets where they help.
```

The signed IPA and verification evidence are held privately. The detached build checkout and generated archive were cleaned up.
