import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  BUSY_RETRIES, CEILING_WARNING_SECONDS, DictationController, MIN_FREE_BYTES, SILENCE_SECONDS, appendDictation, dictationConfig, dictationTimeoutMs,
  failureCopy, failureOf, formatElapsed, joinTakes, levelFromDb, retryable, spokenElapsed, takeCeiling, totalSeconds, type DictationPorts, type Take,
} from "./dictation";
import { overLimitLine, questionBytes, questionLimit, questionLimitLine } from "./ask-limit";
import type { Bootstrap } from "./models";

/** A recorder, files and an API that only exist in memory, driven by the test. */
type Permission = { granted: boolean; canAskAgain: boolean };
function harness({ ceiling = 7200, permission = { granted: true, canAskAgain: true } as Permission, ask }: { ceiling?: number; permission?: Permission; ask?: Permission } = {}) {
  let made = 0, ids = 0, errorListener: (() => void) | undefined;
  const files = new Set<string>(), mic = { recording: false, seconds: 0, db: -20 as number | null }, awake: boolean[] = [],
    online = { now: true }, saved: unknown[] = [];
  const recorder = {
    permission: vi.fn(async () => permission),
    requestPermission: vi.fn(async () => ask ?? permission),
    begin: vi.fn(async () => { const uri = `file:///cache/ExpoAudio/recording-${++made}.m4a`; files.add(uri); mic.recording = true; mic.seconds = 0; return uri; }),
    pause: vi.fn(() => { mic.recording = false; }),
    resume: vi.fn(() => { mic.recording = true; }),
    finish: vi.fn(async () => { mic.recording = false; }),
    status: vi.fn(() => ({ recording: mic.recording, seconds: mic.seconds, db: mic.db })),
    end: vi.fn(async () => undefined),
    onError: vi.fn((listener: () => void) => { errorListener = listener; return () => { errorListener = undefined; }; }),
  };
  const transcribe = vi.fn<DictationPorts["transcribe"]>(async (take: Take, progress) => { progress(1000, 1000); return `words of ${take.uri.slice(-15)}`; });
  const ports: DictationPorts = {
    recorder, transcribe,
    size: vi.fn(async () => 1000),
    remove: vi.fn(async (uri: string) => { files.delete(uri); }),
    freeBytes: vi.fn(async () => MIN_FREE_BYTES * 10),
    save: vi.fn(async (session) => { saved.push(structuredClone(session)); }),
    forget: vi.fn(async () => undefined),
    keepAwake: vi.fn((on: boolean) => { awake.push(on); }),
    haptic: vi.fn(),
    announce: vi.fn(),
    online: () => online.now,
    now: () => Date.now(),
    uuid: () => `id-${++ids}`,
    current: () => true,
  };
  const controller = new DictationController(ports, "owner-a", "juniper", ceiling);
  const talk = (seconds: number, db = -20) => {
    // The recorder's own clock and level, read at each 100 ms tick.
    for (let elapsed = 0; elapsed < seconds * 1000; elapsed += 100) { mic.seconds += 0.1; mic.db = db; vi.advanceTimersByTime(100); }
  };
  return { controller, ports, recorder, transcribe, files, mic, awake, online, saved, talk, error: () => errorListener?.() };
}
const settle = () => new Promise<void>((resolve) => { queueMicrotask(resolve); });
async function flush() { for (let i = 0; i < 20; i++) await settle(); }
beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("the words", () => {
  it("adds to the end of what's typed with one space, keeps a line break she left, and never replaces it", () => {
    expect(appendDictation("", "  Hello there ")).toBe("Hello there");
    expect(appendDictation("Is this normal?", "She slept four hours")).toBe("Is this normal? She slept four hours");
    expect(appendDictation("First line\n", "second")).toBe("First line\nsecond");
    expect(appendDictation("Typed ", "spoken")).toBe("Typed spoken");
    expect(appendDictation("Kept", "   ")).toBe("Kept");
  });
  it("joins takes in the order she spoke them, skipping one with no speech", () => {
    expect(joinTakes(["one.", "", undefined, " two. "])).toBe("one. two.");
  });
  it("shows h:mm:ss past an hour, and says it in words for VoiceOver", () => {
    expect(formatElapsed(5)).toBe("0:05");
    expect(formatElapsed(754)).toBe("12:34");
    expect(formatElapsed(3723)).toBe("1:02:03");
    expect(spokenElapsed(3720)).toBe("1 hour 2 minutes");
    expect(spokenElapsed(61)).toBe("1 minute 1 second");
  });
  it("moves the bars for a quiet voice and doesn't flatten a loud one", () => {
    expect(levelFromDb(-160)).toBe(0);
    expect(levelFromDb(null)).toBe(0);
    expect(levelFromDb(-40)).toBeGreaterThan(0.4);
    expect(levelFromDb(0)).toBe(1);
  });
  it("gives a long take more time, within sensible bounds", () => {
    expect(dictationTimeoutMs(10, 40000)).toBe(120000);
    expect(dictationTimeoutMs(3600, 14_400_000)).toBeGreaterThan(dictationTimeoutMs(600, 2_400_000));
    expect(dictationTimeoutMs(7200, 28_800_000)).toBe(45 * 60 * 1000);
  });
});

