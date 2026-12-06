import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(), getDefaults: vi.fn(), updateDefaults: vi.fn(),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => mocks.storage.get(key) ?? null,
  setItem: async (key: string, value: string) => { mocks.storage.set(key, value); },
} }));
vi.mock('@/lib/api', () => ({ api: { getRecipeDefaults: mocks.getDefaults, updateRecipeDefaults: mocks.updateDefaults } }));
import { useRecipeDefaults, useSyncRecipeDefaults } from './useRecipeDefaults';
import { useImportPreferences } from './useImportPreferences';

const owner = 'owner-a';
const deviceKey = `hafa_import_preferences_v1:${owner}`;
let preferences!: ReturnType<typeof useImportPreferences>;
function Harness({ ownerId }: { ownerId: string | null }) {
  useSyncRecipeDefaults(ownerId);
  preferences = useImportPreferences(ownerId);
  return null;
}
let renderer: ReactTestRenderer | undefined;
let client: QueryClient;
// Each test uses its own owner so the shared on-device preference store starts fresh.
let counter = 0;
const render = async (ownerId: string) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Harness ownerId={ownerId} /></QueryClientProvider>); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const nextOwner = (device?: { isPublic?: boolean; location: string }) => {
  const id = `${owner}-${counter += 1}`;
  if (device) mocks.storage.set(deviceKey.replace(owner, id), JSON.stringify(device));
  return id;
};

beforeEach(() => {
  vi.clearAllMocks(); mocks.storage.clear();
  mocks.updateDefaults.mockImplementation(async (visibility: string) => ({ default_visibility: visibility, chosen: true }));
});
afterEach(async () => { if (renderer) await act(async () => renderer!.unmount()); renderer = undefined; });

describe('the account default on this phone', () => {
  it('never starts Public while signed out or still loading', async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    await act(async () => { renderer = create(<QueryClientProvider client={client}><Harness ownerId={null} /></QueryClientProvider>); });
    expect(preferences.isPublic).toBe(false);
    await act(async () => renderer!.unmount()); renderer = undefined;
    mocks.getDefaults.mockReturnValue(new Promise(() => undefined));
    await render(nextOwner());
    expect(preferences).toMatchObject({ ready: false, isPublic: false });
  });

  it('starts public for someone who never chose, and moves nothing', async () => {
    mocks.getDefaults.mockResolvedValue({ default_visibility: 'public', chosen: false });
    await render(nextOwner());
    expect(preferences).toMatchObject({ ready: true, isPublic: true });
    expect(mocks.updateDefaults).not.toHaveBeenCalled();
  });

  it('moves an explicit Private from this phone to an unset account, once, without overwriting', async () => {
    mocks.getDefaults.mockResolvedValue({ default_visibility: 'public', chosen: false });
    await render(nextOwner({ isPublic: false, location: 'Guam' }));
    expect(mocks.updateDefaults).toHaveBeenCalledExactlyOnceWith('private', { onlyIfUnset: true });
    expect(preferences).toMatchObject({ ready: true, isPublic: false });
  });

  it('leaves a choice made on another phone or the web alone', async () => {
    mocks.getDefaults.mockResolvedValue({ default_visibility: 'public', chosen: true });
    await render(nextOwner({ isPublic: false, location: 'Guam' }));
    expect(mocks.updateDefaults).not.toHaveBeenCalled();
    expect(preferences.isPublic).toBe(true);
  });

  it('keeps this phone\'s Private while the account is unreachable, and retries the move later', async () => {
    mocks.getDefaults.mockRejectedValue(new Error('Offline'));
    await render(nextOwner({ isPublic: false, location: 'Hawaii' }));
    expect(preferences).toMatchObject({ ready: true, isPublic: false, location: 'Hawaii' });
    expect(mocks.updateDefaults).not.toHaveBeenCalled();
  });

  it('follows the account setting after it changes', async () => {
    mocks.getDefaults.mockResolvedValue({ default_visibility: 'public', chosen: true });
    const id = nextOwner();
    await render(id);
    expect(preferences.isPublic).toBe(true);
    await act(async () => { client.setQueryData(['recipeDefaults', id], { default_visibility: 'private', chosen: true }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(preferences.isPublic).toBe(false);
  });

  it('keeps a copy of the account\'s choice so a later offline start stays private', async () => {
    mocks.getDefaults.mockResolvedValueOnce({ default_visibility: 'private', chosen: true });
    const id = nextOwner({ location: 'Guam' });
    await render(id);
    expect(JSON.parse(mocks.storage.get(deviceKey.replace(owner, id))!)).toMatchObject({ isPublic: false, hasExplicitVisibility: true });
    await act(async () => renderer!.unmount());
    mocks.getDefaults.mockRejectedValue(new Error('Offline'));
    await render(id);
    expect(preferences).toMatchObject({ ready: true, isPublic: false });
  });
});

it('writes a saved setting to the account that asked, even if the owner changes before the reply', async () => {
  mocks.getDefaults.mockResolvedValue({ default_visibility: 'public', chosen: true });
  let finish!: (value: unknown) => void;
  mocks.updateDefaults.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const first = nextOwner();
  let saveFor!: ReturnType<typeof useRecipeDefaults>['save'];
  function Saver({ ownerId }: { ownerId: string }) { saveFor = useRecipeDefaults(ownerId).save; return null; }
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => { renderer = create(<QueryClientProvider client={client}><Saver ownerId={first} /></QueryClientProvider>); });
  let pending!: Promise<unknown>;
  await act(async () => { pending = saveFor({ visibility: 'private' }); });
  const second = nextOwner();
  await act(async () => renderer!.update(<QueryClientProvider client={client}><Saver ownerId={second} /></QueryClientProvider>));
  await act(async () => { finish({ default_visibility: 'private', chosen: true }); await pending; });
  expect(client.getQueryData(['recipeDefaults', first])).toEqual({ default_visibility: 'private', chosen: true });
  expect(client.getQueryData(['recipeDefaults', second])).not.toEqual({ default_visibility: 'private', chosen: true });
});
