# Account, expecting setup, and birth

A parent opens a fresh Baby space, adds an expecting or newborn profile, and can
tell selected members of a shared family when the baby arrives.

## Sub-features

- `account` creates a synthetic dev Clerk account and opens Today.
- `expecting` sets a future due date on a synthetic child.
- `birth` records the arrival and shows the newborn quick log.
- `family` links a second parent and scopes family news to selected members.

## How to get to it (user POV)

- From the signed-out screen choose **Create a new account** or **Sign in**.
- From Today choose **I’m expecting** or **Baby’s here**. **Settings → Add a
  baby profile** also opens setup.
- From an expecting Today choose **Baby’s here?** to enter the birth details.
- **Settings → Family** opens invitations and lets another parent join.

## Driving it with agent-device

Preconditions: Doctor passed. Use separate synthetic dev Clerk accounts for
each parent and an uninvited synthetic account for the news isolation check.

- **Authenticate.** For signup run
  `"$DEVICE" press 'label="Create a new account"'`, agree to **I am 18 or
  older**, and fill **Email** with a unique address such as
  `baby-<run-id>-parent-a+clerk_test@example.com`. Use a fresh synthetic
  password via secure paste, never argv. Run
  `"$DEVICE" press 'label="Create my Håfa account"'` and use Clerk's dev test
  code `424242` on **Verification code**, then **Verify and continue**. Confirm
  Today loads and a new active membership exists in the run database. To use
  a pre-provisioned synthetic account, choose **Sign in** and complete any
  dev email-code challenge. Its first login against this run's blank database
  opens a fresh Baby space.
- **Set the stage.** On Today run `"$DEVICE" press 'label="I’m expecting"'`,
  fill **Name or nickname**, set **Due date** to a future day, leave birth
  blank, and tap **Save profile**. Reopen the profile and verify the date and the
  expecting Today. For the newborn smoke use
  `"$DEVICE" press 'label="Baby’s here"'` from initial Today, enter a synthetic
  nickname, and save with a birth date of today via **Save profile**. Confirm the newborn dock
  includes **Diaper**. For backdating, give the newborn a birth date five days
  ago and use the [checkup recipe](checkup.md) for past care.
- **Invite a parent.** Open Settings → Family, tap **Invite someone**, choose
  **Parent**, and tap **Share and get a code**. On the other device, open
  Settings → Family → **I have a code**, enter the synthetic code privately,
  preview the role, and tap **Join this family**. Confirm each account sees
  the same child and both show up in the family's membership. Allow the
  current build to register this phone if the readiness check needs a retry.
- **Record the birth.** Use fresh refs on expecting Today to open **Baby’s
  here?**. Save **Day**, optional time, and the intended synthetic recipient.
  Confirm Today switches to newborn logs. Check the second parent's Today and
  the local family-news result, and open the unrelated account to confirm it
  receives no news. Record whether in-app news was visible and whether local
  delivery was queued.

## Gotchas

- On iOS 18.5, fill **Email** by its current ref and tap the keyboard's
  **next** key to focus **New password**. Put one `clipboard` step with
  `action: "write"` and the password as `text` in a mode-600 JSON batch file.
  Set `PASSWORD_STEPS` to its path and run
  `"$DEVICE" batch --steps-file "$PASSWORD_STEPS" --on-error stop >/dev/null 2>&1`.
  Long-press the focused secure field, choose the **Paste** cell, then run
  `"$DEVICE" clipboard write ' '`. Decline **Save Password?** and delete the
  scratch file during cleanup.
- If the Strong Password overlay blocks paste or Clerk returns
  `user_quota_exceeded`, use an approved pre-provisioned synthetic dev Clerk
  fixture and record that the run covers sign-in. Keep password and
  verification screens and invite codes out of evidence.
- Push delivery is outside the local fixture. Check in-app news and the local
  queue without representing that as device push delivery.
