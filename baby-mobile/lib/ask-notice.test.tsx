import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));

const scope = vi.hoisted(() => ({ age: false, phase: "idle", chooseAge: vi.fn(async () => undefined), push: vi.fn(), open: vi.fn(async (_url: string) => undefined), fontScale: 1, params: {} as { question?: string; child?: string }, focused: false, sessionArgs: [] as unknown[],
  baby: { state: { bootstrap: { ai_available: false, children: [], profile: { ai_consent: false } } }, records: [], commit: vi.fn(async () => undefined), sync: vi.fn() },
  chat: { question: "", messages: [] as { role: string; content: string; help?: string; rich_message?: string }[], context: { scope: "all" }, history: [], showHistory: false, busy: false, resolving: false, error: "", turn: null as { text: string; state: string; started?: number } | null },
}));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator", Linking: { openURL: scope.open }, Text: "Text", TextInput: "TextInput", View: "View",
  useWindowDimensions: () => ({ fontScale: scope.fontScale, height: 800 }),
}));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: scope.push }, useLocalSearchParams: () => scope.params,
  // Focused only where a test says, as a pushed Ask is once it's on screen.
  useFocusEffect: (effect: () => void) => React.useEffect(() => scope.focused ? effect() : undefined, []) }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.baby }));
vi.mock("../components/ask-changes", () => ({ AskChanges: "AskChanges" }));
vi.mock("../components/ask-answer", () => ({ AnswerText: "AnswerText", WebSources: "WebSources" }));
vi.mock("../components/ask-history", () => ({ AskHistory: "AskHistory" }));
vi.mock("../components/ask-working", () => ({ CopyAnswer: "CopyAnswer", AskWorking: "AskWorking", useAnswerAnnouncement: () => undefined }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("@/lib/ai-consent", () => ({ ASK_UPDATE_TITLE: "Ask can now do more", acknowledgeAsk: vi.fn(), needsAskAcknowledgment: () => false, needsSearchAgeChoice: () => scope.age, chooseSearchAge: scope.chooseAge }));
vi.mock("@/lib/chat-citations", () => ({ citationExcerpt: () => "", readableCitations: (text: string) => text }));
vi.mock("@/components/record-row", () => ({ kindIcon: {} }));
vi.mock("@/lib/models", () => ({ kindName: {} }));
vi.mock("./use-dictation", () => ({ useDictation: () => ({ state: { phase: scope.phase, takes: [], current: 0, levels: [], nearCeiling: false, sendAfter: false }, available: false }) }));
vi.mock("../components/dictation-bar", () => ({ DictationBar: "DictationBar", MicButton: "MicButton" }));
vi.mock("@/lib/use-ask-session", () => ({ useAskSession: (...args: unknown[]) => { scope.sessionArgs = args; return scope.chat; }, askDraftKey: (context: unknown) => JSON.stringify(context) }));
vi.mock("../components/tab-stack", () => ({ HelpButton: "HelpButton", HeaderIconButton: "HeaderIconButton", HeaderPill: "HeaderPill", TabActions: "TabActions", headerActions: () => ({}) }));
vi.mock("@/components/ui", () => ({ sectionHeadingLimit: 2.2,
  Button: "Button", HeaderAction: "HeaderAction", Card: "Card", FilterChips: "FilterChips", Copy: "Copy", Grouped: "Grouped",
  Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Screen: ({ children, footer, ...props }: { children?: React.ReactNode; footer?: React.ReactNode; [key: string]: unknown }) => React.createElement("Screen", props, children, footer), Section: "Section",
  useToast: () => vi.fn(), fonts: { semibold: "semibold" }, radii: { notice: 20 }, useColors: () => ({ tile: "tile", accentText: "clay", muted: "muted" }),
}));
import AskScreen, { AiNotice, AskUpdateNotice, CantAnswer } from "../components/ask-screen";
import { CANT_ANSWER_LINE } from "./ask-sources";
import published from "./ask-layout-replies.json";

let renderer: ReactTestRenderer | undefined;
const copy = () => renderer!.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => n.props.children);
const review = () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "Review AI permission");
beforeEach(() => { vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.push.mockClear(); scope.fontScale = 1; scope.chat.messages = []; scope.chat.error = ""; scope.chat.turn = null; scope.params = {}; scope.focused = false; });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("says AI is off in one line, keeps other apps' data out, and links to the permission", async () => {
  await act(async () => { renderer = create(<AiNotice service consent={false} />); });
  expect(copy()).toEqual(["AI is off. Ask uses your Baby entries only, never Recipes or Workouts."]);
  expect(review()).toHaveLength(1);
  await act(async () => review()[0].props.onPress());
  expect(scope.push).toHaveBeenCalledWith({ pathname: "/settings", params: { section: "ai" } });
});
it("explains an unavailable service without sending her to Settings when consent is already given", async () => {
  await act(async () => { renderer = create(<AiNotice service={false} consent />); });
  expect(copy()).toEqual(["AI isn’t available on this service yet. Saved, Journal and care logs still work."]);
  expect(review()).toHaveLength(0);
});
it("stacks the link under the line at large text sizes", async () => {
  scope.fontScale = 2;
  await act(async () => { renderer = create(<AiNotice service consent={false} />); });
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "View")[0].props.style).toMatchObject({ flexDirection: "column" });
});

