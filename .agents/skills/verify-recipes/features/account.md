# Development account and library

An existing development fixture signs in to a clean Recipes database.

## Sub-features

- `sign-in` authenticates with an existing dev Clerk fixture and opens Library.
- Sign-out returns a reserved simulator to the signed-out screen.

## How to get to it (user POV)

From the signed-out screen or account button, choose **Sign in**. After signing
in, open **Library** to check the local account. Use **Settings → Sign out** to
leave an earlier synthetic session only if it belongs to this run or its owner
has approved signing out.

## Driving it with agent-device

Preconditions: Doctor passed. Read the full address of an existing
`+clerk_test` fixture from the operator's local private QA notes. Search for
the fixture alias and the `+clerk_test@` suffix together, and save the address
directly to a shell variable or a private run scratch file with permissions
`0600`.

The development Clerk Backend API is an alternative only when the main
checkout's local API dotenv file contains a real development
`CLERK_DEVELOPMENT_SECRET_KEY`. Use it as the bearer token for
`GET /v1/users?query=clerk_test&limit=50` and keep any returned fixture
subject in private scratch for the ownership check. Keep keys, addresses,
and IDs out of the worktree, logs, evidence, and PR. Never create or delete
a Clerk user.

A fresh QA database gives the fixture a local library. Use distinct accounts
for cross-user cases. The Clerk test email code is `424242`.

Recipes normally starts email sign-in with a password. For an email-code-only
fixture, save the original `mobile/app/(auth)/sign-in.tsx` in the private run
directory and make a temporary, uncommitted change in the QA worktree:

1. Before starting Metro, export `EXPO_PUBLIC_RECIPES_VERIFY_EMAILS` from the
   run's private `metro.env` as a comma-separated list of the permitted
   fixture addresses. Keep the actual addresses out of the worktree. In the
   sign-in component require all of the following for the branch:
   `API_BASE_URL` points to `http://127.0.0.1:<port>`, `CLERK_ENVIRONMENT` is
   `development`, the publishable key starts with `pk_test_`, and the trimmed
   lowercase email is on that allowlist.
2. Allow an empty password in that branch, including the **Sign In** button's
   disabled check. Before the regular password call, start the code challenge
   with the existing legacy Clerk hook and verification state:

   ```ts
   const attempt = await signIn.create({ identifier: email.trim() });
   const factor = attempt.supportedFirstFactors?.find(item => item.strategy === 'email_code');
   if (factor?.strategy !== 'email_code') throw Error('QA fixture needs an email-code factor.');
   await attempt.prepareFirstFactor({ strategy: 'email_code', emailAddressId: factor.emailAddressId });
   const selected = {
     strategy: 'email_code' as const,
     emailAddressId: factor.emailAddressId,
     safeIdentifier: factor.safeIdentifier,
   };
   setVerification({ factors: [selected], selected, prepared: true });
   ```
3. For that branch, have **Verify and sign in** call
   `signIn.attemptFirstFactor({ strategy: 'email_code', code: verificationCode.trim() })`
   in place of `attemptSecondFactor`. Keep the existing `complete` and session
   ID checks, `setActive`, and post-sign-in navigation. If supporting resend,
   use `prepareFirstFactor` again for that branch.
4. Find the editable **Email** field's ref in a fresh snapshot and fill it
   via `fill <ref> --text-stdin` using the private fixture address as input.
   Filter any verification-screen snapshots before printing them so the
   address, masked destination, and code stay private. Press
   **Sign In**, enter the test code
   into **Verification code**, and press **Verify and sign in**. Confirm
   Library opens and the local API recognizes the fixture. In the run DB,
   match `clerk_identities` on both the development issuer from `api.env` and
   the signed-in fixture's privately saved `clerk_user_id`. Require one
   match and record only the count. Capture proof after authentication
   completes.
5. Restore the original sign-in file after fixture authentication on both
   runtimes or during Cleanup after failure. Remove the private allowlist and
   stop Metro before discarding its scratch directory. Commit only the skill.

When using local QA notes for a single-fixture run, verify that the run
database has zero identities for the development issuer before signing in.
Sign in only with the selected fixture. After Library opens, save
`clerk_user_id` from the sole newly created identity for that issuer directly
to private scratch. Use the saved subject for both the identity count and the
recipe ownership check. For runs with multiple fixtures, capture each
subject privately during fixture setup before running its checks.

With the run database environment still active, export `FIXTURE_ISSUER`
and `FIXTURE_CLERK_USER_ID` privately and check the match:

```bash
: "${FIXTURE_ISSUER:?set the issuer from the run API environment}"
: "${FIXTURE_CLERK_USER_ID:?set the privately saved fixture subject}"
psql -XwAt -v ON_ERROR_STOP=1 <<'SQL'
\getenv issuer FIXTURE_ISSUER
\getenv subject FIXTURE_CLERK_USER_ID
SELECT count(*) FROM clerk_identities
WHERE issuer = :'issuer' AND clerk_user_id = :'subject';
SQL
```

## Gotchas

- The native bundle must load the run's Metro URL for the branch to be active.
  If **Sign In** still requires a password, check the local configuration and
  the exact fixture allowlist.
- On a small screen use the email field's **Next** and the password field's
  **Go** keyboard actions to submit the allowlisted fixture with its password
  left blank.
- Never reset an unowned simulator's Keychain or overwrite its existing app
  session. Use a different reserved device when prior sign-out is uncertain.
- Never capture sign-in screens or private fixture details in screenshots,
  recordings, SQL output, or PRs.
