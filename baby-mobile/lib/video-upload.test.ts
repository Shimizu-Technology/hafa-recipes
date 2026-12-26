import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, createBabyApi, type BabyApi } from "./api";
import { emptyState } from "./models";
import { advanceVideo, cancelVideoParts, removedVideoIds } from "./video-upload";

const native = vi.hoisted(() => ({ parts: vi.fn(), enqueue: vi.fn(), cancel: vi.fn(), cleanVideo: vi.fn() as ReturnType<typeof vi.fn> | undefined }));
vi.mock("./video-native", () => ({ nativeVideo: () => native, cleansVideo: () => !!native.cleanVideo,
  uncleanVideo: () => Error("This video’s location couldn’t be removed, so it wasn’t sent. Remove it, then add it again.") }));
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
  native.cleanVideo = vi.fn().mockResolvedValue(0);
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

it("caps each batch and keeps working while another part is in flight", async () => {
  const client = api(), many = { ...file, id: "many-parts", video_upload_id: "many-parts", size: 200 };
  client.videoStatus.mockResolvedValue({ ...uploading, received: [], part_count: 10 });
  native.parts.mockResolvedValue([{ number: 2, sent: 8 }]);
  for (let i = 0; i < 4; i++) await advanceVideo(client, many, 7, () => true);
  expect(client.videoParts).toHaveBeenNthCalledWith(1, many.id, [1, 3, 4, 5, 6, 7, 8], 7);
  expect(client.videoParts).toHaveBeenNthCalledWith(4, many.id, [9, 10], 7);
});

it("offers manual retry only once exhausted parts have no transfers left to wait for", async () => {
  const client = api(), failing = { ...file, id: "failing-part", video_upload_id: "failing-part" };
  client.videoStatus.mockResolvedValue({ ...uploading, received: [1] });
  native.parts.mockResolvedValue([{ number: 2, sent: 8 }]);
  for (let i = 0; i < 4; i++) await expect(advanceVideo(client, failing, 7, () => true)).resolves.toBeUndefined();
  expect(native.enqueue).toHaveBeenCalledTimes(3);
  native.parts.mockResolvedValue([]);
  client.videoStatus.mockResolvedValue({ ...uploading, received: [1, 2] });
  await expect(advanceVideo(client, failing, 7, () => true)).rejects.toThrow(/Retry to send/);
  await advanceVideo(client, failing, 7, () => true);
  expect(native.enqueue).toHaveBeenCalledTimes(4);
});

it("keeps Retry available when storage returns a conflict after restarting", async () => {
  const client = api(), reservation = { ...file, id: "reservation", video_upload_id: "reservation" };
  client.videoParts.mockReset().mockRejectedValue(new ApiError("Start this upload again", 409));
  await expect(advanceVideo(client, reservation, 7, () => true)).rejects.toMatchObject({
    message: "The video upload couldn’t restart. Try again.",
  });
  expect(client.startVideo).toHaveBeenCalledOnce();
});

it("can cancel an offline draft removal from the saved ID after a relaunch", async () => {
  const clean = emptyState(), restored = { ...clean, drafts: { journal: {
    id: "draft", kind: "journal" as const, title: "", body: "", child_id: null, occurred_at: "", data: {},
    files: [{ ...file, video_upload_id: "restored-id" }],
  } } };
  expect(removedVideoIds(restored, restored)).toEqual([]);
  await Promise.all(removedVideoIds(restored, clean).map(id => cancelVideoParts(id, true)));
  expect(native.cancel).toHaveBeenCalledWith("restored-id");
});

it("takes the location out of one an older build kept before any of it is sent, and never once it's started", async () => {
  const client = api(), order: string[] = [];
  client.videoStatus.mockRejectedValueOnce(new ApiError("Missing", 404));
  native.cleanVideo!.mockImplementationOnce(async () => { order.push("clean"); return 3; });
  client.startVideo.mockImplementationOnce(async () => { order.push("start"); return uploading; });
  await advanceVideo(client, file, 7, () => true);
  expect(native.cleanVideo).toHaveBeenCalledWith(file.uri, false, false);
  expect(order).toEqual(["clean", "start"]);
  // Started on the server, or with parts still with iOS: the bytes it's sending stay as they are.
  native.cleanVideo!.mockClear();
  await advanceVideo(client, file, 7, () => true);
  client.videoStatus.mockRejectedValueOnce(new ApiError("Missing", 404));
  native.parts.mockResolvedValueOnce([{ number: 2, sent: 4 }]);
  await advanceVideo(client, file, 7, () => true);
  expect(native.cleanVideo).not.toHaveBeenCalled();
});

it("sends nothing of a video whose location it couldn't take out, and says so", async () => {
  const client = api();
  client.videoStatus.mockRejectedValueOnce(new ApiError("Missing", 404));
  native.cleanVideo!.mockRejectedValueOnce(Error("unsupported"));
  await expect(advanceVideo(client, file, 7, () => true)).rejects.toThrow("location couldn’t be removed, so it wasn’t sent");
  expect(client.startVideo).not.toHaveBeenCalled();
  expect(native.enqueue).not.toHaveBeenCalled();
});

it("starts as before on a build that can't take the location out", async () => {
  const client = api();
  native.cleanVideo = undefined;
  client.videoStatus.mockRejectedValueOnce(new ApiError("Missing", 404));
  await advanceVideo(client, file, 7, () => true);
  expect(client.startVideo).toHaveBeenCalledOnce();
});
