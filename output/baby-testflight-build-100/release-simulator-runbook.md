# Håfa Baby build 100 Release simulator run

To reproduce the extended background and video run, use the compiled `HfaBaby.app` in the private QA kit for `7c6b31701e567c59b8b13d15e0a07952ca162a41`. The kit has the matching API source, the local fixture scripts, and the reserved simulator address. Leave other devices and apps alone.

## Set up

1. Record starting swap and disk and run `dev-lifecycle audit`. Open the reserved Håfa Baby QA26 on the local host using T3 `device_list` and `device_open`. Claim it with the current lifecycle session. If another session holds it, stop and record the error. Use only the `agent-device` command returned for that device. After opening Settings, wait for two snapshot-and-tap pairs to respond in about 15 seconds each, for up to 20 minutes. Start the API and database only after readiness. During the run, check swap and disk at each block and every 15 seconds during long waits. Unless the operator sets new limits, stop and clean up if swap grows by more than 1 GB or if free disk goes below 40 GB.
2. Set `KIT` to the durable QA kit directory, `DEVICE` to the returned command, and `QA_SESSION` to the active lifecycle session. The kit's private `device.txt` supplies the reserved simulator address. The scripts print the exact database and loopback server before connecting. Run the API in a foreground command session.

   ```sh
   /bin/zsh "$KIT/prepare-api.sh"
   # Set QA_RUN to the private run directory printed by prepare-api.sh.
   export QA_SESSION
   /bin/zsh "$KIT/start-api.sh" "$QA_RUN"
   ```

3. From a second command session, verify `/release` reports `7c6b31701e56`, anonymous bootstrap returns 401, the API owns port 8821, and the database exists on loopback. Confirm port 8221 has no listener for this run. Generate the synthetic media and import only these three assets to QA26 with `xcrun simctl addmedia`.

   ```sh
   curl -fsS http://127.0.0.1:8821/release
   curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8821/api/v1/baby/bootstrap
   /bin/zsh "$KIT/database.sh" "$QA_RUN" doctor
   /bin/zsh "$KIT/media.sh" "$QA_RUN"
   cp "$KIT/diagnostics.sh" "$KIT/check-descriptors.sh" "$QA_RUN/"
   "$DEVICE" reinstall com.shimizutechnology.hafababy "$KIT/HfaBaby.app"
   "$DEVICE" open com.shimizutechnology.hafababy --timeout 60000
   ```

4. Use the existing development Clerk fixture with ordinary sign-in. Enter credentials from the private files with `agent-device fill … --text-stdin --record-as …`. Keep sign-in fields out of screenshots and transcripts. If a synthetic session survives reinstall, verify it belongs to the approved fixture. Create Juniper with a synthetic birthday at least a week earlier so Stats can cover more than one completed day. Check Settings for the embedded app and capture Today. Begin with exactly one running feed on the left and note its start time and native PID. Capture the feed and the home screen Live Activity before starting the cycles. Save the device log start time after setup so reinstall terminations are outside the test window.

   ```sh
   date '+%Y-%m-%d %H:%M:%S' > "$QA_RUN/device-log-start"
   /bin/zsh "$KIT/database.sh" "$QA_RUN" counts
   ```

## Running feed and background returns

Use `"$DEVICE" home` to leave Baby. Bind the automation session to SpringBoard with `"$DEVICE" open com.apple.springboard` while Home is visible. Use the Device panel screenshot to identify the Home page with the Håfa Baby icon, then tap that icon with `"$DEVICE" press`. A tap while bound to Baby can foreground Baby before delivering the touch, so it does not qualify as a Home icon return. Alternatively, use `"$DEVICE" app-switcher` from the Home screen and tap the visible Baby card while still bound to SpringBoard. Observe SpringBoard, the switcher or the Lock Screen before each wait. Take a fresh screenshot after returning. Rebind to Baby only when it is already foregrounded and app actions are needed between cycles. If neither tap route is available, record the step as NOT RUN with the driver error. Opening Baby with the automation tool, a deep link, a reload button, and an Expo launch URL are excluded from all 15 returns.

For lock cycles, use the reserved simulator's Lock Screen if accessible. The iOS simulator driver has no supported hardware power button. An authorized UI route is Settings → Accessibility → Touch → AssistiveTouch → Device → Lock Screen. If available, capture the Lock Screen and unlock through SpringBoard controls before tapping Baby. Restore AssistiveTouch afterward if it was changed. If the simulator cannot show or leave the Lock Screen using these controls, mark the lock action NOT RUN with the observed reason and still do the timed Home interval. Notification Center alone does not qualify as locking.

