import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  BUSY_RETRIES, DictationController, GAP, MIN_REQUEST_SECONDS, SILENCE_SECONDS, appendDictation, assemble, dictationConfig, dictationTimeoutMs, failureCopy, failureOf,
  END_SESSION_MS, endDictationSession, formatElapsed, joinTakes, levelFromDb, nearLimitCopy, noticeCopy, noticeLine, noticeText, resetDictationLine, sessionCeiling, retryable, spokenElapsed, adoptOwed, forgetOwed, owedSessions, settleOwedSaves, type Binding, type Phase, type SavedSession,
} from "./dictation";
import { apiError, busy, fakePorts, gate, missing, settle, FakeRecorder, FakeServer } from "./dictation-fixtures";
import { overLimitLine, questionBytes, questionLimit, questionLimitLine } from "./ask-limit";
import type { Bootstrap } from "./models";

/** Juniper's general chat, on account A's first enrollment. */
const here: Binding = { owner: "owner-a", generation: 1, child: "juniper", place: "chat:juniper" };
/** A screen's controller over a recorder that behaves like the module and a server that behaves like the API. */
function rig(recorder = new FakeRecorder(), binding = here, server?: FakeServer) {
  const fake = fakePorts(recorder, server), controller = new DictationController(fake.ports, binding), phases: Phase[] = [];
  controller.subscribe((state) => { if (phases.at(-1) !== state.phase) phases.push(state.phase); });
  return { ...fake, controller, phases };
}
async function recording(r: ReturnType<typeof rig>, seconds = 5) {
  await r.controller.start();
  r.recorder.talk(seconds);
  await settle();
}
const count = (calls: string[], call: string) => calls.filter((item) => item === call).length;

beforeEach(() => resetDictationLine());
afterEach(() => { vi.useRealTimers(); });
/** Exact waits: the clock and every timer move only when a test says so. */
const clock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });

describe("the words", () => {
  it("adds to the end of what's typed with one space, keeps a line break she left, and never replaces it", () => {
    expect(appendDictation("", "  Hello there ")).toBe("Hello there");
    expect(appendDictation("Is this normal?", "She slept four hours")).toBe("Is this normal? She slept four hours");
    expect(appendDictation("First line\n", "second")).toBe("First line\nsecond");
    expect(appendDictation("Typed ", "spoken")).toBe("Typed spoken");
    expect(appendDictation("Kept", "   ")).toBe("Kept");
  });
  it("joins parts in the order she spoke them, skipping one with no speech", () => {
    expect(joinTakes(["one.", "", undefined, " two. "])).toBe("one. two.");
  });
  it("marks a part that couldn't be read where it was, once for a run of them, and has nothing without words", () => {
    expect(assemble([{ text: "one." }, { unusable: "unreadable" }, { unusable: "too_long" }, { text: "" }, { text: "two." }])).toBe(`one. ${GAP} two.`);
    expect(assemble([{ unusable: "unreadable" }, { text: "two." }])).toBe(`${GAP} two.`);
    expect(assemble([{ unusable: "unreadable" }, { text: "" }])).toBe("");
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
  it("gives one part's request time for a slow upload, within sensible bounds", () => {
    expect(dictationTimeoutMs(10)).toBe(270000);
    expect(dictationTimeoutMs(1800)).toBeGreaterThan(dictationTimeoutMs(330));
    expect(dictationTimeoutMs(7200)).toBe(600000);
  });
  it("never gives up on a part while the server may still be working on it (its limit is 240 s a request, #1364)", () => {
    // A full 5:30 part, which the formula alone gives 208.5 s.
    expect(dictationTimeoutMs(330)).toBe(270000);
    for (const seconds of [0, 1, 60, 180, 330, 600]) expect(dictationTimeoutMs(seconds)).toBeGreaterThanOrEqual(270000);
    expect(MIN_REQUEST_SECONDS * 1000).toBeGreaterThan(240000);
  });
});

describe("what bootstrap offers", () => {
  const boot = (extra: Partial<Bootstrap>) => ({ ai_available: true, ...extra }) as Bootstrap;
  it("shows no mic when dictation is missing, off, AI is unavailable, or the phone has no module", () => {
    expect(dictationConfig(boot({}), true)).toBe(false);
    expect(dictationConfig(boot({ dictation: { available: false } }), true)).toBe(false);
    expect(dictationConfig(boot({ ai_available: false, dictation: { available: true } }), true)).toBe(false);
    expect(dictationConfig(boot({ dictation: { available: true } }), false)).toBe(false);
    expect(dictationConfig(boot({ dictation: { available: true, max_seconds: 7200 } }), true)).toBe(true);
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

describe("Ask's byte guard", () => {
  it("counts a question as its request carries it: UTF-8 inside JSON", () => {
    expect(questionBytes("abc")).toBe(5);
    expect(questionBytes("👶")).toBe(6);
    expect(questionBytes("line\nbreak")).toBe(13);
  });
  it("dense emoji reaches the byte guard before the character limit, and is said plainly with nothing cut", () => {
    expect(questionLimitLine("Plain words. ".repeat(4000), 60000)).toBe("");
    expect(questionLimitLine("👶".repeat(40000), 60000)).toMatch(/too long to send as written: emoji/);
    expect(questionLimitLine("👶".repeat(20000), 60000)).toBe("");
    expect(questionLimitLine("x".repeat(60001), 60000)).toMatch(/60,001 characters/);
  });
});

describe("failures keep the recording", () => {
  it.each([
    [apiError(403, "ai_consent_required"), "consent"],
    [apiError(503, "dictation_unavailable"), "unavailable"],
    [apiError(413, "dictation_too_long"), "too_long"],
    [apiError(422, "dictation_unreadable"), "unreadable"],
    [apiError(429, "baby_ai_daily_limit"), "daily_limit"],
    [apiError(429), "busy"],
    [apiError(500), "server"],
    [apiError(0), "network"],
    [apiError(0, "dictation_timeout"), "timeout"],
    [apiError(401), "signin"],
    [apiError(0, "dictation_refused"), "refused"],
    [new TypeError("fetch"), "network"],
  ] as const)("reads %o as %s", (error, failure) => { expect(failureOf(error)).toBe(failure); });
  it("says the recording is kept wherever Try again can help, and offers it only there", () => {
    for (const [failure, copy] of Object.entries(failureCopy)) {
      if (retryable(failure as keyof typeof failureCopy)) expect(copy).toMatch(/kept/);
    }
    expect(retryable("unreadable")).toBe(false);
    expect(retryable("too_long")).toBe(false);
    expect(retryable("refused")).toBe(false);
    expect(failureCopy.refused).toMatch(/kept/);
  });
  it("a send this build refuses keeps every part, isn't offered again, and stops the early sends", async () => {
    const r = rig();
    r.server.fallback = apiError(0, "dictation_refused");
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    await r.controller.finish(true);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "refused" });
    expect(r.controller.state.takes).toHaveLength(2);
    expect(r.controller.state.takes.every((take) => !take.unusable)).toBe(true);
    const sent = r.server.requests.length;
    r.controller.retry(); await settle();
    expect(r.server.requests).toHaveLength(sent);
    expect([...r.saved.values()][0].takes).toHaveLength(2);
  });
});

describe("recording and transcribing", () => {
  it("asks for the microphone the first time, records, and hands over the words once", async () => {
    const r = rig();
    r.recorder.permissionValue = "undetermined";
    await r.controller.start();
    expect(r.recorder.calls.slice(0, 2)).toEqual(["requestPermission", "start"]);
    expect(r.controller.state.phase).toBe("recording");
    expect(r.haptics).toEqual(["start"]);
    // The level and the clock move the meter only: the screen's state stays put while she talks.
    const before = r.controller.state;
    r.recorder.talk(4, -30);
    await settle();
    expect(r.controller.state).toBe(before);
    expect(r.controller.meter.get()).toMatchObject({ seconds: 4 });
    expect(r.controller.meter.get().levels).toHaveLength(1);

    await r.controller.finish(false);
    expect(r.controller.state).toMatchObject({ phase: "ready", text: expect.stringMatching(/^words of part-[0-9A-F-]+\.m4a$/), sendAfter: false });
    expect(r.recorder.mic).toBe("idle");
    await r.controller.delivered();
    await r.controller.delivered();
    expect(r.haptics.filter((kind) => kind === "added")).toHaveLength(1);
    expect(r.controller.state.phase).toBe("idle");
    expect(r.recorder.files.size).toBe(0);
    expect(r.held.size).toBe(0);
    expect(r.saved.size).toBe(0);
  });

  it("sends each finished part while she talks, so Done sends only the last, and joins them in the order spoken", async () => {
    const r = rig();
    await recording(r, 180);
    const said = r.said.length;
    r.recorder.roll();
    await settle();
    // Rolling is invisible: still recording, nothing said or buzzed, and the first part already on its way.
    expect(r.controller.state.phase).toBe("recording");
    expect(r.said).toHaveLength(said);
    expect(r.haptics).toEqual(["start"]);
    expect(r.server.requests).toHaveLength(1);
    expect(r.controller.state.takes[0].text).toMatch(/^words of/);

    r.recorder.talk(20);
    await r.controller.finish(false);
    const [first, last] = r.controller.state.takes;
    expect(r.server.requests.map((request) => request.name)).toEqual([first.name, last.name]);
    expect(first.requestId).not.toBe(last.requestId);
    expect(r.controller.state.text).toBe(`words of ${first.name} words of ${last.name}`);
  });

  it("one request at a time for the account, while she keeps talking", async () => {
    const r = rig();
    await recording(r, 180);
    r.server.hold();
    r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    r.server.release();
    r.recorder.talk(10);
    await r.controller.finish(false);
    expect(r.server.most).toBe(1);
    expect(r.server.requests).toHaveLength(4);
    expect(r.controller.state.text?.split("words of").filter(Boolean)).toHaveLength(4);
  });

  it("offline while she talks: nothing goes early, Done says so and keeps it, and Try again sends each part once", async () => {
    const r = rig();
    r.world.online = false;
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(30);
    await r.controller.finish(false);
    expect(r.server.requests).toHaveLength(0);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "offline" });
    expect(r.recorder.files.size).toBe(2);
    r.world.online = true;
    r.controller.retry();
    await settle();
    expect(r.controller.state.phase).toBe("ready");
    expect(r.server.requests.map((request) => request.requestId)).toEqual(r.controller.state.takes.map((take) => take.requestId));
  });

  it("a cancelled transcription keeps the audio, its late answer never lands, and Done again sends the same request", async () => {
    const r = rig();
    await recording(r);
    r.server.hold();
    const finishing = r.controller.finish(false);
    await settle();
    expect(r.controller.state.phase).toBe("sending");
    await r.controller.cancel();
    r.server.release();
    await finishing; await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "cancelled" });
    expect(r.controller.state.takes[0].text).toBeUndefined();
    expect(r.recorder.files.size).toBe(1);
    await r.controller.finish(false);
    expect(r.controller.state.phase).toBe("ready");
    expect(new Set(r.server.requests.map((request) => request.requestId)).size).toBe(1);
  });

  it("Cancel while recording deletes every part, stops the parts not yet sent, and drops words already back", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    expect(r.controller.state.takes[0].text).toBeDefined();
    r.server.hold();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    await r.controller.cancel();
    r.server.release();
    await settle();
    // The third part was waiting its turn and never went.
    expect(r.server.requests).toHaveLength(2);
    expect(r.controller.state).toMatchObject({ phase: "idle", takes: [] });
    expect(r.recorder.files.size).toBe(0);
    expect(r.recorder.mic).toBe("idle");
    expect(r.saved.size).toBe(0);
    expect(r.held.size).toBe(0);
  });

  it("no speech gets its own friendly line, and nothing is kept", async () => {
    const r = rig();
    r.server.fallback = apiError(422, "dictation_no_speech");
    await recording(r);
    await r.controller.finish(false);
    expect(r.controller.state).toMatchObject({ phase: "idle", notice: "no_speech" });
    expect(r.recorder.files.size).toBe(0);
  });

  it("a part the server can't read is left out and said; the parts that worked still land", async () => {
    const r = rig();
    await recording(r, 180);
    r.server.hold();
    r.recorder.roll(); await settle();
    r.server.answer(r.controller.state.takes[0].name, apiError(422, "dictation_unreadable"));
    r.server.release();
    r.recorder.talk(30);
    await r.controller.finish(false);
    const last = r.controller.state.takes[1];
    expect(r.controller.state).toMatchObject({ phase: "ready", text: `${GAP} words of ${last.name}`, partial: true });
    await r.controller.delivered();
    expect(r.controller.state.notice).toBe("partial");
  });

  it("a recording that can't be read at all offers Discard, not Try again", async () => {
    const r = rig();
    r.server.fallback = apiError(422, "dictation_unreadable");
    await recording(r);
    await r.controller.finish(false);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "unreadable" });
    r.controller.retry();
    await settle();
    expect(r.server.requests).toHaveLength(1);
  });

  it("double taps on Mic, Done or Send do nothing extra", async () => {
    const r = rig();
    await Promise.all([r.controller.start(), r.controller.start()]);
    expect(count(r.recorder.calls, "start")).toBe(1);
    r.recorder.talk(3);
    await Promise.all([r.controller.finish(false), r.controller.finish(true), r.controller.finish(true)]);
    expect(count(r.recorder.calls, "stop")).toBe(1);
    expect(r.server.requests).toHaveLength(1);
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: false });
  });
});

