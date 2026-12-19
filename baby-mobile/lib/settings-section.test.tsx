import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ exportFile: vi.fn(), exported: vi.fn(async () => ({})), latest: (() => ({})) as () => object, stored: undefined as object | undefined, needsAck: false, apply: false, toast: vi.fn(), lease: 0, acknowledge: vi.fn(async () => true), waiting: 0, section: undefined as string | undefined, reminders: undefined as { push: boolean } | undefined, bootstrap: {} as object, ask: null as number | null, name: "Parent", outbox: [] as object[], held: [] as object[], push: vi.fn(), openSettings: vi.fn(), needsSignIn: false, signInUnreachable: false, signInAgain: vi.fn(async () => undefined), signOut: vi.fn(), sync: vi.fn(async () => undefined), consent: false, auto: false, save: vi.fn(async (change: object) => change), alert: vi.fn(), confirmDelete: vi.fn(), confirmActions: vi.fn(async () => true), grant: vi.fn(async (): Promise<object> => ({ consent_version: 1, granted: true, offered: true, state: "1.1.2" })), revoke: vi.fn(async (): Promise<object> => ({ granted: false })), commits: [] as ((s: object) => object)[], answered: 0 }));
vi.mock("@/lib/waiting-shares", () => ({ removedWarning: (n: number) => n < 0 ? "Any shares waiting on this phone will be removed." : `${n} shares waiting here will be removed.`, waitingShareCount: async () => f.waiting, useWaitingShareCount: () => Math.max(0, f.waiting) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, Alert: { alert: f.alert }, Linking: { openSettings: f.openSettings }, ScrollView: "ScrollView", View: "View" }));
vi.mock("expo-router", () => ({ Redirect: "Redirect", router: { push: f.push }, useLocalSearchParams: () => ({ section: f.section }) }));
vi.mock("expo-constants", () => ({ default: { expoConfig: {} } }));
vi.mock("@/lib/share-session-state", () => ({ revokeShareSession() {} }));
vi.mock("@/lib/account-deletion", () => ({ confirmAccountDeletion: f.confirmDelete }));
vi.mock("@/lib/files", () => ({ exportFile: f.exportFile }));
vi.mock("@/lib/ai-consent", async () => ({ ...(await vi.importActual<object>("./ai-consent")), ASK_CONSENT_BODY: "NEW ASK WORDS", ASK_UPDATE_TITLE: "", acknowledgeAsk: f.acknowledge, needsAskAcknowledgment: () => f.needsAck, confirmAskActions: f.confirmActions }));
// What the phone holds: what a commit left, else what the test set up. Where a test applies commits, `latest` reads them.
const device = (): { bootstrap: { generation: number; profile: object; ask_actions?: object } } & object => (f.stored as never) ?? { outbox: f.outbox, heldDrafts: f.held, bootstrap: { generation: 1, ask_consent_version: f.ask, profile: { display_name: f.name, timezone: "Pacific/Guam", ai_consent: f.consent, auto_process_shares: f.auto }, children: [], reminders: f.reminders, ...f.bootstrap } };
vi.mock("@/lib/context", () => ({ useBaby: () => ({ online: true, needsSignIn: f.needsSignIn, signInUnreachable: f.signInUnreachable, signInAgain: f.signInAgain, signOut: f.signOut, sync: f.sync, owner: "me", latest: f.latest, current: () => true, api: { profile: f.save, export: f.exported, grantAskActions: f.grant, revokeAskActions: f.revoke, lease: () => f.lease, bootstrapsAnswered: () => f.answered, observedConsent: () => (device().bootstrap.ask_actions as { state?: string } | undefined)?.state }, commit: async (change: (s: object) => object) => { f.commits.push(change); if (f.apply) f.stored = change(device()); }, state: device() }) }));
vi.mock("@/components/ui", () => ({
  Button: "Button", Card: "Card", Choice: "Choice", Copy: "Copy", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", Screen: "Screen", Section: "Section", sectionHeadingLimit: 2.2, useColors: () => ({}), useToast: () => f.toast,
}));
vi.mock("@/components/settings-group", () => ({ SettingsGroup: "SettingsGroup" }));
vi.mock("@/components/notifications-row", () => ({ NotificationsRow: () => React.createElement("Row", { title: "Notifications", onPress() {} }) }));
vi.mock("@/components/tab-stack", () => ({ initials: (name: string) => name.slice(0, 1) }));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/api", () => import("./api"));
vi.mock("@/lib/child-setup", () => ({ babyDetailLine: (_: unknown, parent?: boolean) => (parent === false ? "caregiver line" : undefined) }));
const care = vi.hoisted(() => ({ taps: 0 as number | null, owners: [] as string[] }));
vi.mock("@/lib/care-widget", () => ({ careTapCount: (owner: string) => { care.owners.push(owner); return care.taps; } }));
import Settings from "../app/settings";
import PrivacyData from "../app/privacy-data";
import { ApiError } from "./api";
let view: ReactTestRenderer;
const rows = () => view.root.findAll((node) => String(node.type) === "Row");
const titles = () => rows().map((node) => node.props.title);
const buttons = () => view.root.findAll((node) => String(node.type) === "Button").map((node) => node.props.title);
beforeEach(() => { vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); Object.assign(f, { waiting: 0, section: undefined, bootstrap: {}, ask: null, name: "Parent", outbox: [], held: [], reminders: undefined, consent: false, auto: false, needsSignIn: false, signInUnreachable: false }); f.signInAgain.mockClear(); f.push.mockClear(); f.save.mockClear(); f.alert.mockClear(); f.confirmDelete.mockClear(); f.confirmActions.mockClear(); f.grant.mockClear(); f.revoke.mockClear(); f.sync.mockClear(); f.acknowledge.mockClear(); f.commits = []; f.stored = undefined; f.lease = 0; f.needsAck = false; f.apply = false; f.toast.mockClear(); f.answered = 0; f.latest = () => device(); });
afterEach(() => { act(() => view.unmount()); vi.unstubAllGlobals(); });
const open = async (screen: React.ReactElement = <Settings />) => { await act(async () => { view = create(screen); }); };
it.each([[undefined, false], ["ai", true]])("sends AI deep links to Privacy & data (%s)", async (section, sent) => {
  f.section = section;
  await open();
  const redirects = view.root.findAll((n) => String(n.type) === "Redirect");
  expect(redirects.length).toBe(sent ? 1 : 0);
  if (sent) expect(redirects[0].props.href).toBe("/privacy-data");
});

