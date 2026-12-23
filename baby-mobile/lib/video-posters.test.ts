import type { VideoThumbnail } from "expo-video";
import { afterEach, expect, it, vi } from "vitest";
import { borrowVideoPoster, clearVideoPosters, rememberVideoPoster } from "./video-posters";

afterEach(clearVideoPosters);

it("keeps a reusable poster and releases it after both the cache and the last tile let go", () => {
  const release = vi.fn(), frame = { release } as unknown as VideoThumbnail;
  rememberVideoPoster("first account", frame);
  const tile = borrowVideoPoster("first account")!;
  expect(tile.frame).toBe(frame);
  expect(borrowVideoPoster("second account")).toBeUndefined();
  clearVideoPosters();
  expect(borrowVideoPoster("first account")).toBeUndefined();
  expect(release).not.toHaveBeenCalled();
  tile.release();
  expect(release).toHaveBeenCalledOnce();
});

it("evicts and releases an old poster when the cache fills", () => {
  const old = { release: vi.fn() };
  rememberVideoPoster("old", old as unknown as VideoThumbnail);
  for (let i = 0; i < 12; i++) rememberVideoPoster(String(i), { release: vi.fn() } as unknown as VideoThumbnail);
  expect(old.release).toHaveBeenCalledOnce();
  expect(borrowVideoPoster("old")).toBeUndefined();
});
