import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ baby: null as any }));
vi.mock("react-native", () => ({ View: "View", Platform: { OS: "ios" } }));
vi.mock("../components/photo-viewer", () => ({ PhotoViewer: "PhotoViewer" }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("../components/ui", () => ({ Icon: "Icon", PressTarget: "PressTarget", useColors: () => ({ muted: "#999" }) }));
import { knownNotPhoto } from "./concerns";
import { SavedThumb } from "../components/saved-thumb";
import { clearPhotoCaches, fileToken } from "./photo-cache";

const token = `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 }))}.s`;
let renderer: ReactTestRenderer | undefined;
const images = () => renderer!.root.findAll((n) => String(n.type) === "Image").map((n) => n.props);
function account(types: Record<string, string> = { a: "image/webp", b: "image/webp", pdf: "application/pdf" }) {
  mock.baby = { getToken: vi.fn(async () => token),
    api: { attachment: vi.fn(async (id: string) => ({ id, name: id, size: 1, mime_type: types[id] })), attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}) } };
  return mock.baby;
}
async function draw(element: React.ReactElement) {
  await act(async () => { renderer?.unmount(); renderer = create(element); });
}
beforeEach(() => { clearPhotoCaches(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("asks for a file's type once, then shows a photo it has drawn on the first frame, from memory only", async () => {
  const b = account(), onKnown = vi.fn();
  await draw(<SavedThumb id="a" onKnown={onKnown} />);
  expect(images()).toEqual([expect.objectContaining({ cachePolicy: "memory", source: expect.objectContaining({ uri: "https://api/a?size=thumb" }) })]);
  expect(onKnown).toHaveBeenCalledTimes(1);
  // The album again: the picture is there in the very first render, with no read of its type and no wait for a token.
  act(() => { renderer!.unmount(); renderer = create(<SavedThumb id="a" onKnown={onKnown} />); });
  expect(images()).toHaveLength(1);
  await act(async () => undefined);
  expect(b.api.attachment).toHaveBeenCalledTimes(1);
  expect(b.getToken).toHaveBeenCalledTimes(1);
  expect(onKnown).toHaveBeenCalledTimes(1);
  // Many tiles at once share one read each.
  await draw(<><SavedThumb id="b" /><SavedThumb id="b" /></>);
  expect(b.api.attachment.mock.calls.map(([id]: [string]) => id)).toEqual(["a", "b"]);
});

it("never asks for a file's picture once it's known not to be a photo, and shows its mark", async () => {
  account();
  await draw(<SavedThumb id="pdf" />);
  expect(images()).toEqual([]);
  expect(renderer!.root.findAll((n) => String(n.type) === "Icon")).toHaveLength(1);
});

it("lays the whole photo over the small one for a large look, both kept in memory under keys without the token", async () => {
  account();
  await draw(<SavedThumb id="a" sharp />);
  expect(images().map((one) => [one.source.uri, one.cachePolicy])).toEqual([["https://api/a?size=thumb", "memory"], ["https://api/a", "memory"]]);
  expect(images().every((one) => !one.source.cacheKey.includes(token))).toBe(true);
});

it("starts again after sign-out or a switch: nothing drawn from before, and its type is asked for again", async () => {
  const b = account();
  await draw(<SavedThumb id="a" />);
  clearPhotoCaches();
  act(() => { renderer!.unmount(); renderer = create(<SavedThumb id="a" />); });
  expect(images()).toEqual([]);
  await act(async () => undefined);
  expect(b.api.attachment).toHaveBeenCalledTimes(2);
});

it("opens the saved editor photo but leaves a document tile alone", async () => {
  account();
  await act(async () => { renderer = create(<><SavedThumb id="a" previewLabel="Photo 1" /><SavedThumb id="pdf" previewLabel="Photo 2" /></>); });
  const taps = renderer!.root.findAll(node => String(node.type) === "PressTarget");
  expect(taps.map(node => node.props.accessibilityLabel)).toEqual(["View photo full screen, Photo 1"]);
  await act(async () => taps[0].props.onPress());
  expect(renderer!.root.find(node => String(node.type) === "PhotoViewer").props.start).toBe("a");
});

it("uses private Journal previews and drops an enlarged photo when permissions change", async () => {
  const b = account();
  b.state = { bootstrap: { spaces: [{ id: "fam", role: "parent", generation: 1, access_version: 1 }] } };
  const tile = () => <SavedThumb id="a" previewLabel="Recovered" journalOnly />;
  await draw(tile());
  expect(images()[0].source.uri).toBe("https://api/a?size=journal-thumb");
  expect(images()[0].cachePolicy).toBe("none");
  await act(async () => renderer!.root.find(node => String(node.type) === "PressTarget").props.onPress());
  expect(renderer!.root.find(node => String(node.type) === "PhotoViewer").props.photos[0].journalOnly).toBe(true);
  b.state.bootstrap.spaces[0].role = "caregiver";
  b.api.attachment.mockRejectedValueOnce(Error("Unavailable"));
  await act(async () => renderer!.update(tile()));
  expect(images()).toHaveLength(0);
  expect(renderer!.root.findAll(node => String(node.type) === "PhotoViewer")).toHaveLength(0);
});

it("passes over a private PDF before the first Journal image on a cold cache", async () => {
  account();
  function Mixed() {
    const [, learned] = React.useState(0);
    const id = ["pdf", "a"].find(key => !knownNotPhoto(key))!;
    return <SavedThumb id={id} journalOnly previewLabel="Photo" onKnown={() => learned(n => n + 1)} />;
  }
  await draw(<Mixed />);
  expect(images()[0].source.uri).toBe("https://api/a?size=journal-thumb");
  expect(renderer!.root.find(node => String(node.type) === "PressTarget").props.accessibilityLabel).toContain("full screen");
});

it("keeps a verified thumbnail offline and checks the grant again on reconnect", async () => {
  const b = account();
  b.online = true;
  await draw(<SavedThumb id="a" verify />);
  b.online = false;
  b.api.attachment.mockRejectedValueOnce(new Error("offline"));
  await draw(<SavedThumb id="a" verify />);
  expect(images()).toHaveLength(1);
  b.online = true;
  b.api.attachment.mockRejectedValueOnce({ status: 404 });
  await act(async () => renderer!.update(<SavedThumb id="a" verify />));
  expect(images()).toHaveLength(0);
});

it("does not let a delayed success undo a later denial on another thumbnail", async () => {
  const b = account();
  b.online = true;
  await draw(<SavedThumb id="a" verify />);
  let release!: () => void;
  b.api.attachment.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve({ mime_type: "image/webp" });
  })).mockRejectedValueOnce({ status: 404 });
  await draw(<><SavedThumb id="a" verify /><SavedThumb id="a" verify /></>);
  await act(async () => release());
  expect(images()).toHaveLength(0);
  b.online = false;
  b.api.attachment.mockRejectedValueOnce(new Error("offline"));
  await draw(<SavedThumb id="a" verify />);
  expect(images()).toHaveLength(0);
});

