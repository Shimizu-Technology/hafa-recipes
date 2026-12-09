import { useEffect } from "react";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import type { TodayPhoto } from "./models";
import { chosenFor, landedIds, roomOnToday, todayFull, waitingFor, withLanded } from "./today-photos";

type Baby = ReturnType<typeof useBaby>;

/** Her whole list, kept in her own profile, so each person chooses their own. */
export async function saveTodayPhotos(b: Baby, list: TodayPhoto[]) {
  const result = await b.api.profile({ today_photos: list }, b.state.bootstrap!.generation);
  await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
}

/** One baby's photos as Today shows them: those she chose, then those on their way, by id once they've landed. */
export function useTodayPhotos(childId: string) {
  const b = useBaby(), state = b.state, pending = (state.todayPending ?? []).filter((one) => one.child === childId),
    landed = pending.flatMap((one) => landedIds(state, one) ?? []);
  return { chosen: [...new Set([...landed, ...chosenFor(state.bootstrap, childId)])], waiting: waitingFor(state, childId) };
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

let settling = false;
/**
 * Once an entry she asked for has saved, its photos go into her list in one profile write, and it's done. One whose entry
 * has gone is let go. Offline it waits, and tries again when anything changes.
 */
export function useSettleTodayPhotos() {
  const b = useBaby(), state = b.state;
  useEffect(() => {
    if (!state.todayPending?.length || settling || !state.bootstrap) return;
    const ready = state.todayPending.flatMap((one) => { const ids = landedIds(state, one); return ids ? [{ ...one, ids }] : []; });
    if (!ready.length) return;
    const list = withLanded(state.bootstrap, ready), done = (s: typeof state) =>
      ({ ...s, todayPending: (s.todayPending ?? []).filter((one) => !ready.some((r) => r.record === one.record)) });
    settling = true;
    const same = JSON.stringify(list) === JSON.stringify(state.bootstrap.profile.today_photos ?? []);
    void (same ? Promise.resolve() : saveTodayPhotos(b, list)).then(() => b.commit(done)).catch(() => undefined)
      .finally(() => { settling = false; });
  }, [state.todayPending, state.outbox, state.records, b.online]);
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