describe("a busy server", () => {
  it("is waited out as it asks, with the same request, before anything is shown as an error", async () => {
    clock();
    const r = rig(), stages: string[] = [];
    let answers = 0;
    r.server.fallback = () => answers++ === 0 ? busy(30) : "after the wait";
    r.controller.subscribe((state) => { if (state.sending && stages.at(-1) !== state.sending.stage) stages.push(state.sending.stage); });
    await recording(r);
    const finishing = r.controller.finish(false);
    await settle();
    expect(stages).toContain("waiting");
    await vi.advanceTimersByTimeAsync(29_999);
    expect(r.server.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await finishing;
    expect(r.server.requests).toHaveLength(2);
    expect(r.server.requests[1].at - r.server.requests[0].at).toBe(30_000);
    expect(new Set(r.server.requests.map((request) => request.requestId)).size).toBe(1);
    expect(r.controller.state).toMatchObject({ phase: "ready", text: "after the wait" });
  });

  it(`after ${BUSY_RETRIES} waits, says so and keeps the recording for Try again`, async () => {
    const r = rig();
    r.server.fallback = busy(0.01);
    await recording(r);
    await r.controller.finish(false);
    expect(r.server.requests).toHaveLength(BUSY_RETRIES + 1);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "busy" });
    expect(r.recorder.files.size).toBe(1);
  });

  it("the wait it asks for holds back the next part too, even the wait on its last try", async () => {
    clock();
    const r = rig();
    await recording(r, 180);
    r.server.fallback = busy(60);
    r.recorder.roll(); await settle();
    // The first part's early send waits out each answer, then gives up and is left for Done.
    for (let wait = 0; wait < BUSY_RETRIES; wait++) await vi.advanceTimersByTimeAsync(60_000);
    expect(r.server.requests).toHaveLength(BUSY_RETRIES + 1);
    r.server.fallback = (take) => `words of ${take.name}`;
    r.recorder.talk(180); r.recorder.roll(); await settle();
    // Neon's M3: the last answer's Retry-After still holds.
    await vi.advanceTimersByTimeAsync(59_999);
    expect(r.server.requests).toHaveLength(BUSY_RETRIES + 1);
    await vi.advanceTimersByTimeAsync(1); await settle();
    const [lastBusy, next] = r.server.requests.slice(-2);
    expect(next.name).not.toBe(lastBusy.name);
    expect(next.at - lastBusy.at).toBe(60_000);
  });

  it("Cancel during the wait stops it and keeps the recording", async () => {
    const r = rig();
    r.server.fallback = busy(30);
    await recording(r);
    const finishing = r.controller.finish(false);
    await settle();
    await r.controller.cancel();
    await finishing;
    expect(r.server.requests).toHaveLength(1);
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "cancelled" });
    expect(r.recorder.files.size).toBe(1);
  });
});

