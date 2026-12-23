/**
 * Dictation: tap the mic, talk for as long as she likes, and the words land at the end of what's already typed.
 *
 * One session is one or more takes, in order. A take is one continuous recording, sent whole to
 * `POST /dictation` with its own `request_id` (the server splits, transcribes and joins it, so no words fall in a gap).
 * A take ends when she's done, or when something outside her control stops the microphone (a call, Siri, the lock
 * button, leaving the app, the safety ceiling). What was recorded is finalised and kept, and Continue starts the next
 * take, so the text still comes back as one, in the order she spoke.
 *
 * On iOS a long talk is also saved as it goes: after about three minutes the open take rolls into a new one at the next
 * pause, so a crash or a dead battery loses at most the last few minutes (see `rollDue` and `RecorderPort.roll`). She
 * never sees it: the bar, the clock, haptics, VoiceOver and the audio session stay as they were. Each finished part is
 * sent while she keeps talking, one request at a time, so Done is quick after a long talk.
 *
 * Nothing here touches native code: the recorder, the upload and the files come in as ports (lib/dictation-native.ts),
 * so every case below is exercised in lib/dictation.test.ts.
 */
import { ApiError } from "./api";
import type { Bootstrap } from "./models";

/** Mono AAC at 32 kbps and 22.05 kHz: about 14 MB an hour, still above the 16 kHz that speech-to-text listens at. */
export const DICTATION_BIT_RATE = 32000;
export const DICTATION_SAMPLE_RATE = 22050;
/** The API's own ceiling for one take when bootstrap doesn't say. Only a guard for a forgotten mic, never shown as a limit. */
export const DEFAULT_TAKE_SECONDS = 7200;
/** Said only this close to the ceiling. */
export const CEILING_WARNING_SECONDS = 120;
/** Continuous quiet this long pauses a forgotten mic and asks if she's still there. */
export const SILENCE_SECONDS = 240;
/** Average power (dBFS) under which a moment counts as quiet. A noisy room stays above it, which is fine. */
export const SILENCE_DB = -50;
/** Two hours of audio is about 29 MB; this leaves the phone room to keep working. */
export const MIN_FREE_BYTES = 100 * 1024 * 1024;
/** How many level bars the waveform keeps. */
export const LEVEL_HISTORY = 48;
export const TICK_MS = 100;

/** A part rolls at the first pause after this long... */
export const ROLL_AFTER_SECONDS = 180;
/** ...or, with no pause by now, at the quietest moment of the last few seconds... */
export const ROLL_FORCE_SECONDS = 300;
/** ...and by now in any case. */
export const ROLL_LAST_SECONDS = 330;
/** The room's level is read from the last 30 s of ticks; a pause is half a second well under it. */
const ROOM_TICKS = 300, PAUSE_TICKS = 5, FORCE_TICKS = 100;
/**
 * Whether the open part should roll now. A pause is half a second of quiet relative to this room: under its usual
 * floor (10th percentile), where speech stands clear of it, or plain silence. In steady noise with no clear pause it
 * waits for the forced point and takes the quietest moment it can find. `dbs` is the level at each tick, oldest first.
 */
export function rollDue(partSeconds: number, dbs: readonly number[]) {
  if (partSeconds >= ROLL_LAST_SECONDS) return true;
  if (partSeconds < ROLL_AFTER_SECONDS || dbs.length < PAUSE_TICKS) return false;
  const room = [...dbs.slice(-ROOM_TICKS)].sort((a, b) => a - b),
    floor = room[Math.floor(room.length * 0.1)]!, top = room[Math.floor(room.length * 0.9)]!;
  const quiet = (db: number) => db < SILENCE_DB || (top - floor >= 10 && db <= floor + 6);
  if (dbs.slice(-PAUSE_TICKS).every(quiet)) return true;
  if (partSeconds < ROLL_FORCE_SECONDS) return false;
  return dbs.at(-1)! <= Math.min(...dbs.slice(-FORCE_TICKS)) + 1;
}

