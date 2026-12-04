import type { drafts } from "./drafts";
import type { Workout } from "./models";
import type { WatchBridge } from "./watch-native";
import { planContext, pruneWatchCatalog, type WatchCatalog } from "./watch-sync";

export type WatchSaveStatus = "pending" | "cached" | "queued" | "too_large";
export type FinishWatchSave = (reason?: "watch-context-too-large") => Promise<void> | undefined;
type Accepted = { workout: Workout; finish: FinishWatchSave };
type Pending = Accepted & { sequence: number; status?: WatchSaveStatus; attempt?: Promise<unknown> };

export function createWatchPublisher(owner: string, generation: number, storage: ReturnType<typeof drafts>) {
  const overlay = new Map<string, Pending>();
  // Keep dates after the matching library revision retires the Save overlay.
  const savedClassDates = new Map<string, string>();
  let authoritative: Workout[] = [];
  let captures: Promise<unknown> = Promise.resolve();
  let pins: Promise<unknown> = Promise.resolve();
  const catalogKey = `watch-catalog:${generation}`;

  function observeLibrary(workouts: Workout[]) {
    authoritative = workouts;
    for (const [id, item] of overlay) {
      if (item.status && workouts.some(w => w.id === id && w.revision >= item.workout.revision)) overlay.delete(id);
    }
  }

  async function publish(options: {
    current(): boolean;
    bridge: Pick<WatchBridge, "reservePlans" | "setPlans"> | null;
    read(): Parameters<typeof planContext>[0];
    upsert?(workout: Workout): void;
    accepted?: Accepted;
    pendingResults?: string[];
  }): Promise<WatchSaveStatus | undefined> {
    const { bridge, current, accepted } = options;
    // Serialize the reservation and snapshot read so later candidates see the Save overlay.
    const capture = captures.catch(() => undefined).then(async () => {
      if (!current()) return;
      const lease = await bridge?.reservePlans(owner, generation).catch(() => null);
      if (!current()) return;
      let saved: Pending | undefined;
      if (accepted) {
        const id = accepted.workout.id;
        const known = [overlay.get(id)?.workout, authoritative.find(w => w.id === id)]
          .reduce<Workout>((newest, w) => w && w.revision >= newest.revision ? w : newest, accepted.workout);
        options.upsert?.(known);
        overlay.delete(id);
        if (!bridge) {
          await accepted.finish();
          return;
        }
        saved = { ...accepted, workout: known, sequence: 0 };
        overlay.set(id, saved);
        if (known.programming?.date) savedClassDates.set(id, known.programming.date);
      }
      if (!lease) return;
      const inputs = options.read();
      const items = [...overlay.values()].reverse().map(item => ({
        item, workout: [...inputs.library, ...authoritative].reduce(
          (newest, w) => w.id === newest.id && w.revision > newest.revision ? w : newest, item.workout),
      }));
      for (const [id, lastDate] of savedClassDates) {
        const date = inputs.library.find(w => w.id === id)?.programming?.date ?? lastDate;
        if (date < inputs.today) savedClassDates.delete(id);
        else if (date !== lastDate) savedClassDates.set(id, date);
      }
      const snapshot = planContext({
        ...inputs, priority: items.map(({ workout }) => workout), savedClassDates,
      });
      return { lease, items, saved, snapshot };
    });
    captures = capture;
    const candidate = await capture;
    if (!bridge) return;
    if (!candidate) return "pending";
    const { lease, items, saved, snapshot } = candidate;
    const included = new Set(Object.values(snapshot.catalog).map(w => `${w.id}:${w.revision}`));
    const advertised = items.filter(({ workout }) => included.has(`${workout.id}:${workout.revision}`));
    const pin = pins.catch(() => undefined).then(async () => {
      if (!current()) return;
      const prior = await storage.load<WatchCatalog>(owner, catalogKey) ?? {};
      const merged = pruneWatchCatalog(prior, snapshot.catalog, options.pendingResults ?? []);
      const next = options.pendingResults ? merged : { ...prior, ...merged };
      if (current() && JSON.stringify(prior) !== JSON.stringify(next)) await storage.save(owner, catalogKey, next);
    });
    pins = pin;
    const send = pin.then(async () => {
      if (!current()) return "pending";
      // An oversized class cannot fit even in an otherwise empty context.
      for (const { item, workout } of items) {
        if (!snapshot.oversized.has(workout) || overlay.get(workout.id) !== item || item.status) continue;
        item.status = "too_large";
        try {
          await item.finish("watch-context-too-large");
          if (overlay.get(workout.id) === item) overlay.delete(workout.id);
        } catch { item.status = undefined; }
      }
      if (!current()) return "pending";
      const result = await bridge.setPlans(snapshot.json, owner, generation, lease.epoch, lease.sequence);
      if (!result.cached) return "pending";
      const status = result.transportAccepted ? "queued" : "cached";
      for (const { item, workout } of advertised) {
        if (!current() || overlay.get(workout.id) !== item || item.sequence > lease.sequence) continue;
        item.sequence = lease.sequence;
        const firstWrite = !item.status;
        item.status = status;
        if (firstWrite) await item.finish()?.catch(() => undefined);
      }
      observeLibrary(authoritative);
      return status;
    });
    for (const { item } of advertised) item.attempt = send;
    if (!saved) return send;
    await send.catch(() => undefined);
    // Follow later candidates that include this class while its cache status is unknown.
    let previous: Promise<unknown> = send;
    while (!saved.status && saved.attempt && saved.attempt !== previous) {
      previous = saved.attempt;
      await previous.catch(() => undefined);
    }
    return saved.status ?? "pending";
  }
  return { observeLibrary, publish };
}

export async function waitForWatchSave(publish: Promise<WatchSaveStatus | undefined>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      publish.catch((): WatchSaveStatus => "pending"),
      new Promise<WatchSaveStatus>(resolve => { timer = setTimeout(() => resolve("pending"), 2000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
