import React from "react";
import TestRenderer, { act, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { askDraftKey, askPatience, askUnreachable, pollDelay, useAskSession, type AskContext } from "./use-ask-session";
import { ApiError, askFailedMessage, askWorking } from "./api";
import { OfflineAccount, type OfflineSession } from "./offline-account";
const reloadSaves = new Set<() => Promise<unknown>>();
const offlineSession: OfflineSession = { account: { instance: "i", userId: "u", sessionId: "s" }, end: async () => {}, settles: () => () => {},
  flushes: (save) => { reloadSaves.add(save); return () => { reloadSaves.delete(save); }; } };

import { emptyState, optimisticRecord, type Conversation, type DeviceState, type EditorDraft } from "./models";

const scope = vi.hoisted(() => ({ account: null as unknown, foreground: null as null | ((state: string) => void),
  listeners: new Set<(state: string) => void>() }));
vi.mock("./context", () => ({ useBaby: () => scope.account }));
vi.mock("react-native", () => ({ AppState: { addEventListener: (_: string, fn: (s: string) => void) => {
  scope.listeners.add(fn);
  scope.foreground = state => { for (const listener of scope.listeners) listener(state); };
  return { remove() { scope.listeners.delete(fn); } };
} } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `unique-${++id}` }; });
let result: ReturnType<typeof useAskSession>, renderer: ReactTestRenderer | undefined;
const general: AskContext = { scope: "all", record_id: null, child_id: null };
function Probe({ recordId }: { recordId?: string }) { result = useAskSession(recordId); return null; }
const screens = new Map<string, ReturnType<typeof useAskSession>>();
function ScreenProbe({ name, focused, recordId }: { name: string; focused: boolean; recordId?: string }) {
  screens.set(name, useAskSession(recordId, focused)); return null;
}
function Dual({ pushed = false }: { pushed?: boolean }) {
  return React.createElement(React.Fragment, null,
    React.createElement(ScreenProbe, { name: "tab", focused: !pushed }),
    pushed ? React.createElement(ScreenProbe, { name: "entry", focused: true, recordId: "entry" }) : null);
}
function held<T>() { let release!: (value: T) => void; const promise = new Promise<T>((resolve) => { release = resolve; }); return { promise, release }; }
const row = (id = "entry", child_id: string | null = null) => optimisticRecord({
  id, child_id, kind: "source", title: "Saved advice", occurred_at: "2026-10-20T00:00:00Z", body: "", data: {},
});
const conversation = (context: AskContext, id = "history"): Conversation => ({
  id, ...context, messages: [{ role: "user", content: "Earlier question" }, { role: "assistant", content: "Earlier answer" }],
});
function setup() {
  let lease = 1;
  const account = {
    owner: "parent", current: () => true,
    state: { ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: true,
      profile: { display_name: "Parent", timezone: "Pacific/Guam", ai_consent: true }, children: [] } } as DeviceState,
    records: [] as ReturnType<typeof row>[],
    api: {
      lease: () => lease,
      record: vi.fn(async (id: string) => row(id)),
      conversations: vi.fn(async () => ({ items: [conversation(general)] })),
      conversation: vi.fn(async (id: string) => conversation(general, id)),
      chat: vi.fn(async (_body: Record<string, unknown>, _generation: number) => ({ conversation_id: "answer-conversation", message: "Answer", citations: [] })),
    },
    saveDraft: vi.fn(async (key: string, draft: EditorDraft | null, valid?: () => boolean) => {
      if (valid && !valid()) return;
      const drafts = { ...account.state.drafts }; if (draft) drafts[key] = draft; else delete drafts[key];
      account.state = { ...account.state, drafts };
    }),
    retire: () => { lease++; },
  };
  scope.account = account;
  return account;
}
async function mount(recordId?: string) { await act(async () => { renderer = TestRenderer.create(React.createElement(Probe, { recordId })); }); }
async function render(recordId?: string) { await act(async () => renderer!.update(React.createElement(Probe, { recordId }))); }
async function question(text = "Follow up") { await act(async () => result.setQuestion(text)); }
beforeEach(() => {
  screens.clear(); scope.listeners.clear();
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated")) throw Error(String(args[0]));
  });
});

it.each(["general", "history"])("keeps the newer %s draft across tab → focused Ask → Back → background/relaunch (M3)", async context => {
  const account = setup();
  await act(async () => { renderer = TestRenderer.create(React.createElement(Dual)); });
  if (context === "history") await act(async () => screens.get("tab")!.load("history"));
  await act(async () => screens.get("tab")!.setQuestion("Original tab draft"));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => renderer!.update(React.createElement(Dual, { pushed: true })));
  if (context === "history") await act(async () => screens.get("entry")!.load("history"));
  else await act(async () => screens.get("entry")!.selectScope("all"));
  await act(async () => screens.get("entry")!.setQuestion("Newer focused-screen draft"));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => renderer!.update(React.createElement(Dual)));
  expect(screens.get("tab")!.question).toBe("Newer focused-screen draft");
  await act(async () => scope.foreground!("background"));
  const key = askDraftKey(general, context === "history" ? "history" : undefined);
  expect(account.state.drafts[key]?.body).toBe("Newer focused-screen draft");
  await act(async () => renderer!.unmount());
  await mount();
  if (context === "history") await act(async () => result.load("history"));
  expect(result.question).toBe("Newer focused-screen draft");
});

it("does not let a hidden focused-screen send clear a newer tab draft (M3)", async () => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValueOnce(pending.promise);
  await act(async () => { renderer = TestRenderer.create(React.createElement(Dual)); });
  await act(async () => renderer!.update(React.createElement(Dual, { pushed: true })));
  await act(async () => screens.get("entry")!.selectScope("all"));
  await act(async () => screens.get("entry")!.setQuestion("Question in flight"));
  let sending!: Promise<void>; await act(async () => { sending = screens.get("entry")!.send(); });
  await act(async () => renderer!.update(React.createElement(Dual)));
  expect(screens.get("tab")!.question).toBe("Question in flight");
  await act(async () => screens.get("tab")!.setQuestion("Newer tab draft"));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => { pending.release({ conversation_id: "sent", message: "Old answer", citations: [] }); await sending; });
  expect(account.state.drafts[askDraftKey(general)]?.body).toBe("Newer tab draft");
  expect(screens.get("tab")!.messages).toEqual([]);
});

it("rejects a queued older owner write after a focused screen takes over (M3)", async () => {
  const account = setup(), pending = held<void>(), persist = account.saveDraft.getMockImplementation()!;
  account.saveDraft.mockImplementationOnce(async (...args) => { await pending.promise; return persist(...args); });
  await act(async () => { renderer = TestRenderer.create(React.createElement(Dual)); });
  await act(async () => screens.get("tab")!.setQuestion("Delayed old draft"));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => renderer!.update(React.createElement(Dual, { pushed: true })));
  await act(async () => screens.get("entry")!.selectScope("all"));
  await act(async () => screens.get("entry")!.setQuestion("New focused draft"));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  await act(async () => pending.release(undefined));
  expect(account.state.drafts[askDraftKey(general)]?.body).toBe("New focused draft");
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });

it("starts a general new chat from an old care conversation, from History, without losing a draft", async () => {
  const account = setup();
  account.api.conversation.mockResolvedValue(conversation({ scope: "care", record_id: null, child_id: null }, "old"));
  await mount();
  await act(async () => result.load("old"));
  expect(result.messages).toHaveLength(2);
  await act(async () => { await result.openHistory(); });
  expect(result.showHistory).toBe(true);
  await act(async () => { result.startNew(); });
  expect(result.showHistory).toBe(false);
  expect(result.messages).toEqual([]);
  expect(result.conversation).toBeUndefined();
  expect(result.context).toEqual(general);
  await question("Fresh question");
  await act(async () => { await result.send(); });
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ scope: "all", conversation_id: undefined, message: "Fresh question" });
});

it("keeps a new chat on the entry a focused screen opened for", async () => {
  const account = setup();
  await mount("entry");
  await question("About this");
  await act(async () => { await result.send(); });
  expect(result.conversation).toBe("answer-conversation");
  await act(async () => { result.startNew(); });
  expect(result.messages).toEqual([]);
  expect(result.conversation).toBeUndefined();
  expect(result.context.record_id).toBe("entry");
  expect(result.focusedTitle).toBe("Saved advice");
  await question("Another");
  await act(async () => { await result.send(); });
  expect(account.api.chat.mock.calls[1][0]).toMatchObject({ record_id: "entry", conversation_id: undefined });
});

