import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '@clerk/expo';
import { importInbox, importInboxRequest, visibleImportEntries } from '@/lib/importInbox';
import { useCurrentUserIdentity } from '@/hooks/useRecipes';
import { useAsyncExtraction } from '@/contexts/ExtractionContext';
import { api } from '@/lib/api';

export function useImportInbox() {
  const { isSignedIn } = useAuth();
  const identity = useCurrentUserIdentity(Boolean(isSignedIn));
  const ownerId = isSignedIn ? identity.data?.id ?? null : null;
  const entries = useSyncExternalStore(importInbox.subscribe, importInbox.snapshot);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    void importInbox.hydrate().then(() => setHydrated(true), (error: Error) => setStorageError(error.message));
  }, []);
  return { ownerId, entries: visibleImportEntries(entries, ownerId), storageError, hydrated };
}

/** One intake coordinator, independent of the screen and navigation lifecycle. */
export function useImportInboxProcessor() {
  const { ownerId, entries } = useImportInbox();
  const extraction = useAsyncExtraction();
  const submitting = useRef(false);
  const recoveryAttempts = useRef(new Set<string>());
  const [workerVersion, setWorkerVersion] = useState(0);
  const ownerRef = useRef(ownerId);
  ownerRef.current = ownerId;
  useEffect(() => {
    if (!ownerId || !extraction.requestKey) return;
    const recovered = entries.find((entry) => entry.ownerId === ownerId && (entry.submissionClaimed || entry.state === 'submitting') &&
      extraction.requestKey === `share:${entry.id}`);
    if (recovered && (extraction.jobId || extraction.recipeId)) {
      void importInbox.patch(recovered.id, { state: 'accepted', jobId: extraction.jobId ?? undefined,
        recipeId: extraction.recipeId ?? undefined, error: undefined }).catch(() => undefined);
    }
  }, [entries, ownerId, extraction.requestKey, extraction.jobId, extraction.recipeId]);
  useEffect(() => {
    if (!ownerId || !extraction.isReady || extraction.isExtracting || extraction.canRetryStart || submitting.current) return;
    const pending = entries.find((item) => item.ownerId === ownerId && (item.submissionClaimed || item.state === 'submitting'));
    if (pending) {
      // A confirmed terminal receipt is just as authoritative as a running one.
      // Let the effect above retire it before selecting another inbox entry.
      if (extraction.requestKey === `share:${pending.id}` && (extraction.jobId || extraction.recipeId)) return;
      const attempt = `${ownerId}:${pending.id}`;
      if (recoveryAttempts.current.has(attempt)) return;
      recoveryAttempts.current.add(attempt);
      submitting.current = true;
      void extraction.recoverImport(pending).catch((error: Error) => importInbox.patch(pending.id, {
        state: 'error', submissionClaimed: true, error: error.message,
      }).catch(() => undefined)).finally(() => {
        submitting.current = false;
        setWorkerVersion((version) => version + 1);
      });
      return;
    }
    const entry = entries.find((item) => item.ownerId === ownerId && item.state === 'ready' && !item.submissionClaimed &&
      item.capture.kind === 'url');
    if (!entry) return;
    submitting.current = true;
    void (async () => {
      let persistedOutcome = false;
      let claimedForSubmission = false;
      try {
        let agreed = false;
        if (entry.request?.is_public && !entry.publicConfirmed) {
          // Someone who accepted the publishing agreement isn't asked again for each share. Anyone else (or
          // anyone we can't check right now) sees it once when they open the import.
          agreed = await api.getPublishingDisclosure().then((status) => !status.requires_acceptance, () => false);
          if (ownerRef.current !== ownerId) return;
          if (!agreed) {
            await importInbox.patch(entry.id, { state: 'waiting', error: 'Review public sharing to finish this import.' });
            persistedOutcome = true;
            return;
          }
        }
        // Retire the completed display only when a new job takes its place.
        if (extraction.jobId || extraction.isComplete || extraction.isFailed) await extraction.reset();
        if (ownerRef.current !== ownerId) return;
        const claimed = await importInbox.claimForSubmit(entry.id, ownerId, entry, { agreed });
        if (!claimed) {
          persistedOutcome = true;
          return;
        }
        if (ownerRef.current !== ownerId) {
          await importInbox.patch(entry.id, { state: 'ready', submissionClaimed: false });
          return;
        }
        claimedForSubmission = true;
        const request = importInboxRequest(claimed);
        const result = await extraction.startExtraction(request, `share:${entry.id}`);
        await importInbox.patch(entry.id, {
          state: 'accepted', jobId: result.jobId, recipeId: result.recipeId, error: undefined,
        });
        persistedOutcome = true;
      } catch (error) {
        // The controller preserves uncertain starts with the same idempotency key.
        // An inbox error never discards the capture or silently submits it twice.
        await importInbox.patch(entry.id, {
          state: 'error', error: error instanceof Error ? error.message : 'Could not start this import.',
          submissionClaimed: claimedForSubmission && !(error as { startRejected?: boolean })?.startRejected,
        }).then(() => { persistedOutcome = true; }).catch(() => undefined);
      } finally {
        submitting.current = false;
        if (persistedOutcome || ownerRef.current !== ownerId) setWorkerVersion((version) => version + 1);
      }
    })();
  }, [entries, ownerId, extraction, workerVersion]);
}
