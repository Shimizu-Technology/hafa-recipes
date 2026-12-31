import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ opened: [] as string[], alerts: [] as { title: string; buttons: { text: string; onPress?: () => void }[] }[], fail: false, toasts: [] as string[], fontScale: 1, width: 320 }));
vi.mock("react-native", () => ({
  Text: "Text", View: "View", useWindowDimensions: () => ({ fontScale: scope.fontScale, width: scope.width }),
  Linking: { openURL: async (url: string) => { if (scope.fail) throw Error("no"); scope.opened.push(url); } },
  Alert: { alert: (title: string, _body: unknown, buttons: { text: string; onPress?: () => void }[]) => { scope.alerts.push({ title, buttons }); } },
}));
vi.mock("@/lib/ask-sources", async () => await import("./ask-sources"));
vi.mock("@/components/ui", () => ({}));
vi.mock("../components/ui", () => ({
  Button: "Button", Copy: "Copy", Field: "Field", Grouped: "Grouped", Icon: "Icon", PressTarget: "PressTarget", Row: "Row", Section: "Section",
  fonts: { semibold: "semibold" }, useColors: () => ({ accentText: "clay", surface: "surface", muted: "muted" }),
  useToast: () => (message: string) => scope.toasts.push(message),
}));
import { AnswerText, RICH_ANSWER_LABELS, WebSources, dayRowLayout, dayRowParts } from "../components/ask-answer";
import { AskHistory } from "../components/ask-history";
import richContract from "./ask-rich-vectors.json";
// Every rich reply the API's layout tests publish (the same file as the API's layout PR).
import published from "./ask-layout-replies.json";
// Regenerate after a change to the API's day lines: python3 -I scripts/ask-day-lines.py ../api/app/domains/baby/ask_layout.py > lib/ask-day-lines.json
import apiLines from "./ask-day-lines.json";
import { answerParts, askV2Active, openableSources, openableUrl } from "./ask-sources";
import type { WebSource } from "./models";
import { trackers } from "./trackers";

const cdc: WebSource = { url: "https://www.cdc.gov/sleep", title: "Safe sleep", domain: "www.cdc.gov", ref: "S1" };
const aap: WebSource = { url: "https://www.aap.org/x", title: "Sleep", domain: "www.aap.org", ref: "S2" };
let renderer: ReactTestRenderer | undefined;
const mount = async (element: React.ReactElement) => { await act(async () => { renderer = create(element); }); };
const labels = () => renderer!.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => n.props.children);
const rows = () => renderer!.root.findAll((n) => (n.type as unknown) === "Row");
beforeEach(() => { vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.opened = []; scope.alerts = []; scope.fail = false; scope.toasts = []; scope.fontScale = 1; scope.width = 320; });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("only opens real web links", () => {
  expect(openableUrl("https://www.cdc.gov/x")).toBe(true);
  expect(openableUrl("javascript:alert(1)")).toBe(false);
  expect(openableUrl("tel:911")).toBe(false);
  expect(openableUrl("https://evil.example\\@cdc.gov/x")).toBe(false);
  expect(openableUrl("https://www.cdc.gov/a\u0000b")).toBe(false);
  expect(openableUrl("https://www.cdc.gov/a\tb")).toBe(false);
  expect(openableSources([{ ...cdc, url: "javascript:alert(1)" }])).toEqual([]);
});

it("numbers references by the sources shown and drops any it can't link", () => {
  expect(answerParts("Back to sleep [S1] and [S9].", [cdc])).toEqual([
    { text: "Back to sleep " }, { text: "[1]", url: cdc.url }, { text: " and " }, { text: "." },
  ]);
  expect(answerParts("See https://www.cdc.gov/x today", [])).toEqual([{ text: "See " }, { text: "https://www.cdc.gov/x", url: "https://www.cdc.gov/x" }, { text: " today" }]);
  expect(answerParts("No links here")).toEqual([{ text: "No links here" }]);
});

it("draws a Markdown answer over its older forms, with its sources still tappable", async () => {
  await mount(<AnswerText text="plain" richText="- rich" markdown={"## Sleep\n\n**On her back** [S1] [S7]\n\n1. Flat"} sources={[cdc]} />);
  const words = (node: { children: unknown[] }): string => node.children.map((child) => typeof child === "string" ? child : words(child as { children: unknown[] })).join("");
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => words(n as never))).toEqual(["Sleep", "On her back [1] ", "1.", "Flat"]);
  const [link] = renderer!.root.findAll((n) => (n.type as unknown) === "Text" && n.props.accessibilityRole === "link");
  await act(async () => link.props.onPress());
  expect(scope.opened).toEqual([cdc.url]);
});