type Cleared = ReturnType<typeof result.startNew>;
it.each([["typed on an empty chat", false], ["whose answer never came", true]])("New chat clears a question %s, and Undo puts it back", async (_name, failed) => {
  const account = setup();
  await mount();
  await question("A long question");
  if (failed) { account.api.chat.mockRejectedValueOnce(Error("No connection")); await act(async () => { await result.send(); }); }
  let cleared: Cleared;
  await act(async () => { cleared = result.startNew(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect([result.question, result.turn, result.error]).toEqual(["", null, ""]);
  expect(account.state.drafts[askDraftKey(general)]).toBeFalsy();
  expect(cleared!.valid()).toBe(true);
  await act(async () => cleared!.putBack());
  expect(result.question).toBe("A long question");
  // Never over words typed since.
  await question("Something newer");
  expect(cleared!.valid()).toBe(false);
  await act(async () => cleared!.putBack());
  expect(result.question).toBe("Something newer");
  if (failed) {
    // Sent again, it's a new question, not the old one's retry.
    const [first] = account.api.chat.mock.calls[0];
    await act(async () => { await result.send(); });
    expect(account.api.chat.mock.calls[1][0].request_id).not.toBe(first.request_id);
  }
});

it("New chat's Undo never puts an entry's question into another chat, or another baby's", async () => {
  const account = setup();
  await mount("entry");
  await question("About this entry");
  let cleared: Cleared;
  await act(async () => { cleared = result.startNew(); });
  await act(async () => result.switchFocus("all"));
  expect(cleared!.valid()).toBe(false);
  await act(async () => cleared!.putBack());
  expect(result.question).toBe("");
  await act(async () => renderer!.unmount());
  account.state.drafts = {};
  await mount();
  await question("About the first baby");
  await act(async () => { cleared = result.startNew(); });
  account.state.selectedChild = "another-baby";
  await render();
  expect(cleared!.valid()).toBe(false);
  await act(async () => cleared!.putBack());
  expect(result.question).toBe("");
});

it("New chat leaves a question typed in an older chat where it was", async () => {
  setup();
  await mount();
  await act(async () => result.load("history"));
  await question("A follow-up");
  let cleared: Cleared;
  await act(async () => { cleared = result.startNew(); });
  expect([cleared!, result.question]).toEqual([undefined, ""]);
  await act(async () => result.load("history"));
  expect(result.question).toBe("A follow-up");
});

it("ignores New chat while an answer is on its way", async () => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValueOnce(pending.promise);
  await mount();
  await question("In flight");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await act(async () => { result.startNew(); });
  await act(async () => { pending.release({ conversation_id: "kept", message: "Answer", citations: [] }); await sending; });
  expect(result.conversation).toBe("kept");
  expect(result.messages.map((m) => m.content)).toEqual(["In flight", "Answer"]);
});

it("stays in the chat she was in when an urgent reply comes back that the server couldn't keep (no conversation id)", async () => {
  const account = setup();
  account.api.chat.mockResolvedValueOnce({ conversation_id: "history", message: "Answer", citations: [] })
    .mockResolvedValueOnce({ conversation_id: null, message: "Call your doctor now.", citations: [] } as never);
  await mount();
  await question("Juniper has a rash"); await act(async () => result.send());
  expect(result.conversation).toBe("history");
  await question("Now she has a fever"); await act(async () => result.send());
  expect(result.conversation).toBe("history");
  expect(result.messages.map((message) => message.content)).toEqual(["Juniper has a rash", "Answer", "Now she has a fever", "Call your doctor now."]);
  // Her next question goes on in the same chat.
  await question("What should I watch for?"); await act(async () => result.send());
  expect(account.api.chat.mock.calls[2][0]).toMatchObject({ conversation_id: "history", message: "What should I watch for?" });
  // A brand-new chat with nothing to keep the reply in stays new.
  await act(async () => { result.startNew(); });
  account.api.chat.mockResolvedValueOnce({ conversation_id: null, message: "Call your doctor now.", citations: [] } as never);
  await question("Juniper isn't breathing right"); await act(async () => result.send());
  expect(result.conversation).toBeUndefined();
});
it("restores scope/record/child metadata before a history follow-up, matching the real API context contract", async () => {
  const account = setup(), context: AskContext = { scope: "care", record_id: null, child_id: "other-child" };
  account.api.conversation.mockResolvedValue(conversation(context));
  account.api.chat.mockImplementation(async (body) => {
    if (body.scope !== context.scope || body.child_id !== context.child_id || body.record_id != null)
      throw Error("409 Conversation context changed");
    return { conversation_id: "history", message: "Correct followup", citations: [] };
  });
  await mount();
  await act(async () => result.load("history"));
  await question(); await act(async () => result.send());
  expect(result.error).toBe("");
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ conversation_id: "history", scope: "care", child_id: "other-child" });
  expect(result.messages.map((message) => message.content)).toEqual(["Earlier question", "Earlier answer", "Follow up", "Correct followup"]);
});
it("restores a focused history record not in cache and reviews proposals for its child, not the global filter", async () => {
  const account = setup(), context: AskContext = { scope: "all", record_id: "old-entry", child_id: "history-child" };
  account.state.selectedChild = "global-child";
  account.api.conversation.mockResolvedValue(conversation(context));
  await mount(); await act(async () => result.load("history"));
  await question(); await act(async () => result.send());
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ record_id: "old-entry", child_id: "history-child" });
  await act(async () => { await result.review({ kind: "routine", title: "Chosen plan", body: "", data: { enabled: true } }); });
  const proposal = account.saveDraft.mock.calls.find(([key]) => key.startsWith("proposal:"))![1]!;
  expect(proposal.child_id).toBe("history-child");
  expect(proposal.data.enabled).toBe(false);
});
it("asks about the baby a link names, and a new chat or scope stays on her, while Today's baby is left alone", async () => {
  const account = setup(); account.state.selectedChild = "global-child";
  await act(async () => { renderer = TestRenderer.create(React.createElement(function Linked() { result = useAskSession(undefined, true, undefined, "linked-child"); return null; })); });
  expect(result.context.child_id).toBe("linked-child");
  await question(); await act(async () => result.send());
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ child_id: "linked-child" });
  await act(async () => { result.startNew(); });
  expect(result.context.child_id).toBe("linked-child");
  await act(async () => result.selectScope("care"));
  expect(result.context).toMatchObject({ scope: "care", child_id: "linked-child" });
  expect(account.state.selectedChild).toBe("global-child");
});
it("resolves an uncached general entry before sending, overriding a selected child's filter and old scope", async () => {
  const account = setup(); account.state.selectedChild = "selected-child";
  await mount(); await act(async () => result.selectScope("care"));
  const pending = held<ReturnType<typeof row>>(); account.api.record.mockReturnValue(pending.promise);
  await render("old-general-entry");
  expect(result.resolving).toBe(true);
  await act(async () => result.send()); expect(account.api.chat).not.toHaveBeenCalled();
  await act(async () => pending.release(row("old-general-entry", null)));
  expect(result.context).toEqual({ scope: "all", record_id: "old-general-entry", child_id: null });
  await question(); await act(async () => result.send());
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ scope: "all", record_id: "old-general-entry", child_id: null });
});
it("retries a failed focused-record lookup without sending an unverified child context", async () => {
  const account = setup(); account.api.record.mockRejectedValueOnce(Error("offline"));
  await mount("entry"); expect(result.error).toContain("offline"); expect(result.resolving).toBe(true);
  await act(async () => result.retryFocus());
  expect(result.resolving).toBe(false);
  expect(result.context.record_id).toBe("entry");
});
it("refreshes cached focus metadata after a source was reassigned or detached from a child", async () => {
  const account = setup();
  account.state.selectedChild = "old-child";
  account.records = [row("entry", "old-child")];
  account.api.record.mockResolvedValue(row("entry", null));
  await mount("entry"); await question(); await act(async () => result.send());
  expect(account.api.record).toHaveBeenCalledWith("entry");
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ record_id: "entry", child_id: null, scope: "all" });
});
it("retires late sends when another conversation loads, leaving each question in its own context", async () => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValueOnce(pending.promise);
  account.api.conversation.mockResolvedValue(conversation({ ...general, scope: "care" }, "loaded"));
  await mount(); await question("Original question");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await act(async () => result.load("loaded"));
  await act(async () => { pending.release({ conversation_id: "old", message: "Wrong context answer", citations: [] }); await sending; });
  expect(result.conversation).toBe("loaded");
  expect(result.messages.map((message) => message.content)).toEqual(["Earlier question", "Earlier answer"]);
  expect(account.state.drafts[askDraftKey(general)]?.body).toBe("Original question");
});
it("discards out-of-order conversation loads and focused-entry resolutions", async () => {
  const account = setup(), old = held<Conversation>();
  account.api.conversation.mockReturnValueOnce(old.promise);
  await mount(); let loading!: Promise<void>; await act(async () => { loading = result.load("old"); });
  await act(async () => result.load("new"));
  await act(async () => { old.release(conversation({ ...general, scope: "care" }, "old")); await loading; });
  expect(result.conversation).toBe("new");
  const entry = held<ReturnType<typeof row>>(); account.api.record.mockReturnValueOnce(entry.promise);
  await render("old-entry"); await render("new-entry");
  await act(async () => entry.release(row("old-entry", "wrong-child")));
  expect(result.context).toEqual({ ...general, record_id: "new-entry" });
});
it.each(["child", "generation", "consent", "owner", "unmount"])("fences a held answer on %s change", async (change) => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValue(pending.promise);
  await mount(); await question(); let sending!: Promise<void>;
  await act(async () => { sending = result.send(); });
  if (change === "child") account.state = { ...account.state, selectedChild: "another-child" };
  if (change === "generation") { account.retire(); account.state = { ...emptyState(), bootstrap: { ...account.state.bootstrap!, generation: 2 } }; }
  if (change === "consent") account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, profile: { ...account.state.bootstrap!.profile, ai_consent: false } } };
  if (change === "owner") { const next = setup(); next.owner = "next-parent"; }
  if (change === "unmount") { await act(async () => renderer!.unmount()); renderer = undefined; }
  else await render();
  await act(async () => { pending.release({ conversation_id: "old", message: "Obsolete answer", citations: [] }); await sending; });
  expect(result.messages.some((message) => message.content === "Obsolete answer")).toBe(false);
});
it.each(["scope", "child", "consent", "generation", "owner"])("fences late history-list responses after %s changes", async (change) => {
  const account = setup(), pending = held<{ items: Conversation[] }>();
  account.api.conversations.mockReturnValue(pending.promise);
  await mount(); let listing!: Promise<void>; await act(async () => { listing = result.openHistory(); });
  if (change === "scope") await act(async () => result.selectScope("care"));
  else {
    if (change === "child") account.state = { ...account.state, selectedChild: "other-child" };
    if (change === "consent") account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, profile: { ...account.state.bootstrap!.profile, ai_consent: false } } };
    if (change === "generation") { account.retire(); account.state = { ...emptyState(), bootstrap: { ...account.state.bootstrap!, generation: 2 } }; }
    if (change === "owner") { const next = setup(); next.owner = "new-parent"; }
    await render();
  }
  await act(async () => { pending.release({ items: [conversation(general)] }); await listing; });
  expect(result.history).toEqual([]);
});
it("preserves immediate unsent drafts across scopes and children, keeping retry IDs only for identical context", async () => {
  const account = setup(); account.api.chat.mockRejectedValue(Error("offline"));
  await mount(); await question("For general context"); await act(async () => result.send());
  const firstId = account.api.chat.mock.calls[0][0].request_id;
  await act(async () => result.selectScope("care")); await question("Care draft");
  await act(async () => result.selectScope("all"));
  expect(result.question).toBe("For general context"); expect(result.requestId).toBe(firstId);
  await act(async () => result.send()); expect(account.api.chat.mock.calls[1][0].request_id).toBe(firstId);
  account.state = { ...account.state, selectedChild: "child" }; await render();
  expect(result.question).toBe(""); await question("Child draft"); await act(async () => result.send());
  expect(account.api.chat.mock.calls[2][0].request_id).not.toBe(firstId);
  account.state = { ...account.state, selectedChild: null }; await render();
  expect(result.question).toBe("For general context");
  expect(account.state.drafts[askDraftKey({ ...general, child_id: "child" })]?.body).toBe("Child draft");
});
it("restores persisted retry IDs after restart and clears the saved draft after a successful replay", async () => {
  const account = setup();
  account.state.drafts[askDraftKey(general)] = { id: "draft", kind: "journal", title: "Unsent question", body: "Saved question", child_id: null,
    occurred_at: "2026-10-20T00:00:00Z", files: [], data: { ...general, request_id: "durable-request" } };
  await mount(); expect(result.question).toBe("Saved question");
  await act(async () => result.send());
  expect(account.api.chat.mock.calls[0][0].request_id).toBe("durable-request");
  expect(account.state.drafts[askDraftKey(general)]).toBeUndefined();
  expect(result.question).toBe("");
});
it("flushes the latest unsent text on background/unmount and never double-submits synchronously", async () => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValue(pending.promise);
  await mount(); await question("Latest text");
  await act(async () => scope.foreground!("background"));
  expect(account.state.drafts[askDraftKey(general)]?.body).toBe("Latest text");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); void result.send(); });
  expect(account.api.chat).toHaveBeenCalledOnce();
  await act(async () => { pending.release({ conversation_id: "answer", message: "Answer", citations: [] }); await sending; });
});