it("keeps the drawn image when going offline after expiry, then withdraws it on denial", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const b = account();
    b.online = true;
    b.getToken.mockResolvedValue("opaque");
    await draw(<SavedThumb id="a" verify />);
    expect(images()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 60_000);
    b.online = false;
    await act(async () => renderer!.update(<SavedThumb id="a" verify />));
    expect(images()).toHaveLength(1);
    expect(b.api.attachment).toHaveBeenCalledTimes(1);
    b.online = true;
    b.api.attachment.mockRejectedValueOnce({ status: 403 });
    await act(async () => renderer!.update(<SavedThumb id="a" verify />));
    expect(images()).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

it("ignores an earlier denial after a new audience is authorized", async () => {
  const b = account();
  b.state = { changes: { access: "before" } };
  let deny!: () => void;
  b.api.attachment.mockImplementationOnce(() => new Promise((_, reject) => { deny = () => reject({ status: 404 }); }));
  await draw(<SavedThumb id="a" verify />);
  b.state = { changes: { access: "after" } };
  await act(async () => renderer!.update(<SavedThumb id="a" verify />));
  expect(images()).toHaveLength(1);
  await act(async () => deny());
  expect(images()).toHaveLength(1);
});

it.each([true, false])("rechecks crossed responses before trusting a thumbnail (authorized %s)", async authorized => {
  const b = account();
  let deny!: () => void;
  b.api.attachment.mockImplementationOnce(() => new Promise((_, reject) => { deny = () => reject({ status: 404 }); }));
  await draw(<><SavedThumb id="a" verify /><SavedThumb id="a" verify /></>);
  expect(images()).toHaveLength(1);
  if (!authorized) b.api.attachment.mockRejectedValue({ status: 404 });
  await act(async () => deny());
  expect(b.api.attachment).toHaveBeenCalledTimes(3);
  expect(images()).toHaveLength(authorized ? 2 : 0);
});

it("lets a waiting thumbnail use the viewer retry before the original read returns", async () => {
  const b = account();
  let release!: () => void;
  b.getToken.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve("older"); }));
  await draw(<SavedThumb id="a" verify />);
  expect(images()).toHaveLength(0);
  await act(async () => { await fileToken(b, true); });
  expect(images()).toHaveLength(1);
  await act(async () => release());
  expect(images()[0].source.headers.Authorization).toBe(`Bearer ${token}`);
});

