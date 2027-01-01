import { describe, expect, it } from 'vitest';

import { getAuthProtectionRedirect, inviteEntry, postSignInRoute } from './authProtection';

describe('authentication route protection', () => {
  it('redirects signed-out users away from every authenticated capture route', () => {
    expect(getAuthProtectionRedirect(false, 'add-recipe')).toBe('/(tabs)/discover');
    expect(getAuthProtectionRedirect(false, 'paste-recipe')).toBe('/(tabs)/discover');
  });

  it('redirects signed-in users away from authentication screens', () => {
    expect(getAuthProtectionRedirect(true, '(auth)')).toBe('/(tabs)/recipes');
  });

  it('preserves only known capture entries after sign-in', () => {
    for (const entry of ['scan', 'photos']) {
      expect(getAuthProtectionRedirect(true, '(auth)', entry)).toBe(`/?entry=${entry}`);
      expect(postSignInRoute(entry)).toBe(`/?entry=${entry}`);
    }
    for (const entry of [undefined, 'https://example.com', '../settings', ['photos']]) {
      expect(postSignInRoute(entry)).toBe('/(tabs)/recipes');
    }
  });

  it('brings a household invite back after sign-in, and nothing that only looks like one', () => {
    expect(getAuthProtectionRedirect(true, '(auth)', inviteEntry('AB12CD34EF'))).toBe('/grocery/join/AB12CD34EF');
    for (const entry of ['join-', 'join-../settings', 'join-a/b', 'join-a?x=1']) expect(postSignInRoute(entry)).toBe('/(tabs)/recipes');
  });

  it('does not redirect signed-in capture routes or unrelated guest routes', () => {
    expect(getAuthProtectionRedirect(true, 'paste-recipe')).toBeNull();
    expect(getAuthProtectionRedirect(false, 'discover')).toBeNull();
    expect(getAuthProtectionRedirect(false, 'settings')).toBeNull();
    expect(getAuthProtectionRedirect(undefined, undefined)).toBeNull();
  });
});