export interface DictationConfig { maxSeconds: number; maxBytes?: number }
/** Missing, false or AI off means no mic at all, so an app with this code is safe before the API has the route. */
export function dictationConfig(bootstrap: Bootstrap | null | undefined): DictationConfig | null {
  const offer = bootstrap?.dictation;
  if (!bootstrap?.ai_available || !offer || offer.available !== true) return null;
  const maxSeconds = typeof offer.max_seconds === "number" && offer.max_seconds > 0 ? offer.max_seconds : DEFAULT_TAKE_SECONDS;
  return { maxSeconds, ...(typeof offer.max_bytes === "number" && offer.max_bytes > 0 ? { maxBytes: offer.max_bytes } : {}) };
}
/** One take stops here, whichever comes first: the server's seconds, or 90% of its bytes at our bit rate. */
export function takeCeiling(config: DictationConfig) {
  const byBytes = config.maxBytes ? Math.floor((config.maxBytes * 0.9) / (DICTATION_BIT_RATE / 8)) : Infinity;
  return Math.max(60, Math.min(config.maxSeconds, byBytes));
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
/** Takes in the order she spoke them. One with no speech adds nothing. */
export function joinTakes(texts: readonly (string | undefined)[]) {
  return texts.map((text) => (text ?? "").trim()).filter(Boolean).join(" ");
}

/** dBFS (about -160 to 0) to 0..1, so a quiet voice still moves the bars and a shout doesn't flatten them. */
export function levelFromDb(db: number | null | undefined) {
  if (typeof db !== "number" || !Number.isFinite(db)) return 0;
  const linear = Math.min(1, Math.max(0, (db + 55) / 50));
  return Math.round(Math.sqrt(linear) * 100) / 100;
}

/**
 * How long one take's request may take: room to upload at a slow 20 KB/s, plus the server's work, which grows with
 * length (it splits and transcribes in parallel). Two minutes at least, 45 at most. Counts only while the app is open.
 */
export function dictationTimeoutMs(seconds: number, bytes: number) {
  const upload = bytes / 20000, work = 60 + seconds * 0.25;
  return Math.round(Math.min(45 * 60, Math.max(120, upload + work)) * 1000);
}

export type Failure =
  | "offline" | "network" | "timeout" | "server" | "unavailable" | "consent" | "busy" | "daily_limit"
  | "too_long" | "unreadable" | "signin";
/** What went wrong with one take's request, from the API's codes (lib/api.ts `dictate`). */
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
/** Whether Try again could help: a broken or oversized file won't get better by sending it again. */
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
  too_long: "This recording is too long to send. Discard it and record in shorter parts.",
  unreadable: "This recording couldn’t be read. Discard it and record again.",
  signin: "Sign in again to continue. Your recording is kept here.",
};

/** Something to say instead of recording, or after a recording that came to nothing. */
export type Notice = "denied" | "disk_full" | "start_failed" | "no_speech" | "lost";
export const noticeCopy: Record<Notice, string> = {
  denied: "Microphone access is off for Håfa Baby. Turn it on in Settings to talk instead of typing.",
  disk_full: "Your phone is almost out of space. Free up some room to record.",
  start_failed: "The microphone didn’t start. If you’re on a call, try again after it ends.",
  no_speech: "No words came through. Try again, a little closer to the phone.",
  lost: "A recording from earlier was cut off before it could be saved, so it couldn’t be kept.",
};

export interface Take {
  requestId: string;
  /** The recorder's file URI. */
  uri: string;
  seconds: number;
  /** Written out in full: the recorder stopped and the file is complete. */
  finalized: boolean;
  /** Its words once the server answered, kept in memory only, so Try again resends only what's missing. */
  text?: string;
  /** Rolled on from the take before without a break: one recording to her, saved in parts. */
  continues?: boolean;
}
export type Phase = "idle" | "starting" | "recording" | "paused" | "stopped" | "sending" | "failed" | "ready";
/** Why a recording stopped without her saying so, for the line that offers Continue. */
export type StopReason = "interrupted" | "background" | "left" | "ceiling" | "cancelled" | "recovered" | "error";
export interface Sending {
  part: number; parts: number; stage: "uploading" | "transcribing" | "waiting"; sent: number; total: number; started: number; seconds: number;
  /** Waiting on a busy server: when the same request goes again. */
  until?: number;
}
/** How many times a busy server's answer is waited out before she's told. */
export const BUSY_RETRIES = 3;
/** A wait that ends early, answering false, when the request is cancelled. */
const rest = (ms: number, signal: AbortSignal) => new Promise<boolean>((resolve) => {
  if (signal.aborted) return resolve(false);
  const stop = () => { clearTimeout(timer); resolve(false); }, timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(true); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});
