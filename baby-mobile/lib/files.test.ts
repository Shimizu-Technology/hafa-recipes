import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BabyApi } from "./api";
import { lockedStorage, messageFor } from "./models";
import type { DeviceState } from "./models";

const native = vi.hoisted(() => ({ list: vi.fn(), makeDirectory: vi.fn(), write: vi.fn(), download: vi.fn(), size: 3, copy: vi.fn(), remove: vi.fn(), move: vi.fn(), print: vi.fn(), share: vi.fn(), bytes: vi.fn(async () => new Uint8Array([65, 66, 67])), wipeAudio: vi.fn(async () => undefined) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
const dictation = vi.hoisted(() => ({ present: true, indexClear: vi.fn(async () => undefined), indexList: vi.fn(async () => [] as string[]) }));
vi.mock("../modules/hafa-baby-dictation/src", () => ({
  get dictationModule() {
    return dictation.present ? { wipe: native.wipeAudio, sweep: vi.fn(), remove: vi.fn(), indexClear: dictation.indexClear,
      indexList: dictation.indexList, indexRead: vi.fn(), indexWrite: vi.fn(), indexRemove: vi.fn() } : null;
  },
}));
vi.mock("expo-file-system/legacy", () => ({ documentDirectory: "file:///private/", cacheDirectory: "file:///cache/", makeDirectoryAsync: native.makeDirectory, writeAsStringAsync: native.write, copyAsync: native.copy, deleteAsync: native.remove, moveAsync: native.move, readDirectoryAsync: native.list, downloadAsync: native.download, FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 } }));
vi.mock("expo-file-system", () => ({
  File: class {
    get size() { return native.size; }
    bytes = native.bytes;
  },
}));
vi.mock("expo-crypto", async () => {
  const { createHash } = await import("node:crypto");
  return { randomUUID: () => "copy-id", CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digest: async (_algorithm: string, data: Uint8Array) => { const hash = createHash("sha256").update(data).digest(); return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength); } };
});
vi.mock("expo-sharing", () => ({ shareAsync: native.share, isAvailableAsync: async () => true }));
const drawing = vi.hoisted(() => ({ resize: vi.fn(), save: vi.fn(), released: [] as string[], fail: false }));
vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  ImageManipulator: { manipulate: (uri: string) => {
    let size = { width: 0, height: 0 };
    const context = {
      resize: (to: { width?: number; height?: number }) => { drawing.resize(uri, to); size = { width: to.width ?? 1500, height: to.height ?? 1500 }; return context; },
      renderAsync: async () => {
        if (drawing.fail) throw Error("Can't read that image");
        return { saveAsync: async (options: unknown) => { drawing.save(options); return { uri: "file:///cache/ImageManipulator/made.jpg", ...size }; }, release: () => drawing.released.push("image") };
      },
      release: () => drawing.released.push("context"),
    };
    return context;
  } },
}));
vi.mock("expo-print", () => ({ printToFileAsync: native.print }));
// No video module unless a test gives one, as on Android, the web and builds without it.
const video = vi.hoisted(() => ({ module: null as null | { keepVideo?: ReturnType<typeof vi.fn>; cleanVideo?: ReturnType<typeof vi.fn>; videoDirectory?: (owner: string) => string } }));
vi.mock("./video-native", async (original) => {
  const real = await original<typeof import("./video-native")>();
  return { ...real, nativeVideo: () => video.module,
    cleansVideo: (mime: string) => (mime === "video/mp4" || mime === "video/quicktime") && !!video.module?.cleanVideo };
});
import { readdirSync, readFileSync } from "node:fs";
import { clearFiles, directory, wipeDictation, dropTemporary, exportDeviceBackup, exportFile, exportOnePagePdf, fileDigest, fitOnePagePdf, openAttachment, preserveFile, sendablePhoto, shareOnePagePdf, uploadFile } from "./files";

it("writes nothing if family access is purged while preparing the backup directory", async () => {
  let finishDirectory!: () => void;
  native.makeDirectory.mockImplementationOnce(() => new Promise<void>((resolve) => { finishDirectory = resolve; }));
  native.write.mockClear();
  const family = { id: "f", kind: "family", generation: 2, access_version: 1 };
  let state = { bootstrap: { active: true, spaces: [family], children: [] },
    records: [{ id: "note", space_id: "f", generation: 2, body: "Family note" }],
    drafts: {}, outbox: [], imports: [] } as unknown as DeviceState;
  const exporting = exportDeviceBackup(() => state, "owner");
  state = { ...state, bootstrap: { ...state.bootstrap!, spaces: [] }, records: [] };
  finishDirectory();
  await expect(exporting).rejects.toThrow("Access changed");
  expect(native.write).not.toHaveBeenCalled();
});

it("deletes a backup whose family role changed during the file write", async () => {
  let written!: () => void;
  native.write.mockImplementationOnce(() => new Promise<void>((resolve) => { written = resolve; }));
  native.share.mockClear();
  native.remove.mockClear().mockResolvedValue(undefined);
  const family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 };
  let state = { bootstrap: { active: true, spaces: [family], children: [] },
    records: [], drafts: {}, outbox: [], imports: [] } as unknown as DeviceState;
  const exporting = exportDeviceBackup(() => state, "owner");
  await Promise.resolve();
  state = { ...state, bootstrap: { ...state.bootstrap!, spaces: [{ ...state.bootstrap!.spaces![0], role: "caregiver" }] } };
  written();
  await expect(exporting).rejects.toThrow("Access changed");
  expect(native.remove).toHaveBeenCalledWith(native.write.mock.calls.at(-1)![0], { idempotent: true });
  expect(native.share).not.toHaveBeenCalled();
});