| Cycle | Background interval | Before leaving or while away |
| --- | --- | --- |
| 1 | 5 seconds | Start on Today, left feed running. Return by tapping the Home icon. |
| 2 | 40 seconds | Check the left-side Live Activity on SpringBoard. |
| 3 | 5 seconds | Return by tapping Baby in the app switcher. |
| 4 | 40 seconds | Check the elapsed time in the Live Activity and on Today. |
| 5 | 180 seconds | Leave the feed running. Sample the Baby process's lock descriptors while backgrounded. Save block 1 evidence. |
| 6 | 5 seconds | Create `delay-next-sync` in the run directory. From Sync & recovery tap **Sync now** and go Home before the API finishes the request. |
| 7 | 5 seconds | Create `delay-next-record`. Save a distinct synthetic diaper and go Home as the save starts. |
| 8 | 40 seconds | Create `delay-next-photo`. Start saving the blue photo and go Home as upload starts. On return, capture the photo result and reopen Today to check the feed. |
| 9 | 5 seconds | Return through the app switcher from the active feed. |
| 10 | 180 seconds | Lock with the feed running when supported. Sample lock descriptors while away. Save block 2 evidence. |
| 11 | 40 seconds | If the Lock Screen card is available, switch sides there and check the expected right-side change on return. Keep the feed running. |
| 12 | 5 seconds | Return by tapping the Home icon. |
| 13 | 40 seconds | Check the Live Activity again. |
| 14 | 5 seconds | Return through the app switcher. |
| 15 | 40 seconds | Capture the final feed and activity. Save block 3 evidence and the final log review before ending the feed. |

The fixture holds each marked request for 20 seconds and writes a timestamped start line to the private API log. For cycles 6–8, record that the request started and the Home transition occurred during the hold. Use the regular tap without waiting for it to settle before going Home. If overlap cannot be confirmed, record the timed scenario as NOT RUN. The underlying return can still be evaluated separately.

After every return, record the visible side, start time, elapsed time, feed and diaper counts, and native PID. Verify the one feed stays running in the original process, with the correct side and no duplicates or stuck cards. Save and open the screenshots for each return, including both screens for an in-flight action. Inspect the screenshot itself for Today, the feed, and any overlays before assigning PASS. The screen and its accessibility tree can disagree. Record which screen actually appeared.

At cycles 5, 10 and 15, run `/bin/zsh "$QA_RUN/diagnostics.sh" block-N`, save the logs and database counts, and include the reviewed screenshots for all five cycles. During the longer waits use `/bin/zsh "$QA_RUN/check-descriptors.sh"` for an open descriptor sample. Also inspect the unified log for native termination, `0xdead10cc`, or any development-client URL or request to port 8221 during the measured window. Match crash reports by time and the Baby bundle. A normal suspension, a negative log search, and a sampled descriptor list have different evidentiary limits. Only a physical iPhone can finish the actual lock, file-protection, and suspension-kill check.

## Video, then the build 99 quick pass

1. In Journal, create a note with the 65-second library clip. In Milestones, create a separate entry with the 185-second clip. Use the original-quality picker for the long clip. Capture **Video still uploading**, then background by Home while the local part is held. Return by Home icon and confirm each entry progresses to ready exactly once. Play both from the entry and from Photos. Capture the play tile and full-screen playback. Deliberately relaunch Baby after the measured feed cycles, verify the account remains signed in, and play the clips again.
2. Start another upload and use the app's Cancel action. Confirm no ready video or orphaned parts remain. Delete one completed video and permanently delete its test item in Recently Deleted. Confirm the entry and local attachment or storage object are gone, using the local video counts. Keep the other test clip until the resume check is done.
3. Start an upload, then stop only the owned loopback API and observe the pending or offline state. Restart the same API with the same run directory and database, confirm readiness, and exercise foreground retry or the app's sync action. Verify the video reaches ready once and plays. Simulated Wi-Fi icons are insufficient evidence that a request went offline. A local multipart pass does not cover production storage or transfers on a locked phone.
4. Finish the running feed if it is still active. Log a synthetic feed, diaper and sleep and dismiss their Saved cards with ×. Put a note on the diaper, dismiss immediately, and reopen it from Tracker. Exercise Tracker's normal row tap and a row menu on a test row. On Today verify counts and the photo. In multi-day Stats, check **All per day** and the Wet diapers row against the known synthetic log dates. Allowlist the sole signed-in synthetic membership with `database.sh "$QA_RUN" ask-actor`, refresh, grant the local AI consent, and ask **Summarize today**. Capture the short paragraphs, bullets and bold labels from the scripted answer. This covers answer rendering without an external AI call. See the [build 99 checklist](../baby-testflight-build-99/device-checks.md) for the physical and two-phone cases.

## Record and clean up

Give every flow PASS, FAIL, or NOT RUN. For each PASS, open the saved screenshot and verify it actually shows the claim. Attach logs or local counts where the screen cannot establish the result by itself. For FAIL, record expected, actual, reproduction, and whether the cause was the app or the setup. For NOT RUN, state what prevented the check. Use a minute for normal UI and API waits. If a control step exceeds three minutes, pause five minutes, retry it once, and mark it NOT RUN if it still cannot complete. Save evidence after each block.

Delete only the synthetic entries and library assets added by this run. Restore any changed accessibility setting. Shut down QA26 through T3 and release the claim without erasing or deleting the simulator. Stop the verified owned API and use `/bin/zsh "$KIT/database.sh" "$QA_RUN" cleanup` to drop the disposable database and remove the short-lived credentials. Retain private evidence and the compiled simulator app. Update the result record and commit locally. Use the [release record](result.md) to identify the separately signed TestFlight build.