it("proposal review preserves a held answer and the send guard", async () => {
  const a=setup(), pending=held<Awaited<ReturnType<typeof a.api.chat>>>(); a.api.chat.mockReturnValue(pending.promise);
  await mount(); await question("Pending followup"); let first!:Promise<void>,second!:Promise<void>;
  await act(async()=>{first=result.send();});
  await act(async()=>{await result.review({kind:"routine",title:"Earlier proposal",body:"",data:{}});});
  const busy=result.busy;
  await act(async()=>{second=result.send();}); const calls=a.api.chat.mock.calls.length;
  await act(async()=>{pending.release({conversation_id:"same",message:"Preserved answer",citations:[]});await Promise.all([first,second]);});
  expect(busy).toBe(true); expect(calls).toBe(1);
  expect(result.messages.map(m=>m.content)).toEqual(["Pending followup","Preserved answer"]);
  expect(a.state.drafts[askDraftKey(general)]).toBeUndefined();
});
it("proposal review preserves a held conversation load", async () => {
  const a=setup(), pending=held<Conversation>(); a.api.conversation.mockReturnValue(pending.promise);
  await mount(); let loading!:Promise<void>; await act(async()=>{loading=result.load("history");});
  await act(async()=>{await result.review({kind:"routine",title:"Earlier proposal",body:"",data:{}});}); const busy=result.busy;
  await act(async()=>{pending.release(conversation({...general,scope:"care"},"history"));await loading;});
  expect(busy).toBe(true); expect(result.conversation).toBe("history"); expect(result.context.scope).toBe("care");
});

it("leaves History on Send so the pending conversation and answer are visible", async () => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValueOnce(pending.promise);
  await mount();
  await question("Find my packing notes");
  await act(async () => result.openHistory());
  expect(result.showHistory).toBe(true);
  let sending!: Promise<void>;
  await act(async () => { sending = result.send(); });
  expect(result.showHistory).toBe(false);
  expect(result.busy).toBe(true);
  await act(async () => {
    pending.release({ conversation_id: "answer", message: "Your packing notes are here.", citations: [] });
    await sending;
  });
  expect(result.showHistory).toBe(false);
  expect(result.messages.map(message => message.content)).toEqual(["Find my packing notes", "Your packing notes are here."]);
});

it("shows an urgent reply that couldn't be saved, and the next question starts a new chat", async () => {
  const account = setup();
  account.api.chat.mockResolvedValueOnce({ conversation_id: null, message: "Call 911", citations: [], help: "baby_unwell" } as never);
  await mount();
  await question("My baby is not breathing");
  await act(async () => { await result.send(); });
  expect(result.messages[1]).toMatchObject({ content: "Call 911", help: "baby_unwell" });
  expect(result.conversation).toBeUndefined();
});
function withNewAsk(account: ReturnType<typeof setup>, acknowledged: number | undefined) {
  Object.assign(account.api, { renameConversation: vi.fn(async (_id: string, title: string) => ({ title })), deleteConversation: vi.fn(async () => undefined) });
  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, ask_consent_version: 1,
    profile: { ...account.state.bootstrap!.profile, ai_consent_version: acknowledged } } };
  return account.api as typeof account.api & { renameConversation: ReturnType<typeof vi.fn>; deleteConversation: ReturnType<typeof vi.fn> };
}

it.each([[1, true], [0, false], [undefined, false]])("asks for the new Ask when version %s is acknowledged: %s", async (acknowledged, expected) => {
  const account = setup();
  withNewAsk(account, acknowledged);
  await mount();
  await question();
  await act(async () => { await result.send(); });
  const body = account.api.chat.mock.calls[0][0];
  expect("ask_v2" in body).toBe(expected);
});

it("keeps an answer's sources and help with its message", async () => {
  const account = setup(), sources = [{ url: "https://www.cdc.gov/x", title: "CDC", domain: "www.cdc.gov", ref: "S1" }];
  account.api.chat.mockResolvedValueOnce({ conversation_id: "c", message: "Answer [S1]", citations: [], sources, help: "harm" } as never);
  await mount();
  await question();
  await act(async () => { await result.send(); });
  expect(result.messages[1]).toMatchObject({ sources, help: "harm" });
});

it("deleting the open conversation returns to a new chat, with its messages gone", async () => {
  const account = setup(), api = withNewAsk(account, 1);
  await mount();
  await act(async () => result.load("history"));
  expect(result.messages).toHaveLength(2);
  await act(async () => { expect(await result.deleteConversation("history")).toBe(true); });
  expect(api.deleteConversation).toHaveBeenCalledWith("history", 1);
  expect(result.messages).toEqual([]);
  expect(result.conversation).toBeUndefined();
});

it("deleting another conversation leaves this one open and takes it off the list", async () => {
  const account = setup();
  withNewAsk(account, 1);
  await mount();
  await act(async () => result.load("history"));
  await act(async () => { await result.openHistory(); });
  expect(result.history.map((item) => item.id)).toEqual(["history"]);
  await act(async () => { await result.deleteConversation("history"); });
  expect(result.history).toEqual([]);
});

it("treats an already-deleted conversation as deleted, and reports other failures", async () => {
  const account = setup(), api = withNewAsk(account, 1);
  const { ApiError } = await import("./api");
  await mount();
  api.deleteConversation.mockRejectedValueOnce(new ApiError("Item unavailable", 404));
  await act(async () => { expect(await result.deleteConversation("gone")).toBe(true); });
  expect(result.error).toBe("");
  api.deleteConversation.mockRejectedValueOnce(new ApiError("Couldn't reach the service", 503));
  await act(async () => { expect(await result.deleteConversation("x")).toBe(false); });
  expect(result.error).not.toBe("");
});

it("renames in the list and reports a failure", async () => {
  const account = setup(), api = withNewAsk(account, 1);
  await mount();
  await act(async () => { await result.openHistory(); });
  await act(async () => { expect(await result.renameConversation("history", "Latch help")).toBe(true); });
  expect(api.renameConversation).toHaveBeenCalledWith("history", "Latch help", 1);
  expect(result.history[0].title).toBe("Latch help");
  api.renameConversation.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { expect(await result.renameConversation("history", "Other")).toBe(false); });
  expect(result.history[0].title).toBe("Latch help");
});

it("a day's chat sends its date only to the new Ask, and keeps its own draft", async () => {
  const account = setup();
  withNewAsk(account, 1);
  await act(async () => { renderer = TestRenderer.create(React.createElement(function Day() { result = useAskSession(undefined, true, "2026-11-03"); return null; })); });
  await question("How was this day?");
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(account.state.drafts[askDraftKey({ ...general, focus_date: "2026-11-03" })]?.body).toBe("How was this day?");
  expect(account.state.drafts[askDraftKey(general)]).toBeUndefined();
  await act(async () => { await result.send(); });
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ ask_v2: true, focus_date: "2026-11-03" });
});