it("discards a serialized Birth day backup when changes replaces the family membership", async () => {
  let written!: () => void;
  native.write.mockImplementationOnce(() => new Promise<void>(resolve => { written = resolve; }));
  native.share.mockClear();
  native.remove.mockClear().mockResolvedValue(undefined);
  const family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1, membership_key: "original" };
  let state = { bootstrap: { active: true, spaces: [family], children: [{ id: "c", space_id: "f", generation: 2 }] },
    heldDrafts: [{ id: "held", birthRecovery: { childId: "c", grant: "original" },
      draft: { id: "check", kind: "journal", space_id: "f", generation: 2, body: "Synthetic draft", files: [] } }],
    records: [], drafts: {}, outbox: [], imports: [] } as unknown as DeviceState;
  const exporting = exportDeviceBackup(() => state, "owner");
  await Promise.resolve();
  const [path, json] = native.write.mock.calls.at(-1)!;
  expect(json).toContain("Synthetic draft");
  expect(json).not.toContain("birthRecovery");
  state = { ...state, changes: { cursor: {}, access: { f: 3 }, memberships: { f: "replacement" } }, heldDrafts: [] };
  written();
  await expect(exporting).rejects.toThrow("Access changed");
  expect(native.remove).toHaveBeenCalledWith(path, { idempotent: true });
  expect(native.share).not.toHaveBeenCalled();
});

it("excludes top-level labor_association identifiers from device text backup even for an authorized parent reader (#1114)", async () => {
  native.makeDirectory.mockReset().mockResolvedValue(undefined);
  native.write.mockReset().mockResolvedValue(undefined);
  native.share.mockReset().mockResolvedValue(undefined);
  native.remove.mockReset().mockResolvedValue(undefined);
  const personal = { id: "p-synth", kind: "personal", role: "parent", generation: 1, access_version: 1 } as const;
  const family = { id: "f-synth", kind: "family", role: "parent", generation: 2, access_version: 1 } as const;
  const state = {
    bootstrap: {
      active: true,
      generation: 1,
      personal_space_id: "p-synth",
      ai_available: false,
      profile: { display_name: "Synth Parent", timezone: "UTC", ai_consent: false },
      spaces: [personal, family],
      children: [{ id: "child-synth", name: "Synth Baby", revision: 1, space_id: "f-synth", generation: 2 }],
    },
    records: [
      {
        id: "check-synth-1",
        kind: "journal",
        title: "Synthetic check",
        body: "Private check notes",
        child_id: null,
        occurred_at: "2026-11-04T02:00:00Z",
        data: { birth_step: "check", just_me: true },
        revision: 1,
        created_at: "2026-11-04T02:00:00Z",
        updated_at: "2026-11-04T02:00:00Z",
        space_id: "p-synth",
        generation: 1,
        created_by: "app-user-synth-1",
        labor_association: {
          child_id: "child-synth",
          child_space_id: "f-synth",
          child_generation: 2,
          access_version: 1,
          visit_id: "visit-synth-secret-anchor",
          phase: "pre_delivery",
          time_precision: "exact",
          revision: 1,
        },
      },
    ],
    drafts: {},
    outbox: [],
    imports: [],
    fileUploads: {},
    selectedChild: null,
  } as unknown as DeviceState;

  await exportDeviceBackup(() => state, "app-user-synth-1");
  expect(native.write).toHaveBeenCalledTimes(1);
  const writtenJson = String(native.write.mock.calls[0][1]);
  expect(writtenJson).not.toContain("labor_association");
  expect(writtenJson).not.toContain("visit-synth-secret-anchor");
  const parsed = JSON.parse(writtenJson);
  expect(parsed.data.records).toHaveLength(1);
  expect(parsed.data.records[0].id).toBe("check-synth-1");
  expect(parsed.data.records[0].body).toBe("Private check notes");
  expect(parsed.data.records[0].child_id).toBeNull();
  expect("labor_association" in parsed.data.records[0]).toBe(false);
});

describe("sharing a server export", () => {
  const family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 } as const;
  const phone = () => ({ bootstrap: { active: true, spaces: [family], children: [] }, records: [], drafts: {}, outbox: [], imports: [] }) as unknown as DeviceState;
  beforeEach(() => { native.write.mockReset().mockResolvedValue(undefined); native.share.mockReset().mockResolvedValue(undefined); native.remove.mockReset().mockResolvedValue(undefined); });
  it("writes and shares nothing when the family is purged while the server data loads", async () => {
    let state = phone(), loaded!: (value: unknown) => void;
    const exporting = exportFile(() => new Promise((resolve) => { loaded = resolve; }), () => state, "owner");
    state = { ...state, bootstrap: { ...state.bootstrap!, spaces: [] } };
    loaded({ records: ["Family note"] });
    await expect(exporting).rejects.toThrow("Access changed");
    expect(native.write).not.toHaveBeenCalled();
    expect(native.share).not.toHaveBeenCalled();
  });
  it("deletes the file, unshared, when her role changes while it's written", async () => {
    let state = phone(), written!: () => void;
    native.write.mockImplementationOnce(() => new Promise<void>((resolve) => { written = resolve; }));
    const exporting = exportFile(async () => ({ records: ["Family note"] }), () => state, "owner");
    await vi.waitFor(() => expect(native.write).toHaveBeenCalled());
    state = { ...state, bootstrap: { ...state.bootstrap!, spaces: [{ ...family, role: "caregiver" }] } };
    written();
    await expect(exporting).rejects.toThrow("Access changed");
    expect(native.remove).toHaveBeenCalledWith(native.write.mock.calls[0][0], { idempotent: true });
    expect(native.share).not.toHaveBeenCalled();
  });
  it("shares what loaded when access holds", async () => {
    const state = phone();
    await exportFile(async () => ({ records: [] }), () => state, "owner");
    expect(native.share).toHaveBeenCalledTimes(1);
    expect(native.remove).toHaveBeenCalledWith(native.share.mock.calls[0][0], { idempotent: true });
  });
});