describe("what bootstrap offers", () => {
  const boot = (extra: Partial<Bootstrap>) => ({ ai_available: true, ...extra }) as Bootstrap;
  it("shows no mic when dictation is missing, off, or AI is unavailable", () => {
    expect(dictationConfig(boot({}))).toBeNull();
    expect(dictationConfig(boot({ dictation: { available: false } }))).toBeNull();
    expect(dictationConfig(boot({ ai_available: false, dictation: { available: true } }))).toBeNull();
    expect(dictationConfig(boot({ dictation: { available: true, max_seconds: 7200, max_bytes: 50_000_000 } }))).toEqual({ maxSeconds: 7200, maxBytes: 50_000_000 });
  });
  it("stops a take at whichever ceiling comes first, seconds or bytes", () => {
    expect(takeCeiling({ maxSeconds: 7200 })).toBe(7200);
    expect(takeCeiling({ maxSeconds: 7200, maxBytes: 10_000_000 })).toBe(2250);
  });
  it("reads the question limit from one place, 4000 when missing", () => {
    expect(questionLimit(boot({}))).toBe(4000);
    expect(questionLimit(boot({ ask: { max_question_chars: 12000 } }))).toBe(12000);
    expect(questionLimit(boot({ ask: { max_question_chars: -1 } }))).toBe(4000);
    expect(questionLimit(boot({ ask: { max_question_chars: 60000 } }))).toBe(60000);
    expect(overLimitLine(4000, 4000)).toBe("");
    expect(overLimitLine(4312, 4000)).toBe("Your question is 4,312 characters. Ask takes up to 4,000, so shorten it by 312 to send it. Nothing has been cut.");
  });
});

describe("failures keep the recording", () => {
  it.each([
    [new ApiError("x", 403, false, undefined, "ai_consent_required"), "consent"],
    [new ApiError("x", 503, false, undefined, "dictation_unavailable"), "unavailable"],
    [new ApiError("x", 413, false, undefined, "dictation_too_long"), "too_long"],
    [new ApiError("x", 422, false, undefined, "dictation_unreadable"), "unreadable"],
    [new ApiError("x", 429, false, undefined, "baby_ai_daily_limit"), "daily_limit"],
    [new ApiError("x", 429), "busy"],
    [new ApiError("x", 500), "server"],
    [new ApiError("x", 0), "network"],
    [new ApiError("x", 0, false, undefined, "dictation_timeout"), "timeout"],
    [new ApiError("x", 401), "signin"],
    [new TypeError("fetch"), "network"],
  ] as const)("reads %o as %s", (error, failure) => { expect(failureOf(error)).toBe(failure); });
  it("says the recording is kept wherever Try again can help, and offers it only there", () => {
    for (const [failure, copy] of Object.entries(failureCopy)) {
      if (retryable(failure as keyof typeof failureCopy)) expect(copy).toMatch(/kept/);
    }
    expect(retryable("unreadable")).toBe(false);
    expect(retryable("too_long")).toBe(false);
  });
});

