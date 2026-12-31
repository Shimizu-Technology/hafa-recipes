import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Crypto from "expo-crypto";
import { useBaby } from "./context";
import { ApiError, askWorking } from "./api";
import { askV2Active } from "./ask-sources";
import { useSaveBeforeReload } from "./offline-account";
import { messageFor, type ChatMessage, type Conversation, type EditorDraft, type Proposal, type Scope } from "./models";

export interface AskContext { scope: Scope; record_id: string | null; child_id: string | null; focus_date?: string }
export function askDraftKey(context: AskContext, conversation?: string) {
  return "chat:v2:" + JSON.stringify([context.scope, context.record_id, context.child_id, conversation ?? null, ...(context.focus_date ? [context.focus_date] : [])]);
}
interface Session {
  context: AskContext;
  conversation?: string;
  messages: ChatMessage[];
  question: string;
  requestId?: string;
  focusedTitle?: string;
  resolving: boolean;
}
type Account = ReturnType<typeof useBaby>;
interface DraftSession { owner?: symbol; version: number; question: string; requestId?: string }
/** One side of the "this entry / everything" switch, kept while she looks at the other. */
interface Parked { context: AskContext; conversation?: string; messages: ChatMessage[]; title?: string }
/** The screen's own entry or day, as opposed to everything or a conversation opened from History. */
export function sameFocus(a: AskContext, b: AskContext | null | undefined) {
  return !!b && a.record_id === b.record_id && (a.focus_date ?? null) === (b.focus_date ?? null) && a.child_id === b.child_id && a.scope === b.scope;
}
/**
 * The newest conversation she had about this entry or day, so opening Ask from it again carries on where she left off.
 * History still lists every conversation. Nothing found, or no connection, starts a fresh one as before.
 */
export async function lastAbout(account: Pick<Account, "api">, context: AskContext): Promise<Parked | null> {
  try {
    const { items } = await account.api.conversations(),
      match = [...items].sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""))
        .find((item) => sameFocus({ scope: item.scope, record_id: item.record_id, child_id: item.child_id, ...(item.focus_date ? { focus_date: item.focus_date } : {}) }, context));
    if (!match) return null;
    const full = await account.api.conversation(match.id);
    return { context, conversation: match.id, messages: full.messages ?? [] };
  } catch { return null; }
}
/**
 * The question she just sent, shown at once while its answer is on the way. Its text and request ID stay in the session
 * (and the saved draft) until the answer lands, so a failure keeps it and Try again asks the server for the same one.
 */
export interface AskTurn { text: string; state: "working" | "slow" | "failed"; started: number }
/**
 * How long Ask keeps checking on its own, counted from the send: safely inside the server's 3-minute lease
 * (chat.py). A check after the lease ran out would start a second, paid AI run, so past this only her tap asks again.
 */
export const askPatience = 170000;
/** The waits between checks: 6, 10, 15, then every 20 seconds. Each check costs the shared server real work. */
export const askPollDelays = [6000, 10000, 15000, 20000] as const;
/** ±15%, so phones that asked together don't check together. */
export const pollDelay = (polls: number) => Math.round(askPollDelays[Math.min(polls, askPollDelays.length - 1)] * (0.85 + Math.random() * 0.3));
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
  signal.addEventListener("abort", done);
});
export const askTakingLonger = "Ask is taking longer than usual. Your question is kept here. Try again, or open History in a minute to see if the answer arrived.";
/** Online, but the connection kept dropping: not the same as being offline. */
export const askUnreachable = "Couldn’t reach Håfa Baby right now. Your question is kept here. Try again.";
/**
 * One tap's wait. `started` is when its checks are counted from. A tap whose first reply says an earlier send's answer is
 * still processing (or is lost) started no run, so its checks count from that request's first send instead.
 */
