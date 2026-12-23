import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => {
  const log: string[] = [], made: unknown[] = [], platform = { OS: "ios" }, speed = { now: 1 };
  /** expo-audio's recorder: a file from the start, a clock that runs once it records (at `speed`). */
  class Recorder {
    n = made.length + 1; uri = `file:///cache/ExpoAudio/r${this.n}.m4a`; isRecording = false; started = 0;
    constructor() { made.push(this); log.push(`new ${this.n}`); }
    get currentTime() { return this.isRecording ? ((Date.now() - this.started) / 1000) * speed.now : 0; }
    async prepareToRecordAsync() { log.push(`prepare ${this.n}`); }
    record() { log.push(`record ${this.n}`); this.isRecording = true; this.started = Date.now(); }
    async stop() { log.push(`stop ${this.n}`); this.isRecording = false; }
    release() { log.push(`release ${this.n}`); }
    pause() { log.push(`pause ${this.n}`); }
    getStatus() { return { isRecording: this.isRecording, durationMillis: 181000, metering: -30 }; }
    addListener() { return { remove() { /* none */ } }; }
  }
  return { log, made, platform, speed, Recorder, mode: vi.fn(async () => undefined), active: vi.fn(async () => undefined),
  task: { uploadAsync: vi.fn(), cancelAsync: vi.fn(async () => undefined) },
  create: vi.fn(), begin: vi.fn(async () => "task-1"), end: vi.fn(async () => undefined),
  };
});
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: vi.fn() }, Platform: native.platform }));
vi.mock("expo-audio", () => ({ AudioModule: { AudioRecorder: native.Recorder }, AudioQuality: { HIGH: 96 }, IOSOutputFormat: { MPEG4AAC: "aac " },
  getRecordingPermissionsAsync: vi.fn(), requestRecordingPermissionsAsync: vi.fn(), setAudioModeAsync: native.mode, setIsAudioActiveAsync: native.active }));
vi.mock("expo-file-system/legacy", () => ({
  createUploadTask: (...args: unknown[]) => { native.create(...args); return native.task; },
  FileSystemUploadType: { BINARY_CONTENT: 0, MULTIPART: 1 }, FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
}));
vi.mock("expo-keep-awake", () => ({ activateKeepAwakeAsync: vi.fn(async () => undefined), deactivateKeepAwake: vi.fn(async () => undefined) }));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("./dictation-fs", () => ({ cacheFs: () => null }));
vi.mock("../modules/hafa-baby-care/src", () => ({ beginLeaveBackgroundTask: native.begin, endLeaveBackgroundTask: native.end }));
import { ROLL_OVERLAP_SECONDS, ROLL_START_MS, nativeRecorder, recordingOptions, uploadSender } from "./dictation-native";

