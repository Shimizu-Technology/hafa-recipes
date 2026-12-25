/**
 * A seeded walk through everything that can happen to dictation, checked after every step: her taps, the phone's own
 * events and failures, the server's answers, leaving and coming back, another child, another account, AI permission
 * going off and on, the phone locking (its index then can't be read or written), the phone refusing to delete, a launch
 * sweep (as a background launch while locked does), a sweep listing while she starts, talks and rolls, sign-out and
 * erase-and-start-again (a new enrollment), each a wipe whose deletes may be refused or answered only steps later while
 * she starts, stops, resumes, rolls and moves on, Cancel then the mic again at once, each of the phone's answers to a
 * start, pause, resume, stop or discard coming steps late or reaching it behind later calls, and iOS ending the app,
 * after which a new run sweeps and recovers; index writes and deletes answered steps late, so saves, forgets and offers
 * interleave; an early upload holding a part so no delete or sweep takes it for a while; a start that fails; an
 * offer refused because she had started recording, offered again once she's done, she tapping the mic while it looks
 * (the start sometimes failing), and a save's answer coming back only after she has used that recording (H2); and,
 * now and then after iOS ends the app, two recordings kept from an earlier run waiting in the chat she's in. The
 * screen around the controller is played in the app's own order (lib/use-dictation.ts): the next screen is made while
 * the last one is still letting go, she may tap the mic at once, and only then does it take over what that one owes.
 * Back in front, the screen's sync and app/_layout.tsx's sweep run side by side, and the sweep writes owed saves first.
 * The files are the real lib/dictation-files.ts over an index kept in memory.
 *
 * After every step, all of these hold:
 *  - no recording disappears unless she discarded it, it was delivered, wiped, AI permission went off, or iOS itself
 *    cleared a part; nor one only this run of the app knew (its index couldn't be written) when iOS ended the app;
 *  - after a sweep that could read the index, no audio file is left without an owner;
 *  - nothing is delivered twice, out of the order she spoke, or into another chat, and at the end every recording kept
 *    in her chat has come out, one at a time, each offered again only once she's used the one before;
 *  - nothing of a recording she discarded or used is ever on a screen, offered, or named by another recording's session,
 *    and no recording is on two screens, offered while on one, or named by two sessions. The one exception is iOS ending
 *    the app before the phone answered that recording's index delete: then it's still on the phone, and its own parts
 *    may be offered again (never put in a chat by themselves), as may a cut-off warning whose delete the phone refused
 *    (the known gap: nothing on disk can say it was told);
 *  - Send now never sends words with a part missing;
 *  - the microphone is free whenever no screen is recording (once the phone has answered everything asked of it);
 *  - a recording nothing went wrong with is never marked, and a chat is told one was cut off only after iOS ended the app
 *    while one was under way there;
 *  - once a pass could do all it tried, nothing from another account or an older enrollment is kept;
 *  - nothing recorded before a wipe is on a screen, under a screen's session, or named by a session saved since, and once
 *    the wipe is done and a pass has run, none of it is on the phone;
 *  - a screen that says it's recording is (once the phone has answered everything asked of it): the phone is
 *    recording, for that screen's own session.
 * A failing seed is printed with its steps, so it can be replayed by itself.
 */
import { afterEach, beforeEach, it, vi } from "vitest";
import { ApiError } from "./api";
import { DictationController, GAP, adoptOwed, owedSessions, resetDictationLine, sameBinding, type Binding, type NativeStop, type RecorderPort, type SavedSession } from "./dictation";
import { forgetOwner, forgetSession, holdFile, liveSessions, liveTakes, recover, releaseFile, resetDictationFiles, saveSession, sweep, wipe,
  type DictationAudioFiles, type DictationFs } from "./dictation-files";
import { apiError, fakePorts, gate, partOrder, settle, FakeRecorder, FakeServer, type Gate } from "./dictation-fixtures";

/** mulberry32: small, fast, and the same walk for the same seed everywhere. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const chats = ["chat:juniper", "chat:kai", "chat:entry"] as const;
/** The enrollment: erasing and starting again on another phone moves it on (lib/context.tsx wipes then). */
let generation = 1;
const bindingFor = (owner: string, place: string): Binding => ({ owner, generation, child: place === "chat:kai" ? "kai" : "juniper", place });
const key = (binding: Binding) => `${binding.owner}|${binding.place}`;
/** The fixture's part names count up as she speaks: their order is the order she said them. */
const order = partOrder;
/** A wipe whose deletes (the index folder, the audio folder) the phone hasn't answered yet: they wait for a later step. */
const slowWipe = { gate: null as Gate | null, action: null as Promise<unknown> | null, away: false };
/** The phone refusing to delete, as a full or busy disk can: the next `refusals` deletions of any kind throw. */
const refusing = { left: 0, since: false };
const refuseDelete = () => {
  if (refusing.left <= 0) return;
  refusing.left--; refusing.since = true;
  throw Object.assign(new Error("remove_failed"), { code: "remove_failed" });
};

/**
 * The index's writes and single deletes, some answered only at a later step (`held`), as a busy phone can: saves, forgets
 * and offers then interleave. One the app never saw answered when iOS ended it never happens (`abandon`).
 */