it.each([["AI unavailable", <AiNotice service={false} consent={false} />], ["new Ask", <AskUpdateNotice onReview={() => undefined} />]] as const)(
  "keeps the %s notice to twice the size at the largest text, so it never reaches the pushed Ask's title", async (_name, notice) => {
    scope.fontScale = 3.1;
    await act(async () => { renderer = create(notice); });
    const words = renderer!.root.findAll((n) => (n.type as unknown) === "Copy");
    expect(words.map((n) => n.props.limit)).toEqual([2]);
    expect(renderer!.root.findAll((n) => (n.type as unknown) === "Text" && n.props.children === "Review").map((n) => n.props.maxFontSizeMultiplier)).toEqual([2]);
  });

it("offers the new Ask in one line, and only Review acts", async () => {
  const onReview = vi.fn();
  await act(async () => { renderer = create(<AskUpdateNotice onReview={onReview} />); });
  expect(copy().join(" ")).toMatch(/search trusted sites online/);
  expect(onReview).not.toHaveBeenCalled();
  renderer!.root.findAll((n) => n.props.accessibilityLabel === "Review what Ask can do")[0].props.onPress();
  expect(onReview).toHaveBeenCalledTimes(1);
});

it("offers to include the baby's age in one line of its own", async () => {
  const onReview = vi.fn();
  await act(async () => { renderer = create(<AskUpdateNotice age onReview={onReview} />); });
  expect(copy()).toEqual(["Ask can include your baby’s rough age when it searches health sites."]);
  renderer!.root.findAll((n) => n.props.accessibilityLabel === "Review whether searches include your baby’s age")[0].props.onPress();
  expect(onReview).toHaveBeenCalledTimes(1);
});
it.each([[1, false, false, 1], [1, true, false, 0], [1, false, true, 0], [1.5, false, false, 1], [1.5, true, false, 0]])("offers the age on an empty chat only: in sight over the question box, or last on the page in large text (%s, answer %s, history %s)", async (fontScale, answered, history, shown) => {
  const bootstrap = scope.baby.state.bootstrap;
  scope.age = true; scope.fontScale = fontScale; scope.chat.showHistory = history;
  scope.baby.state.bootstrap = { ...bootstrap, ai_available: true, profile: { ai_consent: true } };
  if (answered) scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: "An answer." }];
  try {
    await act(async () => { renderer = create(<AskScreen />); });
    const offers = renderer!.root.findAllByType(AskUpdateNotice);
    expect(offers).toHaveLength(shown);
    // In large text, pinned above the box, it covered half the page.
    if (shown) {
      let at = offers[0].parent;
      while (at && !at.props.title) at = at.parent;
      expect(at!.props.title).toBe("Ask");
      // The page's own children come first here, then its footer.
      expect([at!.props.children[0]].flat().some((one: { type?: unknown } | null) => one?.type === AskUpdateNotice)).toBe(fontScale >= 1.5);
    }
  } finally { scope.age = false; scope.chat.showHistory = false; scope.baby.state.bootstrap = bootstrap; }
});
it.each([["she has typed", { question: "How" }, "idle"], ["she's speaking", {}, "recording"], ["Ask has an entry's switch", { focusContext: { scope: "all", record_id: "r" } }, "idle"]])("moves the age offer to the end of the page while %s, never both and never lost", async (_, chat, phase) => {
  const bootstrap = scope.baby.state.bootstrap, before = { ...scope.chat };
  scope.age = true; scope.phase = phase; Object.assign(scope.chat, chat);
  scope.baby.state.bootstrap = { ...bootstrap, ai_available: true, profile: { ai_consent: true } };
  try {
    await act(async () => { renderer = create(<AskScreen />); });
    const offers = renderer!.root.findAllByType(AskUpdateNotice), page = renderer!.root.findAll((n) => (n.type as unknown) === "Screen")[0];
    expect(offers).toHaveLength(1);
    expect(page.children).toContain(offers[0]);
  } finally { scope.age = false; scope.phase = "idle"; Object.assign(scope.chat, { focusContext: undefined }, before); scope.baby.state.bootstrap = bootstrap; }
});
it("caps the lines over the questions to try, so a whole question shows at the largest text", async () => {
  scope.fontScale = 3.1;
  await act(async () => { renderer = create(<AskScreen />); });
  const lines = renderer!.root.findAll((n) => (n.type as unknown) === "Screen")[0].findAll((n) => (n.type as unknown) === "Copy" && n.props.tone === "muted").filter((n) => /your entries|Try one of these/.test(String([n.props.children].flat().join(""))));
  expect(lines.length).toBe(2);
  expect(lines.map((n) => n.props.limit)).toEqual(lines.map(() => 2));
});
it("keeps the age offer off a first question on its way, and off a failed one", async () => {
  const bootstrap = scope.baby.state.bootstrap;
  scope.age = true;
  scope.baby.state.bootstrap = { ...bootstrap, ai_available: true, profile: { ai_consent: true } };
  try {
    for (const [fontScale, state] of [[1, "working"], [1.5, "working"], [1, "failed"], [1.5, "failed"]] as const) {
      scope.fontScale = fontScale; scope.chat.turn = { text: "Q", state };
      await act(async () => { renderer = create(<AskScreen />); });
      expect(renderer!.root.findAllByType(AskUpdateNotice), `${state} at ${fontScale}`).toHaveLength(0);
      act(() => renderer!.unmount());
    }
  } finally { scope.age = false; scope.baby.state.bootstrap = bootstrap; }
});
it("keeps Help pinned at large text for a failed question whose error History cleared", async () => {
  scope.fontScale = 2; scope.chat.turn = { text: "Q", state: "failed" };
  scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: CANT_ANSWER_LINE, help: "cant_answer" }];
  await act(async () => { renderer = create(<AskScreen />); });
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "Button" && n.props.title === "Open Help" && !n.props.secondary)).toHaveLength(1);
});
it("shows a History error while a failed question is still held", async () => {
  scope.chat.turn = { text: "Q", state: "failed" }; scope.chat.showHistory = true; scope.chat.error = "History didn't load.";
  try {
    await act(async () => { renderer = create(<AskScreen />); });
    expect(renderer!.root.findAllByType(CantAnswer).map((n) => n.props.error)).toEqual(["History didn't load."]);
  } finally { scope.chat.showHistory = false; }
});
it.each([["none yet", 1], [undefined, 0], ["cant_answer", 0], ["baby_unwell", 0]])("in Ask, offers the baby's age before a question, never beside an answer (%s)", async (help, shown) => {
  const profile = scope.baby.state.bootstrap;
  scope.age = true;
  scope.baby.state.bootstrap = { ...profile, ai_available: true, profile: { ai_consent: true } };
  if (!shown) scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: "An answer.", help }];
  try {
    await act(async () => { renderer = create(<AskScreen />); });
    const notices = renderer!.root.findAllByType(AskUpdateNotice);
    expect(notices).toHaveLength(shown);
    if (shown) {
      // A second tap waits for the first answer to be saved.
      let saved = () => {};
      scope.chooseAge.mockImplementationOnce(() => new Promise<undefined>((resolve) => { saved = () => resolve(undefined); }));
      await act(async () => { notices[0].props.onReview(); notices[0].props.onReview(); });
      expect(scope.chooseAge).toHaveBeenCalledTimes(1);
      await act(async () => saved());
      await act(async () => notices[0].props.onReview());
      expect(scope.chooseAge).toHaveBeenCalledTimes(2);
    }
  } finally { scope.age = false; scope.baby.state.bootstrap = profile; }
});

