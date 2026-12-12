import { beforeEach, expect, it, vi } from 'vitest';

// The real API client and verified-owner store; only the network, storage and native modules are stand-ins.
const state = vi.hoisted(() => ({
  values: new Map<string, string>(),
  secure: new Map<string, string>(),
  status: 410,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => state.values.get(key) ?? null,
  setItem: async (key: string, value: string) => { state.values.set(key, value); },
  getAllKeys: async () => [...state.values.keys()],
  multiRemove: async (keys: string[]) => keys.forEach((key) => state.values.delete(key)),
} }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: vi.fn(async (key: string) => state.secure.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => { state.secure.set(key, value); }),
  deleteItemAsync: vi.fn(async (key: string) => { state.secure.delete(key); }),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('./apiConfig', () => ({ API_BASE_URL: 'https://api.example.test' }));
vi.mock('./sentry', () => ({ addBreadcrumb: vi.fn(), captureError: vi.fn(), captureMessage: vi.fn() }));
vi.mock('axios', () => ({ default: { create: () => ({
  interceptors: { request: { use: () => undefined }, response: { use: () => undefined } },
  get: async () => { throw Object.assign(new Error('Refused'), { response: { status: state.status } }); },
}) } }));

import { api } from './api';
import { offlineRecipes } from './offlineRecipes';
import {
  clearVerifiedAccountOwner,
  getVerifiedAccountOwner,
  hasVerifiedAccountOwner,
  rememberVerifiedAccountOwner,
} from './accountOnboarding';

const VERIFIED = 'hafa.account-access.verified-owner.v1';

beforeEach(async () => {
  await clearVerifiedAccountOwner();
  await offlineRecipes.clear();
  api.setAuthContext(async () => 'token', 'subject');
  await offlineRecipes.bindSubject('subject');
  await offlineRecipes.verify('subject', 'owner-a');
  await rememberVerifiedAccountOwner('sess', 'subject');
});

it.each([401, 403, 409, 410])('a /me/identity %i ends offline access before the recipe owner is cleared', async (status) => {
  state.status = status;
  await expect(hasVerifiedAccountOwner('sess', 'subject')).resolves.toBe(true);
  let verifiedAtRetire: string | null | undefined;
  // The recipe clear re-checks the account; offline access must already be gone when it does.
  const stop = offlineRecipes.onRetire(() => { verifiedAtRetire = getVerifiedAccountOwner?.(); });
  await expect(api.getCurrentUserIdentity()).rejects.toThrow('Refused');
  stop();

  expect(state.secure.has(VERIFIED)).toBe(false);
  await expect(hasVerifiedAccountOwner('sess', 'subject')).resolves.toBe(false);
  expect(verifiedAtRetire).toBeNull();
});

it('keeps offline access for a plain network failure', async () => {
  state.status = 503;
  await expect(api.getCurrentUserIdentity()).rejects.toThrow('Refused');
  await expect(hasVerifiedAccountOwner('sess', 'subject')).resolves.toBe(true);
});
