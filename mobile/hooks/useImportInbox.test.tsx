import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  owner: 'owner-a', data: null as string | null, start: vi.fn(), reset: vi.fn(), recover: vi.fn(),
  disclosure: vi.fn(async () => ({ requires_acceptance: false })),
  extraction: { isReady: true, isExtracting: true, isComplete: false, isFailed: false, canRetryStart: false, jobId: 'job-a' as string | null, recipeId: null as string | null, requestKey: null as string | null },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => mocks.data, setItem: async (_key: string, value: string) => { mocks.data = value; } } }));
vi.mock('@clerk/expo', () => ({ useAuth: () => ({ isSignedIn: true }) }));
vi.mock('@/hooks/useRecipes', () => ({ useCurrentUserIdentity: () => ({ data: { id: mocks.owner } }) }));
vi.mock('@/lib/api', () => ({ api: { getPublishingDisclosure: mocks.disclosure } }));
vi.mock('@/contexts/ExtractionContext', () => ({ useAsyncExtraction: () => ({ ...mocks.extraction, startExtraction: mocks.start, reset: mocks.reset, recoverImport: mocks.recover }) }));
import { importInbox } from '@/lib/importInbox';
import { useImportInboxProcessor } from './useImportInbox';
function Harness() { useImportInboxProcessor(); return null; }
let renderer: ReactTestRenderer | undefined;
beforeEach(async () => {
  vi.clearAllMocks(); mocks.owner = 'owner-a';
  mocks.extraction = { isReady: true, isExtracting: true, isComplete: false, isFailed: false, canRetryStart: false, jobId: 'job-a', recipeId: null, requestKey: null };
  await importInbox.hydrate();
  for (const entry of importInbox.snapshot()) await importInbox.remove(entry.id);
  mocks.reset.mockResolvedValue(undefined); mocks.start.mockResolvedValue({ jobId: 'job-b' });
  mocks.recover.mockResolvedValue(undefined); mocks.disclosure.mockResolvedValue({ requires_acceptance: false });
});
afterEach(async () => { if (renderer) await act(async () => renderer!.unmount()); renderer = undefined; });
describe('import intake coordinator', () => {
  it('repairs a persisted submission before processing a ready sibling, without submitting it again', async () => {
    await importInbox.add({ id: 'crashed', ownerId: 'owner-a', createdAt: 1, state: 'submitting',
      submissionClaimed: true, capture: { kind: 'url', url: 'https://example.com/crashed' } });
    await importInbox.add({ id: 'next', ownerId: 'owner-a', createdAt: 2, state: 'ready',
      capture: { kind: 'url', url: 'https://example.com/next' } });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.recover).toHaveBeenCalledExactlyOnceWith(importInbox.snapshot()[0]);
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.reset).not.toHaveBeenCalled();
    await importInbox.removeWaiting('crashed', 'owner-a');
    expect(importInbox.snapshot()[0].id).toBe('crashed');
  });

  it.each(['submitting', 'error'] as const)('reconciles a confirmed terminal receipt for a claimed %s entry', async (state) => {
    await importInbox.add({ id: 'failed', ownerId: 'owner-a', createdAt: 1, state,
      submissionClaimed: true, capture: { kind: 'url', url: 'https://example.com/failed' } });
    mocks.extraction = { ...mocks.extraction, isExtracting: false, isFailed: true,
      requestKey: 'share:failed', jobId: 'terminal-job' };
    await act(async () => { renderer = create(<Harness />); });
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'accepted', jobId: 'terminal-job' });
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('reconciles multiple claimed entries in order, independently of their URL', async () => {
    for (const id of ['a', 'b']) await importInbox.add({ id, ownerId: 'owner-a', createdAt: 1,
      state: 'error', submissionClaimed: true, capture: { kind: 'url', url: 'https://example.com/same' } });
    await importInbox.add({ id: 'foreign', ownerId: 'owner-b', createdAt: 1,
      state: 'submitting', submissionClaimed: true, capture: { kind: 'url', url: 'https://example.com/same' } });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    mocks.recover.mockImplementation(async (entry) => {
      mocks.extraction.jobId = null;
      mocks.extraction.canRetryStart = true; mocks.extraction.requestKey = `share:${entry.id}`;
    });
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.recover.mock.calls.map(([entry]) => entry.id)).toEqual(['a']);
    mocks.extraction.canRetryStart = false; mocks.extraction.jobId = 'job-a'; mocks.extraction.isFailed = true;
    await act(async () => renderer!.update(<Harness />));
    expect(mocks.recover.mock.calls.map(([entry]) => entry.id)).toEqual(['a', 'b']);
    expect(importInbox.snapshot()).toMatchObject([{ id: 'a', state: 'accepted', jobId: 'job-a' },
      { id: 'b', state: 'error' }, { id: 'foreign', state: 'submitting' }]);
    mocks.extraction.canRetryStart = false; mocks.extraction.jobId = 'job-b';
    await act(async () => renderer!.update(<Harness />));
    expect(importInbox.snapshot()[1]).toMatchObject({ id: 'b', state: 'accepted', jobId: 'job-b' });
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('keeps a legacy submitting claim protected when receipt persistence fails', async () => {
    await importInbox.add({ id: 'legacy', ownerId: 'owner-a', createdAt: 1, state: 'submitting',
      capture: { kind: 'url', url: 'https://example.com/legacy' } });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    mocks.recover.mockRejectedValueOnce(new Error('Storage unavailable'));
    await act(async () => { renderer = create(<Harness />); });
    await act(async () => importInbox.removeWaiting('legacy', 'owner-a'));
    expect(importInbox.snapshot()[0]).toMatchObject({ id: 'legacy', state: 'error', submissionClaimed: true,
      error: 'Storage unavailable' });
    expect(mocks.recover).toHaveBeenCalledOnce();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it.each(['disclosure', 'reset'] as const)('does not submit a capture removed during %s', async (boundary) => {
    let finish!: () => void;
    const barrier = new Promise<void>((resolve) => { finish = resolve; });
    if (boundary === 'disclosure') mocks.disclosure.mockImplementationOnce(async () => { await barrier; return { requires_acceptance: false }; });
    else mocks.reset.mockImplementationOnce(() => barrier);
    await importInbox.add({ id: 'removed', ownerId: 'owner-a', createdAt: 1, state: 'ready',
      capture: { kind: 'url', url: 'https://example.com/same' }, request: { url: 'https://example.com/same', is_public: boundary === 'disclosure' } });
    mocks.extraction.isExtracting = false;
    await act(async () => { renderer = create(<Harness />); });
    await act(async () => {
      await importInbox.removeWaiting('removed', 'owner-a');
      await importInbox.add({ id: 'next', ownerId: 'owner-a', createdAt: 2, state: 'ready',
        capture: { kind: 'url', url: 'https://example.com/next' } });
    });
    await act(async () => finish());
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
      { url: 'https://example.com/next', location: 'Guam', notes: '', is_public: false }, 'share:next');
    expect(importInbox.snapshot()).toMatchObject([{ id: 'next', state: 'accepted' }]);
  });

  it('keeps the public capture with its original owner when accounts switch', async () => {
    mocks.disclosure.mockResolvedValue({ requires_acceptance: true });
    await importInbox.add({ id: 'a', ownerId: 'owner-a', createdAt: 1, state: 'ready',
      capture: { kind: 'url', url: 'https://example.com/a' }, request: { url: 'https://example.com/a', is_public: true } });
    mocks.extraction.isExtracting = false;
    await act(async () => { renderer = create(<Harness />); });
    mocks.owner = 'owner-b';
    await act(async () => renderer!.update(<Harness />));
    expect(mocks.start).not.toHaveBeenCalled();
    expect(importInbox.snapshot()).toMatchObject([{ id: 'a', ownerId: 'owner-a', state: 'waiting' }]);
  });

  it('keeps B queued while A runs, then submits B once with its stable capture key', async () => {
    await importInbox.add({ id: 'b', ownerId: 'owner-a', createdAt: 1, state: 'ready', capture: { kind: 'url', url: 'https://example.com/b' } });
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).not.toHaveBeenCalled();
    mocks.extraction.isExtracting = false; mocks.extraction.isComplete = true;
    await act(async () => renderer!.update(<Harness />));
    expect(mocks.reset).toHaveBeenCalledOnce();
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith({ url: 'https://example.com/b', location: 'Guam', notes: '', is_public: false }, 'share:b');
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'accepted', jobId: 'job-b' });
    await act(async () => renderer!.update(<Harness />));
    expect(mocks.start).toHaveBeenCalledOnce();
  });
  it('waits for visible publishing acceptance before starting a public captured link', async () => {
    mocks.disclosure.mockResolvedValueOnce({ requires_acceptance: true });
    await importInbox.add({ id: 'public', ownerId: 'owner-a', createdAt: 1, state: 'ready', capture: { kind: 'url', url: 'https://example.com/public' }, request: { url: 'https://example.com/public', is_public: true } });
    mocks.extraction.isExtracting = false;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.reset).not.toHaveBeenCalled();
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'waiting', request: { is_public: true } });
  });
  it('starts a public share without asking once the publishing agreement is accepted', async () => {
    const request = { url: 'https://example.com/public', location: 'Guam', notes: '', is_public: true };
    await importInbox.add({ id: 'public', ownerId: 'owner-a', createdAt: 1, state: 'ready', capture: { kind: 'url', url: request.url }, request });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.disclosure).toHaveBeenCalledOnce();
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith(request, 'share:public');
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'accepted', jobId: 'job-b' });
  });
  it('parks a card share saved offline before the agreement instead of submitting it into a 409', async () => {
    mocks.disclosure.mockResolvedValueOnce({ requires_acceptance: true });
    await importInbox.add({ id: 'card', ownerId: 'owner-a', createdAt: 1, state: 'ready', preferences: { isPublic: true, location: 'Guam' },
      capture: { kind: 'url', url: 'https://example.com/card' }, request: { url: 'https://example.com/card', location: 'Guam', notes: '', is_public: true } });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'waiting', request: { is_public: true } });
  });
  it('parks a public share for the agreement when acceptance cannot be checked', async () => {
    mocks.disclosure.mockRejectedValueOnce(new Error('Offline'));
    await importInbox.add({ id: 'public', ownerId: 'owner-a', createdAt: 1, state: 'ready', capture: { kind: 'url', url: 'https://example.com/public' }, request: { url: 'https://example.com/public', is_public: true } });
    mocks.extraction.isExtracting = false;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(importInbox.snapshot()).toMatchObject([{ id: 'public', state: 'waiting', request: { is_public: true } }]);
  });
  it('does not auto-submit unassigned or another account captures', async () => {
    await importInbox.add({ id: 'signed-out', ownerId: null, createdAt: 1, state: 'waiting', capture: { kind: 'url', url: 'https://example.com/b' } });
    await importInbox.add({ id: 'old-account', ownerId: 'owner-old', createdAt: 1, state: 'ready', capture: { kind: 'url', url: 'https://example.com/c' } });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it('pauses queued B while A has an uncertain start that needs reconnecting', async () => {
    await importInbox.add({ id: 'b', ownerId: 'owner-a', createdAt: 1, state: 'ready', capture: { kind: 'url', url: 'https://example.com/b' } });
    mocks.extraction.isExtracting = false; mocks.extraction.canRetryStart = true;
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).not.toHaveBeenCalled(); expect(mocks.reset).not.toHaveBeenCalled();
  });
  it('preserves an uncertain submission and reconciles a successful reconnect', async () => {
    const request = { url: 'https://example.com/b', notes: '2 cups rice\nSimmer 20 minutes.', location: 'Hawaii', is_public: false };
    await importInbox.add({ id: 'b', ownerId: 'owner-a', createdAt: 1, state: 'ready',
      capture: { kind: 'url', url: request.url, notes: request.notes }, request });
    mocks.extraction.isExtracting = false; mocks.extraction.jobId = null;
    mocks.start.mockRejectedValueOnce(new Error('Connection dropped'));
    await act(async () => { renderer = create(<Harness />); });
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith(request, 'share:b');
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'error', capture: { url: 'https://example.com/b', notes: request.notes }, request });
    mocks.extraction.requestKey = 'share:b'; mocks.extraction.isExtracting = true; mocks.extraction.jobId = 'job-b';
    await act(async () => renderer!.update(<Harness />));
    expect(importInbox.snapshot()[0]).toMatchObject({ state: 'accepted', jobId: 'job-b' });
    expect(mocks.start).toHaveBeenCalledOnce();
  });
});
