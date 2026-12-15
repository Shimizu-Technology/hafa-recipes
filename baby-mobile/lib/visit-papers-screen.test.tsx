import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type DeviceState, type Mutation } from "./models";

const mock = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), alert: vi.fn(), ids: 0, camera: vi.fn(), library: vi.fn(), documents: vi.fn(), permission: vi.fn(), removeLocal: vi.fn(async () => undefined),
  sendable: vi.fn(async <T,>(photo: T): Promise<T> => photo), drop: vi.fn(async (_: { uri: string; temporary?: boolean }) => undefined),
  preserve: vi.fn(async (_: string, f: { uri: string; name: string; mimeType: string; size?: number }) => ({ id: `local-${f.name}`, uri: f.uri, name: f.name, mime_type: f.mimeType, size: f.size })) }));
vi.mock("react-native", () => ({ View: "View", Alert: { alert: mock.alert } }));
vi.mock("expo-image", () => ({ Image: "ExpoImage" }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++mock.ids}` }));
vi.mock("expo-image-picker", () => ({ requestCameraPermissionsAsync: mock.permission, launchCameraAsync: mock.camera, launchImageLibraryAsync: mock.library }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: mock.documents }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/files", () => ({ removeLocal: mock.removeLocal, sendablePhoto: mock.sendable, dropTemporary: mock.drop, preserveFile: mock.preserve }));
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("../components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("../components/photo-viewer", () => ({ PhotoViewer: "PhotoViewer" }));
vi.mock("../components/ui", () => ({ PressTarget: "PressTarget", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy", Notice: "Notice", tap: vi.fn(), useToast: () => mock.toast }));
import { useVisitPapers, VisitPapers } from "../components/visit-papers";
import { newBirthRecord } from "./birth";

let renderer: ReactTestRenderer | undefined;
const boot = { generation: 1, active: true, personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 7 }] };
const visit = (ids: string[] = []) => ({ ...optimisticRecord({ id: "visit", kind: "event", title: "2 month checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment", timezone: "Pacific/Guam", attachment_ids: ids } }), space_id: "fam", revision: 2 });
function setup(ids: string[] = []) {
  const account: any = { owner: "owner", get records() { return account.state.records; }, state: { ...emptyState(), bootstrap: boot, records: [visit(ids)] } as unknown as DeviceState,
    current: () => true, latest: () => account.state, sync: vi.fn(async () => undefined),
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (m: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, m] }; }) };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const button = (title: string) => all("Button").find((n) => n.props.title === title)!;
async function mount(ids: string[] = []) { const b = setup(ids); await act(async () => { renderer = create(<VisitPapers event={visit(ids)} />); }); return b; }
async function choose(title: string) {
  await act(async () => { button("Add a paper or photo").props.onPress(); });
  expect(all("ActionSheet")[0].props.visible).toBe(true);
  await act(async () => { await all("ActionSheet")[0].props.actions.find((a: { title: string }) => a.title === title).onPress(); });
}
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.ids = 0; mock.permission.mockResolvedValue({ granted: true }); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("says Saved when it's online, and only offline that it will sync", async () => {
  mock.camera.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "summary.jpg", mimeType: "image/jpeg" }] });
  setup().online = true;
  await act(async () => { renderer = create(<VisitPapers event={visit()} />); });
  await choose("Take a photo");
  expect(mock.toast).toHaveBeenCalledWith("Saved.");
});
it("says Saved when the connection came back while the picker was open", async () => {
  let shoot!: (value: unknown) => void;
  mock.camera.mockImplementation(() => new Promise((done) => { shoot = done; }));
  const b = setup(); b.online = false;
  await act(async () => { renderer = create(<VisitPapers event={visit()} />); });
  await act(async () => { button("Add a paper or photo").props.onPress(); });
  let picking!: Promise<void>;
  await act(async () => { picking = all("ActionSheet")[0].props.actions.find((a: { title: string }) => a.title === "Take a photo").onPress(); });
  b.online = true;
  await act(async () => renderer!.update(<VisitPapers event={visit()} />));
  await act(async () => { shoot({ canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "summary.jpg", mimeType: "image/jpeg" }] }); await picking; });
  expect(mock.toast).toHaveBeenCalledWith("Saved.");
});
it("adds a photo of a paper in two taps, onto the visit in its family space, and says both parents see it", async () => {
  mock.camera.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "summary.jpg", mimeType: "image/jpeg" }] });
  const b = await mount(["earlier"]);
  expect(all("Copy").map((n) => n.props.children)).toContain("After-visit summaries, handouts and the vaccine card. Both parents see them.");
  await choose("Take a photo");
  expect(b.state.outbox).toHaveLength(1);
  expect(b.state.outbox[0]).toMatchObject({ type: "save", space_id: "fam", generation: 7, record: { id: "visit", revision: 2, data: { attachment_ids: ["earlier"] } }, files: [{ id: "local-summary.jpg", mime_type: "image/jpeg" }] });
  expect(mock.toast).toHaveBeenCalledWith("Added to this visit. It will sync when a connection is available.");
  // The add button stays where it was; the saved paper and then the new one are below it.
  await act(async () => { renderer!.update(<VisitPapers event={visit(["earlier"])} />); });
  expect(all("PrivateAttachment").map((n) => n.props.id)).toEqual(["earlier"]);
  expect(all("Copy").map((n) => n.props.children)).toContain("Saved on this phone. Waiting to sync.");
});
it("adds a PDF from the clinic as a file, and nothing when she cancels", async () => {
  mock.documents.mockResolvedValueOnce({ canceled: true });
  const b = await mount();
  await choose("Choose a file");
  expect(b.state.outbox).toHaveLength(0);
  mock.documents.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///avs.pdf", name: "avs.pdf", mimeType: "application/pdf" }] });
  await choose("Choose a file");
  expect(mock.documents).toHaveBeenLastCalledWith(expect.objectContaining({ type: ["image/*", "application/pdf"] }));
  expect(b.state.outbox[0].files[0]).toMatchObject({ name: "avs.pdf", mime_type: "application/pdf" });
});
it("says so when the camera is off, and saves nothing", async () => {
  mock.permission.mockResolvedValue({ granted: false });
  const b = await mount();
  await choose("Take a photo");
  expect(b.state.outbox).toHaveLength(0);
  expect(all("Notice")[0].props.children).toContain("Camera access is off");
});
it("removes a saved paper only after she confirms", async () => {
  const b = await mount(["one", "two"]);
  await act(async () => { all("Button").filter((n) => n.props.title === "Remove from this visit")[1].props.onPress(); });
  expect(mock.alert).toHaveBeenCalledWith("Remove from this visit?", "Both parents will stop seeing it here.", expect.any(Array));
  expect(b.state.outbox).toHaveLength(0);
  await act(async () => { await mock.alert.mock.calls[0][2][1].onPress(); });
  expect(b.state.outbox[0]).toMatchObject({ record: { data: { attachment_ids: ["one"] } } });
});

it("refuses a PDF over 2 MB or a photo over 8 MB with a plain message, keeping nothing", async () => {
  mock.documents.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///avs.pdf", name: "avs.pdf", mimeType: "application/pdf", size: 3 * 1024 * 1024 }] });
  const b = await mount();
  await choose("Choose a file");
  expect(b.state.outbox).toHaveLength(0);
  expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///avs.pdf");
  expect(all("Notice")[0].props.children).toBe("This PDF is over 2 MB, too big to save. Take a photo of the paper instead.");
  // The message sits under the add button, so the button never moves.
  const order = renderer!.root.findAll((n) => ["Button", "Notice"].includes(String(n.type))).map((n) => String(n.type));
  expect(order.slice(0, 2)).toEqual(["Button", "Notice"]);
  mock.library.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///big.jpg", fileName: "big.jpg", mimeType: "image/jpeg", fileSize: 9 * 1024 * 1024 }] });
  await choose("Choose from photos");
  expect(b.state.outbox).toHaveLength(0);
  expect(all("Notice")[0].props.children).toBe("This photo is over 8 MB, too big to save. Choose a smaller photo, or take a new one.");
});
it("shows why a waiting paper was refused, takes it off without a second question, and then adds again", async () => {
  const b = await mount();
  const refused = { id: "m1", generation: 7, space_id: "fam", type: "save", record: visit(), error: "Choose a PDF up to 2 MiB",
    files: [{ id: "big", uri: "file:///big.pdf", name: "big.pdf", mime_type: "application/pdf" }] } as Mutation;
  b.state = { ...b.state, outbox: [refused] };
  await act(async () => { renderer!.update(<VisitPapers event={visit()} />); });
  expect(all("Notice").map((n) => n.props.children)).toContain("Couldn’t save this paper. Choose a PDF up to 2 MiB");
  // Adding while it's stuck says what to do instead of queueing behind it.
  mock.camera.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "summary.jpg", mimeType: "image/jpeg" }] });
  await choose("Take a photo");
  expect(b.state.outbox).toHaveLength(1);
  expect(all("Notice").map((n) => n.props.children)).toContain("A paper on this visit couldn’t be saved. Remove it first, then add this one.");
  await act(async () => { await button("Remove from this visit").props.onPress(); });
  expect(mock.alert).not.toHaveBeenCalled();
  expect(b.state.outbox[0]).toMatchObject({ id: "m1", files: [], error: undefined });
  expect(b.sync).toHaveBeenCalled();
  await choose("Take a photo");
  expect(b.state.outbox[1].files.map((f: { id: string }) => f.id)).toEqual(["local-summary.jpg"]);
});

it("builds the new paper's save on the visit as it is when the picker returns, not as it was when it opened", async () => {
  const b = await mount();
  // While the camera is open, the first paper's save lands: the visit is at revision 3 with it, and nothing is queued.
  mock.camera.mockImplementationOnce(async () => {
    b.state = { ...b.state, outbox: [], records: [{ ...visit(["first"]), revision: 3 }] };
    return { canceled: false, assets: [{ uri: "file:///two.jpg", fileName: "two.jpg", mimeType: "image/jpeg" }] };
  });
  await choose("Take a photo");
  expect(b.state.outbox).toHaveLength(1);
  expect(b.state.outbox[0]).toMatchObject({ record: { revision: 3, data: { attachment_ids: ["first"] } }, files: [{ id: "local-two.jpg" }] });
});
it("a waiting paper taken off before it fails leaves no earlier save holding it, so adding is never blocked by a hidden paper", async () => {
  const b = await mount();
  const pending = { id: "m1", generation: 7, space_id: "fam", type: "save", record: visit(), files: [{ id: "bad", uri: "file:///bad.pdf", name: "bad.pdf", mime_type: "application/pdf" }] } as Mutation;
  b.state = { ...b.state, outbox: [pending] };
  await act(async () => { renderer!.update(<VisitPapers event={visit()} />); });
  await act(async () => { button("Remove from this visit").props.onPress(); });
  expect(mock.alert).toHaveBeenCalledWith("Remove from this visit?", "Both parents will stop seeing it here.", expect.any(Array));
  await act(async () => { await mock.alert.mock.calls[0][2][1].onPress(); });
  // No second save: the queued one no longer carries it, so it can't fail later out of sight.
  expect(b.state.outbox).toEqual([expect.objectContaining({ id: "m1", files: [] })]);
});
it("shows nothing to a caregiver, even on an appointment", async () => {
  setup();
  mock.baby.state = { ...mock.baby.state, bootstrap: { ...boot, spaces: [boot.spaces[0], { ...boot.spaces[1], role: "caregiver" }] } };
  await act(async () => { renderer = create(<VisitPapers event={visit(["one"])} />); });
  expect(renderer!.toJSON()).toBeNull();
});

describe("a paper that doesn't go on the visit (#995)", () => {
  const photo = { canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "summary.jpg", mimeType: "image/jpeg" }] };
  it("isn't added to a visit deleted while the picker was open, and its copy is removed", async () => {
    const b = await mount();
    mock.camera.mockImplementationOnce(async () => { b.state = { ...b.state, records: [] }; return photo; });
    await choose("Take a photo");
    expect(b.state.outbox).toHaveLength(0);
    expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///shot.jpg");
    expect(all("Notice")[0].props.children).toBe("This visit can’t be changed from this account right now.");
  });
  it("isn't added once she's a caregiver in the visit's family", async () => {
    const b = await mount();
    mock.camera.mockImplementationOnce(async () => { b.state = { ...b.state, bootstrap: { ...boot, spaces: [boot.spaces[0], { ...boot.spaces[1], role: "caregiver" }] } }; return photo; });
    await choose("Take a photo");
    expect(b.state.outbox).toHaveLength(0);
    expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///shot.jpg");
  });
  it("leaves no copy when the visit is full, or the save can't be written", async () => {
    const b = await mount(Array.from({ length: 20 }, (_, i) => `p${i}`));
    mock.camera.mockResolvedValue(photo);
    await choose("Take a photo");
    expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///shot.jpg");
    expect(all("Notice")[0].props.children).toContain("A visit holds up to 20 papers and photos");
    mock.removeLocal.mockClear();
    b.state = { ...b.state, records: [visit()] };
    b.commit.mockRejectedValueOnce(Error("Disk full"));
    await choose("Take a photo");
    expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///shot.jpg");
    expect(all("Notice")[0].props.children).toBe("Disk full");
  });
});
it("lets go the smaller copy of a photo that couldn't be kept", async () => {
  await mount();
  mock.library.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///picked.heic", fileName: "IMG_1.heic", mimeType: "image/heic", width: 4032, height: 3024 }] });
  mock.sendable.mockImplementationOnce(async (photo: any) => ({ ...photo, uri: "file:///cache/ImageManipulator/made.jpg", mimeType: "image/jpeg", temporary: true }));
  mock.preserve.mockRejectedValueOnce(Error("Disk full"));
  await choose("Choose from photos");
  expect(mock.drop).toHaveBeenCalledWith(expect.objectContaining({ uri: "file:///cache/ImageManipulator/made.jpg", temporary: true }));
  expect(all("Notice")[0].props.children).toBe("Disk full");
});
it("takes off a paper that finished saving while Remove was being confirmed (#995)", async () => {
  const b = await mount();
  b.state = { ...b.state, outbox: [{ id: "m1", generation: 7, space_id: "fam", type: "save", record: visit(), files: [{ id: "a", uri: "file:///a.jpg", name: "a.jpg", mime_type: "image/jpeg" }] } as Mutation] };
  await act(async () => { renderer!.update(<VisitPapers event={visit()} />); });
  await act(async () => { button("Remove from this visit").props.onPress(); });
  // It saves while the question is open.
  b.state = { ...b.state, outbox: [], fileUploads: { a: "server-a" }, records: [{ ...visit(["server-a"]), revision: 3 }] };
  await act(async () => { await mock.alert.mock.calls[0][2][1].onPress(); });
  expect(b.state.outbox).toEqual([expect.objectContaining({ record: expect.objectContaining({ revision: 3, data: expect.objectContaining({ attachment_ids: [] }) }) })]);
  expect(mock.toast).toHaveBeenCalledWith("Removed from this visit.");
});
it("on an event that's no longer an appointment, shows its papers to take off, with no way to add more (#995)", async () => {
  const b = setup(["one"]);
  await act(async () => { renderer = create(<VisitPapers event={visit(["one"])} adding={false} />); });
  expect(all("PrivateAttachment").map((n) => n.props.id)).toEqual(["one"]);
  expect(button("Add a paper or photo")).toBeUndefined();
  await act(async () => { button("Remove from this visit").props.onPress(); });
  await act(async () => { await mock.alert.mock.calls[0][2][1].onPress(); });
  expect(b.state.outbox[0]).toMatchObject({ record: { data: { attachment_ids: [] } } });
  // With none, nothing shows.
  await act(async () => { renderer!.update(<VisitPapers event={visit()} adding={false} />); });
  expect(renderer!.toJSON()).toBeNull();
});
describe("on the baby's birth record (#986)", () => {
  const born = { id: "mia", name: "Mia", birth_date: "2026-12-08", revision: 2, space_id: "fam" };
  const record = () => newBirthRecord({ id: "mia", name: "Mia", birth_date: "2026-12-08", revision: 2, space_id: "fam" }, "birth", "Pacific/Guam");
  async function mountBirth() {
    const b = setup();
    b.state = { ...b.state, records: [], bootstrap: { ...boot, children: [born] } as any };
    await act(async () => { renderer = create(<VisitPapers event={record()} on="birth" />); });
    return b;
  }
  it("makes the birth record with the first paper, in the baby's family space, and says where it went", async () => {
    mock.camera.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "discharge.jpg", mimeType: "image/jpeg" }] });
    const b = await mountBirth();
    expect(all("Copy").map((n) => n.props.children)).toContain("Discharge papers, the birth certificate worksheet and test results. Both parents see them.");
    await choose("Take a photo");
    expect(b.state.outbox[0]).toMatchObject({ type: "save", space_id: "fam", generation: 7, files: [{ id: "local-discharge.jpg" }],
      record: { id: "birth", kind: "event", revision: 0, child_id: "mia", occurred_at: "2026-12-07T14:00:00.000Z",
        data: { birth_record: true, all_day: true, timezone: "Pacific/Guam", attachment_ids: [] } } });
    expect(mock.toast).toHaveBeenCalledWith("Added to the birth record. It will sync when a connection is available.");
    // A second paper before any signal goes on the same record, carrying the first.
    mock.camera.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///two.jpg", fileName: "apgar.jpg", mimeType: "image/jpeg" }] });
    await choose("Take a photo");
    expect(b.state.outbox[1]).toMatchObject({ record: { id: "birth", revision: 0 } });
    expect(b.state.outbox[1].files.map((f: { id: string }) => f.id)).toEqual(["local-discharge.jpg", "local-apgar.jpg"]);
  });
  it("drops a picked photo if the empty birth lookup became disputed", async () => {
    const b = await mountBirth();
    mock.camera.mockImplementationOnce(async () => {
      b.state = { ...b.state, birthLookupPending: ["mia"] };
      return { canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "mine.jpg", mimeType: "image/jpeg" }] };
    });
    await choose("Take a photo");
    expect(b.state.outbox).toHaveLength(0);
    expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///shot.jpg");
  });
  it("the first paper goes on a birth record that arrived while the picker was open, never a second one", async () => {
    const b = await mountBirth();
    const theirs = { ...record(), id: "theirs", revision: 3, created_at: "2026-12-08T01:00:00.000Z", data: { ...record().data, attachment_ids: ["their-paper"] } };
    mock.camera.mockImplementationOnce(async () => {
      b.state = { ...b.state, records: [theirs], birthLookupPending: ["mia"] };
      return { canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "mine.jpg", mimeType: "image/jpeg" }] };
    });
    await choose("Take a photo");
    expect(b.state.outbox).toHaveLength(1);
    expect(b.state.outbox[0]).toMatchObject({ record: { id: "theirs", revision: 3, data: { attachment_ids: ["their-paper"] } }, files: [{ id: "local-mine.jpg" }] });
  });
  it("the first paper's record is on the birth date as it is when the picker returns (CodeRabbit on #1000)", async () => {
    const b = await mountBirth();
    mock.camera.mockImplementationOnce(async () => {
      b.state = { ...b.state, bootstrap: { ...boot, children: [{ ...born, birth_date: "2026-12-09" }], profile: { timezone: "Pacific/Guam" } } as any };
      return { canceled: false, assets: [{ uri: "file:///shot.jpg", fileName: "discharge.jpg", mimeType: "image/jpeg" }] };
    });
    await choose("Take a photo");
    expect(b.state.outbox[0].record).toMatchObject({ id: "birth", revision: 0, occurred_at: "2026-12-08T14:00:00.000Z", data: { birth_record: true } });
  });
  it("the first paper isn't added once the baby is no longer born, or no longer hers to change, and its copy is removed", async () => {
    for (const [change, role] of [[{ birth_date: null }, "parent"], [{}, "caregiver"]] as const) {
      const b = await mountBirth();
      mock.camera.mockImplementationOnce(async () => {
        b.state = { ...b.state, bootstrap: { ...boot, children: [{ ...born, ...change }], spaces: boot.spaces.map((one) => one.id === "fam" ? { ...one, role } : one) } as any };
        return { canceled: false, assets: [{ uri: "file:///late.jpg", fileName: "late.jpg", mimeType: "image/jpeg" }] };
      });
      await choose("Take a photo");
      expect(b.state.outbox).toHaveLength(0);
      expect(mock.removeLocal).toHaveBeenCalledWith("owner", "file:///late.jpg");
      // A caregiver's screen no longer shows the papers at all; her own says why.
      if (role === "parent") expect(all("Notice").map((n) => n.props.children)).toContain("The birth record can’t be changed from this account right now.");
      await act(async () => renderer?.unmount());
      mock.removeLocal.mockClear();
    }
  });
  it("refuses a file that's too big before it waits, and a refused one shows why with its Remove", async () => {
    mock.documents.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///big.pdf", name: "big.pdf", mimeType: "application/pdf", size: 3 * 1024 * 1024 }] });
    const b = await mountBirth();
    await choose("Choose a file");
    expect(b.state.outbox).toHaveLength(0);
    expect(all("Notice")[0].props.children).toBe("This PDF is over 2 MB, too big to save. Take a photo of the paper instead.");
    const refused = { id: "m1", generation: 7, space_id: "fam", type: "save", record: record(), error: "Choose a PDF up to 2 MiB",
      files: [{ id: "bad", uri: "file:///bad.pdf", name: "bad.pdf", mime_type: "application/pdf" }] } as Mutation;
    b.state = { ...b.state, outbox: [refused] };
    await act(async () => { renderer!.update(<VisitPapers event={record()} on="birth" />); });
    expect(all("Notice").map((n) => n.props.children)).toContain("Couldn’t save this paper. Choose a PDF up to 2 MiB");
    await act(async () => { await button("Remove from the birth record").props.onPress(); });
    expect(b.state.outbox[0]).toMatchObject({ id: "m1", files: [], error: undefined });
  });
});

describe("Photo of a paper's camera, from the visit's grid (D3a)", () => {
  let papers: ReturnType<typeof useVisitPapers>;
  const Grid = () => { papers = useVisitPapers(visit()); return null; };
  const shoot = async (none: () => void) => { setup(); await act(async () => { renderer = create(<Grid />); }); await act(async () => { papers.add("camera", undefined, none); await new Promise((done) => setTimeout(done, 0)); }); };
  it.each([
    ["she cancels the camera", () => mock.camera.mockResolvedValueOnce({ canceled: true, assets: null }), ""],
    ["the phone has no camera", () => mock.camera.mockRejectedValueOnce(Error("Camera not available on simulator")), ""],
    ["camera access is off", () => mock.permission.mockResolvedValueOnce({ granted: false }), "Camera access is off. You can turn it on in Settings, or choose a photo you already took."],
  ])("offers photos and files when %s", async (_, given, said) => {
    given();
    const none = vi.fn();
    await shoot(none);
    expect(none).toHaveBeenCalledTimes(1);
    expect(papers.error).toBe(said);
  });
  it.each([
    ["the photo is too big", () => mock.camera.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///big.jpg", fileName: "big.jpg", mimeType: "image/jpeg", fileSize: 9 * 1024 * 1024 }] })],
    ["this phone couldn't keep it", async () => {
      mock.camera.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///a.jpg", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 1000 }] });
      vi.mocked((await import("@/lib/files")).preserveFile).mockRejectedValueOnce(Error("Storage is full."));
    }],
  ])("only says why, and offers nothing more, when %s", async (_, given) => {
    await given();
    const none = vi.fn();
    await shoot(none);
    expect(none).not.toHaveBeenCalled();
    expect(papers.error).toBeTruthy();
  });
});