describe("racing the phone", () => {
  it("Done while the phone is still writing out: a second Done, Pause, Stop or a call meanwhile add nothing", async () => {
    const r = rig();
    await recording(r);
    const writing = r.recorder.hold("stop"), done = r.controller.finish(false);
    expect(r.controller.state.phase).toBe("closing");
    void r.controller.finish(true);
    void r.controller.pause();
    void r.controller.stop("left");
    r.recorder.systemStop("interrupted");
    writing.open();
    await done; await settle();
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: false });
    expect(count(r.recorder.calls, "stop")).toBe(1);
    expect(count(r.recorder.calls, "pause")).toBe(0);
    expect(r.server.requests).toHaveLength(1);
    expect(r.phases).not.toContain("stopped");
  });

  it("a call as Done is tapped: its event and Done's answer carry the same parts, sent once", async () => {
    const r = rig();
    await recording(r);
    r.recorder.systemStop("interrupted");
    await r.controller.finish(false);
    await settle();
    expect(r.controller.state.phase).toBe("ready");
    expect(r.controller.state.takes).toHaveLength(1);
    expect(r.server.requests).toHaveLength(1);
  });

  it("a call just before Done: stopped and kept, and Done sends it without touching the mic again", async () => {
    const r = rig();
    await recording(r);
    r.recorder.systemStop("interrupted");
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "interrupted" });
    expect(r.haptics.at(-1)).toBe("stop");
    await r.controller.finish(false);
    expect(r.controller.state.phase).toBe("ready");
    expect(count(r.recorder.calls, "stop")).toBe(0);
  });

  it("a call while the mic is starting: it stops at once, and nothing restarts it", async () => {
    const r = rig(), starting = r.recorder.hold("start"), start = r.controller.start();
    await settle();
    r.recorder.systemStop("interrupted");
    starting.open();
    await start; await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "interrupted" });
    expect(r.recorder.mic).toBe("idle");
    expect(count(r.recorder.calls, "start")).toBe(1);
    // Nothing was heard, so nothing is kept; Continue is her own tap.
    expect(r.recorder.files.size).toBe(0);
    await r.controller.start();
    expect(r.controller.state.phase).toBe("recording");
  });

  it("a call while pausing: stays paused, and neither the call's end nor leaving the app turns the mic on", async () => {
    const r = rig();
    await recording(r);
    const pausing = r.recorder.hold("pause"), pause = r.controller.pause();
    expect(r.controller.state.phase).toBe("paused");
    r.recorder.systemStop("interrupted");
    pausing.open();
    await pause; await settle();
    r.recorder.systemStop("background");
    await r.controller.sync();
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "paused", pauseReason: "user" });
    expect(r.recorder.mic).toBe("paused");
    expect(r.recorder.calls.filter((call) => call === "start" || call === "resume")).toEqual(["start"]);
    expect(r.controller.state.takes).toHaveLength(1);
    // Resume carries on the same recording, as a part that continues the last.
    await r.controller.resume();
    r.recorder.talk(4);
    await r.controller.finish(false);
    expect(r.controller.state.takes.map((take) => take.continues)).toEqual([false, true]);
  });

  it("a call while resuming: it resumes, then stops and keeps what was said before", async () => {
    const r = rig();
    await recording(r);
    await r.controller.pause();
    const resuming = r.recorder.hold("resume"), resume = r.controller.resume();
    r.recorder.systemStop("interrupted");
    resuming.open();
    await resume; await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "interrupted" });
    expect(r.controller.state.takes).toHaveLength(1);
    expect(r.recorder.files.size).toBe(1);
  });

  it("the phone stopping while the app was suspended is picked up on return, and only then", async () => {
    const r = rig();
    await recording(r);
    await r.controller.sync();
    expect(count(r.recorder.calls, "stop")).toBe(0);
    r.recorder.stopUnheard();
    expect(r.controller.state.phase).toBe("recording");
    await r.controller.sync();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "background" });
    expect(r.controller.state.takes).toHaveLength(1);
  });

  it("Cancel while the phone is writing out: everything goes, and the late parts never land", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(20);
    const writing = r.recorder.hold("stop"), done = r.controller.finish(false);
    const cancelled = r.controller.cancel();
    writing.open();
    await cancelled; await done; await settle();
    expect(r.controller.state).toMatchObject({ phase: "idle", takes: [] });
    expect(r.recorder.files.size).toBe(0);
    // Only the part sent while she talked went; the last one never did.
    expect(r.server.requests).toHaveLength(1);
    expect(r.saved.size).toBe(0);
  });

  it("leaving while the mic is starting calls it off, and a new tap waits for the mic to let go", async () => {
    const r = rig(), starting = r.recorder.hold("start"), first = r.controller.start();
    await settle();
    r.controller.leave();
    expect(r.controller.state.phase).toBe("idle");
    const second = r.controller.start();
    starting.open();
    await first; await second; await settle();
    expect(r.recorder.calls.filter((call) => ["start", "discard"].includes(call))).toEqual(["start", "discard", "start"]);
    expect(r.controller.state.phase).toBe("recording");
    expect(r.controller.state.notice).toBeUndefined();
  });

  it("the screen closing while Done is writing out keeps the parts for the next Ask screen and sends nothing", async () => {
    const r = rig();
    await recording(r);
    const writing = r.recorder.hold("stop");
    void r.controller.finish(false);
    const closing = r.controller.dispose("keep");
    writing.open();
    await closing; await settle();
    expect(r.server.requests).toHaveLength(0);
    const [session] = [...r.saved.values()];
    expect(session.takes).toHaveLength(1);
    expect(session.recording).toBeUndefined();
    expect(r.recorder.files.size).toBe(1);
    expect(r.held.size).toBe(0);
  });
});

describe("what the phone does by itself", () => {
  it("a new microphone or a media reset stops and keeps it; Continue adds more, sent in the order spoken", async () => {
    const r = rig(), parts: number[] = [];
    r.world.online = false;
    r.controller.subscribe((state) => { if (state.sending) parts.push(state.sending.parts); });
    await recording(r);
    r.recorder.systemStop("route");
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "route" });
    expect(r.recorder.mic).toBe("idle");
    await r.controller.start();
    r.recorder.talk(3);
    r.recorder.systemStop("reset");
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "error" });
    r.world.online = true;
    await r.controller.finish(false);
    const [first, second] = r.controller.state.takes;
    expect(r.controller.state.text).toBe(`words of ${first.name} words of ${second.name}`);
    // Two recordings to her, so "Part 1 of 2".
    expect(new Set(parts)).toEqual(new Set([2]));
  });

  it("a phone almost out of space, or a mic that won't start, says so and records nothing", async () => {
    const r = rig();
    r.recorder.failures.start = "disk_full";
    await r.controller.start();
    expect(r.controller.state).toMatchObject({ phase: "idle", notice: "disk_full" });
    r.recorder.failures.start = "start_failed";
    await r.controller.start();
    expect(r.controller.state).toMatchObject({ phase: "idle", notice: "start_failed" });
    await r.controller.start();
    expect(r.controller.state.phase).toBe("recording");
  });

  it("microphone access off: no system prompt again, and a line that leads to Settings", async () => {
    const r = rig();
    r.recorder.permissionValue = "denied";
    await r.controller.start();
    expect(r.controller.state).toMatchObject({ phase: "idle", notice: "denied" });
    expect(r.recorder.calls).toEqual([]);
    const asked = rig();
    asked.recorder.permissionValue = "undetermined";
    asked.recorder.answer = false;
    await asked.controller.start();
    expect(asked.controller.state.notice).toBe("denied");
    expect(asked.recorder.calls).toEqual(["requestPermission"]);
  });

  it("resume failing says so and keeps what was said", async () => {
    const r = rig();
    await recording(r);
    await r.controller.pause();
    r.recorder.failures.resume = "start_failed";
    await r.controller.resume();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "error", notice: "start_failed" });
    expect(r.controller.state.takes).toHaveLength(1);
  });

  it("one screen holds the mic at a time, and the phone's events go to that screen only", async () => {
    const recorder = new FakeRecorder(), a = rig(recorder), b = rig(recorder);
    await a.controller.start();
    await b.controller.start();
    expect(b.controller.state).toMatchObject({ phase: "idle", notice: "start_failed" });
    recorder.talk(5); recorder.systemStop("interrupted");
    await settle();
    expect(b.controller.meter.get().seconds).toBe(0);
    expect(b.controller.state.takes).toEqual([]);
    expect(a.controller.state).toMatchObject({ phase: "stopped", stopReason: "interrupted" });
  });

  it("a forgotten mic pauses after minutes of quiet and asks if she's still there; speech resets the clock", async () => {
    const r = rig();
    await r.controller.start();
    for (let second = 0; second < SILENCE_SECONDS - 10; second++) r.recorder.talk(1, -60);
    r.recorder.talk(1, -20);
    await settle();
    expect(r.controller.state.phase).toBe("recording");
    for (let second = 0; second <= SILENCE_SECONDS; second++) r.recorder.talk(1, -60);
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "paused", pauseReason: "silence" });
    expect(r.recorder.mic).toBe("paused");
    expect(r.said.at(-1)).toMatch(/Still there\?/);
    expect(r.controller.state.takes).toHaveLength(1);
  });
});