describe("recording and transcribing", () => {
  it("asks for the microphone the first time, records, shows Transcribing, and hands over the words once", async () => {
    const h = harness({ permission: { granted: false, canAskAgain: true }, ask: { granted: true, canAskAgain: false } });
    await h.controller.start();
    expect(h.recorder.requestPermission).toHaveBeenCalledOnce();
    expect(h.controller.state.phase).toBe("recording");
    expect(h.ports.haptic).toHaveBeenCalledWith("start");
    expect(h.awake.at(-1)).toBe(true);
    h.talk(3);
    expect(h.controller.state.current).toBeGreaterThan(2.5);
    expect(h.controller.state.levels.length).toBeGreaterThan(0);
    let resolve!: (text: string) => void;
    h.transcribe.mockImplementationOnce((_take, progress) => { progress(400, 1000); return new Promise((done) => { resolve = done; }); });
    const finishing = h.controller.finish(false);
    await flush();
    expect(h.recorder.finish).toHaveBeenCalledOnce();
    expect(h.recorder.end).toHaveBeenCalledOnce();
    expect(h.controller.state.phase).toBe("sending");
    expect(h.controller.state.sending).toMatchObject({ stage: "uploading", sent: 400, total: 1000 });
    expect(h.awake.at(-1)).toBe(true);
    resolve("She slept four hours.");
    await finishing;
    expect(h.controller.state).toMatchObject({ phase: "ready", text: "She slept four hours.", sendAfter: false });
    expect(h.awake.at(-1)).toBe(false);
    // The audio stays until the words are in the box.
    expect(h.files.size).toBe(1);
    await Promise.all([h.controller.delivered(), h.controller.delivered()]);
    expect(h.controller.state.phase).toBe("idle");
    expect(h.files.size).toBe(0);
    expect(h.ports.forget).toHaveBeenCalled();
    expect(h.ports.haptic).toHaveBeenCalledWith("added");
    expect(vi.mocked(h.ports.haptic).mock.calls.filter(([kind]) => kind === "added")).toHaveLength(1);
  });
  it("says Transcribing once every byte is out, so a long one never looks stuck at 100%", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    let resolve!: (text: string) => void;
    h.transcribe.mockImplementationOnce((_take, progress) => { progress(1000, 1000); return new Promise((done) => { resolve = done; }); });
    const finishing = h.controller.finish(true);
    await flush();
    expect(h.controller.state.sending?.stage).toBe("transcribing");
    resolve("ok"); await finishing;
    expect(h.controller.state).toMatchObject({ phase: "ready", sendAfter: true });
  });
  it("a cancelled transcription keeps the audio, and its late answer never lands", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    let resolve!: (text: string) => void;
    h.transcribe.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const finishing = h.controller.finish(false);
    await flush();
    await h.controller.cancel();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: "cancelled" });
    expect(h.transcribe.mock.calls[0][2].aborted).toBe(true);
    resolve("late words"); await finishing;
    expect(h.controller.state.phase).toBe("stopped");
    expect(h.controller.state.text).toBeUndefined();
    expect(h.files.size).toBe(1);
    expect(h.awake.at(-1)).toBe(false);
  });
  it.each([
    ["no connection", new ApiError("x", 0), "network"],
    ["a server error", new ApiError("x", 500), "server"],
    ["a timeout", new ApiError("x", 0, false, undefined, "dictation_timeout"), "timeout"],
    ["the AI being off", new ApiError("x", 503, false, undefined, "dictation_unavailable"), "unavailable"],
    ["a rate limit", new ApiError("x", 429), "busy"],
  ])("after %s, keeps the audio and Try again sends the same request ID", async (_name, error, failure) => {
    const h = harness();
    await h.controller.start(); h.talk(2);
    h.transcribe.mockRejectedValueOnce(error);
    await h.controller.finish(false);
    expect(h.controller.state).toMatchObject({ phase: "failed", failure });
    expect(h.files.size).toBe(1);
    expect(h.awake.at(-1)).toBe(false);
    expect(h.ports.announce).toHaveBeenLastCalledWith(failureCopy[failure as keyof typeof failureCopy]);
    const first = h.transcribe.mock.calls[0][0].requestId;
    h.controller.retry();
    await flush();
    expect(h.transcribe).toHaveBeenCalledTimes(2);
    expect(h.transcribe.mock.calls[1][0].requestId).toBe(first);
    expect(h.controller.state.phase).toBe("ready");
  });
  it("doesn't offer Try again for a recording the server can't read", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.transcribe.mockRejectedValueOnce(new ApiError("x", 422, false, undefined, "dictation_unreadable"));
    await h.controller.finish(false);
    h.controller.retry(); await flush();
    expect(h.transcribe).toHaveBeenCalledOnce();
    expect(h.controller.state.failure).toBe("unreadable");
  });
  it("offline when she taps Done: kept, nothing sent, and said plainly", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.online.now = false;
    await h.controller.finish(false);
    expect(h.transcribe).not.toHaveBeenCalled();
    expect(h.controller.state).toMatchObject({ phase: "failed", failure: "offline" });
    expect(h.files.size).toBe(1);
  });
  it("offline before starting still records, and says the words come once connected", async () => {
    const h = harness();
    h.online.now = false;
    await h.controller.start();
    expect(h.controller.state).toMatchObject({ phase: "recording", offlineStart: true });
  });
  it("no speech gets its own friendly line, and nothing is kept", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.transcribe.mockRejectedValueOnce(new ApiError("x", 422, false, undefined, "dictation_no_speech"));
    await h.controller.finish(false);
    expect(h.controller.state).toMatchObject({ phase: "idle", notice: "no_speech" });
    expect(h.files.size).toBe(0);
  });
  it("double taps on Mic, Done or Send do nothing extra", async () => {
    const h = harness();
    await Promise.all([h.controller.start(), h.controller.start()]);
    expect(h.recorder.begin).toHaveBeenCalledOnce();
    h.talk(1);
    await Promise.all([h.controller.finish(false), h.controller.finish(true)]);
    expect(h.transcribe).toHaveBeenCalledOnce();
    expect(h.recorder.finish).toHaveBeenCalledOnce();
  });
});