it("shows who she is at the top, then Help, each opening its own page", async () => {
  await open();
  expect(titles().slice(0, 2)).toEqual(["Parent", "Help"]);
  await act(async () => rows()[0].props.onPress());
  expect(f.push).toHaveBeenLastCalledWith("/profile");
  await act(async () => rows()[1].props.onPress());
  expect(f.push).toHaveBeenLastCalledWith("/help");
  expect(view.root.findAll((n) => String(n.type) === "Field")).toHaveLength(0);
});
it.each([
  ["with family off", {}, /initials/],
  ["with family on", { spaces: [{ id: "p", kind: "personal" }] }, /who logged what/],
])("asks gently for a missing name %s", async (_, bootstrap, why) => {
  f.name = "  "; f.bootstrap = bootstrap;
  await open();
  expect(rows()[0].props.title).toBe("Add your name");
  expect(rows()[0].props.detail).toMatch(why);
  await act(async () => rows()[0].props.onPress());
  expect(f.push).toHaveBeenLastCalledWith("/profile");
});
const listed = { contacts: {}, care_contacts: { space_id: null, revision: 2, shared: false, people: { entries: [{ id: "doctor", name: "Dr. Sheih", phone: "671-555-0100", call: true, role: "doctor" }], call_sheet: ["doctor"] } } };
it("says the name holds her details only, now that the numbers have their own row", async () => {
  f.bootstrap = listed;
  await open();
  expect(rows()[0].props.detail).toBe("Your details");
});
it("has a People to call row under Help, opening the same list Help's Edit opens", async () => {
  f.bootstrap = listed;
  await open();
  expect(titles().slice(0, 3)).toEqual(["Parent", "Help", "People to call"]);
  expect(rows()[2].props.detail).toBe("On Help and the contraction call sheet");
  await act(async () => rows()[2].props.onPress());
  expect(f.push).toHaveBeenLastCalledWith("/people");
});
it.each([
  ["an API that keeps no list", { contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false } }],
  ["a caregiver with nobody listed", { contacts: {}, spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }],
    care_contacts: { space_id: null, revision: 0, shared: false, people: { entries: [], call_sheet: [] } } }],
])("shows no People to call row for %s", async (_, bootstrap) => {
  f.bootstrap = bootstrap;
  await open();
  expect(titles()).not.toContain("People to call");
});
it("keeps everything that used to be here within reach", async () => {
  f.reminders = { push: true };
  await open();
  expect(titles()).toEqual(expect.arrayContaining(["Reminders", "Notifications", "Privacy & data", "Add a baby profile"]));
  expect(buttons()).toEqual(["Sign out"]);
  await open(<PrivacyData />);
  expect(titles()).toEqual(["Saved changes & recovery"]);
  expect(buttons()).toEqual(expect.arrayContaining(["Read privacy details", "Export my Baby data", "Delete my Baby data", "Delete my entire Håfa account"]));
});
it("shows Sign in again only when sign-in is needed, and it signs in", async () => {
  await open();
  expect(buttons()).not.toContain("Sign in again");
  act(() => view.unmount());
  f.needsSignIn = true;
  await open();
  expect(buttons()).toEqual(["Sign in again", "Sign out"]);
  const button = view.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Sign in again")[0];
  await act(async () => button.props.onPress());
  expect(f.signInAgain).toHaveBeenCalledTimes(1);
  expect(f.signOut).not.toHaveBeenCalled();
});
it("brings waiting changes up to Settings, and only then", async () => {
  await open();
  expect(titles()).not.toContain("Saved changes & recovery");
  f.outbox = [{ id: "1" }];
  await open();
  expect(titles()).toContain("Saved changes & recovery");
});
it("says waiting changes are waiting for sign-in while it can't be reached, not that the phone is online", async () => {
  f.outbox = [{ id: "1" }];
  await open();
  const recovery = () => rows().find((node) => node.props.title === "Saved changes & recovery")!.props.detail;
  expect(recovery()).toMatch(/· Online$/);
  f.signInUnreachable = true;
  await open();
  expect(recovery()).toMatch(/· Waiting for sign-in$/);
});
it("offers Reminders only with the API's flag on", async () => {
  await open();
  expect(titles()).not.toContain("Reminders");
  f.reminders = { push: true };
  await act(async () => { view.update(<Settings />); });
  expect(titles()).toContain("Reminders");
});