describe("leaving the account or the screen", () => {
  it("signed out, erased or AI permission withdrawn mid-recording: every part is deleted and nothing is saved", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(5);
    await r.controller.dispose("discard");
    expect(r.recorder.files.size).toBe(0);
    expect(r.recorder.mic).toBe("idle");
    expect(r.saved.size).toBe(0);
    expect(r.held.size).toBe(0);
  });

  it("signed out mid-upload: the late answer never lands and nothing is saved", async () => {
    const r = rig(), texts: (string | undefined)[] = [];
    r.controller.subscribe((state) => texts.push(state.text));
    await recording(r);
    r.server.hold();
    void r.controller.finish(false);
    await settle();
    r.world.current = false;
    await r.controller.dispose("discard");
    r.server.release();
    await settle();
    expect(texts.filter(Boolean)).toEqual([]);
    expect(r.saved.size).toBe(0);
    expect(r.recorder.files.size).toBe(0);
  });

  it("while she talks, the saved session names every finished part and that it's still recording, never words", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    const [session] = [...r.saved.values()];
    expect(session).toMatchObject({ v: 3, binding: here, recording: true });
    expect(session.takes).toHaveLength(1);
    expect(JSON.stringify(session)).not.toMatch(/words of/);
  });

  it("the same person's screen closing mid-recording finalises it and keeps every part for the next screen", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(20);
    await r.controller.dispose("keep");
    const [session] = [...r.saved.values()];
    expect(session.takes).toHaveLength(2);
    expect(session.takes.map((take) => take.index)).toEqual([0, 1]);
    expect(session.recording).toBeUndefined();
    expect(r.recorder.files.size).toBe(2);
    expect(r.recorder.mic).toBe("idle");
    expect(r.held.size).toBe(0);
  });

  it("a kept recording comes back stopped, ready to continue, use or discard, and says the end may be missing", async () => {
    const r = rig(), saved: SavedSession = {
      v: 3, id: "earlier", binding: here, started: Date.now(), recording: true,
      takes: [{ requestId: "r2", name: "part-b.m4a", seconds: 60, index: 1, continues: true }, { requestId: "r1", name: "part-a.m4a", seconds: 180, index: 0, continues: false }],
    };
    r.recorder.files.add("part-a.m4a"); r.recorder.files.add("part-b.m4a");
    r.saved.set("earlier", saved);
    expect(r.controller.adopt(saved, (name) => `file:///${name}`)).toBe(true);
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "recovered", cut: true });
    expect(r.controller.state.takes.map((take) => take.requestId)).toEqual(["r1", "r2"]);
    expect([...r.held.keys()].sort()).toEqual(["part-a.m4a", "part-b.m4a"]);
    // The same recording, under its own session: written again in place, never copied (Neon H1).
    expect(r.controller.id).toBe("earlier");
    expect(r.saved.size).toBe(1);
    expect(r.saved.get("earlier")).not.toHaveProperty("recording");
    await r.controller.finish(false);
    // The same request IDs as before the app closed.
    expect(r.server.requests.map((request) => request.requestId)).toEqual(["r1", "r2"]);
  });

  it("b: a recording cut off by the app closing comes back with its end marked missing: [part missing], never sent by itself, and kept marked", async () => {
    for (const cutOff of [{ recording: true }, { lost: true }] as const) {
      resetDictationLine();
      const r = rig(), saved: SavedSession = {
        v: 3, id: "earlier", binding: here, started: Date.now(), ...cutOff,
        takes: [{ requestId: "r1", name: "part-a.m4a", seconds: 40, index: 0, continues: false }],
      };
      r.recorder.files.add("part-a.m4a");
      expect(r.controller.adopt(saved, (name) => `file:///${name}`)).toBe(true);
      await settle();
      expect(r.controller.state.takes.at(-1)?.gapAfter).toBe(true);
      // Saved with its mark: reopened later, the gap is still known.
      expect([...r.saved.values()].at(-1)?.takes.at(-1)?.gapAfter).toBe(true);
      await r.controller.finish(true);
      await settle();
      expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: false, partial: true });
      expect(r.controller.state.text).toMatch(/\[part missing\]$/);
    }
  });
  it("d: each new recording has its own session, so a part left by a discarded or used one can't join it; Continue keeps its session", async () => {
    for (const end of ["discard", "use"] as const) {
      resetDictationLine();
      const r = rig();
      await recording(r, 10);
      const first = r.controller.id;
      if (end === "discard") await r.controller.discard();
      else { await r.controller.finish(false); await settle(); await r.controller.delivered(); }
      await recording(r, 10);
      const second = r.controller.id;
      expect(second).not.toBe(first);
      expect(r.recorder.calls.filter((call) => call === "start")).toHaveLength(2);
      // Stopped, then Continue: the same recording, the same session.
      await r.controller.stop("left");
      await recording(r, 10);
      expect(r.controller.id).toBe(second);
    }
  });
  it("a long recording discarded on purpose goes completely", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(30);
    await r.controller.stop("left");
    expect(r.controller.state.phase).toBe("stopped");
    await r.controller.discard();
    expect(r.recorder.files.size).toBe(0);
    expect(r.saved.size).toBe(0);
    expect(r.said.at(-1)).toBe("Recording discarded.");
  });

  it("asked whether to delete: a call, a lock or the limit stopping it meanwhile deletes nothing, and Delete then takes that recording", async () => {
    for (const stop of ["interrupted", "background", "limit"] as const) {
      // Each pass as its own test: the phone's line is the app's, not one screen's.
      resetDictationLine();
      const r = rig();
      await recording(r, 40);
      r.recorder.roll(); await settle();
      const asked = r.controller.which;
      if (stop === "limit") await r.controller.stop("limit"); else r.recorder.systemStop(stop);
      await settle();
      expect(r.controller.state.phase).toBe("stopped");
      expect(r.recorder.files.size).toBeGreaterThan(0);
      // Same recording, still on screen: Delete does what she asked.
      await r.controller.discardIf(asked);
      expect(r.recorder.files.size).toBe(0);
      expect(r.saved.size).toBe(0);
    }
  });
  it("asked whether to delete, then that recording was over (discarded, used or wiped): Delete touches nothing of the next one", async () => {
    for (const end of ["discard", "use", "wipe"] as const) {
      resetDictationLine();
      const r = rig();
      await recording(r, 40);
      const asked = r.controller.which;
      if (end === "discard") await r.controller.discard();
      else if (end === "use") { await r.controller.finish(false); await settle(); await r.controller.delivered(); }
      else await r.controller.wiped();
      await settle();
      await recording(r, 40);
      r.recorder.roll(); await settle();
      const files = r.recorder.files.size;
      await r.controller.discardIf(asked);
      await settle();
      expect(r.controller.state.phase).toBe("recording");
      expect(r.recorder.files.size).toBe(files);
      expect(r.recorder.calls.filter((call) => call === "discard").length).toBe(end === "use" ? 0 : 1);
    }
  });
});