const form = { headers: { Authorization: "Bearer token" }, parameters: { request_id: "r" } };
beforeEach(() => { native.create.mockClear(); native.begin.mockClear(); native.end.mockClear(); native.task.cancelAsync.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe("the recording", () => {
  it("is mono AAC in an .m4a at 32 kbps, with levels for the meter", () => {
    expect(recordingOptions).toMatchObject({ extension: ".m4a", numberOfChannels: 1, bitRate: 32000, sampleRate: 22050, isMeteringEnabled: true,
      ios: { outputFormat: "aac " }, android: { outputFormat: "mpeg4", audioEncoder: "aac" } });
  });
});
describe("the upload", () => {
  it("sends the file as audio/mp4 multipart in the foreground, under a short background task that always ends", async () => {
    native.task.uploadAsync.mockResolvedValueOnce({ status: 200, body: "{}", headers: { "Retry-After": "5" } });
    const progress = vi.fn();
    await expect(uploadSender("https://api/dictation", "file:///cache/ExpoAudio/a.m4a", form, progress, new AbortController().signal, 60000))
      .resolves.toEqual({ status: 200, body: "{}", headers: { "Retry-After": "5" } });
    const [url, uri, options, onProgress] = native.create.mock.calls[0];
    expect([url, uri]).toEqual(["https://api/dictation", "file:///cache/ExpoAudio/a.m4a"]);
    expect(options).toMatchObject({ httpMethod: "POST", uploadType: 1, fieldName: "file", mimeType: "audio/mp4", sessionType: 1, ...form });
    onProgress({ totalBytesSent: 5, totalBytesExpectedToSend: 10 });
    expect(progress).toHaveBeenCalledWith(5, 10);
    expect(native.begin).toHaveBeenCalledOnce();
    expect(native.end).toHaveBeenCalledWith("task-1");
  });
  it("runs out of time as a TimeoutError, and cancels the transfer", async () => {
    vi.useFakeTimers();
    native.task.uploadAsync.mockImplementationOnce(() => new Promise((resolve) => { native.task.cancelAsync.mockImplementationOnce(async () => { resolve(null); }); }));
    const sending = uploadSender("u", "f", form, vi.fn(), new AbortController().signal, 1000).catch((error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await sending).name).toBe("TimeoutError");
    expect(native.end).toHaveBeenCalledWith("task-1");
  });
  it("Cancel stops the transfer", async () => {
    const abort = new AbortController();
    native.task.uploadAsync.mockImplementationOnce(() => new Promise((resolve) => { native.task.cancelAsync.mockImplementationOnce(async () => { resolve(null); }); }));
    const sending = uploadSender("u", "f", form, vi.fn(), abort.signal, 60000).catch((error) => error);
    await Promise.resolve(); await Promise.resolve();
    abort.abort();
    expect((await sending).message).toBe("cancelled");
  });
});

describe("rolling to a new part (iOS)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    native.log.length = 0; native.made.length = 0; native.speed.now = 1; native.platform.OS = "ios"; native.mode.mockClear(); native.active.mockClear();
  });
  const start = async () => {
    const files = { hold: vi.fn(), drop: vi.fn() }, recorder = nativeRecorder(files);
    await recorder.begin();
    native.mode.mockClear(); native.log.length = 0;
    return { recorder, files };
  };
  it("starts the next file first, and stops the open one only once the new one has sound: no gap, a short overlap", async () => {
    const { recorder, files } = await start();
    recorder.prepareNext!();
    const rolling = recorder.roll!(() => false);
    await vi.advanceTimersByTimeAsync(400);
    const rolled = await rolling;
    expect(native.log).toEqual(["new 2", "prepare 2", "record 2", "stop 1", "release 1"]);
    expect(files.hold).toHaveBeenCalledWith("file:///cache/ExpoAudio/r2.m4a");
    expect(rolled?.uri).toBe("file:///cache/ExpoAudio/r2.m4a");
    // The old part's length less the overlap, so the clock carries straight on.
    expect(rolled!.seconds).toBeGreaterThan(181 - 0.4);
    expect(rolled!.seconds).toBeLessThanOrEqual(181 - ROLL_OVERLAP_SECONDS);
    // Nothing a listener could hear: the audio session is left exactly as it was.
    expect(native.mode).not.toHaveBeenCalled();
    expect(native.active).not.toHaveBeenCalled();
    // From here the meter and Pause go to the new file.
    recorder.pause();
    expect(native.log.at(-1)).toBe("pause 2");
  });
  it("stopped short (Done, a call, Pause): the new file is deleted and the open one never noticed", async () => {
    const { recorder, files } = await start();
    let stop = false;
    const rolling = recorder.roll!(() => stop);
    await vi.advanceTimersByTimeAsync(100);
    stop = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(await rolling).toBeNull();
    expect(native.log).not.toContain("stop 1");
    expect(files.drop).toHaveBeenCalledWith("file:///cache/ExpoAudio/r2.m4a");
    recorder.pause();
    expect(native.log.at(-1)).toBe("pause 1");
  });
  it("a new file that takes no sound in time is given up on, leaving the open one recording", async () => {
    const { recorder, files } = await start();
    native.speed.now = 0;
    const rolling = recorder.roll!(() => false);
    await vi.advanceTimersByTimeAsync(ROLL_START_MS + 100);
    expect(await rolling).toBeNull();
    expect(native.log).not.toContain("stop 1");
    expect(files.drop).toHaveBeenCalledWith("file:///cache/ExpoAudio/r2.m4a");
  });
  it("a file got ready for a roll that never came is deleted when she finishes", async () => {
    const { recorder, files } = await start();
    recorder.prepareNext!();
    await vi.advanceTimersByTimeAsync(0);
    await recorder.finish();
    expect(native.log).toEqual(["new 2", "prepare 2", "stop 2", "release 2", "stop 1", "release 1"]);
    expect(files.drop).toHaveBeenCalledWith("file:///cache/ExpoAudio/r2.m4a");
  });
  it("Pause lets go of a file got ready for a roll, which the system could otherwise start by itself", async () => {
    const { recorder, files } = await start();
    recorder.prepareNext!();
    await vi.advanceTimersByTimeAsync(0);
    recorder.pause();
    await vi.advanceTimersByTimeAsync(0);
    expect(native.log).toEqual(["new 2", "prepare 2", "pause 1", "stop 2", "release 2"]);
    expect(files.drop).toHaveBeenCalledWith("file:///cache/ExpoAudio/r2.m4a");
  });
  it("isn't offered on Android, where two recorders can't share the microphone", () => {
    native.platform.OS = "android";
    const recorder = nativeRecorder();
    expect(recorder.roll).toBeUndefined();
    expect(recorder.prepareNext).toBeUndefined();
  });
});
