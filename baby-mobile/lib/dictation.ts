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
/** Where a part couldn't be read, in its place in her words, so she sees what's missing before she sends. */
export const GAP = "[part missing]";
/**
 * Her words in order, with one mark for each run of what's missing: a part that couldn't be read, or a stretch the
 * phone couldn't save next to a part (`gapBefore`, `gapAfter`). Empty if no part had words.
 */
export function assemble(takes: readonly { text?: string; unusable?: unknown; gapBefore?: boolean; gapAfter?: boolean }[]) {
  if (!joinTakes(takes.filter((take) => !take.unusable).map((take) => take.text))) return "";
  const pieces: string[] = [], add = (piece: string) => { if (piece && !(piece === GAP && pieces.at(-1) === GAP)) pieces.push(piece); };
  for (const take of takes) {
    if (take.gapBefore) add(GAP);
    add(take.unusable ? GAP : (take.text ?? "").trim());
    if (take.gapAfter) add(GAP);
  }
  return pieces.join(" ");
}
/** Something of hers is missing from these words: a part left out, or a stretch the phone couldn't save. */
export const incomplete = (takes: readonly Pick<Take, "unusable" | "gapBefore" | "gapAfter">[]) =>
  takes.some((take) => take.unusable || take.gapBefore || take.gapAfter);

/** dBFS (about -160 to 0) to 0..1, so a quiet voice still moves the bars and a shout doesn't flatten them. */
export function levelFromDb(db: number | null | undefined) {
  if (typeof db !== "number" || !Number.isFinite(db)) return 0;
  const linear = Math.min(1, Math.max(0, (db + 55) / 50));
  return Math.round(Math.sqrt(linear) * 100) / 100;
}

/**
 * How long one part's request may take: a slow 20 KB/s upload plus the server's work. Never under 270 seconds, so it
 * always outlasts the server's own 240-second limit on a request (#1358 `REQUEST_SECONDS`) and hears its answer rather
 * than send the same part again; ten minutes at most. The native upload uses this same figure, with no shorter limit.
 */
export const MIN_REQUEST_SECONDS = 270;
export function dictationTimeoutMs(seconds: number) {
  const upload = (seconds * BYTES_PER_SECOND) / 20000, work = 60 + seconds * 0.25;
  return Math.round(Math.min(600, Math.max(MIN_REQUEST_SECONDS, upload + work)) * 1000);
}

export type Failure =
  | "offline" | "network" | "timeout" | "server" | "unavailable" | "consent" | "busy" | "daily_limit"
  | "too_long" | "unreadable" | "signin" | "refused";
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
    case "dictation_refused": return "refused";
    case "RATE_LIMITED": return "busy";
    // Its request ID was used for other audio: a bug guard, sent again once with a new ID first (`request`).
    case "dictation_request_conflict": return "server";
  }
  if (error.status === 401) return "signin";
  if (error.status === 403) return "consent";
  if (error.status === 413) return "too_long";
  if (error.status === 429) return "busy";
  if (error.status === 503) return "unavailable";
  if (error.status === 0) return "network";
  return "server";
}
/** A part the server can't use: left out of her words and marked, while the parts that worked still count. */
export const leftOut = (failure: Failure) => failure === "unreadable" || failure === "too_long";
/**
 * Whether Try again could help: a broken or oversized part won't get better by sending it again, and nor will a send
 * this build refuses to make (`refused`), though that one keeps all of her audio for an updated app.
 */
export const retryable = (failure: Failure) => !leftOut(failure) && failure !== "refused";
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
  refused: "This version of Håfa Baby can’t send voice typing. Your recording is kept here. Update the app to send it.",
};

/** Something to say instead of recording, or after a recording. */
export type Notice = "denied" | "disk_full" | "start_failed" | "no_speech" | "lost" | "dropped" | "unsaved" | "partial" | "consent_failed" | "full";
export const noticeCopy: Record<Notice, string> = {
  denied: "Microphone access is off for Håfa Baby. Turn it on in Settings to talk instead of typing.",
  disk_full: "Your phone is almost out of space. Free up some room to record.",
  start_failed: "The microphone didn’t start. If you’re on a call, try again after it ends.",
  no_speech: "No words came through. Try again, a little closer to the phone.",
  lost: "A recording from earlier was cut off before any of it could be saved, so it couldn’t be kept.",
  dropped: `The phone couldn’t save part of what you said. The rest is kept, and ${GAP} marks where it was.`,
  unsaved: "The phone couldn’t save what you said, so there’s nothing to add. Please say it again.",
  partial: `Part of your recording couldn’t be read. The rest is in your question, with ${GAP} where it was. Check it, then send it yourself.`,
  consent_failed: "Couldn’t turn on AI just now. Check your connection, then tap the mic again.",
  full: "The mic was on a long while, so this recording is kept as it is. Use it, or discard it to start a new one.",
};

/** A notice's words. A stretch the phone couldn't save says how long it was. */
export function noticeText(notice: Notice, lostSeconds?: number) {
  if ((notice !== "dropped" && notice !== "unsaved") || !lostSeconds) return noticeCopy[notice];
  const amount = lostSeconds < 1 ? "A moment" : `About ${spokenElapsed(Math.round(lostSeconds))}`;
  return notice === "unsaved" ? `${amount} of what you said couldn’t be saved on the phone, so there’s nothing to add. Please say it again.`
    : `${amount} of what you said couldn’t be saved on the phone. The rest is kept, and ${GAP} marks where it was.`;
}
/** What happened to a recording she's done with, still worth saying once the next kept one is offered. */
const outcomes = new Set<Notice>(["partial", "no_speech", "dropped", "unsaved"]);
/** The notice line for this state. One about the recording before the one on screen says so. */
export function noticeLine(state: Pick<DictationState, "notice" | "lostSeconds" | "earlier">) {
  if (!state.notice) return "";
  return state.earlier ? `Your last recording: ${noticeText(state.notice, state.earlier.lostSeconds)}` : noticeText(state.notice, state.lostSeconds);
}

/**
 * A finished part on disk, as the module reports it. `sequence` restarts at every launch of the app, so it orders the
 * parts of one recording only: the order across recordings is our own saved index (`Take.index`).
 */
export interface PartInfo { name: string; uri: string; sequence: number; seconds: number; continues: boolean }
export interface Take {
  name: string; uri: string; seconds: number;
  /** Rolled on, or resumed after Pause, from the part before: one recording to her. */
  continues: boolean;
  /** Where it goes in her words: 0, 1, 2… across everything kept, recovered parts first and each Continue after them. */
  index: number;
  /** The module's sequence, for parts of the recording under way only. */
  sequence?: number;
  requestId: string;
  /** Its words once the server answered, kept in memory only, so Try again resends only what's missing. */
  text?: string;
  /** The server can't use this part (unreadable, missing or too long): left out, marked, and said so. */
  unusable?: Failure;
  /** The phone couldn't save a stretch of what she said just before or after this part (the module's `lost`): marked. */
  gapBefore?: boolean;
  gapAfter?: boolean;
}
/**
 * The chat a recording belongs to, fixed the moment it starts and saved with its parts. Its words go into that chat's
 * box only, never another child's or another entry's, and a recording kept for it waits on disk until she's back there.
 */