it("uses the new Ask only once this version is accepted", () => {
  const bootstrap = (version: number | null, acknowledged?: number, consent = true) => ({ generation: 1, children: [], ai_available: true, ask_consent_version: version,
    profile: { display_name: "", timezone: "UTC", ai_consent: consent, ai_consent_version: acknowledged } });
  expect(askV2Active(bootstrap(1, 1))).toBe(true);
  expect(askV2Active(bootstrap(2, 1))).toBe(false);
  expect(askV2Active(bootstrap(null, 1))).toBe(false);
  expect(askV2Active(bootstrap(1, 1, false))).toBe(false);
});

it("tapping a reference in the answer opens its page", async () => {
  await mount(<AnswerText text="Back to sleep [S1]." sources={[cdc]} />);
  const link = renderer!.root.findAll((n) => n.props.accessibilityRole === "link")[0];
  expect(link.props.children).toBe("[1]");
  await act(async () => link.props.onPress());
  expect(scope.opened).toEqual([cdc.url]);
});

it("lays out paragraphs, indented bullets, bold labels and a quiet caveat", async () => {
  const caveat = "This only reflects what’s logged in the app.";
  await mount(<AnswerText text="Plain fallback" sources={[cdc]} richText={
    `Here’s what’s logged for Juniper.\n\n- **Feeds**: Two bottles.\n- Nothing logged for sleep [S1].\n\n${caveat}`
  } />);
  const rendered = JSON.stringify(renderer!.toJSON());
  const bulletRows = renderer!.root.findAll((node) => node.props.style?.flexDirection === "row");
  expect(bulletRows).toHaveLength(2);
  expect(bulletRows[0].props.style.paddingStart).toBeGreaterThan(0);
  expect(renderer!.root.findAll((node) => node.props.style?.fontFamily === "semibold")[0].props.children).toBe("Feeds");
  expect(renderer!.root.findAll((node) => node.props.tone === "muted")[0].props).toMatchObject({ kind: "small", children: caveat });
  expect(rendered).toContain("Here’s what’s logged for Juniper.");
  expect(rendered).not.toMatch(/\*\*|Plain fallback/);
  const ref = renderer!.root.findAll((node) => node.props.accessibilityRole === "link")[0];
  await act(async () => ref.props.onPress());
  expect(scope.opened).toEqual([cdc.url]);
});

it.each([undefined, ""])("uses saved plain text when rich text is absent (%s)", async (richText) => {
  await mount(<AnswerText text="No sleep is logged today." richText={richText} />);
  expect(labels()).toEqual([["No sleep is logged today."]]);
});

it.each(["**Feeds: Two bottles", "***Sleep***", "-", "-No space", "+ Sleep", "1. Sleep", "1) Sleep", "## Sleep",
  "> Sleep", "- [ ] Sleep", "- [x] Sleep", "- **Feeds**—Sleep", "- **Feeds** – Sleep", "- **Feeds**:",
  "- **Feeds** : Sleep", "- **Feeds**:  Sleep", "**Feeds**: Sleep", "- **Tip**: Text", "- Tip: Text", "- [Link](https://example.test)"])("falls back to plain text for unsupported rich markup (%s)", async (richText) => {
  await mount(<AnswerText text="Plain fallback" richText={richText} />);
  expect(labels()).toEqual([["Plain fallback"]]);
  expect(renderer!.root.findAll((node) => node.props.style?.fontFamily === "semibold")).toEqual([]);
});

it("removes default ignorable characters before rendering canonical rows", async () => {
  await mount(<AnswerText text="Unused" richText={"\ufeff- **Feeds**: 120 m\u00ad\u180e\u034f\u115f\ufe0f\u{e0100}L"} />);
  const rendered = JSON.stringify(renderer!.toJSON());
  expect(rendered).toContain("120 mL");
  expect(rendered).not.toContain("Unused");
});

it("keeps the word boundary when normalizing a tab in a rich answer", async () => {
  await mount(<AnswerText text="Fallback" richText={"- Two\tbottles."} />);
  expect(JSON.stringify(renderer!.toJSON())).toContain("Two bottles.");
});

