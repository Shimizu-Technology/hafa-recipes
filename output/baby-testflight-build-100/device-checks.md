> Internal TestFlight build 100 is available to the approved family group.

# Håfa Baby 1.2.0 (100) checks for iPhone

Update through TestFlight and check for “1.2.0 (100)” and “Built-in” in Settings. Use test entries and a synthetic clip for Juniper. Confirm the existing entries look right before saving anything.

| Check | Try this | What you should see |
| --- | --- | --- |
| Background feed | Start a test feed, go to the Home or Lock Screen, and return. If a Lock Screen card or widget is visible, use it to switch sides or stop the feed. | The timer and side are correct on return. The app opens without a crash, and the action on the card matches the app. |
| Video upload | Add a synthetic video of at least one minute to a test milestone or note. Lock the phone while the progress indicator is visible. Wait, then unlock and reopen the entry. | The upload continues while the phone is locked. The entry shows “Still uploading” until the clip is ready. |
| Video playback | Play the ready clip from its entry and from Photos. Each time, tap Done and open it again. | Done returns to the same entry or gallery. The clip plays again, and Photos shows a play button on the tile. |
| Photo | Add a test photo and open it from Photos. | Its tile and full-screen image load. |
| Saved and Stats | Log a test entry with a note, close its Saved card with ×, and reopen the entry. Open Stats. | The entry and note are still there. The diaper tile says “All per day.” |
| Tracker | Open Tracker after a test feed and diaper. | The entries are on the correct day. |
| Ask | Try “Summarize today” and a general question. | Answers use short paragraphs, bullets, and bold labels where they fit. |
| Voice typing | Open an app text field during testing. | The app has no in-app voice-typing control and requests no microphone permission. |

The [build 99 checklist](../baby-testflight-build-99/device-checks.md) still applies, including the long-lock, two-phone feed sync, and Tracker row-menu checks. Remove only the test entries you created. Physical-device checks are pending.
