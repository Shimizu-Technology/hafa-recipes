/**
 * Dictation: tap the mic, talk for as long as she likes, and the words land at the end of what's already typed.
 *
 * The phone records in parts (modules/hafa-baby-dictation): it rolls to a new file every few minutes at a quiet moment,
 * between two buffers so no sound falls between files, and every closed part is complete on disk. A call, Siri, a new
 * microphone, a media services reset, locking or leaving the app stops and keeps everything; nothing ever starts the
 * microphone again but her own tap. Each finished part is sent while she keeps talking, one request at a time with its
 * own `request_id`, so Done is quick after any length, and the words come back joined in the order she spoke.
 *
 * Nothing here touches native code: the recorder, the requests and the files come in as ports (lib/dictation-native.ts),
 * so every case is exercised in lib/dictation.test.ts against a recorder that behaves like the module.
 */
import { ApiError } from "./api";
import type { Bootstrap } from "./models";

/** Mono AAC at about 32 kbps: about 4 KB a second, for timeouts. */
export const BYTES_PER_SECOND = 4000;
/** Continuous quiet this long pauses a forgotten mic and asks if she's still there. */
export const SILENCE_SECONDS = 240;
/** Average power (dBFS) under which a moment counts as quiet. A noisy room stays above it, which is fine. */
export const SILENCE_DB = -50;
/** How many level bars the waveform keeps. */
export const LEVEL_HISTORY = 48;
/** How many times a busy server's answer is waited out, for one part, before she's told. */
export const BUSY_RETRIES = 3;

/** Missing, false, AI off, or a phone without the module means no mic at all. */
export function dictationConfig(bootstrap: Bootstrap | null | undefined, supported: boolean) {
  return supported && !!bootstrap?.ai_available && bootstrap.dictation?.available === true;
}

