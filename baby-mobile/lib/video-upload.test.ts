import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, createBabyApi, type BabyApi } from "./api";
import { advanceVideo } from "./video-upload";

const native = vi.hoisted(() => ({ parts: vi.fn(), enqueue: vi.fn(), cancel: vi.fn() }));
vi.mock("./video-native", () => ({ nativeVideo: () => native }));
vi.mock("./files", () => ({}));
vi.mock("expo-image-picker", () => ({}));

const id = "dafaae3f-8c68-4b66-9e58-d7d0d9faaa17";
const file = { id, video_upload_id: id, uri: "file:///Juniper.mov", name: "Juniper.mov", mime_type: "video/quicktime", size: 55 };
const uploading = { ...file, state: "uploading", part_size: 20, part_count: 3, received: [1] };
const ready = { ...uploading, state: "ready", received: [] };

function api() {
  const mock = {
    lease: () => 1, assertLease: () => {}, canUploadVideo: () => true,
    startVideo: vi.fn().mockResolvedValue(uploading),
    videoStatus: vi.fn().mockResolvedValue(uploading),
    videoParts: vi.fn().mockResolvedValue([{ number: 3, size: 15, url: "https://storage.example/third" }]),
    finishVideo: vi.fn().mockResolvedValue(ready),
  };
  return mock as unknown as BabyApi & typeof mock;
}

beforeEach(() => {
  vi.clearAllMocks();
  native.parts.mockResolvedValue([]);
});

it("queues only missing parts, using exact byte offsets, then completes when storage has them", async () => {
  const client = api();
  // The first part is already at storage and the second survived in URLSession.
  native.parts.mockResolvedValueOnce([{ number: 2, sent: 8 }]);
  await expect(advanceVideo(client, file, 7, () => true)).resolves.toBeUndefined();
  expect(client.videoParts).toHaveBeenCalledWith(id, [3], 7);
  expect(native.enqueue).toHaveBeenCalledWith(id, file.uri, [{ number: 3, offset: 40, size: 15, url: "https://storage.example/third" }]);
  expect(client.finishVideo).not.toHaveBeenCalled();
  client.videoStatus.mockResolvedValueOnce({ ...uploading, received: [1, 2, 3] });
  await expect(advanceVideo(client, file, 7, () => true)).resolves.toEqual(ready);
  expect(client.finishVideo).toHaveBeenCalledWith(id, 7);
});

it("does not enqueue a part after the entry takes the video off", async () => {
  const client = api(), current = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
  await advanceVideo(client, file, 7, current);
  expect(native.enqueue).not.toHaveBeenCalled();
});

it("preserves a started upload when new uploads are off", async () => {
  const client = api(), flagOff = { ...client, canUploadVideo: () => false };
  client.videoStatus.mockResolvedValueOnce({ ...uploading, received: [1, 2, 3] });
  await expect(advanceVideo(flagOff, file, 7, () => true)).resolves.toEqual(ready);
  client.videoStatus.mockRejectedValueOnce(new ApiError("Missing", 404));
  await expect(advanceVideo(flagOff, file, 7, () => true)).rejects.toThrow(/uploads are paused/);
  expect(client.startVideo).not.toHaveBeenCalled();
});

it("offers videos only on a live bootstrap grant and clears it when the field goes away", async () => {
  const transport = vi.fn().mockResolvedValueOnce(Response.json({ generation: 1, video_uploads_available: true }))
    .mockResolvedValueOnce(Response.json({ generation: 1 }));
  const client = createBabyApi("https://api.example", async () => "test", () => true, transport);
  expect(client.canUploadVideo()).toBe(false);
  await client.bootstrap();
  expect(client.canUploadVideo()).toBe(true);
  await client.bootstrap();
  expect(client.canUploadVideo()).toBe(false);
});