it("honors a reconnect denial even after going offline again", async () => {
  const b = account();
  b.online = true;
  const connect = async (online: boolean) => {
    b.online = online;
    await act(async () => renderer!.update(<SavedThumb id="a" verify />));
  };
  await draw(<SavedThumb id="a" verify />);
  await connect(false);
  let deny!: () => void;
  b.api.attachment.mockImplementationOnce(() => new Promise((_, reject) => { deny = () => reject({ status: 404 }); }));
  await connect(true);
  await connect(false);
  expect(images()).toHaveLength(1);
  await act(async () => deny());
  expect(images()).toHaveLength(0);
  b.api.attachment.mockRejectedValue(new Error("offline"));
  await draw(<SavedThumb id="a" verify />);
  expect(images()).toHaveLength(0);
});

it.each(["denial first", "denial last"])("rechecks from an offline placeholder with two reconnects, %s", async order => {
  const b = account();
  b.online = false;
  b.api.attachment.mockRejectedValue(new Error("offline"));
  await draw(<SavedThumb id="a" verify />);
  const connect = async (online: boolean) => {
    b.online = online;
    await act(async () => renderer!.update(<SavedThumb id="a" verify />));
  };
  let deny!: () => void, approve!: () => void;
  b.api.attachment.mockImplementationOnce(() => new Promise((_, reject) => { deny = () => reject({ status: 404 }); }));
  await connect(true);
  await connect(false);
  const photo = { mime_type: "image/webp" };
  b.api.attachment.mockImplementationOnce(() => new Promise(resolve => { approve = () => resolve(photo); }))
    .mockResolvedValue(photo);
  await connect(true);
  if (order === "denial first") {
    await act(async () => deny());
    await act(async () => approve());
  } else {
    await act(async () => approve());
    expect(images()).toHaveLength(1);
    await act(async () => deny());
  }
  expect(b.api.attachment).toHaveBeenCalledTimes(5);
  expect(images()).toHaveLength(1);
});

it.each([true, false])("starts a new read on reconnect while a shared retry is pending (access now %s)", async authorized => {
  const b = account(), photo = { mime_type: "image/webp" };
  b.online = false;
  b.api.attachment.mockRejectedValue(new Error("offline"));
  const connect = async (online: boolean) => {
    b.online = online;
    await act(async () => renderer!.update(<SavedThumb id="a" verify />));
  };
  await draw(<SavedThumb id="a" verify />);
  let deny!: () => void, settleRetry!: () => void;
  b.api.attachment.mockImplementationOnce(() => new Promise((_, reject) => { deny = () => reject({ status: 404 }); }));
  await connect(true);
  await connect(false);
  b.api.attachment.mockResolvedValueOnce(photo).mockImplementationOnce(() => new Promise((resolve, reject) => {
    settleRetry = () => authorized ? reject({ status: 404 }) : resolve(photo);
  }));
  await connect(true);
  await act(async () => deny());
  expect(images()).toHaveLength(0);
  await connect(false);
  if (authorized) b.api.attachment.mockResolvedValue(photo);
  else b.api.attachment.mockRejectedValue({ status: 404 });
  await connect(true);
  expect(b.api.attachment).toHaveBeenCalledTimes(7);
  expect(images()).toHaveLength(authorized ? 1 : 0);
  await act(async () => settleRetry());
  expect(images()).toHaveLength(authorized ? 1 : 0);
});

it("keeps an approved open preview if the API is unreachable despite connectivity", async () => {
  const b = account();
  b.online = true;
  const tile = () => <SavedThumb id="a" verify previewLabel="Journal" />;
  await draw(tile());
  act(() => renderer!.root.findByType("PressTarget" as any).props.onPress());
  b.online = false;
  await act(async () => renderer!.update(tile()));
  b.online = true;
  b.api.attachment.mockRejectedValueOnce({ status: 0 });
  await act(async () => renderer!.update(tile()));
  expect(images()).toHaveLength(1);
  expect(renderer!.root.findAllByType("PhotoViewer" as any)).toHaveLength(1);
  b.state = { changes: { access: "different" } };
  b.api.attachment.mockRejectedValueOnce({ status: 0 });
  await act(async () => renderer!.update(tile()));
  expect(images()).toHaveLength(0);
  expect(renderer!.root.findAllByType("PhotoViewer" as any)).toHaveLength(0);
});