it("without the new Ask a day's chat sends no date", async () => {
  const account = setup();
  await act(async () => { renderer = TestRenderer.create(React.createElement(function Day() { result = useAskSession(undefined, true, "2026-11-03"); return null; })); });
  await question("How was this day?");
  await act(async () => { await result.send(); });
  expect("focus_date" in account.api.chat.mock.calls[0][0]).toBe(false);
});

it("a suggested event opens for review on its own date, and nothing saves until then", async () => {
  const account = setup();
  await mount();
  await act(async () => { await result.review({ kind: "journal", title: "T", body: "", data: {}, occurred_at: "2026-11-12T09:30:00+10:00" }); });
  const saved = Object.values(account.state.drafts)[0];
  expect(saved.occurred_at).toBe("2026-11-12T09:30:00+10:00");
  expect(account.api.chat).not.toHaveBeenCalled();
});

it("reopening a day's chat picks its day back up", async () => {
  const account = setup();
  withNewAsk(account, 1);
  account.api.conversation.mockResolvedValueOnce({ ...conversation(general, "day-chat"), focus_date: "2026-11-03" } as never);
  await mount();
  await act(async () => { await result.load("day-chat"); });
  expect(result.context.focus_date).toBe("2026-11-03");
  await question("And feeds?");
  await act(async () => { await result.send(); });
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ focus_date: "2026-11-03", conversation_id: "day-chat" });
});

it("with AI off, a question still goes to the server, which answers anything urgent", async () => {
  const account = setup();
  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, profile: { ...account.state.bootstrap!.profile, ai_consent: false } } };
  account.api.chat.mockResolvedValueOnce({ conversation_id: "c", message: "Call 911", citations: [], help: "baby_unwell" } as never);
  await mount();
  await question("My baby is not breathing");
  await act(async () => { await result.send(); });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  expect(result.messages[1]).toMatchObject({ content: "Call 911", help: "baby_unwell" });
});

it("with AI off, a connection failure does not falsely ask for AI permission", async () => {
  const account = setup();
  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, profile: { ...account.state.bootstrap!.profile, ai_consent: false } } };
  account.api.chat.mockRejectedValueOnce(new Error("Request failed"));
  await mount();
  await question("How was today?");
  await act(async () => { await result.send(); });
  expect(result.error).toBe("Request failed");
});

it("switches an entry's chat to everything and back, each side keeping its own conversation and draft", async () => {
  const account = setup();
  await mount("entry");
  const home = { scope: "all", record_id: "entry", child_id: null };
  expect(result.focusContext).toEqual(home);
  expect(result.onFocus).toBe(true);
  await question("About this post");
  await act(async () => { await result.send(); });
  expect(result.conversation).toBe("answer-conversation");
  await act(async () => result.switchFocus("all"));
  expect(result.onFocus).toBe(false);
  expect(result.context).toEqual(general);
  expect(result.messages).toEqual([]);
  await question("Across everything");
  account.api.chat.mockResolvedValueOnce({ conversation_id: "general-conversation", message: "General answer", citations: [] });
  await act(async () => { await result.send(); });
  expect(account.api.chat.mock.calls[1][0]).toMatchObject({ record_id: undefined, conversation_id: undefined });
  await act(async () => result.switchFocus("entry"));
  expect(result.onFocus).toBe(true);
  expect(result.conversation).toBe("answer-conversation");
  expect(result.messages.map((m) => m.content)).toEqual(["About this post", "Answer"]);
  expect(result.focusedTitle).toBe("Saved advice");
  await act(async () => result.switchFocus("all"));
  expect(result.conversation).toBe("general-conversation");
  await question("Unsent general draft");
  await act(async () => result.switchFocus("entry"));
  expect(result.question).toBe("");
  await act(async () => result.switchFocus("all"));
  expect(result.question).toBe("Unsent general draft");
});

it("offers no switch on a general Ask, and a day's chat switches back to its day", async () => {
  const account = setup();
  withNewAsk(account, 1);
  await mount();
  expect(result.focusContext).toBeNull();
  await act(async () => result.switchFocus("entry"));
  expect(result.context).toEqual(general);
  await act(async () => renderer!.unmount());
  await act(async () => { renderer = TestRenderer.create(React.createElement(function Day() { result = useAskSession(undefined, true, "2026-11-03"); return null; })); });
  expect(result.onFocus).toBe(true);
  await act(async () => result.switchFocus("all"));
  expect(result.context.focus_date).toBeUndefined();
  await act(async () => result.switchFocus("entry"));
  expect(result.context.focus_date).toBe("2026-11-03");
});

it("forgets a deleted conversation on the other side of the switch", async () => {
  const account = setup();
  Object.assign(account.api, { deleteConversation: vi.fn(async () => undefined) });
  await mount("entry");
  await question("About this post");
  await act(async () => { await result.send(); });
  await act(async () => result.switchFocus("all"));
  await act(async () => { await result.deleteConversation("answer-conversation"); });
  await act(async () => result.switchFocus("entry"));
  expect(result.conversation).toBeUndefined();
  expect(result.messages).toEqual([]);
  expect(result.context.record_id).toBe("entry");
});

it("brings back a side left through History, with its latest messages", async () => {
  const account = setup();
  await mount("entry");
  await question("About this post");
  await act(async () => { await result.send(); });
  account.api.conversation.mockResolvedValueOnce(conversation(general, "general-chat"));
  await act(async () => { await result.load("general-chat"); });
  expect(result.onFocus).toBe(false);
  await act(async () => result.switchFocus("entry"));
  expect(result.conversation).toBe("answer-conversation");
  await question("Second about the post");
  account.api.chat.mockResolvedValueOnce({ conversation_id: "answer-conversation", message: "Second answer", citations: [] });
  await act(async () => { await result.send(); });
  await act(async () => result.switchFocus("all"));
  expect(result.conversation).toBe("general-chat");
  await act(async () => result.switchFocus("entry"));
  expect(result.messages.map((m) => m.content)).toEqual(["About this post", "Answer", "Second about the post", "Second answer"]);
});

it("reopening Ask from the same entry carries on its newest conversation, and starts fresh with none or no connection", async () => {
  const account = setup(), entry: AskContext = { scope: "all", record_id: "entry", child_id: null };
  account.api.conversations.mockResolvedValue({ items: [
    { ...conversation(general, "general-chat"), updated_at: "2026-11-15T10:00:00Z" },
    { ...conversation(entry, "older-entry-chat"), updated_at: "2026-11-14T10:00:00Z" },
    { ...conversation(entry, "newest-entry-chat"), updated_at: "2026-11-15T09:00:00Z" },
    { ...conversation({ ...entry, record_id: "other" }, "other-entry-chat"), updated_at: "2026-11-16T09:00:00Z" },
  ] });
  account.api.conversation.mockImplementation(async (id: string) => conversation(entry, id));
  await mount("entry");
  expect(result.conversation).toBe("newest-entry-chat");
  expect(result.messages.map((m) => m.content)).toEqual(["Earlier question", "Earlier answer"]);
  expect(result.onFocus).toBe(true);
  // New chat on it still starts fresh, on the same entry.
  await act(async () => { result.startNew(); });
  expect(result.conversation).toBeUndefined();
  expect(result.context.record_id).toBe("entry");
  await act(async () => renderer!.unmount());
  account.api.conversations.mockResolvedValue({ items: [conversation(general, "general-chat")] });
  await mount("entry");
  expect(result.conversation).toBeUndefined();
  expect(result.messages).toEqual([]);
  await act(async () => renderer!.unmount());
  account.api.conversations.mockRejectedValue(new Error("Offline"));
  await mount("entry");
  expect(result.conversation).toBeUndefined();
  expect(result.context.record_id).toBe("entry");
  expect(result.error).toBe("");
});

