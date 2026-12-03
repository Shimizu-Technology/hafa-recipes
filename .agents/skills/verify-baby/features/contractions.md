# Contractions

An expecting parent can time contractions, return to an active timer, and review
durations and spacing later.

## Sub-features

- `timer` starts and stops three contractions and resumes from Today.
- `history` shows the start, end, duration, and gap from the preceding start.

## How to get to it (user POV)

- Today or Tracker → **Contractions**. Use **What shows** to enable the tile
  when needed. **Add** also exposes trackers.
- While timing, use the running banner on Today.
- **Care history** → **Contractions** shows saved entries.

## Driving it with agent-device

Preconditions: An expecting synthetic child with a due date. The run's build
includes the target contraction UX.

- **Time.** Run `"$DEVICE" press 'label="Contractions"'` from an enabled
  tile, start from the large timer control, then return to Today. Open
  **Contraction timing now** using the current snapshot and confirm the same
  timer is still running. Stop it and time two more contractions with
  distinguishable gaps. While the third is running, open its active detail,
  confirm the stop control is there, and stop it from that detail.
- **Review.** From **Contractions** open a saved row using its current ref
  and compare the start time, end time, duration, and gap with the actions.
  Open **Care
  history**, select **Contractions**, and confirm the three entries are saved
  on the right child.

## Gotchas

- The tracker can be hidden for a newborn. Use the expecting fixture.
- Leave labor/family-news controls untouched. If Today or detail lacks a
  target control on the build, record that entry point as blocked.