export interface Binding {
  owner: string;
  /** The account's enrollment generation: erasing Baby data and starting again makes a new one. */
  generation: number | null;
  child: string | null;
  /** The chat's own key (lib/use-ask-session.ts `askDraftKey`, without a conversation). */
  place: string;
}
export const sameBinding = (a: Binding, b: Binding | null | undefined) =>
  !!b && a.owner === b.owner && a.generation === b.generation && a.child === b.child && a.place === b.place;
export type Phase = "idle" | "starting" | "recording" | "paused" | "closing" | "stopped" | "sending" | "failed" | "ready";
/** Why a recording stopped without her saying so, for the line that offers Continue. */
export type StopReason = "interrupted" | "background" | "left" | "route" | "disk" | "cancelled" | "recovered" | "error" | "limit";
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
  /** Transcribe, then send the question in the same tap. Only ever with every part's words, and only in its own chat. */
  sendAfter: boolean;
  /** The joined words, waiting to go into the question box. */
  text?: string;
  /** A part was left out of `text`, and marked there. */
  partial?: boolean;
  /** Seconds of what she said that the phone couldn't save, in this recording (the module's `lost`). */
  lostSeconds?: number;
  /** Close to the whole recording's ceiling (`max_seconds`): told once, and the bar says so while it records. */
  nearLimit?: boolean;
  notice?: Notice;
  /**
   * `notice` is about the recording before this one (she used it, and this one was offered after it), with that
   * recording's lost seconds; this one's own `lostSeconds` stay its own. Any new notice clears it.
   */
  earlier?: { lostSeconds?: number };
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
/**
 * Bootstrap `dictation.max_seconds`: the whole recording's ceiling, every part together, which the app keeps to. It's
 * there for a mic left on, so it's never shown until it's reached. `max_bytes` is the server's cap on one part's
 * request; parts roll by 5:30 (about 1.3 MB), far inside it, and a part over it comes back `dictation_too_long`.
 */
export const DEFAULT_MAX_SECONDS = 7200;
/** How long before that ceiling she's told it's coming, once, while she can still tap Done herself. */
export const LIMIT_WARNING_SECONDS = 120;
/** Said once, near the ceiling. It's a guard for a mic left on, so it never reads as a limit on how long she talks. */
export const nearLimitCopy = "The mic has been on a long while. In about 2 minutes it will stop by itself and keep everything.";
/** The ceiling, from bootstrap: any positive number of seconds, or the default. Never compared with one part. */
export const sessionCeiling = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_SECONDS;
/** How long sign-out waits, at most, for the API to end this sign-in's dictation. */
export const END_SESSION_MS = 2500;
/**
 * Ends this sign-in's dictation on the server (`DELETE /dictation/session`, #1358), whether or not push was ever on, so
 * nothing of hers still on its way is turned into text. Called before Clerk's sign-out, while the token still works.
 * Never throws and never waits past `ms`: a failure, a 404 from an older API or no answer at all is no reason to keep
 * her signed in. The audio on the phone is wiped separately, whatever happens here.
 */
export async function endDictationSession(end: (signal: AbortSignal) => Promise<unknown>, ms = END_SESSION_MS) {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(() => end(abort.signal)),
      new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
    ]);
  } catch { /* Ignored: she's signing out either way. */ } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
/** How long a recording nobody came back for stays on the phone. Said in Privacy. */
export const KEEP_DAYS = 7;
export const KEEP_MS = KEEP_DAYS * 24 * 60 * 60 * 1000;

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
  /** A part with sound couldn't be written out: this many seconds of what she said are gone. A stop follows. */
  lost(seconds: number): void;
}
/** The phone's recorder (modules/hafa-baby-dictation): one for the app, so one screen owns it at a time. */
export interface RecorderPort {
  permission(): "granted" | "denied" | "undetermined";
  requestPermission(): Promise<boolean>;
  /**
   * `session` is the recording's own id (the controller's, a UUID): every part of it is named for it, so a part found
   * later can only be that session's. Rejects with a code: busy, disk_full or start_failed.
   */
  start(session: string): Promise<void>;
  resume(): Promise<void>;
  /** Each resolves once the parts are written out in full, with every part of this recording. */
  pause(): Promise<PartInfo[]>;
  stop(): Promise<PartInfo[]>;
  /** Stops and deletes every file of the recording it holds. */
  discard(): Promise<void>;
  /** What the hardware is doing now. An event saying so may still be on its way. */
  state(): "idle" | "recording" | "paused";
  remove(names: string[]): Promise<void>;
  listen(events: RecorderEvents): () => void;
}
/** What's kept on disk so a recording outlives the app being closed (lib/dictation-files.ts). Never words. */
export interface SavedSession {
  v: 3; id: string; binding: Binding;
  /** When it was first recorded (ms): after `KEEP_DAYS` it goes. */
  started: number;
  takes: Pick<Take, "requestId" | "name" | "seconds" | "index" | "continues" | "gapBefore" | "gapAfter">[];
  /** Still recording when this was written: if the app closed now, the open part is lost. */
  recording?: boolean;
  lost?: boolean;
}
export interface DictationPorts {
  recorder: RecorderPort;
  transcribe(take: Take, progress: (sent: number, total: number) => void, signal: AbortSignal, timeoutMs: number): Promise<string>;
  /** Resolves false (or rejects) when it couldn’t be written. */
  save(session: SavedSession): Promise<void | boolean>;
  forget(id: string): Promise<void>;
  /** Files a live screen holds, which a sweep must leave alone even before they're in a saved session. */
  hold(name: string): void;
  release(name: string): void;
  haptic(kind: "start" | "stop" | "added"): void;
  announce(text: string): void;
  online(): boolean;
  now(): number;
  uuid(): string;
  /** Still the same signed-in account, not leaving, with AI permission on: nothing is saved otherwise. */
  current(): boolean;
  /** AI permission on for this account now, as the server last said: looked at as each request goes, not when it was queued. */
  consented(): boolean;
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
/** The screen whose Done just let go of the phone: a `lost` from that last write still reaches it. */
let released: DictationController | null = null;
/**
 * The line every start waits on: every native call that can end or change what the phone records (a start and what it
 * stops or discards if called off, a pause, a resume, a stop, a discard, a screen closing, a wipe), until it answers. So
 * a late answer never lands on a recording begun after it.
 */
let handover: Promise<unknown> = Promise.resolve();
/**
 * On the line until it has answered, and one turn more: what the phone said before answering (a roll, a stop of the
 * recording it was ending) reaches the screens while nothing new holds the phone, so no start hears it as its own.
 */
function join(...work: Promise<unknown>[]) {
  handover = Promise.allSettled([handover, ...work]).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}
function onLine<T>(call: Promise<T>) { join(call); return call; }
/**
 * The line free: whatever was on it has answered, and nothing joined it meanwhile (else that's waited for too). False
 * if it isn't within HANDOVER_MS: a phone that never answers fails the start, as a refusal does.
 */
async function lineFree() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), HANDOVER_MS); });
  try {
    for (let line = handover; ; line = handover) {
      if (!(await Promise.race([line.then(() => true), late]))) return false;
      if (line === handover) return true;
    }
  } finally { clearTimeout(timer); }
}
/**
 * Words already back, by request ID, in memory only, never on disk. A recording kept for a chat she left lands at once
 * when she's back there, with nothing sent again. Cleared on sign-out and erase (lib/dictation-files.ts `wipe`).
 */
