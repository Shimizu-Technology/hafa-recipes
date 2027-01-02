import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BabyRecord } from "./models";

const m = vi.hoisted(() => ({ rows: [] as unknown[], reads: [] as unknown[], push: vi.fn(), doctor: { name: "Dr. Cruz", phone: "671-555-0101" } as object | undefined, opened: undefined as string[] | undefined, commit: vi.fn(), fontScale: 1, others: [] as object[] }));
vi.mock("react-native", () => ({ View: "View", Linking: { openURL: vi.fn() }, useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ units: undefined, commit: m.commit, state: { doctorOpened: m.opened, bootstrap: { profile: { timezone: "Pacific/Guam" }, children: [{ id: "juniper", name: "Juniper", revision: 1, birth_date: "2026-10-01", details: { doctor: m.doctor } }, ...m.others] } } }) }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: unknown) => { m.reads.push(options); return { all: m.rows }; } }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Icon: "Icon", PressTarget: "PressTarget", useColors: () => ({}), useToast: () => vi.fn() }));
import { EntryDoctorLine } from "../components/doctor-line";
import { TodayDoctorLines, useDoctorLines } from "../components/today-doctor-lines";
import { babyFeverCallLine, babyFeverCallUrl, spitUpCallLine, spitUpCallTitle, spitUpErLine, spitUpErSource, spitUpFeedWarning, spitUpSource, stoolLines, stoolUrl, vomitingSource } from "./medical-wording";

const row = (id: string, kind: string, data: object) => ({ id, kind, data, child_id: "juniper", occurred_at: "2026-11-10T01:00:00Z", title: "", body: "" }) as unknown as BabyRecord;
const white = row("d", "diaper", { type: "dirty", color: "white" }), hot = row("t", "temperature", { value: 101, unit: "f" });
let renderer: ReactTestRenderer;
const all = (type: string) => renderer.root.findAll((node) => String(node.type) === type);
const words = () => all("Copy").map((node) => [node.props.children].flat().join("")), sources = () => all("MedicalSource").map((node) => node.props.url), buttons = () => all("Button").map((node) => node.props.title);
const draw = (one: React.ReactElement) => act(async () => { renderer = create(one); });
let arrivals = 0, waiting: string[] = [];
function Page() {
  const doctor = useDoctorLines("2026-11-10", false);
  arrivals = doctor.arrivals; waiting = doctor.waiting.map((one) => `${one.id}:${one.words}`);
  return <TodayDoctorLines entries={doctor.entries} now={new Date("2026-11-10T03:00:00Z")} />;
}
const today = () => draw(<Page />);
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.rows = []; m.reads = []; m.opened = undefined; m.fontScale = 1; m.push.mockClear(); m.commit.mockReset().mockImplementation(async (change: (state: { doctorOpened?: string[] }) => { doctorOpened?: string[] }) => { m.opened = change({ doctorOpened: m.opened }).doctorOpened; }); });
afterEach(async () => { await act(async () => renderer.unmount()); vi.unstubAllGlobals(); });