it.each([
  ["the flag off", {}, false],
  ["the flag on", { spaces: [{ id: "p", kind: "personal" }] }, true],
  ["this account off the rehearsal's list", { spaces: [{ id: "p", kind: "personal" }], family_available: false }, false],
  ["a family, whatever the list says", { spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "parent" }], family_available: false }, true],
])("offers the Family row rightly with %s", async (_, bootstrap, shown) => {
  f.bootstrap = bootstrap;
  await open();
  expect(titles().includes("Family")).toBe(shown);
});
it.each([
  ["a parent with no baby yet", [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "parent" }], [], true],
  // Each baby opens their overview, which a caregiver may read (D7).
  ["a caregiver with only the family's baby", [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }], [{ id: "b", name: "Noa", space_id: "f" }], true],
  ["a caregiver with no baby to see", [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }], [], false],
  ["a caregiver with a baby of their own", [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }], [{ id: "m", name: "Mine", space_id: "p" }], true],
])("Your little ones for %s", async (_, spaces, children, shown) => {
  f.bootstrap = { spaces, children };
  await open();
  expect(view.root.findAll((n) => String(n.type) === "SettingsGroup" && n.props.title === "Your little ones").length).toBe(shown ? 1 : 0);
});
it("gives a caregiver's baby the caregiver's detail line, and a parent's their own (D7)", async () => {
  f.bootstrap = { spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }], children: [{ id: "b", name: "Noa", space_id: "f" }, { id: "m", name: "Mine", space_id: "p" }] };
  await open();
  expect(rows().filter((n) => ["Noa", "Mine"].includes(n.props.title)).map((n) => [n.props.title, n.props.detail])).toEqual([["Noa", "caregiver line"], ["Mine", undefined]]);
});
describe("Sharing: where her new entries start (#989)", () => {
  const parent = { spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "parent" }] };
  const radios = () => view.root.findAll((n) => String(n.type) === "Choice" && n.props.radio);
  it.each([
    ["a parent in a family", parent, true],
    ["a caregiver", { spaces: [{ id: "p", kind: "personal" }, { id: "f", kind: "family", role: "caregiver" }] }, false],
    ["someone with no family", { spaces: [{ id: "p", kind: "personal" }] }, false],
  ])("is offered to %s", async (_, bootstrap, offered) => {
    f.bootstrap = bootstrap;
    await open();
    expect(radios().map((n) => n.props.label)).toEqual(offered ? ["Family", "Just me"] : []);
  });
  it("starts Shared with family, from an API that doesn't say too, and sends only her change", async () => {
    f.bootstrap = parent;
    await open();
    expect(radios().map((n) => n.props.selected)).toEqual([true, false]);
    await act(async () => radios()[1].props.onPress());
    expect(f.save).toHaveBeenCalledWith({ new_entries_shared: false }, 1);
  });
  it("shows Just me once she's chosen it, and sends nothing for the one already chosen", async () => {
    f.bootstrap = { ...parent, profile: { display_name: "Parent", timezone: "Pacific/Guam", ai_consent: false, new_entries_shared: false } };
    await open();
    expect(radios().map((n) => n.props.selected)).toEqual([false, true]);
    await act(async () => radios()[1].props.onPress());
    expect(f.save).not.toHaveBeenCalled();
    await act(async () => radios()[0].props.onPress());
    expect(f.save).toHaveBeenCalledWith({ new_entries_shared: true }, 1);
  });
});
it.each([[null, false], [1, true]])("with the new Ask at version %s, Privacy & data shows its disclosure: %s", async (version, shown) => {
  f.ask = version;
  await open(<PrivacyData />);
  const words = view.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => [n.props.children].flat().join(" ")).join(" ");
  expect(words.includes("NEW ASK WORDS")).toBe(shown);
  expect(words.includes("relevant authorized Baby records")).toBe(!shown);
});
const choose = async (label: RegExp) => act(async () => { view.root.findAll((n) => String(n.type) === "Choice").find((n) => label.test(n.props.label))!.props.onPress(); });
const allow = async () => act(async () => { f.alert.mock.calls.at(-1)![2].at(-1).onPress(); });
describe("a permission change sends only itself", () => {
  it("withdrawing", async () => {
    f.consent = true; f.auto = true;
    await open(<PrivacyData />);
    await choose(/^Allow my selected/);
    expect(f.save).toHaveBeenCalledWith({ ai_consent: false, auto_process_shares: false }, 1);
  });
  it("allowing, with the version she read", async () => {
    f.ask = 2;
    await open(<PrivacyData />);
    await choose(/^Allow my selected/);
    await allow();
    expect(f.save).toHaveBeenCalledWith({ ai_consent: true, acknowledge_ai_consent_version: 2 }, 1);
  });
  it.each([[false, true], [true, false]])("automatic posts from %s", async (auto, enabled) => {
    f.consent = true; f.auto = auto;
    await open(<PrivacyData />);
    await choose(/^Automatically organize/);
    if (enabled) await allow();
    expect(f.save).toHaveBeenCalledWith({ auto_process_shares: enabled }, 1);
  });
});

