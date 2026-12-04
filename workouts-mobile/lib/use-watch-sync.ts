import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTraining } from "./context";
import type { TrainingStore } from "./training";
import { dateInTimezone } from "./training";
import { drainWatch, watchAccountKey, type WatchAttention, type WatchCatalog } from "./watch-sync";
import type { Program, TrainingProfile, Workout } from "./models";
import { createWatchPublisher, type FinishWatchSave, type WatchSaveStatus } from "./watch-publisher";
import { nativeWatchBridge, watchPlansEpoch, watchSyncSuspended, resumeWatchSync, subscribeWatchResync, watchResyncToken, type WatchBridge } from "./watch-native";

export function useWatchSync(store: TrainingStore | null, ready: boolean) {
  const { api, owner, enrollment, units, localDrafts, isCurrentAccount, storage } = useTraining();
  const [watchBridge, setBridge] = useState<WatchBridge | null>(null);
  // Mounting means a signed-in account; an earlier account's sign-out suspension does not carry over.
  useEffect(() => { if (watchSyncSuspended()) resumeWatchSync(); }, []);
  useEffect(() => { let active = true; void nativeWatchBridge().then(b => { if (active) setBridge(b); }); return () => { active = false; }; }, []);
  const [attention, setAttention] = useState<{ account: string; items: WatchAttention[] }>({ account: "", items: [] });
  const cache = useQueryClient();
  const resync = useSyncExternalStore(subscribeWatchResync, watchResyncToken, watchResyncToken);
  const refresh = useRef(() => {});
  const generation = enrollment?.generation;
  const enabled = !!watchBridge && !!generation && !!enrollment?.enrolled;
  const libraryKey = useMemo(() => [owner, "library", "search", generation] as const, [owner, generation]);
  const plansEpoch = watchPlansEpoch();
  const publisher = useMemo(() => createWatchPublisher(owner, generation ?? 0, localDrafts), [owner, generation, localDrafts, storage, plansEpoch]);
  const activePublisher = useRef<typeof publisher | null>(publisher);
  useLayoutEffect(() => {
    activePublisher.current = publisher;
    return () => { activePublisher.current = null; };
  }, [publisher]);
  const library = useQuery({ queryKey: libraryKey, queryFn: api.library, enabled });
  useEffect(() => cache.getQueryCache().subscribe(event => {
    if (event.type === "updated" && event.action.type === "success" && !event.action.manual &&
      event.query.queryKey.length === libraryKey.length &&
      libraryKey.every((key, index) => event.query.queryKey[index] === key))
      publisher.observeLibrary(event.query.state.data as Workout[]);
  }), [cache, libraryKey, publisher]);
  const programs = useQuery({ queryKey: [owner, "programs", generation], queryFn: api.programs, enabled });
  const profile = useQuery({ queryKey: [owner, "profile", generation], queryFn: api.profile, enabled });
  const read = () => ({
    account: watchAccountKey(owner, generation!),
    units,
    today: dateInTimezone(new Date(), cache.getQueryData<TrainingProfile>([owner, "profile", generation])?.timezone ??
      Intl.DateTimeFormat().resolvedOptions().timeZone),
    programs: cache.getQueryData<Program[]>([owner, "programs", generation]) ?? [],
    library: cache.getQueryData<Workout[]>(libraryKey) ?? [],
    state: store?.snapshot(),
    leadIn: store?.getLeadIn() ?? 3,
  });
  useEffect(() => {
    if (!enabled || !watchBridge || !store || !ready || !generation) return;
    const bridge = watchBridge, account = watchAccountKey(owner, generation), epoch = watchPlansEpoch();
    let disposed = false, running = false, again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { void pass(); }, 300); };
    refresh.current = schedule;
    const current = () => !disposed && !watchSyncSuspended() && epoch === watchPlansEpoch() && AppState.currentState === "active" && isCurrentAccount() && storage.isCurrent();
    async function pass() {
      if (!current()) return;
      if (running) { again = true; return; }
      running = true;
      try {
        const prior = await localDrafts.load<WatchCatalog>(owner, `watch-catalog:${generation}`) ?? {};
        if (!current()) return;
        const pending = await bridge.pendingResults();
        const items = await drainWatch({ pendingResults: async () => pending, markImported: id => bridge.markImported(id),
          current, account, generation: generation!, catalog: prior, store: store! });
        if (current()) setAttention({ account, items });
        if (library.data && programs.data && profile.data && current())
          await publisher.publish({ bridge, current, read, pendingResults: pending });
      } catch { /* Connectivity can be unavailable. Keep the native inbox and cached watch plans. */ }
      finally { running = false; if (again) { again = false; schedule(); } }
    }
    const results = bridge.addListener("onResults", schedule);
    const app = AppState.addEventListener("change", s => { if (s === "active") schedule(); });
    const unsubscribe = store.subscribe(schedule);
    schedule();
    return () => { disposed = true; clearTimeout(timer); refresh.current = () => {}; results.remove(); app.remove(); unsubscribe(); };
  }, [resync, watchBridge, enabled, store, ready, generation, owner, units, localDrafts, storage, api, library.data, programs.data, profile.data, isCurrentAccount, publisher, cache, libraryKey]);
  const account = generation ? watchAccountKey(owner, generation) : "";
  return { attention: attention.account === account ? attention.items : [],
    async publishSaved(workout: Workout, signal: AbortSignal, finish: FinishWatchSave): Promise<WatchSaveStatus | undefined> {
      if (!generation || !enrollment?.enrolled || workout.generation !== generation) return;
      const epoch = watchPlansEpoch();
      const current = () => activePublisher.current === publisher && !signal.aborted && !watchSyncSuspended() && epoch === watchPlansEpoch() && isCurrentAccount() && storage.isCurrent();
      const bridge = watchBridge ?? await nativeWatchBridge();
      return publisher.publish({ bridge, current, read, accepted: { workout, finish }, upsert: saved => {
        cache.setQueryData<Workout[]>(libraryKey, old => {
          const newer = old?.find(w => w.id === saved.id && w.revision > saved.revision);
          return [newer ?? saved, ...(old ?? []).filter(w => w.id !== saved.id)];
        });
      } });
    },
    async discard(id: string) {
      if (!attention.items.some(item => item.id === id && item.discardable) || attention.account !== account || !watchBridge || !isCurrentAccount() || !storage.isCurrent() || AppState.currentState !== "active") return;
      await watchBridge.markImported(id); refresh.current();
    } };
}