const words = new Map<string, string>();
export function forgetWords() { words.clear(); }
/** One account’s words go (its parts are being deleted). */
export function forgetWordsOf(requestIds: readonly string[]) { requestIds.forEach((id) => words.delete(id)); }
/**
 * Screens that closed keeping a recording whose index couldn't be written (the phone's storage refused it): they keep
 * holding its parts, so no sweep takes them, and the save is tried again each time the app is in front.
 */
const owed = new Set<DictationController>();
/** Before every sweep (lib/dictation-files.ts): every recording a closed screen still owes the disk is written now, if it can be. */
export async function settleOwedSaves() { await Promise.all([...owed].map((screen) => screen.settleOwed())); }
/** The sessions still owed: a sweep treats them as live, so it never marks one cut off or takes its parts. */
export const owedSessions = () => new Set([...owed].map((screen) => screen.id));
/** AI permission off for an account (or, with none named, sign-out and erase): its owed recordings go, unsaved. */
export function forgetOwed(account?: string) {
  for (const screen of [...owed]) if (account === undefined || screen.binding.owner === account) {
    owed.delete(screen);
    try { screen.dropHeld(); } catch { /* The others still go. */ }
  }
}
/**
 * A new screen for the same chat takes an owed recording straight from memory (it isn't on disk yet). Only once it has
 * really adopted it does the closed screen stop owing it and let go of its parts; a screen that can't take it (she's
 * already recording there) leaves it owed, to be written as usual.
 */
export function adoptOwed(next: DictationController, uri: (name: string) => string) {
  for (const screen of owed) if (screen !== next && sameBinding(screen.binding, next.binding)) {
    if (!next.adopt(screen.saved(), uri)) return false;
    owed.delete(screen);
    screen.state.takes.forEach((take) => screen.releaseHeld(take.name));
    return true;
  }
  return false;
}
/** Screens not yet closed (closing included): each is live to a sweep, and a wipe empties every one. */
const screens = new Set<DictationController>();
/**
 * Sessions of recordings discarded or delivered in this run, marked in the same step: never live, saved, offered or
 * adopted again (lib/dictation-files.ts), and no recording uses one again (a new one gets a new session).
 */
const finished = new Set<string>();
export const finishedSession = (id: string) => finished.has(id);
/** The sessions of every screen still open: a sweep never marks one cut off or takes its parts. */
export const openSessions = () => new Set([...screens].map((screen) => screen.id));
/** The longest a start waits on the phone being let go (a closing screen, a wipe) before it says it couldn't start. */
export const HANDOVER_MS = 10_000;
/**
 * Sign-out and erase (lib/dictation-files.ts `wipe`): every word in memory, every save owed, and everything every
 * screen holds go now, and `files` deletes what's on the phone. The wipe has the phone from here until all of that has
 * answered, refused or not: no screen starts recording till then (`handover`). The wipe itself never waits on it.
 * A screen still open records again as a new session, kept as usual.
 */
export function wipeScreens(files: () => Promise<void>) {
  words.clear();
  const letting: Promise<unknown>[] = [];
  for (const screen of [...screens]) { try { letting.push(screen.wiped()); } catch { /* The rest are still emptied. */ } }
  try { forgetOwed(); } catch { /* Nor does a screen that throws stop the files going. */ }
  const done = files();
  join(...letting, done);
  return done;
}
/** For tests: forget the line, the wait, the owner, the words and what's owed. */
export function resetDictationLine() { line = Promise.resolve(); notBefore = 0; owner = null; released = null; handover = Promise.resolve(); words.clear(); owed.clear(); screens.clear(); finished.clear(); }

const noSpeech = (error: unknown) => error instanceof ApiError && error.code === "dictation_no_speech";
/** The API used this request ID for other audio (#1364: 409 `dictation_request_conflict`). */
const conflict = (error: unknown) => error instanceof ApiError && error.status === 409 && error.code === "dictation_request_conflict";
/** Failures every other part would hit too: nothing more goes early until she acts. */
const stopsEverything = (failure: Failure) =>
  failure === "consent" || failure === "daily_limit" || failure === "signin" || failure === "unavailable" || failure === "refused";
type Report = (stage: Sending["stage"], fraction: number, until?: number) => void;

/**
 * One chat's dictation: one account, child and place (`binding`), fixed for the controller's life. Every method is safe
 * to call twice or out of turn: a double tap, or a call landing mid-start, does nothing extra.
 *
 * Three rules hold it together:
 *  - `epoch` moves on at every start, discard, cancel, reset and dispose. After every wait, a result acts only if the
 *    epoch is still its own and the phase is still the one it was waiting in; otherwise it's dropped (its parts merged
 *    by name at most). What the phone says it's doing wins over what this screen thought.
 *  - `reset` is the one way back to nothing: the state is replaced, never merged, and every private field of the
 *    recording goes with it, so nothing from one recording shows in, marks or blocks the next.
 *  - Saves and forgets go through one queue, in the order they're asked for, and a save for a recording that has been
 *    delivered or discarded since (`recording` moved on) never writes.
 */
export class DictationController {
  state: DictationState = idleState;
  readonly meter = new MeterStore();
  /** This recording's session, and the name of every part of it. A new one after a wipe. */
  id: string;
  /** Why the phone said it stopped while this screen's start hadn't answered yet. */
  private heard: NativeStop | undefined;
  private listeners = new Set<(state: DictationState) => void>();
  private epoch = 0;
  /** Which recording this is, in this controller: a save asked for one never writes once another has begun. */
  private recording = 0;
  private disposed = false;
  /** While a "keep" dispose writes the last part out, a `lost` from that write still marks what's saved. */
  private keeping = false;
  private base = 0;
  /** Where the recording under way starts in `takes`: its parts are ordered by the module's sequence from here on. */
  private runFrom = 0;
  private started = 0;
  private quietSince: number | null = null;
  private upload: AbortController | undefined;
  private early = new AbortController();
  /** Early sends on their way, by part name, each answering the failure it gave up on (if it did). */
  private inflight = new Map<string, Promise<Failure | undefined>>();
  /** Done waiting on an early send shows that send's progress and waits, starting from where it is now. */
  private reporters = new Map<string, Report>();
  private reported = new Map<string, Parameters<Report>>();
  /** Parts given a new request ID after the API said theirs was used for other audio (409): once each. */
  private renewed = new Set<string>();
  /** An early send hit a failure every part would hit: nothing more goes until she taps Done or Try again. */
  private halted: Failure | undefined;
  /** The phone writing out the last parts, for a screen closing meanwhile to wait on. */
  private closing: Promise<PartInfo[]> | null = null;
  /**
   * This screen's start the phone has been asked for, until it has answered (and let go of what it started, if called
   * off): a wipe or the screen closing waits on it. Never a start still waiting on the line, which waits on it.
   */
  private starting: Promise<void> = Promise.resolve();
  /** A stretch was lost before any part was kept: the next part kept is marked as coming after a gap. */
  private gapNext = false;
  private disk: Promise<unknown> = Promise.resolve();
  /** The last save didn't reach the disk (the phone was locked before its first unlock, say): it's tried again. */
  private unsaved = false;
  private unlisten: () => void;
  private maxSeconds: number;