export interface DictationState {
  phase: Phase;
  takes: Take[];
  /** Seconds in the take that's open now (recording or paused). */
  current: number;
  levels: number[];
  pauseReason?: "user" | "silence";
  stopReason?: StopReason;
  nearCeiling: boolean;
  sending?: Sending;
  failure?: Failure;
  /** Transcribe, then send the question in the same tap. */
  sendAfter: boolean;
  /** The joined words, waiting to go into the question box. */
  text?: string;
  notice?: Notice;
  /** No signal when she started. Recording still works; the words come when it's back. */
  offlineStart?: boolean;
  /** Recovered after the app closed mid-talk: the last bit may be missing. */
  cut?: boolean;
}
export const idleState: DictationState = { phase: "idle", takes: [], current: 0, levels: [], nearCeiling: false, sendAfter: false };
/** All the speech so far, open take included. */
export const totalSeconds = (state: Pick<DictationState, "takes" | "current" | "phase">) =>
  state.takes.reduce((sum, take) => sum + (take.finalized ? take.seconds : 0), 0) + (state.phase === "recording" || state.phase === "paused" ? state.current : 0);
/** Something here is hers and would be lost: the screen locks its chat switches while this is true. */
export const holdsAudio = (state: DictationState) => state.phase !== "idle" && state.phase !== "ready" || state.takes.length > 0;

export interface Permission { granted: boolean; canAskAgain: boolean }
export interface RecorderStatus { recording: boolean; seconds: number; db: number | null }
export interface RecorderPort {
  permission(): Promise<Permission>;
  requestPermission(): Promise<Permission>;
  /** Sets the audio session for recording, prepares a new file and starts. Resolves to the file's URI. */
  begin(): Promise<string>;
  pause(): void;
  resume(): void;
  /** Stops the open take and writes the file out in full. */
  finish(): Promise<void>;
  status(): RecorderStatus;
  /** Gives the audio session back, so music or a podcast she had on carries on. */
  end(): Promise<void>;
  /** The recorder hit an error by itself (media services reset, encoder failure). */
  onError(listener: () => void): () => void;
  /**
   * iOS only. Starts a new file alongside the open one and, once the new one is taking sound, stops and writes out the
   * old one, so no moment falls between them (the two overlap by a fraction of a second). Resolves to the new file and
   * the old one's length less the overlap; or null, with the old recorder untouched, if `abort` turned true first or the
   * new one didn't start. Nothing about the audio session, haptics or the screen changes.
   */
  roll?(abort: () => boolean): Promise<{ uri: string; seconds: number } | null>;
  /** Gets the next file ready a little before a roll, so the overlap is short. */
  prepareNext?(): void;
}
/** What's kept on disk so a recording outlives the app being closed (lib/dictation-files.ts). */
export interface SavedSession { v: 1; id: string; owner: string; child: string | null; takes: Pick<Take, "requestId" | "uri" | "seconds" | "finalized" | "continues">[]; lost?: boolean }
export interface DictationPorts {
  recorder: RecorderPort;
  transcribe(take: Take, progress: (sent: number, total: number) => void, signal: AbortSignal, timeoutMs: number): Promise<string>;
  /** Bytes, or null when it can't be read. */
  size(uri: string): Promise<number | null>;
  remove(uri: string): Promise<void>;
  freeBytes(): Promise<number | null>;
  save(session: SavedSession): Promise<void>;
  forget(id: string): Promise<void>;
  keepAwake(on: boolean): void;
  haptic(kind: "start" | "stop" | "added"): void;
  announce(text: string): void;
  online(): boolean;
  now(): number;
  uuid(): string;
  /** Still the same signed-in account: nothing is saved for one that has left. */
  current(): boolean;
}