it("withdraws the replacement preview when another same-audience denial arrives", async () => {
  const b = account();
  const denied: Array<() => void> = [];
  const pending = () => new Promise((_, reject) => denied.push(() => reject({ status: 404 })));
  b.api.attachment.mockImplementationOnce(pending).mockImplementationOnce(pending);
  await draw(<><SavedThumb id="a" verify previewLabel="Journal" /><SavedThumb id="a" verify /></>);
  await act(async () => denied[0]());
  expect(images()).toHaveLength(2);
  act(() => renderer!.root.findByType("PressTarget" as any).props.onPress());
  b.api.attachment.mockRejectedValue({ status: 404 });
  await act(async () => denied[1]());
  expect(images()).toHaveLength(0);
  expect(renderer!.root.findAllByType("PhotoViewer" as any)).toHaveLength(0);
  expect(b.api.attachment.mock.calls.length).toBeLessThanOrEqual(4);
});

it("requires fresh approval after a terminal sign-in failure, even during an outage", async () => {
  const b = account();
  b.online = true;
  const tile = () => <SavedThumb id="a" verify previewLabel="Journal" />;
  await draw(tile());
  expect(images()).toHaveLength(1);
  b.api.attachment.mockRejectedValueOnce({ status: 401 });
  await draw(tile());
  expect(images()).toHaveLength(0);
  b.api.attachment.mockRejectedValueOnce({ status: 0 });
  await draw(tile());
  expect(images()).toHaveLength(0);
  expect(renderer!.root.findAllByType("PressTarget" as any)).toHaveLength(0);
  await draw(tile());
  expect(images()).toHaveLength(1);
});

it.each([401, 403, 404, 410])("bounds staggered %i denials while the shared check is pending", async status => {
  const b = account(), denied: Array<() => void> = [];
  b.online = true;
  b.api.attachment.mockImplementation(() => new Promise((_, reject) => {
    denied.push(() => reject({ status }));
  }));
  await draw(<><SavedThumb id="a" verify /><SavedThumb id="a" verify /></>);
  expect(denied).toHaveLength(2);
  await act(async () => denied[0]());
  // A terminal sign-in failure invalidates the whole account without a retry.
  const requests = status === 401 ? 2 : 3;
  expect(denied).toHaveLength(requests);
  await act(async () => denied[1]());
  if (requests === 3) await act(async () => denied[2]());
  expect(denied).toHaveLength(requests);
  expect(images()).toHaveLength(0);
  b.api.attachment.mockResolvedValue({ mime_type: "image/webp" });
  await draw(<SavedThumb id="a" verify />);
  expect(images()).toHaveLength(1);
});

it("withdraws every verified thumbnail after a terminal account rejection", async () => {
  const b = account();
  const tiles = () => <><SavedThumb id="a" verify /><SavedThumb id="b" verify previewLabel="Journal" /></>;
  b.online = true;
  await draw(tiles());
  expect(images()).toHaveLength(2);
  act(() => renderer!.root.findByType("PressTarget" as any).props.onPress());
  b.online = false;
  await act(async () => renderer!.update(tiles()));
  b.online = true;
  b.api.attachment.mockRejectedValueOnce({ status: 401 }).mockRejectedValue({ status: 0 });
  await act(async () => renderer!.update(tiles()));
  expect(images()).toHaveLength(0);
  expect(renderer!.root.findAllByType("PhotoViewer" as any)).toHaveLength(0);
  await draw(tiles());
  expect(images()).toHaveLength(0);
});

it("unmounts an open preview during background sign-in loss without retrying offline", async () => {
  const b = account();
  b.online = true;
  const tile = () => <SavedThumb id="a" verify previewLabel="Journal" />;
  await draw(tile());
  act(() => renderer!.root.findByType("PressTarget" as any).props.onPress());
  b.needsSignIn = true;
  b.online = false;
  await act(async () => renderer!.update(tile()));
  expect(images()).toHaveLength(0);
  expect(renderer!.root.findAllByType("PhotoViewer" as any)).toHaveLength(0);
  expect(b.api.attachment).toHaveBeenCalledTimes(1);
});