  constructor(private ports: DictationPorts, readonly binding: Binding, maxSeconds?: number) {
    screens.add(this);
    this.maxSeconds = sessionCeiling(maxSeconds);
    this.id = ports.uuid();
    // Nothing is taken from the phone while its start hasn't answered: that start may yet be called off, and then
    // discards all it recorded. Every part comes again with the next pause or stop, and a stop meanwhile (its reason
    // heard) is found once it answers.
    const hearing = () => this.mine() && this.state.phase !== "starting";
    this.unlisten = ports.recorder.listen({
      rolled: (part) => { if (hearing()) this.onRolled(part); },
      level: (db, seconds) => { if (this.mine()) this.onLevel(db, seconds); },
      stopped: (reason, parts) => { if (hearing()) this.onStopped(reason, parts); else if (this.mine()) this.heard = reason; },
      // Also once this screen has let go of the phone: Done, or the screen closing, writes the last part out after that.
      lost: (seconds) => { if ((this.mine() || (!owner && released === this)) && (!this.disposed || this.keeping)) this.onLost(seconds); },
    });
  }
  subscribe(listener: (state: DictationState) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private set(next: Partial<DictationState>) {
    // A new notice (or none) is about this recording, never the one before.
    this.replace({ ...this.state, ...("notice" in next && !("earlier" in next) ? { earlier: undefined } : {}), ...next });
  }
  private replace(next: DictationState) {
    this.state = next;
    for (const listener of this.listeners) listener(this.state);
  }
  /**
   * Back to nothing, with `extra` (a notice to show) on a clean idle state. The requests, the words on their way, the
   * marks and the clocks of the recording before are all gone; an answer or a save for it that comes later never lands.
   */
  private reset(extra: Partial<DictationState> = {}) {
    this.epoch++; this.recording++;
    this.upload?.abort(); this.upload = undefined; this.dropEarly();
    this.inflight.clear(); this.reporters.clear(); this.reported.clear(); this.renewed.clear();
    this.halted = undefined; this.closing = null; this.gapNext = false;
    this.base = 0; this.runFrom = 0; this.started = 0; this.quietSince = null;
    if (released === this) released = null;
    this.meter.set({ levels: [], seconds: 0 });
    this.replace({ ...idleState, ...extra });
  }
  private mine() { return owner === this && !this.disposed; }
  private alive(epoch: number) { return !this.disposed && epoch === this.epoch; }
  /** The phone's microphone, let go if this screen holds it. Every way out of a recording passes here. */
  private letGo() { if (owner === this) owner = null; }
  /** Saves and forgets, one at a time, in the order asked. */
  private queued<T>(work: () => Promise<T>) {
    const run = this.disk.then(work, work);
    this.disk = run.catch(() => undefined);
    return run;
  }
  /** Writes what's kept now (or forgets it, with nothing kept). True once it's on disk. */
  private persist(): Promise<boolean> {
    if (!this.ports.current()) return Promise.resolve(false);
    const recording = this.recording;
    return this.queued(async () => {
      // Delivered, discarded or started afresh since this was asked: nothing of that recording is written back.
      if (recording !== this.recording || !this.ports.current()) return false;
      // Closed, and no longer owing it (taken over, or dropped): another screen has it now, or nobody does.
      if (this.disposed && !this.keeping && !owed.has(this)) return false;
      const session = this.saved();
      if (!session.takes.length && !session.recording) { await this.ports.forget(this.id); return true; }
      return (await this.ports.save(session)) !== false;
    }).catch(() => false).then((kept) => {
      // Only a save of this recording that didn't happen is owed; one skipped because it's over isn't.
      if (recording === this.recording) this.unsaved = !kept && this.ports.current();
      return kept;
    });
  }
  /**
   * New parts in, by name. The recording under way is ordered by the module's sequence; everything before it keeps its
   * place. Answers the parts that weren't known yet.
   */
  private addParts(parts: PartInfo[]) {
    const known = new Set(this.state.takes.map((take) => take.name)), added: Take[] = [];
    for (const part of parts) {
      if (known.has(part.name)) continue;
      this.ports.hold(part.name);
      known.add(part.name);
      added.push({ name: part.name, uri: part.uri, seconds: part.seconds, continues: part.continues, sequence: part.sequence, index: 0, requestId: this.ports.uuid() });
    }
    if (!added.length) return added;
    const before = this.state.takes.slice(0, this.runFrom),
      run = [...this.state.takes.slice(this.runFrom), ...added].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
        .map((take, index) => ({ ...take, index: this.runFrom + index }));
    if (this.gapNext) {
      // What was lost came first: before the earliest part of this recording that's kept.
      run[0] = { ...run[0], gapBefore: true };
      this.gapNext = false;
    }
    this.set({ takes: [...before, ...run] });
    return added.map((take) => run.find((item) => item.name === take.name)!);
  }

  /** Start, or Continue after a stop: more parts after any already kept. */
  start() {
    const { phase } = this.state;
    if (this.disposed || (phase !== "idle" && phase !== "stopped")) return Promise.resolve();
    if (totalSeconds(this.state) >= this.maxSeconds) { this.notify("full"); return Promise.resolve(); }
    return this.begin();
  }
  private async begin() {
    // A new recording always starts from nothing, as a new session: a part some earlier recording left behind (one a
    // discard couldn't delete yet) is named for that session, so it can never join this one. Continue keeps its parts,
    // its marks, its clock and its session. The session it replaces is over (`renew`).
    if (!this.state.takes.length) { this.reset(); this.renew(this.ports.uuid()); }
    const epoch = ++this.epoch, previous = this.state;
    this.set({ phase: "starting", notice: undefined, failure: undefined, stopReason: undefined, pauseReason: undefined, cut: undefined, sendAfter: false, text: undefined, partial: undefined });
    // The mic goes back, whatever happened meanwhile; only a start still its own says why.
    const back = (notice: Notice) => {
      this.letGo();
      if (!this.alive(epoch)) return;
      this.replace({ ...previous, phase: previous.takes.length ? "stopped" : "idle", notice, earlier: undefined });
      this.ports.announce(noticeCopy[notice]);
    };
    // The phone let go by everything on the line: a start of this screen's called off a moment ago included, until it
    // has let go of its microphone, even past a start before this that gave up waiting on it.
    const free = await lineFree();
    if (!this.alive(epoch) || this.state.phase !== "starting") return;
    if (!free) return back("start_failed");
    let permission = this.ports.recorder.permission();
    if (permission === "undetermined") {
      permission = (await this.ports.recorder.requestPermission().catch(() => false)) ? "granted" : "denied";
      if (!this.alive(epoch) || this.state.phase !== "starting") return;
      if (permission !== "granted") return back("denied");
      // Whatever let go of the phone while she was asked is waited for too.
      const still = await lineFree();
      if (!this.alive(epoch) || this.state.phase !== "starting") return;
      if (!still) return back("start_failed");
    }
    if (permission !== "granted") return back("denied");
    // Held by a screen that's gone (it can't let go any more): it's free.
    if (owner && owner !== this && !owner.disposed) return back("start_failed");
    owner = this;
    released = null;
    this.heard = undefined;
    this.runFrom = this.state.takes.length;
    if (!this.state.takes.length) this.started = this.ports.now();
    // From here the start is on the line, with whatever it stops or discards: nothing else starts until it's answered.
    const taking = this.take(epoch, previous, back);
    // One at a time, like every start on the line: none reaches the phone till the one before has answered.
    this.starting = taking.catch(() => undefined);
    return onLine(taking);
  }
  private async take(epoch: number, previous: DictationState, back: (notice: Notice) => void) {
    try { await this.ports.recorder.start(this.id); } catch (error) {
      return back((error as { code?: string } | null)?.code === "disk_full" ? "disk_full" : "start_failed");
    }
    if (!this.alive(epoch)) {
      // Cancelled, left, closed or wiped while the mic was starting: stop what it started and keep nothing of it. Never
      // once another screen has the phone: that recording is its own.
      const mine = !owner || owner === this;
      this.letGo();
      if (mine) await this.ports.recorder.discard().catch(() => undefined);
      return;
    }
    // A call or a new microphone can stop it before this runs: its event may have come already, or still be on its way.
    if (this.state.phase !== "starting") return;
    if (this.ports.recorder.state() !== "recording") return this.reconcile();
    // Still recording: a stop heard meanwhile was of a recording before this one.
    this.heard = undefined;
    this.base = totalSeconds(this.state);
    this.quietSince = null;
    this.meter.set({ levels: [], seconds: this.base });
    this.set({ phase: "recording", offlineStart: !this.ports.online() });
    void this.persist();
    this.ports.haptic("start");
    this.ports.announce(previous.takes.length ? "Recording again. Your earlier part is kept." : "Recording. Tap Done when you’ve finished.");
  }
  /** The phone stopped on its own while this screen waited on it, its event maybe not here yet: take what it kept. */
  private async reconcile() {
    const epoch = this.epoch, reason = this.heard ?? "error", parts = await onLine(this.ports.recorder.stop()).catch(() => [] as PartInfo[]);
    this.heard = undefined;
    if (this.alive(epoch)) this.onStopped(reason, parts);
  }

  private onLevel(db: number, seconds: number) {
    if (this.state.phase !== "recording") return;
    this.meter.set({ levels: [...this.meter.get().levels, levelFromDb(db)].slice(-LEVEL_HISTORY), seconds: this.base + seconds });
    // The recording's own clock, so a level that arrives late still counts where it was heard.
    if (db < SILENCE_DB) this.quietSince ??= seconds; else this.quietSince = null;
    if (this.quietSince !== null && seconds - this.quietSince >= SILENCE_SECONDS) void this.pause("silence");
    // The whole recording's ceiling, every part, pause and Continue together (`base` is everything kept before this
    // stretch): told a little before, then stopped and kept.
    else if (this.base + seconds >= this.maxSeconds) void this.stop("limit");
    else if (!this.state.nearLimit && this.base + seconds >= this.maxSeconds - Math.min(LIMIT_WARNING_SECONDS, this.maxSeconds / 4)) {
      this.set({ nearLimit: true });
      this.ports.announce(nearLimitCopy);
    }
  }
  /**
   * The phone couldn't save a stretch of what she just said (the module's `lost`): at a roll, when a stop follows, or
   * as her own Pause or Done writes out the last part, when none does. It's always what came after every part kept so
   * far: marked after the last one (or before the next, if none is kept yet), she's told how long it was, once, the
   * rest is kept, and Send now won't send these words itself.
   */
  private onLost(seconds: number) {
    if (!(seconds > 0)) return;
    const lostSeconds = (this.state.lostSeconds ?? 0) + seconds, last = this.state.takes.at(-1), { phase } = this.state;
    const takes = last ? this.state.takes.map((take) => take === last ? { ...take, gapAfter: true } : take) : this.state.takes,
      notice: Notice = last ? "dropped" : "unsaved";
    if (!last) this.gapNext = true;
    // Heard only once her words were ready: they're marked now, and wait for her to read them.
    if (phase === "ready") this.set({ takes, lostSeconds, text: assemble(takes), partial: true, sendAfter: false });
    else this.set({ takes, lostSeconds, notice, sendAfter: false });
    // A roll's loss is said with the stop that follows it. Pause and Done have no stop to follow: it's said now.
    if (phase !== "recording" && phase !== "starting") this.ports.announce(noticeText(notice, lostSeconds));
    void this.persist();
  }
  private onRolled(part: PartInfo) {
    for (const take of this.addParts([part])) this.sendEarly(take);
    void this.persist();
  }
  /** Never dropped: its parts are always taken, and anything short of Done or Stop on its way ends up stopped. */
  private onStopped(reason: NativeStop, parts: PartInfo[]) {
    const added = this.addParts(parts);
    if (this.state.phase === "starting" || this.state.phase === "recording" || this.state.phase === "paused") {
      this.letGo();
      this.set({ phase: "stopped", stopReason: stopReasonOf[reason], pauseReason: undefined });
      this.ports.haptic("stop");
      const said = this.state.takes.length ? "Recording stopped and kept. Continue, use it, or discard it." : "Recording stopped before anything was kept.",
        { notice } = this.state;
      this.ports.announce(notice === "dropped" || notice === "unsaved" ? `${noticeText(notice, this.state.lostSeconds)} ${said}` : said);
    }
    void this.persist();
    added.forEach((take) => this.sendEarly(take));
  }

  /** Pause: the microphone goes off and the part so far is written out. Only Resume turns it back on. */
  async pause(reason: "user" | "silence" = "user") {
    if (this.state.phase !== "recording") return;
    const epoch = this.epoch;
    this.set({ phase: "paused", pauseReason: reason });
    this.ports.haptic("stop");
    this.ports.announce(reason === "silence" ? "Still there? Recording paused after a long quiet. Everything is kept." : "Recording paused.");
    const parts = await onLine(this.ports.recorder.pause()).catch(() => [] as PartInfo[]);
    // The same recording: its parts are taken whatever she tapped since (they merge by name).
    if (!this.alive(epoch)) return;
    this.addParts(parts).forEach((take) => this.sendEarly(take));
    void this.persist();
    if ((this.state.phase as Phase) === "paused" && this.ports.recorder.state() === "idle") await this.reconcile();
  }
  async resume() {
    if (this.state.phase !== "paused") return;
    const epoch = this.epoch, still = () => this.alive(epoch) && (this.state.phase as Phase) === "recording";
    this.quietSince = null;
    this.set({ phase: "recording", pauseReason: undefined });
    try { await onLine(this.ports.recorder.resume()); } catch (error) {
      // Done, Pause, a stop or a discard came while it tried: theirs wins, and they have the parts.
      if (!still()) return;
      // What was said before is written out and kept; the phone lets go of it so Continue can start afresh.
      const notice: Notice = (error as { code?: string } | null)?.code === "disk_full" ? "disk_full" : "start_failed",
        parts = await onLine(this.ports.recorder.stop()).catch(() => [] as PartInfo[]);
      if (!this.alive(epoch)) return;
      this.addParts(parts);
      if (!still()) return void this.persist();
      this.letGo();
      this.set({ phase: "stopped", stopReason: "error", notice });
      void this.persist();
      return void this.ports.announce(noticeCopy[notice]);
    }
    if (!still()) return;
    if (this.ports.recorder.state() !== "recording") return this.reconcile();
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
    const closing = this.closing = onLine(this.ports.recorder.stop()).catch(() => [] as PartInfo[]), parts = await closing;
    if (owner === this) { owner = null; if (this.alive(epoch)) released = this; }
    // The module says `lost` before its stop answers; one turn more lets that event in before her words are put together.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (this.closing === closing) this.closing = null;
    if (!this.alive(epoch)) return false;
    this.addParts(parts);
    if (was === "recording") this.ports.haptic("stop");
    return true;
  }
  /** Stopped by leaving the screen, or at the ceiling: finalised and kept, with Continue on return. */
  async stop(reason: StopReason) {
    if (this.state.phase !== "recording" && this.state.phase !== "paused") return;
    const epoch = this.epoch;
    if (!(await this.close()) || !this.alive(epoch)) return;
    this.state.takes.forEach((take) => this.sendEarly(take));
    this.set({ phase: "stopped", stopReason: reason });
    void this.persist();
    this.ports.announce(reason === "limit" ? "The mic was on a long while, so it stopped by itself. Everything is kept. Use it, or discard it."
      : "Recording stopped and kept. Continue, use it, or discard it.");
  }
  /** Done (`sendAfter` false) or Send now (true). */
  async finish(sendAfter: boolean) {
    const { phase } = this.state;
    if (phase !== "recording" && phase !== "paused" && phase !== "stopped") return;
    const epoch = this.epoch;
    this.set({ sendAfter });
    if (!(await this.close()) || !this.alive(epoch)) return;
    void this.persist();
    await this.transcribe();
  }
  /** Failed, with the audio kept: the same parts, the same request IDs. */
  retry() {
    if (this.state.phase !== "failed" || !this.state.failure || !retryable(this.state.failure)) return;
    void this.transcribe();
  }

  /** The part as it is now (its request ID can be renewed while it waits). */
  private now(name: string) { return this.state.takes.find((take) => take.name === name); }
  /**
   * One part's request, in the account's line, waiting out a busy server as it asks. Null when cancelled. AI permission
   * is looked at as its turn comes, not when it was queued. An ID the API says was used for other audio (409, a bug
   * guard) is renewed once, and that goes again; a second 409 is shown like any server failure, with Try again. An early
   * send also looks again at its turn whether one before it stopped them all (a limit, sign-in or permission), and is
   * then left for Done.
   */
  private async request(name: string, signal: AbortSignal, report: Report, early = false) {
    for (let busy = 0; ; busy++) {
      try {
        return await inLine(async () => {
          if (!(await rest(notBefore - this.ports.now(), signal))) return null;
          const take = this.now(name);
          if (!take || (early && this.halted)) return null;
          if (!this.ports.consented()) throw new ApiError("AI permission is off for this account.", 403, true, undefined, "ai_consent_required");
          return this.ports.transcribe(take, (sent, total) => {
            if (!signal.aborted) report(total && sent >= total ? "transcribing" : "uploading", total ? Math.min(1, sent / total) : 0);
          }, signal, dictationTimeoutMs(take.seconds));
        });
      } catch (error) {
        if (signal.aborted) return null;
        if (conflict(error) && !this.renewed.has(name) && this.now(name)) {
          this.renewed.add(name);
          this.setTake(name, { requestId: this.ports.uuid() });
          void this.persist();
          busy--;
          continue;
        }
        if (!(error instanceof ApiError && error.code === "RATE_LIMITED")) throw error;
        // The wait it asks for holds back every part after this one, even when this one gives up here.
        notBefore = this.ports.now() + ((error.detail as { retryAfter?: number } | undefined)?.retryAfter ?? 5) * 1000;
        if (busy >= BUSY_RETRIES) throw error;
        report("waiting", 0, notBefore);
      }
    }
  }
  private setTake(name: string, change: Partial<Take>) {
    const take = this.now(name);
    if (!take) return;
    if (change.text !== undefined) words.set(change.requestId ?? take.requestId, change.text);
    this.state = { ...this.state, takes: this.state.takes.map((item) => item.name === name ? { ...item, ...change } : item) };
  }
  /** What one part's failure means for it: words, none, left out, or (answered) a failure to show. */
  private settleTake(name: string, error: unknown): Failure | undefined {
    const failure = failureOf(error);
    if (noSpeech(error)) this.setTake(name, { text: "" });
    // A part the server can't use, or one gone from the phone, is left out; the parts that worked still count.
    else if (leftOut(failure)) this.setTake(name, { unusable: failure });
    else return failure;
  }
  /** A finished part goes now, so the words are mostly back by the time she taps Done. */
  private sendEarly(take: Take) {
    if (this.halted || !this.ports.online() || !this.ports.consented() || take.text !== undefined || take.unusable || this.inflight.has(take.name)) return;
    const epoch = this.epoch, signal = this.early.signal, { name } = take;
    const run = (async (): Promise<Failure | undefined> => {
      try {
        const text = await this.request(name, signal, (...report) => {
          this.reported.set(name, report);
          this.reporters.get(name)?.(...report);
        }, true);
        if (text !== null && this.alive(epoch) && !signal.aborted) this.setTake(name, { text });
      } catch (error) {
        if (!this.alive(epoch) || signal.aborted) return;
        const failure = this.settleTake(name, error);
        if (failure && stopsEverything(failure)) this.halted = failure;
        return failure;
      }
    })();
    this.inflight.set(name, run);
    void run.finally(() => {
      if (this.inflight.get(name) !== run) return;
      this.inflight.delete(name); this.reported.delete(name);
    });
  }
  private dropEarly() { this.early.abort(); this.early = new AbortController(); }
  private fail(failure: Failure) {
    this.upload = undefined;
    this.set({ phase: "failed", failure, sending: undefined });
    this.ports.announce(failureCopy[failure]);
  }
  /**
   * No words to add. If the phone lost what she said, that's what she's told (it was said as it happened), never "no
   * words". Over at once, as a delivery is: the screen never waits on the disk to say so.
   */
  private async nothing() {
    const { takes, lostSeconds } = this.state;
    if (lostSeconds) this.reset({ notice: "unsaved", lostSeconds });
    else { this.reset({ notice: "no_speech" }); this.ports.announce(noticeCopy.no_speech); }
    await this.clear(takes);
  }

  private async transcribe() {
    const epoch = this.epoch, takes = this.state.takes;
    // She acted: early sends held back after a consent or limit failure may go again.
    this.halted = undefined;
    if (!takes.length) return this.nothing();
    if (!this.ports.consented()) return this.fail("consent");
    if (!this.ports.online() && takes.some((take) => take.text === undefined && !take.unusable)) return this.fail("offline");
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
      for (const { name, seconds: length } of group) {
        const share = seconds ? length / seconds : 1 / group.length, report: Report = (stage, fraction, until) => show(stage, done + fraction * share, until);
        const early = this.inflight.get(name);
        if (early) {
          // Already on its way from while she was talking: wait for it, showing its progress, rather than send it twice.
          const now = this.reported.get(name);
          if (now) report(...now); else show("uploading", done);
          this.reporters.set(name, report);
          const failure = await early;
          this.reporters.delete(name);
          if (!this.alive(epoch) || abort.signal.aborted) return;
          // It has just used up its own tries: say so now rather than start them all again.
          if (failure) return this.fail(failure);
        }
        const current = this.now(name);
        if (!current || current.text !== undefined || current.unusable) { done += share; continue; }
        show("uploading", done);
        try {
          const text = await this.request(name, abort.signal, report);
          if (text === null || !this.alive(epoch) || abort.signal.aborted) return;
          this.setTake(name, { text });
        } catch (error) {
          if (!this.alive(epoch) || abort.signal.aborted) return;
          const failure = this.settleTake(name, error);
          if (failure) return this.fail(failure);
        }
        done += share;
      }
    }
    this.upload = undefined;
    const text = assemble(this.state.takes), unusable = this.state.takes.find((take) => take.unusable)?.unusable, missing = incomplete(this.state.takes);
    if (!text) return unusable ? this.fail(unusable) : this.nothing();
    // Send now only ever sends every word: with anything missing, she reads it first.
    this.set({ phase: "ready", text, partial: missing, sendAfter: this.state.sendAfter && !missing, sending: undefined });
  }
  /** The chat on screen isn't this recording's, or she's left it: its words wait for her there, and won't send themselves. */
  hold() { if (this.state.sendAfter) this.set({ sendAfter: false }); }
  /** The words are in the question box: the audio goes, and so does everything else of this recording. */
  async delivered() {
    if (this.state.phase !== "ready") return;
    const { takes, sendAfter, partial, lostSeconds } = this.state;
    // Clean at once, so the same words can't be handed over twice. The loss was said when it happened: not again.
    const notice: Notice | undefined = lostSeconds ? "dropped" : partial ? "partial" : undefined;
    this.reset(notice ? { notice, ...(lostSeconds ? { lostSeconds } : {}) } : {});
    this.ports.haptic("added");
    this.ports.announce(notice === "dropped" ? "Added to your question. Check it, then send it yourself." : notice === "partial" ? noticeCopy.partial
      : sendAfter ? "Added to your question." : "Added to your question. Edit it, then send.");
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
  /** Which recording this is now: a question asked about it hands this to `discardIf`. */
  get which() { return this.recording; }
  /**
   * Delete, answered to a question asked about recording `which`: only while it's still that one. A stop meanwhile (a
   * call, a lock, the limit) keeps it the same recording; used, discarded or wiped since, it's over and nothing goes.
   */
  async discardIf(which: number) {
    if (this.disposed || which !== this.recording) return;
    await this.discard();
  }
  /** Everything goes: the microphone, every part, every request still to go, and every word already back. */
  async discard() {
    if (this.state.phase === "idle" && !this.state.takes.length) return void this.reset();
    // A start still on its way discards what it started itself, once the phone has answered it: a discard sent now could
    // reach the phone first, and take the parts the recording before still has there.
    const takes = this.state.takes, held = owner === this && this.state.phase !== "starting";
    this.reset();
    this.letGo();
    // The phone's discard is on the line, so the mic tapped again at once waits for it; what's forgotten is this
    // recording's, named now, never what this screen records after it (or after a wipe gave it a new session).
    const discarding = held ? onLine(this.ports.recorder.discard()).catch(() => undefined) : undefined;
    await Promise.all([discarding, this.clear(takes)]);
    this.ports.announce("Recording discarded.");
  }
  /**
   * This screen goes on under `id`: the session it had is finished, and forgotten after anything still queued for it,
   * unless a discard or delivery has already done that (a recording stopped before anything was kept never got to).
   */
  private renew(id: string) {
    const was = this.id;
    this.id = id;
    if (!finished.has(was)) void this.clear([], was);
  }
  /**
   * A recording's files and saved index go. Its session is finished at once, as this is called: from here nothing saves,
   * offers or adopts it, whatever is still queued for it (lib/dictation-files.ts).
   */
  private async clear(takes: Take[], id = this.id) {
    finished.add(id);
    takes.forEach((take) => { this.ports.release(take.name); words.delete(take.requestId); });
    const forgetting = this.queued(() => this.ports.forget(id)).catch(() => undefined);
    if (takes.length) await this.ports.recorder.remove(takes.map((take) => take.name)).catch(() => undefined);
    await forgetting;
  }
  /** What's kept now, as it's saved: never words. */
  saved(): SavedSession {
    const takes = this.state.takes.map(({ requestId, name, seconds, index, continues, gapBefore, gapAfter }) =>
        ({ requestId, name, seconds, index, continues, ...(gapBefore ? { gapBefore } : {}), ...(gapAfter ? { gapAfter } : {}) })),
      live = ["starting", "recording", "paused"].includes(this.state.phase);
    return { v: 3, id: this.id, binding: this.binding, started: this.started || this.ports.now(), takes, ...(live ? { recording: true } : {}) };
  }
  releaseHeld(name: string) { this.ports.release(name); }
  /**
   * A wipe: what this screen holds goes, words and all, and it records again only as a new session, so no part from
   * before can join it by name. Answers once the phone has let go of what it was doing for this screen.
   */
  wiped() {
    const had = owner === this;
    this.letGo();
    this.id = this.ports.uuid();
    // A start on its way first (it lets go of what it started), then whatever this screen still had on. A stop or a
    // pause on its way is on the line already.
    const letting = this.starting.then(() => had ? this.ports.recorder.discard() : undefined).catch(() => undefined);
    // Emptied even if one of its subscribers throws on hearing it.
    try { this.reset(); } catch { /* The state is already empty. */ }
    return letting;
  }
  /** An owed recording that won't be kept after all: its words, its holds and its files go. */
  dropHeld() {
    const takes = this.state.takes;
    takes.forEach((take) => { this.ports.release(take.name); words.delete(take.requestId); });
    if (takes.length) void this.ports.recorder.remove(takes.map((take) => take.name)).catch(() => undefined);
  }
  /** A closed screen's owed save, again. Done once it's written, or once this account is gone (a wipe took it all). */
  async settleOwed() {
    if (!owed.has(this)) return;
    if (!this.ports.current() || await this.persist()) {
      // Taken over or dropped while that was written: whoever has it now holds its parts.
      if (!owed.has(this)) return;
      owed.delete(this);
      this.state.takes.forEach((take) => this.ports.release(take.name));
    }
  }
  dismissNotice() { if (this.state.notice) this.set({ notice: undefined }); }
  /** A notice shown and said (VoiceOver doesn't read a changed line by itself on iOS). */
  notify(notice: Notice) {
    this.set({ notice });
    this.ports.announce(noticeText(notice, this.state.lostSeconds));
  }

  /** She left this screen: finalised and kept, and words on their way won't send themselves. Still starting, the start is called off. */
  leave() {
    this.hold();
    if (this.state.phase === "starting") {
      this.epoch++;
      this.letGo();
      if (!this.state.takes.length) return void this.reset();
      return void this.set({ phase: "stopped" });
    }
    void this.stop("left");
  }
  /**
   * Back in the foreground: if the phone stopped the recording while this screen couldn't hear (the app was suspended),
   * take what it kept.
   */
  async sync() {
    // Back in front: a save that didn't reach the disk goes again (nothing she sees changes; her parts are all held).
    if (this.unsaved && !this.disposed) void this.persist();
    if (!this.mine() || (this.state.phase !== "recording" && this.state.phase !== "paused") || this.ports.recorder.state() !== "idle") return;
    const epoch = this.epoch, parts = await onLine(this.ports.recorder.stop()).catch(() => [] as PartInfo[]);
    if (this.mine() && this.alive(epoch)) this.onStopped("background", parts);
  }

  /**
   * A recording kept for this chat from before (the app was closed, or she was elsewhere), offered only with AI
   * permission on now. Words already back in this run of the app go straight to the box, never sent, unless a notice
   * about the recording she used is on screen; otherwise it's offered as if just stopped. It goes on as the same
   * recording, under its own session (written again in place, so a crash never leaves two copies or none), never under
   * one this screen had for another.
   */
  adopt(saved: SavedSession, uri: (name: string) => string) {
    if (this.disposed || this.state.phase !== "idle" || this.state.takes.length || !saved.takes.length || !sameBinding(this.binding, saved.binding)
      || !this.ports.consented() || finished.has(saved.id)) return false;
    const takes: Take[] = [...saved.takes].sort((a, b) => a.index - b.index).map((take, index) => ({
      ...take, index, uri: uri(take.name), ...(words.has(take.requestId) ? { text: words.get(take.requestId) } : {}),
    }));
    // Cut off by the app closing: its end is a known gap, like any other ([part missing], never sent by itself), and
    // the mark is saved with the take, so it outlives this screen.
    const cut = !!(saved.lost || saved.recording);
    if (cut) takes[takes.length - 1] = { ...takes[takes.length - 1], gapAfter: true };
    // What she was just told about the recording she used stays on screen beside this one, marked as about that one.
    const { notice, lostSeconds, earlier } = this.state,
      told = notice && outcomes.has(notice) ? { notice, earlier: earlier ?? (lostSeconds ? { lostSeconds } : {}) } : {};
    this.reset();
    if (saved.id !== this.id) this.renew(saved.id);
    takes.forEach((take) => this.ports.hold(take.name));
    this.started = saved.started;
    // Words already back go straight to the box, unless she's still being told about the one she used: then this one
    // waits beside that notice for her tap, so the notice isn't gone before she's read it.
    const text = !told.notice && takes.every((take) => take.text !== undefined) ? assemble(takes) : "";
    if (text) this.replace({ ...idleState, phase: "ready", takes, text, ...(incomplete(takes) ? { partial: true } : {}) });
    else this.replace({ ...idleState, ...told, phase: "stopped", stopReason: "recovered", takes, ...(cut ? { cut: true } : {}) });
    void this.persist().catch(() => undefined);
    return true;
  }

  /**
   * The screen is going away. "keep": finalise and leave the parts on disk for this chat's next screen. "discard":
   * signed out, erased or AI permission withdrawn, so nothing is kept. Resolves once the phone has let go, a start on
   * its way included; the next screen's start waits for that. No event reaches it after this (one `lost` from the
   * last write of a "keep" aside, which marks what's saved).
   */
  dispose(mode: "keep" | "discard") {
    if (this.disposed) return handover;
    this.disposed = true;
    this.keeping = mode === "keep";
    if (released === this && mode === "discard") released = null;
    // What a discard forgets is this session, named now: a wipe meanwhile gives the screen a new one.
    const id = this.id;
    const done = (async () => {
      this.upload?.abort(); this.upload = undefined; this.dropEarly();
      const epoch = ++this.epoch;
      // A start on its way sees it's closed, and lets go of the mic itself.
      await this.starting;
      if (mode === "discard") {
        const takes = this.state.takes;
        if (owner === this) { this.letGo(); await this.ports.recorder.discard().catch(() => undefined); }
        this.reset();
        await this.clear(takes, id);
      } else {
        const { phase } = this.state, closing = this.closing;
        if ((phase === "recording" || phase === "paused") && owner === this) {
          // A part lost in this last write still reaches it, and is saved marked.
          owner = null; released = this;
          // Not if a wipe emptied this screen meanwhile: those parts are gone.
          const parts = await this.ports.recorder.stop().catch(() => [] as PartInfo[]);
          if (epoch === this.epoch) this.addParts(parts);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        // Done on its way as the screen goes: its parts are kept for next time, its words aren't waited for. A part lost
        // in that last write still reaches it, one turn after the stop answers, as above.
        else if (closing) {
          if (owner === this) owner = null;
          released = this;
          const parts = await closing;
          if (epoch === this.epoch) this.addParts(parts);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        this.letGo();
        if (["starting", "recording", "paused", "closing", "sending"].includes(this.state.phase)) this.set({ phase: this.state.takes.length ? "stopped" : "idle", sending: undefined });
        // Kept for this chat only once it's on disk. Until then its parts stay held and the save is owed.
        if (await this.persist() || !this.state.takes.length || !this.ports.current()) this.state.takes.forEach((take) => this.ports.release(take.name));
        else owed.add(this);
      }
    })().finally(() => {
      // Whatever a port or a subscriber threw on the way: this screen is closed, and hears nothing more.
      this.letGo();
      if (released === this) released = null;
      this.keeping = false;
      screens.delete(this);
      this.listeners.clear();
      try { this.unlisten(); } catch { /* Already let go. */ }
    });
    // After whatever the phone was already letting go of (another closing screen, a wipe), never instead of it.
    join(done);
    return done;
  }
}