describe("before recording", () => {
  it("denied: no system prompt again, and a line that leads to Settings", async () => {
    const h = harness({ permission: { granted: false, canAskAgain: false } });
    await h.controller.start();
    expect(h.recorder.requestPermission).not.toHaveBeenCalled();
    expect(h.recorder.begin).not.toHaveBeenCalled();
    expect(h.controller.state).toMatchObject({ phase: "idle", notice: "denied" });
  });
  it("a phone almost out of space says so before recording anything", async () => {
    const h = harness();
    vi.mocked(h.ports.freeBytes).mockResolvedValueOnce(MIN_FREE_BYTES - 1);
    await h.controller.start();
    expect(h.recorder.begin).not.toHaveBeenCalled();
    expect(h.controller.state.notice).toBe("disk_full");
  });
  it("a microphone that won't start (a call on) gives the audio back and says so", async () => {
    const h = harness();
    h.recorder.begin.mockRejectedValueOnce(new Error("busy"));
    await h.controller.start();
    expect(h.recorder.end).toHaveBeenCalledOnce();
    expect(h.controller.state).toMatchObject({ phase: "idle", notice: "start_failed" });
    expect(h.awake).not.toContain(true);
  });
  it("cancelled while the mic was starting: stopped, and its file deleted", async () => {
    const h = harness();
    let open!: () => void;
    h.recorder.begin.mockImplementationOnce(async () => { await new Promise<void>((done) => { open = done; }); h.files.add("file:///cache/ExpoAudio/late.m4a"); return "file:///cache/ExpoAudio/late.m4a"; });
    const starting = h.controller.start();
    await flush();
    await h.controller.discard();
    open(); await starting;
    expect(h.recorder.finish).toHaveBeenCalled();
    expect(h.files.size).toBe(0);
    expect(h.controller.state.phase).toBe("idle");
  });
});