const slowDisk = { random: prng(1), held: new Set<Gate>(), run: 0, off: false, late: null as Gate | null, idle: 0 };
const diskLater = async () => {
  if (slowDisk.off || slowDisk.random() >= 0.25) return;
  const held = gate(), run = slowDisk.run;
  slowDisk.held.add(held);
  await held.promise;
  if (slowDisk.run !== run) throw Object.assign(new Error("ended"), { code: "ended" });
};
/** A save that reached the index, its answer reaching the screen only at a later step (the bridge is busy). */
const answerLater = async <T>(value: T) => { await diskLater().catch(() => undefined); return value; };
/** The module's index, in memory: while `locked` nothing lists, reads or writes; removing still works, unless refused. */
function lockableIndex() {
  const root = "index:", files = new Map<string, string>(), state = { locked: false };
  const refuse = () => { throw Object.assign(new Error("unavailable"), { code: "unavailable" }); };
  const fs: DictationFs = {
    root,
    read: async (uri) => { if (state.locked) refuse(); return files.get(uri) ?? null; },
    write: async (uri, text) => { if (state.locked) refuse(); await diskLater(); if (state.locked) refuse(); files.set(uri, text); },
    list: async (uri) => {
      if (state.locked) refuse();
      return [...files.keys()].filter((path) => path.startsWith(uri)).map((path) => path.slice(uri.length));
    },
    remove: async (uri) => {
      if (uri.endsWith("/")) await slowWipe.gate?.promise; else await diskLater();
      refuseDelete(); for (const path of [...files.keys()]) if (path === uri || (uri.endsWith("/") && path.startsWith(uri))) files.delete(path);
    },
  };
  const sessions = () => [...files.values()].map((text) => JSON.parse(text) as SavedSession);
  return { fs, state, sessions, files };
}