describe("sharing a one-page PDF", () => {
  beforeEach(() => { native.print.mockReset(); native.move.mockReset(); native.remove.mockReset().mockResolvedValue(undefined); native.share.mockReset().mockResolvedValue(undefined); });
  it("gives up detail, level by level, until the page fits, and shares only that one", async () => {
    native.print.mockResolvedValueOnce({ uri: "file:///cache/a.pdf", numberOfPages: 2 }).mockResolvedValueOnce({ uri: "file:///cache/b.pdf", numberOfPages: 1 });
    const html = vi.fn((level: number) => `level ${level}`);
    await expect(exportOnePagePdf(html, 3, "owner", "s.pdf", () => {})).resolves.toEqual({ level: 1, fits: true });
    expect(html.mock.calls.map(([level]) => level)).toEqual([0, 1]);
    expect(native.share).toHaveBeenCalledTimes(1);
    expect(native.share.mock.calls[0][1]).toEqual({ mimeType: "application/pdf", UTI: "com.adobe.pdf" });
    expect(native.print.mock.calls[0][0]).toMatchObject({ width: 612, height: 792 });
  });
  it("shares nothing when even the last level runs over, and keeps none of the tries", async () => {
    native.print.mockResolvedValueOnce({ uri: "file:///cache/a.pdf", numberOfPages: 2 }).mockResolvedValueOnce({ uri: "file:///cache/b.pdf", numberOfPages: 2 });
    await expect(exportOnePagePdf(() => "x", 1, "owner", "s.pdf", () => {})).resolves.toEqual({ level: 1, fits: false });
    expect(native.share).not.toHaveBeenCalled();
    expect(native.move).not.toHaveBeenCalled();
    for (const uri of ["file:///cache/a.pdf", "file:///cache/b.pdf"]) expect(native.remove).toHaveBeenCalledWith(uri, { idempotent: true });
  });
  it("leaves nothing in the print cache when the move fails", async () => {
    native.print.mockResolvedValue({ uri: "file:///cache/a.pdf", numberOfPages: 1 });
    native.move.mockRejectedValue(Error("disk full"));
    await expect(exportOnePagePdf(() => "x", 0, "owner", "s.pdf", () => {})).rejects.toThrow("disk full");
    expect(native.remove).toHaveBeenCalledWith("file:///cache/a.pdf", { idempotent: true });
    expect(native.remove.mock.calls.some(([uri]) => String(uri).endsWith("s.pdf"))).toBe(true);
    expect(native.share).not.toHaveBeenCalled();
  });
  it("still clears the rest, and reports the real failure, when one delete fails", async () => {
    native.print.mockResolvedValue({ uri: "file:///cache/a.pdf", numberOfPages: 1 });
    native.share.mockRejectedValue(Error("cancelled"));
    native.remove.mockImplementation(async (uri: string) => { if (uri.endsWith("a.pdf")) throw Error("locked"); });
    await expect(exportOnePagePdf(() => "x", 0, "owner", "s.pdf", () => {})).rejects.toThrow("cancelled");
    expect(native.remove.mock.calls.some(([uri]) => String(uri).endsWith("s.pdf"))).toBe(true);
  });
  it("shares nothing, and keeps no copy, when access changes while it prints", async () => {
    let changed = false, printed!: () => void;
    native.print.mockImplementationOnce(() => new Promise((resolve) => { printed = () => resolve({ uri: "file:///cache/a.pdf", numberOfPages: 1 }); }));
    const sharing = exportOnePagePdf(() => "x", 0, "owner", "s.pdf", () => { if (changed) throw Error("Access changed, so nothing was shared. Try again."); });
    await vi.waitFor(() => expect(native.print).toHaveBeenCalled());
    changed = true;
    printed();
    await expect(sharing).rejects.toThrow("Access changed");
    expect(native.share).not.toHaveBeenCalled();
    expect(native.remove).toHaveBeenCalledWith("file:///cache/a.pdf", { idempotent: true });
    expect(native.remove.mock.calls.some(([uri]) => String(uri).endsWith("s.pdf"))).toBe(true);
  });
  it("prints nothing when access changes while the export folder is made", async () => {
    let changed = false, made!: () => void;
    native.makeDirectory.mockImplementationOnce(() => new Promise<void>((resolve) => { made = resolve; }));
    const sharing = exportOnePagePdf(() => "x", 0, "owner", "s.pdf", () => { if (changed) throw Error("Access changed, so nothing was shared. Try again."); });
    await vi.waitFor(() => expect(made).toBeTypeOf("function"));
    changed = true;
    made();
    await expect(sharing).rejects.toThrow("Access changed");
    expect(native.print).not.toHaveBeenCalled();
    expect(native.share).not.toHaveBeenCalled();
  });
  it("checks access once more after the move, right before sharing", async () => {
    native.print.mockResolvedValue({ uri: "file:///cache/a.pdf", numberOfPages: 1 });
    let moved = false;
    native.move.mockImplementation(async () => { moved = true; });
    await expect(exportOnePagePdf(() => "x", 0, "owner", "s.pdf", () => { if (moved) throw Error("Access changed"); })).rejects.toThrow("Access changed");
    expect(native.share).not.toHaveBeenCalled();
    expect(native.remove.mock.calls.some(([uri]) => String(uri).endsWith("s.pdf"))).toBe(true);
  });
  it("keeps no private copy, even when sharing fails", async () => {
    native.print.mockResolvedValue({ uri: "file:///cache/a.pdf", numberOfPages: 1 });
    native.share.mockRejectedValue(Error("cancelled"));
    await expect(exportOnePagePdf(() => "x", 0, "owner", "s.pdf", () => {})).rejects.toThrow("cancelled");
    expect(native.remove.mock.calls.at(-1)![0]).toContain("s.pdf");
  });
});

