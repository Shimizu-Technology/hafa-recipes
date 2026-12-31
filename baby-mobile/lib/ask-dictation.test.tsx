import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));

const scope = vi.hoisted(() => ({
  focus: vi.fn(), spoken: [] as (() => void)[],
  fontScale: 1, dictation: undefined as unknown as Record<string, unknown>, hook: undefined as unknown as { deliver: (text: string, sendAfter: boolean) => void; canDeliver: boolean; place: string; child: string | null; resolved: boolean; here: () => string | null },
  baby: { state: { bootstrap: { ai_available: true, children: [], profile: { ai_consent: true }, dictation: { available: true, max_seconds: 7200 }, ask: { max_question_chars: 50 } } }, records: [], commit: vi.fn(async () => undefined), sync: vi.fn() },
  chat: { question: "", messages: [] as { role: string; content: string }[], context: { scope: "all", record_id: null, child_id: "juniper" } as Record<string, unknown>, conversation: undefined as string | undefined, history: [], showHistory: false, busy: false, resolving: false, error: "",
    setQuestion: vi.fn(), send: vi.fn(async () => undefined), ask: vi.fn(), startNew: vi.fn(), openHistory: vi.fn(), turn: null as unknown,
    selectScope: vi.fn(), switchFocus: vi.fn(), focusContext: null as unknown, live: () => scope.chat },
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: { setAccessibilityFocus: scope.focus }, findNodeHandle: (node: unknown) => node ? 7 : null,
  ActivityIndicator: "ActivityIndicator", Linking: { openURL: vi.fn() }, Text: "Text", TextInput: "TextInput", View: "View",
  useWindowDimensions: () => ({ fontScale: scope.fontScale, height: 800 }),
}));
// The header's actions are drawn into the tree (tab-stack's `headerActions` below hands them over as `node`).
vi.mock("expo-router", () => ({ Stack: { Screen: ({ options }: { options?: { node?: React.ReactNode } }) => options?.node ?? null }, router: { push: vi.fn() }, useFocusEffect: () => undefined, useLocalSearchParams: () => ({}) }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.baby }));
// Each wait for VoiceOver ends when the test says it does.
vi.mock("./speech", () => ({ afterSpeech: () => new Promise<void>((resolve) => scope.spoken.push(resolve)) }));
vi.mock("../components/ask-changes", () => ({ AskChanges: "AskChanges" }));
vi.mock("../components/ask-answer", () => ({ AnswerText: "AnswerText", WebSources: "WebSources" }));
vi.mock("../components/ask-history", () => ({ AskHistory: "AskHistory" }));
vi.mock("../components/ask-working", () => ({ CopyAnswer: "CopyAnswer", AskWorking: "AskWorking", useAnswerAnnouncement: () => undefined }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("@/lib/ai-consent", () => ({ ASK_UPDATE_TITLE: "", acknowledgeAsk: vi.fn(), needsAskAcknowledgment: () => false, needsSearchAgeChoice: () => false }));
vi.mock("@/lib/chat-citations", () => ({ citationExcerpt: () => "", readableCitations: (text: string) => text }));
vi.mock("@/components/record-row", () => ({ kindIcon: {} }));
vi.mock("@/lib/models", () => ({ kindName: {} }));
vi.mock("@/lib/use-ask-session", () => ({ useAskSession: () => scope.chat, askDraftKey: (context: Record<string, unknown>) => `chat:${JSON.stringify(context)}` }));
vi.mock("./use-dictation", () => ({ useDictation: (args: typeof scope.hook) => { scope.hook = args; return scope.dictation; } }));
vi.mock("../components/dictation-bar", () => ({ DictationBar: "DictationBar", MicButton: "MicButton" }));
vi.mock("../components/tab-stack", () => ({ HeaderIconButton: "HeaderIconButton", HeaderPill: "HeaderPill", HelpButton: "HelpButton", TabActions: ({ action }: { action: React.ReactNode }) => action, headerActions: (node: React.ReactNode) => ({ node }) }));
vi.mock("@/components/ui", () => ({ sectionHeadingLimit: 2.2,
  Button: "Button", Card: "Card", FilterChips: "FilterChips", Copy: "Copy", Grouped: "Grouped",
  Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Section: "Section",
  Screen: ({ children, footer, ...props }: { children?: React.ReactNode; footer?: React.ReactNode; [key: string]: unknown }) => React.createElement("Screen", props, children, footer),
  useToast: () => vi.fn(), fonts: { semibold: "semibold", regular: "regular" }, radii: { notice: 20, bubble: 22 },
  useColors: () => ({ tile: "tile", accentText: "clay", muted: "muted", surface: "surface", text: "text", action: "cocoa", onAction: "sand" }),
}));
import AskScreen from "../components/ask-screen";

let renderer: ReactTestRenderer | undefined;
const idle = { phase: "idle", takes: [], sendAfter: false };
const part = (seconds: number) => ({ requestId: "r", name: "part-1.m4a", uri: "u", sequence: 1, seconds, continues: false });
const find = (type: string) => renderer!.root.findAll((n) => (n.type as unknown) === type);
const send = () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "Send question")[0];
async function show() { await act(async () => { renderer = create(<AskScreen />); }); }
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.dictation = { state: idle, available: true, start: vi.fn() };
  Object.assign(scope.chat, { question: "", messages: [], busy: false, resolving: false, turn: null, error: "" });
  scope.chat.setQuestion.mockClear(); scope.chat.send.mockClear();
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("puts the mic beside Send only when bootstrap offers dictation", async () => {
  await show();
  expect(find("MicButton")).toHaveLength(1);
  act(() => renderer!.unmount());
  scope.dictation = { state: idle, available: false };
  await show();
  expect(find("MicButton")).toHaveLength(0);
  expect(find("TextInput")).toHaveLength(1);
});
it("turns the mic off while Ask is answering", async () => {
  Object.assign(scope.chat, { busy: true, turn: { text: "q", state: "working", started: 0 } });
  await show();
  expect(find("MicButton")[0].props.disabled).toBe(true);
});
it("adds dictated words after what she typed, and leaves Send to her after Done", async () => {
  scope.chat.question = "Is this normal?";
  await show();
  act(() => scope.hook.deliver("She slept four hours.", false));
  expect(scope.chat.setQuestion).toHaveBeenCalledWith("Is this normal? She slept four hours.");
  expect(scope.chat.send).not.toHaveBeenCalled();
});
it("Send now sends the joined question in the same tap", async () => {
  await show();
  act(() => scope.hook.deliver("When did she last feed?", true));
  expect(scope.chat.setQuestion).toHaveBeenCalledWith("When did she last feed?");
  expect(scope.chat.send).toHaveBeenCalledOnce();
});
it("over the limit: every word stays, typing isn't capped, Send waits, and the line says by how much", async () => {
  await show();
  expect(find("TextInput")[0].props.maxLength).toBe(50);
  act(() => scope.hook.deliver("x".repeat(80), true));
  expect(scope.chat.send).not.toHaveBeenCalled();
  act(() => renderer!.unmount());
  scope.chat.question = "x".repeat(80);
  await show();
  expect(find("TextInput")[0].props.maxLength).toBeUndefined();
  expect(find("TextInput")[0].props.value).toHaveLength(80);
  expect(send().props.disabled).toBe(true);
  expect(find("Copy").map((n) => n.props.children)).toContain("Your question is 80 characters. Ask takes up to 50, so shorten it by 30 to send it. Nothing has been cut.");
});
it("a failed question put aside isn't glued to new words", async () => {
  Object.assign(scope.chat, { question: "old unanswered", turn: { text: "old unanswered", state: "failed", started: 0 } });
  await show();
  act(() => scope.hook.deliver("New words.", false));
  expect(scope.chat.setQuestion).toHaveBeenCalledWith("New words.");
});
it("swaps the question row for the recording bar, and locks the chat while a recording is held", async () => {
  scope.dictation = { state: { ...idle, phase: "recording", takes: [part(180)] }, available: true };
  await show();
  expect(find("DictationBar")).toHaveLength(1);
  expect(find("TextInput")).toHaveLength(0);
  expect(find("HeaderPill").map((n) => [n.props.title, n.props.disabled])).toEqual([["New chat", true], ["History", true]]);
  for (const starter of renderer!.root.findAll((n) => typeof n.props.accessibilityLabel === "string" && n.props.accessibilityLabel.startsWith("Ask: ")))
    expect(starter.props.disabled).toBe(true);
});
it("LOW-8: a kept recording offered while History is open never locks her in History: Done still closes it", async () => {
  scope.dictation = { state: { ...idle, phase: "stopped", takes: [part(9)] }, available: true };
  scope.chat.showHistory = true;
  try {
    await show();
    const pills = find("HeaderPill");
    expect(pills.find((n) => n.props.title === "Done")?.props.disabled).toBe(false);
    expect(pills.find((n) => n.props.title === "New chat")?.props.disabled).toBe(true);
  } finally { scope.chat.showHistory = false; }
});
it("keeps the box for words to land in while the answer for a stopped recording is held", async () => {
  scope.dictation = { state: { ...idle, phase: "stopped", takes: [part(9)] }, available: true };
  await show();
  expect(find("HeaderPill").map((n) => [n.props.title, n.props.disabled])).toEqual([["New chat", true], ["History", true]]);
  expect(scope.hook.canDeliver).toBe(true);
});
it("records for the chat's own child and its context, so an id that arrives late never ends a recording", async () => {
  await show();
  expect(scope.hook.child).toBe("juniper");
  const before = scope.hook.place;
  scope.chat.conversation = "conversation-1";
  await act(async () => { renderer!.update(<AskScreen />); });
  expect(scope.hook.place).toBe(before);
  scope.chat.conversation = undefined;
});
it("k: after Done, focus moves to the box only in the chat the words went to, and only for the latest words", async () => {
  const shown = scope.chat.context, settled = async () => act(async () => { scope.spoken.splice(0).forEach((done) => done()); await Promise.resolve(); });
  await act(async () => { renderer = create(<AskScreen />, { createNodeMock: () => ({}) }); });
  try {
  scope.focus.mockClear();
  // Plain: once VoiceOver is done, the box.
  act(() => scope.hook.deliver("first.", false));
  await settled();
  expect(scope.focus).toHaveBeenCalledOnce();
  // Another chat comes on screen while VoiceOver is still talking: focus stays where she is.
  scope.focus.mockClear();
  act(() => scope.hook.deliver("second.", false));
  scope.chat.context = { ...shown, child_id: "kai" };
  await act(async () => { renderer!.update(<AskScreen />); });
  await settled();
  expect(scope.focus).not.toHaveBeenCalled();
  // History opened meanwhile: the same.
  scope.chat.context = shown;
  await act(async () => { renderer!.update(<AskScreen />); });
  act(() => scope.hook.deliver("third.", false));
  scope.chat.showHistory = true;
  await act(async () => { renderer!.update(<AskScreen />); });
  await settled();
  expect(scope.focus).not.toHaveBeenCalled();
  scope.chat.showHistory = false;
  await act(async () => { renderer!.update(<AskScreen />); });
  // Two deliveries: one move, for the latest.
  act(() => { scope.hook.deliver("fourth.", false); scope.hook.deliver("fifth.", false); });
  await settled();
  expect(scope.focus).toHaveBeenCalledOnce();
  } finally { scope.chat.showHistory = false; scope.chat.context = shown; scope.spoken.length = 0; }
});
it("says which chat is on screen from the live session, not this render, and nothing while an entry resolves", async () => {
  await show();
  expect(scope.hook.here()).toBe(scope.hook.place);
  const shown = scope.chat.context;
  // Another child's chat became live after this render (H1).
  scope.chat.context = { ...shown, child_id: "kai" };
  expect(scope.hook.here()).not.toBe(scope.hook.place);
  scope.chat.resolving = true;
  expect(scope.hook.here()).toBeNull();
  scope.chat.context = shown;
});
it("adds dictated words to the live question, not the one this render saw", async () => {
  scope.chat.question = "Old";
  await show();
  scope.chat.question = "Typed since";
  act(() => scope.hook.deliver("spoken.", false));
  expect(scope.chat.setQuestion).toHaveBeenCalledWith("Typed since spoken.");
});
it("nothing kept is offered until the chat has resolved", async () => {
  scope.chat.resolving = true;
  await show();
  expect(scope.hook.resolved).toBe(false);
});
it("while dictating, the entry switch and Ask without a specific entry are off for VoiceOver too", async () => {
  Object.assign(scope.chat, { context: { scope: "all", record_id: "rec-1", child_id: "juniper" }, focusContext: null });
  scope.dictation = { state: { ...idle, phase: "recording", takes: [part(10)] }, available: true };
  try {
    await show();
    const way = find("Button").find((n) => n.props.title === "Ask without a specific entry")!;
    expect(way.props.disabled).toBe(true);
    act(() => renderer!.unmount());
    Object.assign(scope.chat, { focusContext: { scope: "all", record_id: "rec-1", child_id: "juniper" } });
    await show();
    expect(find("FilterChips")[0].props.disabled).toBe(true);
  } finally { Object.assign(scope.chat, { context: { scope: "all", record_id: null, child_id: "juniper" }, focusContext: null }); }
});
it("folds only a sent question longer than 4,000 characters, with Show more, and VoiceOver still reads all of it", async () => {
  scope.chat.messages = [{ role: "user", content: "Words ".repeat(600).trim() }];
  await show();
  expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Show all of your question")).toHaveLength(0);
  act(() => renderer!.unmount());
  const long = "Words ".repeat(700).trim();
  scope.chat.messages = [{ role: "user", content: long }];
  await show();
  const bubble = renderer!.root.findAll((n) => n.props.accessibilityLabel === `You asked: ${long}`);
  expect(bubble).toHaveLength(1);
  const text = () => find("Text").find((n) => n.props.children === long)!;
  expect(text().props.numberOfLines).toBe(10);
  const more = renderer!.root.findAll((n) => n.props.accessibilityLabel === "Show all of your question")[0];
  act(() => more.props.onPress());
  expect(text().props.numberOfLines).toBeUndefined();
  act(() => renderer!.unmount());
  scope.chat.messages = [{ role: "user", content: "Short one." }];
  await show();
  expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Show all of your question")).toHaveLength(0);
});
it("Send now holds a question that's over Ask's byte guard, and keeps every emoji", async () => {
  scope.baby.state.bootstrap.ask.max_question_chars = 60000;
  try {
    await show();
    act(() => scope.hook.deliver("👶".repeat(40000), true));
    expect(scope.chat.setQuestion).toHaveBeenCalledWith("👶".repeat(40000));
    expect(scope.chat.send).not.toHaveBeenCalled();
  } finally { scope.baby.state.bootstrap.ask.max_question_chars = 50; }
});
