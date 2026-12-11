import { useEffect } from "react";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { ApiError, type ProfileChange } from "./api";
import type { DeviceState, Profile, TodayPhoto } from "./models";
import { chosenFor, chosenPhotos, pendingStatus, roomOnToday, todayFull, waitingFor, withLanded, type PendingToday } from "./today-photos";

type Baby = ReturnType<typeof useBaby>;

/** Each account's writes of her list, one after another, so two never race and the later one builds on the earlier's answer. */
const queues = new WeakMap<object, Promise<unknown>>();
function serial<T>(b: Baby, run: () => Promise<T>) {
  const next = (queues.get(b.api) ?? Promise.resolve()).catch(() => undefined).then(run);
  queues.set(b.api, next);
  return next;
}
/** Each baby whose choices differ between `from` and `to`, with its ids in `to`'s order: none left is an empty list. */
export function changedBabies(from: readonly TodayPhoto[], to: readonly TodayPhoto[]) {
  const ids = (list: readonly TodayPhoto[], child: string) => list.filter((one) => one.child === child).map((one) => one.id);
  const changed: Record<string, string[]> = {};
  for (const child of new Set([...from, ...to].map((one) => one.child))) {
    if (JSON.stringify(ids(from, child)) !== JSON.stringify(ids(to, child))) changed[child] = ids(to, child);
  }
  return changed;
}
/**
 * Saves only the babies she changed (#1021), which the API merges into her list, so another phone's save for a different
 * baby, made since this one last read it, isn't sent back over. Null when nothing changed, and nothing is sent. If that
 * other phone's choices leave too little room, the API keeps none of these (422), and she's told Today is full: a
 * failed save, so whatever was waiting to go on Today still waits.
 */
async function saveChanged(b: Baby, from: readonly TodayPhoto[], to: readonly TodayPhoto[], generation: number) {
  const changed = changedBabies(from, to);
  if (!Object.keys(changed).length) return null;
  const change: ProfileChange & { today_photos_by_child: Record<string, string[]> } = { today_photos_by_child: changed };
  try {
    return await b.api.profile(change, generation);
  } catch (e) {
    throw e instanceof ApiError && e.status === 422 ? new ApiError(todayFull, 422) : e;
  }
}

/** The API saved her change but this phone couldn't keep it: Today has changed, and this phone catches up. */
export class SavedNotKept extends Error {
  constructor() { super("Today changed, but this phone couldn’t save that yet. It catches up the next time Håfa opens."); }
}
/** Per account: what the API answered to a save this phone couldn't keep, and the profile it was to replace. */
const unkept = new WeakMap<object, { saved: Profile; over: Profile }>();
/** Keeps a save's answer on this phone. If the API took the save but this phone can't keep it, that's held for `reconcile`. */
async function keep(b: Baby, result: Profile | null, over: Profile, change: (s: DeviceState) => DeviceState) {
  try {
    await b.commit((s) => change({ ...s, ...(result ? { bootstrap: { ...s.bootstrap!, profile: result } } : {}) }));
  } catch (e) {
    if (!result) throw e;
    unkept.set(b.api, { saved: result, over });
    throw new SavedNotKept();
  }
}
/**
 * Before her list is read for a write: a save the API took but this phone couldn't keep is kept now, unless a read since
 * has already brought her profile in, so a stale list is never sent back. If it still can't be kept, nothing is sent.
 */
async function reconcile(b: Baby) {
  const held = unkept.get(b.api);
  if (!held) return;
  // The very profile the save was to replace, not one that reads the same: a read since installs a new one, even when
  // her other phone has put back what this save took off.
  await b.commit((s) => s.bootstrap?.profile === held.over ? { ...s, bootstrap: { ...s.bootstrap!, profile: held.saved } } : s);
  unkept.delete(b.api);
}

/**
 * Changes her list, kept in her own profile so each person chooses their own. `change` gets the list this phone holds the
 * moment it's sent, never one a screen read earlier, so a choice that landed meanwhile isn't written over. Every write of
 * `today_photos` goes through here.
 */
export function changeTodayPhotos(b: Baby, change: (list: TodayPhoto[], state: DeviceState) => TodayPhoto[] | null, decided?: (one: PendingToday, s: DeviceState) => boolean) {
  return serial(b, async () => {
    // `change` answers null to write nothing, say because what she asked for no longer fits.
    await reconcile(b);
    const state = b.latest(), now = chosenPhotos(state.bootstrap), next = change(now, state);
    if (!next) return false;
    const result = await saveChanged(b, now, next, state.bootstrap!.generation);
    // What this save decided leaves the waiting list with it, so a failed save keeps them waiting.
    await keep(b, result, state.bootstrap!.profile, (s) => decided ? { ...s, todayPending: (s.todayPending ?? []).filter((one) => !decided(one, s)) } : s);
    return true;
  });
}

