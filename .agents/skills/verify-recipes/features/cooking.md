# Recipe detail and Cook Mode

Use ingredients and instructions while cooking, copy text, and run a step timer.

## Sub-features

- `copy-steps` verifies copied ingredients and steps, including scaled amounts.
- `cook` switches views and navigates through recipe steps.
- `timer` starts, pauses, resumes, and stops a step timer.

## How to get to it (user POV)

Open a recipe from **Library**. Find **Copy ingredients** in Ingredients and
**Copy steps** in Instructions. Open Cook Mode using the cook action on
detail, then switch between **Steps** and **Ingredients**.

## Driving it with agent-device

Preconditions: A synthetic recipe with a serving count, measured ingredients,
and at least two instructions. Include an explicit duration such as
`Simmer for 2 minutes.` for the timer case.

- **Copy and scale.** Verify **Copy ingredients** using the
  [manual smoke](capture.md). Change servings, then copy ingredients again.
  Compare the pasted amounts and confirm the source recipe is unchanged.
  Tap **Copy steps** and paste into an unsent local field. Compare step order
  and punctuation. If the target build supports selection within a step,
  separately long-press, select, and copy that step.
- **Cook.** Start Cook Mode. Use current refs or
  `"$DEVICE" press 'label="Next step"'` and **Previous step**. Check the
  displayed instruction and progress after each tap. Switch to Ingredients,
  tick an item, switch back, and finish via **Finish recipe**.
- **Timer.** Navigate to the timed step and use the displayed **Start … timer**
  action. Verify visible countdown, **Pause timer**, **Resume timer**, and
  **Stop timer**. Check the countdown follows the same timer after switching
  to Ingredients and back. If testing expiry, record the visible or audible
  completion and whether permission was granted.

## Gotchas

- Copy and Cook Mode checkmarks are client-side. Confirm copied text by
  pasting rather than inferring the clipboard contents from a database row.
- Use a physical QA device for hardware-dependent audio or notification
  behavior if the simulator cannot establish it.
