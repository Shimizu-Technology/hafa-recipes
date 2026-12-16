import { beforeEach, expect, it, vi } from "vitest";

const image = vi.hoisted(() => ({ clearMemoryCache: vi.fn(async () => true), configureCache: vi.fn() }));
vi.mock("expo-image", () => ({ Image: image }));
import { attachmentInfo, clearPhotoCaches, fileToken, peekFileToken, savedPhotoSource } from "./photo-cache";
import { rememberPickedAsset, rememberUploadDigest, uploadAsset, uploadDigest } from "./upload-digests";
import { knownPhoto, rememberAttachmentType } from "./concerns";

/** A token good until `seconds` from now, as Clerk signs one. */
const jwt = (seconds: number, n = 1) => `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds, n })).replace(/=+$/, "")}.s`;
function account(token = jwt(60)) {
  return { api: { attachment: vi.fn(async (id: string) => ({ id, name: "a", mime_type: "image/webp", size: 1 })), attachmentUrl: (id: string) => `https://api/${id}`,
    fileHeaders: () => ({ "X-Baby-Client": "3" }) }, getToken: vi.fn(async () => token) };
}
beforeEach(() => { clearPhotoCaches(); vi.clearAllMocks(); });

it("reads each file's metadata once per account, shares one still on its way, and asks again after a failure", async () => {
  const b = account();
  await Promise.all([attachmentInfo(b, "x"), attachmentInfo(b, "x"), attachmentInfo(b, "y")]);
  await attachmentInfo(b, "x");
  expect(b.api.attachment.mock.calls.map(([id]) => id)).toEqual(["x", "y"]);
  expect(knownPhoto("x")).toBe(true);
  b.api.attachment.mockRejectedValueOnce(Error("offline"));
  await expect(attachmentInfo(b, "z")).rejects.toThrow("offline");
  await attachmentInfo(b, "z");
  expect(b.api.attachment).toHaveBeenCalledTimes(4);
  // Another account reads its own.
  const other = account();
  await attachmentInfo(other, "x");
  expect(other.api.attachment).toHaveBeenCalledWith("x");
});

it("keeps a token in memory while it's good, and asks once at a time for a new one", async () => {
  const b = account();
  expect(peekFileToken(b)).toBeNull();
  const [one, two] = await Promise.all([fileToken(b), fileToken(b)]);
  expect(one).toBe(two);
  expect(peekFileToken(b)).toBe(one);
  await fileToken(b);
  expect(b.getToken).toHaveBeenCalledTimes(1);
  // One about to lapse isn't used to start a picture.
  const late = account(jwt(10));
  await fileToken(late);
  expect(peekFileToken(late)).toBeNull();
});

it("never puts the token in a picture's key, and keys each account apart", async () => {
  const b = account(), other = account();
  const mine = savedPhotoSource(b, "x", "thumb", "secret"), theirs = savedPhotoSource(other, "x", "thumb", "secret");
  expect(mine.uri).toBe("https://api/x?size=thumb");
  expect(savedPhotoSource(b, "x", "full", "secret").uri).toBe("https://api/x");
  expect(mine.headers).toEqual({ Authorization: "Bearer secret", "X-Baby-Client": "3" });
  expect(mine.cacheKey).not.toContain("secret");
  expect(mine.cacheKey).not.toBe(theirs.cacheKey);
  expect(savedPhotoSource(b, "x", "full", "secret").cacheKey).not.toBe(mine.cacheKey);
});

it("clears every picture, type and token on sign-out or a switch, so nothing read as one person shows for the next", async () => {
  const b = account();
  await fileToken(b);
  await attachmentInfo(b, "x");
  rememberAttachmentType("y", "application/pdf");
  const before = savedPhotoSource(b, "x", "thumb", "t").cacheKey;
  clearPhotoCaches();
  expect(image.clearMemoryCache).toHaveBeenCalled();
  expect(peekFileToken(b)).toBeNull();
  expect(knownPhoto("x")).toBe(false);
  // Even a picture the memory cache somehow kept is under a key no one asks for again.
  expect(savedPhotoSource(b, "x", "thumb", "t").cacheKey).not.toBe(before);
  await attachmentInfo(b, "x");
  expect(b.api.attachment).toHaveBeenCalledTimes(2);
});

it("lets a type or a token that lands after a sign-out or a switch go, so the next person's caches learn nothing from it (Neon, #1050)", async () => {
  const b = account();
  let typed!: () => void, signed!: () => void;
  b.api.attachment.mockImplementationOnce((id: string) => new Promise((done) => { typed = () => done({ id, name: "a", mime_type: "image/webp", size: 1 }); }));
  b.getToken.mockImplementationOnce(() => new Promise((done) => { signed = () => done(jwt(60)); }));
  const info = attachmentInfo(b, "late"), token = fileToken(b);
  clearPhotoCaches();
  typed();
  signed();
  await info;
  expect(knownPhoto("late")).toBe(false);
  expect(await token).toBeNull();
  expect(peekFileToken(b)).toBeNull();
});