describe("fitOnePagePdf and shareOnePagePdf (#1112)", () => {
  beforeEach(() => { native.print.mockReset(); native.move.mockReset(); native.remove.mockReset().mockResolvedValue(undefined); native.share.mockReset().mockResolvedValue(undefined); });
  it("fits print-only without sharing or moving, and cleans up every temp file", async () => {
    native.print
      .mockResolvedValueOnce({ uri: "file:///cache/try0.pdf", numberOfPages: 2 })
      .mockResolvedValueOnce({ uri: "file:///cache/try1.pdf", numberOfPages: 1 });
    const html = vi.fn((level: number) => `<html>level-${level}</html>`);
    await expect(fitOnePagePdf(html, 3, () => {})).resolves.toEqual({ level: 1, fits: true, html: "<html>level-1</html>" });
    expect(html.mock.calls.map(([level]) => level)).toEqual([0, 1]);
    expect(native.share).not.toHaveBeenCalled();
    expect(native.move).not.toHaveBeenCalled();
    expect(native.remove).toHaveBeenCalledWith("file:///cache/try0.pdf", { idempotent: true });
    expect(native.remove).toHaveBeenCalledWith("file:///cache/try1.pdf", { idempotent: true });
  });
  it("returns fits:false when even lastLevel runs over, cleaning up every temp file", async () => {
    native.print
      .mockResolvedValueOnce({ uri: "file:///cache/try0.pdf", numberOfPages: 2 })
      .mockResolvedValueOnce({ uri: "file:///cache/try1.pdf", numberOfPages: 2 });
    await expect(fitOnePagePdf((level) => `L${level}`, 1, () => {})).resolves.toEqual({ level: 1, fits: false, html: "L1" });
    expect(native.share).not.toHaveBeenCalled();
    expect(native.remove).toHaveBeenCalledWith("file:///cache/try0.pdf", { idempotent: true });
    expect(native.remove).toHaveBeenCalledWith("file:///cache/try1.pdf", { idempotent: true });
  });
  it("cleans up temp files and aborts fit when check throws mid-fit", async () => {
    let changed = false;
    native.print.mockImplementationOnce(async () => { changed = true; return { uri: "file:///cache/try0.pdf", numberOfPages: 2 }; });
    await expect(fitOnePagePdf((level) => `L${level}`, 2, () => { if (changed) throw Error("Stale"); })).rejects.toThrow("Stale");
    expect(native.print).toHaveBeenCalledTimes(1);
    expect(native.share).not.toHaveBeenCalled();
    expect(native.remove).toHaveBeenCalledWith("file:///cache/try0.pdf", { idempotent: true });
  });
  it("shares only the frozen HTML when it still fits one page, and aborts without sharing if it no longer fits", async () => {
    native.print.mockResolvedValueOnce({ uri: "file:///cache/frozen.pdf", numberOfPages: 1 });
    await expect(shareOnePagePdf("<html>exact</html>", "owner", "s.pdf", () => {})).resolves.toEqual({ fits: true });
    expect(native.print).toHaveBeenCalledWith(expect.objectContaining({ html: "<html>exact</html>" }));
    expect(native.share).toHaveBeenCalledTimes(1);
    expect(native.remove).toHaveBeenCalledWith("file:///cache/frozen.pdf", { idempotent: true });

    native.print.mockReset().mockResolvedValueOnce({ uri: "file:///cache/over.pdf", numberOfPages: 2 });
    native.share.mockReset();
    native.move.mockReset();
    native.remove.mockReset().mockResolvedValue(undefined);
    await expect(shareOnePagePdf("<html>exact</html>", "owner", "s.pdf", () => {})).resolves.toEqual({ fits: false });
    expect(native.move).not.toHaveBeenCalled();
    expect(native.share).not.toHaveBeenCalled();
    expect(native.remove).toHaveBeenCalledWith("file:///cache/over.pdf", { idempotent: true });
  });
});