it("says where to go whenever Ask can't answer", async () => {
  await act(async () => { renderer = create(<CantAnswer error="Håfa Baby could not save this change." />); });
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "Notice")[0].props.children).toBe("Håfa Baby could not save this change.");
  expect(copy()).toEqual(["If this might be urgent, open Help or call 911."]);
  const help = renderer!.root.findAll((n) => (n.type as unknown) === "Button")[0];
  expect(help.props.title).toBe("Open Help");
  await act(async () => help.props.onPress());
  expect(scope.push).toHaveBeenCalledWith("/help");
});


it("keeps the actual urgent answer and Help free of status and disclosure at largest text", async () => {
  scope.fontScale = 3.1;
  scope.chat.messages = [{ role: "user", content: "My baby is not breathing" }, { role: "assistant", content: "Call 911 now. Your baby may be having a life-threatening emergency.", help: "baby_unwell" }];
  await act(async () => { renderer = create(<AskScreen />); });
  const tree = JSON.stringify(renderer!.toJSON());
  expect(tree).toContain("Call 911 now.");
  expect(tree.indexOf("Open Help")).toBeLessThan(tree.indexOf("Call 911 now."));
  expect(renderer!.root.findAllByType(AiNotice)).toHaveLength(0);
  expect(tree).not.toContain("HealthNote");
  expect(renderer!.root.findByType("TextInput" as never).props.placeholder).toBe("Ask");
  expect(renderer!.root.findByType("TextInput" as never).props.style.height).toBe(101);
  const call = renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Call 911 now");
  expect(call).toHaveLength(1);
  await act(async () => call[0].props.onPress());
  expect(scope.open).toHaveBeenCalledWith("tel:911");
});