describe("Neon's reproductions, and the rules that remove them", () => {
  it("H2: a recovered recording continued after a relaunch keeps its order, though the phone's count starts again", async () => {
    const first = rig();
    await recording(first, 180);
    first.recorder.roll(); await settle();
    first.recorder.talk(180); first.recorder.roll(); await settle();
    first.recorder.talk(30);
    await first.controller.dispose("keep");
    const [saved] = [...first.saved.values()], earlier = saved.takes.map((take) => take.name);
    expect(earlier).toHaveLength(3);
    // The app closes and opens: same disk, the module's sequence back at 1.
    resetDictationLine();
    const next = rig(first.recorder.launch());
    expect(next.controller.adopt(saved, (name) => `file:///${name}`)).toBe(true);
    await next.controller.start();
    next.recorder.talk(20);
    await next.controller.finish(false);
    const takes = next.controller.state.takes;
    expect(takes.slice(0, 3).map((take) => take.name)).toEqual(earlier);
    expect(takes.map((take) => take.index)).toEqual([0, 1, 2, 3]);
    expect(next.controller.state.text).toBe(takes.map((take) => `words of ${take.name}`).join(" "));
  });

  it("H5: a call whose event arrives before the start has answered stops it, and nothing claims to record", async () => {
    const r = rig();
    r.recorder.eventsFirst = true;
    r.recorder.after("start", () => { r.recorder.talk(2); r.recorder.stopNow("interrupted"); });
    await r.controller.start();
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "interrupted" });
    expect(r.phases).not.toContain("recording");
    expect(r.controller.state.takes).toHaveLength(1);
  });

  it("H5: a stop with no event at all while starting is read from the phone itself", async () => {
    const r = rig();
    r.recorder.after("start", () => { r.recorder.talk(2); r.recorder.stopUnheard(); });
    await r.controller.start();
    await settle();
    expect(r.controller.state.phase).toBe("stopped");
    expect(r.phases).not.toContain("recording");
    expect(r.controller.state.takes).toHaveLength(1);
  });

  it("L3: a stop landing before Resume answers leaves it stopped, with no Recording said or buzzed", async () => {
    const r = rig();
    await recording(r);
    await r.controller.pause();
    r.recorder.eventsFirst = true;
    r.recorder.after("resume", () => { r.recorder.talk(1); r.recorder.stopNow("route"); });
    const said = r.said.length, buzzed = r.haptics.length;
    await r.controller.resume();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "route" });
    expect(r.said.slice(said)).not.toContain("Recording.");
    expect(r.haptics.slice(buzzed)).not.toContain("start");
  });

  it("L3: Resume on a full phone says so", async () => {
    const r = rig();
    await recording(r);
    await r.controller.pause();
    r.recorder.failures.resume = "disk_full";
    await r.controller.resume();
    expect(r.controller.state).toMatchObject({ phase: "stopped", notice: "disk_full" });
    expect(r.recorder.mic).toBe("idle");
  });

  it("M1: a part iOS cleared from the phone is marked missing, and the good parts still land", async () => {
    const r = rig();
    r.world.online = false;
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(30);
    await r.controller.stop("left");
    const [a, b, c] = r.controller.state.takes;
    r.recorder.purge(b.name);
    r.world.online = true;
    await r.controller.finish(false);
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: true, text: `words of ${a.name} ${GAP} words of ${c.name}` });
    expect(failureOf(missing())).toBe("unreadable");
  });

  it("M2: a screen closing while its mic starts lets go before it's done, so the next screen starts", async () => {
    const recorder = new FakeRecorder(), a = rig(recorder), starting = recorder.hold("start");
    void a.controller.start();
    await settle();
    const closing = a.controller.dispose("keep");
    const b = rig(recorder), next = b.controller.start();
    starting.open();
    await closing; await next;
    expect(b.controller.state.phase).toBe("recording");
    expect(b.controller.state.notice).toBeUndefined();
    expect(recorder.calls.filter((call) => call === "start" || call === "discard")).toEqual(["start", "discard", "start"]);
  });

  it("H3: Send now with a part missing puts the words in the box to read, and doesn't send them", async () => {
    const r = rig();
    await recording(r, 180);
    r.server.hold();
    r.recorder.roll(); await settle();
    r.server.answer(r.controller.state.takes[0].name, apiError(422, "dictation_unreadable"));
    r.server.release();
    r.recorder.talk(30);
    await r.controller.finish(true);
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: true, sendAfter: false });
    expect(r.controller.state.text?.startsWith(GAP)).toBe(true);
  });

  it("M4: after a consent, limit or sign-in failure, nothing more goes early until she taps Done", async () => {
    const r = rig();
    r.server.fallback = apiError(429, "baby_ai_daily_limit");
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    r.server.fallback = (take) => `words of ${take.name}`;
    r.recorder.talk(10);
    await r.controller.finish(false);
    expect(r.controller.state.phase).toBe("ready");
    expect(r.server.requests).toHaveLength(5);
  });

  it.each([
    ["daily limit", 429, "baby_ai_daily_limit"],
    ["sign-in", 401, undefined],
    ["AI permission", 403, "ai_consent_required"],
  ] as const)("f: early sends already queued behind one that hit the %s stop there too, until she taps Done", async (_, status, code) => {
    const r = rig();
    await recording(r, 180);
    r.server.hold();
    r.server.fallback = apiError(status, code);
    r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    r.server.release(); await settle();
    expect(r.server.requests).toHaveLength(1);
    r.server.fallback = (take) => `words of ${take.name}`;
    r.recorder.talk(10);
    await r.controller.finish(false);
    expect(r.controller.state.phase).toBe("ready");
    expect(r.server.requests).toHaveLength(5);
  });
  it("M4: Done waiting on an early send shows its wait, and doesn't send it again the moment it gives up", async () => {
    clock();
    const r = rig(), stages: string[] = [];
    r.controller.subscribe((state) => { if (state.sending && stages.at(-1) !== state.sending.stage) stages.push(state.sending.stage); });
    await recording(r, 180);
    r.server.fallback = busy(10);
    r.recorder.roll(); await settle();
    r.recorder.talk(5);
    const finishing = r.controller.finish(false);
    await settle();
    expect(stages).toContain("waiting");
    for (let wait = 0; wait < BUSY_RETRIES; wait++) await vi.advanceTimersByTimeAsync(10_000);
    await finishing;
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "busy" });
    // The early send's own tries only: Done didn't start them all again.
    expect(r.server.requests).toHaveLength(BUSY_RETRIES + 1);
  });

  it("H1: words ready for a chat that isn't on screen wait there, and never send themselves", async () => {
    const r = rig();
    await recording(r);
    await r.controller.finish(true);
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: true });
    r.controller.hold();
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: false });
    // That screen closes: the recording is kept for its chat, and the words come straight back there.
    await r.controller.dispose("keep");
    const [saved] = [...r.saved.values()];
    expect(saved.binding).toEqual(here);
    const back = rig(r.recorder);
    expect(back.controller.adopt(saved, (name) => name)).toBe(true);
    expect(back.controller.state).toMatchObject({ phase: "ready", sendAfter: false, text: r.controller.state.text });
    expect(back.server.requests).toHaveLength(0);
  });

  it("bootstrap's max_seconds is the whole recording's ceiling: stopped and kept there, and Continue says it's full", async () => {
    const fake = fakePorts(), r = { ...fake, controller: new DictationController(fake.ports, here, 400) };
    await r.controller.start();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    r.recorder.talk(30); await settle();
    expect(r.controller.state.phase).toBe("recording");
    r.recorder.talk(10); await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "limit" });
    expect(r.controller.state.takes).toHaveLength(3);
    await r.controller.start();
    expect(r.controller.state).toMatchObject({ phase: "stopped", notice: "full" });
    expect(count(r.recorder.calls, "start")).toBe(1);
  });

  it("the ceiling covers the whole recording across parts, Pause and Continue: told once near the end, then stopped and kept", async () => {
    const fake = fakePorts(), r = { ...fake, controller: new DictationController(fake.ports, here, 600) };
    await r.controller.start();
    r.recorder.talk(200); r.recorder.roll(); await settle();
    await r.controller.pause(); await r.controller.resume();
    r.recorder.talk(150); await settle();
    await r.controller.stop("interrupted");
    // Continue: a new stretch, counted on top of everything kept.
    await r.controller.start();
    r.recorder.talk(100); await settle();
    expect(r.controller.state.nearLimit).toBeFalsy();
    r.recorder.talk(40); await settle();
    expect(r.controller.state).toMatchObject({ phase: "recording", nearLimit: true });
    expect(r.said.filter((line) => line === nearLimitCopy)).toHaveLength(1);
    r.recorder.talk(50); await settle();
    expect(r.said.filter((line) => line === nearLimitCopy)).toHaveLength(1);
    expect(r.controller.state.phase).toBe("recording");
    r.recorder.talk(60); await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "limit" });
    expect(r.controller.state.takes.reduce((sum, take) => sum + take.seconds, 0)).toBe(600);
    // A guard for a mic left on, never a limit on how long she talks.
    for (const line of [nearLimitCopy, r.said.at(-1)!, noticeCopy.full]) expect(line).not.toMatch(/limit|longest|too long|maximum|as long as/i);
    expect(r.said.at(-1)).toMatch(/Everything is kept/);
  });
  it("one part is never held against the ceiling: a 9-minute part well under it records on", async () => {
    const fake = fakePorts(), r = { ...fake, controller: new DictationController(fake.ports, here, 7200) };
    await r.controller.start();
    r.recorder.talk(540); r.recorder.roll(); await settle();
    r.recorder.talk(540); await settle();
    expect(r.controller.state).toMatchObject({ phase: "recording" });
    expect(r.controller.state.nearLimit).toBeFalsy();
  });
  it("reads the ceiling from bootstrap as any positive number, or 7200", () => {
    expect([sessionCeiling(7200), sessionCeiling(600), sessionCeiling(0), sessionCeiling(-1), sessionCeiling("7200"), sessionCeiling(Number.NaN), sessionCeiling(undefined)])
      .toEqual([7200, 600, 7200, 7200, 7200, 7200, 7200]);
  });

  it("a chat never takes another child's, entry's or enrollment's recording", async () => {
    const r = rig();
    await recording(r);
    await r.controller.dispose("keep");
    const [saved] = [...r.saved.values()];
    for (const other of [{ ...here, child: "kai" }, { ...here, place: "chat:entry" }, { ...here, generation: 2 }, { ...here, owner: "owner-b" }])
      expect(rig(r.recorder, other).controller.adopt(saved, (name) => name)).toBe(false);
  });
});

