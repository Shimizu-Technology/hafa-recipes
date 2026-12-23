/**
 * A seeded walk through everything that can happen to dictation, checked after every step: her taps, the phone's own
 * events and failures, the server's answers, leaving and coming back, another child, another account, AI permission
 * going off and on, the phone locking (its index then can't be read or written), a launch sweep (as a background launch
 * while locked does), and iOS ending the app, after which a new run sweeps and recovers. The screen around the
 * controller is played the way lib/use-dictation.ts plays it, and the files are the real lib/dictation-files.ts over an
 * index kept in memory.
 *
 * After every step, all of these hold:
 *  - no recording disappears unless she discarded it, it was delivered, wiped, AI permission went off, or iOS itself
 *    cleared a part; nor one only this run of the app knew (its index couldn't be written) when iOS ended the app;
 *  - after a sweep that could read the index, no audio file is left without an owner;
 *  - nothing is delivered twice, out of the order she spoke, or into another chat;
 *  - Send now never sends words with a part missing;
 *  - the microphone is free whenever no screen is recording;
 *  - a recording nothing went wrong with is never marked.
 * A failing seed is printed with its steps, so it can be replayed by itself.
 */
import { afterEach, beforeEach, it, vi } from "vitest";
import { ApiError } from "./api";
import { DictationController, GAP, claimOwed, resetDictationLine, sameBinding, settleOwedSaves, type Binding, type NativeStop, type SavedSession } from "./dictation";
import { forgetOwner, forgetSession, holdFile, liveSessions, liveTakes, recover, releaseFile, resetDictationFiles, saveSession, sweep, wipe,
  type DictationAudioFiles, type DictationFs } from "./dictation-files";
import { apiError, fakePorts, settle, FakeRecorder, FakeServer } from "./dictation-fixtures";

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
const bindingFor = (owner: string, place: string): Binding => ({ owner, generation: 1, child: place === "chat:kai" ? "kai" : "juniper", place });
const key = (binding: Binding) => `${binding.owner}|${binding.place}`;
/** The fixture's part names count up as she speaks: their order is the order she said them. */
const order = (name: string) => Number(name.slice(5, 13));

/** The module's index, in memory: while `locked` nothing lists, reads or writes; removing still works. */
function lockableIndex() {
  const root = "index:", files = new Map<string, string>(), state = { locked: false };
  const refuse = () => { throw Object.assign(new Error("unavailable"), { code: "unavailable" }); };
  const fs: DictationFs = {
    root,
    read: async (uri) => { if (state.locked) refuse(); return files.get(uri) ?? null; },
    write: async (uri, text) => { if (state.locked) refuse(); files.set(uri, text); },
    list: async (uri) => {
      if (state.locked) refuse();
      return [...files.keys()].filter((path) => path.startsWith(uri)).map((path) => path.slice(uri.length));
    },
    remove: async (uri) => { for (const path of [...files.keys()]) if (path === uri || (uri.endsWith("/") && path.startsWith(uri))) files.delete(path); },
  };
  const sessions = () => [...files.values()].map((text) => JSON.parse(text) as SavedSession);
  return { fs, state, sessions };
}

