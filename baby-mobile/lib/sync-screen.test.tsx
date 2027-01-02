import React from "react";
vi.mock("@/components/waiting-shares", () => ({ WaitingShares: "WaitingShares" }));
vi.mock("@/components/widget-taps", () => ({ WidgetTaps: "WidgetTaps" }));
const care = vi.hoisted(() => ({ taps: 0 as number | null }));
vi.mock("@/lib/care-widget", () => ({ careTapCount: () => care.taps }));
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type Child, type DeviceState, type Mutation } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, alerts: [] as { message: string; buttons: { text: string; onPress?: () => void }[] }[], toast: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert: (_t: string, message: string, buttons: { text: string; onPress?: () => void }[]) => scope.alerts.push({ message, buttons }) } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/api", () => import("./api"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/files", () => ({ exportDeviceBackup: vi.fn() }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty", Notice: "Notice", Screen: "Screen", Section: "Section", useClosingToast: () => scope.toast, useToast: () => scope.toast }));
import Sync, { rebase } from "../app/sync";
import { ApiError } from "./api";
import { StaleChildRead, staleChildReads, withoutHeldDraft, withoutRefusedRetry, withoutTracking } from "./outbox";
import { startLocked } from "./contractions";
import { offlineBanner } from "./offline-account";

let renderer: ReactTestRenderer | undefined;
const action = (over: object = {}): Mutation => ({ id: "end", generation: 1, type: "feed_action", record_id: "feed", action: { id: "end", action: "finish", at: "2026-11-05T02:00:00.000Z" }, error: "Needs review", ...over });
function setup(outbox: Mutation[]) {
  scope.account = { online: true, syncing: false, error: "", state: { ...emptyState(), outbox, bootstrap: { generation: 1, children: [] } } as unknown as DeviceState,
    discardQueued: vi.fn(async () => undefined), commit: vi.fn(), sync: vi.fn(),
    api: { record: vi.fn(async () => ({ id: "feed", data: { state: "finished" } }) as unknown as BabyRecord), bootstrap: vi.fn() } };
  scope.account.discardHeld = vi.fn(async (id: string) => { await scope.account.commit((s: DeviceState) => withoutHeldDraft(s, id)); });
  return scope.account;
}
const discard = async () => {
  await act(async () => { renderer = create(<Sync />); });
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Discard this queued change")!.props.onPress());
  await act(async () => { await scope.alerts.at(-1)!.buttons.find((b) => b.text === "Discard change")!.onPress!(); });
};
const notices = () => renderer!.root.findAll((n) => String(n.type) === "Notice").map((n) => [n.props.children].flat().join(""));
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); scope.alerts = []; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("says what's holding changes while sign-in can't be reached, instead of a Sync now that does nothing", async () => {
  const b = setup([]);
  b.signInUnreachable = true;
  b.unreachable = true;
  await act(async () => { renderer = create(<Sync />); });
  expect(notices()).toContain(offlineBanner);
  const button = renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.icon === "sync-outline")!;
  expect(button.props.title).toBe("Waiting for sign-in");
  expect(button.props.disabled).toBe(true);
});

it("offers Sync now, enabled, while sign-in is answering", async () => {
  setup([]);
  await act(async () => { renderer = create(<Sync />); });
  expect(notices()).not.toContain(offlineBanner);
  const button = renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.icon === "sync-outline")!;
  expect(button.props.title).toBe("Sync now");
  expect(button.props.disabled).toBeFalsy();
});

it("reads the record before discarding a sent tap, so a finished feed can't reappear as running", async () => {
  const b = setup([action({ sent: true })]);
  await discard();
  expect(b.api.record).toHaveBeenCalledWith("feed");
  expect(b.discardQueued).toHaveBeenCalledWith("end", expect.objectContaining({ data: { state: "finished" } }));
});

it("discards a sent tap from a former family without a reread", async () => {
  const b = setup([action({ sent: true, space_id: "f", left_space: "f" })]);
  await discard();
  expect(b.api.record).not.toHaveBeenCalled();
  expect(b.discardQueued).toHaveBeenCalledWith("end");
});

it("does the same for a kick tap or contraction stop", async () => {
  const b = setup([{ id: "t", generation: 1, type: "session_action", record_id: "feed", action: { id: "t", action: "tap", at: "2026-11-05T02:00:00.000Z" }, error: "Needs review", sent: true }]);
  await discard();
  expect(b.api.record).toHaveBeenCalledWith("feed");
});


it("offers a private way out for a refused linked visit note", async () => {
  const b = setup([{ ...save("visit-note"), error: "Review link", record: { ...(save("visit-note") as any).record, kind: "journal", data: { event_id: "visit" } } } as Mutation]);
  await act(async () => { renderer = create(<Sync />); });
  expect(renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title)).toContain("Save privately in Journal");
  expect(JSON.stringify(renderer!.toJSON())).toContain("without unavailable baby or visit links");
  b.state.bootstrap.personal_space_id = "p";
  await act(async () => { await renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Save privately in Journal")[0].props.onPress(); });
  const next = b.commit.mock.calls[0][0](b.state);
  expect(next.outbox).toHaveLength(1);
  expect(next.outbox[0]).toMatchObject({ space_id: "p", record: { kind: "journal" } });
  expect(next.outbox[0].record.data.event_id).toBeUndefined();
  expect(b.sync).toHaveBeenCalledOnce();
});

const save = (id: string, recordId = "feed", over: object = {}): Mutation => ({ id, generation: 1, type: "save", files: [], record: { id: recordId, kind: "feeding", title: id, body: "", child_id: null, occurred_at: "2026-11-05T02:00:00.000Z", data: {}, revision: 1 }, ...over });
const ask = async (title: string, at = 0) => {
  await act(async () => { renderer = create(<Sync />); });
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === title)[at].props.onPress());
  return scope.alerts.at(-1)!.message;
};

it("says nothing extra when the change is alone on its entry", async () => {
  setup([save("edit"), save("other", "elsewhere")]);
  expect(await ask("Discard this queued change")).toBe("This removes this unsynced change. You can export a text backup first.");
});