export interface AskWindow {
  started: number; checked: boolean;
  /** Checks and dropped connections so far, kept across trips to the background so a return never resets the backoff or the retry limit. */
  polls?: number; drops?: number;
}
/**
 * Ask's answer, waited for honestly. When the 45-second wait runs out or the server says it's still working, the same
 * request (same `request_id`) goes again: the server sends the saved answer, or says it's still working, until it
 * lands or `askPatience` runs out. A dropped connection while the phone is online is tried twice more. Offline is said
 * at once. `undefined` means the screen moved on, or `rest` said the wait is paused (she left the app). A reply that
 * arrives while she's away is still read in full, so a refusal shows when she's back and the lease clock is still
 * corrected; only the next check waits for her. `tapped: false` picks up a wait she started earlier, so even its first
 * send waits for the lease.
 */
export async function patiently<T>(ask: () => Promise<T>, { valid, online, slow, rest, window, since, tapped = true }: {
  valid: () => boolean; online: () => boolean; slow: () => void; window: AskWindow; since: number; tapped?: boolean;
  /** Waits between checks. `false`: cut short or never started, because she's away or the screen moved on. */
  rest: (ms: number) => Promise<boolean>;
}) {
  for (let first = true; ; first = false, window.polls = (window.polls ?? 0) + 1) {
    // Only her tap sends without looking at the clock. Every other send, a check or a pick-up after she came back, stays inside the lease.
    if (!(tapped && first) && Date.now() >= window.started + askPatience) throw new ApiError(askTakingLonger, 0, false, undefined, askWorking);
    try { return await ask(); } catch (failure) {
      // Only a real move away (unmount, another chat, another send) drops the reply. Being in the background doesn't.
      if (!valid()) return undefined;
      const working = failure instanceof ApiError && failure.code === askWorking,
        dropped = failure instanceof ApiError && failure.status === 0 && !failure.local && !failure.code;
      if (!window.checked) {
        window.checked = true;
        if (dropped || (working && failure.status === 409)) window.started = Math.min(window.started, since);
      }
      if (dropped && !online()) throw failure;
      if (!working && !dropped) throw failure;
      if (dropped && (window.drops = (window.drops ?? 0) + 1) > 2) throw new ApiError(askUnreachable, 0);
      if (working) slow();
      // The last check goes a second before the cap, never after it.
      const wait = Math.min(pollDelay(window.polls ?? 0), window.started + askPatience - 1000 - Date.now());
      if (wait <= 0) throw working ? new ApiError(askTakingLonger, 0, false, undefined, askWorking) : new ApiError(askUnreachable, 0);
      // Paused: the next check waits until she's back.
      if (!(await rest(wait)) || !valid()) return undefined;
    }
  }
}
/**
 * When each question was first sent, by request ID: the earliest an answer still processing for it can have started.
 * Memory only. A request ID restored from a saved draft after the app restarted was sent at a time no one knows, so it
 * counts as long ago (`unknownStart`): a "still processing" reply then never starts automatic checks, only her tap asks.
 */