describe("what else happens to the phone", () => {
  it("a call or Siri finalises and keeps the take; Continue adds another and the words come back as one, in order", async () => {
    const h = harness();
    await h.controller.start(); h.talk(2);
    h.mic.recording = false; vi.advanceTimersByTime(100); await flush();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: "interrupted" });
    expect(h.controller.state.takes).toMatchObject([{ finalized: true }]);
    expect(h.recorder.end).toHaveBeenCalled();
    expect(h.saved.at(-1)).toMatchObject({ owner: "owner-a", child: "juniper", takes: [{ finalized: true }] });
    expect(h.awake.at(-1)).toBe(false);
    await h.controller.start(); h.talk(1);
    expect(h.controller.state.takes).toHaveLength(2);
    expect(totalSeconds(h.controller.state)).toBeGreaterThan(2.5);
    h.transcribe.mockResolvedValueOnce("Before the call.").mockResolvedValueOnce("After it.");
    await h.controller.finish(false);
    expect(h.transcribe.mock.calls.map(([take]) => take.uri)).toEqual(["file:///cache/ExpoAudio/recording-1.m4a", "file:///cache/ExpoAudio/recording-2.m4a"]);
    expect(new Set(h.transcribe.mock.calls.map(([take]) => take.requestId)).size).toBe(2);
    expect(h.controller.state.text).toBe("Before the call. After it.");
  });
  it("Try again after a failure on the second take resends only that one", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1); await h.controller.stop("interrupted");
    await h.controller.start(); h.talk(1);
    h.transcribe.mockResolvedValueOnce("one").mockRejectedValueOnce(new ApiError("x", 0));
    await h.controller.finish(false);
    expect(h.controller.state.phase).toBe("failed");
    h.transcribe.mockResolvedValueOnce("two");
    h.controller.retry(); await flush();
    expect(h.transcribe).toHaveBeenCalledTimes(3);
    expect(h.transcribe.mock.calls[2][0].requestId).toBe(h.transcribe.mock.calls[1][0].requestId);
    expect(h.controller.state.text).toBe("one two");
  });
  it("one take with no speech beside another adds nothing and loses nothing", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1); await h.controller.stop("background");
    await h.controller.start(); h.talk(1);
    h.transcribe.mockRejectedValueOnce(new ApiError("x", 422, false, undefined, "dictation_no_speech")).mockResolvedValueOnce("Only this.");
    await h.controller.finish(false);
    expect(h.controller.state.text).toBe("Only this.");
  });
  it("doesn't mistake the recorder's first moments for a call", async () => {
    const h = harness();
    await h.controller.start();
    h.mic.recording = false; vi.advanceTimersByTime(300); await flush();
    expect(h.controller.state.phase).toBe("recording");
  });
  it("a microphone that changes and keeps going (headphones, Bluetooth) carries on", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    // The recorder kept recording through the route change.
    h.talk(1);
    expect(h.controller.state.phase).toBe("recording");
  });
  it("the recorder failing by itself stops and keeps what it has", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.error(); await flush();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: "error" });
  });
  it.each([["locking or leaving the app", "background"], ["leaving Ask", "left"]] as const)("%s finalises and keeps it", async (_name, reason) => {
    const h = harness();
    await h.controller.start(); h.talk(2);
    if (reason === "background") h.controller.background(); else h.controller.leave();
    await flush();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: reason });
    expect(h.controller.state.takes[0].finalized).toBe(true);
    expect(h.awake.at(-1)).toBe(false);
  });
  it("a request already on its way carries on when she leaves the app", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    let resolve!: (text: string) => void;
    h.transcribe.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const finishing = h.controller.finish(false);
    await flush();
    h.controller.background();
    resolve("still came"); await finishing;
    expect(h.controller.state).toMatchObject({ phase: "ready", text: "still came" });
  });
  it("pause lets the phone lock; resume keeps the same take", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.controller.pause();
    expect(h.controller.state).toMatchObject({ phase: "paused", pauseReason: "user" });
    expect(h.awake.at(-1)).toBe(false);
    h.controller.resume();
    expect(h.controller.state.phase).toBe("recording");
    expect(h.awake.at(-1)).toBe(true);
    expect(h.recorder.begin).toHaveBeenCalledOnce();
    h.talk(1);
    expect(h.controller.state.takes).toHaveLength(1);
  });
  it("a forgotten mic pauses after minutes of quiet and asks if she's still there, keeping everything", async () => {
    const h = harness();
    await h.controller.start(); h.talk(5);
    h.talk(SILENCE_SECONDS - 1, -70);
    expect(h.controller.state.phase).toBe("recording");
    h.talk(2, -70);
    expect(h.controller.state).toMatchObject({ phase: "paused", pauseReason: "silence" });
    expect(h.ports.announce).toHaveBeenLastCalledWith(expect.stringContaining("Still there?"));
    expect(h.controller.state.takes).toHaveLength(1);
  });
  it("a noisy room or speech resets the quiet clock", async () => {
    const h = harness();
    await h.controller.start();
    h.talk(SILENCE_SECONDS - 10, -70); h.talk(1, -30); h.talk(SILENCE_SECONDS - 10, -70);
    expect(h.controller.state.phase).toBe("recording");
  });
  it("warns only near the safety ceiling, then stops, keeps it, and lets her carry on in a new take", async () => {
    const h = harness({ ceiling: 600 });
    await h.controller.start(); h.talk(600 - CEILING_WARNING_SECONDS - 5);
    expect(h.controller.state.nearCeiling).toBe(false);
    h.talk(10);
    expect(h.controller.state.nearCeiling).toBe(true);
    h.talk(CEILING_WARNING_SECONDS); await flush();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: "ceiling", nearCeiling: false });
    await h.controller.start();
    expect(h.controller.state.takes).toHaveLength(2);
  });
});