describe("a stretch the phone couldn't save (the module's lost)", () => {
  it("at a roll: she's told at once, the gap is marked after what was kept, saved, and Send now waits for her", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(200);
    r.recorder.breakNextClose = true;
    r.recorder.roll(); await settle();
    const { state } = r.controller, kept = state.takes[0];
    expect(state).toMatchObject({ phase: "stopped", stopReason: "error", notice: "dropped" });
    expect(state.takes).toHaveLength(1);
    expect(kept.gapAfter).toBe(true);
    expect(r.said.at(-1)).toContain(noticeText("dropped", 200));
    expect(r.said.at(-1)).toMatch(/^About 3 minutes 20 seconds .*Recording stopped and kept/);
    expect([...r.saved.values()][0].takes[0]).toMatchObject({ name: kept.name, gapAfter: true });
    await r.controller.finish(true);
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: true, sendAfter: false, text: `words of ${kept.name} ${GAP}` });
    // Kept for later and offered again: still marked, and still waiting for her.
    const back = rig(r.recorder);
    expect(back.controller.adopt([...r.saved.values()][0], (name) => name)).toBe(true);
    expect(back.controller.state).toMatchObject({ phase: "ready", partial: true, sendAfter: false, text: `words of ${kept.name} ${GAP}` });
  });

  it("before anything was kept: she's told nothing could be saved, and the next recording starts clean", async () => {
    const r = rig();
    await recording(r, 200);
    r.recorder.breakNextClose = true;
    r.recorder.roll(); await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", notice: "unsaved", lostSeconds: 200, takes: [] });
    expect(r.said.filter((line) => line.includes("couldn’t be saved"))).toHaveLength(1);
    // Nothing of that one is kept, so this is a new recording: no mark, no loss, and Send now sends.
    await r.controller.start();
    r.recorder.talk(20);
    await r.controller.finish(true);
    const [take] = r.controller.state.takes;
    expect(take.gapBefore).toBeUndefined();
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: true, text: `words of ${take.name}` });
    expect(r.controller.state.lostSeconds).toBeUndefined();
  });

  it("as Done writes out the last part, with no stop after it: marked before her words are put together, said with its length, and Send now waits", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(40);
    r.recorder.breakNextClose = true;
    await r.controller.finish(true);
    const [take] = r.controller.state.takes;
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: true, sendAfter: false, lostSeconds: 40, text: `words of ${take.name} ${GAP}` });
    expect(r.said).toContain(noticeText("dropped", 40));
    expect(noticeText("dropped", 40)).toMatch(/^About 40 seconds of what you said couldn’t be saved/);
    await r.controller.delivered();
    expect(r.controller.state).toMatchObject({ phase: "idle", notice: "dropped", lostSeconds: 40 });
    // The loss was said as it happened: once, not again with her words.
    expect(r.said.at(-1)).toBe("Added to your question. Check it, then send it yourself.");
    expect(r.said.filter((line) => line.includes("couldn’t be saved"))).toHaveLength(1);
  });

  it("offered the chat's next kept recording, her used one's loss stays beside it with its own length, and this one's stays its own", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(40);
    r.recorder.breakNextClose = true;
    await r.controller.finish(false);
    await r.controller.delivered();
    const next: SavedSession = { v: 3, id: "next", binding: here, started: Date.now(), takes: [{ requestId: "r9", name: "part-z.m4a", seconds: 30, index: 0, continues: false }] };
    r.recorder.files.add("part-z.m4a");
    expect(r.controller.adopt(next, (name) => name)).toBe(true);
    expect(r.controller.state).toMatchObject({ phase: "stopped", notice: "dropped", earlier: { lostSeconds: 40 } });
    expect(r.controller.state.lostSeconds).toBeUndefined();
    expect(noticeLine(r.controller.state)).toBe(`Your last recording: ${noticeText("dropped", 40)}`);
    // A notice about this one is about this one.
    await r.controller.start();
    expect(r.controller.state.earlier).toBeUndefined();
    expect(noticeLine(r.controller.state)).toBe("");
  });

  it("offered the chat's next kept recording with its words already back, it waits beside her used one's notice until she taps", async () => {
    // The second recording: its words came back in this run, then she left the chat, so they wait for her there.
    const other = rig();
    await recording(other, 20);
    await other.controller.finish(false);
    expect(other.controller.state.phase).toBe("ready");
    const words = other.controller.state.text;
    other.controller.hold();
    await other.controller.dispose("keep");
    const [next] = [...other.saved.values()];
    // The first recording: part of it couldn't be saved on the phone, and she's told so as its words go in the box.
    const r = rig(other.recorder);
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(40);
    r.recorder.breakNextClose = true;
    await r.controller.finish(false);
    await r.controller.delivered();
    expect(r.controller.state).toMatchObject({ phase: "idle", notice: "dropped", lostSeconds: 40 });
    expect(r.controller.adopt(next, (name) => name)).toBe(true);
    // Not straight to the box (that would take the notice away at once): kept, beside the notice, for her to use.
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "recovered", notice: "dropped", earlier: { lostSeconds: 40 } });
    expect(noticeLine(r.controller.state)).toBe(`Your last recording: ${noticeText("dropped", 40)}`);
    const sent = r.server.requests.length;
    // Use this: the words already back go in, with nothing sent again.
    await r.controller.finish(false);
    expect(r.controller.state).toMatchObject({ phase: "ready", text: words });
    expect(r.server.requests).toHaveLength(sent);
  });

  it("offered the chat's next kept recording, a Continue that can't start leaves that recording as it was and says only that", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(40);
    r.recorder.breakNextClose = true;
    await r.controller.finish(false);
    await r.controller.delivered();
    const next: SavedSession = { v: 3, id: "next", binding: here, started: Date.now(), takes: [{ requestId: "r9", name: "part-z.m4a", seconds: 30, index: 0, continues: false }] };
    r.recorder.files.add("part-z.m4a");
    expect(r.controller.adopt(next, (name) => name)).toBe(true);
    await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped", notice: "dropped", earlier: { lostSeconds: 40 } });
    const before = r.controller.state.takes;
    r.recorder.failures.start = "start_failed";
    await r.controller.start();
    await settle();
    // The notice is about this start, not the recording she used before.
    expect(r.controller.state).toMatchObject({ phase: "stopped", stopReason: "recovered", notice: "start_failed" });
    expect(r.controller.state.earlier).toBeUndefined();
    expect(noticeLine(r.controller.state)).toBe(noticeText("start_failed"));
    // The kept recording is untouched: same session, same parts, still held, still saved, still on the phone.
    expect(r.controller.id).toBe("next");
    expect(r.controller.state.takes).toEqual(before);
    expect(r.held.get("part-z.m4a")).toBe(1);
    expect(r.saved.get("next")?.takes.map((take) => take.name)).toEqual(["part-z.m4a"]);
    expect(r.recorder.files.has("part-z.m4a")).toBe(true);
    // And it can still be used.
    await r.controller.finish(false);
    expect(r.controller.state).toMatchObject({ phase: "ready", text: "words of part-z.m4a" });
  });

  it("as her own Pause writes out the part: she's told how much while paused, the rest is kept, and Resume carries on after the mark", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(65);
    r.recorder.breakNextClose = true;
    await r.controller.pause(); await settle();
    const first = r.controller.state.takes[0];
    expect(r.controller.state).toMatchObject({ phase: "paused", notice: "dropped", lostSeconds: 65 });
    expect(r.controller.state.takes).toHaveLength(1);
    expect(first.gapAfter).toBe(true);
    expect(r.said.at(-1)).toBe(noticeText("dropped", 65));
    expect(r.said.at(-1)).toMatch(/^About 1 minute 5 seconds/);
    await r.controller.resume();
    r.recorder.talk(10);
    await r.controller.finish(true);
    const second = r.controller.state.takes[1];
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: true, sendAfter: false, text: `words of ${first.name} ${GAP} words of ${second.name}` });
  });

  it("as the screen closes mid-recording: what's kept is saved with the mark", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(30);
    r.recorder.breakNextClose = true;
    await r.controller.dispose("keep");
    expect([...r.saved.values()][0].takes).toEqual([expect.objectContaining({ gapAfter: true })]);
  });

  it("heard only once her words are ready, they're marked then, and won't send themselves", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    await r.controller.finish(true);
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: true });
    const listeners = (r.recorder as unknown as { listeners: Set<{ lost(seconds: number): void }> }).listeners;
    for (const events of listeners) events.lost(12);
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: true, sendAfter: false });
    expect(r.controller.state.text?.endsWith(GAP)).toBe(true);
  });

  it("marks a gap once for a run of what's missing", () => {
    expect(assemble([{ text: "one.", gapAfter: true }, { unusable: "unreadable" }, { text: "two.", gapBefore: true }])).toBe(`one. ${GAP} two.`);
    expect(assemble([{ text: "", gapAfter: true }])).toBe("");
  });
});