it("says how many later changes to that entry go with it, feed actions included", async () => {
  setup([save("first"), save("other", "elsewhere"), action({ id: "swap" }), save("note")]);
  expect(await ask("Discard this queued change")).toBe("This also removes 2 later changes to this entry. You can export a text backup first.");
});

it("counts only what's after the change she chose", async () => {
  setup([save("first"), save("second"), save("third")]);
  expect(await ask("Discard this queued change", 1)).toBe("This also removes 1 later change to this entry. You can export a text backup first.");
});

it("keeps the saved version with the same warning, once she has compared them", async () => {
  const b = setup([save("edit", "feed", { conflict: true, error: "Changed" }), save("note")]);
  await act(async () => { renderer = create(<Sync />); });
  await act(async () => { await renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Load saved version to compare")!.props.onPress(); });
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Keep the server version")!.props.onPress());
  expect(scope.alerts.at(-1)!.message).toBe("The reviewed server version will be kept. This removes the local change shown above. This also removes 1 later change to this entry.");
  await act(async () => { await scope.alerts.at(-1)!.buttons.find((x) => x.text === "Discard local change")!.onPress!(); });
  expect(b.discardQueued).toHaveBeenCalledWith("edit", expect.objectContaining({ id: "feed" }));
});

it("doesn't read anything to discard an ordinary unsent change, since nothing behind it survives", async () => {
  const b = setup([save("edit", "feed", { conflict: true, error: "Changed" })]);
  await discard();
  expect(b.api.record).not.toHaveBeenCalled();
  expect(b.discardQueued).toHaveBeenCalledWith("edit", undefined);
});

it("keeps a sent tap when the record can't be read, and says why", async () => {
  const b = setup([action({ sent: true })]);
  b.api.record = vi.fn(async () => { throw new ApiError("Offline", 0); });
  await discard();
  expect(b.discardQueued).not.toHaveBeenCalled();
  expect(notices().join()).toContain("Reconnect to check it");
});

it("forgets the row when the read says the record is gone", async () => {
  const b = setup([action({ sent: true })]);
  b.api.record = vi.fn(async () => { throw new ApiError("Gone", 404); });
  await discard();
  expect(b.discardQueued).toHaveBeenCalledWith("end", null);
});

it("needs no read for a tap that never left this phone, offline included", async () => {
  const b = setup([action()]);
  await discard();
  expect(b.api.record).not.toHaveBeenCalled();
  expect(b.discardQueued).toHaveBeenCalledWith("end", undefined);
});

it("asks the API about a sent birth date too, and names it", async () => {
  const child = { id: "baby", name: "Mia", revision: 4, birth_date: "2026-11-05" }, born: Mutation = { id: "b", generation: 1, type: "child_birth", child_id: "baby", birth_date: "2026-11-05", previous: null, sent: true, error: "Review" };
  const b = setup([born]);
  b.api.bootstrap = vi.fn(async () => ({ children: [child] }));
  await discard();
  expect(b.discardQueued).toHaveBeenCalledWith("b", undefined, child);
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")).join()).toContain("Birth date");
});

it("names a waiting switch, and asks the API about a sent one before showing the old copy", async () => {
  const child = { id: "baby", name: "Mia", revision: 4, birth_date: "2026-11-01" }, off: Mutation = { id: "t", generation: 1, type: "child_tracking", child_id: "baby", tracking: { diaper: false, expecting_breast: false }, previous: { diaper: null, expecting_breast: null }, sent: true };
  const b = setup([off]);
  b.api.bootstrap = vi.fn(async () => ({ children: [child] }));
  await discard();
  expect(b.discardQueued).toHaveBeenCalledWith("t", undefined, child);
  const words = renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")).join();
  expect(words).toContain("Buttons & cards");
  expect(words).toContain("Diaper off, Breastfeed off.");
});

it("reads the baby again when a pull took in the other phone's change to the same switch before Discard's write (#1281)", async () => {
  // Discard reads diaper on at revision 4. By the write, a pull has taken in revision 5, where the other phone turned it off.
  const off: Mutation = { id: "t", generation: 1, type: "child_tracking", child_id: "baby", tracking: { diaper: false }, previous: { diaper: null }, sent: true },
    pulled = { id: "baby", name: "Mia", revision: 5, details: { tracking: { diaper: false } } },
    stale = { ...pulled, revision: 4, details: { tracking: { diaper: true } } };
  const b = setup([off]);
  b.state.bootstrap.children = [pulled];
  b.api.bootstrap = vi.fn().mockResolvedValueOnce({ children: [stale] }).mockResolvedValue({ children: [pulled] });
  b.discardQueued = vi.fn(async (_id: string, _server: unknown, child: Child) => { b.state = withoutTracking({ ...b.state, outbox: [] }, off, child); });
  await discard();
  expect(b.api.bootstrap).toHaveBeenCalledTimes(2);
  expect(b.state.bootstrap.children[0].details.tracking).toEqual({ diaper: false });
  expect(b.state.bootstrap.children[0].revision).toBe(5);
});

it("gives up reading the baby again after a few tries, and says to try again", async () => {
  const off: Mutation = { id: "t", generation: 1, type: "child_tracking", child_id: "baby", tracking: { diaper: false }, previous: { diaper: null }, sent: true };
  const b = setup([off]);
  b.api.bootstrap = vi.fn(async () => ({ children: [{ id: "baby", name: "Mia", revision: 4 }] }));
  b.discardQueued = vi.fn(async () => { throw new StaleChildRead(); });
  await discard();
  expect(b.api.bootstrap).toHaveBeenCalledTimes(staleChildReads);
  expect(b.discardQueued).toHaveBeenCalledTimes(staleChildReads);
  expect(JSON.stringify(renderer!.toJSON())).toContain(new StaleChildRead().message);
});

it("names a contraction's new end as that, not as a timer tap", async () => {
  const end = "2026-11-05T02:00:00.000Z", tap = "2026-11-05T05:30:00.000Z";
  setup([{ id: "e", generation: 1, type: "session_action", record_id: "c", action: { id: "e", action: "set_end", at: end, base: null } },
    { id: "t", generation: 1, type: "session_action", record_id: "k", action: { id: "t", action: "tap", at: tap } }]);
  await act(async () => { renderer = create(<Sync />); });
  // Each card's heading with its own action's time, so the two can't be swapped.
  const cards = renderer!.root.findAll((n) => String(n.type) === "Card").map((card) => card.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")));
  const card = (at: string) => cards.find((words) => words.includes(`Saved at ${new Date(at).toLocaleTimeString()}.`))!;
  expect(card(end)[0]).toBe("Contraction end");
  expect(card(tap)[0]).toBe("Timer update");
});

it("doesn't read out a suggestion's own memory as if it were a switch", async () => {
  const off: Mutation = { id: "t", generation: 1, type: "child_tracking", child_id: "baby", tracking: { diaper: false, asked_diaper: true }, previous: { diaper: null, asked_diaper: null } };
  setup([off]);
  await act(async () => { renderer = create(<Sync />); });
  const words = renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")).join();
  expect(words).toContain("Diaper off.");
  expect(words).not.toContain("asked_diaper");
});

it("names a refused split in plain words, and says what discarding it takes along", async () => {
  const event = (id: string, title: string) => ({ id, kind: "event" as const, title, body: "", child_id: null, occurred_at: "2026-11-16T00:00:00.000Z", data: { timezone: "Pacific/Guam" } }),
    split: Mutation = { id: "next", generation: 1, type: "event_split", series: { ...event("class", "Class"), revision: 4 }, event: event("next", "New class"), from_start: "2026-11-16T00:00:00.000Z", files: [], conflict: true, error: "This event changed somewhere else" },
    b = setup([split, { id: "edit", generation: 1, type: "save", files: [], record: { ...event("next", "Newer class"), revision: 0 } }]);
  expect(await ask("Discard this queued change")).toContain("This also removes 1 later change");
  const words = renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""));
  expect(words).toContain("New class");
  expect(words.join(" ")).toMatch(/Changes Class from November 16, 2026 on\. Discarding this keeps every date as it was\./);
  await act(async () => { await scope.alerts.at(-1)!.buttons.find((button) => button.text === "Discard change")!.onPress!(); });
  expect(b.discardQueued).toHaveBeenCalledWith("next", undefined);
});

describe("what a former family's queue offers", () => {
  const stopped = (over: object = {}) => save("q", "entry", { space_id: "f", left_space: "f", error: "Not sent: you’re no longer in this family.", ...over });
  const titles = () => renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title);
  // A new entry this phone made, never saved: all of it is hers.
  const made = (over: object = {}) => { const m = stopped(over) as Extract<Mutation, { type: "save" }>; return { ...m, record: { ...m.record, revision: undefined } } as Mutation; };
  it("offers only Discard for an edit to one of the family's logs, which carries their words too", async () => {
    setup([stopped({ record: { ...(save("q", "entry") as any).record, body: "The other parent's note, and mine" } })]);
    await act(async () => { renderer = create(<Sync />); });
    expect(titles()).not.toContain("Keep in my personal space");
    expect(titles()).not.toContain("Save privately in Journal");
    expect(titles()).toContain("Discard this queued change");
  });
  it("offers Discard only even for a new or conflicted save", async () => {
    setup([made({ conflict: true })]);
    await act(async () => { renderer = create(<Sync />); });
    expect(titles().filter((title) => !["Sync now", "Export a private device text backup"].includes(title)))
      .toEqual(["Discard this queued change"]);
  });
  it("offers only Discard for a tap, which has nothing to copy", async () => {
    setup([action({ space_id: "f", left_space: "f", error: "Not sent: you’re no longer in this family." })]);
    await act(async () => { renderer = create(<Sync />); });
    expect(titles()).not.toContain("Keep in my personal space");
    expect(titles()).toContain("Discard this queued change");
  });

});