describe("leaving the account or the screen", () => {
  it("another account or child mid-recording: everything is deleted and nothing is saved for later", async () => {
    const h = harness();
    await h.controller.start(); h.talk(2);
    const seen = vi.fn(); h.controller.subscribe(seen);
    await h.controller.dispose("discard");
    expect(h.files.size).toBe(0);
    expect(h.ports.forget).toHaveBeenCalled();
    expect(h.awake.at(-1)).toBe(false);
    expect(h.recorder.end).toHaveBeenCalled();
    seen.mockClear();
    await h.controller.start();
    expect(h.recorder.begin).toHaveBeenCalledOnce();
    expect(seen).not.toHaveBeenCalled();
  });
  it("signed out or switched mid-upload: the late answer never lands anywhere", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    const seen = vi.fn();
    let resolve!: (text: string) => void;
    h.transcribe.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const finishing = h.controller.finish(true);
    await flush();
    h.controller.subscribe(seen);
    await h.controller.dispose("discard");
    seen.mockClear();
    resolve("another account's words"); await finishing;
    expect(seen).not.toHaveBeenCalled();
    expect(h.controller.state.text).toBeUndefined();
    expect(h.files.size).toBe(0);
  });
  it("this screen closing for the same person finalises the take and saves it for the next Ask screen", async () => {
    const h = harness();
    await h.controller.start(); h.talk(3);
    await h.controller.dispose("keep");
    expect(h.recorder.finish).toHaveBeenCalledOnce();
    expect(h.saved.at(-1)).toMatchObject({ v: 1, owner: "owner-a", child: "juniper", takes: [{ finalized: true, uri: "file:///cache/ExpoAudio/recording-1.m4a" }] });
    expect(h.files.size).toBe(1);
    expect(h.awake.at(-1)).toBe(false);
  });
  it("a kept recording comes back as stopped, ready to continue, use or discard", async () => {
    const h = harness();
    expect(h.controller.adopt({ v: 1, id: "old", owner: "owner-a", child: "juniper",
      takes: [{ requestId: "r1", uri: "file:///cache/ExpoAudio/a.m4a", seconds: 40, finalized: true }, { requestId: "r2", uri: "file:///cache/ExpoAudio/b.m4a", seconds: 3, finalized: false }] })).toBe(true);
    await flush();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: "recovered", takes: [{ requestId: "r1" }] });
    expect(h.ports.forget).toHaveBeenCalledWith("old");
    await h.controller.finish(false);
    expect(h.transcribe.mock.calls[0][0].requestId).toBe("r1");
  });
  it("a long recording discarded on purpose goes completely", async () => {
    const h = harness();
    await h.controller.start(); h.talk(2); await h.controller.stop("interrupted");
    await h.controller.discard();
    expect(h.controller.state.phase).toBe("idle");
    expect(h.files.size).toBe(0);
    expect(h.ports.announce).toHaveBeenLastCalledWith("Recording discarded.");
  });
});