it("keeps nothing a request brings back while she signs out or erases (Neon, #1050)", async () => {
  let open = true;
  const b = { ...account(), keeps: () => open };
  let typed!: () => void, signed!: () => void;
  b.api.attachment.mockImplementationOnce((id: string) => new Promise((done) => { typed = () => done({ id, name: "a", mime_type: "image/webp", size: 1 }); }));
  b.getToken.mockImplementationOnce(() => new Promise((done) => { signed = () => done(jwt(60)); }));
  const info = attachmentInfo(b, "leaving"), token = fileToken(b);
  // Signing out has begun, and cleared; the caches it starts afresh stay empty.
  open = false;
  typed();
  signed();
  await info;
  expect(knownPhoto("leaving")).toBe(false);
  expect(await token).toBeNull();
  expect(peekFileToken(b)).toBeNull();
});

it("keeps the hash of each photo this phone uploaded per account, and lets them go on sign-out, a switch or an access change (#1054)", () => {
  const b = account(), other = account(), state = { bootstrap: { spaces: [{ id: "fam", role: "parent", generation: 1, access_version: 1 }] }, changes: { cursor: {}, access: { fam: 1 } } } as any;
  rememberUploadDigest(b, state, "x", "sha-x");
  expect(uploadDigest(b, state, "x")).toBe("sha-x");
  expect(uploadDigest(other, state, "x")).toBeUndefined();
  // What she may see moved (a parent left, a photo was taken back): every hash noted before goes.
  const moved = { ...state, changes: { cursor: {}, access: { fam: 2 } } };
  expect(uploadDigest(b, moved, "x")).toBeUndefined();
  expect(uploadDigest(b, state, "x")).toBeUndefined();
  rememberUploadDigest(b, state, "x", "sha-x");
  clearPhotoCaches();
  expect(uploadDigest(b, state, "x")).toBeUndefined();
  // Nothing is noted while she signs out or erases.
  rememberUploadDigest({ ...b, keeps: () => false }, state, "y", "sha-y");
  expect(uploadDigest(b, state, "y")).toBeUndefined();
});
it("keeps a hash noted before the first sync since sign-in through that sync, and still lets it go on a real access change (F1)", () => {
  const b = account(), bootstrap = { spaces: [{ id: "me", role: "parent", generation: 1, access_version: 1 }, { id: "fam", role: "parent", generation: 1, access_version: 3 }] };
  // Uploaded straight after signing in: no sync has noted any space yet.
  rememberUploadDigest(b, { bootstrap } as any, "x", "sha-x", "LIB/1");
  // The first sync notes each space at the version it started from: nothing she may see moved.
  const synced = { bootstrap, changes: { cursor: {}, access: { me: 1, fam: 3 } } } as any;
  expect([uploadDigest(b, synced, "x"), uploadAsset(b, synced, "x")]).toEqual(["sha-x", "LIB/1"]);
  // A later pass sees the family's access move: every one goes.
  expect(uploadDigest(b, { bootstrap, changes: { cursor: {}, access: { me: 1, fam: 4 } } } as any, "x")).toBeUndefined();
});
it("keeps the library's name for a picked or uploaded photo on the same terms as its hash, in memory only (F1)", () => {
  const b = account(), other = account(), state = { bootstrap: { spaces: [{ id: "fam", role: "parent", generation: 1, access_version: 1 }] }, changes: { cursor: {}, access: { fam: 1 } } } as any;
  rememberPickedAsset(b, state, "local-1", "LIB/1");
  rememberUploadDigest(b, state, "x", undefined, "LIB/2");
  expect([uploadAsset(b, state, "local-1"), uploadAsset(b, state, "x"), uploadDigest(b, state, "x")]).toEqual(["LIB/1", "LIB/2", undefined]);
  expect(uploadAsset(other, state, "x")).toBeUndefined();
  // What she may see moved: every name goes, as every hash does.
  expect(uploadAsset(b, { ...state, changes: { cursor: {}, access: { fam: 2 } } }, "x")).toBeUndefined();
  expect(uploadAsset(b, state, "x")).toBeUndefined();
  rememberPickedAsset(b, state, "local-1", "LIB/1");
  clearPhotoCaches();
  expect(uploadAsset(b, state, "local-1")).toBeUndefined();
  rememberPickedAsset({ ...b, keeps: () => false }, state, "local-2", "LIB/3");
  rememberUploadDigest({ ...b, keeps: () => false }, state, "y", undefined, "LIB/4");
  expect([uploadAsset(b, state, "local-2"), uploadAsset(b, state, "y")]).toEqual([undefined, undefined]);
});

it("shares a forced refresh and ignores a stale token read that finishes later", async () => {
  const b = account();
  let release!: (value: string) => void;
  b.getToken.mockImplementationOnce(() => new Promise<string>(resolve => { release = resolve; }));
  const stale = fileToken(b);
  const fresh = await Promise.all([fileToken(b, true), fileToken(b, true)]);
  expect(b.getToken).toHaveBeenCalledTimes(2);
  expect(b.getToken).toHaveBeenLastCalledWith({ skipCache: true });
  expect(await stale).toBe(fresh[0]);
  release("old");
  await Promise.resolve();
  expect(peekFileToken(b)).toBe(fresh[0]);
});