describe("private native upload compatibility", () => {
  beforeEach(() => {
    native.size = 3;
    native.bytes.mockClear(); native.copy.mockReset(); native.remove.mockReset().mockResolvedValue(undefined);
    // Native Expo FormData retains File values for its bytes()-based multipart encoder.
    vi.stubGlobal("FormData", class {
      private parts = new Map<string, unknown>();
      append(name: string, value: unknown) { this.parts.set(name, value); }
      get(name: string) { return this.parts.get(name); }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends actual multipart bytes with the original filename, MIME and stable retry identity", async () => {
    const upload = vi.fn(async () => ({ id: "server-file" }));
    const api = { upload } as unknown as BabyApi;
    const file = { id: "stable-id", uri: "file:///private/photo", name: "baby-photo.png", mime_type: "image/png" };
    await uploadFile(api, file, 4);
    const [body, generation, id] = upload.mock.calls[0] as unknown as [FormData, number, string];
    const part = body.get("file") as unknown as { name: string; type: string; bytes(): Promise<Uint8Array> };
    expect(part.name).toBe(file.name);
    expect(part.type).toBe("image/png");
    expect(await part.bytes()).toEqual(new Uint8Array([65, 66, 67]));
    expect([generation, id]).toEqual([4, "stable-id"]);
  });

  it("rejects an oversized native original before loading its bytes or sending a request", async () => {
    native.size = 25 * 1024 * 1024 + 1;
    const upload = vi.fn();
    await expect(uploadFile({ upload } as unknown as BabyApi,
      { id: "id", uri: "file:///private/video", name: "video.mp4", mime_type: "video/mp4" }, 1)
    ).rejects.toThrow("smaller than 25 MB");
    expect(native.bytes).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });


  it("preflights actual size even when a share omits size metadata", async () => {
    native.size = 25 * 1024 * 1024 + 1;
    await expect(preserveFile("local-parent", { uri: "file:///shared/video.mp4", mimeType: "video/mp4" }))
      .rejects.toMatchObject({ code: "file_too_large" });
    expect(native.copy).not.toHaveBeenCalled();
  });
  it("infers a supported missing MIME and removes a partially failed private copy", async () => {
    native.size = 123; native.copy.mockRejectedValueOnce(Error("Interrupted copy"));
    await expect(preserveFile("local-parent", { uri: "file:///shared/photo.heic", name: "photo.heic" }))
      .rejects.toThrow("Interrupted copy");
    expect(native.remove).toHaveBeenCalledWith(expect.stringContaining("copy-id-photo.heic"), { idempotent: true });
  });
});

describe("a video's location", () => {
  const keepVideo = vi.fn(async (_owner: string, _source: string, name: string) => "file:///app/BabyQueuedVideos/owner/" + name);
  const picked = { uri: "file:///cache/ImagePicker/picked.mov", name: "Juniper.mov", mimeType: "video/quicktime", temporary: true, multipartVideo: true };
  beforeEach(() => {
    native.size = 3;
    native.copy.mockReset(); native.move.mockReset(); native.remove.mockReset().mockResolvedValue(undefined);
    keepVideo.mockClear();
    video.module = { keepVideo, cleanVideo: vi.fn().mockResolvedValue(2), videoDirectory: (owner) => "file:///app/BabyQueuedVideos/" + owner + "/" };
  });
  afterEach(() => { video.module = null; });

  it("is taken out before the video counts as kept, so keeping gives it its protection, and its size is read after", async () => {
    const order: string[] = [];
    video.module!.cleanVideo!.mockImplementationOnce(async () => { order.push("clean"); native.size = 9; return 2; });
    keepVideo.mockImplementationOnce(async (_owner, _source, name) => { order.push("keep"); return "file:///app/BabyQueuedVideos/owner/" + name; });
    const kept = await preserveFile("local-parent", picked);
    expect(order).toEqual(["clean", "keep"]);
    expect(video.module!.cleanVideo).toHaveBeenCalledWith(picked.uri, "video/quicktime");
    expect(keepVideo).toHaveBeenCalledWith(expect.any(String), picked.uri, "copy-id-Juniper.mov");
    expect(kept).toMatchObject({ size: 9, video_upload_id: kept.id });
  });

  it("is taken out of this app's own copy of a share or a picked file, never the file it came from", async () => {
    const small = await preserveFile("local-parent", { uri: "file:///shared/clip.mp4", mimeType: "video/mp4" });
    const working = "file:///cache/BabyVideoClean/copy-id-attachment";
    expect(native.copy).toHaveBeenCalledWith({ from: "file:///shared/clip.mp4", to: working });
    expect(video.module!.cleanVideo).toHaveBeenCalledExactlyOnceWith(working, "video/mp4");
    expect(native.move).toHaveBeenCalledWith({ from: working, to: small.uri });
    // A recording isn't a video it edits.
    await preserveFile("local-parent", { uri: "file:///shared/voice.m4a", mimeType: "audio/mp4" });
    expect(video.module!.cleanVideo).toHaveBeenCalledOnce();
  });

  it("isn't kept when it can't be taken out: she's told, and nothing made for it is left", async () => {
    video.module!.cleanVideo!.mockRejectedValue(Object.assign(Error("This video’s location couldn’t be removed."), { code: "ERR_UNCLEAN_VIDEO" }));
    await expect(preserveFile("local-parent", picked)).rejects.toMatchObject({ code: "unclean_video",
      message: "This video’s location couldn’t be removed, so it wasn’t added. Try again, or choose another video." });
    expect(keepVideo).not.toHaveBeenCalled();
    expect(native.remove).toHaveBeenCalledWith(picked.uri, { idempotent: true });
    await expect(preserveFile("local-parent", { uri: "file:///shared/clip.mp4", mimeType: "video/mp4" })).rejects.toMatchObject({ code: "unclean_video" });
    expect(native.remove).toHaveBeenCalledWith("file:///cache/BabyVideoClean/copy-id-attachment", { idempotent: true });
    expect(native.move).not.toHaveBeenCalled();
  });

  it("passes a locked phone, a full one, or one cut short on with its own code, so it's never called unclean", async () => {
    // As Expo hands them over: coded, so no phone language changes what they mean, with its own debug text for a message.
    const native = (code: string, name: string) => Object.assign(Error("FunctionCallException: Calling the 'cleanVideo' function has failed (at ExpoModulesCore/ConcurrentFunctionDefinition.swift:88)\n"
      + `→ Caused by: ${name}: Some description. (at HafaBabyVideo/HafaBabyVideoModule.swift:85)`), { code });
    const said: Error[] = [];
    for (const error of [native("ERR_FILE_NOT_READABLE", "VideoLocked"), native("ERR_VIDEO_DISK_FULL", "VideoDiskFull"), native("ERR_VIDEO_INTERRUPTED", "VideoInterrupted"), native("ERR_SOMETHING", "Else")]) {
      video.module!.cleanVideo!.mockRejectedValueOnce(error);
      const told = await preserveFile("local-parent", picked).then(() => { throw Error("kept"); }, (failure: Error) => failure);
      expect(told).toMatchObject({ code: error.code, cause: error });
      said.push(told);
    }
    expect(said.map(messageFor)).toEqual(["Your phone is locked, so this video couldn’t be read. Unlock it and try again.",
      "Your phone is almost out of space. Free up some room, then add the video again.", "Preparing this video was interrupted. Try again.",
      "This video couldn’t be prepared, so it wasn’t added. Try again, or choose another video."]);
    // A locked phone's waits quietly for it to be unlocked; a full one says what happened.
    expect(said.map(error => lockedStorage(error))).toEqual([true, false, false, false]);
    expect(keepVideo).not.toHaveBeenCalled();
  });

  it("checks 25 MB again once it's taken out, since a copy can grow", async () => {
    video.module!.cleanVideo!.mockImplementationOnce(async () => { native.size = 25 * 1024 * 1024 + 1; return 1; });
    await expect(preserveFile("local-parent", { uri: "file:///shared/clip.mp4", mimeType: "video/mp4" })).rejects.toMatchObject({ code: "file_too_large" });
    expect(native.remove).toHaveBeenCalledWith("file:///cache/BabyVideoClean/copy-id-attachment", { idempotent: true });
  });

  it("refuses WebM, whose location the phone can't take out, and keeps videos as before on a build that can't", async () => {
    await expect(preserveFile("local-parent", { uri: "file:///shared/clip.webm", mimeType: "video/webm" })).rejects.toMatchObject({ code: "unsupported_file" });
    video.module = { keepVideo };
    const kept = await preserveFile("local-parent", picked);
    expect(kept).toMatchObject({ size: 3, uri: "file:///app/BabyQueuedVideos/owner/copy-id-Juniper.mov" });
    await expect(preserveFile("local-parent", { uri: "file:///shared/clip.webm", mimeType: "video/webm" })).resolves.toMatchObject({ mime_type: "video/webm" });
  });
});

describe("clearing what's retired", () => {
  beforeEach(() => { native.remove.mockReset().mockResolvedValue(undefined); native.list.mockReset(); });
  const removed = () => new Set(native.remove.mock.calls.map(([uri]) => uri));
  afterEach(() => { dictation.present = true; dictation.indexClear.mockReset().mockResolvedValue(undefined); native.wipeAudio.mockClear(); });
  it("takes the whole directory when nothing is staying, and of the voice recordings only this account's", async () => {
    dictation.indexList.mockClear();
    await clearFiles("owner");
    // Signed out or erased: a smaller photo, or a video being cleaned, made but never kept goes too. Every voice recording on the phone went first,
    // at sign-out's or erase's own start, while this was surely her account (lib/context.tsx). This cleanup can come
    // later, once someone else may be signed in and recording (CodeRabbit c): it forgets only this account's.
    expect(removed()).toEqual(new Set(["file:///cache/ImageManipulator", "file:///cache/BabyVideoClean/", directory("owner")]));
    expect(native.wipeAudio).not.toHaveBeenCalled();
    expect(dictation.indexClear).not.toHaveBeenCalled();
    expect(dictation.indexList).toHaveBeenCalled();
    native.remove.mockClear(); native.wipeAudio.mockClear(); dictation.indexClear.mockClear();
    // Only what's retired goes while she stays signed in, so a photo she's adding now isn't taken.
    await clearFiles("owner", () => new Set());
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(directory("owner"), { idempotent: true });
    expect(native.wipeAudio).not.toHaveBeenCalled();
    expect(dictation.indexClear).not.toHaveBeenCalled();
  });
  it("takes every voice recording on a binary without the module, from here", async () => {
    // An older binary given this JavaScript over the air: nothing native to ask, so both folders go by path.
    dictation.present = false;
    await wipeDictation();
    expect(removed()).toEqual(new Set(["file:///cache/dictation/", "file:///cache/HafaBabyDictation/"]));
    expect(native.wipeAudio).not.toHaveBeenCalled();
  });
  it("takes every voice recording on a locked phone, reading nothing", async () => {
    // The index can't be cleared while the phone is locked: the module's wipe still takes its folder, index and all,
    // and the rest of sign-out goes on.
    dictation.indexClear.mockRejectedValue(Object.assign(new Error("locked"), { code: "unavailable" }));
    native.list.mockClear();
    await wipeDictation();
    expect(native.wipeAudio).toHaveBeenCalledOnce();
    expect(removed()).toEqual(new Set(["file:///cache/dictation/"]));
    expect(native.list).not.toHaveBeenCalled();
  });
  it("keeps exactly what pending work still needs", async () => {
    native.list.mockResolvedValue(["family.jpg", "personal.jpg"]);
    await clearFiles("owner", () => new Set([directory("owner") + "family.jpg"]));
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(directory("owner") + "personal.jpg", { idempotent: true });
  });
  it("decides what's staying on its own turn, not when it was asked", async () => {
    native.list.mockResolvedValue(["late.jpg"]);
    native.copy.mockReset().mockResolvedValue(undefined);
    let finish = () => undefined as void;
    native.copy.mockImplementationOnce(() => new Promise<void>((done) => { finish = done; }));
    const staying = new Set<string>();
    const copying = preserveFile("owner", { uri: "file:///picked.jpg", name: "a.jpg", mimeType: "image/jpeg" });
    await vi.waitFor(() => expect(native.copy).toHaveBeenCalled());
    const clearing = clearFiles("owner", () => staying);
    staying.add(directory("owner") + "late.jpg");
    finish();
    await copying; await clearing;
    expect(native.remove).not.toHaveBeenCalledWith(directory("owner") + "late.jpg", { idempotent: true });
  });
  it("doesn't take a file made a moment ago that's still on its way into a draft, but only spares it once", async () => {
    native.copy.mockReset().mockResolvedValue(undefined);
    const made = await preserveFile("owner", { uri: "file:///picked.jpg", name: "b.jpg", mimeType: "image/jpeg" });
    native.list.mockResolvedValue([made.uri.slice(directory("owner").length), "old.jpg"]);
    await clearFiles("owner", () => new Set(["file:///elsewhere.jpg"]));
    expect(native.remove).toHaveBeenCalledExactlyOnceWith(directory("owner") + "old.jpg", { idempotent: true });
    native.remove.mockClear();
    await clearFiles("owner", () => new Set(["file:///elsewhere.jpg"]));
    expect(native.remove).toHaveBeenCalledWith(made.uri, { idempotent: true });
  });
});

describe("opening a family file", () => {
  it.each(["image/jpeg", "video/mp4", "audio/mpeg"])("never downloads recovered %s into a shareable file", async (mime_type) => {
    native.download.mockClear();
    native.share.mockClear();
    const api = { lease: () => 1, attachment: async () => ({ private_recovery: true, mime_type }) } as unknown as BabyApi;
    await expect(openAttachment(api, "private", async () => "token", "owner", () => true)).rejects.toThrow("Journal");
    expect(native.download).not.toHaveBeenCalled();
    expect(native.share).not.toHaveBeenCalled();
  });

  it("opens a recovered PDF in the existing system document sheet", async () => {
    native.download.mockReset().mockResolvedValue({ status: 200 });
    native.share.mockReset().mockResolvedValue(undefined);
    native.remove.mockReset().mockResolvedValue(undefined);
    const api = { lease: () => 1, assertLease: () => undefined,
      attachment: async () => ({ mime_type: "application/pdf", private_recovery: true }),
      attachmentUrl: () => "https://api.test/paper", fileHeaders: () => ({}) } as unknown as BabyApi;
    await openAttachment(api, "paper", async () => "token", "owner", () => true);
    expect(native.share).toHaveBeenCalledWith(expect.any(String), { mimeType: "application/pdf" });
  });

  it("asks at this phone's client level, or the API can't find it", async () => {
    native.download.mockReset().mockResolvedValue({ status: 200 });
    native.share.mockReset().mockResolvedValue(undefined);
    native.remove.mockReset().mockResolvedValue(undefined);
    const api = { lease: () => 1, assertLease: () => undefined, attachment: async () => ({ mime_type: "image/jpeg" }), attachmentUrl: (id: string) => "https://api.test/" + id, fileHeaders: () => ({ "X-Baby-Client": "3" }) } as unknown as BabyApi;
    await openAttachment(api, "photo", async () => "token", "owner", () => true);
    expect(native.download.mock.calls[0][2].headers).toEqual({ Authorization: "Bearer token", "X-Baby-Client": "3" });
  });
});

describe("nothing here can relaunch the app", () => {
  it("opening an attachment downloads in the foreground, since a background session can wake a closed app", async () => {
    native.download.mockClear();
    const api = { lease: () => 1, assertLease() {}, attachment: async () => ({ mime_type: "image/jpeg" }), attachmentUrl: () => "https://example.test/a", fileHeaders: () => ({ "X-Baby-Client": "2" }) } as never;
    await openAttachment(api, "photo", async () => "token", "owner", () => true).catch(() => undefined);
    expect(native.download).toHaveBeenCalledOnce();
    expect(native.download.mock.calls[0][2]).toMatchObject({ sessionType: 1 });
    expect(native.download.mock.calls[0][2].headers.Authorization).toBe("Bearer token");
  });
  it("every transfer the app starts through expo-file-system names its session", () => {
    const transfer = /\b(downloadAsync|uploadAsync|createDownloadResumable|createUploadTask|downloadFileAsync)\(/;
    const root = new URL("../", import.meta.url).pathname, found: string[] = [];
    const walk = (folder: string) => {
      for (const entry of readdirSync(root + folder, { withFileTypes: true })) {
        const path = `${folder}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && transfer.test(readFileSync(root + path, "utf8"))) found.push(path);
      }
    };
    ["app", "components", "lib"].forEach(walk);
    // Dictation uploads through its own module's URLSession (modules/hafa-baby-dictation), not expo-file-system.
    expect(found).toEqual(["lib/files.ts"]);
    expect(readFileSync(root + "lib/files.ts", "utf8").match(/sessionType: FileSystem\.FileSystemSessionType\.FOREGROUND/g)).toHaveLength(1);
  });
});

it("deletes a freshly picked photo when its held draft retires on a generation change", async () => {
  native.copy.mockResolvedValue(undefined);native.remove.mockClear();
  const file = await preserveFile("owner", { uri: "file:///picker/photo.jpg", name: "photo.jpg", mimeType: "image/jpeg" });
  await clearFiles("owner", () => new Set(), () => new Set([file.uri]));
  expect(native.remove).toHaveBeenCalledWith(directory("owner"), { idempotent: true });
});

describe("a photo made the size it's sent", () => {
  beforeEach(() => { drawing.resize.mockClear(); drawing.save.mockClear(); drawing.released = []; drawing.fail = false; });
  it("brings a big library or camera photo's longest side to 2000 px, as a high-quality JPEG with nothing from the camera", async () => {
    const heic = { uri: "file:///picker/IMG_1.heic", width: 4032, height: 3024, fileName: "IMG_1.heic", mimeType: "image/heic", fileSize: 2_700_000, assetId: "LIB/1" };
    expect(await sendablePhoto(heic)).toEqual({ uri: "file:///cache/ImageManipulator/made.jpg", width: 2000, height: 1500, fileName: "IMG_1.jpg",
      mimeType: "image/jpeg", fileSize: undefined, assetId: "LIB/1", temporary: true });
    expect(drawing.save).toHaveBeenCalledWith({ format: "jpeg", compress: 0.9 });
    // A portrait photo is held to its height, as it shows.
    await sendablePhoto({ uri: "file:///camera/shot.jpg", width: 3024, height: 4032, mimeType: "image/jpeg" });
    expect(drawing.resize.mock.calls).toEqual([["file:///picker/IMG_1.heic", { width: 2000 }], ["file:///camera/shot.jpg", { height: 2000 }]]);
    // Its pixels are let go each time.
    expect(drawing.released.sort()).toEqual(["context", "context", "image", "image"]);
  });
  it("leaves a photo that's small enough, a screenshot or GIF, or one it can't read as it was", async () => {
    const small = { uri: "file:///picker/small.jpg", width: 2000, height: 1333, mimeType: "image/jpeg" },
      screenshot = { uri: "file:///picker/shot.png", width: 1179, height: 2556, mimeType: "image/png" },
      gif = { uri: "file:///picker/moving.gif", width: 3000, height: 3000, fileName: "moving.gif" },
      unknown = { uri: "file:///picker/what.jpg", mimeType: "image/jpeg" };
    for (const photo of [small, screenshot, gif, unknown]) expect(await sendablePhoto(photo)).toBe(photo);
    expect(drawing.resize).not.toHaveBeenCalled();
    drawing.fail = true;
    const unreadable = { uri: "file:///picker/broken.heic", width: 4032, height: 3024, mimeType: "image/heic" };
    expect(await sendablePhoto(unreadable)).toBe(unreadable);
    expect(drawing.released).toEqual(["context"]);
  });
  it("moves the smaller copy in rather than copying it, so no second copy is left behind", async () => {
    native.copy.mockClear(); native.move.mockClear().mockResolvedValue(undefined);
    const kept = await preserveFile("owner", { uri: "file:///cache/ImageManipulator/made.jpg", name: "IMG_1.jpg", mimeType: "image/jpeg", temporary: true });
    expect(native.move).toHaveBeenCalledWith({ from: "file:///cache/ImageManipulator/made.jpg", to: kept.uri });
    expect(native.copy).not.toHaveBeenCalled();
  });
  it("deletes the smaller copy when it can't be kept, and never a photo the picker gave", async () => {
    native.remove.mockReset().mockResolvedValue(undefined);
    native.move.mockReset().mockRejectedValueOnce(Error("Disk full"));
    await expect(preserveFile("owner", { uri: "file:///cache/ImageManipulator/made.jpg", name: "IMG_1.jpg", mimeType: "image/jpeg", temporary: true })).rejects.toThrow("Disk full");
    expect(native.remove).toHaveBeenCalledWith("file:///cache/ImageManipulator/made.jpg", { idempotent: true });
    // Refused before it's moved, it goes too.
    native.remove.mockClear();
    await expect(preserveFile("owner", { uri: "file:///cache/ImageManipulator/made.txt", name: "made.txt", mimeType: "text/plain", temporary: true })).rejects.toThrow("Choose an image");
    expect(native.remove).toHaveBeenCalledExactlyOnceWith("file:///cache/ImageManipulator/made.txt", { idempotent: true });
    native.remove.mockClear();
    native.copy.mockReset().mockRejectedValueOnce(Error("Disk full"));
    await expect(preserveFile("owner", { uri: "file:///picker/IMG_1.jpg", name: "IMG_1.jpg", mimeType: "image/jpeg" })).rejects.toThrow("Disk full");
    expect(native.remove).not.toHaveBeenCalledWith("file:///picker/IMG_1.jpg", expect.anything());
  });
  it("lets go a smaller copy that isn't kept, and leaves anything else", async () => {
    native.remove.mockReset().mockResolvedValue(undefined);
    await dropTemporary({ uri: "file:///picker/IMG_1.jpg" });
    expect(native.remove).not.toHaveBeenCalled();
    await dropTemporary({ uri: "file:///cache/ImageManipulator/made.jpg", temporary: true });
    expect(native.remove).toHaveBeenCalledExactlyOnceWith("file:///cache/ImageManipulator/made.jpg", { idempotent: true });
  });
});

describe("telling the same photo picked twice (#1030)", () => {
  it("is the SHA-256 of the file's bytes, and none when it can't be read", async () => {
    // "ABC"
    expect(await fileDigest("file:///picked.jpg")).toBe("b5d4045c3f466fa91fe2cc6abe79232a1a57cdf104f7a26e716e0a1e2789df78");
    native.bytes.mockRejectedValueOnce(Error("gone"));
    expect(await fileDigest("file:///gone.jpg")).toBeNull();
  });
  it("never reads a file too big to keep just to hash it", async () => {
    native.bytes.mockClear();
    const size = native.size;
    native.size = 26 * 1024 * 1024;
    // Put back even when an expectation fails, so the next test reads a normal-sized file.
    try {
      expect(await fileDigest("file:///huge.jpg")).toBeNull();
      expect(native.bytes).not.toHaveBeenCalled();
    } finally { native.size = size; }
  });
});