describe("Ask's byte guard", () => {
  it("counts a question as its request carries it: UTF-8 inside JSON", () => {
    expect(questionBytes("abc")).toBe(5);
    expect(questionBytes("👶")).toBe(6);
    expect(questionBytes("line\nbreak")).toBe(13);
  });
  it("dense emoji reaches the byte guard before the character limit, and is said plainly with nothing cut", () => {
    expect(questionLimitLine("Plain words. ".repeat(4000), 60000)).toBe("");
    // 40,000 emoji are 40,000 characters to the API (80,000 in a JavaScript string), and 160 KB.
    expect(questionLimitLine("👶".repeat(40000), 60000)).toMatch(/too long to send as written: emoji/);
    expect(questionLimitLine("👶".repeat(20000), 60000)).toBe("");
    expect(questionLimitLine("x".repeat(60001), 60000)).toMatch(/60,001 characters/);
  });
});

describe("a busy server", () => {
  const busy = (seconds: number) => new ApiError("x", 429, false, undefined, "RATE_LIMITED", { retryAfter: seconds });
  it("is waited out as it asks, with the same request, before anything is shown as an error", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.transcribe.mockRejectedValueOnce(busy(5)).mockRejectedValueOnce(busy(2)).mockResolvedValueOnce("after the wait");
    const finishing = h.controller.finish(false);
    await flush();
    expect(h.controller.state.sending).toMatchObject({ stage: "waiting" });
    expect(h.transcribe).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4900); await flush();
    expect(h.transcribe).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100); await flush();
    expect(h.transcribe).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(2000); await finishing;
    expect(new Set(h.transcribe.mock.calls.map(([take]) => take.requestId)).size).toBe(1);
    expect(h.controller.state).toMatchObject({ phase: "ready", text: "after the wait" });
  });
  it(`after ${BUSY_RETRIES} waits, says so and keeps the recording for Try again`, async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.transcribe.mockRejectedValue(busy(1));
    const finishing = h.controller.finish(false);
    for (let i = 0; i < 10; i++) { await flush(); vi.advanceTimersByTime(1000); }
    await finishing;
    expect(h.transcribe).toHaveBeenCalledTimes(BUSY_RETRIES + 1);
    expect(h.controller.state).toMatchObject({ phase: "failed", failure: "busy" });
    expect(h.files.size).toBe(1);
  });
  it("Cancel during the wait stops it and keeps the recording", async () => {
    const h = harness();
    await h.controller.start(); h.talk(1);
    h.transcribe.mockRejectedValueOnce(busy(30));
    const finishing = h.controller.finish(false);
    await flush();
    await h.controller.cancel(); await finishing;
    vi.advanceTimersByTime(31000); await flush();
    expect(h.transcribe).toHaveBeenCalledOnce();
    expect(h.controller.state).toMatchObject({ phase: "stopped", stopReason: "cancelled" });
  });
});