it("shows an entry's line on its own page with the source and the baby's doctor, and nothing on any other", async () => {
  await draw(<EntryDoctorLine record={white} />);
  expect(words()).toContain(stoolLines.white);
  expect(sources()).toEqual([stoolUrl]);
  // Help stays beside the number, never in its place.
  expect(buttons()).toEqual(["Call Dr. Cruz\n671-555-0101", "Open Help"]);
  await act(async () => renderer.update(<EntryDoctorLine record={{ ...white, child_id: null }} />));
  expect(buttons()).toEqual(["Open Help"]);
  await act(async () => renderer.update(<EntryDoctorLine record={hot} />));
  expect(words()).toContain(babyFeverCallLine);
  await act(async () => renderer.update(<EntryDoctorLine record={row("d", "diaper", { type: "dirty", color: "green" })} />));
  expect(renderer.toJSON()).toBeNull();
});
it("leads Today with each line, its source and the entry it's about, with the doctor's number once", async () => {
  m.rows = [white, hot];
  await today();
  expect(m.reads[0]).toEqual({ kinds: ["temperature", "diaper", "spit_up"], child: null, occurred_from: "2026-11-07T14:00:00.000Z", skip: false, pages: 3, limit: 300 });
  expect(words()).toEqual(expect.arrayContaining([babyFeverCallLine, stoolLines.white]));
  expect(sources()).toEqual([babyFeverCallUrl, stoolUrl]);
  expect(buttons()).toEqual(["Call Dr. Cruz\n671-555-0101"]);
  const links = all("PressTarget");
  expect(links.map((node) => node.props.accessibilityLabel)).toEqual([expect.stringMatching(/^Temperature · 101 °F, /), expect.stringMatching(/^Diaper · Poo · White, /)]);
  await act(async () => links[1].props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "d" } });
});
it("takes no room on Today with nothing to say", async () => {
  m.rows = [row("d", "diaper", { type: "dirty", color: "yellow" })];
  await today();
  expect(renderer.toJSON()).toBeNull();
});
it("counts one the other parent just logged as new, and one corrected away as not", async () => {
  m.rows = [];
  await today();
  expect(arrivals).toBe(0);
  m.rows = [white];
  await act(async () => renderer.update(<Page />));
  expect([arrivals, waiting]).toEqual([1, [`d:${stoolLines.white}`]]);
  m.rows = [];
  await act(async () => renderer.update(<Page />));
  // Undone while another page covered Today: coming back has nothing to announce.
  expect([arrivals, renderer.toJSON(), waiting]).toEqual([1, null, []]);
});
it("has nothing new to say about one she's opened or undone, and still says the other parent's, whichever came first", async () => {
  const bled = row("s", "spit_up", { type: "spit_up", size: "small", blood: true }), mine = `s:${spitUpCallTitle}`, theirs = `d:${stoolLines.white}`;
  const show = async (...rows: BabyRecord[]) => { m.rows = rows; await act(async () => renderer.update(<Page />)); };
  for (const order of [[[white, bled]], [[white], [white, bled]], [[bled], [white, bled]]]) {
    m.rows = []; m.opened = undefined;
    await today();
    for (const rows of order) await show(...rows);
    expect([...waiting].sort()).toEqual([theirs, mine].sort());
    m.opened = ["s:blood"];
    await show(white, bled);
    expect(waiting).toEqual([theirs]);
    m.opened = undefined;
    await show(white);
    expect(waiting).toEqual([theirs]);
    await act(async () => renderer.unmount());
  }
  await today();
});
it("is a row once she's opened the entry on this phone, with what to do still said, and whole again if it comes to say something else", async () => {
  await draw(<EntryDoctorLine record={white} />);
  expect(m.opened).toEqual(["d:white"]);
  await act(async () => renderer.update(<EntryDoctorLine record={white} />));
  expect(m.commit).toHaveBeenCalledOnce();
  await act(async () => renderer.unmount());
  m.rows = [white, hot];
  await today();
  // The fever, not opened yet, keeps its card and its number.
  expect(words()).toEqual(expect.arrayContaining([babyFeverCallLine, stoolLines.white]));
  expect(sources()).toEqual([babyFeverCallUrl]);
  expect(buttons()).toEqual(["Call Dr. Cruz\n671-555-0101"]);
  expect(all("PressTarget")[0].props.accessibilityLabel).toMatch(/^Temperature/);
  expect(all("PressTarget")[1].props.accessibilityLabel).toMatch(/^White poop needs your baby’s doctor\. Call now\. Diaper · Poo · White, /);
  m.rows = [row("d", "diaper", { type: "dirty", color: "red" })];
  await act(async () => renderer.update(<Page />));
  expect(words()).toContain(stoolLines.red);
  expect(sources()).toEqual([stoolUrl]);
});
it("puts the number under its button, and Help under that, at the largest text", async () => {
  m.fontScale = 3.1;
  await draw(<EntryDoctorLine record={white} />);
  expect(buttons()).toEqual(["Call Dr. Cruz", "Open Help"]);
  expect(words()).toContain("671-555-0101");
});
it("says whose doctor it is with another baby, or when the button alone would only say Call", async () => {
  const saved = m.doctor;
  await draw(<EntryDoctorLine record={white} />);
  expect(words()).not.toContain("Juniper’s doctor");
  m.others = [{ id: "wren", name: "Wren", revision: 1, birth_date: "2026-10-01" }];
  await act(async () => renderer.update(<EntryDoctorLine record={{ ...white }} />));
  expect(words()).toContain("Juniper’s doctor");
  Object.assign(m, { others: [], fontScale: 3.1, doctor: { phone: "671-555-0101" } });
  await act(async () => renderer.update(<EntryDoctorLine record={{ ...white }} />));
  expect([buttons(), words().includes("Juniper’s doctor")]).toEqual([["Call", "Open Help"], true]);
  m.doctor = saved;
});
it("ends a fever's row in a full stop before whose it is, so VoiceOver pauses", async () => {
  m.rows = [hot];
  m.opened = ["t:fever"];
  await today();
  expect(all("PressTarget")[0].props.accessibilityLabel).toMatch(/^Call your pediatrician now\. Temperature/);
});
it("carries a bloody spit-up on Today with the doctor's number, then as a row, and on its own page for as long as it says so", async () => {
  const bloody = row("s", "spit_up", { type: "spit_up", size: "most", blood: true });
  m.rows = [bloody];
  await today();
  expect(words()).toEqual(expect.arrayContaining([spitUpCallTitle, spitUpCallLine]));
  expect(words()).not.toContain(spitUpErLine);
  expect([sources(), buttons()]).toEqual([[spitUpSource], ["Call Dr. Cruz\n671-555-0101", "Open Help"]]);
  expect(all("PressTarget")[0].props.accessibilityLabel).toMatch(/^Spit-up · Most of the feed · Blood, /);
  await act(async () => renderer.unmount());
  await draw(<EntryDoctorLine record={bloody} />);
  expect(words()).toEqual(expect.arrayContaining([spitUpCallTitle, spitUpCallLine, spitUpFeedWarning]));
  expect(buttons()).toEqual(["Call Dr. Cruz\n671-555-0101", "Open Help"]);
  await act(async () => renderer.unmount());
  await today();
  expect([buttons(), all("PressTarget")[0].props.accessibilityLabel]).toEqual([[], expect.stringMatching(/^Call your pediatrician now\. Spit-up · Most of the feed · Blood, /)]);
  // Blood unticked by mistake-fixing, or the entry deleted.
  m.rows = [{ ...bloody, data: { type: "spit_up", size: "most" } }];
  await act(async () => renderer.update(<Page />));
  expect(renderer.toJSON()).toBeNull();
});
it("says where to go for green, with the page that says so", async () => {
  m.rows = [row("s", "spit_up", { type: "spit_up", size: "small", bile: true })];
  await today();
  expect(words()).toEqual(expect.arrayContaining([spitUpErLine, spitUpCallLine]));
  expect(sources()).toEqual([spitUpErSource, vomitingSource]);
});