describe("Neon's re-review at 3e311237: each fails before its fix", () => {
  it("HIGH-1: with AI permission off when she acts, nothing goes early, nothing is used, sent now or retried, and nothing kept is offered", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    r.world.consent = false;
    r.recorder.talk(180); r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    await r.controller.finish(true);
    expect(r.server.requests).toHaveLength(1);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "consent" });
    r.controller.retry(); await settle();
    expect(r.server.requests).toHaveLength(1);
    expect(r.controller.state.takes).toHaveLength(2);
    // Kept from before, with permission off here now: never offered.
    r.world.consent = true;
    await r.controller.dispose("keep");
    const [saved] = [...r.saved.values()], next = rig(r.recorder);
    next.world.consent = false;
    expect(next.controller.adopt(saved, (name) => name)).toBe(false);
    expect(next.controller.state.phase).toBe("idle");
  });

  it("HIGH-1: permission turned off while a part is waiting in line: it isn't sent when its turn comes", async () => {
    const r = rig();
    await recording(r, 180);
    r.server.hold();
    r.recorder.roll(); await settle();
    r.recorder.talk(180); r.recorder.roll(); await settle();
    expect(r.server.requests).toHaveLength(1);
    r.world.consent = false;
    r.server.release(); await settle();
    expect(r.server.requests).toHaveLength(1);
  });

  it("HIGH-2: the only part lost on Done says the phone couldn't save it, never 'No words came through', and the next recording is clean", async () => {
    const r = rig();
    await recording(r, 40);
    r.recorder.breakNextClose = true;
    await r.controller.finish(false);
    expect(r.controller.state.notice).not.toBe("no_speech");
    expect(r.said.join(" ")).not.toContain(noticeCopy.no_speech);
    expect(r.said.at(-1)).toMatch(/About 40 seconds .*couldn’t be saved/);
    await r.controller.start();
    r.recorder.talk(10);
    await r.controller.finish(true);
    expect(r.controller.state).toMatchObject({ phase: "ready", sendAfter: true });
    expect(r.controller.state.partial).toBeFalsy();
    expect(r.controller.state.text).not.toContain(GAP);
    expect(r.controller.state.takes[0].gapBefore).toBeFalsy();
  });

  it("HIGH-3a: a recording that came near the ceiling leaves nothing for the next one, which is warned again near its own end", async () => {
    const fake = fakePorts(), r = { ...fake, controller: new DictationController(fake.ports, here, 600) };
    await r.controller.start();
    r.recorder.talk(500); await settle();
    expect(r.controller.state.nearLimit).toBe(true);
    await r.controller.finish(false);
    await r.controller.delivered();
    await r.controller.start();
    r.recorder.talk(5); await settle();
    expect(r.controller.state.nearLimit).toBeFalsy();
    r.recorder.talk(495); await settle();
    expect(r.said.filter((line) => line === nearLimitCopy)).toHaveLength(2);
  });

  it("HIGH-3b: a loss in one recording is never said for the next, clean one", async () => {
    const r = rig();
    await recording(r, 180);
    r.recorder.roll(); await settle();
    r.recorder.talk(40); r.recorder.breakNextClose = true;
    await r.controller.finish(false);
    await r.controller.delivered();
    await r.controller.start();
    r.recorder.talk(10);
    await r.controller.finish(false);
    expect(r.controller.state.lostSeconds).toBeUndefined();
    await r.controller.delivered();
    expect(r.controller.state).toEqual({ phase: "idle", takes: [], sendAfter: false });
    expect(r.said.at(-1)).toBe("Added to your question. Edit it, then send.");
  });

  it("HIGH-3c: Discard leaves no notice from the recording she threw away", async () => {
    const fake = fakePorts(), r = { ...fake, controller: new DictationController(fake.ports, here, 60) };
    await r.controller.start();
    r.recorder.talk(61); await settle();
    await r.controller.start();
    expect(r.controller.state.notice).toBe("full");
    await r.controller.discard();
    expect(r.controller.state).toEqual({ phase: "idle", takes: [], sendAfter: false });
  });

  it("HIGH-3d: after delivery or a discarding close, none of her words stay in the state", async () => {
    const r = rig();
    await recording(r, 10);
    await r.controller.finish(false);
    expect(r.controller.state.text).toBeDefined();
    await r.controller.delivered();
    expect(r.controller.state.text).toBeUndefined();
    await recording(r, 10);
    await r.controller.finish(false);
    await r.controller.dispose("discard");
    expect(r.controller.state).toEqual({ phase: "idle", takes: [], sendAfter: false });
  });

  it("MEDIUM-1: leaving while the mic starts, then the start failing, frees the mic for every other screen", async () => {
    const r = rig(), held = r.recorder.hold("start");
    r.recorder.failures.start = "start_failed";
    const starting = r.controller.start();
    await settle();
    r.controller.leave();
    held.open();
    await starting; await settle();
    const other = rig(r.recorder);
    await other.controller.start();
    expect(other.controller.state.phase).toBe("recording");
  });

  it("MEDIUM-2a: a kept recording's old index goes only once the new one is on disk", async () => {
    const first = rig();
    await recording(first, 30);
    await first.controller.dispose("keep");
    const [saved] = [...first.saved.values()], next = rig(first.recorder);
    next.saved.set(saved.id, saved);
    next.world.saveFails = true;
    expect(next.controller.adopt(saved, (name) => name)).toBe(true);
    await settle();
    expect(next.saved.has(saved.id)).toBe(true);
  });

  it("MEDIUM-2b: a delivered recording is never written back by a save still on its way", async () => {
    const first = rig();
    await recording(first, 180);
    first.recorder.roll(); await settle();
    await first.controller.dispose("keep");
    const [saved] = [...first.saved.values()], next = rig(first.recorder);
    next.world.slowSave = gate();
    expect(next.controller.adopt(saved, (name) => name)).toBe(true);
    expect(next.controller.state.phase).toBe("ready");
    await next.controller.delivered();
    next.world.slowSave.open(); next.world.slowSave = null;
    await settle();
    expect([...next.saved.keys()]).not.toContain(next.controller.id);
  });

  it("MEDIUM-3: a Resume that fails after Done has begun never turns the send back into a stop", async () => {
    const r = rig();
    await recording(r, 20);
    await r.controller.pause();
    const held = r.recorder.hold("resume");
    r.recorder.failures.resume = "start_failed";
    const resuming = r.controller.resume(), finishing = r.controller.finish(false);
    held.open();
    await resuming; await finishing; await settle();
    expect(r.controller.state.phase).toBe("ready");
    expect(r.phases.slice(r.phases.indexOf("closing"))).not.toContain("stopped");
    expect(r.controller.state.notice).toBeUndefined();
  });
});

describe("Neon's re-review at 3e311237: the LOWs", () => {
  it("says every notice it shows, on iOS too, where a changed line isn't read by itself", async () => {
    const r = rig();
    r.controller.notify("lost");
    r.controller.notify("consent_failed");
    expect(r.said).toEqual([noticeCopy.lost, noticeCopy.consent_failed]);
    const fake = fakePorts(), full = new DictationController(fake.ports, here, 60);
    await full.start();
    fake.recorder.talk(61); await settle();
    expect(full.state.phase).toBe("stopped");
    await full.start();
    expect(full.state.notice).toBe("full");
    expect(fake.said.at(-1)).toBe(noticeCopy.full);
  });
  it("hears nothing after the screen has gone and discarded: a late lost changes nothing and says nothing", async () => {
    const r = rig();
    await recording(r, 30);
    r.recorder.roll(); await settle();
    await r.controller.dispose("discard");
    const said = r.said.length;
    r.recorder.emitLost(20); r.recorder.talk(5); await settle();
    expect(r.controller.state).toEqual({ phase: "idle", takes: [], sendAfter: false });
    expect(r.said).toHaveLength(said);
    expect(r.saved.size).toBe(0);
  });
  it("HIGH-1: the phone records under this recording's own id, so every part is named for its session, Continue too", async () => {
    const r = rig();
    await recording(r, 30);
    r.recorder.roll(); await settle();
    r.recorder.talk(10);
    await r.controller.stop("left"); await settle();
    await r.controller.start(); r.recorder.talk(10);
    await r.controller.stop("left"); await settle();
    const prefix = `part-${r.controller.id.toUpperCase()}-`;
    expect(r.controller.state.takes).toHaveLength(3);
    expect(r.controller.state.takes.every((take) => take.name.startsWith(prefix))).toBe(true);
  });
});

describe("a phone that can't write the index while locked", () => {
  it("keeps every part, says nothing was lost, and writes them all once the app is in front again", async () => {
    const r = rig();
    await recording(r, 30);
    r.world.saveFails = true;
    r.recorder.roll(); await settle();
    r.recorder.talk(40);
    // Locking stops the recording and keeps it; the index can't be written then.
    r.recorder.systemStop("background"); await settle();
    expect(r.controller.state).toMatchObject({ phase: "stopped" });
    expect(r.controller.state.takes).toHaveLength(2);
    expect(r.saved.get(r.controller.id)?.takes ?? []).toHaveLength(0);
    expect(r.said.join(" ")).not.toMatch(/couldn’t be saved|No words came through/);
    expect(r.controller.state.lostSeconds).toBeUndefined();
    r.world.saveFails = false;
    await r.controller.sync(); await settle();
    expect(r.saved.get(r.controller.id)?.takes.map((take) => take.name)).toEqual(r.controller.state.takes.map((take) => take.name));
    await r.controller.finish(false); await settle();
    expect(r.controller.state).toMatchObject({ phase: "ready", partial: false });
  });
});