it("keeps saved emoji and inert addresses unchanged in the plain answer", async () => {
  const text = "For 👨‍👩‍👧, the saved note says ht\u200btps://example.test.";
  await mount(<AnswerText text={text} sources={[cdc]} />);
  expect(labels()).toEqual([[text]]);
  expect(renderer!.root.findAll((node) => node.props.accessibilityRole === "link")).toHaveLength(0);
});

it("cannot turn a rich draft's normalized address or unoffered ref into a link", async () => {
  await mount(<AnswerText text="Plain fallback" richText={"- Read ht\u200btps://example.test and [S2]."} sources={[cdc]} />);
  expect(labels()).toEqual([["Plain fallback"]]);
  expect(renderer!.root.findAll((node) => node.props.accessibilityRole === "link")).toHaveLength(0);
  expect(answerParts("Read https://example.test and [S1].", [cdc], { allowBareLinks: false })).toEqual([
    { text: "Read https://example.test and " }, { text: "[1]", url: cdc.url }, { text: "." },
  ]);
});

it("uses the same data labels as the API", () => {
  expect(RICH_ANSWER_LABELS).toEqual(richContract.labels);
});

it.each(richContract.vectors)("matches the API grammar for $draft", async ({ draft, plain }) => {
  expect(richContract.offered).toEqual([cdc.ref]);
  await mount(<AnswerText text="Plain fallback" richText={draft} sources={[cdc]} />);
  expect(JSON.stringify(renderer!.toJSON()).includes("Plain fallback")).toBe(plain === null);
});

const dayRows = () => renderer!.root.findAll((node) => (node.type as unknown) === "View" && node.props.accessible && node.props.accessibilityRole === "text");
/** Everything a node draws, as words: what's on screen. */
const shown = (node: ReactTestRenderer["root"] | string): string => typeof node === "string" ? node
  : node.props.accessibilityElementsHidden ? "" : node.children.map(shown).join(" ").replace(/\s+/g, " ").trim();
