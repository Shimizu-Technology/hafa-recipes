import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ opened: [] as string[], alerts: [] as { title: string; buttons: { text: string; onPress?: () => void }[] }[], fail: false, toasts: [] as string[], fontScale: 1 }));
vi.mock("react-native", () => ({
  Text: "Text", View: "View", useWindowDimensions: () => ({ fontScale: scope.fontScale, width: 320 }),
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
import { AnswerText, RICH_ANSWER_LABELS, WebSources, dayRowParts } from "../components/ask-answer";
import { AskHistory } from "../components/ask-history";
import richContract from "./ask-rich-vectors.json";
// Every rich reply the API's layout tests publish (the same file as the API's layout PR).
import published from "./ask-layout-replies.json";
import { answerParts, askV2Active, openableSources, openableUrl } from "./ask-sources";
import type { WebSource } from "./models";

const cdc: WebSource = { url: "https://www.cdc.gov/sleep", title: "Safe sleep", domain: "www.cdc.gov", ref: "S1" };
const aap: WebSource = { url: "https://www.aap.org/x", title: "Sleep", domain: "www.aap.org", ref: "S2" };
let renderer: ReactTestRenderer | undefined;
const mount = async (element: React.ReactElement) => { await act(async () => { renderer = create(element); }); };
const labels = () => renderer!.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => n.props.children);
const rows = () => renderer!.root.findAll((n) => (n.type as unknown) === "Row");
beforeEach(() => { vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.opened = []; scope.alerts = []; scope.fail = false; scope.toasts = []; scope.fontScale = 1; });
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

it.each([
  ["Feeds", "8 feeds, 420 mL in 5 formula bottles.", { count: "8", noun: "feeds", detail: "420 mL in 5 formula bottles." }],
  ["Feeds", "6 formula bottles, 18 oz in all.", { count: "6", noun: "formula bottles", detail: "18 oz in all." }],
  ["Feeds", "4 bottles, about 10 oz (300 mL) in all.", { count: "4", noun: "bottles", detail: "About 10 oz (300 mL) in all." }],
  ["Spit-up", "2 spit-ups.", { count: "2", noun: "spit-ups", detail: undefined }],
  ["Diapers", "1 change, pee and poo.", { count: "1", noun: "change", detail: "Pee and poo." }],
  // Not a tally: the whole line is the detail, with no count.
  ["Sleep", "10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes.", { detail: "10 hours 12 minutes over 5 sleeps, longest 3 hours 5 minutes." }],
  ["Sleep", "About 10 hours 13 minutes over 5 sleeps.", { detail: "About 10 hours 13 minutes over 5 sleeps." }],
  ["Feeds", "2 oz, then nothing.", { detail: "2 oz, then nothing." }],
  ["Feeds", "12.5 oz in all.", { detail: "12.5 oz in all." }],
  ["Latest", "60 mL bottle at 10:05 AM.", { detail: "60 mL bottle at 10:05 AM." }],
  ["Next", "3 bottles before bed.", { detail: "3 bottles before bed." }],
  ["Feeds", "Nothing logged.", { empty: true, detail: "Nothing logged." }],
] as const)("splits %s: %s", (name, body, parts) => {
  expect(dayRowParts(name, body)).toEqual({ empty: false, ...parts });
});

it("keeps one labelled line, and an unlabelled bullet in a card's block, as plain bullets", async () => {
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 9 breastfeeds, about 2 hours 48 minutes nursing.")} />);
  expect(dayRows()).toHaveLength(0);
  expect(renderer!.root.findAll((node) => (node.type as unknown) === "Grouped")).toHaveLength(0);
  await mount(<AnswerText text="Plain fallback" richText={day("- **Feeds**: 5 bottles, 150 mL in all.\n- Two were in the night.\n- **Diapers**: 4 changes, 4 pee.")} />);
  expect(dayRows().map((row) => row.props.accessibilityLabel)).toEqual(["Feeds: 5 bottles, 150 mL in all.", "Diapers: 4 changes, 4 pee."]);
  const bullets = renderer!.root.findAll((node) => node.props.style?.flexDirection === "row" && node.props.style?.paddingStart === 4);
  expect(bullets.map(shown)).toEqual(["Two were in the night."]);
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

it("puts the count under the words at the larger text sizes", async () => {
  const rich = day("- **Feeds**: 6 formula bottles, 540 mL in all.\n- **Diapers**: 6 changes, 6 pee.");
  await mount(<AnswerText text="Plain fallback" richText={rich} />);
  const counter = () => dayRows()[0].children.at(-1) as ReactTestRenderer["root"];
  expect(counter().props.style).toMatchObject({ alignItems: "flex-end" });
  scope.fontScale = 2;
  await mount(<AnswerText text="Plain fallback" richText={rich} />);
  expect(counter().props.style).toMatchObject({ flexBasis: "100%" });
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
    const inRow = new Set(words(shown(row)));
    for (const word of words(`${name} ${body}`)) expect(inRow, `${word} of “${line}”`).toContain(word);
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
