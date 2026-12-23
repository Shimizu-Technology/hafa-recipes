/**
 * For tests: a recorder that behaves like modules/hafa-baby-dictation, and a server that behaves like the API.
 *
 * The module runs every call and every system event on one serial queue, in the order they arrive, so a Done called
 * while a pause is still writing waits for it. A call resolves once its work is done; an event (rolled, stopped)
 * reaches JavaScript on its own, so it can land before or after the call that caused it: `eventsFirst` delivers events
 * at once, ahead of the call's answer, and `after` runs a system event between a call's work and its answer. Pausing,
 * stopping or a system stop closes the open part, and only a part with sound in it is kept. Nothing restarts the
 * microphone but `start` or `resume`. Any call can be held part way, and the hardware can stop with no event at all
 * (the app was suspended), so every transition can be raced.
 *
 * Like the module, `sequence` starts again at every launch of the app: `launch()` is the next run, on the same disk.
 * The server can't read a part whose file is gone, as the module's upload can't. The clock is `Date.now()`, so tests
 * that wait use fake timers (`settle` advances them) and every wait is exact.
 */
import { vi } from "vitest";
import { ApiError } from "./api";
import type { DictationPorts, NativeStop, PartInfo, RecorderEvents, RecorderPort, SavedSession, Take } from "./dictation";

export interface Gate { promise: Promise<void>; open(): void }
export function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}
/** Let every queued call, event and answer run (with fake timers, without moving the clock). */
export async function settle(rounds = 6) {
  for (let index = 0; index < rounds; index++)
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0); else await new Promise((resolve) => setTimeout(resolve, 0));
}