it("reopening a day carries on its newest conversation unless she has already started typing", async () => {
  const account = setup(), day: AskContext = { scope: "all", record_id: null, child_id: null, focus_date: "2026-11-03" };
  account.api.conversations.mockResolvedValue({ items: [conversation(day, "day-chat")] });
  account.api.conversation.mockImplementation(async (id: string) => conversation(day, id));
  const Day = function Day() { result = useAskSession(undefined, true, "2026-11-03"); return null; };
  await act(async () => { renderer = TestRenderer.create(React.createElement(Day)); });
  expect(result.conversation).toBe("day-chat");
  await act(async () => renderer!.unmount());
  const pending = held<{ items: Conversation[] }>();
  account.api.conversations.mockReturnValueOnce(pending.promise);
  await act(async () => { renderer = TestRenderer.create(React.createElement(Day)); });
  await question("Typed first");
  await act(async () => { pending.release({ items: [conversation(day, "day-chat")] }); });
  expect(result.conversation).toBeUndefined();
  expect(result.question).toBe("Typed first");
});

it("saves her half-typed question at once when Clerk is about to reload under it offline, and says when it couldn't", async () => {
  const account = setup();
  reloadSaves.clear();
  await act(async () => { renderer = TestRenderer.create(React.createElement(OfflineAccount.Provider, { value: offlineSession }, React.createElement(Probe))); });
  await question("Is this normal?");
  expect(reloadSaves.size).toBe(1);
  const [save] = reloadSaves;
  account.saveDraft.mockClear();
  await act(async () => { await save(); });
  expect(account.saveDraft).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: "Is this normal?" }), expect.any(Function));
  account.saveDraft.mockRejectedValueOnce(Error("disk full"));
  await expect(save()).rejects.toThrow("disk full");
});

// PR 6: her question shows at once, and a slow answer is waited for with the same request ID instead of called offline.
const stillWorking = (status = 0) => new ApiError("Ask is still working on your question.", status, false, undefined, askWorking);
const offlineFailure = () => new ApiError("Could not connect. You’re offline. Your work is saved on this phone and can retry when you reconnect.", 0);
async function wait(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }

it("shows her question at once as a working turn, keeping it saved until the answer lands", async () => {
  const account = setup(), pending = held<Awaited<ReturnType<typeof account.api.chat>>>();
  account.api.chat.mockReturnValueOnce(pending.promise);
  await mount(); await question("How did she sleep?");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  expect(result.turn).toMatchObject({ text: "How did she sleep?", state: "working" });
  expect(result.messages).toEqual([]);
  // Still the saved draft with its request ID, so a closed app can ask for the same answer again.
  expect(result.question).toBe("How did she sleep?");
  expect(account.state.drafts[askDraftKey(general)]?.data.request_id).toBe(result.requestId);
  await act(async () => { pending.release({ conversation_id: "c", message: "Eleven hours", citations: [] }); await sending; });
  expect(result.turn).toBeNull();
  expect(result.messages.map((m) => m.content)).toEqual(["How did she sleep?", "Eleven hours"]);
  expect(result.question).toBe("");
});

// No jitter unless a test asks for it: checks land at 6, 16, 31, 51, 71… seconds.
const steady = () => vi.spyOn(Math, "random").mockReturnValue(0.5);
/** When each chat went out, in seconds since the first. */
function sentAt(account: ReturnType<typeof setup>, respond: () => Promise<never> | Promise<{ conversation_id: string; message: string; citations: never[] }>) {
  const times: number[] = [];
  account.api.chat.mockImplementation(() => { times.push(Date.now()); return respond(); });
  return () => times.map((time) => (time - times[0]) / 1000);
}

it("checks gently, 6 then 10 then 15 then 20 seconds apart, each within 15% either way", () => {
  const random = vi.spyOn(Math, "random");
  random.mockReturnValue(0.5); expect([0, 1, 2, 3, 4, 9].map(pollDelay)).toEqual([6000, 10000, 15000, 20000, 20000, 20000]);
  random.mockReturnValue(0); expect(pollDelay(0)).toBe(5100); expect(pollDelay(7)).toBe(17000);
  random.mockReturnValue(0.9999999); expect(pollDelay(0)).toBe(6900); expect(pollDelay(7)).toBe(23000);
});

it("on the 45-second timeout says still working, then asks again with the same request until the answer arrives", async () => {
  steady(); const account = setup();
  account.api.chat.mockRejectedValueOnce(stillWorking()).mockRejectedValueOnce(stillWorking(409))
    .mockResolvedValueOnce({ conversation_id: "c", message: "Slow answer", citations: [] });
  await mount(); await question("A long one");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  expect(result.turn?.state).toBe("slow");
  expect(result.error).toBe("");
  await wait(5999); expect(account.api.chat).toHaveBeenCalledTimes(1);
  await wait(1); expect(account.api.chat).toHaveBeenCalledTimes(2);
  await wait(10000); await act(async () => { await sending; });
  expect(account.api.chat).toHaveBeenCalledTimes(3);
  const bodies = account.api.chat.mock.calls.map(([body]) => body);
  expect(bodies[1]).toEqual(bodies[0]); expect(bodies[2]).toEqual(bodies[0]);
  expect(result.turn).toBeNull();
  expect(result.error).toBe("");
  expect(result.messages.map((m) => m.content)).toEqual(["A long one", "Slow answer"]);
});

it("says offline at once only when the phone really is offline, keeping the question to retry with the same ID", async () => {
  const account = setup();
  (account as { online?: boolean }).online = false;
  account.api.chat.mockRejectedValueOnce(offlineFailure());
  await mount(); await question("Vitamin D?");
  await act(async () => { await result.send(); });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  expect(result.error).toContain("You’re offline");
  expect(result.turn).toMatchObject({ text: "Vitamin D?", state: "failed" });
  expect(result.busy).toBe(false);
  const first = account.api.chat.mock.calls[0][0].request_id;
  (account as { online?: boolean }).online = true;
  await act(async () => { await result.send(); });
  expect(account.api.chat.mock.calls[1][0].request_id).toBe(first);
  expect(result.turn).toBeNull();
  expect(result.messages.map((m) => m.content)).toEqual(["Vitamin D?", "Answer"]);
});

it("tries a dropped connection again while the phone is online, then says it couldn't reach Håfa Baby, not offline", async () => {
  steady(); const account = setup();
  account.api.chat.mockRejectedValueOnce(offlineFailure()).mockResolvedValueOnce({ conversation_id: "c", message: "Got it", citations: [] });
  await mount(); await question("One");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  expect(result.turn?.state).toBe("working");
  await wait(6000); await act(async () => { await sending; });
  expect(result.messages.map((m) => m.content)).toEqual(["One", "Got it"]);
  account.api.chat.mockRejectedValue(offlineFailure());
  await question("Two");
  await act(async () => { sending = result.send(); });
  await wait(16000); await act(async () => { await sending; });
  expect(account.api.chat).toHaveBeenCalledTimes(5);
  expect(result.turn?.state).toBe("failed");
  expect(result.error).toBe(askUnreachable);
  expect(result.error).not.toContain("offline");
  await wait(60000); expect(account.api.chat).toHaveBeenCalledTimes(5);
});

