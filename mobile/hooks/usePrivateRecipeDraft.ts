import { useRecipeOwnerGeneration } from './useOfflineLease';
import { useEffect, useRef, useState, useMemo } from 'react';
import { Alert, AppState } from 'react-native';
import { useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { privateRecipeDrafts, type RecipeDraftKind } from '@/lib/privateRecipeDrafts';

/**
 * Private local recovery, with an explicit choice before replacing prior work.
 * `nameOf` is for a form that's typed into: it names the draft, and Resume asks before replacing what's there.
 * An `edit:` draft is the changes to a recipe that's already saved, and says so.
 */
export function usePrivateRecipeDraft<T>(owner: string | null, kind: RecipeDraftKind, value: T, hasContent: boolean, restore: (value: T) => void, nameOf?: (value: T) => string) {
  const authority = useRecipeOwnerGeneration();
  const navigation = useNavigation();
  const [available, setAvailable] = useState<T | null>(null);
  const [loadedAuthority, setLoadedAuthority] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const leaveWaiters = useRef<Array<() => void>>([]);
  const canLeave = useRef(leaving);
  canLeave.current = leaving;
  // Read when called: Discard asks twice, and the second time nothing changes that would answer it.
  const allowLeave = () => canLeave.current ? Promise.resolve() : new Promise<void>(resolve => { leaveWaiters.current.push(resolve); setLeaving(true); });
  const lease = useMemo(() => owner ? privateRecipeDrafts.lease(owner) : null, [owner, authority]);
  const finished = useRef(false);
  /** How many of this screen's own writes are under way: leaving the app saves twice at once. */
  const ownWrites = useRef(0);
  /** Settles once the last of them has. What's on the phone is only known then. */
  const lastWrite = useRef<Promise<unknown>>(Promise.resolve());
  const receipt = useRef<T | null>(null);
  /** What this screen itself saved or resumed. An older draft that's only on offer is never this. */
  const mine = useRef<T | null>(null);
  // An older draft can be missing it.
  const named = (saved: T) => { const name: unknown = nameOf?.(saved); return typeof name === 'string' ? name.trim() : ''; };
  const current = useRef({ value, hasContent, owner });
  current.current = { value, hasContent, owner };
  useEffect(() => {
    let alive = true;
    setLoadedAuthority(null); setReady(false); setAvailable(null); finished.current = false; mine.current = null;
    const refresh = () => {
      // Once the saved draft is this screen's own, it's what's on the page, not an older one to offer.
      if (!lease || ownWrites.current || mine.current !== null) return;
      void privateRecipeDrafts.read(lease, kind).then(saved => {
        if (!alive) return;
        privateRecipeDrafts.assert(lease!); setLoadedAuthority(authority); setReady(true);
        // Resumed, saved or finished with while this was being read: it's no longer an older one to offer.
        if (ownWrites.current || mine.current !== null || finished.current) return;
        receipt.current = saved;
        // Another draft's save comes through here too, and reads this one again: the same words stay the same object.
        setAvailable(current => JSON.stringify(current) === JSON.stringify(saved) ? current : saved);
      }).catch((e: Error) => { if (alive) setError(e.message); });
    };
    refresh();
    const unsubscribe = privateRecipeDrafts.subscribe(refresh);
    return () => { alive = false; unsubscribe(); };
  }, [owner, kind, lease]);
  const isEdit = kind.startsWith('edit:');
  useEffect(() => {
    if (hasContent) return;
    finished.current = false; setLeaving(false);
    if (!nameOf) mine.current = null;
  }, [hasContent]);
  // Typed and taken out again, or a resumed draft that says what's saved already: there's nothing to come back to.
  useEffect(() => {
    if (hasContent || !nameOf || !lease) return;
    void (async () => {
      await lastWrite.current;
      const own = mine.current;
      if (own === null || current.current.hasContent) return;
      await privateRecipeDrafts.remove(lease, kind, own);
      // Only once it's gone: if that fails, this is how Discard knows which draft to try again.
      if (receipt.current === own) receipt.current = null;
      if (mine.current === own) mine.current = null;
    })().catch((e: Error) => setError(e.message));
  }, [hasContent, available]);
  const flush = async () => {
    if (!lease || lease.owner !== current.current.owner || finished.current) return;
    if (available) throw new Error('Resume or discard the saved draft first. This phone keeps one.');
    if (current.current.hasContent) await save();
  };
  const save = async () => {
    if (!lease || lease.owner !== current.current.owner) throw new Error('Account changed. Reopen this draft.');
    const snapshot = current.current.value;
    ownWrites.current += 1;
    const write = privateRecipeDrafts.write(lease, kind, snapshot).then(() => { receipt.current = mine.current = snapshot; }).finally(() => { ownWrites.current -= 1; });
    lastWrite.current = write.catch(() => undefined);
    await write;
  };
  useEffect(() => {
    if (!ready || available || !hasContent) return;
    const timer = setTimeout(() => { void flush().catch((e: Error) => setError(e.message)); }, 300);
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') void flush().catch((e: Error) => setError(e.message));
    });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [value, ready, available, hasContent]);
  usePreventRemove(!!owner && hasContent && !leaving && !finished.current, ({ data }) => {
    // Said here: the notice with the error can be far up the form.
    const leaveAfter = (job: () => Promise<void>) => { void job().then(() => { void allowLeave().then(() => navigation.dispatch(data.action)); })
      .catch((e: Error) => { finished.current = false; setError(e.message); Alert.alert('You’re still here', e.message); }); };
    if (available) {
      const older = named(available);
      Alert.alert(isEdit ? 'Which changes do you want to keep?' : 'Which draft do you want to keep?',
        `${isEdit ? 'You have older changes to this recipe' : `${older ? `“${older}”` : 'An older draft'} is already saved`}, and this phone keeps one. The other is deleted.`, [
        { text: 'Stay', style: 'cancel' },
        { text: 'Keep the new one', onPress: () => leaveAfter(save) },
        { text: 'Keep the older one', onPress: () => leaveAfter(async () => { finished.current = true; }) },
      ]);
      return;
    }
    Alert.alert(isEdit ? 'Save your changes for later?' : 'Keep your recipe draft?', isEdit
      ? 'They stay private on this device until you save the recipe, and are cleared when you sign out.'
      : 'Drafts stay private on this device and are cleared when you sign out.', [
      { text: 'Stay', style: 'cancel' },
      { text: isEdit ? 'Keep for later' : 'Keep draft and leave', onPress: () => leaveAfter(flush) },
      { text: isEdit ? 'Delete changes' : 'Delete draft', style: 'destructive', onPress: () => leaveAfter(finish) },
    ]);
  });
  useEffect(() => { if (leaving) leaveWaiters.current.splice(0).forEach(resolve => resolve()); }, [leaving]);
  // An older draft still on offer isn't what was just saved or thrown away, so it stays.
  const finish = async () => {
    finished.current = true;
    // A save that's still on its way would land after this and bring the draft back.
    await lastWrite.current;
    const own = mine.current ?? (available ? null : receipt.current ?? current.current.value);
    if (lease && own) await privateRecipeDrafts.remove(lease, kind, own);
    mine.current = null;
    await allowLeave();
  };
  const offered = loadedAuthority === authority ? available : null;
  return {
    available: offered, name: offered ? named(offered) : undefined, ready: loadedAuthority === authority && ready, error, flush, finish, hasContent,
    async leave() { finished.current = true; await allowLeave(); },
    pause() { if (lease) privateRecipeDrafts.assert(lease); setAvailable(current.current.value); },
    resume() {
      if (lease) privateRecipeDrafts.assert(lease);
      const take = () => { if (available) { restore(available); mine.current = available; } setError(null); setAvailable(null); };
      if (!available || !nameOf || !hasContent || JSON.stringify(value) === JSON.stringify(available)) { take(); return; }
      Alert.alert(isEdit ? 'Replace these changes?' : 'Replace what you’ve written?', isEdit ? 'Continuing with the older ones clears what’s on this page.' : 'Resuming the draft clears what’s on this page.', [
        { text: isEdit ? 'Keep these' : 'Keep writing', style: 'cancel' },
        { text: isEdit ? 'Use the older ones' : 'Resume draft', style: 'destructive', onPress: take },
      ]);
    },
    async discard() {
      try { if (lease) await privateRecipeDrafts.remove(lease, kind, receipt.current ?? current.current.value); } catch (e) { setError((e as Error).message); return; }
      setError(null); setAvailable(null);
    },
  };
}
