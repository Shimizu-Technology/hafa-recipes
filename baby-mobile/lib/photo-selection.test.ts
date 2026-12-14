import { afterEach, expect, it, vi } from "vitest";
import { openSelection } from "./photo-selection";

const native = { pickPhotos: vi.fn(), closePhotos: vi.fn(async () => {}), preparePhoto: vi.fn() };
const busy = { code: "ERR_PHOTOS_BUSY" };

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("opens once Add finishes dismissing and keeps the selection order", async () => {
  vi.useFakeTimers();
  native.pickPhotos.mockRejectedValueOnce(busy).mockResolvedValueOnce(["b", "a"]);
  const result = openSelection("pick", () => {}, () => true, native);
  await vi.runAllTimersAsync();
  const pick = await result;
  expect(native.pickPhotos).toHaveBeenCalledTimes(2);
  expect(pick?.assets.map(a => a.assetId)).toEqual(["b", "a"]);
  await pick?.close();
  expect(native.closePhotos).toHaveBeenCalledOnce();
});

it.each(["closed", "inactive"])("never presents after the editor is %s", async reason => {
  vi.useFakeTimers();
  let close!: () => Promise<void>, active = true;
  native.pickPhotos.mockRejectedValueOnce(busy);
  const result = openSelection("pick", fn => { close = fn; }, () => active, native);
  await vi.advanceTimersByTimeAsync(1);
  if (reason === "closed") await close();
  else active = false;
  await vi.runAllTimersAsync();
  const pick = await result;
  expect(pick?.canceled).toBe(true);
  await pick?.close();
  expect(native.pickPhotos).toHaveBeenCalledOnce();
  expect(native.closePhotos).toHaveBeenCalledOnce();
});

it("stops when the presenter stays busy and offers a manual retry", async () => {
  vi.useFakeTimers();
  native.pickPhotos.mockRejectedValue(busy);
  const failure = expect(openSelection("pick", () => {}, () => true, native)).rejects.toThrow("Tap Add photos");
  await vi.runAllTimersAsync();
  await failure;
  expect(native.pickPhotos).toHaveBeenCalledTimes(5);
  expect(native.closePhotos).toHaveBeenCalledOnce();
});

it("does not retry other picker failures", async () => {
  native.pickPhotos.mockRejectedValueOnce(Error("unavailable"));
  await expect(openSelection("pick", () => {}, () => true, native)).rejects.toThrow("unavailable");
  expect(native.pickPhotos).toHaveBeenCalledOnce();
  expect(native.closePhotos).toHaveBeenCalledOnce();
});
