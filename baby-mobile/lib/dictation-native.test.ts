import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  task: { uploadAsync: vi.fn(), cancelAsync: vi.fn(async () => undefined) },
  create: vi.fn(), begin: vi.fn(async () => "task-1"), end: vi.fn(async () => undefined),
}));
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: vi.fn() }, Platform: { OS: "ios" } }));
vi.mock("expo-audio", () => ({ AudioModule: {}, AudioQuality: { HIGH: 96 }, IOSOutputFormat: { MPEG4AAC: "aac " },
  getRecordingPermissionsAsync: vi.fn(), requestRecordingPermissionsAsync: vi.fn(), setAudioModeAsync: vi.fn(), setIsAudioActiveAsync: vi.fn() }));
vi.mock("expo-file-system/legacy", () => ({
  createUploadTask: (...args: unknown[]) => { native.create(...args); return native.task; },
  FileSystemUploadType: { BINARY_CONTENT: 0, MULTIPART: 1 }, FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
}));
vi.mock("expo-keep-awake", () => ({ activateKeepAwakeAsync: vi.fn(async () => undefined), deactivateKeepAwake: vi.fn(async () => undefined) }));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("./dictation-fs", () => ({ cacheFs: () => null }));
vi.mock("../modules/hafa-baby-care/src", () => ({ beginLeaveBackgroundTask: native.begin, endLeaveBackgroundTask: native.end }));
import { recordingOptions, uploadSender } from "./dictation-native";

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