/**
 * One baby's photos as Today shows them: those she chose, then those on their way, by id once they've landed. A save the
 * API took but this phone couldn't keep counts, as `reconcile` would keep it, so a photo she took off doesn't come back.
 * `pending` is any she asked for that's on its way or has landed.
 */
export function useTodayPhotos(childId: string) {
  const b = useBaby(), state = b.state, landed: string[] = [], held = unkept.get(b.api);
  for (const one of state.todayPending ?? []) {
    const now = one.child === childId ? pendingStatus(state, one) : "drop";
    if (now !== "drop" && "landed" in now) landed.push(...now.landed);
  }
  const bootstrap = held && state.bootstrap?.profile === held.over ? { ...state.bootstrap, profile: held.saved } : state.bootstrap,
    waiting = waitingFor(state, childId);
  return { chosen: [...new Set([...landed, ...chosenFor(bootstrap, childId)])], waiting, pending: waiting.length > 0 || landed.length > 0 };
}

/**
 * Puts a saved entry's photos on Today. They may still be uploading, so the entry is kept on this phone and its photos
 * join her choices once its save has gone (`useSettleTodayPhotos`). With Today full she's told, and nothing changes.
 */
export function useShowOnToday() {
  const b = useBaby();
  return async (record: string, child: string) => {
    const state = b.latest();
    if (!roomOnToday(state)) return todayFull;
    await b.commit((s) => ({ ...s, todayPending: [...(s.todayPending ?? []).filter((one) => one.record !== record), { record, child }] }));
  };
}

/** Per account: a settle under way, and whether something changed while it ran, so it runs once more after. */
const settles = new WeakMap<object, { running: boolean; again: boolean }>();
function settle(b: Baby) {
  const mine = settles.get(b.api) ?? { running: false, again: false };
  settles.set(b.api, mine);
  if (mine.running) { mine.again = true; return; }
  mine.running = true;
  void serial(b, async () => {
    // Built on a bootstrap read since the app opened and since it was last offline, so another phone's choices are in it.
    if (!b.bootstrapFresh()) return;
    await reconcile(b);
    const state = b.latest(), done: string[] = [], ready: { child: string; ids: string[] }[] = [];
    for (const one of state.todayPending ?? []) {
      const now = pendingStatus(state, one);
      if (now === "drop" || "landed" in now) { done.push(one.record); if (now !== "drop") ready.push({ child: one.child, ids: now.landed }); }
    }
    if (!done.length) return;
    const now = chosenPhotos(state.bootstrap), result = await saveChanged(b, now, withLanded(now, ready), state.bootstrap!.generation);
    await keep(b, result, state.bootstrap!.profile, (s) => ({ ...s, todayPending: (s.todayPending ?? []).filter((one) => !done.includes(one.record)) }));
  // A failure keeps them waiting: the next sync, refresh or reconnect tries again.
  }).catch(() => undefined).finally(() => {
    mine.running = false;
    if (mine.again) { mine.again = false; settle(b); }
  });
}
/**
 * Once an entry she asked for has saved, its photos go into her list in one profile write, and it's done. One whose entry
 * has gone, left her family or been refused for good is let go. It waits for a fresh bootstrap, and runs again after
 * each sync, so a failure is retried.
 */
export function useSettleTodayPhotos() {
  const b = useBaby(), state = b.state;
  useEffect(() => {
    // Not while a sync runs: it sets `syncing` before its bootstrap lands, and a settle then would build on the old one.
    if (!b.syncing && state.todayPending?.length && state.bootstrap) settle(b);
  }, [state.todayPending, state.outbox, state.records, state.bootstrap, b.online, b.syncing, b.changeTick, b.api]);
}

/**
 * Add photos: her photo library opens, several at a time, then a line and Save, kept as one moment for this baby. With
 * `today` they go on Today too, so no more are offered than fit. Saving comes back to where she started.
 */
export function useAddPhotos() {
  const b = useBaby();
  return (childId: string, today: boolean, toast: (message: string) => void) => {
    if (today && !roomOnToday(b.latest())) return toast(todayFull);
    router.push({ pathname: "/edit", params: { kind: "journal", moment: "1", photo: "many", child: childId, ...(today ? { today: "1" } : {}) } });
  };
}