type Call = "start" | "resume" | "pause" | "stop" | "discard";
/** File names are unique on the disk across launches, as the module's UUID names are. */
let names = 0;
/** A part's name as the module makes it: its session (upper case), then its own id, which counts up as she speaks. */
export const fakePartName = (session: string, count: number) =>
  `part-${session.toUpperCase()}-${String(count).padStart(8, "0")}-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
/** The order she spoke a fixture part in. */
export const partOrder = (name: string) => Number(name.slice(42, 50));

export class FakeRecorder implements RecorderPort {
  /** This run's own count: the first part after a launch is 1 again. */
  private sequence = 0;
  /** Deliver events at once, before the answer of the call that caused them. */
  eventsFirst = false;
  private afters: Partial<Record<Call, () => void>> = {};
  /** Files in the module's folder, by name: the disk, shared with the next launch. */
  constructor(readonly files = new Set<string>()) {}
  /** The app closed and opened again: a new module on the same disk, its sequence back at the start. */
  launch() { return new FakeRecorder(this.files); }
  /** Runs right after the next call of this kind does its work, before that call answers. */
  after(call: Call, work: () => void) { this.afters[call] = work; }
  /** What the hardware is doing: the truth `state()` reports. */
  mic: "idle" | "recording" | "paused" = "idle";
  readonly calls: string[] = [];
  permissionValue: "granted" | "denied" | "undetermined" = "granted";
  answer = true;
  /** The next call of this kind rejects with this code, as the module does. */
  readonly failures: Partial<Record<Call, string>> = {};
  private parts: PartInfo[] = [];
  private open: PartInfo | null = null;
  private continuing = false;
  private seconds = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private holds: Partial<Record<Call, Gate>> = {};
  private listeners = new Set<RecorderEvents>();

  permission() { return this.permissionValue; }
  async requestPermission() {
    this.calls.push("requestPermission");
    this.permissionValue = this.answer ? "granted" : "denied";
    return this.answer;
  }
  state() { return this.mic; }

  /** The next call of this kind waits part way until the gate opens, holding up everything queued behind it. */
  hold(call: Call) { const held = gate(); this.holds[call] = held; return held; }

  private run<T>(call: Call, work: () => T): Promise<T> {
    this.calls.push(call);
    const held = this.holds[call], failure = this.failures[call], after = this.afters[call];
    delete this.holds[call]; delete this.failures[call]; delete this.afters[call];
    const result = this.queue.then(async () => {
      if (held) await held.promise;
      if (failure) throw Object.assign(new Error(failure), { code: failure });
      const value = work();
      after?.();
      return value;
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
  private later(deliver: (events: RecorderEvents) => void) {
    const send = () => { for (const events of [...this.listeners]) deliver(events); };
    if (this.eventsFirst) send(); else setTimeout(send, 0);
  }
  private openPart() {
    // The module's own shape (part-<UUID>.m4a), so saved sessions naming these parts read back.
    const name = fakePartName(this.session, ++names);
    this.files.add(name);
    this.open = { name, uri: `file:///cache/HafaBabyDictation/${name}`, sequence: ++this.sequence, seconds: 0, continues: this.continuing };
    this.continuing = true;
  }
  /** A `lost` arriving now, as late as one can on the phone. */
  emitLost(seconds: number) { for (const events of [...this.listeners]) events.lost(seconds); }
  /** The next part closed won't finalise, as the module's file can fail: it's deleted and reported `lost`. */
  breakNextClose = false;
  /** The open part written out. One with no sound is deleted, never reported. Answers whether it was kept. */
  private closePart() {
    const part = this.open;
    this.open = null;
    if (!part) return false;
    if (part.seconds > 0 && !this.breakNextClose) { this.parts.push({ ...part }); return true; }
    this.files.delete(part.name);
    if (part.seconds > 0) {
      this.breakNextClose = false;
      const seconds = part.seconds;
      this.later((events) => events.lost(seconds));
    }
    return false;
  }

  /** The session the recording under way is for: every part is named for it, rolls and Resume included. */
  session = "00000000-0000-4000-8000-000000000000";
  start(session: string) {
    return this.run("start", () => {
      if (this.mic !== "idle") throw Object.assign(new Error("busy"), { code: "busy" });
      this.session = session;
      this.parts = []; this.seconds = 0; this.continuing = false;
      this.openPart();
      this.mic = "recording";
    });
  }
  resume() {
    return this.run("resume", () => {
      if (this.mic !== "paused") throw Object.assign(new Error("start_failed"), { code: "start_failed" });
      this.openPart();
      this.mic = "recording";
    });
  }
  pause() {
    return this.run("pause", () => {
      if (this.mic === "recording") { this.closePart(); this.mic = "paused"; }
      return [...this.parts];
    });
  }
  stop() {
    return this.run("stop", () => {
      if (this.mic === "recording") this.closePart();
      this.mic = "idle";
      return [...this.parts];
    });
  }
  discard() {
    return this.run("discard", () => {
      if (this.open) this.files.delete(this.open.name);
      this.open = null;
      for (const part of this.parts) this.files.delete(part.name);
      this.parts = [];
      this.mic = "idle";
    });
  }
  async remove(names: string[]) { this.calls.push("remove"); for (const name of names) this.files.delete(name); }
  listen(events: RecorderEvents) {
    this.listeners.add(events);
    return () => { this.listeners.delete(events); };
  }

  /** She talks (or the room makes noise) for this long: the open part grows and a level event goes out. */
  talk(seconds: number, db = -20) {
    if (this.mic !== "recording" || !this.open) return;
    this.open.seconds += seconds;
    this.seconds += seconds;
    const total = this.seconds;
    this.later((events) => events.level(db, total));
  }
  /** The module's roll at a pause: the part so far is complete and a new one carries on, with nothing lost between. */
  roll() {
    void this.queue.then(() => {
      if (this.mic !== "recording" || !this.open?.seconds) return;
      // A part that won't finalise stops the recording there, as the module does: `lost`, then the stop.
      if (!this.closePart()) {
        this.mic = "idle";
        const parts = [...this.parts];
        return this.later((events) => events.stopped("error", parts));
      }
      this.openPart();
      const part = this.parts.at(-1)!;
      this.later((events) => events.rolled(part));
    });
  }
  /** A call, Siri, a route change, a reset, a stall, locking: queued behind any call on its way, as the module does. */
  systemStop(reason: NativeStop) { void this.queue.then(() => this.stopNow(reason)); }
  /** The same, right now: for `after`, between a call's work and its answer. */
  stopNow(reason: NativeStop) {
    // Paused means the mic is already off and every part written: the module leaves it paused.
    if (this.mic !== "recording") return;
    this.closePart();
    this.mic = "idle";
    const parts = [...this.parts];
    this.later((events) => events.stopped(reason, parts));
  }
  /** iOS cleared a part from the cache. */
  purge(name: string) { this.files.delete(name); }
  /** The phone stopped while the app was suspended: the parts are written, but no event reached JavaScript. */
  stopUnheard() {
    if (this.mic !== "recording") return;
    this.closePart();
    this.mic = "idle";
  }
}

