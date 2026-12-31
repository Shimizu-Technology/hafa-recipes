import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const m = vi.hoisted(() => ({ userId: 'a' as string | null, net: {} as Record<string, unknown>, version: 0, ids: vi.fn(), listeners: new Set<() => void>() }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ userId: m.userId }) }));
vi.mock('@react-native-community/netinfo', () => ({ useNetInfo: () => m.net }));
vi.mock('@/hooks/useOfflineLease', () => ({ useOfflineLease: (id: string | null) => (id ? { owner: id, generation: '1', epoch: 1 } : null) }));
vi.mock('@/lib/offlineRecipes', () => ({ offlineRecipes: { ids: m.ids, version: () => m.version, subscribe: (f: () => void) => { m.listeners.add(f); return () => m.listeners.delete(f); } } }));
import { useLibraryOffline } from './useLibraryOffline';

let seen: ReturnType<typeof useLibraryOffline>[] = [];
const last = () => ({ ...seen.at(-1)!, ids: [...seen.at(-1)!.ids] });
function Probe({ active }: { active: boolean }) { seen.push(useLibraryOffline(active)); return null; }
const mount = async (active = true) => { const root = createRoot(); const render = (next = active) => act(async () => root.render(<Probe active={next} />)); await render(); return { render, unmount: () => act(async () => root.unmount()) }; };
beforeEach(() => { seen = []; m.userId = 'a'; m.net = { isConnected: true, isInternetReachable: true }; m.version = 0; m.ids.mockReset().mockResolvedValue(['one']); });

it.each([
  [{ isConnected: null, isInternetReachable: null }, false],
  [{ isConnected: true, isInternetReachable: null }, false],
  [{ isConnected: true, isInternetReachable: true }, false],
  [{ isConnected: true, isInternetReachable: false }, true],
  [{ isConnected: false, isInternetReachable: false }, true],
])('reads the connection the way the recipe page does (%j)', async (net, disconnected) => {
  m.net = net;
  const probe = await mount();
  expect(last()).toEqual({ ids: ['one'], failed: false, disconnected });
  await probe.unmount();
});

it('reads the copies again when they change or Library returns, not while another screen is open', async () => {
  const probe = await mount();
  expect(m.ids).toHaveBeenCalledTimes(1);
  await probe.render(false);
  m.ids.mockResolvedValue(['one', 'two']); m.version = 1;
  await act(async () => m.listeners.forEach(f => f()));
  expect(m.ids).toHaveBeenCalledTimes(1);
  expect(last().ids).toEqual(['one']);
  await probe.render(true);
  expect(last().ids).toEqual(['one', 'two']);
  await probe.unmount();
});

it('never shows one account the copies of another, and says when they cannot be read', async () => {
  const probe = await mount();
  expect(last().ids).toEqual(['one']);
  let finish: (ids: string[]) => void = () => undefined;
  m.ids.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  m.userId = 'b';
  await probe.render();
  expect(last().ids).toEqual([]);
  await act(async () => finish(['two']));
  expect(last().ids).toEqual(['two']);
  m.ids.mockRejectedValue(new Error('disk')); m.version = 1;
  await act(async () => m.listeners.forEach(f => f()));
  expect(last()).toMatchObject({ ids: [], failed: true });
  m.userId = null;
  await probe.render();
  expect(last()).toMatchObject({ ids: [], failed: false });
  await probe.unmount();
});
