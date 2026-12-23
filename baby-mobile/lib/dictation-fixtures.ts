/**
 * For tests: a recorder that behaves like modules/hafa-baby-dictation, and a server that behaves like the API.
 *
 * The module runs every call and every system event on one serial queue, in the order they arrive, so a Done called
 * while a pause is still writing waits for it. A call resolves once its work is done; an event (rolled, stopped)
 * reaches JavaScript on its own, a moment later, so it can land before or after the call that caused it. Pausing,
 * stopping or a system stop closes the open part, and only a part with sound in it is kept. Nothing restarts the
 * microphone but `start` or `resume`. Any call can be held part way, and the hardware can stop with no event at all
 * (the app was suspended), so every transition can be raced.
 */
import { ApiError } from "./api";
import type { DictationPorts, NativeStop, PartInfo, RecorderEvents, RecorderPort, SavedSession, Take } from "./dictation";

export interface Gate { promise: Promise<void>; open(): void }
export function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}
/** Let every queued call, event and answer run. */
export async function settle(rounds = 6) {
  for (let index = 0; index < rounds; index++) await new Promise((resolve) => setTimeout(resolve, 0));
}

type Call = "start" | "resume" | "pause" | "stop" | "discard";
let sequence = 0;

export class FakeRecorder implements RecorderPort {
  /** Files in the module's folder, by name. */
  readonly files = new Set<string>();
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
    const held = this.holds[call], failure = this.failures[call];
    delete this.holds[call]; delete this.failures[call];
    const result = this.queue.then(async () => {
      if (held) await held.promise;
      if (failure) throw Object.assign(new Error(failure), { code: failure });
      return work();
    });
    this.queue = result.catch(() => undefined);
    return result;
  }
  private later(deliver: (events: RecorderEvents) => void) {
    setTimeout(() => { for (const events of [...this.listeners]) deliver(events); }, 0);
  }
  private openPart() {
    const name = `part-${++sequence}.m4a`;
    this.files.add(name);
    this.open = { name, uri: `file:///cache/HafaBabyDictation/${name}`, sequence, seconds: 0, continues: this.continuing };
    this.continuing = true;
  }
  /** The open part written out. One with no sound is deleted, never reported. */
  private closePart() {
    const part = this.open;
    this.open = null;
    if (!part) return;
    if (part.seconds > 0) this.parts.push({ ...part });
    else this.files.delete(part.name);
  }

  start() {
    return this.run("start", () => {
      if (this.mic !== "idle") throw Object.assign(new Error("busy"), { code: "busy" });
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
      this.closePart();
      this.openPart();
      const part = this.parts.at(-1)!;
      this.later((events) => events.rolled(part));
    });
  }
  /** A call, Siri, a route change, a reset, a stall, locking: queued behind any call on its way, as the module does. */
  systemStop(reason: NativeStop) {
    void this.queue.then(() => {
      // Paused means the mic is already off and every part written: the module leaves it paused.
      if (this.mic !== "recording") return;
      this.closePart();
      this.mic = "idle";
      const parts = [...this.parts];
      this.later((events) => events.stopped(reason, parts));
    });
  }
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

/** The API's dictation endpoint: words per part, one request at a time is checked, and a cancel really cancels. */
export class FakeServer {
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
export function fakePorts(recorder = new FakeRecorder(), server = new FakeServer()) {
  let ids = 0;
  const saved = new Map<string, SavedSession>(), held = new Map<string, number>(), said: string[] = [], haptics: string[] = [],
    world = { online: true, current: true, now: 1_000_000 };
  const ports: DictationPorts = {
    recorder,
    transcribe: (...args) => server.transcribe(...args),
    save: async (session) => { saved.set(session.id, structuredClone(session)); },
    forget: async (id) => { saved.delete(id); },
    hold: (name) => { held.set(name, (held.get(name) ?? 0) + 1); },
    release: (name) => { const count = (held.get(name) ?? 0) - 1; if (count > 0) held.set(name, count); else held.delete(name); },
    haptic: (kind) => { haptics.push(kind); },
    announce: (text) => { said.push(text); },
    online: () => world.online,
    now: () => world.now,
    uuid: () => `id-${++ids}`,
    current: () => world.current,
  };
  return { ports, recorder, server, saved, held, said, haptics, world };
}
