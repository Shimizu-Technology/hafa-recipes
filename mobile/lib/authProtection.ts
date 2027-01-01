export type AuthProtectionRedirect = ReturnType<typeof postSignInRoute> | '/(tabs)/discover' | null;

/** Carries a household invite through sign-in, so the link doesn't have to be found and opened again. */
export const inviteEntry = (code: string) => `join-${code}`;

/** Only known capture entries and a household invite can become a post-auth destination. */
export function postSignInRoute(entry: unknown) {
  const invite = typeof entry === 'string' ? /^join-([A-Za-z0-9]{1,64})$/.exec(entry)?.[1] : undefined;
  if (invite) return `/grocery/join/${invite}` as const;
  return entry === 'scan' || entry === 'photos' ? `/?entry=${entry}` as const : '/(tabs)/recipes' as const;
}

const AUTHENTICATED_CAPTURE_ROUTES = new Set(['add-recipe', 'paste-recipe', 'edit-capture', 'ocr-review']);

/** Return the redirect required at an authentication boundary, if any. */
export function getAuthProtectionRedirect(
  isSignedIn: boolean | undefined,
  firstSegment: string | undefined,
  entry?: unknown,
): AuthProtectionRedirect {
  if (isSignedIn && firstSegment === '(auth)') return postSignInRoute(entry);
  if (!isSignedIn && firstSegment && AUTHENTICATED_CAPTURE_ROUTES.has(firstSegment)) {
    return '/(tabs)/discover';
  }
  return null;
}