it("puts Open Help under a listed day whose answer couldn't tell, with the hint before the caveat", async () => {
  // Answers saved before Ask answered first keep this hint; the API no longer adds it to a listed day.
  const reply = published.replies.find((item) => item.name === "notice_cant_tell")!.rich
    .replace("\n\nThis only reflects", "\n\nIf this might be urgent, open Help or call 911.\n\nThis only reflects");
  const plain = reply.replace(/- \*\*([^*]+)\*\*:/g, "$1:").replace(/\n- /g, "\n");
  scope.chat.messages = [{ role: "user", content: "How did yesterday go? Did she eat less than the day before?" },
    { role: "assistant", content: plain, rich_message: reply, help: "cant_answer" }];
  await act(async () => { renderer = create(<AskScreen />); });
  const answer = renderer!.root.findByType("AnswerText" as never);
  expect(answer.props.richText).toMatch(/\n\nIf this might be urgent, open Help or call 911\.\n\nThis only reflects what’s logged in the app\.$/);
  expect(answer.props.richText).toContain("- **Feeds**: ");
  const help = renderer!.root.findAll((n) => (n.type as unknown) === "Button" && n.props.title === "Open Help");
  expect(help).toHaveLength(1);
  expect(help[0].props.secondary).toBe(true);
  const tree = JSON.stringify(renderer!.toJSON());
  expect(tree.indexOf("AnswerText")).toBeLessThan(tree.indexOf("Open Help"));
  await act(async () => help[0].props.onPress());
  expect(scope.push).toHaveBeenCalledWith("/help");
});

