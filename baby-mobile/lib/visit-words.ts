import * as Crypto from "expo-crypto";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { useBaby } from "./context";
import type { DeviceState } from "./models";
import { useSaveBeforeReload } from "./offline-account";
import { generationOf } from "./spaces";
import { visitCapture, visitWords, withoutVisitWords, type Visit } from "./visits";

type Account = ReturnType<typeof useBaby>;
export type WordsKind = "question" | "journal";
/** How long typing rests before it's written to the phone. Leaving the box or the app writes it at once. */
export const wordsRest = 500;

export const draftTarget = ({ id, child_id }: Visit) => `${id}:${child_id ?? ""}`;
const slotFor = (kind: WordsKind, visit: Visit) => `${visitWords}${kind}:${draftTarget(visit)}`;
/**
 * Her half-typed words as an ordinary unsent draft in the space they'd be saved to, so closing the app keeps them, and
 * leaving a family, losing access or signing out treats them as any other draft. Never sent: only the box's button saves.
 */
function withVisitWords(state: DeviceState, slot: string, kind: WordsKind, text: string, visit: Visit, shared: boolean): DeviceState {
  if (!text.trim() || !state.bootstrap) return withoutVisitWords(state, slot);
  const record = visitCapture(state, state.drafts[slot]?.id ?? Crypto.randomUUID(), kind, text, visit, shared),
    space = record.data.just_me ? state.bootstrap.personal_space_id : (state.records.find((row) => row.id === visit.id)?.space_id ?? visit.space_id);
  return { ...state, drafts: { ...state.drafts, [slot]: { ...record, body: text, files: [], shared,
    ...(space ? { space_id: space, generation: generationOf(state.bootstrap, space) ?? state.bootstrap.generation } : {}) } } };
}

/** What's in a box now, before the phone has it. Undefined is as the phone kept it. */
interface Words { text?: string; shared?: boolean; /** Not on the phone yet. */ waiting?: boolean }
/**
 * One box's words, however many places show it: Today and the visit's own page are the same question, with one write
 * between them, so neither can put back what the other saved or cleared.
 */
class Box {
  words: Words = {};
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private write: (() => Promise<void>) | undefined;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  read = () => this.words;
  private set(words: Words) { this.words = words; this.listeners.forEach((listener) => listener()); }
  /** As the box is now, written once typing rests. */
  keep(text: string, shared: boolean, write: () => Promise<void>) {
    clearTimeout(this.timer);
    this.write = write;
    this.set({ text, shared, waiting: true });
    this.timer = setTimeout(() => void this.flush().catch(() => undefined), wordsRest);
  }
  /** Writes what's waiting now. If it can't be written it goes on waiting, and says so to whoever asked. */
  flush = async () => {
    clearTimeout(this.timer);
    const write = this.write;
    if (!write) return;
    await write();
    if (this.write !== write) return;
    this.write = undefined;
    this.set({ ...this.words, waiting: false });
  };
  /** A save is taking these words: the write waiting would only bring them back. What it returns puts them back, for a save that failed. */
  take() {
    clearTimeout(this.timer);
    const write = this.write, words = this.words;
    this.write = undefined;
    // With nothing waiting, the phone still has them: the failed save never dropped them.
    return () => { if (write && this.words === words) this.keep(words.text!, words.shared!, write); };
  }
  /** Saved: empty for the next one, unless she's typed since. Her sharing choice stays. */
  saved(text: string) { if (this.words.text === undefined || this.words.text === text) this.set({ shared: this.words.shared, text: "" }); }
  choose(shared: boolean) { if (this.words.shared !== shared) this.set({ ...this.words, shared }); }
}
/** By sign-in (its API client), so nothing typed outlasts signing out, and another account never sees it. */
const boxes = new WeakMap<object, Map<string, Box>>();
function boxFor(account: Account, slot: string) {
  const held = boxes.get(account.api) ?? new Map<string, Box>();
  boxes.set(account.api, held);
  const box = held.get(slot) ?? new Box();
  held.set(slot, box);
  return box;
}

/**
 * A visit's box: what's typed now, or what this phone kept when the app last closed. `fallback` is the sharing choice
 * until she makes one, and `open` is false when the box isn't offered to her at all.
 */
export function useVisitWords(b: Account, kind: WordsKind, visit: Visit, fallback: boolean, open = true) {
  const slot = slotFor(kind, visit), box = boxFor(b, slot), words = useSyncExternalStore(box.subscribe, box.read), kept = b.state.drafts[slot],
    text = words.text ?? kept?.body ?? "", shared = words.shared ?? kept?.shared ?? fallback;
  const writes = (body: string, share: boolean) => async () => {
    if (b.current?.() === false) return;
    await b.commit((state) => withVisitWords(state, slot, kind, body, visit, share));
  };
  useEffect(() => {
    const now = () => void box.flush().catch(() => undefined), leaving = AppState.addEventListener("change", (state) => { if (state !== "active") now(); });
    // Another visit's box, or none: what's typed here is written before it's out of sight.
    return () => { leaving.remove(); now(); };
  }, [box]);
  // Until they're on the phone, a reload of Clerk the app would start by itself waits, and one that's needed writes them
  // first, or stops if it can't.
  useSaveBeforeReload(box.flush, open && !!words.waiting);
  return {
    slot, text, shared,
    write: (next: string) => box.keep(next, shared, writes(next, shared)),
    /** With words in the box the choice is kept with them. An empty box has nothing to keep. */
    choose: (next: boolean) => { if (!text.trim()) box.choose(next); else if (next !== shared) box.keep(text, next, writes(text, next)); },
    /** For a save of what's in the box now, whose own write drops `slot`: `done` empties it and `failed` keeps it. */
    take: () => { const taken = box.take(); return { done: () => box.saved(text), failed: taken }; },
  };
}