/**
 * One screen's dictation, for one account and child. Every method is safe to call twice or out of turn: a double
 * tap, or a call landing mid-start, does nothing extra. `epoch` moves on at every discard or dispose, so an answer for
 * an earlier recording never lands.
 */
export class DictationController {
  state: DictationState = idleState;
  private listeners = new Set<(state: DictationState) => void>();
  private epoch = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private quietSince: number | null = null;
  private expectRecording = false;
  /** When the recorder last started, so its first moments of reporting "not recording yet" aren't read as a call. */
  private since = 0;
  private upload: AbortController | undefined;
  private offError: (() => void) | undefined;
  private disposed = false;
  /** Levels since the take opened, for finding a pause to roll at. */
  private dbs: number[] = [];
  private rolling: Promise<void> | null = null;
  private stopRoll = false;
  private canRoll: boolean;
  private prepared = false;
  /** Parts sent while she talks: one request at a time (the API takes one per account), dropped at Cancel or discard. */
  private early: Promise<void> = Promise.resolve();
  private earlyAbort = new AbortController();
  private inflight = new Map<string, Promise<void>>();
  readonly id: string;

  constructor(private ports: DictationPorts, private owner: string, private child: string | null, private ceiling: number) {
    this.id = ports.uuid();
    this.canRoll = !!ports.recorder.roll;
  }
  subscribe(listener: (state: DictationState) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private set(next: Partial<DictationState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener(this.state);
  }
  private alive(epoch: number) { return !this.disposed && epoch === this.epoch; }
  private persist() {
    const takes = this.state.takes.map(({ requestId, uri, seconds, finalized, continues }) => ({ requestId, uri, seconds, finalized, ...(continues ? { continues } : {}) }));
    if (!this.ports.current()) return Promise.resolve();
    return (takes.length ? this.ports.save({ v: 1, id: this.id, owner: this.owner, child: this.child, takes }) : this.ports.forget(this.id))
      .catch(() => undefined);
  }

  /** Start, or Continue after a stop: a new take after any already kept. */
  async start() {
    const { phase } = this.state;
    if (this.disposed || (phase !== "idle" && phase !== "stopped")) return;
    const epoch = this.epoch, previous = this.state;
    this.set({ phase: "starting", notice: undefined, failure: undefined, stopReason: undefined, pauseReason: undefined, cut: undefined });
    const back = (notice: Notice) => {
      if (!this.alive(epoch)) return;
      this.set({ ...previous, phase: previous.takes.length ? "stopped" : "idle", notice });
      this.ports.announce(noticeCopy[notice]);
    };
    const free = await this.ports.freeBytes().catch(() => null);
    if (!this.alive(epoch)) return;
    if (free !== null && free < MIN_FREE_BYTES) return back("disk_full");
    let permission = await this.ports.recorder.permission().catch(() => ({ granted: false, canAskAgain: true }));
    if (!permission.granted && permission.canAskAgain) permission = await this.ports.recorder.requestPermission().catch(() => ({ granted: false, canAskAgain: false }));
    if (!this.alive(epoch)) return;
    if (!permission.granted) return back("denied");
    let uri: string;
    try { uri = await this.ports.recorder.begin(); } catch {
      await this.ports.recorder.end().catch(() => undefined);
      return back("start_failed");
    }
    if (!this.alive(epoch) || this.state.phase !== "starting") {
      // Cancelled or left while the mic was starting: stop it and keep nothing.
      await this.ports.recorder.finish().catch(() => undefined);
      await this.ports.recorder.end().catch(() => undefined);
      await this.ports.remove(uri).catch(() => undefined);
      return;
    }
    const take: Take = { requestId: this.ports.uuid(), uri, seconds: 0, finalized: false };
    this.expectRecording = true; this.quietSince = null; this.since = this.ports.now(); this.dbs = []; this.prepared = false;
    this.offError ??= this.ports.recorder.onError(() => void this.stop("error"));
    this.set({ phase: "recording", takes: [...this.state.takes, take], current: 0, levels: [], nearCeiling: false, offlineStart: !this.ports.online() });
    void this.persist();
    this.ports.keepAwake(true);
    this.ports.haptic("start");
    this.ports.announce(previous.takes.length ? "Recording again. Your earlier part is kept." : "Recording. Tap Done when you’ve finished.");
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }
  private tick() {
    if (this.state.phase !== "recording") return;
    const status = this.ports.recorder.status();
    // Not recording, and not because she paused: a call, Siri, an alarm or a microphone change took it.
    const now = this.ports.now();
    if (this.expectRecording && !status.recording && now - this.since > 600) return void this.stop("interrupted");
    const level = levelFromDb(status.db);
    if (typeof status.db === "number" && status.db < SILENCE_DB) this.quietSince ??= now; else this.quietSince = null;
    const seconds = Math.max(this.state.current, status.seconds);
    if (seconds >= this.ceiling) return void this.stop("ceiling");
    this.set({ current: seconds, levels: [...this.state.levels, level].slice(-LEVEL_HISTORY), nearCeiling: seconds >= this.ceiling - CEILING_WARNING_SECONDS });
    if (this.quietSince !== null && now - this.quietSince >= SILENCE_SECONDS * 1000) return void this.pause("silence");
    if (!this.canRoll || this.rolling) return;
    if (typeof status.db === "number") { this.dbs.push(status.db); if (this.dbs.length > ROOM_TICKS * 2) this.dbs = this.dbs.slice(-ROOM_TICKS); }
    if (!this.prepared && seconds >= ROLL_AFTER_SECONDS - 10) { this.prepared = true; this.ports.recorder.prepareNext?.(); }
    if (rollDue(seconds, this.dbs)) this.roll();
  }
  /** Saves what she's said so far as its own part, without her noticing (see `RecorderPort.roll`). */
  private roll() {
    const epoch = this.epoch;
    this.stopRoll = false;
    this.rolling = (async () => {
      const rolled = await this.ports.recorder.roll!(() => this.stopRoll || !this.alive(epoch) || this.state.phase !== "recording").catch(() => null);
      if (!rolled) {
        // Asked to stop: the open take simply carries on. Otherwise this phone can't roll: one long take, as before.
        if (!this.stopRoll) this.canRoll = false;
        return;
      }
      const open = this.state.takes.at(-1)!, next: Take = { requestId: this.ports.uuid(), uri: rolled.uri, seconds: 0, finalized: false, continues: true };
      this.since = this.ports.now(); this.dbs = []; this.prepared = false;
      // The clock carries straight on: the old part's length less the overlap, plus the new one's.
      this.set({ takes: [...this.state.takes.map((take) => take === open ? { ...take, seconds: rolled.seconds, finalized: true } : take), next],
        current: this.ports.recorder.status().seconds });
      void this.persist();
      this.sendEarly(open.requestId);
    })().finally(() => { this.rolling = null; });
  }
  /** Any roll on its way stops short (or, past the point of no return, finishes) before the recorder is touched. */
  private async settleRoll() {
    if (!this.rolling) return;
    this.stopRoll = true;
    await this.rolling;
  }
  /** A finished part goes now, behind any other, so the words are mostly back by the time she taps Done. */
  private sendEarly(requestId: string) {
    if (!this.ports.online()) return;
    const epoch = this.epoch, signal = this.earlyAbort.signal;
    const run = this.early.then(async () => {
      const take = this.state.takes.find((item) => item.requestId === requestId);
      if (!this.alive(epoch) || signal.aborted || !take || take.text !== undefined) return;
      const bytes = (await this.ports.size(take.uri).catch(() => null)) ?? Math.round(take.seconds * DICTATION_BIT_RATE / 8);
      try {
        const text = await this.request(take, bytes, signal, () => undefined);
        if (text !== null && this.alive(epoch) && !signal.aborted) this.setText(requestId, text);
      } catch (error) {
        if (error instanceof ApiError && error.code === "dictation_no_speech" && this.alive(epoch) && !signal.aborted) this.setText(requestId, "");
        // Anything else is left for Done, which sends the same request again.
      }
    });
    this.early = run;
    this.inflight.set(requestId, run);
    void run.finally(() => { if (this.inflight.get(requestId) === run) this.inflight.delete(requestId); });
  }
  private dropEarly() {
    this.earlyAbort.abort();
    this.earlyAbort = new AbortController();
  }
  private setText(requestId: string, text: string) {
    this.state = { ...this.state, takes: this.state.takes.map((item) => item.requestId === requestId ? { ...item, text } : item) };
  }
  /**
   * One take's request, waiting out a busy server as it asks, a few times, with the same request. Null when cancelled
   * during a wait. `report` hears every stage.
   */
  private async request(take: Take, bytes: number, signal: AbortSignal, report: (stage: Sending["stage"], sent: number, total: number, until?: number) => void) {
    for (let busy = 0; ; busy++) {
      try {
        return await this.ports.transcribe(take, (sent, total) => {
          if (signal.aborted) return;
          // Once every byte is out, the server has the work: say so, so a long transcription never looks stuck at 100%.
          report(total && sent >= total ? "transcribing" : "uploading", sent, total || bytes);
        }, signal, dictationTimeoutMs(take.seconds, bytes));
      } catch (error) {
        if (!(error instanceof ApiError && error.code === "RATE_LIMITED") || busy >= BUSY_RETRIES || signal.aborted) throw error;
        const seconds = (error.detail as { retryAfter?: number } | undefined)?.retryAfter ?? 5;
        report("waiting", 0, bytes, this.ports.now() + seconds * 1000);
        if (!(await rest(seconds * 1000, signal))) return null;
      }
    }
  }
  private stopTicking() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  pause(reason: "user" | "silence" = "user"): void | Promise<void> {
    if (this.state.phase !== "recording" || this.disposed) return;
    // A roll on its way finishes or stops short first, so it's the open take that pauses.
    if (this.rolling) return this.settleRoll().then(() => this.pause(reason));
    this.expectRecording = false; this.stopTicking();
    try { this.ports.recorder.pause(); } catch { return void this.stop("error"); }
    this.set({ phase: "paused", pauseReason: reason });
    // expo-audio restarts a paused recorder by itself when a call or Siri ends "should resume". Paused means paused.
    this.timer = setInterval(() => {
      if (this.state.phase === "paused" && this.ports.recorder.status().recording) { try { this.ports.recorder.pause(); } catch { void this.stop("error"); } }
    }, 500);
    // Paused, the phone may lock again; locking finalises what's kept.
    this.ports.keepAwake(false);
    this.ports.haptic("stop");
    this.ports.announce(reason === "silence" ? "Still there? Recording paused after a long quiet. Everything is kept." : "Recording paused.");
  }
  resume() {
    if (this.state.phase !== "paused") return;
    this.stopTicking();
    try { this.ports.recorder.resume(); } catch { return void this.stop("error"); }
    this.expectRecording = true; this.quietSince = null; this.since = this.ports.now();
    this.set({ phase: "recording", pauseReason: undefined });
    this.ports.keepAwake(true);
    this.ports.haptic("start");
    this.ports.announce("Recording.");
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** Finalises the open take and keeps everything, then offers Continue, Use this or Discard. */
  async stop(reason: StopReason) {
    const { phase } = this.state;
    if (phase === "starting") { this.set({ phase: this.state.takes.length ? "stopped" : "idle" }); return; }
    if (phase !== "recording" && phase !== "paused") return;
    await this.close();
    // Discarded, or Done tapped, while it stopped: that wins.
    if (this.disposed || (this.state.phase !== "recording" && this.state.phase !== "paused")) return;
    this.set({ phase: "stopped", stopReason: reason, pauseReason: undefined, nearCeiling: false });
    this.ports.announce(reason === "ceiling" ? "Recording stopped at its longest. It’s kept. Tap Continue to keep talking."
      : "Recording stopped and kept. Continue, use it, or discard it.");
  }
  /** Stops the recorder, writes the take out, and gives the audio back. */
  private async close() {
    await this.settleRoll();
    const open = this.state.takes.at(-1);
    this.expectRecording = false; this.stopTicking();
    const seconds = this.state.current;
    if (open && !open.finalized) {
      // Marked first, so a second call while the recorder stops doesn't stop it twice.
      this.state = { ...this.state, takes: this.state.takes.map((take) => take === open ? { ...take, seconds, finalized: true } : take), current: 0 };
      await this.ports.recorder.finish().catch(() => undefined);
      await this.ports.recorder.end().catch(() => undefined);
      this.ports.keepAwake(false);
      this.ports.haptic("stop");
      void this.persist();
    }
  }

  /** Done (`sendAfter` false) or Send now (true): finalise, then turn every take into text. */
  async finish(sendAfter: boolean) {
    const { phase } = this.state;
    if (phase !== "recording" && phase !== "paused" && phase !== "stopped") return;
    this.set({ sendAfter });
    await this.close();
    if (this.disposed) return;
    await this.transcribe();
  }
  /** Failed, with the audio kept: the same takes, the same request IDs. */
  retry() {
    if (this.state.phase !== "failed" || !this.state.failure || !retryable(this.state.failure)) return;
    void this.transcribe();
  }
  private async transcribe() {
    const epoch = this.epoch, takes = this.state.takes.filter((take) => take.finalized);
    if (!takes.length) return void this.set({ ...idleState });
    if (!this.ports.online()) {
      this.set({ phase: "failed", failure: "offline", sending: undefined });
      return void this.ports.announce(failureCopy.offline);
    }
    const abort = this.upload = new AbortController();
    this.ports.keepAwake(true);
    this.set({ phase: "sending", failure: undefined, notice: undefined });
    this.ports.announce("Turning your recording into text.");
    // To her, parts rolled on without a break are one recording: progress and "Part n of m" count those.
    const groups: Take[][] = [];
    for (const take of takes) if (take.continues && groups.length) groups.at(-1)!.push(take); else groups.push([take]);
    for (const [index, group] of groups.entries()) {
      const pending = group.filter((take) => take.text === undefined);
      if (!pending.length) continue;
      const sizes = await Promise.all(pending.map(async (take) => (await this.ports.size(take.uri).catch(() => null)) ?? Math.round(take.seconds * DICTATION_BIT_RATE / 8)));
      if (!this.alive(epoch) || abort.signal.aborted) return;
      const total = sizes.reduce((sum, bytes) => sum + bytes, 0), started = this.ports.now(),
        base = { part: index + 1, parts: groups.length, sent: 0, total, started, seconds: group.reduce((sum, take) => sum + take.seconds, 0) };
      let done = 0;
      this.set({ sending: { ...base, stage: "uploading" } });
      for (const [at, take] of pending.entries()) {
        const bytes = sizes[at]!;
        // Already on its way from while she was talking: wait for it rather than send it twice.
        const early = this.inflight.get(take.requestId);
        if (early) {
          this.set({ sending: { ...base, sent: done, stage: "transcribing" } });
          await early;
          if (!this.alive(epoch) || abort.signal.aborted) return;
        }
        if (this.state.takes.find((item) => item.requestId === take.requestId)?.text !== undefined) { done += bytes; continue; }
        try {
          const text = await this.request(take, bytes, abort.signal, (stage, sent, _total, until) => {
            if (!this.alive(epoch) || abort.signal.aborted) return;
            this.set({ sending: { ...base, sent: done + sent, stage, ...(until ? { until } : {}) } });
          });
          if (text === null || !this.alive(epoch) || abort.signal.aborted) return;
          this.setText(take.requestId, text);
        } catch (error) {
          if (!this.alive(epoch) || abort.signal.aborted) return;
          if (error instanceof ApiError && error.code === "dictation_no_speech") { this.setText(take.requestId, ""); done += bytes; continue; }
          const failure = failureOf(error);
          this.upload = undefined;
          this.ports.keepAwake(false);
          this.set({ phase: "failed", failure, sending: undefined });
          return void this.ports.announce(failureCopy[failure]);
        }
        done += bytes;
      }
    }
    this.upload = undefined;
    this.ports.keepAwake(false);
    const text = joinTakes(this.state.takes.map((take) => take.text));
    if (!text) {
      await this.clear();
      if (!this.alive(epoch)) return;
      this.set({ ...idleState, notice: "no_speech" });
      return void this.ports.announce(noticeCopy.no_speech);
    }
    this.set({ phase: "ready", text, sending: undefined });
  }
  /** The words are in the question box: the audio goes. */
  async delivered() {
    if (this.state.phase !== "ready") return;
    const { takes, sendAfter } = this.state;
    // Idle at once, so the same words can't be handed over twice.
    this.set({ ...idleState });
    this.ports.haptic("added");
    this.ports.announce(sendAfter ? "Added to your question." : "Added to your question. Edit it, then send.");
    await this.clear(takes);
  }
  /**
   * Cancel. While recording it's a discard (the screen asks first for a long one). While transcribing it stops the
   * request and keeps the recording, so a mistaken tap loses nothing.
   */
  async cancel() {
    if (this.state.phase === "sending") {
      this.upload?.abort(); this.upload = undefined; this.epoch++; this.dropEarly();
      this.ports.keepAwake(false);
      this.set({ phase: "stopped", stopReason: "cancelled", sending: undefined, sendAfter: false });
      return void this.ports.announce("Stopped. Your recording is kept.");
    }
    await this.discard();
  }
  async discard() {
    if (this.state.phase === "idle" && !this.state.takes.length) return void this.set({ notice: undefined });
    await this.settleRoll();
    const opened = this.state.phase === "recording" || this.state.phase === "paused";
    this.epoch++;
    this.upload?.abort(); this.upload = undefined; this.dropEarly();
    this.expectRecording = false; this.stopTicking();
    const takes = this.state.takes;
    this.set({ ...idleState });
    if (opened) {
      await this.ports.recorder.finish().catch(() => undefined);
      await this.ports.recorder.end().catch(() => undefined);
    }
    this.ports.keepAwake(false);
    await this.clear(takes);
    this.ports.announce("Recording discarded.");
  }
  private async clear(takes = this.state.takes) {
    if (this.state.takes === takes) this.state = { ...this.state, takes: [] };
    await Promise.all(takes.map((take) => this.ports.remove(take.uri).catch(() => undefined)));
    await this.ports.forget(this.id).catch(() => undefined);
  }
  dismissNotice() { if (this.state.notice) this.set({ notice: undefined }); }
  notify(notice: Notice) { this.set({ notice }); }

  /** The app left the foreground (lock, home, app switch). A request already on its way carries on. */
  background() {
    void this.stop("background");
  }
  /** She left this screen: the same as the app going away. */
  leave() { void this.stop("left"); }

  /** A recording kept from before (the app was closed, or this screen was), offered as if just stopped. */
  adopt(saved: SavedSession) {
    if (this.disposed || this.state.phase !== "idle" || this.state.takes.length) return false;
    const takes = saved.takes.filter((take) => take.finalized).map((take) => ({ ...take }));
    if (!takes.length) return false;
    this.set({ ...idleState, phase: "stopped", stopReason: "recovered", takes, ...(saved.lost ? { cut: true } : {}) });
    void this.persist().then(() => saved.id !== this.id ? this.ports.forget(saved.id) : undefined).catch(() => undefined);
    return true;
  }

  /**
   * The screen is going away. "keep": finalise and leave the takes on disk for the next Ask screen of this account and
   * child. "discard": another account or child, signed out, or AI permission withdrawn, so nothing is kept.
   */
  async dispose(mode: "keep" | "discard") {
    if (this.disposed) return;
    if (mode === "discard") await this.discard();
    else {
      await this.settleRoll();
      this.epoch++;
      this.upload?.abort(); this.upload = undefined; this.dropEarly();
      if (this.state.phase === "starting") this.state = { ...this.state, phase: this.state.takes.length ? "stopped" : "idle" };
      await this.close();
      await this.persist();
    }
    this.disposed = true;
    this.stopTicking();
    this.offError?.(); this.offError = undefined;
    this.ports.keepAwake(false);
    this.listeners.clear();
  }
}