it.each([
  // The API sends poisoning as "cant_answer" too, without the line that only says Ask couldn't tell.
  ["cant_answer", "For suspected poisoning or an accidental overdose, call US Poison Control now at 1-800-222-1222. Don’t wait for Ask."],
  ["cant_answer", "Baby moving less or stopped? Seek medical care immediately. Don’t wait to finish a count.\n\nIf this might be urgent, open Help or call 911."],
  ["cant_answer", "I can't tell from the records. Go to the ER.\n\nIf this might be urgent, open Help or call 911."],
  ["cant_answer", "I can't tell from the records. Take her to the hospital.\n\nIf this might be urgent, open Help or call 911."],
  ["harm", "Call or text 988 now."], ["urgent_maternal", "Call your doctor now."], ["baby_unwell", "Call your baby's doctor now."],
])("keeps Open Help first, and full strength, on an urgent %s reply", async (help, content) => {
  scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content, help }];
  await act(async () => { renderer = create(<AskScreen />); });
  const buttons = renderer!.root.findAll((n) => (n.type as unknown) === "Button" && n.props.title === "Open Help");
  expect(buttons).toHaveLength(1);
  expect(buttons[0].props.secondary).toBeUndefined();
  const tree = JSON.stringify(renderer!.toJSON());
  expect(tree.indexOf("Open Help")).toBeLessThan(tree.indexOf("AnswerText"));
});

it("puts Open Help under the reply when Ask just couldn't answer right now", async () => {
  scope.chat.messages = [{ role: "user", content: "Q" },
    { role: "assistant", content: "Ask can't answer this right now.\n\nIf this might be urgent, open Help or call 911.", help: "cant_answer" }];
  await act(async () => { renderer = create(<AskScreen />); });
  const help = renderer!.root.findAll((n) => (n.type as unknown) === "Button" && n.props.title === "Open Help");
  expect(help.map((button) => button.props.secondary)).toEqual([true]);
});

it.each([["", [true]], ["No connection", [undefined, true, true]]])("at large text, pins Help under an answer that only couldn't tell just for a failure (%s)", async (error, strengths) => {
  scope.fontScale = 1.5; scope.chat.error = error;
  scope.chat.messages = [{ role: "user", content: "Q" },
    { role: "assistant", content: "Ask can't answer this right now.\n\nIf this might be urgent, open Help or call 911.", help: "cant_answer" }];
  await act(async () => { renderer = create(<AskScreen />); });
  const help = renderer!.root.findAll((n) => (n.type as unknown) === "Button" && n.props.title === "Open Help");
  expect(help.map((button) => button.props.secondary).sort()).toEqual([...strengths].sort());
});

it("says what Ask is for only until she has asked something", async () => {
  const subtitle = () => renderer!.root.findAll((n) => (n.type as unknown) === "Screen")[0].props.subtitle,
    headings = () => renderer!.root.findAll((n) => (n.type as unknown) === "Copy" && n.props.kind === "heading").map((n) => n.props.children);
  await act(async () => { renderer = create(<AskScreen />); });
  expect(subtitle()).toBe("Ask anything. It can read what you’ve logged.");
  expect(headings()).toEqual(["Start with something on your mind."]);
  await act(async () => renderer!.unmount());
  // In large text both would fill the screen, over the questions to try.
  scope.fontScale = 3.1;
  await act(async () => { renderer = create(<AskScreen />); });
  expect(subtitle()).toBeUndefined();
  expect(headings()).toEqual([]);
  expect(copy()).toContain("Try one of these:");
  scope.fontScale = 1;
  await act(async () => renderer!.unmount());
  scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: "Eleven hours" }];
  await act(async () => { renderer = create(<AskScreen />); });
  expect(subtitle()).toBeUndefined();
});

it("uses short status wording at largest text before a question", async () => {
  scope.fontScale = 3.1;
  await act(async () => { renderer = create(<AiNotice service={false} consent={false} />); });
  expect(copy()).toEqual(["AI unavailable. Urgent? Open Help."]);
});