it("stops checking safely inside the server's 3-minute lease, and only her tap asks again", async () => {
  steady(); const account = setup(), times = sentAt(account, () => Promise.reject(stillWorking(409)));
  await mount(); await question("Never ends");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await wait(askPatience + 15000); await act(async () => { await sending; });
  expect(askPatience).toBeLessThanOrEqual(170000);
  expect(times()).toEqual([0, 6, 16, 31, 51, 71, 91, 111, 131, 151, 169]);
  expect(result.turn).toMatchObject({ text: "Never ends", state: "failed" });
  expect(result.error).toContain("taking longer than usual");
  expect(result.busy).toBe(false);
  // Nothing more goes out on its own, past the lease or ever.
  await wait(600000); expect(times()).toHaveLength(11);
  const ids = new Set(account.api.chat.mock.calls.map(([body]) => body.request_id));
  expect(ids.size).toBe(1);
  // Her tap sends once. The server still working on the first send's run means this tap started none, so it doesn't wait on it.
  await act(async () => { await result.send(); });
  expect(times()).toHaveLength(12);
  expect(account.api.chat.mock.calls[11][0].request_id).toBe(account.api.chat.mock.calls[0][0].request_id);
  expect(result.turn?.state).toBe("failed");
  await wait(600000); expect(times()).toHaveLength(12);
});

it("a tap that starts a new run waits on that run, from the tap", async () => {
  steady(); const account = setup();
  let reply: () => Promise<never> = () => Promise.reject(stillWorking(409));
  const times = sentAt(account, () => reply());
  await mount(); await question("Again");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await wait(askPatience); await act(async () => { await sending; });
  expect(times()).toHaveLength(11);
  await wait(30000);
  // The 45-second timeout: the lease had run out, so this tap's send started a run of its own.
  reply = () => Promise.reject(stillWorking(0));
  await act(async () => { sending = result.send(); });
  reply = () => Promise.reject(stillWorking(409));
  await wait(askPatience); await act(async () => { await sending; });
  const tap = times()[11];
  expect(times().slice(11).map((at) => at - tap)).toEqual([0, 6, 16, 31, 51, 71, 91, 111, 131, 151, 169]);
});

it.each(["child", "leave", "unmount", "sign-out", "background"])("stops checking mid-wait on %s, and no answer lands in the wrong chat", async (change) => {
  steady(); const account = setup();
  let answerFor = "child A";
  account.api.chat.mockRejectedValueOnce(stillWorking()).mockImplementation(async () => ({ conversation_id: "a", message: `Answer for ${answerFor}`, citations: [] }));
  if (change === "leave") await act(async () => { renderer = TestRenderer.create(React.createElement(ScreenProbe, { name: "tab", focused: true })); });
  else await mount();
  const ask = () => change === "leave" ? screens.get("tab")! : result;
  await act(async () => ask().setQuestion("About A"));
  let sending!: Promise<void>; await act(async () => { sending = ask().send(); });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  await wait(3000);
  if (change === "child") { account.state = { ...account.state, selectedChild: "child-b" }; answerFor = "child B"; await render(); }
  if (change === "leave") await act(async () => renderer!.update(React.createElement(ScreenProbe, { name: "tab", focused: false })));
  if (change === "unmount") { await act(async () => renderer!.unmount()); renderer = undefined; }
  if (change === "sign-out") { const next = setup(); next.owner = "next-parent"; next.api.chat.mockImplementation(account.api.chat); await render(); }
  if (change === "background") await act(async () => scope.foreground!("background"));
  await wait(askPatience + 60000); await act(async () => { await sending; });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  if (change !== "unmount") expect(ask().messages.some((m) => m.content.startsWith("Answer for"))).toBe(false);
  if (change === "background") {
    // Back after the lease: no check goes out, and she can ask again herself.
    await act(async () => scope.foreground!("active"));
    expect(account.api.chat).toHaveBeenCalledTimes(1);
    expect(result.turn?.state).toBe("failed");
    expect(result.error).toContain("taking longer than usual");
  }
});

it("pauses checks in the background, and checks once at once when she's back inside the lease", async () => {
  steady(); const account = setup(), times = sentAt(account, () => Promise.reject(stillWorking()));
  await mount(); await question("While away");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await act(async () => scope.foreground!("background"));
  await wait(60000); expect(times()).toEqual([0]);
  expect(result.turn?.state).toBe("slow");
  account.api.chat.mockResolvedValue({ conversation_id: "c", message: "Here it is", citations: [] });
  await act(async () => scope.foreground!("active"));
  await act(async () => { await sending; await vi.advanceTimersByTimeAsync(0); });
  expect(account.api.chat).toHaveBeenCalledTimes(2);
  expect(account.api.chat.mock.calls[1][0]).toEqual(account.api.chat.mock.calls[0][0]);
  expect(result.turn).toBeNull();
  expect(result.messages.map((m) => m.content)).toEqual(["While away", "Here it is"]);
});

it("keeps counting dropped connections across trips to the background, so coming back never buys more retries", async () => {
  steady(); const account = setup();
  account.api.chat.mockRejectedValue(offlineFailure());
  await mount(); await question("Spotty");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  for (const calls of [2, 3]) {
    await act(async () => scope.foreground!("background"));
    await act(async () => scope.foreground!("active"));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(account.api.chat).toHaveBeenCalledTimes(calls);
  }
  await act(async () => { await sending; await vi.advanceTimersByTimeAsync(0); });
  expect(result.turn?.state).toBe("failed");
  expect(result.error).toBe(askUnreachable);
  await act(async () => scope.foreground!("background"));
  await act(async () => scope.foreground!("active"));
  await wait(60000); expect(account.api.chat).toHaveBeenCalledTimes(3);
});

it("leaving Ask mid-wait and coming back keeps her question with the same request ID", async () => {
  steady(); const account = setup();
  account.api.chat.mockRejectedValueOnce(stillWorking());
  const show = (focused: boolean) => React.createElement(ScreenProbe, { name: "tab", focused });
  await act(async () => { renderer = TestRenderer.create(show(true)); });
  await act(async () => screens.get("tab")!.setQuestion("Still mine"));
  let sending!: Promise<void>; await act(async () => { sending = screens.get("tab")!.send(); });
  const first = account.api.chat.mock.calls[0][0].request_id;
  await act(async () => renderer!.update(show(false)));
  await wait(30000); await act(async () => { await sending; });
  await act(async () => renderer!.update(show(true)));
  expect(screens.get("tab")!.question).toBe("Still mine");
  expect(screens.get("tab")!.requestId).toBe(first);
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  await act(async () => { await screens.get("tab")!.send(); });
  expect(account.api.chat.mock.calls[1][0].request_id).toBe(first);
  expect(screens.get("tab")!.messages.map((m) => m.content)).toEqual(["Still mine", "Answer"]);
});

it("keeps other failures visible without waiting", async () => {
  const account = setup();
  account.api.chat.mockRejectedValueOnce(new ApiError("Please wait a moment before trying again.", 429));
  await mount(); await question("Busy?");
  await act(async () => { await result.send(); });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  expect(result.turn?.state).toBe("failed");
  // Typing a new question puts the unanswered one aside, with a fresh request ID.
  await question("Something else");
  expect(result.turn).toBeNull(); expect(result.error).toBe(""); expect(result.requestId).toBeUndefined();
});

