/**
 * A seeded walk through everything that can happen to dictation, checked after every step: her taps, the phone's own
 * events and failures, the server's answers, leaving and coming back, another child, another account, AI permission
 * going off and on. The screen around the controller is played the way lib/use-dictation.ts plays it.
 *
 * After every step, all of these hold:
 *  - no audio file on the phone without an owner: each is the live screen's, in a saved session, or the open part;
 *  - nothing is delivered twice, out of the order she spoke, or into another chat;
 *  - Send now never sends words with a part missing;
 *  - the microphone is free whenever no screen is recording;
 *  - a recording nothing went wrong with is never marked.
 * A failing seed is printed with its steps, so it can be replayed by itself.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { DictationController, GAP, forgetWords, resetDictationLine, sameBinding, type Binding, type NativeStop } from "./dictation";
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

async function walk(seed: number, steps: number) {
  const random = prng(seed), pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const recorder = new FakeRecorder(), server = new FakeServer(recorder.files), fake = fakePorts(recorder, server), log: string[] = [];
  let owner = "owner-a", place: string = chats[0], active = true;
  /** Whose each part is, from the moment a screen first lists it. */
  const whose = new Map<string, string>();
  const open = (binding: Binding) => {
    const made = new DictationController(fake.ports, binding);
    made.subscribe((state) => { for (const take of state.takes) if (!whose.has(take.name)) whose.set(take.name, key(binding)); });
    return made;
  };
  let screen = open(bindingFor(owner, place));
  /** Parts already in a question box. */
  const delivered = new Set<string>();
  /** Chats where something really went wrong since their last recording ended. */
  const damaged = new Set<string>();
  /** The chat whose recording last had the microphone. */
  let mic: string | null = null;
  recorder.listen({ rolled() {}, level() {}, stopped() {}, lost: () => { if (mic) damaged.add(mic); } });
  const failures: unknown[] = [];
  const track = (work: unknown) => { void Promise.resolve(work).catch((error) => { failures.push(error); }); };
  const fail = (what: string) => { throw new Error(`seed ${seed}: ${what}\n  ${log.join("\n  ")}`); };

  /** The screen as lib/use-dictation.ts runs it: words go into this chat's box only, with permission on. */
  async function deliverIfReady() {
    const { state } = screen;
    if (state.phase !== "ready" || !active || state.text === undefined) return;
    if (!sameBinding(screen.binding, bindingFor(owner, place)) || !fake.world.consent) return screen.hold();
    const heard = [...state.text.matchAll(/words of (part-[^\s]+)/g)].map((match) => match[1]);
    for (const name of heard) {
      if (delivered.has(name)) fail(`delivered twice: ${name}`);
      if (whose.get(name) !== key(screen.binding)) fail(`${name} delivered into ${key(screen.binding)}, recorded in ${whose.get(name)}`);
      delivered.add(name);
    }
    if (heard.some((name, index) => index > 0 && order(name) < order(heard[index - 1]))) fail(`out of order: ${heard.join(", ")}`);
    if (state.sendAfter && (state.text.includes(GAP) || state.partial)) fail("Send now with a part missing");
    if (state.text.includes(GAP) && !damaged.has(key(screen.binding))) fail(`a clean recording marked: ${state.text}`);
    damaged.delete(key(screen.binding));
    track(screen.delivered());
  }
  /** Another chat, or this screen closing: kept for its chat. Then the new chat's screen, offering what it kept. */
  async function moveTo(nextOwner: string, nextPlace: string, mode: "keep" | "discard") {
    await screen.dispose(mode);
    owner = nextOwner; place = nextPlace;
    screen = open(bindingFor(owner, place));
    const kept = [...fake.saved.values()].find((session) => sameBinding(screen.binding, session.binding));
    if (kept && fake.world.consent) screen.adopt(kept, (name) => `file:///cache/HafaBabyDictation/${name}`);
  }
  function check(step: string) {
    const live = new Set(screen.state.takes.map((take) => take.name)), saved = new Set([...fake.saved.values()].flatMap((session) => session.takes.map((take) => take.name)));
    for (const name of screen.state.takes.map((take) => take.name)) if (!whose.has(name)) whose.set(name, key(screen.binding));
    for (const session of fake.saved.values()) for (const take of session.takes) if (!whose.has(take.name)) whose.set(take.name, key(session.binding));
    const native = (recorder as unknown as { open: { name: string } | null; parts: { name: string }[] }), recording = recorder.state() !== "idle";
    for (const name of recorder.files) {
      if (live.has(name) || saved.has(name) || fake.held.has(name)) continue;
      if (recording && (native.open?.name === name || native.parts.some((part) => part.name === name))) continue;
      fail(`after ${step}: ${name} is on the phone with no owner`);
    }
    for (const session of fake.saved.values()) if (session.binding.owner !== owner) fail(`after ${step}: ${session.binding.owner}'s recording kept after sign-out`);
    const { phase } = screen.state;
    if (recorder.state() !== "idle" && !["starting", "recording", "paused", "closing"].includes(phase)) fail(`after ${step}: the mic is on with the screen ${phase}`);
    if (phase === "recording" && !damaged.has(key(screen.binding)) && (screen.state.lostSeconds || screen.state.takes.some((take) => take.gapBefore || take.gapAfter)))
      fail(`after ${step}: a clean recording shows a loss`);
  }

  const actions: [number, string, () => Promise<unknown> | unknown][] = [
    [6, "start", async () => { if (["idle", "stopped"].includes(screen.state.phase) && active) { mic = key(screen.binding); await screen.start(); } }],
    [8, "talk", () => recorder.talk(1 + Math.floor(random() * 90), random() < 0.1 ? -70 : -20)],
    [3, "roll", () => recorder.roll()],
    [3, "pause", () => screen.pause()],
    [3, "resume", () => screen.resume()],
    [4, "done", () => screen.finish(false)],
    [4, "send now", () => screen.finish(true)],
    [1, "cancel", () => screen.cancel()],
    [1, "discard", async () => { await screen.discard(); damaged.delete(key(screen.binding)); }],
    [2, "try again", () => screen.retry()],
    [2, "dismiss", () => screen.dismissNotice()],
    [2, "the phone stops it", () => recorder.systemStop(pick(["interrupted", "background", "route", "reset", "disk"] as NativeStop[]))],
    [1, "the phone loses the next part", () => { recorder.breakNextClose = true; }],
    [1, "iOS clears a part", () => {
      const take = pick(screen.state.takes);
      if (take) { recorder.purge(take.name); damaged.add(key(screen.binding)); }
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
    [2, "offline or back", () => { fake.world.online = !fake.world.online; }],
    [2, "leaves Ask", () => { if (active) { active = false; screen.leave(); } }],
    [3, "back to Ask", () => { active = true; }],
    [1, "back in the foreground", () => screen.sync()],
    [3, "another chat", () => moveTo(owner, pick(chats), "keep")],
    [1, "AI permission off", async () => {
      fake.world.consent = false;
      // The hook lets go of what it holds; the server's answer forgets what this account kept (lib/context.tsx).
      await screen.discard();
      for (const [id, session] of fake.saved) if (session.binding.owner === owner && id !== screen.id) {
        fake.saved.delete(id);
        session.takes.forEach((take) => recorder.files.delete(take.name));
      }
      damaged.clear();
    }],
    [2, "AI permission on", () => { fake.world.consent = true; }],
    [1, "another account", async () => {
      // Sign-out: this screen's recording goes, then every recording on the phone (lib/dictation-files.ts `wipe`).
      fake.world.current = false;
      await screen.dispose("discard");
      fake.saved.clear(); recorder.files.clear(); fake.held.clear(); forgetWords(); damaged.clear();
      fake.world.current = true;
      await moveTo(owner === "owner-a" ? "owner-b" : "owner-a", pick(chats), "discard");
    }],
  ];
  const total = actions.reduce((sum, [weight]) => sum + weight, 0);
  for (let step = 0; step < steps; step++) {
    let roll = random() * total, chosen = actions[0];
    for (const action of actions) { roll -= action[0]; if (roll < 0) { chosen = action; break; } }
    log.push(`${step}: ${chosen[1]} [${screen.state.phase}]`);
    if (process.env.DICTATION_TRACE) console.log(seed, log.at(-1));
    // Taps aren't waited on, as a screen doesn't wait on them: a busy server's wait only ends as time passes.
    track(chosen[2]());
    await settle(10);
    await deliverIfReady();
    await settle(4);
    check(chosen[1]);
  }
  // At the end she finishes in her own chat with everything fine: whatever is kept comes out once, in order.
  fake.world.online = true; fake.world.consent = true; active = true;
  server.fallback = (take) => `words of ${take.name}`;
  const until = async () => { for (let round = 0; round < 8; round++) { await vi.advanceTimersByTimeAsync(5000); await settle(4); } };
  await until();
  track(moveTo(owner, place, "keep")); await until();
  track(screen.finish(false)); await until();
  if (screen.state.phase === "failed") { screen.retry(); await until(); }
  await deliverIfReady(); await until();
  check("the end");
  track(screen.dispose("discard")); await until();
  if (failures.length) fail(`a call threw: ${String(failures[0])}`);
}

beforeEach(() => { vi.useFakeTimers(); resetDictationLine(); });
afterEach(() => { vi.useRealTimers(); });

/**
 * A fixed set, quick enough for every run: seeds 1–40, and 74, the walk that caught a gap mark carried into the next
 * recording when reset was made to leave it. `DICTATION_SEEDS=1000 DICTATION_STEPS=100` walks more.
 */
const SEEDS = process.env.DICTATION_SEEDS ? Array.from({ length: Number(process.env.DICTATION_SEEDS) }, (_, index) => index + 1)
  : [...Array.from({ length: 40 }, (_, index) => index + 1), 74];
it.each(SEEDS)("holds every invariant on seeded walk %i (60 steps)", async (seed) => {
  await walk(seed, Number(process.env.DICTATION_STEPS ?? 60));
}, 10_000);
