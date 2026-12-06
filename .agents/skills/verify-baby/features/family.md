# Account, expecting setup, and birth

A parent opens a fresh Baby space, adds an expecting or newborn profile, and can
tell selected members of a shared family when the baby arrives.

## Sub-features

- `account` reuses a synthetic dev Clerk login and opens a fresh local Baby space.
- `expecting` sets a future due date on a synthetic child.
- `birth` records the arrival and shows the newborn quick log.
- `family` links a second parent and scopes family news to selected members.

## How to get to it (user POV)

- From the signed-out screen choose **Sign in**.
- From Today choose **I’m expecting** or **Baby’s here**. **Settings → Add a
  baby profile** also opens setup.
- From an expecting Today choose **Baby’s here?** to enter the birth details.
- **Settings → Family** opens invitations and lets another parent join.

## Driving it with agent-device

Preconditions: Doctor passed. The development Clerk instance is at its 100-user
cap. Reuse the four existing `+clerk_test` fixture accounts. Their addresses
live in the private file `~/.local/state/verify/baby/fixtures.env`, never in
this repo. It defines `BABY_QA_PARENT_A`, `BABY_QA_PARENT_B`, `BABY_QA_SPARE_1`
and `BABY_QA_SPARE_2`; source it (`set -a; . ~/.local/state/verify/baby/fixtures.env; set +a`)
and keep the values out of evidence and the transcript. Clerk's test email
code for `+clerk_test` addresses is `424242`. The local API env must set
`BABY_INVITES_ENABLED=true` (the Launch snippet in `SKILL.md` writes it), or
Family invites fail.
A fresh QA database gives each an empty Baby space. Use different fixtures for
each parent and an uninvited fixture for the news isolation check. Leave Clerk
accounts and passwords intact.

- **Authenticate.** Baby's ordinary sign-in form expects a password. In the
  QA worktree, temporarily add an email-code branch to
  `baby-mobile/app/sign-in.tsx` for sign-in with the four fixture addresses
  only. Require a loopback API, `configuration.clerkEnvironment === "development"`,
  and a `pk_test_` key. For that branch, allow an empty password, and when
  pressing **Sign in**, start the challenge through the existing Clerk hook:

  ```ts
  const attempt = await signIn.create({ identifier: email.trim() });
  const factor = attempt.supportedFirstFactors?.find((item) => item.strategy === "email_code");
  if (factor?.strategy !== "email_code") throw Error("QA fixture needs an email-code factor.");
  await attempt.prepareFirstFactor({ strategy: "email_code", emailAddressId: factor.emailAddressId });
  setVerification("email_code");
  ```

  In that fixture branch, handle **Verify and continue** before the normal
  second-factor handler. Call `signIn.attemptFirstFactor({ strategy:
  "email_code", code: code.trim() })` and activate its session with
  `setActive({ session: result.createdSessionId })` only when it returns
  `complete` and a session ID. Fill the fixture email in the app and use the
  test email code. Confirm Today and a new active local membership. Restore
  the sign-in file once the fixtures authenticate. Commit only the
  verification skill.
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
  receives no news. When a third fixture can join the family, join it before
  the birth, leave it unselected as a recipient, and confirm it gets no news
  either, so the check covers selection within the family. Record whether in-app news was visible and whether local
  delivery was queued.

## Gotchas

- If a reserved simulator opens into an old synthetic session, use **Settings
  → Sign out** on that simulator before signing in with the run's fixture.
  If sign-out fails, reset the Keychain only on a reserved synthetic-data
  simulator this run booted, using `xcrun simctl keychain "$UDID" reset`.
  Confirm the signed-out screen and an empty local Baby space before starting
  the proof. Keep verification screens and invite codes out of evidence.
- Push delivery is outside the local fixture. Check in-app news and the local
  queue without representing that as device push delivery.