const words = (text: string) => text.toLowerCase().replace(/\*\*/g, "").split(/\s+/).map((word) => word.replace(/^[(“"'‘]+|[.,;:)”"'’!?]+$/g, "")).filter(Boolean);
const day = (lines: string) => `Here’s Juniper’s day.\n\n${lines}\n\nThis only reflects what’s logged in the app.`;

it("draws a day's labelled lines as one card, a row per kind, read as one sentence", async () => {
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 8 feeds, 420 mL in 5 formula bottles and 38 minutes nursing.\n- **Diapers**: 6 changes, 5 pee.\n- **Sleep**: Nothing logged.")} />);
  expect(renderer!.root.findAll((node) => (node.type as unknown) === "Grouped")).toHaveLength(1);
  const [feeds, diapers, sleep] = dayRows();
  expect(dayRows()).toHaveLength(3);
  expect(feeds.props.accessibilityLabel).toBe("Feeds: 8 feeds, 420 mL in 5 formula bottles and 38 minutes nursing.");
  expect(diapers.props.accessibilityLabel).toBe("Diapers: 6 changes, 5 pee.");
  expect(sleep.props.accessibilityLabel).toBe("Sleep: Nothing logged.");
  // The count and its noun sit at the right, in tabular figures, and the words under the name don't repeat them.
  const count = feeds.findAll((node) => node.props.style?.fontVariant?.includes("tabular-nums"))[0];
  expect(count.props.children).toBe("8");
  expect(shown(feeds)).toBe("Feeds 420 mL in 5 formula bottles and 38 minutes nursing. 8 feeds");
  expect(shown(sleep)).toContain("–");
  expect(sleep.findAll((node) => node.props.style?.color === "muted").length).toBeGreaterThan(0);
  // The lead above and the caveat below are unchanged.
  expect(shown(renderer!.root.findAll((node) => (node.type as unknown) === "Copy")[0])).toBe("Here’s Juniper’s day.");
  expect(renderer!.root.findAll((node) => node.props.tone === "muted" && node.props.kind === "small").at(-1)!.props.children).toBe("This only reflects what’s logged in the app.");
});

it("gives each kind the icon its tracker has", async () => {
  await mount(<AnswerText text="Plain fallback" richText={day("- **Diapers**: 6 changes, 5 pee.\n- **Spit-up**: 2 spit-ups.\n- **Pumping**: 3 sessions.")} />);
  const icon = (id: string) => trackers.find((tracker) => tracker.id === id)!.icon;
  expect(dayRows().map((row) => row.findAll((node) => (node.type as unknown) === "Icon")[0].props.name)).toEqual([icon("diaper"), icon("spit_up"), icon("pumping")]);
});

it.each([
  ["Feeds", "8 feeds, 420 mL in 5 formula bottles.", { count: "8", noun: "feeds", detail: "420 mL in 5 formula bottles." }],
  ["Feeds", "6 formula bottles, 18 oz in all.", { count: "6", noun: "formula bottles", detail: "18 oz in all." }],
  ["Feeds", "4 bottles, about 10 oz (300 mL) in all.", { count: "4", noun: "bottles", detail: "About 10 oz (300 mL) in all." }],
  ["Spit-up", "2 spit-ups.", { count: "2", noun: "spit-ups", detail: undefined }],
  ["Diapers", "1 change, pee and poo.", { count: "1", noun: "change", detail: "Pee and poo." }],
  ["Spit-up", "2 vomits, 1 with blood or green/yellow.", { count: "2", noun: "vomits", detail: "1 with blood or green/yellow." }],
  // Saved by an older API, which said how many had both.
  ["Diapers", "6 changes, 5 pee and 2 poo (1 with both).", { count: "6", noun: "changes", detail: "5 pee and 2 poo (1 with both)." }],
  ["Feeds", "8 feeds, 420 mL in 5 formula bottles and 38 minutes nursing in 3 breastfeeds.", { count: "8", noun: "feeds", detail: "420 mL in 5 formula bottles and 38 minutes nursing in 3 breastfeeds." }],
  ["Feeds", "Nothing logged.", { empty: true, detail: "Nothing logged." }],
] as const)("splits %s: %s", (name, body, parts) => {
  expect(dayRowParts(name, body)).toEqual({ empty: false, ...parts });
});

// Lines a model wrote (older servers, or the reviews' examples): none is one of the API's own shapes, so none gets a count,
// even where it might be the whole day.
it.each([
  ["Feeds", "8 feeds, mL not recorded."], ["Feeds", "4 bottles, oz not recorded."], ["Feeds", "9 breastfeeds, about 2 hours nursing [S1]."],
  ["Feeds", "3 formula bottles, 120 mL of breast milk."], ["Feeds", "3 breast milk bottles, 120 mL of formula."],
  ["Feeds", "3 bottles, 20 minutes on the left breast."], ["Feeds", "3 breastfeeds, 120 mL of expressed milk."],
  ["Feeds", "3 feeds, 200 mL, plus 2 snacks."], ["Feeds", "3 feeds, morning only."], ["Feeds", "3 feeds, maybe 4."],
  ["Diapers", "3 diapers, excluding overnight."], ["Diapers", "3 changes, 2 wet, plus 2 overnight."], ["Diapers", "6 diaper changes, 5 wet."],
  ["Spit-up", "2 spit-ups, 1 forceful emesis."], ["Spit-up", "2 spit-ups, both small, 1 more after bath."],
  ["Pumping", "2 pumps, left side only, 60 mL."], ["Pumping", "3 sessions, 240 mL."],
  ["Diapers", "0 wet, 2 dry."], ["Diapers", "3 wet, 2 poo."], ["Diapers", "3 of 5 were wet, 2 poo."],
  ["Spit-up", "1 vomit, 2 spit-ups."], ["Spit-up", "2 spit-ups, 1 vomit."], ["Spit-up", "1 spit-up, 2 vomits, 1 with blood or green/yellow."],
  ["Feeds", "0 bottles, 6 breastfeeds."], ["Feeds", "5 bottles and nursing, 300 mL total."], ["Feeds", "3 feeds, and 2 snacks."],
  ["Feeds", "2 ounces left over, 3 bottles."], ["Feeds", "2 fl oz left, 3 bottles."], ["Feeds", "2 oz left over, 3 bottles."],
  ["Feeds", "8 feeds and 3 pumps, 400 mL."], ["Feeds", "4 bottles, 2 breastfeeds."], ["Feeds", "6 breastfeeds, 1 bottle."],
  ["Feeds", "3 breast milk bottles, 2 formula bottles."], ["Feeds", "2 oz, then nothing."], ["Feeds", "12.5 oz in all."],
  ["Pumping", "4 ounces, 2 sessions."], ["Sleep", "2 naps, 1 overnight sleep, 11 hours total."], ["Sleep", "2 naps today, longest 3 hours."],
  ["Sleep", "10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes."], ["Sleep", "5 sleeps, 10 hours in all."],
  ["Latest", "60 mL bottle at 10:05 AM."], ["Next", "3 bottles before bed."], ["Growth", "1 weigh-in, 4.1 kg."], ["Logged", "2 entries."],
] as const)("never counts %s: %s", (name, body) => {
  expect(dayRowParts(name, body)).toEqual({ empty: false, detail: body });
});

it.each(apiLines.lines as [string, string, number | null][])("counts the API's %s line by the day's total: %s", (name, body, total) => {
  const parts = dayRowParts(name as never, body);
  expect(parts.count).toBe(total === null ? undefined : String(total));
  if (parts.count) {
    expect(body.startsWith(`${parts.count} ${parts.noun}`)).toBe(true);
    // The rest is every other word, and repeats neither the number nor its noun.
    expect(`${parts.count} ${parts.noun}${parts.detail ? `, ${parts.detail}` : "."}`.toLowerCase()).toBe(body.toLowerCase());
  } else expect(parts.detail).toBe(body);
});

it("offers VoiceOver a link action only for a row with a link, and does nothing for any other action", async () => {
  await mount(<AnswerText text="Plain fallback" sources={[cdc]} richText={day("- **Feeds**: 5 bottles, 150 mL in all [S1].\n- **Diapers**: 4 changes, 4 pee.")} />);
  const [feeds, diapers] = dayRows();
  expect(diapers.props.accessibilityActions).toBeUndefined();
  await act(async () => feeds.props.onAccessibilityAction({ nativeEvent: { actionName: "activate" } }));
  for (const actionName of ["link", "link00", "link9", "zoom0"]) await act(async () => feeds.props.onAccessibilityAction({ nativeEvent: { actionName } }));
  expect(scope.opened).toEqual([]);
});

it("never puts blood, green or yellow, or vomit in the quieter colour", async () => {
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 5 bottles, 150 mL in all.\n- **Spit-up**: 1 spit-up, 2 vomits, 1 with blood or green/yellow.\n- **Diapers**: 4 changes, 4 pee.")} />);
  const [feeds, spitUp] = dayRows();
  const detail = (row: ReturnType<typeof dayRows>[number]) => row.findAll((node) => (node.type as unknown) === "Copy" && node.props.kind === "small")[0];
  expect(detail(feeds).props.tone).toBe("muted");
  expect(detail(spitUp).props.tone).toBeUndefined();
  expect(shown(spitUp)).toBe("Spit-up 1 spit-up, 2 vomits, 1 with blood or green/yellow.");
});

it("keeps every line where it was published: only labelled lines next to each other make a card", async () => {
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 9 breastfeeds, about 2 hours 48 minutes nursing.")} />);
  expect(dayRows()).toHaveLength(0);
  expect(renderer!.root.findAll((node) => (node.type as unknown) === "Grouped")).toHaveLength(0);
  const bullets = () => renderer!.root.findAll((node) => node.props.style?.flexDirection === "row" && node.props.style?.paddingStart === 4).map(shown);
  // A note under one kind stays under it, so it can't be read as the next one's.
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 5 bottles, 150 mL in all.\n- Two were in the night.\n- **Diapers**: 4 changes, 4 pee.")} />);
  expect(dayRows()).toHaveLength(0);
  expect(bullets()).toEqual(["Feeds : 5 bottles, 150 mL in all.", "Two were in the night.", "Diapers : 4 changes, 4 pee."]);
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 5 bottles, 150 mL in all.\n- **Diapers**: 4 changes, 4 pee.\n- One had blood.\n- **Spit-up**: 1 spit-up.\n- **Sleep**: Nothing logged.")} />);
  const blocks = renderer!.root.findAll((node) => (node.type as unknown) === "Grouped" || (node.props.style?.gap === 4 && !node.props.accessible));
  expect(blocks.map((node) => (node.type as unknown) === "Grouped" ? `card: ${node.findAll((row) => row.props.accessibilityRole === "text" && row.props.accessible).map((row) => row.props.accessibilityLabel.split(":")[0]).join(", ")}` : `bullets: ${shown(node)}`))
    .toEqual(["card: Feeds, Diapers", "bullets: One had blood.", "card: Spit-up, Sleep"]);
});

it("still opens a web reference inside a row, by touch and by VoiceOver", async () => {
  await mount(<AnswerText text="Plain fallback" sources={[cdc]} richText={day("- **Feeds**: 5 bottles, 150 mL in all [S1].\n- **Diapers**: 4 changes, 4 pee.")} />);
  const [feeds] = dayRows();
  expect(feeds.props.accessibilityLabel).toBe("Feeds: 5 bottles, 150 mL in all [1].");
  await act(async () => feeds.findAll((node) => node.props.accessibilityRole === "link")[0].props.onPress());
  expect(feeds.props.accessibilityActions).toEqual([{ name: "link0", label: "Open reference 1" }]);
  await act(async () => feeds.props.onAccessibilityAction({ nativeEvent: { actionName: "link0" } }));
  expect(scope.opened).toEqual([cdc.url, cdc.url]);
});

it("puts the count under the words when it won't fit beside them, and the words under the icon from 2x", async () => {
  const rich = day("- **Feeds**: 6 feeds, 540 mL in 6 formula bottles.\n- **Diapers**: 6 changes, 6 pee.\n- **Sleep**: Nothing logged.");
  const counter = () => dayRows()[0].children.at(-1) as ReactTestRenderer["root"];
  const words = () => dayRows()[0].children[1] as ReactTestRenderer["root"];
  await mount(<AnswerText text="Plain fallback" richText={rich} />);
  expect(counter().props.style).toMatchObject({ alignItems: "flex-end" });
  expect(shown(dayRows()[2])).toBe("Sleep Nothing logged. –");
  // At 1.45x "6 feeds" still fits beside the words; "6 changes" no longer does.
  scope.fontScale = 1.45;
  await mount(<AnswerText text="Plain fallback" richText={rich} />);
  expect(counter().props.style).toMatchObject({ alignItems: "flex-end" });
  expect((dayRows()[1].children.at(-1) as ReactTestRenderer["root"]).props.style).toMatchObject({ flexBasis: "100%", paddingStart: 56 });
  expect(words().props.style).toMatchObject({ flex: 1 });
  scope.fontScale = 2;
  await mount(<AnswerText text="Plain fallback" richText={rich} />);
  // Under the words, "Nothing logged" says it all: no dash on a line of its own.
  expect(shown(dayRows()[2])).toBe("Sleep Nothing logged.");
  expect(counter().props.style).toMatchObject({ flexBasis: "100%", paddingStart: 0 });
  expect(words().props.style).toMatchObject({ flexBasis: "100%" });
  // A long noun beside the words would squeeze them: at 320pt it goes under them, at 430pt it fits beside.
  scope.fontScale = 1;
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 4 breastfeeds, 38 minutes nursing.\n- **Diapers**: 6 changes, 6 pee.")} />);
  expect(counter().props.style).toMatchObject({ flexBasis: "100%" });
  scope.width = 430;
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 4 breastfeeds, 38 minutes nursing.\n- **Diapers**: 6 changes, 6 pee.")} />);
  expect(counter().props.style).toMatchObject({ alignItems: "flex-end" });
});

it("keeps a formula-only day's count at the right like every other row", () => {
  for (const width of [375, 390, 393, 402, 430]) {
    expect(dayRowLayout("Feeds", "8 formula bottles, 215 mL in all.", width, 1)).toMatchObject({ side: true, limits: { name: 0, detail: 0, count: 0, noun: 0 } });
    expect(dayRowLayout("Feeds", "12 breast milk bottles, 1,215 mL in all.", width, 1).side).toBe(true);
  }
});

it("holds only a noun set on two lines to its room, never a number, a dash or one word", async () => {
  const held = (row: number) => dayRows()[row].findAll((node) => (node.type as unknown) === "Text" || (node.type as unknown) === "View")
    .filter((node) => [node.props.style].flat().some((style) => style?.maxWidth !== undefined)).map((node) => shown(node));
  scope.width = 430;
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 3 breast milk bottles, about 8.5 oz (255 mL) in all.\n- **Diapers**: 6 changes, 6 pee.\n- **Sleep**: Nothing logged.")} />);
  expect(dayRowLayout("Feeds", "3 breast milk bottles, about 8.5 oz (255 mL) in all.", 430, 1)).toMatchObject({ side: true, wrap: true });
  expect([held(0), held(1), held(2)]).toEqual([["breast milk bottles"], [], []]);
});

it("makes a new count when a text size change moves it, keeping no old width", async () => {
  const rich = day("- **Feeds**: 12 breast milk bottles, 1,215 mL in all.\n- **Diapers**: 6 changes, 6 pee.");
  const counter = () => dayRows()[0].children.at(-1) as ReactTestRenderer["root"];
  scope.width = 402;
  await mount(<AnswerText text="Plain fallback" richText={rich} />);
  expect(counter().props.style).toMatchObject({ alignItems: "flex-end" });
  const before = counter();
  scope.fontScale = 1.35;
  await act(async () => { renderer!.update(<AnswerText text="Plain fallback" richText={rich} />); });
  expect(counter().props.style).toMatchObject({ flexBasis: "100%", paddingStart: 56 });
  expect(before).not.toBe(counter());
  expect(dayRowLayout("Feeds", "12 breast milk bottles, 1,215 mL in all.", 402, 1)).toMatchObject({ side: true, wrap: true });
  expect(dayRowLayout("Feeds", "12 breast milk bottles, 1,215 mL in all.", 402, 1.35)).toMatchObject({ side: false, wrap: false });
});

it("never sets a count smaller when it fits beside the words", () => {
  // 1.7x on an iPad: the noun's width rounds to just under its room, and still needs no cap.
  expect(dayRowLayout("Feeds", "8 feeds, 420 mL in 5 formula bottles.", 1024, 1.7)).toMatchObject({ side: true, limits: { name: 0, detail: 0, count: 0, noun: 0 } });
});

/** Every labelled line the API writes or published, for the layout checks. */
const everyLine = [...(apiLines.lines as [string, string][]).map(([name, body]) => [name, body]),
  ...published.replies.flatMap(({ rich }) => rich.split("\n").flatMap((line) => {
    const matched = /^- \*\*([^*]+)\*\*: (.+)$/.exec(line);
    return matched ? [[matched[1], matched[2]]] : [];
  }))] as [never, string][];

it.each([1, 1.3, 1.45, 2, 3.1])("breaks no word in the middle on a 320pt phone at %sx", (fontScale) => {
  const longest = (text: string) => Math.max(0, ...text.split(/\s+/).map((word) => word.length));
  for (const [name, body] of everyLine) {
    const { full, side, rooms, limits } = dayRowLayout(name, body, 320, fontScale), parts = dayRowParts(name, body);
    // As DM Sans sets its widest letters, at the size each piece is allowed to grow to.
    const fits = (text: string, size: number, room: number, limit: number) => longest(text) * size * 0.6 * (limit || fontScale) <= room;
    expect(full).toBe(fontScale >= 2);
    if (side) expect(fontScale).toBeLessThan(2);
    expect(fits(name, 17, rooms.name, limits.name), `${name} at ${fontScale}`).toBe(true);
    expect(fits(parts.detail ?? "", 14, rooms.detail, limits.detail), `${body} at ${fontScale}`).toBe(true);
    expect(fits(parts.noun ?? "", 14, rooms.count, limits.noun), `${parts.noun} at ${fontScale}`).toBe(true);
    // Never smaller than she reads it unless a word wouldn't fit otherwise.
    if (fontScale <= 1.45) expect([limits.name, limits.detail, limits.noun]).toEqual([0, 0, 0]);
  }
});

it.each(published.replies)("loses no word of $name", async ({ rich, refs }) => {
  const sources = refs.map((ref) => ({ ref, url: `https://www.cdc.gov/${ref}`, title: ref, domain: "www.cdc.gov" }));
  await mount(<AnswerText text="Plain fallback" richText={rich} sources={sources} />);
  const onScreen = new Set(words(shown(renderer!.root)));
  expect(onScreen.has("plain")).toBe(false);
  for (const line of rich.split("\n").filter(Boolean)) {
    const text = answerParts(line.replace(/^- /, ""), sources, { allowBareLinks: false }).map((part) => part.text).join("");
    for (const word of words(text)) expect(onScreen, `${word} of “${line}”`).toContain(word);
  }
  for (const row of dayRows()) {
    const [name, body] = row.props.accessibilityLabel.split(/: (.*)/s);
    const line = rich.split("\n").find((each) => each.startsWith(`- **${name}**: `))!;
    expect(`- **${name}**: ${body}`).toBe(line);
    // On screen in order, each word as often as published: the name, the detail, then the count and its noun.
    const { empty, count, noun, detail } = dayRowParts(name as never, body);
    expect(words(shown(row))).toEqual(words([name, detail, count, noun, empty && "–"].filter(Boolean).join(" ")));
    expect(words([count, noun, detail].filter(Boolean).join(" "))).toEqual(words(body));
  }
});

it("says plainly when a link can't open", async () => {
  scope.fail = true;
  await mount(<AnswerText text="[S1]" sources={[cdc]} />);
  await act(async () => { renderer!.root.findAll((n) => n.props.accessibilityRole === "link")[0].props.onPress(); await Promise.resolve(); });
  expect(scope.toasts[0]).toMatch(/couldn’t open/);
});

it("shows one heading for sources, with tappable rows", async () => {
  await mount(<WebSources sources={[cdc, aap]} />);
  expect(labels()).toEqual(["From trusted sources"]);
  expect(rows().map((row) => [row.props.title, row.props.detail])).toEqual([["Safe sleep", "www.cdc.gov"], ["Sleep", "www.aap.org"]]);
  await act(async () => rows()[1].props.onPress());
  expect(scope.opened).toEqual([aap.url]);
});

it("shows no heading with nothing under it", async () => {
  await mount(<WebSources sources={[]} />);
  expect(labels()).toEqual([]);
});

const history = [{ id: "c1", scope: "all" as const, record_id: null, child_id: null, title: "Breastfeeding tips" }];
const press = (label: string) => scope.alerts.at(-1)!.buttons.find((button) => button.text === label)!.onPress!();

it("offers rename and delete only with the new Ask on", async () => {
  await mount(<AskHistory items={history} manageable={false} onOpen={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} />);
  expect(renderer!.root.findAll((n) => n.props.accessibilityLabel?.startsWith("Rename or delete"))).toEqual([]);
});

it("deletes only after a second, clear confirmation", async () => {
  const onDelete = vi.fn(async () => true);
  await mount(<AskHistory items={history} manageable onOpen={vi.fn()} onRename={vi.fn()} onDelete={onDelete} />);
  await act(async () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "Rename or delete: Breastfeeding tips")[0].props.onPress());
  await act(async () => press("Delete"));
  expect(scope.alerts.at(-1)!.title).toBe("Delete this conversation?");
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => press("Delete"));
  expect(onDelete).toHaveBeenCalledWith("c1");
});

it("renames in place, and keeps the editor open if saving fails", async () => {
  const onRename = vi.fn(async () => false);
  await mount(<AskHistory items={history} manageable onOpen={vi.fn()} onRename={onRename} onDelete={vi.fn()} />);
  await act(async () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "Rename or delete: Breastfeeding tips")[0].props.onPress());
  await act(async () => press("Rename"));
  const field = () => renderer!.root.findAll((n) => (n.type as unknown) === "Field")[0];
  await act(async () => field().props.onChange("  Latch help  "));
  const save = () => renderer!.root.findAll((n) => n.props.title === "Save name")[0];
  await act(async () => save().props.onPress());
  expect(onRename).toHaveBeenCalledWith("c1", "Latch help");
  expect(field()).toBeDefined();
  onRename.mockResolvedValueOnce(true);
  await act(async () => save().props.onPress());
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "Field")).toEqual([]);
});

it("won't save an empty name", async () => {
  const onRename = vi.fn(async () => true);
  await mount(<AskHistory items={history} manageable onOpen={vi.fn()} onRename={onRename} onDelete={vi.fn()} />);
  await act(async () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "Rename or delete: Breastfeeding tips")[0].props.onPress());
  await act(async () => press("Rename"));
  await act(async () => renderer!.root.findAll((n) => (n.type as unknown) === "Field")[0].props.onChange("   "));
  const save = renderer!.root.findAll((n) => n.props.title === "Save name")[0];
  expect(save.props.disabled).toBe(true);
  await act(async () => save.props.onPress());
  expect(onRename).not.toHaveBeenCalled();
});