describe("a screen closed while its save can't be written (the phone locked): the save is owed", () => {
  /** She records, the index can't be written, and she goes to another chat: the screen closes keeping it. */
  async function closedUnsaved() {
    const r = rig();
    await recording(r, 30);
    r.world.saveFails = true;
    await r.controller.dispose("keep"); await settle();
    const names = r.controller.state.takes.map((take) => take.name);
    expect(names).toHaveLength(1);
    // Only what the start wrote is on disk: no part.
    expect(r.saved.get(r.controller.id)?.takes ?? []).toEqual([]);
    return { r, names };
  }
  it("holds its parts, so no sweep takes them, until the save is written once the app is in front", async () => {
    const { r, names } = await closedUnsaved();
    expect([...r.held.keys()]).toEqual(names);
    // Still locked: still owed, still held.
    await settleOwedSaves();
    expect([...r.held.keys()]).toEqual(names);
    r.world.saveFails = false;
    await settleOwedSaves();
    expect(r.saved.get(r.controller.id)?.takes.map((take) => take.name)).toEqual(names);
    expect(r.held.size).toBe(0);
    // Written once: nothing is owed now.
    expect(owedSessions().size).toBe(0);
  });
  it("is handed to the next screen for that chat straight from memory, and never to another chat", async () => {
    const { r, names } = await closedUnsaved();
    expect(owedSessions()).toEqual(new Set([r.controller.id]));
    expect(adoptOwed(new DictationController(r.ports, { ...here, place: "chat:entry" }), (name) => `file:///${name}`)).toBe(false);
    const next = new DictationController(r.ports, here);
    expect(adoptOwed(next, (name) => `file:///${name}`)).toBe(true);
    expect(next.state).toMatchObject({ phase: "stopped", stopReason: "recovered" });
    expect(next.state.takes.map((take) => take.name)).toEqual(names);
    // The new screen holds them now, once; the closed one has let go.
    expect([...r.held.entries()]).toEqual(names.map((name) => [name, 1]));
    expect(owedSessions().size).toBe(0);
  });
  it("walk seed 54: the next screen writes the closed one's index again in place once it can, however late, so no pass calls it cut off", async () => {
    const { r, names } = await closedUnsaved();
    // What the start wrote, all a later launch would have to go on: a recording under way, nothing in it yet.
    expect(r.saved.get(r.controller.id)).toMatchObject({ recording: true });
    const next = new DictationController(r.ports, here);
    expect(adoptOwed(next, (name) => `file:///${name}`)).toBe(true); await settle();
    // The same recording goes on under its own session, live on the new screen: no pass touches it meanwhile.
    expect(next.id).toBe(r.controller.id);
    expect(r.saved.get(next.id)).toMatchObject({ recording: true });
    r.world.saveFails = false;
    await next.sync(); await settle();
    expect(r.saved.get(next.id)?.takes.map((take) => take.name)).toEqual(names);
    expect(r.saved.get(next.id)).not.toHaveProperty("recording");
    expect(r.saved.size).toBe(1);
  });
  it("walk seed 54: discarded before either could be written, the closed one's index goes too", async () => {
    const { r } = await closedUnsaved();
    const next = new DictationController(r.ports, here);
    expect(adoptOwed(next, (name) => `file:///${name}`)).toBe(true); await settle();
    r.world.saveFails = false;
    await next.discard(); await settle();
    expect(r.saved.has(r.controller.id)).toBe(false);
    expect(r.saved.has(next.id)).toBe(false);
  });
  it("F4: a save settled twice while the next screen takes it over: held once, by that screen, and the closed one never written again", async () => {
    const { r, names } = await closedUnsaved();
    r.world.saveFails = false;
    const slow = gate();
    r.world.slowSave = slow;
    // The app in front twice in quick succession: two passes each settle what's owed.
    const first = settleOwedSaves(), second = settleOwedSaves();
    await settle(2);
    const next = new DictationController(r.ports, here);
    expect(adoptOwed(next, (name) => `file:///${name}`)).toBe(true);
    r.world.slowSave = null; slow.open();
    await Promise.all([first, second]); await settle(10);
    expect([...r.held.entries()]).toEqual(names.map((name) => [name, 1]));
    // One recording, one index: a second copy would be offered, and sent, twice.
    expect([...r.saved.keys()]).toEqual([next.id]);
    expect(r.saved.get(next.id)?.takes.map((take) => take.name)).toEqual(names);
  });
  it("HIGH-2: stays owed, and held, when the next screen can't take it because she's already recording there", async () => {
    const { r, names } = await closedUnsaved();
    const next = new DictationController(r.ports, here);
    await next.start(); r.recorder.talk(5); await settle();
    expect(adoptOwed(next, (name) => `file:///${name}`)).toBe(false);
    expect(next.state.takes.map((take) => take.name)).not.toContain(names[0]);
    // Nothing let go: a sweep now keeps it, and it's written as soon as the phone lets it.
    expect(owedSessions()).toEqual(new Set([r.controller.id]));
    expect(r.held.get(names[0])).toBe(1);
    r.world.saveFails = false;
    await settleOwedSaves();
    expect(r.saved.get(r.controller.id)?.takes.map((take) => take.name)).toEqual(names);
    expect(owedSessions().size).toBe(0);
    await next.discard();
  });
  it.each([["AI permission off for her account", "owner-a"], ["sign-out or erase", undefined]])("goes, unsaved, with %s", async (_what, account) => {
    const { r, names } = await closedUnsaved();
    forgetOwed("owner-b");
    expect([...r.held.keys()]).toEqual(names);
    forgetOwed(account); await settle();
    expect(r.held.size).toBe(0);
    expect(names.every((name) => !r.recorder.files.has(name))).toBe(true);
    r.world.saveFails = false;
    await settleOwedSaves();
    expect(r.saved.get(r.controller.id)?.takes ?? []).toEqual([]);
    expect(owedSessions().size).toBe(0);
  });
});

describe("LOW-7: the screen closing while Done writes the last part out", () => {
  it("still marks a part the phone lost in that write, in what it keeps", async () => {
    const r = rig();
    await recording(r, 30);
    r.recorder.roll(); await settle();
    r.recorder.talk(20);
    r.recorder.breakNextClose = true;
    void r.controller.finish(false);
    // Closing as Done writes it out: she went to another chat.
    await r.controller.dispose("keep"); await settle();
    const saved = r.saved.get(r.controller.id)!;
    expect(saved.takes).toHaveLength(1);
    expect(saved.takes[0].gapAfter).toBe(true);
  });
});

describe("a request ID the API says was used for other audio (409 dictation_request_conflict, #1364)", () => {
  const conflict = () => apiError(409, "dictation_request_conflict");
  /** The first `times` requests are refused as conflicts (or with `error`), then words. */
  const conflicts = (r: ReturnType<typeof rig>, times: number, error = conflict) => {
    let calls = 0;
    r.server.fallback = (take) => calls++ < times ? error() : `words of ${take.name}`;
  };
  it("keeps the audio, sends once more with a new ID, and that answer counts", async () => {
    const r = rig();
    await recording(r, 30);
    conflicts(r, 1);
    await r.controller.finish(false); await settle();
    const name = r.controller.state.takes[0].name;
    const sent = r.server.requests.filter((request) => request.name === name);
    expect(sent).toHaveLength(2);
    expect(sent[1].requestId).not.toBe(sent[0].requestId);
    expect(r.controller.state).toMatchObject({ phase: "ready", text: `words of ${name}` });
    expect(r.controller.state.takes[0].requestId).toBe(sent[1].requestId);
  });
  it("a second conflict is shown like any server failure: the audio stays, and Try again sends it", async () => {
    const r = rig();
    await recording(r, 30);
    conflicts(r, 2);
    await r.controller.finish(false); await settle();
    const name = r.controller.state.takes[0].name;
    expect(r.server.requests.filter((request) => request.name === name)).toHaveLength(2);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "server" });
    expect(retryable("server")).toBe(true);
    expect(r.recorder.files.has(name)).toBe(true);
    // The renewed ID is the one kept on disk, and Try again sends with it (no third ID).
    const kept = r.controller.state.takes[0].requestId;
    expect(r.saved.get(r.controller.id)?.takes[0].requestId).toBe(kept);
    r.controller.retry(); await settle();
    expect(r.server.requests.at(-1)?.requestId).toBe(kept);
    expect(r.controller.state).toMatchObject({ phase: "ready", text: `words of ${name}` });
  });
  it("a 409 without that code is not renewed", async () => {
    const r = rig();
    await recording(r, 30);
    conflicts(r, 1, () => apiError(409));
    await r.controller.finish(false); await settle();
    const name = r.controller.state.takes[0].name;
    expect(r.server.requests.filter((request) => request.name === name)).toHaveLength(1);
    expect(r.controller.state).toMatchObject({ phase: "failed", failure: "server" });
  });
});

describe("ending the API's dictation at sign-out", () => {
  it("waits for the answer, and ignores a failure or an older API's 404", async () => {
    const end = vi.fn(async () => undefined);
    await endDictationSession(end);
    expect(end).toHaveBeenCalledOnce();
    await expect(endDictationSession(async () => { throw apiError(404); })).resolves.toBeUndefined();
    await expect(endDictationSession(() => { throw new TypeError("not there"); })).resolves.toBeUndefined();
  });
  it("never waits past a moment, and lets the request go then", async () => {
    clock();
    let signal: AbortSignal | undefined;
    let done = false;
    void endDictationSession((given) => { signal = given; return new Promise(() => undefined); }).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(END_SESSION_MS - 1);
    expect(done).toBe(false);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(signal?.aborted).toBe(true);
    expect(END_SESSION_MS).toBeLessThanOrEqual(3000);
  });
});

describe("the fixture behaves like the module", () => {
  it("rejects a second start and never reports a part with no sound", async () => {
    const recorder = new FakeRecorder();
    await recorder.start("00000000-0000-4000-8000-000000000001");
    await expect(recorder.start("00000000-0000-4000-8000-000000000001")).rejects.toMatchObject({ code: "busy" });
    expect(await recorder.stop()).toEqual([]);
    expect(recorder.files.size).toBe(0);
  });
  it("answers a busy server as the API does", () => {
    expect(busy(2)).toBeInstanceOf(ApiError);
    expect(failureOf(busy(2))).toBe("busy");
  });
});