it("pins Help for a connection failure at largest text too", async () => {
  scope.fontScale = 3.1; scope.chat.error = "No connection";
  await act(async () => { renderer = create(<AskScreen />); });
  expect(renderer!.root.findAllByType(AiNotice)).toHaveLength(0);
  const helps = renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Open Help");
  expect(helps).toHaveLength(2); // In the error and in the fixed footer.
  await act(async () => helps[helps.length - 1].props.onPress());
  expect(scope.push).toHaveBeenCalledWith("/help");
});

it("shows her question at once with the working card and an empty question box, then keeps a failed one with Try again", async () => {
  const chat = scope.chat as typeof scope.chat & { turn?: unknown; send?: () => Promise<void>; requestId?: string };
  chat.question = "How did she sleep?"; chat.requestId = "q1"; chat.send = vi.fn(async () => undefined);
  chat.turn = { text: "How did she sleep?", state: "working", started: 0 }; chat.busy = true;
  try {
    await act(async () => { renderer = create(<AskScreen />); });
    const said = () => renderer!.root.findAll((n) => (n.type as unknown) === "View" && typeof n.props.accessibilityLabel === "string").map((n) => n.props.accessibilityLabel);
    expect(said()).toContain("You asked: How did she sleep?");
    expect(renderer!.root.findAll((n) => (n.type as unknown) === "AskWorking")).toHaveLength(1);
    expect(renderer!.root.findByType("TextInput" as never).props.value).toBe("");
    expect(renderer!.root.findAll((n) => (n.type as unknown) === "Loading")).toHaveLength(0);
    act(() => renderer!.unmount());
    chat.turn = { text: "How did she sleep?", state: "failed", started: 0 }; chat.busy = false; chat.error = "Could not connect. You’re offline.";
    await act(async () => { renderer = create(<AskScreen />); });
    expect(said()).toContain("You asked: How did she sleep?. Not answered, kept on this phone.");
    expect(renderer!.root.findAll((n) => (n.type as unknown) === "AskWorking")).toHaveLength(0);
    const retry = renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Try again");
    expect(retry).toHaveLength(1);
    await act(async () => retry[0].props.onPress());
    expect(chat.send).toHaveBeenCalledTimes(1);
    // The question box's own button doesn't also offer a retry for it.
    expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Retry this question")).toHaveLength(0);
  } finally { Object.assign(chat, { question: "", requestId: undefined, turn: undefined, busy: false }); }
});

it("puts Copy under every answer", async () => {
  scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: "Eleven hours" }];
  await act(async () => { renderer = create(<AskScreen />); });
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "CopyAnswer").map((n) => n.props.text)).toEqual(["Eleven hours"]);
  await act(async () => renderer!.unmount());
  // Beside the entries it used, still once.
  scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: "Eleven hours", citations: [{ id: "a", title: "Sleep" }] }] as never;
  await act(async () => { renderer = create(<AskScreen />); });
  expect(renderer!.root.findAll((n) => (n.type as unknown) === "CopyAnswer").map((n) => n.props.text)).toEqual(["Eleven hours"]);
  expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "From your entries, 1").length).toBeGreaterThan(0);
});

it.each([1.5, 2, 3.1])("puts Copy after the open list of entries at %s× text", async (fontScale) => {
  scope.fontScale = fontScale;
  scope.chat.messages = [{ role: "user", content: "Q" }, { role: "assistant", content: "Eleven hours", citations: [{ id: "a", title: "Night sleep" }] }] as never;
  await act(async () => { renderer = create(<AskScreen />); });
  const row = renderer!.root.findAll((n) => n.props.accessibilityLabel === "From your entries, 1")[0];
  await act(async () => row.props.onPress());
  const tree = JSON.stringify(renderer!.toJSON());
  expect(tree.indexOf("From your entries")).toBeLessThan(tree.indexOf("Night sleep"));
  expect(tree.indexOf("Night sleep")).toBeLessThan(tree.indexOf("CopyAnswer"));
});