describe("Ask's reviewed changes are a permission of their own (#1214)", () => {
  const offer = (changes: object = {}) => ({ ask_actions: { consent_version: 1, granted: false, offered: true, state: "1.1.1", ...changes } });
  const changes = () => view.root.findAll((n) => String(n.type) === "Choice").find((n) => /^Let Ask prepare changes/.test(n.props.label));
  const tap = async () => act(async () => { changes()!.props.onPress(); });
  type Shown = { bootstrap: { ask_actions?: { granted: boolean; state?: string } } };
  const after = () => (f.stored ?? device()) as Shown;
  beforeEach(() => { f.apply = true; });
  it("is not offered unless the API offers it to this build", async () => {
    f.consent = true; f.ask = 1;
    await open(<PrivacyData />);
    expect(changes()).toBeUndefined();
  });
  it("waits for AI processing, and says manual logging still works", async () => {
    f.bootstrap = offer();
    await open(<PrivacyData />);
    expect(changes()!.props).toMatchObject({ disabled: true, selected: false });
    expect(changes()!.props.detail).toMatch(/Manual logging always works/);
  });
  it.each([[false, 0], [true, 1]])("grants only after its own disclosure is accepted (%s)", async (accepted, calls) => {
    f.consent = true; f.ask = 1; f.bootstrap = offer();
    f.confirmActions.mockResolvedValueOnce(accepted);
    await open(<PrivacyData />);
    await tap();
    expect(f.grant).toHaveBeenCalledTimes(calls);
    // Its own wording and the state it opened on: never a version echoed from the API.
    if (accepted) expect(f.grant).toHaveBeenCalledWith("1.1.1", 1);
    // Never through the answers' acknowledgment.
    expect(f.save).not.toHaveBeenCalled();
    if (accepted) expect(after().bootstrap.ask_actions).toEqual({ consent_version: 1, granted: true, offered: true, state: "1.1.2" });
  });
  it.each([
    ["newer wording than this build shows", { consent_version: 2 }],
    ["paused, with nothing saved", { offered: false }],
    ["no state to grant against", { state: undefined }],
  ])("can't grant %s", async (_, changes_) => {
    f.consent = true; f.bootstrap = offer(changes_);
    await open(<PrivacyData />);
    expect(changes()!.props.disabled).toBe(true);
    await tap();
    expect(f.confirmActions).not.toHaveBeenCalled();
    expect(f.grant).not.toHaveBeenCalled();
  });
  it.each([{ offered: false }, { state: undefined }, { consent_version: 2 }])("skips answers review for unavailable changes %o", async overrides => {
    f.consent = true; f.bootstrap = offer(overrides); f.needsAck = true;
    await open(<PrivacyData />);
    expect(view.root.findAll(n => n.props.title === "Review Ask's answers")).toHaveLength(0);
  });
  it.each([
    ["the state moved on", () => { f.bootstrap = offer({ state: "1.1.9" }); }],
    ["AI was turned off", () => { f.consent = false; }],
    ["the account changed", () => { f.lease = 1; }],
    ["a new generation", () => { f.bootstrap = { ...offer(), generation: 2 }; }],
    ["answers need review again", () => { f.needsAck = true; }],
  ])("sends nothing if, while she read it, %s", async (_, change) => {
    f.consent = true; f.bootstrap = offer();
    f.confirmActions.mockImplementationOnce(async () => { change(); return true; });
    await open(<PrivacyData />);
    await tap();
    expect(f.grant).not.toHaveBeenCalled();
    expect(f.commits).toHaveLength(0);
    expect(f.toast).toHaveBeenCalledWith("This permission changed. Review it again before allowing changes.");
  });
  it("opens one disclosure at a time, and nothing else sends while it's open", async () => {
    f.consent = true; f.bootstrap = offer();
    let answer!: (allowed: boolean) => void;
    f.confirmActions.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await open(<PrivacyData />);
    await tap();
    expect(changes()!.props.disabled).toBe(true);
    await tap();
    await act(async () => { view.root.findAll((n) => String(n.type) === "Choice").find((n) => /^Allow my selected/.test(n.props.label))!.props.onPress(); });
    expect(f.confirmActions).toHaveBeenCalledTimes(1);
    expect(f.save).not.toHaveBeenCalled();
    await act(async () => { answer(true); });
    expect(f.grant).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["revoked on another phone", { granted: false, state: "1.1.3" }, {}],
    ["AI turned off on another phone", { granted: false, state: "1.2.3" }, { consent: false }],
  ])("a grant's late answer doesn't undo what was %s and synced in meanwhile", async (_, synced, profile) => {
    f.consent = true; f.bootstrap = offer();
    f.grant.mockImplementationOnce(async () => {
      f.stored = { ...device(), bootstrap: { ...device().bootstrap, profile: { ...device().bootstrap.profile, ai_consent: !("consent" in profile) },
        ask_actions: { ...offer().ask_actions, ...synced } } };
      f.answered++;
      return { consent_version: 1, granted: true, offered: true, state: "1.1.2" };
    });
    await open(<PrivacyData />);
    await tap();
    expect(after().bootstrap.ask_actions).toMatchObject(synced);
    expect(f.sync).toHaveBeenCalled();
    expect(f.toast).not.toHaveBeenCalled();
  });
  it("a paused revoke's answer leaves a grant that synced in while it was out", async () => {
    f.consent = true; f.bootstrap = offer({ granted: true, offered: false });
    f.revoke.mockImplementationOnce(async () => {
      f.stored = { ...device(), bootstrap: { ...device().bootstrap, ask_actions: { ...offer().ask_actions, granted: true, state: "1.1.5" } } };
      f.answered++;
      return { granted: false };
    });
    await open(<PrivacyData />);
    await tap();
    expect(after().bootstrap.ask_actions).toMatchObject({ granted: true, state: "1.1.5" });
  });
  it("while answers need review, offers that review instead of a grant, and still takes a saved grant back", async () => {
    f.consent = true; f.ask = 2; f.needsAck = true; f.bootstrap = offer();
    await open(<PrivacyData />);
    expect(changes()!.props.disabled).toBe(true);
    expect(changes()!.props.detail).toMatch(/Review what Ask's answers use first/);
    await tap();
    expect(f.confirmActions).not.toHaveBeenCalled();
    const review = view.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Review Ask's answers")!;
    await act(async () => { review.props.onPress(); });
    expect(f.acknowledge).toHaveBeenCalledTimes(1);
    act(() => view.unmount());
    f.bootstrap = offer({ granted: true });
    await open(<PrivacyData />);
    expect(changes()!.props).toMatchObject({ disabled: false, selected: true });
    expect(buttons()).not.toContain("Review Ask's answers");
    await tap();
    expect(f.revoke).toHaveBeenCalledWith(1);
  });
  it.each([
    ["ask_actions_review", 422],
    ["ask_actions_unavailable", 403],
  ])("refused (%s): rereads the account and doesn't ask again", async (code, status) => {
    f.consent = true; f.bootstrap = offer();
    f.grant.mockRejectedValueOnce(new ApiError("words", status, false, undefined, code));
    await open(<PrivacyData />);
    await tap();
    expect(f.confirmActions).toHaveBeenCalledTimes(1);
    expect(f.sync).toHaveBeenCalled();
    expect(f.commits).toHaveLength(0);
  });
  it("refused as changed since she read it: no retry and no second disclosure, and it rereads what's true", async () => {
    f.consent = true; f.bootstrap = offer();
    f.grant.mockRejectedValueOnce(new ApiError("This permission changed. Review it again before allowing changes.", 409, false, undefined, "ask_actions_changed"));
    await open(<PrivacyData />);
    await tap();
    expect(f.grant).toHaveBeenCalledTimes(1);
    expect(f.confirmActions).toHaveBeenCalledTimes(1);
    expect(f.sync).toHaveBeenCalled();
    expect(f.commits).toHaveLength(0);
  });
  it("a grant answer set aside for a later change on this phone changes nothing here", async () => {
    f.consent = true; f.bootstrap = offer();
    f.grant.mockRejectedValueOnce(new ApiError("A newer change to this permission was made.", 409, true, undefined, "ask_actions_superseded"));
    await open(<PrivacyData />);
    await tap();
    expect(f.commits).toHaveLength(0);
    expect(f.sync).toHaveBeenCalledOnce();
  });
  it("rereads after a superseded AI change without saving or claiming success", async () => {
    f.consent = true; f.bootstrap = offer();
    f.save.mockRejectedValueOnce(new ApiError("A newer change was made.", 409, true, undefined, "ask_actions_superseded"));
    await open(<PrivacyData />);
    await choose(/^Allow my selected/);
    expect(f.sync).toHaveBeenCalledOnce();
    expect(f.commits).toHaveLength(0);
    expect(f.toast).not.toHaveBeenCalled();
  });
  it("takes it back without asking, leaving AI and answers on", async () => {
    f.consent = true; f.bootstrap = offer({ granted: true });
    f.revoke.mockResolvedValueOnce({ consent_version: 1, granted: false, offered: true, state: "1.1.3" });
    await open(<PrivacyData />);
    expect(changes()!.props.selected).toBe(true);
    await tap();
    expect(f.confirmActions).not.toHaveBeenCalled();
    expect(f.revoke).toHaveBeenCalledWith(1);
    expect(f.save).not.toHaveBeenCalled();
    expect(after().bootstrap.ask_actions).toMatchObject({ granted: false, state: "1.1.3" });
  });
  it.each([
    ["paused or not on the list", { offered: false }],
    ["in wording this build doesn't show", { consent_version: 2, offered: false }],
  ])("takes back a saved grant while %s, and then has nothing to show", async (_, changes_) => {
    f.consent = true; f.bootstrap = offer({ granted: true, ...changes_ });
    await open(<PrivacyData />);
    expect(changes()!.props).toMatchObject({ disabled: false, selected: true });
    expect(changes()!.props.detail).toMatch(/You can still turn this off/);
    await tap();
    expect(f.revoke).toHaveBeenCalledWith(1);
    expect(f.grant).not.toHaveBeenCalled();
    expect(after().bootstrap.ask_actions).toBeUndefined();
  });
  // The three orderings an independent review found, each in both arrival orders (#1214).
  const synced = (bootstrap: object) => { f.stored = { ...device(), bootstrap: { ...device().bootstrap, ...bootstrap } }; f.answered++; };
  const aiSwitch = () => view.root.findAll((n) => String(n.type) === "Choice").find((n) => /^Allow my selected/.test(n.props.label))!;
  it.each([["after", true], ["before", false]])("a grant held while the rollout paused and another phone revoked: sync lands %s it", async (_, syncedFirst) => {
    f.consent = true; f.bootstrap = offer();
    f.grant.mockImplementationOnce(async () => {
      // Paused and revoked elsewhere: bootstrap leaves Ask's changes out altogether.
      if (syncedFirst) synced({ ask_actions: undefined });
      return { consent_version: 1, granted: true, offered: true, state: "1.1.2" };
    });
    await open(<PrivacyData />);
    await tap();
    if (syncedFirst) {
      expect(after().bootstrap.ask_actions).toBeUndefined();
      expect(f.toast).not.toHaveBeenCalled();
      expect(f.sync).toHaveBeenCalledTimes(1);
    } else {
      // Nothing newer on this phone: the grant stands until the next sync (whose order the API checks) says otherwise.
      expect(after().bootstrap.ask_actions).toMatchObject({ granted: true, state: "1.1.2" });
      expect(f.toast).toHaveBeenCalledWith("Ask can prepare changes for you to review.");
    }
    expect(f.grant).toHaveBeenCalledTimes(1);
  });
  it("a grant's answer still lands over a bootstrap read before it", async () => {
    f.consent = true; f.bootstrap = offer();
    f.grant.mockImplementationOnce(async () => { synced({ ask_actions: offer().ask_actions }); return { consent_version: 1, granted: true, offered: true, state: "1.1.2" }; });
    await open(<PrivacyData />);
    await tap();
    expect(after().bootstrap.ask_actions).toMatchObject({ granted: true, state: "1.1.2" });
    expect(f.toast).toHaveBeenCalledWith("Ask can prepare changes for you to review.");
  });
  it.each([["after", true], ["before", false]])("AI off held while another phone turned AI on and allowed changes: sync lands %s it", async (_, syncedFirst) => {
    f.consent = true; f.bootstrap = offer({ granted: false });
    f.save.mockImplementationOnce(async (change: object) => {
      if (syncedFirst) synced({ profile: { ...device().bootstrap.profile, ai_consent: true, ai_consent_version: 1 }, ask_actions: { ...offer().ask_actions, granted: true, state: "1.3.4" } });
      return { ...device().bootstrap.profile, ...change };
    });
    await open(<PrivacyData />);
    await act(async () => { aiSwitch().props.onPress(); });
    if (syncedFirst) {
      expect(after().bootstrap).toMatchObject({ profile: { ai_consent: true }, ask_actions: { granted: true, state: "1.3.4" } });
      expect(f.toast).not.toHaveBeenCalled();
      expect(f.sync).toHaveBeenCalledTimes(1);
    } else {
      expect(after().bootstrap).toMatchObject({ profile: { ai_consent: false }, ask_actions: { granted: false } });
      expect(f.toast).toHaveBeenCalledWith("AI permission removed.");
    }
    expect(f.save).toHaveBeenCalledTimes(1);
  });
  it("AI on held while another phone turned it off lands nowhere, and never grants Ask's changes", async () => {
    f.consent = false; f.bootstrap = offer({ granted: false });
    f.save.mockImplementationOnce(async (change: object) => {
      synced({ profile: { ...device().bootstrap.profile, ai_consent: false } });
      return { ...device().bootstrap.profile, ...change };
    });
    f.alert.mockImplementationOnce((_t: string, _b: string, buttons: { text: string; onPress?: () => void }[]) => buttons.find((x) => x.text === "Allow processing")!.onPress!());
    await open(<PrivacyData />);
    await act(async () => { aiSwitch().props.onPress(); });
    expect(after().bootstrap).toMatchObject({ profile: { ai_consent: false }, ask_actions: { granted: false } });
    expect(f.toast).not.toHaveBeenCalled();
    expect(f.sync).toHaveBeenCalledTimes(1);
  });
  it("uses the refreshed state on the first grant after enabling AI", async () => {
    f.bootstrap = offer({ state: "1.0.0" });
    f.ask = 1;
    await open(<PrivacyData />);
    await choose(/^Allow my selected/);
    await allow();
    expect(after().bootstrap.ask_actions?.state).toBeUndefined();
    expect(f.sync).toHaveBeenCalledOnce();
    await tap();
    expect(f.confirmActions).not.toHaveBeenCalled();
    f.stored = { ...device(), bootstrap: { ...device().bootstrap, ...offer({ state: "1.1.0" }) } };
    await act(async () => { view.update(<PrivacyData />); });
    await tap();
    expect(f.grant).toHaveBeenCalledWith("1.1.0", 1);
  });
  it("drops the withdrawal-only row when AI is turned off", async () => {
    f.consent = true; f.bootstrap = offer({ offered: false, granted: true });
    await open(<PrivacyData />);
    await choose(/^Allow my selected/);
    expect(after().bootstrap.ask_actions).toBeUndefined();
  });
  it("turning AI off turns it off on this phone too", async () => {
    f.consent = true; f.bootstrap = offer({ granted: true });
    await open(<PrivacyData />);
    await act(async () => { view.root.findAll((n) => String(n.type) === "Choice").find((n) => /^Allow my selected/.test(n.props.label))!.props.onPress(); });
    expect(after().bootstrap.ask_actions!.granted).toBe(false);
  });
});

it("keeps held-only recovery visible and warns before sign-out", async () => {
  f.held = [{ id: "held", draft: {} }];
  await act(async () => { view = create(<Settings />); });
  expect(rows().find((n) => n.props.title === "Saved changes & recovery")!.props.detail).toContain("1 unfinished draft");
  await act(async () => view.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Sign out")[0].props.onPress());
  expect(f.alert).toHaveBeenCalledWith("You have changes on this device", expect.stringContaining("unfinished drafts"), expect.any(Array));
});

it.each([1, -1])("warns about waiting shares before Settings sign-out (%s)", async count => {
  f.waiting = count; await open();
  if (count > 0) expect(rows().find(n => n.props.title === "Saved changes & recovery")!.props.detail).toContain("1 share waiting");
  const before = f.signOut.mock.calls.length;
  await act(async () => { await view.root.findAll(n => String(n.type) === "Button" && n.props.title === "Sign out")[0].props.onPress(); });
  expect(f.signOut.mock.calls).toHaveLength(before);
  expect(f.alert.mock.calls.at(-1)![1]).toContain(count > 0 ? "shares waiting here will be removed" : "Any shares waiting");
  expect(f.alert.mock.calls.at(-1)![2].some((b: any) => b.text === "Review changes")).toBe(true);
});
it("warns about both held work and waiting shares", async () => {
  f.waiting = 1; f.held = [{ id: "held" }]; await open();
  const row = rows().find(n => n.props.title === "Saved changes & recovery")!;
  expect(row.props.detail).toContain("1 unfinished draft"); expect(row.props.detail).toContain("1 share waiting");
  await act(async () => { await view.root.findAll(n => String(n.type) === "Button" && n.props.title === "Sign out")[0].props.onPress(); });
  expect(f.alert.mock.calls.at(-1)![1]).toContain("unfinished drafts");
  expect(f.alert.mock.calls.at(-1)![1]).toContain("shares waiting here will be removed");
});
it("keeps waiting-share warnings on the moved delete controls", async () => {
  f.waiting = 2; await open(<PrivacyData />);
  await act(async () => { await view.root.findAll(n => String(n.type) === "Button" && n.props.title === "Delete my Baby data")[0].props.onPress(); });
  expect(f.alert.mock.calls.at(-1)![1]).toContain("2 shares waiting here will be removed");
});

it.each([2, -1])("passes the share-removal warning to Delete account (%s)", async count => {
  f.waiting = count; await open(<PrivacyData />);
  await act(async () => { await view.root.findAll(n => String(n.type) === "Button" && n.props.title === "Delete my entire Håfa account")[0].props.onPress(); });
  expect(f.confirmDelete).toHaveBeenCalledExactlyOnceWith(expect.any(Function), count < 0 ? "Any shares waiting on this phone will be removed." : "2 shares waiting here will be removed.");
});
it("counts widget taps that haven't sent as work to review before sign-out", async () => {
  care.taps = 1; await open();
  expect(rows().some((n) => n.props.title === "Saved changes & recovery")).toBe(true);
  const before = f.signOut.mock.calls.length;
  await act(async () => { await view.root.findAll(n => String(n.type) === "Button" && n.props.title === "Sign out")[0].props.onPress(); });
  expect(f.signOut.mock.calls).toHaveLength(before);
  expect(f.alert.mock.calls.at(-1)![0]).toBe("You have changes on this device");
  expect(f.alert.mock.calls.at(-1)![2].some((b: any) => b.text === "Review changes")).toBe(true);
  care.taps = 0;
});
it("says how many widget taps wait in the recovery row, not \"0 pending changes\"", async () => {
  care.taps = 1; await open();
  const detail = rows().find((n) => n.props.title === "Saved changes & recovery")!.props.detail;
  expect(detail).toMatch(/^1 widget tap · /);
  expect(detail).not.toContain("0 pending changes");
  care.taps = 0;
});
it("warns at sign-out when the widget queue couldn't be checked, rather than counting it as empty", async () => {
  care.taps = null; await open();
  expect(rows().find((n) => n.props.title === "Saved changes & recovery")!.props.detail).toContain("couldn't check widget taps");
  const before = f.signOut.mock.calls.length;
  await act(async () => { await view.root.findAll(n => String(n.type) === "Button" && n.props.title === "Sign out")[0].props.onPress(); });
  expect(f.signOut.mock.calls).toHaveLength(before);
  expect(f.alert.mock.calls.at(-1)![1]).toContain("couldn't check widget taps");
  care.taps = 0;
});
it("fences the privacy export from the tap, reading the server inside it", async () => {
  f.exportFile.mockClear(); f.exported.mockClear();
  await open(<PrivacyData />);
  await act(async () => view.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Export my Baby data")!.props.onPress());
  expect(f.exportFile).toHaveBeenCalledWith(expect.any(Function), f.latest, "me");
  expect(f.exported).not.toHaveBeenCalled();
  await f.exportFile.mock.calls[0][0]();
  expect(f.exported).toHaveBeenCalled();
});

it("offers Recently Deleted with no baby, only from an API that keeps deletes, and opens it", async () => {
  await open();
  expect(titles()).not.toContain("Recently Deleted");
  f.bootstrap = { recently_deleted: { days: 21 }, children: [] };
  await act(async () => { view.update(<Settings />); });
  const row = rows().find((node) => node.props.title === "Recently Deleted")!;
  expect(row.props.detail).toBe("Kept 21 days, then erased");
  row.props.onPress();
  expect(f.push).toHaveBeenCalledWith("/recently-deleted");
});