/** 0:05, 12:34, 1:02:03. */
export function formatElapsed(total: number) {
  const seconds = Math.max(0, Math.floor(total)), h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
/** For VoiceOver: "1 hour 2 minutes", "3 minutes 5 seconds", "8 seconds". */
export function spokenElapsed(total: number) {
  const seconds = Math.max(0, Math.floor(total)), h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  const unit = (value: number, word: string) => `${value} ${word}${value === 1 ? "" : "s"}`;
  if (h) return [unit(h, "hour"), m ? unit(m, "minute") : ""].filter(Boolean).join(" ");
  if (m) return [unit(m, "minute"), s ? unit(s, "second") : ""].filter(Boolean).join(" ");
  return unit(s, "second");
}
/** "about 12 minutes of speech", for the transcribing line. */
export function speechLength(total: number) {
  const minutes = Math.round(total / 60);
  return total < 60 ? "your recording" : minutes >= 60 ? `about ${spokenElapsed(Math.round(total / 300) * 300)} of speech` : `about ${minutes} minute${minutes === 1 ? "" : "s"} of speech`;
}

/** Her words go after what's already typed, with one space or the line break she left, never in place of it. */
export function appendDictation(existing: string, addition: string) {
  const words = addition.trim();
  if (!words) return existing;
  if (!existing.trim()) return words;
  return /\s$/.test(existing) ? existing + words : `${existing} ${words}`;
}
/** Parts in the order she spoke them. One with no speech adds nothing. */
export function joinTakes(texts: readonly (string | undefined)[]) {
  return texts.map((text) => (text ?? "").trim()).filter(Boolean).join(" ");
}

/** dBFS (about -160 to 0) to 0..1, so a quiet voice still moves the bars and a shout doesn't flatten them. */
export function levelFromDb(db: number | null | undefined) {
  if (typeof db !== "number" || !Number.isFinite(db)) return 0;
  const linear = Math.min(1, Math.max(0, (db + 55) / 50));
  return Math.round(Math.sqrt(linear) * 100) / 100;
}

/** How long one part's request may take: a slow 20 KB/s upload plus the server's work. Two minutes at least, ten at most. */
export function dictationTimeoutMs(seconds: number) {
  const upload = (seconds * BYTES_PER_SECOND) / 20000, work = 60 + seconds * 0.25;
  return Math.round(Math.min(600, Math.max(120, upload + work)) * 1000);
}

export type Failure =
  | "offline" | "network" | "timeout" | "server" | "unavailable" | "consent" | "busy" | "daily_limit"
  | "too_long" | "unreadable" | "signin";
/** What went wrong with one part's request, from the API's codes (lib/api.ts `dictate`). */
export function failureOf(error: unknown): Failure {
  if (!(error instanceof ApiError)) return "network";
  switch (error.code) {
    case "ai_consent_required": return "consent";
    case "dictation_unavailable": return "unavailable";
    case "dictation_too_long": return "too_long";
    case "dictation_unreadable": return "unreadable";
    case "dictation_timeout": return "timeout";
    case "baby_ai_daily_limit": return "daily_limit";
    case "dictation_offline": return "offline";
    case "RATE_LIMITED": return "busy";
  }
  if (error.status === 401) return "signin";
  if (error.status === 403) return "consent";
  if (error.status === 413) return "too_long";
  if (error.status === 429) return "busy";
  if (error.status === 503) return "unavailable";
  if (error.status === 0) return "network";
  return "server";
}
/** Whether Try again could help: a broken or oversized part won't get better by sending it again. */
export const retryable = (failure: Failure) => failure !== "unreadable" && failure !== "too_long";
/** One plain sentence each. Every one that keeps the audio says so. */
export const failureCopy: Record<Failure, string> = {
  offline: "You’re offline. Your recording is kept here. Try again when you’re connected.",
  network: "Couldn’t reach Håfa Baby. Your recording is kept here. Try again.",
  timeout: "That took too long. Your recording is kept here. Try again.",
  server: "Couldn’t turn this into text just now. Your recording is kept here. Try again.",
  unavailable: "Voice typing is unavailable right now. Your recording is kept here. Try again later.",
  consent: "AI permission is off for this account. Turn it on in Settings, then try again. Your recording is kept here.",
  busy: "Lots of requests just now. Your recording is kept here. Try again in a moment.",
  daily_limit: "Today’s AI limit is reached. Your recording is kept here. Try again tomorrow.",
  too_long: "This recording is too long to send. Discard it and record again.",
  unreadable: "This recording couldn’t be read. Discard it and record again.",
  signin: "Sign in again to continue. Your recording is kept here.",
};

/** Something to say instead of recording, or after a recording. */
export type Notice = "denied" | "disk_full" | "start_failed" | "no_speech" | "lost" | "partial" | "consent_failed";
export const noticeCopy: Record<Notice, string> = {
  denied: "Microphone access is off for Håfa Baby. Turn it on in Settings to talk instead of typing.",
  disk_full: "Your phone is almost out of space. Free up some room to record.",
  start_failed: "The microphone didn’t start. If you’re on a call, try again after it ends.",
  no_speech: "No words came through. Try again, a little closer to the phone.",
  lost: "A recording from earlier was cut off before any of it could be saved, so it couldn’t be kept.",
  partial: "Part of your recording couldn’t be read, so it was left out. The rest is in your question.",
  consent_failed: "Couldn’t turn on AI just now. Check your connection, then tap the mic again.",
};

/** A finished part on disk, as the module reports it. */
export interface PartInfo { name: string; uri: string; sequence: number; seconds: number; continues: boolean }
export interface Take extends PartInfo {
  requestId: string;
  /** Its words once the server answered, kept in memory only, so Try again resends only what's missing. */
  text?: string;
  /** The server can't use this part (unreadable or too long): left out, and said so. */
  unusable?: Failure;
}
export type Phase = "idle" | "starting" | "recording" | "paused" | "closing" | "stopped" | "sending" | "failed" | "ready";
/** Why a recording stopped without her saying so, for the line that offers Continue. */
export type StopReason = "interrupted" | "background" | "left" | "route" | "disk" | "cancelled" | "recovered" | "error";
export type NativeStop = "interrupted" | "background" | "route" | "reset" | "stalled" | "error" | "disk";
const stopReasonOf: Record<NativeStop, StopReason> = {
  interrupted: "interrupted", background: "background", route: "route", disk: "disk", reset: "error", stalled: "error", error: "error",
};
export interface Sending {
  part: number; parts: number; stage: "uploading" | "transcribing" | "waiting";
  /** 0..1 across this recording's parts. */
  fraction: number;
  started: number; seconds: number;
  /** Waiting on a busy server: when the same request goes again. */
  until?: number;
}
export interface DictationState {
  phase: Phase;
  takes: Take[];
  pauseReason?: "user" | "silence";
  stopReason?: StopReason;
  sending?: Sending;
  failure?: Failure;
  /** Transcribe, then send the question in the same tap. */
  sendAfter: boolean;
  /** The joined words, waiting to go into the question box. */
  text?: string;
  /** A part was left out of `text`. */
  partial?: boolean;
  notice?: Notice;
  /** No signal when she started. Recording still works; the words come when it's back. */
  offlineStart?: boolean;
  /** Recovered after the app closed mid-talk: the last bit may be missing. */
  cut?: boolean;
}
export const idleState: DictationState = { phase: "idle", takes: [], sendAfter: false };
/** The finished parts' seconds. While recording, the meter has the live clock. */
export const totalSeconds = (state: Pick<DictationState, "takes">) => state.takes.reduce((sum, take) => sum + take.seconds, 0);
/** Something here is hers and would be lost: the screen locks its chat switches while this is true. */
export const holdsAudio = (state: DictationState) => state.phase !== "idle" && state.phase !== "ready" || state.takes.length > 0;

/** The live level bars and clock, kept apart from the state so only the bar redraws as she talks. */
export interface Meter { levels: number[]; seconds: number }
export class MeterStore {
  private value: Meter = { levels: [], seconds: 0 };
  private listeners = new Set<() => void>();
  get = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  set(next: Meter) { this.value = next; for (const listener of this.listeners) listener(); }
}

export interface RecorderEvents {
  rolled(part: PartInfo): void;
  level(db: number, seconds: number): void;
  stopped(reason: NativeStop, parts: PartInfo[]): void;
}
/** The phone's recorder (modules/hafa-baby-dictation): one for the app, so one screen owns it at a time. */
export interface RecorderPort {
  permission(): "granted" | "denied" | "undetermined";
  requestPermission(): Promise<boolean>;
  /** Rejects with a code: busy, disk_full or start_failed. */
  start(): Promise<void>;
  resume(): Promise<void>;
  /** Each resolves once the parts are written out in full, with every part of this recording. */
  pause(): Promise<PartInfo[]>;
  stop(): Promise<PartInfo[]>;
  /** Stops and deletes every file of the recording it holds. */
  discard(): Promise<void>;
  state(): "idle" | "recording" | "paused";
  remove(names: string[]): Promise<void>;
  listen(events: RecorderEvents): () => void;
}
/** What's kept on disk so a recording outlives the app being closed (lib/dictation-files.ts). Never words. */
export interface SavedSession {
  v: 2; id: string; owner: string; child: string | null;
  takes: Pick<Take, "requestId" | "name" | "seconds" | "sequence" | "continues">[];
  /** Still recording when this was written: if the app closed now, the open part is lost. */
  recording?: boolean;
  lost?: boolean;
}
export interface DictationPorts {
  recorder: RecorderPort;
  transcribe(take: Take, progress: (sent: number, total: number) => void, signal: AbortSignal, timeoutMs: number): Promise<string>;
  save(session: SavedSession): Promise<void>;
  forget(id: string): Promise<void>;
  /** Files a live screen holds, which a sweep must leave alone even before they're in a saved session. */
  hold(name: string): void;
  release(name: string): void;
  haptic(kind: "start" | "stop" | "added"): void;
  announce(text: string): void;
  online(): boolean;
  now(): number;
  uuid(): string;
  /** Still the same signed-in account: nothing is saved for one that has left. */
  current(): boolean;
}

/** A wait that ends early, answering false, when the request is cancelled. */
const rest = (ms: number, signal: AbortSignal) => new Promise<boolean>((resolve) => {
  if (signal.aborted) return resolve(false);
  if (ms <= 0) return resolve(true);
  const stop = () => { clearTimeout(timer); resolve(false); }, timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(true); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});

/** The API takes one dictation request per account at a time, and a busy server's wait applies to the next part too. */
let line: Promise<unknown> = Promise.resolve(), notBefore = 0;
function inLine<T>(work: () => Promise<T>) {
  const run = line.then(work, work);
  line = run.catch(() => undefined);
  return run;
}
/** The screen whose recording the phone holds. Its events go to that screen only. */
let owner: DictationController | null = null;
/** For tests: forget the line, the wait and the owner. */
export function resetDictationLine() { line = Promise.resolve(); notBefore = 0; owner = null; }

/**
 * One screen's dictation, for one account and child. Every method is safe to call twice or out of turn: a double tap,
 * or a call landing mid-start, does nothing extra. `epoch` moves on at every start, discard, cancel or dispose, so an
 * answer or a part for an earlier recording never lands.
 */
export class DictationController {
  state: DictationState = idleState;
  readonly meter = new MeterStore();
  readonly id: string;
  private listeners = new Set<(state: DictationState) => void>();
  private epoch = 0;
  private disposed = false;
  private base = 0;
  private quietSince: number | null = null;
  private upload: AbortController | undefined;
  private early = new AbortController();
  private inflight = new Map<string, Promise<void>>();
  /** The phone writing out the last parts, for a screen closing meanwhile to wait on. */
  private closing: Promise<PartInfo[]> | null = null;
  private unlisten: () => void;

  constructor(private ports: DictationPorts, private owner: string, private child: string | null) {
    this.id = ports.uuid();
    this.unlisten = ports.recorder.listen({
      rolled: (part) => { if (this.mine()) this.onRolled(part); },
      level: (db, seconds) => { if (this.mine()) this.onLevel(db, seconds); },
      stopped: (reason, parts) => { if (this.mine()) this.onStopped(reason, parts); },
    });
  }
  subscribe(listener: (state: DictationState) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private set(next: Partial<DictationState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener(this.state);
  }
  private mine() { return owner === this && !this.disposed; }
  private alive(epoch: number) { return !this.disposed && epoch === this.epoch; }
  private persist() {
    if (!this.ports.current()) return Promise.resolve();
    const takes = this.state.takes.map(({ requestId, name, seconds, sequence, continues }) => ({ requestId, name, seconds, sequence, continues })),
      recording = ["starting", "recording", "paused"].includes(this.state.phase);
    return (takes.length || recording ? this.ports.save({ v: 2, id: this.id, owner: this.owner, child: this.child, takes, ...(recording ? { recording } : {}) })
      : this.ports.forget(this.id)).catch(() => undefined);
  }
  /** New parts in, by name, in the order spoken. Answers the ones that weren't known yet. */
  private addParts(parts: PartInfo[]) {
    const known = new Set(this.state.takes.map((take) => take.name)), added: Take[] = [];
    for (const part of parts) {
      if (known.has(part.name)) continue;
      this.ports.hold(part.name);
      known.add(part.name);
      added.push({ ...part, requestId: this.ports.uuid() });
    }
    if (added.length) this.set({ takes: [...this.state.takes, ...added].sort((a, b) => a.sequence - b.sequence) });
    return added;
  }

  /** Start, or Continue after a stop: more parts after any already kept. */
  start() {
    const { phase } = this.state;
    if (this.disposed || (phase !== "idle" && phase !== "stopped")) return Promise.resolve();
    // A start called off a moment ago may still be letting go of its microphone: this one waits for that.
    const before = this.starting, run = this.begin(before);
    this.starting = run.catch(() => undefined);
    return run;
  }
  private starting: Promise<void> = Promise.resolve();
  private async begin(before: Promise<void>) {
    const epoch = ++this.epoch, previous = this.state;
    this.set({ phase: "starting", notice: undefined, failure: undefined, stopReason: undefined, pauseReason: undefined, cut: undefined });
    await before;
    if (!this.alive(epoch) || this.state.phase !== "starting") return;
    const back = (notice: Notice) => {
      if (!this.alive(epoch)) return;
      if (owner === this) owner = null;
      this.set({ ...previous, phase: previous.takes.length ? "stopped" : "idle", notice });
      this.ports.announce(noticeCopy[notice]);
    };
    let permission = this.ports.recorder.permission();
    if (permission === "undetermined") permission = (await this.ports.recorder.requestPermission().catch(() => false)) ? "granted" : "denied";
    if (!this.alive(epoch) || this.state.phase !== "starting") return;
    if (permission !== "granted") return back("denied");
    if (owner && owner !== this) return back("start_failed");
    owner = this;
    try { await this.ports.recorder.start(); } catch (error) {
      return back((error as { code?: string } | null)?.code === "disk_full" ? "disk_full" : "start_failed");
    }
    if (!this.alive(epoch) || this.state.phase !== "starting") {
      // Cancelled or left while the mic was starting: stop it and keep nothing of it.
      if (owner === this) owner = null;
      await this.ports.recorder.discard().catch(() => undefined);
      return;
    }
    this.base = totalSeconds(this.state);
    this.quietSince = null;
    this.meter.set({ levels: [], seconds: this.base });
    this.set({ phase: "recording", offlineStart: !this.ports.online() });
    void this.persist();
    this.ports.haptic("start");
    this.ports.announce(previous.takes.length ? "Recording again. Your earlier part is kept." : "Recording. Tap Done when you’ve finished.");
  }

  private onLevel(db: number, seconds: number) {
    if (this.state.phase !== "recording") return;
    this.meter.set({ levels: [...this.meter.get().levels, levelFromDb(db)].slice(-LEVEL_HISTORY), seconds: this.base + seconds });
    // The recording's own clock, so a level that arrives late still counts where it was heard.
    if (db < SILENCE_DB) this.quietSince ??= seconds; else this.quietSince = null;
    if (this.quietSince !== null && seconds - this.quietSince >= SILENCE_SECONDS) void this.pause("silence");
  }
  private onRolled(part: PartInfo) {
    if (!["recording", "paused", "closing"].includes(this.state.phase)) return;
    for (const take of this.addParts([part])) this.sendEarly(take);
    void this.persist();
  }
  private onStopped(reason: NativeStop, parts: PartInfo[]) {
    this.addParts(parts).forEach((take) => this.sendEarly(take));
    // Done or Stop already on its way: that path decides what comes next.
    if (this.state.phase !== "recording" && this.state.phase !== "paused") return;
    owner = null;
    this.set({ phase: "stopped", stopReason: stopReasonOf[reason], pauseReason: undefined });
    void this.persist();
    this.ports.haptic("stop");
    this.ports.announce("Recording stopped and kept. Continue, use it, or discard it.");
  }

  /** Pause: the microphone goes off and the part so far is written out. Only Resume turns it back on. */
  async pause(reason: "user" | "silence" = "user") {
    if (this.state.phase !== "recording") return;
    const epoch = this.epoch;
    this.set({ phase: "paused", pauseReason: reason });
    this.ports.haptic("stop");
    this.ports.announce(reason === "silence" ? "Still there? Recording paused after a long quiet. Everything is kept." : "Recording paused.");
    const parts = await this.ports.recorder.pause().catch(() => [] as PartInfo[]);
    if (!this.alive(epoch)) return;
    this.addParts(parts).forEach((take) => this.sendEarly(take));
    void this.persist();
  }
  async resume() {
    if (this.state.phase !== "paused") return;
    const epoch = this.epoch;
    this.quietSince = null;
    this.set({ phase: "recording", pauseReason: undefined });
    try { await this.ports.recorder.resume(); } catch {
      if (!this.alive(epoch) || (this.state.phase as Phase) !== "recording") return;
      owner = null;
      this.set({ phase: "stopped", stopReason: "error", notice: "start_failed" });
      return void this.ports.announce(noticeCopy.start_failed);
    }
    if (!this.alive(epoch)) return;
    this.ports.haptic("start");
    this.ports.announce("Recording.");
  }

  /**
   * Every part written out and the recording over. `closing` is set at once, so a second Done, a Stop or a system stop
   * meanwhile does nothing but hand in its parts. False if a discard came first.
   */
  private async close() {
    const was = this.state.phase, epoch = this.epoch;
    this.set({ phase: "closing", pauseReason: undefined });
    if (was !== "recording" && was !== "paused") return true;
    const closing = this.closing = this.ports.recorder.stop().catch(() => [] as PartInfo[]), parts = await closing;
    if (this.closing === closing) this.closing = null;
    if (!this.alive(epoch)) return false;
    if (owner === this) owner = null;
    this.addParts(parts);
    if (was === "recording") this.ports.haptic("stop");
    return true;
  }
  /** Stopped by leaving the screen: finalised and kept, with Continue on return. */
  async stop(reason: StopReason) {
    if (this.state.phase !== "recording" && this.state.phase !== "paused") return;
    if (!(await this.close())) return;
    this.state.takes.forEach((take) => this.sendEarly(take));
    this.set({ phase: "stopped", stopReason: reason });
    void this.persist();
    this.ports.announce("Recording stopped and kept. Continue, use it, or discard it.");
  }
  /** Done (`sendAfter` false) or Send now (true). */
  async finish(sendAfter: boolean) {
    const { phase } = this.state;
    if (phase !== "recording" && phase !== "paused" && phase !== "stopped") return;
    this.set({ sendAfter });
    if (!(await this.close())) return;
    void this.persist();
    await this.transcribe();
  }
  /** Failed, with the audio kept: the same parts, the same request IDs. */
  retry() {
    if (this.state.phase !== "failed" || !this.state.failure || !retryable(this.state.failure)) return;
    void this.transcribe();
  }

  /** One part's request, in the account's line, waiting out a busy server as it asks. Null when cancelled. */
  private async request(take: Take, signal: AbortSignal, report: (stage: Sending["stage"], fraction: number, until?: number) => void) {
    for (let busy = 0; ; busy++) {
      try {
        return await inLine(async () => {
          if (!(await rest(notBefore - this.ports.now(), signal))) return null;
          return this.ports.transcribe(take, (sent, total) => {
            if (!signal.aborted) report(total && sent >= total ? "transcribing" : "uploading", total ? Math.min(1, sent / total) : 0);
          }, signal, dictationTimeoutMs(take.seconds));
        });
      } catch (error) {
        if (signal.aborted) return null;
        if (!(error instanceof ApiError && error.code === "RATE_LIMITED") || busy >= BUSY_RETRIES) throw error;
        const seconds = (error.detail as { retryAfter?: number } | undefined)?.retryAfter ?? 5;
        notBefore = this.ports.now() + seconds * 1000;
        report("waiting", 0, notBefore);
      }
    }
  }
  private setTake(requestId: string, change: Partial<Take>) {
    this.state = { ...this.state, takes: this.state.takes.map((item) => item.requestId === requestId ? { ...item, ...change } : item) };
  }
  /** A finished part goes now, so the words are mostly back by the time she taps Done. */
  private sendEarly(take: Take) {
    if (!this.ports.online() || take.text !== undefined || take.unusable || this.inflight.has(take.requestId)) return;
    const epoch = this.epoch, signal = this.early.signal;
    const run = (async () => {
      try {
        const text = await this.request(take, signal, () => undefined);
        if (text !== null && this.alive(epoch) && !signal.aborted) this.setTake(take.requestId, { text });
      } catch (error) {
        if (!this.alive(epoch) || signal.aborted) return;
        if (error instanceof ApiError && error.code === "dictation_no_speech") this.setTake(take.requestId, { text: "" });
        else if (!retryable(failureOf(error))) this.setTake(take.requestId, { unusable: failureOf(error) });
        // Anything else is left for Done, which sends the same request again.
      }
    })();
    this.inflight.set(take.requestId, run);
    void run.finally(() => { if (this.inflight.get(take.requestId) === run) this.inflight.delete(take.requestId); });
  }
  private dropEarly() { this.early.abort(); this.early = new AbortController(); }

  private async transcribe() {
    const epoch = this.epoch, takes = this.state.takes;
    if (!takes.length) {
      this.set({ ...idleState, notice: "no_speech" });
      return void this.ports.announce(noticeCopy.no_speech);
    }
    if (!this.ports.online() && takes.some((take) => take.text === undefined && !take.unusable)) {
      this.set({ phase: "failed", failure: "offline", sending: undefined });
      return void this.ports.announce(failureCopy.offline);
    }
    const abort = this.upload = new AbortController();
    this.set({ phase: "sending", failure: undefined, notice: undefined });
    this.ports.announce("Turning your recording into text.");
    // Parts rolled on or resumed without a stop are one recording to her: progress and "Part n of m" count those.
    const groups: Take[][] = [];
    for (const take of takes) if (take.continues && groups.length) groups.at(-1)!.push(take); else groups.push([take]);
    for (const [index, group] of groups.entries()) {
      const seconds = group.reduce((sum, take) => sum + take.seconds, 0), started = this.ports.now();
      let done = 0;
      const show = (stage: Sending["stage"], fraction: number, until?: number) => {
        if (!this.alive(epoch) || abort.signal.aborted) return;
        this.set({ sending: { part: index + 1, parts: groups.length, stage, fraction, started, seconds, ...(until ? { until } : {}) } });
      };
      for (const take of group) {
        const share = seconds ? take.seconds / seconds : 1 / group.length;
        const current = () => this.state.takes.find((item) => item.requestId === take.requestId);
        const early = this.inflight.get(take.requestId);
        if (early) {
          // Already on its way from while she was talking: wait for it rather than send it twice.
          show("transcribing", done);
          await early;
          if (!this.alive(epoch) || abort.signal.aborted) return;
        }
        if (current()?.text !== undefined || current()?.unusable) { done += share; continue; }
        show("uploading", done);
        try {
          const text = await this.request(take, abort.signal, (stage, fraction, until) => show(stage, done + fraction * share, until));
          if (text === null || !this.alive(epoch) || abort.signal.aborted) return;
          this.setTake(take.requestId, { text });
        } catch (error) {
          if (!this.alive(epoch) || abort.signal.aborted) return;
          const failure = failureOf(error);
          if (error instanceof ApiError && error.code === "dictation_no_speech") this.setTake(take.requestId, { text: "" });
          // A part the server can't use is left out; the parts that worked still count.
          else if (!retryable(failure)) this.setTake(take.requestId, { unusable: failure });
          else {
            this.upload = undefined;
            this.set({ phase: "failed", failure, sending: undefined });
            return void this.ports.announce(failureCopy[failure]);
          }
        }
        done += share;
      }
    }
    this.upload = undefined;
    const text = joinTakes(this.state.takes.filter((take) => !take.unusable).map((take) => take.text)),
      unusable = this.state.takes.find((take) => take.unusable)?.unusable;
    if (!text) {
      if (unusable) {
        this.set({ phase: "failed", failure: unusable, sending: undefined });
        return void this.ports.announce(failureCopy[unusable]);
      }
      await this.clear();
      if (!this.alive(epoch)) return;
      this.set({ ...idleState, notice: "no_speech" });
      return void this.ports.announce(noticeCopy.no_speech);
    }
    this.set({ phase: "ready", text, partial: !!unusable, sending: undefined });
  }
  /** The words are in the question box: the audio goes. */
  async delivered() {
    if (this.state.phase !== "ready") return;
    const { takes, sendAfter, partial } = this.state;
    // Idle at once, so the same words can't be handed over twice.
    this.set({ ...idleState, ...(partial ? { notice: "partial" as const } : {}) });
    this.ports.haptic("added");
    this.ports.announce(partial ? noticeCopy.partial : sendAfter ? "Added to your question." : "Added to your question. Edit it, then send.");
    await this.clear(takes);
  }
  /**
   * Cancel. While recording it's a discard (the screen asks first for a long one), and parts not yet sent never go.
   * While transcribing it stops the requests and keeps the recording, so a mistaken tap loses nothing.
   */
  async cancel() {
    if (this.state.phase === "sending") {
      this.upload?.abort(); this.upload = undefined; this.epoch++; this.dropEarly();
      this.set({ phase: "stopped", stopReason: "cancelled", sending: undefined, sendAfter: false });
      return void this.ports.announce("Stopped. Your recording is kept.");
    }
    await this.discard();
  }
  /** Everything goes: the microphone, every part, every request still to go, and every word already back. */
  async discard() {
    if (this.state.phase === "idle" && !this.state.takes.length) return void this.set({ notice: undefined });
    this.epoch++;
    this.upload?.abort(); this.upload = undefined; this.dropEarly();
    const takes = this.state.takes, held = owner === this;
    this.set({ ...idleState });
    if (held) {
      owner = null;
      await this.ports.recorder.discard().catch(() => undefined);
    }
    await this.clear(takes);
    this.ports.announce("Recording discarded.");
  }
  private async clear(takes = this.state.takes) {
    if (this.state.takes === takes) this.state = { ...this.state, takes: [] };
    takes.forEach((take) => this.ports.release(take.name));
    if (takes.length) await this.ports.recorder.remove(takes.map((take) => take.name)).catch(() => undefined);
    await this.ports.forget(this.id).catch(() => undefined);
  }
  dismissNotice() { if (this.state.notice) this.set({ notice: undefined }); }
  notify(notice: Notice) { this.set({ notice }); }

  /** She left this screen: finalised and kept. Still starting, the start is called off. */
  leave() {
    if (this.state.phase === "starting") {
      this.epoch++;
      return void this.set({ phase: this.state.takes.length ? "stopped" : "idle" });
    }
    void this.stop("left");
  }
  /**
   * Back in the foreground: if the phone stopped the recording while this screen couldn't hear (the app was suspended),
   * take what it kept.
   */
  async sync() {
    if (!this.mine() || (this.state.phase !== "recording" && this.state.phase !== "paused") || this.ports.recorder.state() !== "idle") return;
    const parts = await this.ports.recorder.stop().catch(() => [] as PartInfo[]);
    if (this.mine()) this.onStopped("background", parts);
  }

  /** A recording kept from before (the app was closed, or this screen was), offered as if just stopped. */
  adopt(saved: SavedSession, uri: (name: string) => string) {
    if (this.disposed || this.state.phase !== "idle" || this.state.takes.length || !saved.takes.length) return false;
    const takes = saved.takes.map((take) => ({ ...take, uri: uri(take.name) })).sort((a, b) => a.sequence - b.sequence);
    takes.forEach((take) => this.ports.hold(take.name));
    this.set({ ...idleState, phase: "stopped", stopReason: "recovered", takes, ...(saved.lost || saved.recording ? { cut: true } : {}) });
    void this.persist().then(() => saved.id !== this.id ? this.ports.forget(saved.id) : undefined).catch(() => undefined);
    return true;
  }

  /**
   * The screen is going away. "keep": finalise and leave the parts on disk for the next Ask screen of this account and
   * child. "discard": another account or child, signed out, or AI permission withdrawn, so nothing is kept.
   */
  async dispose(mode: "keep" | "discard") {
    if (this.disposed) return;
    if (mode === "discard") await this.discard();
    else {
      this.upload?.abort(); this.upload = undefined; this.dropEarly();
      const { phase } = this.state, closing = this.closing;
      // Nothing under way lands from here: a start still going calls itself off, and Done on its way sends nothing.
      this.epoch++;
      if (phase === "starting") this.set({ phase: this.state.takes.length ? "stopped" : "idle" });
      else if ((phase === "recording" || phase === "paused") && owner === this) this.addParts(await this.ports.recorder.stop().catch(() => [] as PartInfo[]));
      // Done on its way as the screen goes: its parts are kept for next time, its words aren't waited for.
      else if (closing) this.addParts(await closing);
      if (owner === this) owner = null;
      if (["recording", "paused", "closing", "sending"].includes(this.state.phase)) this.set({ phase: "stopped", sending: undefined });
      await this.persist();
      this.state.takes.forEach((take) => this.ports.release(take.name));
    }
    this.disposed = true;
    if (owner === this) owner = null;
    this.unlisten();
    this.listeners.clear();
  }
}