it("sends a starter as soon as it's tapped", async () => {
  const account = setup();
  await mount();
  await act(async () => { await result.ask("Summarize the last 24 hours."); });
  expect(account.api.chat.mock.calls[0][0]).toMatchObject({ message: "Summarize the last 24 hours." });
  expect(result.messages.map((m) => m.content)).toEqual(["Summarize the last 24 hours.", "Answer"]);
});

// Recheck fixes: a reply that lands while she's away is still read, a restored question never polls past an unknown
// lease, and opening History mid-wait never strands the turn.
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
type Reply = Awaited<ReturnType<ReturnType<typeof setup>["api"]["chat"]>>;

it.each([
  ["a 403", () => new ApiError("This action is unavailable. Check your account and AI permission.", 403), "unavailable"],
  ["a 429", () => new ApiError("Please wait a moment before trying again.", 429), "wait a moment"],
  ["a 503", () => new ApiError(askFailedMessage, 503), "Try again in a minute"],
  ["a 409 refusal", () => new ApiError("Another answer is processing; let it finish before asking again", 409), "Another answer"],
  ["an offline reply", offlineFailure, "You’re offline"],
] as const)("shows %s that arrives while she's away when she's back, without sending again", async (name, failure, says) => {
  steady(); const account = setup(), reply = deferred<Reply>();
  account.api.chat.mockReturnValueOnce(reply.promise);
  if (name === "an offline reply") (account as { online?: boolean }).online = false;
  await mount(); await question("Away");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await act(async () => scope.foreground!("background"));
  await wait(2000);
  await act(async () => { reply.reject(failure()); await sending; });
  await wait(30000);
  await act(async () => scope.foreground!("active"));
  await wait(60000);
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  expect(result.turn).toMatchObject({ text: "Away", state: "failed" });
  expect(result.error).toContain(says);
  expect(result.busy).toBe(false);
});

it("never checks again after the lease when a Try again's still-processing reply arrives while she's away", async () => {
  steady(); const account = setup();
  account.api.chat.mockRejectedValue(new ApiError("Please wait a moment before trying again.", 429));
  await mount(); await question("Late");
  await act(async () => { await result.send(); });
  expect(result.turn?.state).toBe("failed");
  // Try again at 175 s; she leaves the app before the server says it's still processing the first send's run.
  await wait(175000);
  const reply = deferred<Reply>();
  account.api.chat.mockReturnValueOnce(reply.promise);
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await act(async () => scope.foreground!("background"));
  await wait(5000);
  await act(async () => { reply.reject(stillWorking(409)); await sending; });
  await wait(5000);
  await act(async () => scope.foreground!("active"));
  await wait(600000);
  // The tap and nothing after it: a check at 185 s would be past the server's 3-minute lease.
  expect(account.api.chat).toHaveBeenCalledTimes(2);
  expect(result.turn?.state).toBe("failed");
  expect(result.error).toContain("taking longer than usual");
});

it("after a short trip away before the 45-second timeout, still shows Still working and waits before checking", async () => {
  steady(); const account = setup(), reply = deferred<Reply>();
  account.api.chat.mockReturnValueOnce(reply.promise).mockResolvedValue({ conversation_id: "c", message: "Worth the wait", citations: [] });
  await mount(); await question("Short trip");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await wait(5000);
  await act(async () => scope.foreground!("background"));
  await wait(5000);
  await act(async () => scope.foreground!("active"));
  await wait(35000);
  await act(async () => { reply.reject(stillWorking()); await vi.advanceTimersByTimeAsync(0); });
  expect(result.turn?.state).toBe("slow");
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  await wait(5999); expect(account.api.chat).toHaveBeenCalledTimes(1);
  await wait(1); await act(async () => { await sending; });
  expect(account.api.chat).toHaveBeenCalledTimes(2);
  expect(result.messages.map((m) => m.content)).toEqual(["Short trip", "Worth the wait"]);
});

it("never checks in the background when she leaves the app while her question is still being saved", async () => {
  steady(); const account = setup(), saved = deferred<void>(), persist = account.saveDraft.getMockImplementation()!;
  account.api.chat.mockRejectedValueOnce(stillWorking()).mockResolvedValue({ conversation_id: "c", message: "Back again", citations: [] });
  await mount(); await question("Saving");
  await wait(400);
  account.saveDraft.mockImplementationOnce(async (...args) => { await saved.promise; return persist(...args); });
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await act(async () => scope.foreground!("background"));
  await act(async () => { saved.resolve(); await vi.advanceTimersByTimeAsync(0); });
  await wait(60000);
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  await act(async () => scope.foreground!("active"));
  await act(async () => { await sending; await vi.advanceTimersByTimeAsync(0); });
  expect(account.api.chat).toHaveBeenCalledTimes(2);
  expect(result.messages.map((m) => m.content)).toEqual(["Saving", "Back again"]);
});

it("doesn't check on its own for a question restored after a restart that the server says is still processing", async () => {
  steady(); const account = setup();
  // Sent before the app closed, at a time this run of the app never saw.
  account.state = { ...account.state, drafts: { ...account.state.drafts, [askDraftKey(general)]: {
    id: "draft", kind: "journal", title: "Unsent question", body: "From before", child_id: null, occurred_at: "2026-12-19T00:00:00Z",
    data: { ...general, request_id: "restored-request" }, files: [] } } };
  account.api.chat.mockRejectedValue(stillWorking(409));
  await mount();
  expect(result.requestId).toBe("restored-request");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  await wait(600000); await act(async () => { await sending; });
  expect(account.api.chat).toHaveBeenCalledTimes(1);
  expect(account.api.chat.mock.calls[0][0].request_id).toBe("restored-request");
  expect(result.turn).toMatchObject({ text: "From before", state: "failed" });
  expect(result.error).toContain("taking longer than usual");
  // Her tap still asks, once.
  await act(async () => { sending = result.send(); });
  await wait(600000); await act(async () => { await sending; });
  expect(account.api.chat).toHaveBeenCalledTimes(2);
});

it("opening a conversation from History mid-wait ends the wait, and a failed open leaves her question ready to send", async () => {
  steady(); const account = setup();
  account.api.chat.mockRejectedValueOnce(stillWorking());
  await mount(); await question("Still mine");
  let sending!: Promise<void>; await act(async () => { sending = result.send(); });
  expect(result.turn?.state).toBe("slow");
  const first = account.api.chat.mock.calls[0][0].request_id;
  await act(async () => { await result.openHistory(); });
  account.api.conversation.mockRejectedValueOnce(new ApiError("Håfa Baby could not open this conversation.", 503));
  await act(async () => { await result.load("history"); await sending; });
  expect(result.turn).toBeNull();
  expect(result.error).toContain("could not");
  expect(result.busy).toBe(false);
  expect(result.question).toBe("Still mine");
  await wait(60000); expect(account.api.chat).toHaveBeenCalledTimes(1);
  await act(async () => { await result.send(); });
  expect(account.api.chat).toHaveBeenCalledTimes(2);
  expect(account.api.chat.mock.calls[1][0].request_id).toBe(first);
  expect(result.messages.map((m) => m.content)).toEqual(["Still mine", "Answer"]);
});