async function walk(seed: number, steps: number) {
  const random = prng(seed), pair = prng(seed * 7919 + 11), tapping = prng(seed * 7919 + 23), pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  /**
   * The phone's answers, each on its own: a screen's start, stop, pause, resume or discard may reach the phone only some
   * steps later, behind calls made after it (as Expo's tasks can), or reach it at once and answer late. Its own numbers,
   * so a seed's taps are the same with it as without.
   */
  const slowly = { random: prng(seed * 7919 + 1), held: new Set<Gate>(), inflight: 0, off: false };
  const answerAll = () => { for (const held of slowly.held) held.open(); slowly.held.clear(); };
  function delaying(recorder: FakeRecorder, alive: { value: boolean }): RecorderPort {
    const call = <T>(work: () => Promise<T>): Promise<T> => {
      // A run iOS has ended does nothing more: a screen of it still waiting on a timer never reaches the phone.
      if (!alive.value) return Promise.reject(Object.assign(new Error("ended"), { code: "ended" }));
      if (slowly.off || slowly.random() >= 0.3) return work();
      const held = gate();
      slowly.held.add(held);
      slowly.inflight++;
      const answer = slowly.random() < 0.5 ? held.promise.then(work)
        : work().then(async (value) => { await held.promise; return value; }, async (error) => { await held.promise; throw error; });
      return answer.finally(() => { slowly.inflight--; });
    };
    return {
      permission: () => recorder.permission(), requestPermission: () => recorder.requestPermission(), state: () => recorder.state(),
      remove: (names) => recorder.remove(names), listen: (events) => recorder.listen(events),
      start: (session) => call(() => recorder.start(session)), resume: () => call(() => recorder.resume()), pause: () => call(() => recorder.pause()),
      stop: () => call(() => recorder.stop()), discard: () => call(() => recorder.discard()),
    };
  }
  slowDisk.random = prng(seed * 104729 + 3); slowDisk.held.clear(); slowDisk.off = false; slowDisk.late = null;
  const answerDisk = () => { for (const held of slowDisk.held) held.open(); slowDisk.held.clear(); slowDisk.late = null; };
  /**
   * H2: while the chat still owes her a pass (she was busy when it last looked), a save made as she talks reaches the
   * index but its answer comes back only once she has used that recording and the screen has been idle a step, so the
   * pass runs while the recording she used is still on disk, still marked under way, with its forget still waiting.
   */
  const lateAnswer = async <T>(session: SavedSession, value: T) => {
    if (slowDisk.off || slowDisk.late || !session.recording || retry !== run.screen || session.id !== run.screen.id || tapping() >= 0.5) return value;
    const held = slowDisk.late = gate();
    slowDisk.held.add(held); slowDisk.idle = 0;
    await held.promise;
    return value;
  };
  const index = lockableIndex(), files = new Set<string>(), log: string[] = [];
  /** Parts an early upload holds: the module's deletes and sweeps leave them (silently) until it lets go. */
  const reserved = new Set<string>();
  // DICTATION_WATCH=<part name> prints the step and the stack that deletes that part.
  const watch = process.env.DICTATION_WATCH, remove = files.delete.bind(files);
  files.delete = (name: string) => {
    if (reserved.has(name)) return false;
    if (watch && name.includes(watch)) console.log("DELETE", name, log.at(-1), new Error().stack);
    return remove(name);
  };
  /** When each file was last written, and the part being written when the app was ended (it never opens). */
  const written = new Map<string, number>(), unfinished = new Set<string>();
  const audio: DictationAudioFiles = {
    // Like the module's, never a part the recorder holds: the open one, and the recording's parts until the next start.
    sweep: async (keep) => {
      refuseDelete();
      const held = heldByRecorder();
      for (const name of [...files]) if (!keep.includes(name) && !held.has(name)) files.delete(name);
    },
    remove: async (names) => { refuseDelete(); names.forEach((name) => files.delete(name)); },
    // The module's sign-out stops and throws away the recording under way first; only deleting the folder can fail.
    wipe: async () => { await slowWipe.gate?.promise; await run.recorder.discard(); refuseDelete(); files.clear(); },
    // The part being written has no closing box yet, so it reads as incomplete, as it does on the phone. A pass can
    // list while she starts, talks and rolls: `duringList` runs in the middle of one, once.
    list: async () => {
      const during = duringList.work;
      duringList.work = null;
      if (during) await during();
      return [...files].map((name) => ({ name, size: 40_000, modified: written.get(name) ?? Date.now(),
        complete: !unfinished.has(name) && (run.recorder as unknown as { open: { name: string } | null }).open?.name !== name }));
    },
  };
  const duringList = { work: null as null | (() => Promise<void>) };
  const heldByRecorder = () => {
    const native = run.recorder as unknown as { open: { name: string } | null; parts: { name: string }[] };
    return new Set([native.open?.name, ...native.parts.map((part) => part.name)]);
  };
  const server = new FakeServer(files), world = { online: true, consent: true };
  let owner = "owner-a", place: string = chats[0], active = true;
  /** Whose each part is, from the moment a screen first lists it. */
  const whose = new Map<string, string>();
  /** Parts already in a question box. */
  const delivered = new Set<string>();
  /** Parts of recordings she discarded or used: never on a screen, offered, or named by another recording again. */
  const over = new Set<string>(), letGo = (names: Iterable<string>) => { for (const name of names) { over.add(name); unanswered.add(sessionOfPart(name)); } };
  /** Sessions she let go of whose index delete the phone hasn't answered yet (done or refused); cut-off warnings told
   * whose delete hasn't been done. */
  const unanswered = new Set<string>(), untold = new Map<string, string>();
  /** The hook offers again once the screen is idle, after an offer refused because she was busy (lib/use-dictation.ts). */
  let earlier = 0, retry: DictationController | null = null, relaunching: Promise<unknown> = Promise.resolve();
  /** Parts she has and may get back: none of them may disappear unless something in the rule above says so. */
  const kept = new Set<string>();
  /** Parts iOS itself cleared: a screen still lists them, but they're never hers to keep again. */
  const cleared = new Set<string>();
  /** Chats where something really went wrong since their last recording ended. */
  const damaged = new Set<string>();
  /** Chats with a recording on disk still marked under way when iOS ended the app: the only ones a screen may call cut off. */
  const cutOff = new Set<string>();
  /** Parts recorded before a wipe, and the sessions open or saved then: never on a screen, saved or named after it. */
  const erased = new Set<string>(), erasedSessions = new Set<string>();
  /** Sessions a refused wipe's index still listed when iOS ended the app (the known gap): they come back as they were. */
  const revived = new Set<string>();
  /** A wipe not done yet: its deletes still on their way, or refused and owed; or an index write or delete still unanswered. */
  const wipeOwed = () => refusing.since || !!slowWipe.gate || slowDisk.held.size > 0;
  const sessionOfPart = (name: string) => name.slice(5, 41).toLowerCase();
  const isOpen = (screen: DictationController) => !(screen as unknown as { disposed: boolean }).disposed;
  /**
   * Sign-out and erase, as lib/context.tsx runs them: every recording on the phone goes, without reading anything. The
   * phone may refuse the deletes, or take a while to answer them (a later step does), while she goes on.
   */
  async function wipeNow() {
    kept.clear(); damaged.clear();
    for (const name of files) erased.add(name);
    for (const one of index.sessions()) { erasedSessions.add(one.id); one.takes.forEach((take) => erased.add(take.name)); }
    for (const screen of run.screens) if (isOpen(screen) || owedHere(screen)) { erasedSessions.add(screen.id); screen.state.takes.forEach((take) => erased.add(take.name)); }
    if (random() < 0.3) refusing.left = 1 + Math.floor(random() * 2);
    if (random() >= 0.4) return wipe(index.fs, audio);
    const held = slowWipe.gate = gate();
    return wipe(index.fs, audio).finally(() => { if (slowWipe.gate === held) slowWipe.gate = null; });
  }
  /**
   * Sign-out or erase: lib/context.tsx waits for the wipe before the account changes, so Ask closes or re-keys only
   * once its deletes have answered; meanwhile the screen is still there to tap. Never two at once (`closing`).
   */
  function wipeStep(then: () => Promise<unknown>) {
    if (slowWipe.action) return;
    const action = (async () => { await wipeNow(); await then(); })().finally(() => { if (slowWipe.action === action) slowWipe.action = null; });
    slowWipe.action = action;
    return action;
  }
  const owedHere = (screen: DictationController) => owedSessions().has(screen.id);
  const failures: unknown[] = [];
  const track = (work: unknown) => { void Promise.resolve(work).catch((error) => { failures.push(error); }); };
  const fail = (what: string) => { throw new Error(`seed ${seed}: ${what}\n  ${log.join("\n  ")}`); };

  /** One run of the app: its recorder, its ports and its screen. Ending it stops all three doing anything. */
  function launch(recorder: FakeRecorder) {
    const fake = fakePorts(recorder, server), alive = { value: true };
    Object.assign(fake.ports, {
      recorder: delaying(recorder, alive),
      save: (session: SavedSession) => alive.value ? saveSession(index.fs, session).then(answerLater).then((kept) => lateAnswer(session, kept)) : Promise.resolve(false),
      forget: (id: string) => alive.value ? forgetSession(index.fs, id).finally(() => { if (alive.value) unanswered.delete(id.toLowerCase()); }) : Promise.resolve(),
      hold: (name: string) => { if (alive.value) holdFile(name); },
      release: (name: string) => { if (alive.value) releaseFile(name); },
      online: () => world.online,
      consented: () => world.consent,
      current: () => alive.value,
    });
    const app = {
      recorder, fake, alive, mic: null as string | null, screen: null as unknown as DictationController, screens: [] as DictationController[],
      open(binding: Binding) {
        const made = new DictationController(fake.ports, binding);
        app.screens.push(made);
        liveSessions.add(made.id);
        let before = made.state;
        made.subscribe((state) => {
          if (!alive.value) return;
          // The server answered every part with no words: that's its answer, delivered, and nothing is left to give back.
          if (before.phase === "sending" && state.phase === "idle" && !state.takes.length && (state.notice === "no_speech" || state.notice === "unsaved"))
            before.takes.forEach((take) => { kept.delete(take.name); delivered.add(take.name); letGo([take.name]); });
          before = state;
          for (const take of state.takes) { if (!whose.has(take.name)) whose.set(take.name, key(binding)); if (!cleared.has(take.name)) kept.add(take.name); }
        });
        return made;
      },
    };
    recorder.listen({ rolled() {}, level() {}, stopped() {}, lost: () => { if (app.mic && alive.value) damaged.add(app.mic); } });
    app.screen = app.open(bindingFor(owner, place));
    return app;
  }
  let run = launch(new FakeRecorder(files));
  const indexed = () => new Set(index.sessions().flatMap((session) => session.takes.map((take) => take.name)));

  /** The screen as lib/use-dictation.ts runs it: words go into this chat's box only, with permission on. */
  async function deliverIfReady() {
    const { screen } = run, { state } = screen;
    if (state.phase !== "ready" || !active || state.text === undefined) return;
    if (!sameBinding(screen.binding, bindingFor(owner, place)) || !world.consent) return screen.hold();
    const heard = [...state.text.matchAll(/words of (part-[^\s]+)/g)].map((match) => match[1]);
    for (const name of heard) {
      if (delivered.has(name)) fail(`delivered twice: ${name}`);
      if (whose.get(name) !== key(screen.binding)) fail(`${name} delivered into ${key(screen.binding)}, recorded in ${whose.get(name)}`);
      delivered.add(name);
    }
    // A name with no part number can't be ordered, and would pass the check below unseen.
    if (heard.some((name) => !Number.isInteger(order(name)))) fail(`no part number to order by: ${heard.join(", ")}`);
    if (heard.some((name, at) => at > 0 && order(name) < order(heard[at - 1]))) fail(`out of order: ${heard.join(", ")}`);
    if (state.sendAfter && (state.text.includes(GAP) || state.partial)) fail("Send now with a part missing");
    if (state.text.includes(GAP) && !damaged.has(key(screen.binding))) fail(`a clean recording marked: ${state.text}`);
    damaged.delete(key(screen.binding));
    state.takes.forEach((take) => kept.delete(take.name));
    letGo(state.takes.map((take) => take.name));
    track(screen.delivered());
  }
  const uri = (name: string) => `file:///${name}`;
  /**
   * A chat's screen as the hook makes one: at once, while the last one is still letting go (`settling`), so she can tap
   * the mic straight away (`tap`). Only once the last one has let go does it take over what that one still owes the
   * disk, then offer what the phone kept.
   */
  async function show(nextOwner: string, nextPlace: string, settling: Promise<unknown> = Promise.resolve(), tap = false) {
    owner = nextOwner; place = nextPlace;
    const made = run.screen = run.open(bindingFor(owner, place));
    if (tap && active) { world.consent = true; run.mic = key(made.binding); track(made.start()); }
    await settling;
    await offer(made);
  }
  /** What the hook does once the last screen has let go, and again whenever an offer was refused and she's idle again. */
  async function offer(made: DictationController) {
    const allowed = () => run.screen === made && world.consent && run.alive.value;
    if (!allowed()) return;
    const free = () => made.state.phase === "idle" && !made.state.takes.length, owedLater = !free();
    if (!owedLater) adoptOwed(made, uri);
    const found = await recover(index.fs, audio, made.binding);
    if (!allowed()) return;
    if (found.unreadable || !free()) { retry = made; return; }
    if (found.offer) {
      for (const { name } of found.offer.takes) {
        if (over.has(name)) fail(`${name}, of a recording she let go of, offered again`);
        for (const one of run.screens) if (one !== made && isOpen(one) && one.state.takes.some((take) => take.name === name)) fail(`${name} offered while on another screen`);
      }
      // Taken: once she's done with it, the chat's next kept recording is offered (the hook asks again as idle comes back).
      if (made.adopt(found.offer, uri)) retry = made;
    }
    if (found.lost) {
      if (!cutOff.has(key(made.binding))) fail(`${key(made.binding)} told a recording was cut off when none was`);
      cutOff.delete(key(made.binding));
      made.notify("lost");
      // Shown: used up now, as the hook does (CodeRabbit h), never before its chat has it on screen.
      for (const id of found.told ?? []) {
        untold.set(id, key(made.binding));
        await forgetSession(index.fs, id).catch(() => undefined);
        // Refused, it waits for the next pass; the app ending first leaves nothing to say it was told (the known gap).
        if (run.alive.value && run.screen === made && !index.sessions().some((one) => one.id === id)) untold.delete(id);
      }
    }
    // What she was too busy for at the start, asked again only now that this pass has answered (never two at once).
    // Taken over now, like an offer above: once she's done with it, the next pass offers whatever else is kept.
    if (owedLater) { if (!free() || adoptOwed(made, uri)) retry = made; }
  }
  /** The screen closing, as the hook's cleanup does: not waited on before the next one is made. */
  function close(mode: "keep" | "discard") {
    const { screen } = run;
    return screen.dispose(mode).catch(() => undefined).finally(() => liveSessions.delete(screen.id));
  }
  async function moveTo(nextOwner: string, nextPlace: string, mode: "keep" | "discard", tap = false) {
    await show(nextOwner, nextPlace, close(mode), tap);
  }
  function check(step: string, swept: boolean) {
    const { screen, recorder } = run, onDisk = indexed(), live = new Set(screen.state.takes.map((take) => take.name));
    for (const name of files) if (!written.has(name)) written.set(name, Date.now());
    for (const name of kept) if (!files.has(name)) fail(`after ${step}: ${name}, hers, has disappeared`);
    if (swept && !wipeOwed()) {
      const held = heldByRecorder();
      for (const name of files) {
        if (live.has(name) || onDisk.has(name) || liveTakes().has(name) || held.has(name) || reserved.has(name)) continue;
        fail(`after ${step}: ${name} is on the phone with no owner`);
      }
    }
    // Nothing from before a wipe is on a screen, under a screen's session, or named by a session saved since; once the
    // wipe is done and a pass has run, nothing of it is on the phone at all.
    for (const one of run.screens) if (isOpen(one)) {
      if (erasedSessions.has(one.id)) fail(`after ${step}: a screen still records under a session from before the wipe`);
      for (const take of one.state.takes) if (erased.has(take.name)) fail(`after ${step}: ${take.name}, from before the wipe, on a screen`);
    }
    if (!slowDisk.held.size) for (const session of index.sessions()) if (!erasedSessions.has(session.id))
      for (const take of session.takes) if (erased.has(take.name)) fail(`after ${step}: ${take.name}, from before the wipe, saved in a session since`);
    if (swept && !wipeOwed()) {
      // One an upload still holds goes at the first pass after it lets go.
      for (const name of files) if (erased.has(name) && !reserved.has(name)) fail(`after ${step}: ${name}, from before the wipe, still on the phone`);
      for (const session of index.sessions()) if (erasedSessions.has(session.id)) fail(`after ${step}: a session from before the wipe still saved`);
    }
    // Nothing of a recording she let go of comes back, and no recording is in two places at once.
    const onScreens = new Map<string, DictationController>();
    for (const one of run.screens) if (isOpen(one)) for (const { name } of one.state.takes) {
      if (over.has(name)) fail(`after ${step}: ${name}, of a recording she let go of, on a screen again`);
      if (onScreens.has(name) && onScreens.get(name) !== one) fail(`after ${step}: ${name} on two screens`);
      onScreens.set(name, one);
    }
    const namedBy = new Map<string, string>();
    for (const session of index.sessions()) for (const { name } of session.takes) {
      if (namedBy.has(name) && namedBy.get(name) !== session.id) fail(`after ${step}: ${name} named by two sessions`);
      namedBy.set(name, session.id);
      if (over.has(name) && sessionOfPart(name) !== session.id.toLowerCase() && !index.sessions().some((one) => one.id.toLowerCase() === sessionOfPart(name)))
        fail(`after ${step}: ${name}, of a recording she let go of, named by another recording's session`);
    }
    // A screen that says it's recording is: the phone is recording, for that screen's own session.
    if (!slowly.inflight && screen.state.phase === "recording" && (recorder.state() !== "recording" || recorder.session !== screen.id))
      fail(`after ${step}: the screen says recording, the phone is ${recorder.state()} for ${recorder.session === screen.id ? "it" : "another session"}`);
    // A refused deletion is owed, and done by the next pass that can: until then what it was taking may still be there.
    if (!wipeOwed()) for (const session of index.sessions()) if (!revived.has(session.id)) {
      if (session.binding.owner !== owner) fail(`after ${step}: ${session.binding.owner}'s recording kept after sign-out`);
      if (session.binding.generation !== generation) fail(`after ${step}: a recording from before the erase kept`);
    }
    const { phase } = screen.state;
    if (!slowly.inflight && recorder.state() !== "idle" && !["starting", "recording", "paused", "closing"].includes(phase)) fail(`after ${step}: the mic is on with the screen ${phase}`);
    if (phase === "recording" && !damaged.has(key(screen.binding)) && (screen.state.lostSeconds || screen.state.takes.some((take) => take.gapBefore || take.gapAfter)))
      fail(`after ${step}: a clean recording shows a loss`);
  }
  /** A sweep as the app runs one: at launch, and each time it's in front. It read the index if it wasn't locked. */
  let swept = false;
  const launchSweep = async () => {
    const locked = index.state.locked, was = refusing.since;
    refusing.since = false;
    await sweep(index.fs, audio);
    swept = !locked && !index.state.locked;
    // Only a pass that read the index and deleted all it tried to has done what a refused deletion owed.
    if (!swept) refusing.since ||= was;
  };

  const actions: [number, string, () => Promise<unknown> | unknown][] = [
    [6, "start", async () => {
      if (!["idle", "stopped"].includes(run.screen.state.phase) || !active || slowWipe.away) return;
      // The mic asks for AI permission first, as the hook does: she says yes.
      world.consent = true;
      run.mic = key(run.screen.binding);
      await run.screen.start();
    }],
    [8, "talk", () => run.recorder.talk(1 + Math.floor(random() * 90), random() < 0.1 ? -70 : -20)],
    [3, "roll", () => run.recorder.roll()],
    [3, "pause", () => run.screen.pause()],
    [3, "resume", () => run.screen.resume()],
    [4, "done", () => run.screen.finish(false)],
    [4, "send now", () => run.screen.finish(true)],
    [1, "cancel", async () => {
      const takes = run.screen.state.takes.map((take) => take.name), was = run.screen.state.phase;
      if (was !== "sending") { takes.forEach((name) => kept.delete(name)); letGo(takes); damaged.delete(key(run.screen.binding)); }
      await run.screen.cancel();
    }],
    [4, "cancel, and the mic again at once", () => {
      const { screen } = run, was = screen.state.phase;
      if (was === "sending") return;
      screen.state.takes.forEach((take) => kept.delete(take.name)); letGo(screen.state.takes.map((take) => take.name)); damaged.delete(key(screen.binding));
      const cancelling = screen.cancel();
      if (!active || slowWipe.away) return cancelling;
      world.consent = true; run.mic = key(screen.binding);
      return Promise.all([cancelling, screen.start()]);
    }],
    [1, "discard", async () => {
      run.screen.state.takes.forEach((take) => kept.delete(take.name));
      letGo(run.screen.state.takes.map((take) => take.name));
      damaged.delete(key(run.screen.binding));
      await run.screen.discard();
    }],
    [2, "try again", () => run.screen.retry()],
    [2, "dismiss", () => run.screen.dismissNotice()],
    [2, "the phone stops it", () => run.recorder.systemStop(pick(["interrupted", "background", "route", "reset", "disk"] as NativeStop[]))],
    [1, "the phone loses the next part", () => { run.recorder.breakNextClose = true; }],
    [1, "iOS clears a part", () => {
      const take = pick(run.screen.state.takes);
      if (take) { files.delete(take.name); kept.delete(take.name); cleared.add(take.name); damaged.add(key(run.screen.binding)); }
    }],
    [3, "the server answers oddly", () => {
      const reply = pick(["busy", "server", "conflict", "conflict twice", "no speech", "unreadable", "network"] as const);
      let left = reply === "conflict twice" ? 2 : 1;
      server.fallback = (take) => {
        if (left-- <= 0) return `words of ${take.name}`;
        if (reply === "unreadable") damaged.add(whose.get(take.name) ?? "");
        return reply === "busy" ? new ApiError("x", 429, false, undefined, "RATE_LIMITED", { retryAfter: 1 })
          : reply === "server" ? apiError(500) : reply.startsWith("conflict") ? apiError(409, "dictation_request_conflict")
          : reply === "no speech" ? apiError(422, "dictation_no_speech") : reply === "unreadable" ? apiError(422, "dictation_unreadable") : apiError(0);
      };
    }],
    [2, "time passes", () => vi.advanceTimersByTimeAsync(2000)],
    [2, "offline or back", () => { world.online = !world.online; }],
    [2, "leaves Ask", () => { if (active) { active = false; run.screen.leave(); } }],
    [3, "back to Ask", () => { active = true; }],
    [2, "the phone locks", () => {
      index.state.locked = true;
      // Locking stops a recording, as the module does.
      if (run.recorder.state() !== "idle") run.recorder.systemStop("background");
    }],
    // The hook syncs the screen and app/_layout.tsx sweeps, neither waiting on the other; the sweep writes owed saves first.
    [2, "unlocked, and the app is in front", async () => {
      index.state.locked = false;
      const both = random() < 0.5 ? [run.screen.sync(), launchSweep()] : [launchSweep(), run.screen.sync()];
      await Promise.all(both);
    }],
    [1, "a launch sweep (a background launch, locked or not)", launchSweep],
    [1, "a sweep while she taps the mic, talks and pauses", () => {
      duringList.work = async () => {
        if (active && ["idle", "stopped"].includes(run.screen.state.phase)) { world.consent = true; run.mic = key(run.screen.binding); track(run.screen.start()); }
        await settle(6);
        run.recorder.talk(20);
        run.recorder.roll();
        await settle(6);
      };
      // A pass with nothing to list never lists: she didn't tap during this one, and doesn't in a later one.
      return launchSweep().finally(() => { duringList.work = null; });
    }],
    [1, "the phone refuses to delete", () => { refusing.left = 1 + Math.floor(random() * 2); }],
    // An early upload holds one of her parts for a while: deletes and sweeps of it say nothing and leave it.
    [2, "an upload holds a part", () => { const take = pick(run.screen.state.takes); if (take) reserved.add(take.name); }],
    [2, "the upload lets go", () => { reserved.clear(); }],
    [1, "the next start fails", () => { run.recorder.failures.start = pick(["start_failed", "disk_full"]); }],
    // iOS ends the app once at a time: a relaunch still waiting on the wipe it lets finish is the one the next one ends.
    [1, "iOS ends the app, and it's opened again", () => relaunching = relaunching.catch(() => undefined).then(async () => {
      // A wipe on its way finishes first: the module runs it under a background task.
      if (slowWipe.gate) slowWipe.gate.open();
      // And so does every call the phone hadn't answered yet.
      answerAll();
      await slowWipe.action; await settle(4);
      // A wipe refused and still owed is forgotten with this run: what its index still lists comes back. Nothing on disk
      // can say otherwise, since that's the disk that refused (the known gap). A part merely named for a session from
      // before still joins nothing.
      if (refusing.since) for (const one of index.sessions()) one.takes.forEach((take) => erased.delete(take.name));
      if (refusing.since) for (const name of [...erased]) if (index.sessions().some((one) => one.id.toLowerCase() === sessionOfPart(name))) erased.delete(name);
      if (refusing.since) for (const one of index.sessions()) { erasedSessions.delete(one.id); revived.add(one.id); }
      const old = run;
      old.alive.value = false;
      // Nothing of that run runs again: a screen of it still waiting on a timer never wakes, here or on the phone.
      for (const screen of old.screens) (screen as unknown as { disposed: boolean }).disposed = true;
      // An index write or delete that run asked for and never saw answered never happens; an upload under way ends.
      // An index delete it asked for and never saw answered leaves that recording on the phone, as if she'd let go of it
      // a moment after iOS ended the app: it may be offered (or its cut-off end told) again, never put in a chat by
      // itself. Only its own parts: audio of any other recording is still never offered, and a delete the phone
      // refused, or a save that wrote a let-go recording back, is still caught.
      for (const session of index.sessions()) {
        if (unanswered.has(session.id.toLowerCase()))
          for (const { name } of session.takes) if (sessionOfPart(name) === session.id.toLowerCase()) {
            over.delete(name); delivered.delete(name);
            // A part of it that did go is a known gap, as when iOS clears one.
            if (!files.has(name)) { cleared.add(name); damaged.add(key(session.binding)); }
          }
        if (untold.has(session.id) && session.lost) cutOff.add(untold.get(session.id)!);
      }
      unanswered.clear(); untold.clear();
      slowDisk.run++; answerDisk(); await settle(4);
      reserved.clear(); retry = null;
      // What only that run knew goes with it, on every screen it had (a closed one still owing its save too): a part no
      // index names may now go, and is never shown to anyone.
      const named = indexed();
      for (const session of index.sessions()) if (session.recording) { cutOff.add(key(session.binding)); damaged.add(key(session.binding)); }
      for (const screen of old.screens) for (const { name } of screen.state.takes) if (!named.has(name)) kept.delete(name);
      const native = old.recorder as unknown as { open: { name: string } | null };
      if (native.open) { unfinished.add(native.open.name); kept.delete(native.open.name); }
      // Now and then two recordings kept from an earlier run wait in the chat she's in: offered one at a time, each once.
      if (pair() < 0.2 && !index.state.locked) for (let one = 0; one < 2; one++) {
        const id = `eeee0000-0000-4000-8000-${(++earlier).toString(16).padStart(12, "0")}`, name = `part-${id.toUpperCase()}-00000000-AAAA-4AAA-8AAA-${earlier.toString(16).toUpperCase().padStart(12, "0")}.m4a`;
        files.add(name); kept.add(name); whose.set(name, key(bindingFor(owner, place)));
        index.files.set(`${index.fs.root}dictation/${id}.json`, JSON.stringify({ v: 3, id, binding: bindingFor(owner, place), started: Date.now(), takes: [{ requestId: `${id}-r`, name, seconds: 20, index: 0, continues: false }] }));
      }
      resetDictationLine(); resetDictationFiles();
      const mine = run = launch(old.recorder.launch());
      // app/_layout.tsx sweeps as the screen mounts: before it, or beside it. The screen launch() made is Ask's: it
      // offers what's kept (however long that sweep takes, she can tap the mic on it meanwhile). Its own screen only: a
      // launch whose sweep answers after iOS ended this run too never offers on the next run's screen.
      active = true;
      if (random() < 0.5) await launchSweep(); else track(launchSweep());
      await offer(mine.screen);
    })],
    [3, "another chat", () => slowWipe.away ? undefined : moveTo(owner, pick(chats), "keep", random() < 0.3)],
    [1, "AI permission off", async () => {
      world.consent = false;
      // The hook lets go of what it holds; the server's answer forgets what this account kept (lib/context.tsx).
      for (const screen of run.screens) if (screen.binding.owner === owner) screen.state.takes.forEach((take) => kept.delete(take.name));
      for (const session of index.sessions()) if (session.binding.owner === owner) session.takes.forEach((take) => kept.delete(take.name));
      damaged.clear();
      await run.screen.discard();
      await forgetOwner(index.fs, audio, owner);
    }],
    [2, "AI permission on", () => { world.consent = true; }],
    // Sign-out: the wipe, then the screen closes and lets go of its own (the hook discards: its account isn't current any
    // more), and the next account's Ask opens, where she may tap the mic at once.
    [1, "another account", () => wipeStep(() => moveTo(owner === "owner-a" ? "owner-b" : "owner-a", pick(chats), "discard", random() < 0.3))],
    [2, "the phone answers the wipe's deletes", () => { slowWipe.gate?.open(); }],
    // Erased on another phone, then (as soon as she enrolls again, or at once there) a new enrollment: the wipe first,
    // then Ask closes or re-keys. The hook keeps on that close, as it does (its account is current, consent on): the
    // screen's own rule is what keeps nothing from before the wipe.
    [1, "erased, and started again on another phone", () => wipeStep(async () => {
      generation++;
      // Ask closes (erased), keeping as the hook does; she may be elsewhere for a while, and a pass may run meanwhile.
      // Until it opens again there's no chat to move to or mic to tap.
      slowWipe.away = true;
      await close("keep");
      if (random() < 0.5) await launchSweep();
      if (!wipeOwed() && index.sessions().some((session) => session.binding.generation !== generation)) fail("a recording from before the erase written back after it");
      if (!wipeOwed() && !index.state.locked && random() < 0.5) {
        await launchSweep();
        const named = new Set(index.sessions().flatMap((session) => session.takes.map((take) => take.name)));
        for (const name of files) if (!named.has(name) && !liveTakes().has(name) && !heldByRecorder().has(name)) fail(`${name}, from before the erase, kept after it`);
      }
      slowWipe.away = false;
      await show(owner, place, Promise.resolve(), random() < 0.3);
    })],
  ];
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);
  for (let step = 0; step < steps; step++) {
    let roll = random() * total, chosen = actions[0];
    for (const action of actions) { roll -= action[0]; if (roll < 0) { chosen = action; break; } }
    // Each call held up answers at a step of its own.
    for (const held of [...slowly.held]) if (slowly.random() < 0.35) { held.open(); slowly.held.delete(held); }
    for (const held of [...slowDisk.held]) if (held !== slowDisk.late && slowDisk.random() < 0.35) { held.open(); slowDisk.held.delete(held); }
    const late = slowDisk.late as Gate | null;
    if (late && slowDisk.idle >= 2) { late.open(); slowDisk.held.delete(late); slowDisk.late = null; }
    log.push(`${step}: ${chosen[1]} [${run.screen.state.phase}${index.state.locked ? ", locked" : ""}]`);
    if (process.env.DICTATION_TRACE) console.log(seed, log.at(-1));
    swept = false;
    // Taps aren't waited on, as a screen doesn't wait on them: a busy server's wait only ends as time passes.
    track(chosen[2]());
    await settle(10);
    await deliverIfReady();
    // Idle again after an offer refused because she was busy: the hook offers again.
    if (retry && retry === run.screen && active && run.screen.state.phase === "idle" && !run.screen.state.takes.length) {
      const again = retry; retry = null; track(offer(again));
      // She taps the mic while that pass reads the phone, as she can on the hook's screen, and now and then the start
      // fails: the screen is idle again under a new session while the recording she just used may still be on disk,
      // its last save's answer on its way (H2). That pass must not offer it. Its own numbers, so every other choice
      // the walk makes comes in the same order as before.
      if (tapping() < 0.3 && !slowWipe.away) {
        const fails = tapping() < 0.5;
        if (fails) run.recorder.failures.start = "start_failed";
        log.push(`   and she taps the mic as it looks${fails ? ", and the start fails" : ""}`);
        world.consent = true; run.mic = key(run.screen.binding); track(run.screen.start());
      }
    }
    await settle(4);
    check(chosen[1], swept);
    slowDisk.idle = run.screen.state.phase === "idle" && !run.screen.state.takes.length ? slowDisk.idle + 1 : 0;
  }
  // At the end she unlocks and finishes in her own chat with everything fine: whatever is kept comes out once, in order.
  world.online = true; world.consent = true; active = true; index.state.locked = false; refusing.left = 0; slowWipe.gate?.open();
  slowly.off = true; answerAll(); slowDisk.off = true; answerDisk(); reserved.clear();
  server.fallback = (take) => `words of ${take.name}`;
  const until = async () => { for (let round = 0; round < 8; round++) { await vi.advanceTimersByTimeAsync(5000); await settle(4); } };
  await until();
  track(moveTo(owner, place, "keep")); await until();
  // Every recording kept in her chat comes out, one at a time as each is offered once she's used the one before.
  for (let round = 0; round < 4; round++) {
    if (round && (retry as DictationController | null) === run.screen && !run.screen.state.takes.length) { retry = null; track(offer(run.screen)); await until(); }
    if (!run.screen.state.takes.length) break;
    track(run.screen.finish(false)); await until();
    if (run.screen.state.phase === "failed") { run.screen.retry(); await until(); }
    await deliverIfReady(); await until();
  }
  for (const name of kept) if (whose.get(name) === key(run.screen.binding) && !delivered.has(name)) fail(`${name}, kept in her chat, never offered`);
  swept = false; track(launchSweep()); await until();
  check("the end", swept);
  track(run.screen.dispose("discard")); await until();
  if (failures.length) fail(`a call threw: ${String(failures[0])}`);
}