async function walk(seed: number, steps: number) {
  const random = prng(seed), pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const index = lockableIndex(), files = new Set<string>(), log: string[] = [];
  // DICTATION_WATCH=<part name> prints the step and the stack that deletes that part.
  const watch = process.env.DICTATION_WATCH, remove = files.delete.bind(files);
  if (watch) files.delete = (name: string) => { if (name.includes(watch)) console.log("DELETE", name, log.at(-1), new Error().stack); return remove(name); };
  /** When each file was last written, and the part being written when the app was ended (it never opens). */
  const written = new Map<string, number>(), unfinished = new Set<string>();
  const audio: DictationAudioFiles = {
    // Like the module's, never a part the recorder holds now: the open one and those not yet handed to the app.
    sweep: async (keep) => {
      const native = run.recorder as unknown as { open: { name: string } | null; parts: { name: string }[] }, mic = run.recorder.state() !== "idle";
      const held = new Set(mic ? [native.open?.name, ...native.parts.map((part) => part.name)] : []);
      for (const name of [...files]) if (!keep.includes(name) && !held.has(name)) files.delete(name);
    },
    remove: async (names) => { names.forEach((name) => files.delete(name)); },
    wipe: async () => { files.clear(); },
    // The part being written has no closing box yet, so it reads as incomplete, as it does on the phone.
    list: async () => [...files].map((name) => ({ name, size: 40_000, modified: written.get(name) ?? Date.now(),
      complete: !unfinished.has(name) && (run.recorder as unknown as { open: { name: string } | null }).open?.name !== name })),
    recording: () => run.recorder.state() !== "idle",
  };
  const server = new FakeServer(files), world = { online: true, consent: true };
  let owner = "owner-a", place: string = chats[0], active = true;
  /** Whose each part is, from the moment a screen first lists it. */
  const whose = new Map<string, string>();
  /** Parts already in a question box. */
  const delivered = new Set<string>();
  /** Parts she has and may get back: none of them may disappear unless something in the rule above says so. */
  const kept = new Set<string>();
  /** Parts iOS itself cleared: a screen still lists them, but they're never hers to keep again. */
  const cleared = new Set<string>();
  /** Chats where something really went wrong since their last recording ended. */
  const damaged = new Set<string>();
  const failures: unknown[] = [];
  const track = (work: unknown) => { void Promise.resolve(work).catch((error) => { failures.push(error); }); };
  const fail = (what: string) => { throw new Error(`seed ${seed}: ${what}\n  ${log.join("\n  ")}`); };

  /** One run of the app: its recorder, its ports and its screen. Ending it stops all three doing anything. */
  function launch(recorder: FakeRecorder) {
    const fake = fakePorts(recorder, server), alive = { value: true };
    Object.assign(fake.ports, {
      save: (session: SavedSession) => alive.value ? saveSession(index.fs, session) : Promise.resolve(false),
      forget: (id: string) => alive.value ? forgetSession(index.fs, id) : Promise.resolve(),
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
            before.takes.forEach((take) => { kept.delete(take.name); delivered.add(take.name); });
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
    if (heard.some((name, at) => at > 0 && order(name) < order(heard[at - 1]))) fail(`out of order: ${heard.join(", ")}`);
    if (state.sendAfter && (state.text.includes(GAP) || state.partial)) fail("Send now with a part missing");
    if (state.text.includes(GAP) && !damaged.has(key(screen.binding))) fail(`a clean recording marked: ${state.text}`);
    damaged.delete(key(screen.binding));
    state.takes.forEach((take) => kept.delete(take.name));
    track(screen.delivered());
  }
  /** A chat's screen, offering what it kept, as the hook does once the last one has let go. */
  async function show(nextOwner: string, nextPlace: string) {
    owner = nextOwner; place = nextPlace;
    const made = run.screen = run.open(bindingFor(owner, place));
    if (!world.consent) return;
    const owed = claimOwed(made.binding);
    if (owed) { made.adopt(owed.session, (name) => `file:///${name}`); owed.done(); }
    const found = await recover(index.fs, audio, made.binding);
    if (found.offer && run.screen === made && world.consent) made.adopt(found.offer, (name) => `file:///${name}`);
  }
  async function moveTo(nextOwner: string, nextPlace: string, mode: "keep" | "discard") {
    const { screen } = run;
    await screen.dispose(mode);
    liveSessions.delete(screen.id);
    await show(nextOwner, nextPlace);
  }
  function check(step: string, swept: boolean) {
    const { screen, recorder } = run, onDisk = indexed(), live = new Set(screen.state.takes.map((take) => take.name));
    for (const name of files) if (!written.has(name)) written.set(name, Date.now());
    for (const name of kept) if (!files.has(name)) fail(`after ${step}: ${name}, hers, has disappeared`);
    if (swept) {
      const native = recorder as unknown as { open: { name: string } | null; parts: { name: string }[] }, recording = recorder.state() !== "idle";
      for (const name of files) {
        if (live.has(name) || onDisk.has(name) || liveTakes().has(name)) continue;
        if (recording && (native.open?.name === name || native.parts.some((part) => part.name === name))) continue;
        fail(`after ${step}: ${name} is on the phone with no owner`);
      }
    }
    for (const session of index.sessions()) if (session.binding.owner !== owner) fail(`after ${step}: ${session.binding.owner}'s recording kept after sign-out`);
    const { phase } = screen.state;
    if (recorder.state() !== "idle" && !["starting", "recording", "paused", "closing"].includes(phase)) fail(`after ${step}: the mic is on with the screen ${phase}`);
    if (phase === "recording" && !damaged.has(key(screen.binding)) && (screen.state.lostSeconds || screen.state.takes.some((take) => take.gapBefore || take.gapAfter)))
      fail(`after ${step}: a clean recording shows a loss`);
  }
  /** A sweep as the app runs one: at launch, and each time it's in front. It read the index if it wasn't locked. */
  let swept = false;
  const launchSweep = async () => { const locked = index.state.locked; await sweep(index.fs, audio); swept = !locked && !index.state.locked; };

  const actions: [number, string, () => Promise<unknown> | unknown][] = [
    [6, "start", async () => {
      if (!["idle", "stopped"].includes(run.screen.state.phase) || !active) return;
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
      if (was !== "sending") { takes.forEach((name) => kept.delete(name)); damaged.delete(key(run.screen.binding)); }
      await run.screen.cancel();
    }],
    [1, "discard", async () => {
      run.screen.state.takes.forEach((take) => kept.delete(take.name));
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
    [2, "unlocked, and the app is in front", async () => {
      index.state.locked = false;
      await run.screen.sync();
      await settleOwedSaves();
      await launchSweep();
    }],
    [1, "a launch sweep (a background launch, locked or not)", launchSweep],
    [1, "iOS ends the app, and it's opened again", async () => {
      const old = run;
      old.alive.value = false;
      // What only that run knew goes with it, on every screen it had (a closed one still owing its save too): a part no
      // index names may now go, and is never shown to anyone.
      const named = indexed();
      for (const screen of old.screens) for (const { name } of screen.state.takes) if (!named.has(name)) kept.delete(name);
      const native = old.recorder as unknown as { open: { name: string } | null };
      if (native.open) { unfinished.add(native.open.name); kept.delete(native.open.name); }
      resetDictationLine(); resetDictationFiles();
      run = launch(old.recorder.launch());
      await launchSweep();
      await show(owner, place);
      active = true;
    }],
    [3, "another chat", () => moveTo(owner, pick(chats), "keep")],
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
    [1, "another account", async () => {
      // Sign-out: this screen's recording goes, then every recording on the phone, without reading anything.
      kept.clear(); damaged.clear();
      await run.screen.dispose("discard");
      liveSessions.delete(run.screen.id);
      await wipe(index.fs, audio);
      await show(owner === "owner-a" ? "owner-b" : "owner-a", pick(chats));
    }],
  ];
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);
  for (let step = 0; step < steps; step++) {
    let roll = random() * total, chosen = actions[0];
    for (const action of actions) { roll -= action[0]; if (roll < 0) { chosen = action; break; } }
    log.push(`${step}: ${chosen[1]} [${run.screen.state.phase}${index.state.locked ? ", locked" : ""}]`);
    if (process.env.DICTATION_TRACE) console.log(seed, log.at(-1));
    swept = false;
    // Taps aren't waited on, as a screen doesn't wait on them: a busy server's wait only ends as time passes.
    track(chosen[2]());
    await settle(10);
    await deliverIfReady();
    await settle(4);
    check(chosen[1], swept);
  }
  // At the end she unlocks and finishes in her own chat with everything fine: whatever is kept comes out once, in order.
  world.online = true; world.consent = true; active = true; index.state.locked = false;
  server.fallback = (take) => `words of ${take.name}`;
  const until = async () => { for (let round = 0; round < 8; round++) { await vi.advanceTimersByTimeAsync(5000); await settle(4); } };
  await until();
  track(moveTo(owner, place, "keep")); await until();
  track(run.screen.finish(false)); await until();
  if (run.screen.state.phase === "failed") { run.screen.retry(); await until(); }
  await deliverIfReady(); await until();
  swept = false; track(launchSweep()); await until();
  check("the end", swept);
  track(run.screen.dispose("discard")); await until();
  if (failures.length) fail(`a call threw: ${String(failures[0])}`);
}

beforeEach(() => { vi.useFakeTimers(); resetDictationLine(); resetDictationFiles(); });
afterEach(() => { vi.useRealTimers(); });

/**
 * A fixed set, quick enough for every run: seeds 1–40 at 60 steps, and the walks that each caught something:
 *  - 74, a gap mark carried into the next recording when reset was made to leave it;
 *  - 273 (100 steps), a forget owed from while the phone was locked taking what she recorded after saying yes again;
 *  - 590 (100 steps), the model's own flaw: when iOS ended the app it forgave only the screen on show, not a closed
 *    one still owing its save from while the phone was locked;
 *  - 688 (100 steps), the part being written listed as complete (the model's own flaw: on the phone it has no closing
 *    box yet). It led to a race the walk can't make, as its recorder hands over each part at once: a pass while the
 *    microphone is on taking a part it just closed for the recording cut off before (lib/dictation-files.test.ts).
 * `DICTATION_SEEDS=1000 DICTATION_STEPS=100` walks seeds 1–1000 at 100 steps; `DICTATION_TRACE=1` prints each step and
 * `DICTATION_WATCH=<part name>` the step that deletes that part. A seed's part names depend on the walks run before it.
 */
const SEEDS: [number, number][] = process.env.DICTATION_SEEDS
  ? Array.from({ length: Number(process.env.DICTATION_SEEDS) }, (_, at) => [at + 1, Number(process.env.DICTATION_STEPS ?? 60)])
  : [...Array.from({ length: 40 }, (_, at) => [at + 1, 60] as [number, number]), [74, 60], [273, 100], [590, 100], [688, 100]];
it.each(SEEDS)("holds every invariant on seeded walk %i (%i steps)", async (seed, steps) => {
  await walk(seed, steps);
}, 10_000);