/** One answer the fake server gives a part. */
export type Reply = string | Error | ((take: Take) => string | Error);
export const busy = (retryAfter: number) => new ApiError("busy", 429, false, undefined, "RATE_LIMITED", { retryAfter });
export const apiError = (status: number, code?: string) => new ApiError("x", status, false, undefined, code);
/** What the native upload's `unreadable` becomes (lib/dictation-native.ts `nativeSender`): the part is gone from the phone. */
export const missing = () => new ApiError("This part of the recording is missing from the phone.", 422, true, undefined, "dictation_unreadable");

/**
 * The API's dictation endpoint: words per part, one request at a time is checked, and a cancel really cancels. A part
 * whose file is no longer on `disk` can't be sent at all.
 */
export class FakeServer {
  constructor(private disk?: Set<string>) {}
  readonly requests: { name: string; requestId: string; at: number }[] = [];
  /** The answer for a part with nothing queued: its words, unless a test says otherwise. */
  fallback: Reply = (take) => `words of ${take.name}`;
  active = 0;
  most = 0;
  /** Answers by part name, used in order; then `words`. */
  readonly replies = new Map<string, Reply[]>();
  private held: Gate | null = null;
  /** Requests wait here until the gate opens. */
  hold() { this.held = gate(); return this.held; }
  release() { const held = this.held; this.held = null; held?.open(); }
  answer(name: string, ...replies: Reply[]) { this.replies.set(name, [...(this.replies.get(name) ?? []), ...replies]); }

  transcribe: DictationPorts["transcribe"] = async (take, progress, signal) => {
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    if (this.disk && !this.disk.has(take.name)) throw missing();
    this.requests.push({ name: take.name, requestId: take.requestId, at: Date.now() });
    this.active++;
    this.most = Math.max(this.most, this.active);
    try {
      const cancelled = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }));
      progress(500, 1000);
      await Promise.race([Promise.resolve(this.held?.promise), cancelled]);
      progress(1000, 1000);
      const queued = this.replies.get(take.name)?.shift();
      const chosen = queued ?? this.fallback, reply = typeof chosen === "function" ? chosen(take) : chosen;
      if (reply instanceof Error) throw reply;
      return reply;
    } finally { this.active--; }
  };
}

/** Every port, in memory: what's saved, held, said and buzzed is all there to check. */
/** Unique across every rig, as real UUIDs are. */
let ids = 0;
export function fakePorts(recorder = new FakeRecorder(), server = new FakeServer(recorder.files)) {
  const saved = new Map<string, SavedSession>(), held = new Map<string, number>(), said: string[] = [], haptics: string[] = [],
    /** `consent`: AI permission as this phone knows it now. `saveFails`: the disk refuses a write. `slowSave`: writes wait here. */
    world = { online: true, current: true, consent: true, saveFails: false, slowSave: null as Gate | null };
  const ports: DictationPorts = {
    recorder,
    transcribe: (...args) => server.transcribe(...args),
    save: async (session) => {
      const copy = structuredClone(session);
      if (world.slowSave) await world.slowSave.promise;
      if (world.saveFails) throw new Error("ENOSPC");
      saved.set(copy.id, copy);
    },
    forget: async (id) => { saved.delete(id); },
    hold: (name) => { held.set(name, (held.get(name) ?? 0) + 1); },
    release: (name) => { const count = (held.get(name) ?? 0) - 1; if (count > 0) held.set(name, count); else held.delete(name); },
    haptic: (kind) => { haptics.push(kind); },
    announce: (text) => { said.push(text); },
    online: () => world.online,
    now: () => Date.now(),
    // Shaped like the real ones, since a part's name carries its session's.
    uuid: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    current: () => world.current,
    consented: () => world.consent,
  };
  return { ports, recorder, server, saved, held, said, haptics, world };
}