describe("reviewing a conflict before replacing the saved version", () => {
  const conflicted = () => { const local = save("edit", "feed", { conflict: true, error: "Changed" }) as Extract<Mutation, { type: "save" }>; local.record.kind = "source"; return local; };
  const load = async (saved: object) => {
    const b = setup([conflicted()]);
    b.api.record = vi.fn(async () => ({ id: "feed", kind: "source", title: "Saved post", body: "Their notes", occurred_at: "2026-11-05T00:00:00Z", updated_at: "2026-11-05T00:00:00Z", revision: 3, data: {}, ...saved }));
    await act(async () => { renderer = create(<Sync />); });
    await act(async () => { await renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Load saved version to compare")!.props.onPress(); });
    return renderer!;
  };
  const words = (root: ReactTestRenderer) => root.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")).join(" | ");
  it("shows the attachments on the saved version", async () => {
    const root = await load({ data: { attachment_ids: ["their-photo", "their-scan"] } });
    expect(root.root.findAll((n) => String(n.type) === "PrivateAttachment").map((n) => n.props.id)).toEqual(["their-photo", "their-scan"]);
  });
  it("shows the saved care details and category, in words", async () => {
    const root = await load({ kind: "feeding", title: "Bottle", data: { method: "bottle", contents: "formula", amount_ml: 90, topics: ["sleep", "labor"], status: "saved" } });
    const said = words(root);
    expect(said).toMatch(/Method: bottle/);
    expect(said).toMatch(/Contents: formula/);
    expect(said).toMatch(/Amount ml: 90/);
    expect(said).toMatch(/Topics: sleep, labor/);
  });
  it("leaves out what isn't for reading, and cuts long source text short", async () => {
    const root = await load({ data: { attachment_ids: ["a"], actions: [{ id: "x" }], evidence: [{ q: "z" }], provenance: "caregiver_observation", source_text: "w".repeat(900) } });
    const said = words(root);
    expect(said).not.toMatch(/Attachment ids|Evidence|Provenance|caregiver_observation/);
    expect(said).toMatch(/Actions: 1/);
    expect((said.match(/w/g) ?? []).length).toBeLessThan(300);
  });
  it("doesn't offer the save until it's shown", async () => {
    setup([conflicted()]);
    await act(async () => { renderer = create(<Sync />); });
    expect(renderer!.root.findAll((n) => String(n.type) === "Button").some((n) => n.props.title === "Save my version after review")).toBe(false);
  });
});

it("offers no personal copy of a stopped journal for a family she's left, only Discard", async () => {
  setup([save("journal", "entry", { left_space: "f", space_id: "f", error: "Not sent", record: { ...(save("journal") as any).record, kind: "journal" } })]);
  await act(async () => { renderer = create(<Sync />); });
  const titles = renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title);
  expect(titles).not.toContain("Save privately in Journal"); expect(titles).not.toContain("Keep in my personal space");
  expect(titles).toContain("Discard this queued change");
});

it("keeps unfinished work separate, never offers Retry, and confirms exact-row Keep and Discard", async () => {
  const b = setup([]);
  b.state.heldDrafts = [{ id: "held", draft: { ...(save("draft") as any).record, files: [] }, followups: [action()] }];
  await act(async () => { renderer = create(<Sync />); });
  const buttons = () => renderer!.root.findAll((n) => String(n.type) === "Button");
  expect(buttons().map((n) => n.props.title)).not.toContain("Retry");
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("1 pending change");
  await act(async () => buttons().find((n) => n.props.title === "Keep this draft in my personal space")!.props.onPress());
  expect(scope.alerts.at(-1)!.message).toContain("1 later saved change");
  expect(b.commit).not.toHaveBeenCalled();
  await act(async () => buttons().find((n) => n.props.title === "Discard this unfinished draft")!.props.onPress());
  expect(scope.alerts.at(-1)!.message).toContain("1 later saved change");
});

it("confirms Keep and Discard for the selected snapshot, retains the other, and releases only removed uploads", async () => {
  const b = setup([]), file = (id: string) => ({ id, uri: `file:///${id}`, uploaded_id: `upload-${id}`, name: `${id}.jpg`, mime_type: "image/jpeg" }),
    held = (id: string) => ({ id, draft: { ...(save(id) as any).record, title: id, body: `${id} words`, space_id: "personal", files: [file(id)] } });
  b.state.bootstrap = { generation: 1, personal_space_id: "personal", children: [] };
  b.state.heldDrafts = [held("one"), held("two")];
  b.commit.mockImplementation(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); });
  let sent!: () => void; b.sync.mockImplementation(() => new Promise<void>((resolve) => { sent = resolve; }));
  await act(async () => { renderer = create(<Sync />); });
  const buttons = () => renderer!.root.findAll((n) => String(n.type) === "Button"),
    drafts = () => buttons().filter((n) => ["Keep this draft in my personal space", "Discard this unfinished draft"].includes(n.props.title));
  await act(async () => buttons().filter((n) => n.props.title === "Keep this draft in my personal space")[1].props.onPress());
  expect(b.commit).not.toHaveBeenCalled();
  await act(async () => { scope.alerts.at(-1)!.buttons.find((one) => one.text === "Keep this draft")!.onPress!(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(b.sync).toHaveBeenCalledOnce(); expect(drafts().every((one) => one.props.disabled)).toBe(true);
  await act(async () => { sent(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(b.state.outbox).toHaveLength(1); expect(b.state.outbox[0].record.body).toBe("two words");
  expect(b.state.heldDrafts.map((one: any) => one.id)).toEqual(["one"]); expect(b.state.fileReleases).toEqual(["upload-two"]);
  b.syncing = true; await act(async () => renderer!.update(<Sync />)); expect(drafts().every((one) => one.props.disabled)).toBe(true);
  b.syncing = false; await act(async () => renderer!.update(<Sync />));
  await act(async () => buttons().find((one) => one.props.title === "Discard this unfinished draft")!.props.onPress());
  await act(async () => { scope.alerts.at(-1)!.buttons.find((one) => one.text === "Discard draft")!.onPress!(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(b.state.heldDrafts).toEqual([]); expect(b.state.fileReleases).toEqual(["upload-two", "upload-one"]);
  expect(b.state.outbox[0].record.body).toBe("two words"); expect(b.sync).toHaveBeenCalledOnce();
});

it.each([0, 1])("discards snapshot %i while another held draft and its upload remain", async (selected) => {
  const b = setup([]), held = ["one", "two"].map((id) => ({ id, draft: { ...(save(id) as any).record,
    files: [{ id, uri: `file:///${id}`, uploaded_id: `upload-${id}`, name: `${id}.jpg`, mime_type: "image/jpeg" }] } }));
  b.state.heldDrafts = held;
  b.commit.mockImplementation(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); });
  await act(async () => { renderer = create(<Sync />); });
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Discard this unfinished draft")[selected].props.onPress());
  expect(b.commit).not.toHaveBeenCalled();
  await act(async () => { scope.alerts.at(-1)!.buttons.find((one) => one.text === "Discard draft")!.onPress!(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(b.state.heldDrafts).toEqual([held[1 - selected]]);
  expect(b.state.fileReleases).toEqual([`upload-${held[selected].id}`]);
  expect(b.state.outbox).toEqual([]);
  expect(b.sync).not.toHaveBeenCalled();
});

it("does not say caught up when unfinished drafts are the only work", async () => {
  const b = setup([]); b.state.heldDrafts = [{ id: "held", draft: { ...(save("draft") as any).record, files: [] } }];
  await act(async () => { renderer = create(<Sync />); });
  expect(renderer!.root.findAll((n) => String(n.type) === "Empty")).toEqual([]);
});
it("offers an explicit confirmed Send to family for ambiguous old work", async () => {
  const b = setup([]); b.state.bootstrap = { generation: 1, personal_space_id: "p", children: [], spaces: [{ id: "f", kind: "family", role: "parent", generation: 2 }] };
  b.state.heldDrafts = [{ id: "old-delivery", uncertain: true, draft: { ...(save("draft") as any).record, space_id: "f", generation: 2, files: [] } }];
  b.commit.mockImplementation(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); });
  await act(async () => { renderer = create(<Sync />); });
  const send = renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Send to family")[0];
  await act(async () => send.props.onPress()); expect(b.commit).not.toHaveBeenCalled();
  await act(async () => { scope.alerts.at(-1)!.buttons.find((one) => one.text === "Send to family")!.onPress!(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(b.state.outbox).toMatchObject([{ id: "old-delivery", space_id: "f", base: { after: [] } }]); expect(b.state.heldDrafts).toEqual([]); expect(b.sync).toHaveBeenCalledOnce();
});

it.each([false, true])("only offers confirmed Send for ambiguous work, never a true unfinished draft (uncertain %s)", async (uncertain) => {
  const b = setup([]);
  b.state.bootstrap = { generation: 1, children: [], personal_space_id: "p", spaces: [{ id: "f", kind: "family", role: "parent", generation: 1 }] };
  b.state.heldDrafts = [{ id: "h", uncertain, followups: [save("later")], draft: { id: "row", kind: "journal", title: "My words", body: "Unfinished", child_id: null, occurred_at: "2026-11-07T00:00:00Z", data: {}, files: [], space_id: "f", generation: 1 } }];
  await act(async () => { renderer = create(<Sync />); });
  const titles = renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title);
  expect(titles).not.toContain("Keep this draft in my personal space");
  expect(titles).not.toContain("Keep the later saved version privately");
  expect(titles).toContain("Discard this unfinished draft");
  const send = renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Send to family");
  expect(send).toHaveLength(uncertain ? 1 : 0);
  if (uncertain) { send[0].props.onPress(); expect(b.commit).not.toHaveBeenCalled(); expect(scope.alerts.at(-1)!.buttons.map((b) => b.text)).toContain("Keep reviewing"); }
});


it("keeps held drafts distinct from a refused source read and visible after clearing it", async () => {
  const b = setup([{id:"refused",type:"import",record_id:"source",generation:1,files:[],
    url:"https://example.com/post",error:"This post reached its processing limit. The original remains saved."}]);
  b.state.heldDrafts = [{id:"held",draft:{...(save("private-note") as any).record,
    title:"Private visit note",body:"Unfinished words",files:[]}}];
  await act(async () => { renderer = create(<Sync />); });
  let visible = JSON.stringify(renderer!.toJSON());
  expect(visible).toContain("Unfinished drafts · not sent");
  expect(visible).toContain("This draft won’t sync.");
  expect(visible).toContain("Source import");
  expect(visible).toContain("This post reached its processing limit");
  expect(visible).not.toContain("Everything is caught up");
  b.state = withoutRefusedRetry(b.state, "refused");
  await act(async () => renderer!.update(<Sync />));
  visible = JSON.stringify(renderer!.toJSON());
  expect(visible).toContain("Private visit note");
  expect(visible).toContain("Unfinished words");
  expect(visible).not.toContain("Source import");
  expect(visible).not.toContain("Everything is caught up");
});

it("saving my version of a private visit note keeps her own link while it's in her space, and drops it once moved to the family", () => {
  const note: Mutation = { id: "m", generation: 1, type: "save", files: [], record: { id: "n", kind: "journal", title: "", body: "words", child_id: null, occurred_at: "2026-12-06T10:00:00.000Z", revision: 1,
    data: { provenance: "clinician_instruction", own_event_id: "visit", just_me: true } } } as unknown as Mutation;
  // The saved row doesn't echo her link (another phone's edit dropped it, say): where it lives decides.
  const saved = (space_id: string) => ({ id: "n", kind: "journal", revision: 3, space_id, occurred_at: "2026-12-06T10:00:00.000Z", data: { provenance: "clinician_instruction" } } as unknown as BabyRecord);
  const moved = rebase(note, saved("f"), "p") as Extract<Mutation, { type: "save" }>;
  expect(moved.record.revision).toBe(3);
  expect("own_event_id" in moved.record.data).toBe(false);
  expect((rebase(note, saved("p"), "p") as Extract<Mutation, { type: "save" }>).record.data.own_event_id).toBe("visit");
});

describe("saving my version of a contraction after review", () => {
  const save = (occurred_at: string): Mutation => ({ id: "m", generation: 1, type: "save", record: { id: "c", kind: "contraction", title: "", body: "note", child_id: null, occurred_at, revision: 1, data: {} } } as unknown as Mutation);
  const saved = (session_actions: object[]): BabyRecord => ({ id: "c", kind: "contraction", revision: 3, occurred_at: "2026-12-06T10:00:00.000Z", data: { session_actions, ...(session_actions.length ? { end_at: "2026-12-06T10:00:20.000Z" } : {}) } }) as unknown as BabyRecord;
  it("keeps the saved start once the timer touched it, so a replay can't move the end", () => {
    const stop = { id: "s2", action: "finish", at: "2026-12-06T10:00:20.000Z" };
    const rebased = rebase(save("2026-12-06T10:00:30.000Z"), saved([stop])) as Extract<Mutation, { type: "save" }>;
    expect(rebased.record).toMatchObject({ revision: 3, occurred_at: "2026-12-06T10:00:00.000Z", body: "note" });
    // The queued copy the editor reads next carries the timer's stops and end, so it shows both times locked.
    expect(rebased.record.data).toMatchObject({ session_actions: [stop], end_at: "2026-12-06T10:00:20.000Z" });
    expect(startLocked(rebased.record as unknown as BabyRecord)).toBe(true);
  });
  it("keeps the end set on the other phone, and lets go of one this copy only remembered", () => {
    const stop = { id: "s2", action: "finish", at: "2026-12-06T10:00:20.000Z" }, theirs = { id: "theirs", at: "2026-12-06T10:00:40.000Z", base: null },
      stale = { ...save("2026-12-06T10:00:00.000Z"), record: { ...(save("2026-12-06T10:00:00.000Z") as any).record, data: { end_set: { id: "mine", at: "2026-12-06T10:00:50.000Z" } } } } as Mutation,
      withTheirs = { ...saved([stop]), data: { ...saved([stop]).data, end_at: theirs.at, end_set: theirs } } as BabyRecord;
    expect((rebase(stale, withTheirs) as Extract<Mutation, { type: "save" }>).record.data).toMatchObject({ end_at: theirs.at, end_set: theirs });
    expect((rebase(stale, saved([stop])) as Extract<Mutation, { type: "save" }>).record.data.end_set).toBeUndefined();
  });
  it("keeps my start when the timer never touched it", () => {
    const rebased = rebase(save("2026-12-06T10:00:30.000Z"), saved([])) as Extract<Mutation, { type: "save" }>;
    expect(rebased.record).toMatchObject({ revision: 3, occurred_at: "2026-12-06T10:00:30.000Z" });
  });
});

describe("#920: what Sync copies or exports of a family's", () => {
  const p = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 },
    f = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 },
    held = { generation: 1, active: true, personal_space_id: "p", spaces: [p, f], children: [{ id: "fam-baby", space_id: "f" }] },
    theirs = { id: "q", kind: "question", title: "Their question", body: "Their note", child_id: "fam-baby", occurred_at: "2026-11-05T02:00:00.000Z", created_at: "", updated_at: "", revision: 4, space_id: "f", generation: 2,
      data: { event_id: "visit", topics: ["sleep"], attachment_ids: ["their-scan"] } } as unknown as BabyRecord,
    mine = (over: object = {}): Mutation => ({ id: "ask", generation: 2, space_id: "f", type: "save", files: [], error: "Review link",
      record: { ...theirs, body: "My words", data: { ...theirs.data, answer: "My answer" } }, ...over } as Mutation),
    family = (outbox: Mutation[], records: BabyRecord[] = [theirs], bootstrap: object = held) => {
      const b = setup(outbox); b.state = { ...b.state, bootstrap, records } as DeviceState; return b;
    },
    titles = () => renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title),
    render = async () => { await act(async () => { renderer = create(<Sync />); }); };
  it("retries a protected family feed create without loading a nonexistent server version", async () => {
    const record = { id: "earlier", child_id: "fam-baby", kind: "feeding", title: "Feed", body: "",
      occurred_at: theirs.occurred_at, data: { method: "breast", side: "left" }, preserve_running_feed: true };
    const b = family([mine({ record, error: "A feed is running", conflict: false })], []);
    b.commit = vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); });
    await render();
    expect(titles()).not.toContain("Load saved version to compare");
    const retry = renderer!.root.find(n => String(n.type) === "Button" && n.props.title === "Retry");
    await act(async () => { await retry.props.onPress(); });
    expect(b.api.record).not.toHaveBeenCalled();
    expect(b.state.outbox[0]).toMatchObject({ space_id: "f", generation: 2, record, error: undefined });
    expect(b.sync).toHaveBeenCalled();
  });

  it.each([false, true])("offers only retry or discard for a held family question (conflict: %s)", async (conflict) => {
    family([mine({ conflict })]);
    await render();
    expect(titles()).not.toContain("Save privately in Journal");
    expect(titles()).not.toContain("Keep my version as a new entry");
    expect(titles()).not.toContain("Keep on this phone");
    expect(titles()).toContain("Discard this queued change");
  });
  it("exports only what this phone may hold now", async () => {
    const { backupState } = await import("./outbox");
    const old = { ...theirs, id: "old", body: "Old generation's note", generation: 1 },
      gone = { ...theirs, id: "gone", body: "Another family's note", space_id: "g", generation: 1 },
      own = { ...theirs, id: "own", body: "My own note", space_id: "p", generation: 1 },
      left = mine({ id: "left", left_space: "g", space_id: "g", generation: 1, record: { ...gone, body: "Not sent to g" } }),
      stale = mine({ id: "stale", generation: 1, record: { ...old, body: "Queued for the old generation" } });
    const b = family([mine({ id: "kept" }), left, stale], [theirs, old, gone, own]);
    b.state = { ...b.state, drafts: { a: { ...gone, body: "Draft for g", files: [] }, b: { ...own, body: "My draft", files: [] } },
      heldDrafts: [{ id: "h", slot: "x", draft: { ...gone, body: "Held for g", files: [] } }] } as unknown as DeviceState;
    const data = { data: backupState(b.state) };
    expect(data.data.records.map((r) => r.id).sort()).toEqual(["own", "q"]);
    expect(data.data.outbox.map((m) => m.id)).toEqual(["kept"]);
    expect(Object.keys(data.data.drafts)).toEqual(["b"]);
    expect(data.data.heldDrafts).toEqual([]);
    expect(JSON.stringify(data)).not.toMatch(/Old generation|Another family|Not sent to g|old generation|Draft for g|Held for g/);
  });
  it.each([[undefined], [[]]])("excludes family entries without a space list (%j)", async (spaces) => {
    const { backupState } = await import("./outbox");
    const own = { ...theirs, id: "own", space_id: "p" };
    const b = family([mine()], [theirs, own], { ...held, spaces });
    const backup = backupState(b.state);
    expect(backup.records).toEqual([own]);
    expect(backup.outbox).toEqual([]);
    expect(backup.bootstrap?.children).toEqual([]);
  });
  it.each(["feeding", "journal"] as const)("offers Discard only for a personal gone %s save, hiding local recovery and retry", async (kind) => {
    const gone = save("gone-edit", "entry", {
      space_id: "p",
      error: "This item is no longer available.",
      gone: true,
      record: { ...(save("gone-edit", "entry") as any).record, kind, space_id: "p" },
    });
    family([gone], [], held);
    await render();
    expect(titles().filter((title) => !["Sync now", "Export a private device text backup"].includes(title)))
      .toEqual(["Discard this queued change"]);
  });
});

describe("the all-clear", () => {
  const empties = () => renderer!.root.findAll((n) => String(n.type) === "Empty").map((n) => n.props.title);
  afterEach(() => { care.taps = 0; });
  it("says everything is caught up only when no widget tap waits either", async () => {
    setup([]);
    await act(async () => { renderer = create(<Sync />); });
    expect(empties()).toEqual(["Everything is caught up."]);
    await act(async () => renderer!.unmount());
    care.taps = 1;
    await act(async () => { renderer = create(<Sync />); });
    expect(empties()).toEqual([]);
    await act(async () => renderer!.unmount());
    // A queue that couldn't be checked isn't "caught up" either.
    care.taps = null;
    await act(async () => { renderer = create(<Sync />); });
    expect(empties()).toEqual([]);
  });
});

it("keeps a shot stopped by its visit link, without the link, in one tap (#987)", async () => {
  const { shotLinkMessage } = await import("./outbox");
  const shot = save("shot-change", "shot", { error: shotLinkMessage });
  (shot as any).record = { ...(shot as any).record, kind: "custom", title: "DTaP", data: { label: "Shot", event_id: "visit" } };
  const b = setup([shot]);
  b.commit = vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); });
  await act(async () => { renderer = create(<Sync />); });
  expect(notices()).toContain(shotLinkMessage);
  await act(async () => { await renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Keep without the visit link")[0].props.onPress(); });
  expect(b.state.outbox[0]).toMatchObject({ record: { kind: "custom", data: { label: "Shot", event_id: null } } });
  expect(b.state.outbox[0].error).toBeUndefined();
  expect(scope.toast).toHaveBeenCalledWith("Kept in Well visits & shots, without the visit link.");
  expect(b.sync).toHaveBeenCalled();
});

it("sets the water breaking's choices on both sides of a conflict review (Neon, #1085)", async () => {
  const mine = save("edit", "w", { conflict: true, error: "Changed" }) as Extract<Mutation, { type: "save" }>;
  mine.record = { ...mine.record, kind: "journal", title: "Water broke", data: { birth_step: "other", water: { amount: "gush", color: "clear" } } };
  const b = setup([mine]);
  b.api.record = vi.fn(async () => ({ id: "w", title: "Water broke", body: "", updated_at: "2026-12-12T04:19:00Z", data: { birth_step: "other", water: { color: "green", odor: "strong" } } }) as unknown as BabyRecord);
  await act(async () => { renderer = create(<Sync />); });
  const said = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""));
  expect(said()).toContain("Water: Gush, clear or pale");
  await act(async () => { await renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Load saved version to compare")!.props.onPress(); });
  expect(said()).toContain("Water: Green or brown, strong or bad smell");
});

it("says a false alarm on both sides of a conflict review (Leon and Kami, Dec 12)", async () => {
  const mine = save("edit", "w", { conflict: true, error: "Changed" }) as Extract<Mutation, { type: "save" }>;
  mine.record = { ...mine.record, kind: "journal", title: "Water broke", data: { birth_step: "other", water: { amount: "trickle" }, false_alarm: true } };
  const b = setup([mine]);
  b.api.record = vi.fn(async () => ({ id: "w", title: "Water broke", body: "", updated_at: "2026-12-12T04:19:00Z", data: { birth_step: "other", water: { amount: "trickle" }, false_alarm: true } }) as unknown as BabyRecord);
  await act(async () => { renderer = create(<Sync />); });
  const said = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")).filter((line) => line === "Marked false alarm");
  expect(said()).toHaveLength(1);
  await act(async () => { await renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Load saved version to compare")!.props.onPress(); });
  expect(said()).toHaveLength(2);
});

it("lets a parent select interrupted family text without moving it into another space", async () => {
  const b = setup([]);
  b.state.heldDrafts = [{ id: "held", draft: { ...(save("draft") as any).record, body: "Unsent words", space_id: "family", files: [] } }];
  await act(async () => { renderer = create(<Sync />); });
  expect(renderer!.root.findByProps({ children: "Unsent words" }).props.selectable).toBe(true);
  expect(renderer!.root.findAll(n => n.props.title === "Keep this draft in my personal space")).toHaveLength(0);
});

it("hides a recovered Birth day note until membership catches up to a link refresh", async () => {
  const b = setup([]);
  b.state.bootstrap.spaces = [{ id: "fam", role: "parent", kind: "family", generation: 1, membership_key: "same", access_version: 2 }];
  b.state.bootstrap.children = [{ id: "baby", space_id: "fam" }];
  b.state.laborGrantFloor = { fam: { generation: 1, version: 3 } };
  b.state.heldDrafts = [{ id: "held", birthRecovery: { grant: "same", childId: "baby" },
    draft: { ...(save("draft") as any).record, files: [], body: "Unsynced words", generation: 1, space_id: "fam" } }];
  await act(async () => { renderer = create(<Sync />); });
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("Unsynced words");
  b.state.bootstrap.spaces[0].access_version = 3;
  await act(async () => renderer!.update(<Sync />));
  expect(JSON.stringify(renderer!.toJSON())).toContain("Unsynced words");
});

it.each(["missing", "already saved", "offline", "role changed", "edited"])("checks a caregiver's queued diaper before sending details alone: %s", async situation => {
  const record = { id: "d", kind: "diaper", title: "Poo", body: "note", child_id: "baby", occurred_at: "2026-11-05T00:00:00Z", data: { type: "dirty", color: "yellow", attachment_ids: ["upload"] } };
  const queued = save("queued", "d", { record, space_id: "family", error: "Only parents can add photos", files: [{ id: "local", uploaded_id: "upload" }] });
  const b = setup([queued]);
  b.state.bootstrap.spaces = [{ kind: "family", id: "family", generation: 1, role: "caregiver" }];
  b.state.bootstrap.children = [{ id: "baby", space_id: "family" }];
  b.commit = vi.fn(async (update: (s: DeviceState) => DeviceState) => { b.state = update(b.state); });
  b.api.record = vi.fn(async () => {
    if (situation === "already saved") return record;
    if (situation === "offline") throw new ApiError("Offline", 0);
    if (situation === "role changed") b.state.bootstrap.spaces[0].role = "parent";
    if (situation === "edited") b.state.outbox = [{ ...queued, files: [] }];
    throw new ApiError("Missing", 404);
  });
  await act(async () => { renderer = create(<Sync />); });
  await act(async () => renderer!.root.findAll(n => String(n.type) === "Button" && n.props.title === "Send without photos")[0].props.onPress());
  expect(b.api.record).not.toHaveBeenCalled();
  await act(async () => { scope.alerts.at(-1)!.buttons[1].onPress!(); });
  expect(b.api.record).toHaveBeenCalledWith("d");
  if (situation === "missing") {
    expect(b.state.outbox).toHaveLength(1);
    expect(b.state.outbox[0]).toMatchObject({ id: "queued", files: [], record: { ...record, data: { type: "dirty", color: "yellow" } } });
    expect(b.state.outbox[0].record.data.attachment_ids).toBeUndefined();
    expect(b.state.outbox[0].error).toBeUndefined();
    expect(b.state.fileReleases).toContain("upload");
    expect(b.sync).toHaveBeenCalledOnce();
  } else {
    expect(b.sync).not.toHaveBeenCalled();
    expect(b.state.outbox[0].error).toBeTruthy();
    expect(b.state.fileReleases ?? []).toEqual([]);
  }
});

describe("a new diaper whose photos hit an upload limit", () => {
  const storageWords = "Baby file storage is full. Free up space and retry, or send the details without photos.";
  const record = (over: object = {}) => ({ id: "d", kind: "diaper", title: "Poo", body: "note", child_id: "baby", occurred_at: "2026-11-05T00:00:00Z", data: { type: "dirty", color: "yellow", attachment_ids: ["upload"] }, ...over });
  const stopped = (id: string, over: object = {}) => save(id, "d", { record: record(), error: storageWords, photo_limit: "baby_storage_full", files: [{ id: "local", uploaded_id: "upload" }], ...over });
  const offered = () => renderer!.root.findAll(n => String(n.type) === "Button" && n.props.title === "Send without photos");

  it("offers Send without photos only on a new diaper with photos that a limit stopped", async () => {
    setup([
      stopped("new"),
      stopped("edit", { record: record({ revision: 2 }) }),
      stopped("bare", { record: record({ data: { type: "wet" } }), files: [] }),
      stopped("moment", { record: record({ kind: "journal", data: { moment: true } }) }),
      stopped("other error", { photo_limit: undefined, error: "Something else" }),
      stopped("queued again", { error: undefined }),
    ]);
    await act(async () => { renderer = create(<Sync />); });
    expect(notices()).toContain(storageWords);
    expect(offered()).toHaveLength(1);
    await act(async () => offered()[0].props.onPress());
    expect(scope.alerts.at(-1)!.buttons.map(button => button.text)).toEqual(["Cancel", "Send without photos"]);
  });

  it.each([
    ["baby_storage_full", "missing"], ["baby_daily_files", "missing"], ["baby_storage_full", "already saved"], ["baby_daily_files", "offline"],
  ])("checks a %s diaper before sending details alone: %s", async (code, situation) => {
    const queued = stopped("queued", { photo_limit: code });
    const b = setup([queued]);
    b.state.bootstrap.children = [{ id: "baby" }];
    b.commit = vi.fn(async (update: (s: DeviceState) => DeviceState) => { b.state = update(b.state); });
    b.api.record = vi.fn(async () => {
      if (situation === "already saved") return record();
      if (situation === "offline") throw new ApiError("Offline", 0);
      throw new ApiError("Missing", 404);
    });
    await act(async () => { renderer = create(<Sync />); });
    await act(async () => offered()[0].props.onPress());
    expect(b.api.record).not.toHaveBeenCalled();
    await act(async () => { scope.alerts.at(-1)!.buttons[1].onPress!(); });
    expect(b.api.record).toHaveBeenCalledWith("d");
    if (situation === "missing") {
      expect(b.state.outbox).toHaveLength(1);
      expect(b.state.outbox[0]).toMatchObject({ id: "queued", files: [], record: { id: "d", data: { type: "dirty", color: "yellow" } } });
      expect(b.state.outbox[0].record.data.attachment_ids).toBeUndefined();
      expect(b.state.outbox[0]).toMatchObject({ error: undefined, photo_limit: undefined });
      expect(b.state.fileReleases).toContain("upload");
      expect(b.sync).toHaveBeenCalledOnce();
    } else {
      expect(b.sync).not.toHaveBeenCalled();
      expect(b.state.outbox[0]).toMatchObject({ error: storageWords, photo_limit: code, files: [{ id: "local", uploaded_id: "upload" }] });
      expect(b.state.fileReleases ?? []).toEqual([]);
    }
  });

  it.each([
    ["the personal baby, saved without a space", { space_id: "me" }, {}, true],
    ["the personal baby, saved to the personal space", { space_id: "me" }, { space_id: "me" }, true],
    ["a baby that moved to a family", { space_id: "fam" }, {}, false],
  ])("sends details alone only for the diaper's own baby space: %s", async (_, child, where, sends) => {
    const queued = stopped("queued", where);
    const b = setup([queued]);
    b.state.bootstrap.personal_space_id = "me";
    b.state.bootstrap.children = [{ id: "baby", ...child }];
    b.commit = vi.fn(async (update: (s: DeviceState) => DeviceState) => { b.state = update(b.state); });
    b.api.record = vi.fn(async () => { throw new ApiError("Missing", 404); });
    await act(async () => { renderer = create(<Sync />); });
    await act(async () => offered()[0].props.onPress());
    expect(scope.alerts.at(-1)!.message).toBe("The original time and details will still be sent. The photos will be removed from this queued entry.");
    await act(async () => { scope.alerts.at(-1)!.buttons[1].onPress!(); });
    if (sends) {
      expect(b.state.outbox[0]).toMatchObject({ files: [], error: undefined, photo_limit: undefined });
      expect(b.sync).toHaveBeenCalledOnce();
    } else {
      expect(b.state.outbox[0]).toMatchObject({ error: storageWords, photo_limit: "baby_storage_full", files: [{ id: "local", uploaded_id: "upload" }] });
      expect(b.sync).not.toHaveBeenCalled();
    }
  });
});