describe("a question handed over by a link", () => {
  const chat = scope.chat as typeof scope.chat & { setQuestion?: (text: string) => void; live?: () => typeof scope.chat; send?: () => Promise<void> };
  beforeEach(() => {
    scope.focused = true; scope.params = { question: "What’s common at 3 weeks for Juniper?" };
    chat.setQuestion = vi.fn((text: string) => { chat.question = text; }); chat.live = () => chat; chat.send = vi.fn(async () => undefined);
  });
  afterEach(() => Object.assign(chat, { question: "", resolving: false }));
  it("goes in an empty question box, and is never sent", async () => {
    await act(async () => { renderer = create(<AskScreen back />); });
    expect(chat.setQuestion).toHaveBeenCalledWith("What’s common at 3 weeks for Juniper?");
    expect(chat.send).not.toHaveBeenCalled();
  });
  it("never replaces a draft she already has there", async () => {
    chat.question = "Is her rash ok?";
    await act(async () => { renderer = create(<AskScreen back />); });
    expect(chat.setQuestion).not.toHaveBeenCalled();
    expect(chat.question).toBe("Is her rash ok?");
  });
  it("asks about the baby the link was for, even with another baby on Today", async () => {
    const state = scope.baby.state as { bootstrap: { children: unknown[] }; selectedChild?: string | null };
    state.bootstrap.children.push({ id: "juniper", name: "Juniper" }, { id: "kai", name: "Kai" });
    state.selectedChild = "kai";
    try {
      scope.params = { ...scope.params, child: "juniper" };
      await act(async () => { renderer = create(<AskScreen back />); });
      expect(scope.sessionArgs[3]).toBe("juniper");
      expect(chat.setQuestion).toHaveBeenCalledWith("What’s common at 3 weeks for Juniper?");
      expect(state.selectedChild).toBe("kai");
    } finally { state.bootstrap.children.length = 0; delete state.selectedChild; }
  });
  it("says the baby is no longer available, never asking about another or filling in her question, for a gone baby, one you aren't a parent of, or one removed while open", async () => {
    const state = scope.baby.state as { bootstrap: { children: unknown[]; spaces?: unknown[] }; selectedChild?: string | null };
    const unavailable = () => renderer!.root.findAll((n) => (n.type as unknown) === "Notice").some((n) => n.props.children === "That baby’s profile is no longer available.");
    state.bootstrap.children.push({ id: "kai", name: "Kai" });
    state.selectedChild = "kai";
    try {
      scope.sessionArgs = [];
      scope.params = { ...scope.params, child: "gone" };
      await act(async () => { renderer = create(<AskScreen back />); });
      expect(unavailable()).toBe(true);
      expect(scope.sessionArgs).toEqual([]);
      expect(chat.setQuestion).not.toHaveBeenCalled();
      await act(async () => renderer!.unmount());
      // A baby in a space this phone doesn't hold as a parent.
      state.bootstrap.children.push({ id: "juniper", name: "Juniper", space_id: "theirs" });
      state.bootstrap.spaces = [{ id: "mine", kind: "personal", role: "parent" }];
      scope.params = { ...scope.params, child: "juniper" };
      await act(async () => { renderer = create(<AskScreen back />); });
      expect(unavailable()).toBe(true);
      await act(async () => renderer!.unmount());
      // A parent's baby opens, then she is removed while Ask is open.
      state.bootstrap.spaces = [{ id: "mine", kind: "personal", role: "parent" }, { id: "theirs", kind: "family", role: "parent" }];
      await act(async () => { renderer = create(<AskScreen back />); });
      expect(unavailable()).toBe(false);
      state.bootstrap.children = state.bootstrap.children.filter((one) => (one as { id: string }).id !== "juniper");
      await act(async () => renderer!.update(<AskScreen back />));
      expect(unavailable()).toBe(true);
    } finally { state.bootstrap.children = []; delete state.bootstrap.spaces; delete state.selectedChild; }
  });
  it("changes nothing without a child in the link", async () => {
    scope.sessionArgs = [];
    await act(async () => { renderer = create(<AskScreen back />); });
    expect(scope.sessionArgs[3]).toBeUndefined();
    expect(chat.setQuestion).toHaveBeenCalled();
  });
  it("waits for the chat to be ready, so a draft still loading isn't written over", async () => {
    chat.resolving = true;
    await act(async () => { renderer = create(<AskScreen back />); });
    expect(chat.setQuestion).not.toHaveBeenCalled();
  });
});
