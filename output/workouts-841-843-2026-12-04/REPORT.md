# Håfa Workouts Share Binding & Class Sheet Proof (#841, #843)

- **Branch:** `prog/workouts-p1-14-share-fixes` (PR #845)
- **Tested commit:** `7884ae85`
- **Simulator:** iPhone 17 Pro Max (iOS 26.5) via T3 device tools + `agent-device`
- **Environment:** Isolated local API (`127.0.0.1:8825`, throwaway PostgreSQL DB, `WORKOUTS_API_ENABLED=true`, `WORKOUTS_PUBLIC_ACCESS_ENABLED=true`, `WORKOUTS_IMPORTS_ENABLED=false`), development Clerk with existing synthetic test fixture, no AI consent / no import capability.

## Verified scenarios

1. **Class share sheet shows one privacy line (#843)** — [01-class-share-sheet.png](01-class-share-sheet.png)
   - Shared `https://about.wodup.com/` from Safari to **Håfa Workouts**.
   - Confirmed the card shows the heading `"Review your class in Håfa Workouts"` and exactly one privacy sentence: `"This class stays private. Open Håfa Workouts to confirm its date and review the parts before importing."` with no duplicate Discover footnote.
   - After tapping `"Keep class source"`, the completion state also showed one privacy sentence (`"This class stays private."`).

2. **Signed-in Safari share recovers into the account with no prompt (#841)** — [02-signed-in-recovery-no-prompt.png](02-signed-in-recovery-no-prompt.png)
   - With the test account signed in and enrolled in Workouts (and automatic imports off / no AI consent / no import capability), shared `https://about.wodup.com/` from Safari and tapped `"Keep class source"`.
   - Reopened **Håfa Workouts**: the share recovered directly into the **Today's Class** capture screen (`"Start a different import"`, `"Automatic importing is not on for this build."`) with **no** `"Import your saved source? This source was shared while no Workouts account was available."` alert.

3. **Signed-out share prompts on next sign-in (#841)** — [03-signed-out-share-prompts.png](03-signed-out-share-prompts.png)
   - Signed out from **Settings → Sign out** (which awaits `bindAccount(nil)` to write the explicit signed-out marker before `clerk.signOut`).
   - Shared `https://about.wodup.com/` from Safari to **Håfa Workouts** while signed out and tapped `"Keep class source"`.
   - Signed back into **Håfa Workouts**: confirmed the `"Import your saved source?"` alert appeared (`"This source was shared while no Workouts account was available. Save it to the account you are using now?"`, with `"Import to this account"` and `"Later"`).
