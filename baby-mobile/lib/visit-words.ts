import * as Crypto from "expo-crypto";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { useBaby } from "./context";
import type { DeviceState } from "./models";
import { useSaveBeforeReload } from "./offline-account";
import { familySpaces, generationOf } from "./spaces";
import { visitCapture, visitWords, withoutVisitWords, type Visit } from "./visits";

type Account = ReturnType<typeof useBaby>;
export type WordsKind = "question" | "journal";
/** How long typing rests before it's written to the phone. Leaving the box or the app writes it at once. */
export const wordsRest = 500;

/** By visit alone, so moving it to another baby takes its half-typed words along. */
const slotFor = (kind: WordsKind, visit: Visit) => `${visitWords}${kind}:${visit.id}`;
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

/** What the phone doesn't have yet: words not written, and her sharing choice for an empty box. The draft is the rest. */
interface Words { text?: string; shared?: boolean; saving?: boolean }
/**
 * One box's words, however many places show it: Today and the visit's own page are the same question, with one write and
 * one save between them. Once written they're the phone's draft and nothing else, so whatever takes that away (saving,
 * erasing, leaving a family) takes them out of the box too.
 */
class Box {
  words: Words = {};
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What's typed, waiting to be written, and the one being written now. */
  private write: (() => Promise<void>) | undefined;
  private writing: { write: () => Promise<void>; run: Promise<void> } | undefined;
  private saving: Promise<void> | undefined;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  read = () => this.words;
  private set(words: Words) { this.words = words; this.listeners.forEach((listener) => listener()); }
  /** As the box is now, written once typing rests. */
  keep(text: string, shared: boolean, write: () => Promise<void>) {
    clearTimeout(this.timer);
    this.write = write;
    this.set({ ...this.words, text, shared });
    this.timer = setTimeout(() => void this.flush().catch(() => undefined), wordsRest);
  }
  /** Writes what's waiting now, after any save under way. If it can't be written it goes on waiting, and says so to whoever asked. */
  flush = async () => {
    clearTimeout(this.timer);
    while (this.saving) await this.saving;
    const write = this.write;
    if (!write) return;
    // Two places leaving at once are one write.
    if (this.writing?.write !== write) this.writing = { write, run: write() };
    const { run } = this.writing;
    try { await run; } finally { if (this.writing?.run === run) this.writing = undefined; }
    if (this.write !== write) return;
    this.write = undefined;
    this.set({ ...this.words, text: undefined });
  };
  /**
   * A save takes these words: the write waiting would only bring them back, and nothing is written until it's `done` or
   * `failed`. Undefined while another place is already saving them.
   */
  take(text: string, shared: boolean) {
    if (this.saving) return;
    clearTimeout(this.timer);
    const write = this.write;
    let end = () => {};
    this.write = undefined;
    this.saving = new Promise((resolve) => { end = resolve; });
    this.set({ ...this.words, saving: true });
    const over = (words: Words) => { this.saving = undefined; this.set({ ...words, saving: false }); end(); };
    return {
      /** Empty for the next one, unless she's written something else since. Her sharing choice stays. */
      done: () => {
        const more = this.write && this.words.text !== text;
        if (!more) { clearTimeout(this.timer); this.write = undefined; }
        over({ shared: this.words.shared ?? shared, text: more ? this.words.text : undefined });
      },
      /** Still there to try again. With nothing waiting before, the phone still has them: the failed save never dropped them. */
      failed: () => {
        over(this.words);
        if (write && !this.write) this.keep(text, shared, write);
      },
    };
  }
  choose(shared: boolean) { if (this.words.shared !== shared) this.set({ ...this.words, shared }); }
}
/**
 * By sign-in (its API client), and by which families she's in and each space's generation, so nothing typed outlasts
 * signing out, erasing or leaving, and another account never sees it. A change of role keeps it: her note goes on as her own.
 */
const boxes = new WeakMap<object, { access: string; held: Map<string, Box> }>();
function boxFor(b: Account, slot: string) {
  const boot = b.state.bootstrap, access = [boot?.generation, ...familySpaces(boot).map((space) => `${space.id}:${space.generation}`).sort()].join("|");
  let mine = boxes.get(b.api);
  if (mine?.access !== access) boxes.set(b.api, mine = { access, held: new Map() });
  const box = mine.held.get(slot) ?? new Box();
  mine.held.set(slot, box);
  return box;
}

const noBox = new Box();
/** What's in a visit's box, for a line that only says so: typed now, or kept on this phone. */
export function useWordsIn(b: Account, kind: WordsKind, visit?: Visit) {
  const box = visit ? boxFor(b, slotFor(kind, visit)) : noBox, words = useSyncExternalStore(box.subscribe, box.read);
  return visit ? words.text ?? (b.latest ? b.latest() : b.state).drafts[slotFor(kind, visit)]?.body ?? "" : "";
}

/**
 * A visit's box: what's typed now, or what this phone kept. `fallback` is the sharing choice until she makes one, and
 * `open` is false when the box isn't offered to her at all.
 */
export function useVisitWords(b: Account, kind: WordsKind, visit: Visit, fallback: boolean, open = true) {
  const slot = slotFor(kind, visit), box = boxFor(b, slot), words = useSyncExternalStore(box.subscribe, box.read),
    // The newest write, which can land a moment before the account redraws, so the box never shows the words before it.
    kept = (b.latest ? b.latest() : b.state).drafts[slot],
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
  useSaveBeforeReload(box.flush, open && words.text !== undefined);
  return {
    slot, text, shared, saving: !!words.saving,
    write: (next: string) => box.keep(next, shared, writes(next, shared)),
    /** With words in the box the choice is kept with them. An empty box has nothing to keep. */
    choose: (next: boolean) => { if (!text.trim()) box.choose(next); else if (next !== shared) box.keep(text, next, writes(text, next)); },
    /** For a save of what's in the box now, whose own write drops `slot`: then `done`, or `failed` to keep it. */
    take: () => box.take(text, shared),
  };
}
