import { recipeScope } from '@/lib/recipeQueryScope';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(async () => undefined), remove: vi.fn(async () => undefined),
  dispatch: vi.fn(), alert: vi.fn(), guard: null as any, state: null as any, heard: new Set<() => void>() }));
vi.mock('react-native', () => ({ Alert: { alert: mocks.alert }, AppState: { addEventListener: (_: string, callback: any) => { mocks.state = callback; return { remove: vi.fn() }; } } }));
vi.mock('expo-router', () => ({ useNavigation: () => ({ dispatch: mocks.dispatch }) }));
vi.mock('expo-router/react-navigation', () => ({ usePreventRemove: (enabled: boolean, callback: any) => { mocks.guard = enabled ? callback : null; } }));
vi.mock('@/lib/privateRecipeDrafts', () => ({ privateRecipeDrafts: { assert: () => {}, subscribe: (listener: () => void) => { mocks.heard.add(listener); return () => { mocks.heard.delete(listener); }; }, lease: (owner: string) => ({ owner, epoch: 0, scope: recipeScope() }), read: mocks.read, write: mocks.write, remove: mocks.remove } }));
import { usePrivateRecipeDraft } from './usePrivateRecipeDraft';
let current: ReturnType<typeof usePrivateRecipeDraft<{ title: string }>>;
const restore = vi.fn();
function Harness({ title }: { title: string }) { current = usePrivateRecipeDraft('stable-a', 'manual', { title }, !!title, restore, saved => saved.title); return null; }
describe('private draft recovery and dismissal', () => {
  beforeEach(() => { vi.useFakeTimers(); mocks.read.mockReset().mockResolvedValue(null); mocks.write.mockClear(); mocks.remove.mockClear(); mocks.dispatch.mockClear(); mocks.alert.mockClear(); restore.mockClear(); });
  it('requires Resume/Discard before overwriting prior work and restores it explicitly', async () => {
    mocks.read.mockResolvedValue({ title: 'Family recipe' });
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="New recipe" />));
      await act(async () => vi.advanceTimersByTime(500));
      expect(mocks.write).not.toHaveBeenCalled();
      await act(async () => current.resume());
      // What's on the page isn't replaced without saying so.
      expect(restore).not.toHaveBeenCalled();
      expect(mocks.alert.mock.calls.at(-1)![0]).toBe('Replace what you’ve written?');
      await act(async () => mocks.alert.mock.calls.at(-1)![2].find((item: any) => item.text === 'Resume draft').onPress());
      expect(restore).toHaveBeenCalledWith({ title: 'Family recipe' });
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it.each([['Keep the new one', 1], ['Keep the older one', 0]] as const)('asks which to keep when an older draft is still saved: %s', async (choice, writes) => {
    mocks.read.mockResolvedValue({ title: 'Family recipe' });
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="New recipe" />));
      await act(async () => mocks.guard({ data: { action: { type: 'GO_BACK' } } }));
      const [title, message, buttons] = mocks.alert.mock.calls.at(-1)!;
      expect(title).toBe('Which draft do you want to keep?');
      expect(message).toContain('“Family recipe”');
      expect(message).toContain('The other is deleted.');
      await act(async () => buttons.find((item: any) => item.text === choice).onPress());
      expect(mocks.write).toHaveBeenCalledTimes(writes);
      if (writes) expect(mocks.write).toHaveBeenCalledWith(expect.anything(), 'manual', { title: 'New recipe' });
      expect(mocks.remove).not.toHaveBeenCalled();
      expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('never offers back its own draft when leaving the app saves twice at once', async () => {
    let saved: unknown = null;
    // As the real store does: one write at a time, telling every screen after each.
    let queue = Promise.resolve();
    mocks.write.mockImplementation(((_lease: unknown, _kind: unknown, value: unknown) => {
      queue = queue.then(async () => { await Promise.resolve(); saved = value; mocks.heard.forEach(listener => listener()); });
      return queue;
    }) as any);
    mocks.read.mockImplementation(async () => saved);
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="Rice" />));
      await act(async () => { mocks.state('inactive'); mocks.state('background'); });
      expect(mocks.write).toHaveBeenCalledTimes(2);
      await act(async () => mocks.heard.forEach(listener => listener()));
      expect(current.available).toBeNull();
      // Still saving what's typed next.
      await act(async () => renderer.render(<Harness title="Red rice" />));
      await act(async () => vi.advanceTimersByTime(300));
      expect(saved).toEqual({ title: 'Red rice' });
    } finally { mocks.write.mockImplementation(async () => undefined); await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('still knows its own draft when clearing it away fails, so Discard takes that one', async () => {
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="Rice" />));
      await act(async () => vi.advanceTimersByTime(300));
      expect(mocks.write).toHaveBeenCalledWith(expect.anything(), 'manual', { title: 'Rice' });
      mocks.remove.mockRejectedValueOnce(new Error('Storage is busy.'));
      await act(async () => renderer.render(<Harness title="" />));
      expect(current.error).toBe('Storage is busy.');
      await act(async () => current.discard());
      expect(mocks.remove).toHaveBeenLastCalledWith(expect.anything(), 'manual', { title: 'Rice' });
      expect(current.error).toBeNull();
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('keeps the same offer when another draft is saved, so a page with two never saves in a circle', async () => {
    // Every read makes the draft anew, as storage does.
    mocks.read.mockImplementation(async () => ({ title: 'Family recipe' }));
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="" />));
      const offered = current.available;
      expect(offered).toEqual({ title: 'Family recipe' });
      await act(async () => mocks.heard.forEach(listener => listener()));
      expect(current.available).toBe(offered);
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('shows an older draft that never had a title', async () => {
    mocks.read.mockResolvedValue({ steps: [] });
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="" />));
      expect([current.available, current.name]).toEqual([{ steps: [] }, '']);
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('says so when a draft can’t be deleted, and keeps offering it', async () => {
    mocks.read.mockResolvedValue({ title: 'Family recipe' });
    mocks.remove.mockRejectedValueOnce(new Error('Account changed. Reopen this draft.'));
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="" />));
      await act(async () => current.discard());
      expect([current.error, current.name]).toEqual(['Account changed. Reopen this draft.', 'Family recipe']);
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('leaves an older draft alone when the recipe on the page is saved', async () => {
    mocks.read.mockResolvedValue({ title: 'Family recipe' });
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="New recipe" />));
      await act(async () => { void current.finish(); });
      expect(mocks.remove).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('stays, and says why, when a draft can’t be saved', async () => {
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="Rice" />));
      mocks.write.mockRejectedValueOnce(new Error('This draft is too large to save on this device.'));
      await act(async () => mocks.guard({ data: { action: { type: 'GO_BACK' } } }));
      await act(async () => mocks.alert.mock.calls.at(-1)![2].find((item: any) => item.text === 'Keep draft and leave').onPress());
      expect(mocks.alert.mock.calls.at(-1)).toEqual(['You’re still here', 'This draft is too large to save on this device.']);
      expect(mocks.dispatch).not.toHaveBeenCalled();
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('leaves as soon as Delete draft is chosen, with the draft gone', async () => {
    const renderer = createRoot();
    mocks.dispatch.mockClear(); mocks.remove.mockClear();
    try {
      await act(async () => renderer.render(<Harness title="Rice" />));
      await act(async () => mocks.guard({ data: { action: { type: 'GO_BACK' } } }));
      const discard = mocks.alert.mock.calls.at(-1)![2].find((item: any) => item.text === 'Delete draft');
      await act(async () => discard.onPress());
      expect(mocks.remove).toHaveBeenCalledOnce();
      expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
  it('flushes on background and guarded leave, then clears on confirmed completion', async () => {
    const renderer = createRoot();
    try {
      await act(async () => renderer.render(<Harness title="Rice" />));
      await act(async () => mocks.state('background'));
      expect(mocks.write).toHaveBeenCalledWith({ owner: 'stable-a', epoch: 0, scope: recipeScope() }, 'manual', { title: 'Rice' });
      await act(async () => mocks.guard({ data: { action: { type: 'GO_BACK' } } }));
      expect(mocks.dispatch).not.toHaveBeenCalled();
      const keep = mocks.alert.mock.calls.at(-1)![2].find((item: any) => item.text === 'Keep draft and leave');
      await act(async () => keep.onPress());
      await act(async () => vi.advanceTimersByTime(0));
      expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });
      await act(async () => current.finish());
      expect(mocks.remove).toHaveBeenCalledWith({ owner: 'stable-a', epoch: 0, scope: recipeScope() }, 'manual', { title: 'Rice' });
    } finally { await act(async () => renderer.unmount()); vi.useRealTimers(); }
  });
});