const firstSends = new Map<string, number>(), unknownStart = 0;
const draftSessions = new WeakMap<object, Map<string, DraftSession>>();
/** `childId`, from a link for one baby, asks about her instead of the baby Today shows. */
export function useAskSession(recordId?: string, active = true, focusDate?: string, childId?: string) {
  const [attempt, setAttempt] = useState(0);
  const b = useBaby(), child = childId ?? b.state.selectedChild,
    key = JSON.stringify([b.owner, b.state.bootstrap?.generation, b.api.lease(),
      b.state.bootstrap?.profile.ai_consent, child, recordId ?? null, attempt, focusDate ?? null]);
  const live = useRef({ b, key, active, child });
  live.current = { b, key, active, child };
  const mounted = useRef(true), sequence = useRef(0), initialized = useRef(false), working = useRef(false), historyRequest = useRef(0),
    token = useRef(Symbol("Ask screen")),
    owned = useRef<{ entry: DraftSession; key: string; version: number } | undefined>(undefined),
    // What this screen was opened for, once it's known, and the conversation each side of the switch last showed.
    focus = useRef<Parked | null>(null), parked = useRef<{ focus?: Parked; all?: Parked }>({}),
    // The current rest between checks: cut short when she leaves, switches, sends again or puts the app in the background.
    waiting = useRef<AbortController | undefined>(undefined), asleep = useRef(false), resumeLater = useRef<(() => void) | undefined>(undefined);
  function stopWaiting() { waiting.current?.abort(); waiting.current = undefined; resumeLater.current = undefined; }
  const initial: Session = {
    context: { scope: "all", record_id: recordId ?? null, child_id: child, ...(focusDate ? { focus_date: focusDate } : {}) },
    messages: [], question: "", resolving: !!recordId,
  };
  const [session, setSession] = useState<Session>(initial),
    [history, setHistory] = useState<Conversation[]>([]),
    [showHistory, setShowHistory] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [turn, setTurn] = useState<AskTurn | null>(null);
  const current = useRef(session), activeAccount = useRef(b), activeKey = useRef(key);
  function update(next: Session) {
    const lease = owned.current;
    if (lease && lease.entry.owner === token.current && lease.key === memoryKey(activeAccount.current, next)) {
      lease.entry.question = next.question; lease.entry.requestId = next.requestId;
    }
    current.current = next; setSession(next);
  }
  const memoryKey = (account: Account, snapshot: Session) =>
    JSON.stringify([account.owner, account.state.bootstrap?.generation, askDraftKey(snapshot.context, snapshot.conversation)]);
  function sessions(account: Account) {
    let entries = draftSessions.get(account.api);
    if (!entries) { entries = new Map(); draftSessions.set(account.api, entries); }
    return entries;
  }
  function release() {
    const lease = owned.current;
    if (lease?.entry.owner === token.current && lease.version === lease.entry.version) lease.entry.owner = undefined;
    owned.current = undefined;
  }
  function claim(snapshot: Session) {
    const account = live.current.b, key = memoryKey(account, snapshot), entries = sessions(account);
    const entry = entries.get(key) ?? { version: 0, question: snapshot.question, requestId: snapshot.requestId };
    if (owned.current?.entry !== entry || entry.owner !== token.current) {
      release(); entry.owner = token.current; entry.version++; entries.set(key, entry);
    }
    owned.current = { entry, key, version: entry.version };
  }
  function draft(snapshot: Session): EditorDraft | null {
    return snapshot.question.trim() ? {
      id: Crypto.randomUUID(), kind: "journal", title: "Unsent question", body: snapshot.question,
      child_id: snapshot.context.child_id, occurred_at: new Date().toISOString(),
      data: { ...snapshot.context, request_id: snapshot.requestId }, files: [],
    } : null;
  }
  function save(snapshot: Session, account = activeAccount.current) {
    const lease = owned.current;
    if (!lease || lease.entry.owner !== token.current || lease.key !== memoryKey(account, snapshot)) return Promise.resolve();
    // A blur flush may finish after release, but never after a newer owner or
    // question took over. The provider checks this again inside its write queue.
    const valid = () => lease.entry.version === lease.version &&
      (lease.entry.owner === token.current || lease.entry.owner === undefined) &&
      lease.entry.question === snapshot.question && lease.entry.requestId === snapshot.requestId &&
      account.current() && account.owner === live.current.b.owner && account.api === live.current.b.api &&
      account.state.bootstrap?.generation === live.current.b.state.bootstrap?.generation;
    return valid() ? account.saveDraft(askDraftKey(snapshot.context, snapshot.conversation), draft(snapshot), valid) : Promise.resolve();
  }
  function sameAccount(account: Account) {
    return mounted.current && account.current() && account.owner === live.current.b.owner &&
      account.api === live.current.b.api && account.state.bootstrap?.generation === live.current.b.state.bootstrap?.generation;
  }
  function stash() {
    const snapshot = current.current, account = activeAccount.current;
    if (snapshot.resolving) return;
    void save(snapshot, account).catch(() => {
      if (sameAccount(account)) setError("Your question is still on this screen, but could not be saved on this device. Return to its context and try again.");
    });
  }
  function restored(context: AskContext, conversation?: string): Pick<Session, "question" | "requestId"> {
    const account = live.current.b,
      snapshot = { ...current.current, context, conversation },
      cached = sessions(account).get(memoryKey(account, snapshot)),
      saved = account.state.drafts[askDraftKey(context, conversation)];
    if (cached) return { question: cached.question, requestId: cached.requestId };
    if (saved) return { question: saved.body, requestId: typeof saved.data.request_id === "string" ? saved.data.request_id : undefined };
    // Read old app drafts without reusing an idempotency key with corrected context.
    const legacy = account.state.drafts["chat:" + String(context.record_id ?? conversation ?? context.scope)];
    return legacy && (context.record_id || legacy.child_id === context.child_id)
      ? { question: legacy.body } : { question: "" };
  }
  function ticket(advance = true) {
    if (advance) stopWaiting();
    const account = live.current.b, capturedKey = live.current.key, lease = account.api.lease(),
      nonce = advance ? ++sequence.current : sequence.current, draftLease = owned.current;
    return {
      account,
      valid: () => mounted.current && live.current.active && nonce === sequence.current && capturedKey === live.current.key &&
        (!draftLease || (draftLease.entry.owner === token.current && draftLease.entry.version === draftLease.version)) &&
        account.current() && live.current.b.api === account.api && live.current.b.owner === account.owner &&
        account.api.lease() === lease,
    };
  }
  function activate(context: AskContext, conversation?: string, messages: ChatMessage[] = [], title?: string) {
    activeAccount.current = live.current.b;
    const next = { context, conversation, messages, ...restored(context, conversation), focusedTitle: title, resolving: false };
    claim(next); update(next);
    // Each side of the switch remembers what it last showed, however she got there (the switch, History, a reply).
    const side = { context, conversation, messages, title };
    if (sameFocus(context, focus.current?.context)) parked.current.focus = side;
    else if (!context.record_id && !context.focus_date && context.scope === "all") parked.current.all = side;
    working.current = false; setBusy(false); setError(""); setTurn(null);
  }
  useEffect(() => {
    stopWaiting();
    if (!active) {
      stash(); release(); sequence.current++; working.current = false; setBusy(false); setTurn(null);
      if (activeKey.current !== key) initialized.current = false;
      activeKey.current = key;
      return;
    }
    if (initialized.current && activeKey.current === key && !current.current.resolving) {
      const prior = current.current;
      activate(prior.context, prior.conversation, prior.messages, prior.focusedTitle);
      return;
    }
    if (initialized.current) stash();
    release();
    focus.current = null; parked.current = {};
    initialized.current = true;
    activeKey.current = key;
    const operation = ticket(), account = operation.account;
    setHistory([]); setShowHistory(false); setError("");
    const row = account.records.find((item) => item.id === recordId);
    if (!recordId) {
      const context: AskContext = { scope: "all", record_id: null, child_id: child, ...(focusDate ? { focus_date: focusDate } : {}) };
      if (focusDate) focus.current = { context, messages: [] };
      activate(context);
      // A day opens at once; its last conversation follows if she hasn't started anything yet.
      if (focusDate) void lastAbout(account, context).then((last) => {
        const now = current.current;
        if (last && operation.valid() && !working.current && sameFocus(now.context, context) && !now.conversation && !now.messages.length && !now.question.trim())
          activate(last.context, last.conversation, last.messages);
      });
      return;
    }
    activeAccount.current = account;
    // A cached entry can have been reassigned or detached from a deleted child.
    // Resolve current ownership metadata before choosing the AI context.
    update({ ...initial, focusedTitle: row?.title, question: "", resolving: true });
    working.current = true; setBusy(true);
    void account.api.record(recordId).then(async (row) => {
      if (!operation.valid()) return;
      const home: Parked = { context: { scope: "all", record_id: row.id, child_id: row.child_id }, messages: [], title: row.title },
        last = await lastAbout(account, home.context);
      if (!operation.valid()) return;
      focus.current = home;
      activate(home.context, last?.conversation, last?.messages ?? [], row.title);
    }).catch((failure) => { if (operation.valid()) setError(messageFor(failure)); })
      .finally(() => { if (operation.valid()) { working.current = false; setBusy(false); } });
  }, [key, active]);
  useEffect(() => {
    if (!active || session.resolving) return;
    const snapshot = session, account = activeAccount.current;
    const timer = setTimeout(() => {
      void save(snapshot, account).catch(() => {
        if (sameAccount(account)) setError("Your question has not been saved on this device. Keep this screen open and try again.");
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [active, session.question, session.requestId, session.context, session.conversation, session.resolving]);
  // A reload of Clerk under an offline account closes Ask: the question inside the pause above is saved first.
  useSaveBeforeReload(async () => {
    if (!current.current.resolving) await save(current.current, activeAccount.current);
  }, active);
  useEffect(() => {
    mounted.current = true;
    const listener = AppState.addEventListener("change", (state) => {
      if (state !== "active") stash();
      // No checks while she's away; one fresh check when she's back, if it's still inside the lease.
      if (state === "background") { asleep.current = true; waiting.current?.abort(); }
      if (state === "active" && asleep.current) { asleep.current = false; const resume = resumeLater.current; resumeLater.current = undefined; resume?.(); }
    });
    return () => { stopWaiting(); stash(); release(); mounted.current = false; sequence.current++; listener.remove(); };
  }, []);
  function selectScope(scope: Scope) {
    if (!live.current.active) return;
    stash(); stopWaiting(); sequence.current++;
    activate({ scope, record_id: null, child_id: live.current.child });
  }
  /**
   * The switch on a screen opened for one entry or day: "entry" asks about it, "all" about everything.
   * Each side keeps the conversation it last showed, so flipping back and forth loses nothing.
   */
  function switchFocus(to: "entry" | "all") {
    const home = focus.current, prior = current.current;
    if (!live.current.active || !home || working.current || prior.resolving) return;
    const onEntry = sameFocus(prior.context, home.context), general = !prior.context.record_id && !prior.context.focus_date && prior.context.scope === "all";
    if ((to === "entry") === onEntry && (to === "entry" || general)) return;
    stash(); stopWaiting(); sequence.current++;
    const next = to === "entry" ? parked.current.focus ?? home
      : parked.current.all ?? { context: { scope: "all", record_id: null, child_id: live.current.child }, messages: [] };
    activate(next.context, next.conversation, next.messages, next.title);
    setShowHistory(false);
  }
  async function send() {
    const snapshot = current.current, account = live.current.b;
    if (!live.current.active || !owned.current || owned.current.entry.owner !== token.current || working.current || snapshot.resolving || !snapshot.question.trim() || activeKey.current !== live.current.key) return;
    const operation = ticket(), requestId = snapshot.requestId ?? Crypto.randomUUID(), text = snapshot.question.trim(),
      sent = { ...snapshot, question: text, requestId };
    setShowHistory(false);
    update(sent); working.current = true; setBusy(true); setError("");
    const window: AskWindow = { started: Date.now(), checked: false };
    // A request ID already on the question but not sent from this run of the app came from a draft saved before a restart.
    if (!firstSends.has(requestId)) firstSends.set(requestId, snapshot.requestId ? unknownStart : window.started);
    setTurn({ text, state: "working", started: window.started });
    try {
      await save(sent, account);
      if (!operation.valid()) return finish(operation);
      const { focus_date, ...context } = snapshot.context, v2 = askV2Active(account.state.bootstrap);
      // The same body every time: the server matches a repeat by its request ID and content.
      const body = { ...context, record_id: snapshot.context.record_id ?? undefined, conversation_id: snapshot.conversation,
        request_id: requestId, message: text, ...(v2 ? { ask_v2: true, ...(focus_date ? { focus_date } : {}) } : {}) };
      await answer(operation, body, window, snapshot, text);
    } catch (failure) { fail(operation, failure); }
  }
  function finish(operation: ReturnType<typeof ticket>) { if (operation.valid()) { working.current = false; setBusy(false); } }
  function fail(operation: ReturnType<typeof ticket>, failure: unknown) {
    // The screen says where to go with this, whatever the failure. Anything Ask recognized as urgent was already answered.
    if (operation.valid()) { setError(messageFor(failure)); setTurn((now) => now && { ...now, state: "failed" }); }
    finish(operation);
  }
  /** Waits for one sent question's answer, and lands it. Picked up again by a return to the app. */
  async function answer(operation: ReturnType<typeof ticket>, body: Parameters<Account["api"]["chat"]>[0] & { request_id: string },
    window: AskWindow, snapshot: Session, text: string, tapped = true) {
    const account = operation.account;
    waiting.current?.abort(); waiting.current = undefined;
    // Each rest is its own, so one cut short by a trip to the background never shortens the next. Away (even since before
    // this wait began, say during the draft save) means no rest at all: the next check waits for her return.
    const rest = async (ms: number) => {
      if (asleep.current) return false;
      const nap = new AbortController();
      waiting.current = nap;
      await pause(ms, nap.signal);
      if (waiting.current === nap) waiting.current = undefined;
      return !nap.signal.aborted;
    };
    try {
      const result = await patiently(() => account.api.chat(body, account.state.bootstrap!.generation), { valid: operation.valid, rest,
        window, since: firstSends.get(body.request_id) ?? window.started, tapped,
        online: () => live.current.b.online !== false, slow: () => setTurn((now) => now && { ...now, state: "slow" }) });
      if (!result) {
        // Paused by the app going to the background: still hers, so carry on when she's back. Leaving, switching or
        // sending again ends `operation` instead.
        if (operation.valid()) {
          const resume = () => void answer(operation, body, window, snapshot, text, false);
          if (asleep.current) resumeLater.current = resume; else resume();
          return;
        }
        return finish(operation);
      }
      if (!operation.valid()) return;
      await account.saveDraft(askDraftKey(snapshot.context, snapshot.conversation), null, operation.valid);
      if (!operation.valid()) return;
      const entry = owned.current!.entry; entry.question = ""; entry.requestId = undefined;
      firstSends.delete(body.request_id);
      // No id back (an urgent reply the server couldn't keep, or Ask not available to her right now): she stays in the
      // chat she was in, so her next question doesn't quietly start a new one.
      activate(snapshot.context, result.conversation_id ?? snapshot.conversation, [...snapshot.messages, { role: "user", content: text },
        { role: "assistant", content: result.message, rich_message: result.rich_message, markdown: result.markdown, citations: result.citations,
          proposal: result.proposal, changes: result.changes, sources: result.sources, help: result.help }], snapshot.focusedTitle);
    } catch (failure) { fail(operation, failure); }
  }
  function setQuestion(question: string) {
    if (!live.current.active || owned.current?.entry.owner !== token.current || working.current || current.current.resolving) return;
    // Typing a new question puts the unanswered one aside: it was hers to retry, and she chose a new one.
    if (turn) { setTurn(null); setError(""); }
    if (current.current.requestId) firstSends.delete(current.current.requestId);
    update({ ...current.current, question, requestId: undefined });
  }
  async function openHistory() {
    if (!live.current.active) return;
    const number = ++historyRequest.current;
    if (showHistory) { setShowHistory(false); return; }
    const operation = ticket(false);
    setShowHistory(true); setError("");
    try { const result = await operation.account.api.conversations(); if (operation.valid() && number === historyRequest.current) setHistory(result.items); }
    catch (failure) { if (operation.valid() && number === historyRequest.current) setError(messageFor(failure)); }
  }
  async function load(id: string) {
    if (!live.current.active) return;
    stash(); const operation = ticket();
    // Opening a conversation stops any wait on screen. Her question stays in the box, so a failed open leaves Send ready.
    working.current = true; setBusy(true); setError(""); setTurn(null);
    try {
      const result = await operation.account.api.conversation(id);
      if (!operation.valid()) return;
      const context: AskContext = { scope: result.scope, record_id: result.record_id, child_id: result.child_id,
        ...(result.focus_date ? { focus_date: result.focus_date } : {}) };
      activate(context, id, result.messages ?? [], operation.account.records.find((row) => row.id === context.record_id)?.title);
      setShowHistory(false);
    } catch (failure) { if (operation.valid()) setError(messageFor(failure)); }
    finally { if (operation.valid()) { working.current = false; setBusy(false); } }
  }
  async function review(proposal: Proposal) {
    if (!live.current.active) return null;
    const operation = ticket(false), id = Crypto.randomUUID(), key = "proposal:" + id;
    const value: EditorDraft = { id, kind: proposal.kind, title: proposal.title, body: proposal.body,
      child_id: current.current.context.child_id, occurred_at: proposal.occurred_at ?? new Date().toISOString(),
      data: { ...proposal.data, ...(proposal.kind === "routine" ? { enabled: false } : {}) }, files: [] };
    try { await operation.account.saveDraft(key, value, operation.valid); if (operation.valid()) return { key, kind: proposal.kind }; }
    catch (failure) { if (operation.valid()) setError(messageFor(failure)); }
    return null;
  }
  async function renameConversation(id: string, title: string) {
    const operation = ticket(false);
    try {
      const saved = await operation.account.api.renameConversation(id, title, operation.account.state.bootstrap!.generation);
      if (operation.valid()) setHistory((items) => items.map((item) => item.id === id ? { ...item, title: saved.title } : item));
      return true;
    } catch (failure) { if (operation.valid()) setError(messageFor(failure)); return false; }
  }
  async function deleteConversation(id: string) {
    const operation = ticket(false);
    try {
      await operation.account.api.deleteConversation(id, operation.account.state.bootstrap!.generation);
    } catch (failure) {
      // Already gone from another phone is what was asked for.
      if (!(failure instanceof ApiError && failure.status === 404)) {
        if (operation.valid()) setError(messageFor(failure));
        return false;
      }
    }
    if (!operation.valid()) return true;
    setHistory((items) => items.filter((item) => item.id !== id));
    for (const side of ["focus", "all"] as const) if (parked.current[side]?.conversation === id) parked.current[side] = side === "focus" && focus.current ? focus.current : undefined;
    if (current.current.conversation === id) {
      void operation.account.saveDraft(askDraftKey(current.current.context, id), null, operation.valid).catch(() => undefined);
      const context = { scope: "all" as const, record_id: null, child_id: live.current.child };
      activate(context);
      setShowHistory(true);
    }
    return true;
  }
  /** A new chat starts with an empty question box. What was in it can be put back, only into this same chat while it's still empty. */
  function startNew() {
    if (!live.current.active || working.current) return;
    stash();
    const operation = ticket(), prior = current.current,
      // On a screen opened for one entry, a new chat stays on it. Anywhere else it is a general chat,
      // whatever the conversation on screen searched: scope has no other control now.
      onEntry = (!!recordId && prior.context.record_id === recordId) || (!!focusDate && prior.context.focus_date === focusDate);
    activate(onEntry ? prior.context : { scope: "all", record_id: null, child_id: live.current.child },
      undefined, [], onEntry ? prior.focusedTitle : undefined);
    setShowHistory(false);
    const cleared = current.current.question;
    if (current.current.requestId) firstSends.delete(current.current.requestId);
    update({ ...current.current, question: "", requestId: undefined });
    void save(current.current).catch(() => { if (operation.valid()) setError("Could not save this question draft. Try again."); });
    if (!cleared.trim()) return undefined;
    // Another chat, baby, entry or account moves the sequence or the key on, and this one's Undo is over.
    const still = ticket(false), blank = memoryKey(still.account, current.current),
      valid = () => still.valid() && !working.current && memoryKey(live.current.b, current.current) === blank && !current.current.messages.length && !current.current.question.trim();
    return { valid, putBack: () => { if (valid()) setQuestion(cleared); } };
  }
  return { ...session, history, showHistory, busy, error, send, turn,
    /** A starter: sent as soon as it's tapped. */
    ask: (text: string) => { setQuestion(text); return send(); }, openHistory, load, review, startNew, selectScope, renameConversation, deleteConversation,
    /** The entry or day this screen was opened for, once resolved; null on a general Ask. */
    focusContext: focus.current?.context ?? null, onFocus: sameFocus(session.context, focus.current?.context), switchFocus,
    retryFocus: () => setAttempt((value) => value + 1), setQuestion,
    /** The chat as it is right now, not as this render saw it: what's on screen once this commit's effects have run. */
    live: () => current.current };
}