beforeEach(() => {
  vi.useFakeTimers(); resetDictationLine(); resetDictationFiles(); generation = 1; refusing.left = 0; refusing.since = false;
  slowWipe.gate = null; slowWipe.action = null; slowWipe.away = false;
});
afterEach(() => { vi.useRealTimers(); });

/**
 * A fixed set, quick enough for every run: seeds 1–40 at 60 steps, and the walks that each caught something:
 *  - 74, a gap mark carried into the next recording when reset was made to leave it;
 *  - 273 (100 steps), a forget owed from while the phone was locked taking what she recorded after saying yes again;
 *  - 590 (100 steps), the model's own flaw: when iOS ended the app it forgave only the screen on show, not a closed
 *    one still owing its save from while the phone was locked;
 *  - 688 (100 steps), the part being written listed as complete (the model's own flaw: on the phone it has no closing
 *    box yet). It led to a race the walk can't make, as its recorder hands over each part at once: a pass while the
 *    microphone is on taking a part it just closed for the recording cut off before (lib/dictation-files.test.ts);
 *  - after the walk took the app's own order and Neon's missing steps (owed saves settled by the sweep, a start beside
 *    the hand-over, refused deletes, a sweep listing mid-recording, a new enrollment), at 100 steps: 54, a screen that
 *    took over an owed recording left the closed screen's "under way" index behind once the phone unlocked, and a later
 *    pass called it cut off; 897 and 443, a refused delete bringing a recording she discarded or sent back to her chat;
 *    189 and 353, the same after iOS ended the app, when nothing remembered it was let go of (lib/dictation-files.test.ts);
 *  - once an erase on another phone closed Ask the way the hook does ("keep"), 189 again: a screen open through the wipe
 *    wrote its recording back after it (lib/use-dictation.test.tsx, B1);
 *  - once the phone's answers came late, at 100 steps: 688, a Cancel while the start hadn't reached the phone discarding
 *    the parts the recording before still had there, then a roll of the cancelled recording joining the next; 915, its
 *    stop stopping the next; 587, a part taken while a start that was then called off still hadn't answered
 *    (lib/dictation-files.test.ts);
 *  - once a recording let go of finished its session, at 100 steps: 321, 512 and 761 (with 32, 33, 35, 74 and 189),
 *    adopt() carrying a kept recording into the screen's session, so a part a discard left joined it (H1); 151, 172 and
 *    185, the second of two kept recordings in one chat never offered once she'd used the first (Greptile);
 *  - once the walk tapped the mic while a pass looked and held a save's answer past her using the recording: 316, with
 *    the finished-session checks taken out of lib/dictation-files.ts, a recording she'd just used offered again (H2).
 * `DICTATION_SEEDS=1000 DICTATION_STEPS=100` walks seeds 1–1000 at 100 steps, `DICTATION_FROM=n` starts after seed n, `DICTATION_ONLY=<seed>` walks one; `DICTATION_TRACE=1` prints each step and
 * `DICTATION_WATCH=<part name>` the step that deletes that part. A seed's part names depend on the walks run before it.
 */
const SEEDS: [number, number][] = process.env.DICTATION_ONLY ? [[Number(process.env.DICTATION_ONLY), Number(process.env.DICTATION_STEPS ?? 100)]]
  : process.env.DICTATION_SEEDS
  ? Array.from({ length: Number(process.env.DICTATION_SEEDS) }, (_, at) => [at + 1 + Number(process.env.DICTATION_FROM ?? 0), Number(process.env.DICTATION_STEPS ?? 60)])
  : [...Array.from({ length: 40 }, (_, at) => [at + 1, 60] as [number, number]), [74, 60], [273, 100], [590, 100], [688, 100],
    [54, 100], [189, 100], [353, 100], [443, 100], [897, 100], [587, 100], [915, 100],
    [321, 100], [512, 100], [761, 100], [151, 100], [172, 100], [185, 100], [316, 100]];
it.each(SEEDS)("holds every invariant on seeded walk %i (%i steps)", async (seed, steps) => {
  await walk(seed, steps);
}, 10_000);
