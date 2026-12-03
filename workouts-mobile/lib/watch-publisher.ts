import type { drafts } from "./drafts";
import type { Workout } from "./models";
import type { WatchBridge } from "./watch-native";
import { planContext, pruneWatchCatalog, type WatchCatalog } from "./watch-sync";

export type WatchSaveStatus = "pending" | "cached" | "queued";
type Pending = { workout: Workout; finish(): Promise<void> | undefined; durable: boolean };

export function createWatchPublisher(owner: string, generation: number, storage: ReturnType<typeof drafts>) {
  const overlay = new Map<string, Pending>();
  let authoritative: Workout[] = [];
  let captures: Promise<unknown> = Promise.resolve();
  let pins: Promise<unknown> = Promise.resolve();
  const catalogKey = `watch-catalog:${generation}`;

  function observeLibrary(workouts: Workout[]) {
    authoritative = workouts;
    for (const [id, item] of overlay) {
      if (item.durable && workouts.some(w => w.id === id && w.revision >= item.workout.revision)) overlay.delete(id);
    }
  }

  async function publish(options: {
    current(): boolean;
    bridge: Pick<WatchBridge, "reservePlans" | "setPlans"> | null;
    read(): Parameters<typeof planContext>[0];
    upsert?(workout: Workout): void;
    accepted?: Omit<Pending, "durable">;
    pendingResults?: string[];
  }): Promise<WatchSaveStatus> {
    const { bridge, current, accepted } = options;
    // Do not let a later reservation read the cache while an earlier Save is
    // still waiting to install its overlay. Pinning and transport can overlap.
    const capture = captures.catch(() => undefined).then(async () => {
      if (!current()) return null;
      const lease = await bridge?.reservePlans?.(owner, generation).catch(() => null);
      if (!current()) return null;
      if (accepted) {
        const saved = accepted.workout;
        const known = [overlay.get(saved.id)?.workout, authoritative.find(w => w.id === saved.id)]
          .reduce<Workout>((newest, w) => w && w.revision >= newest.revision ? w : newest, saved);
        overlay.delete(saved.id);
        overlay.set(saved.id, { ...accepted, workout: known, durable: false });
        options.upsert?.(known);
      }
      if (!bridge || !lease) return null;
      const inputs = options.read();
      const captured = [...overlay.values()].reverse();
      const priority = captured.map(({ workout }) => {
        const fresh = inputs.library.find(w => w.id === workout.id && w.revision > workout.revision);
        const fetched = authoritative.find(w => w.id === workout.id && w.revision > (fresh ?? workout).revision);
        return fetched ?? fresh ?? workout;
      });
      return { lease, captured, priority, snapshot: planContext({ ...inputs, priority }) };
    });
    captures = capture;
    const candidate = await capture;
    if (!candidate || !bridge) return "pending";
    const { lease, captured, priority, snapshot } = candidate;
    // Serialize the read/merge/write. Keys include the source revision, so a delayed
    // candidate can add a historical pin but cannot change another revision's snapshot.
    const pin = pins.catch(() => undefined).then(async () => {
      if (!current()) return;
      const prior = await storage.load<WatchCatalog>(owner, catalogKey) ?? {};
      const merged = pruneWatchCatalog(prior, snapshot.catalog, options.pendingResults ?? []);
      const next = options.pendingResults ? merged : { ...prior, ...merged };
      if (current() && JSON.stringify(prior) !== JSON.stringify(next)) await storage.save(owner, catalogKey, next);
    });
    pins = pin;
    await pin;
    if (!current()) return "pending";
    const result = await bridge.setPlans(snapshot.json, owner, generation, lease.epoch, lease.sequence);
    if (!result.cached) return "pending";

    const included = new Set(Object.values(snapshot.catalog).map(w => `${w.id}:${w.revision}`));
    for (const [index, item] of captured.entries()) {
      const w = priority[index];
      if (!included.has(`${w.id}:${w.revision}`) || overlay.get(w.id) !== item || !current()) continue;
      // The native cache retries the latest committed context on activation. Until it
      // accepts transport, keep the journal too, so another pass still prioritizes it.
      if (result.transportAccepted && !item.durable) {
        item.durable = true;
        await item.finish()?.catch(() => undefined);
      }
    }
    observeLibrary(authoritative);
    if (accepted && !priority.some(w => w.id === accepted.workout.id && included.has(`${w.id}:${w.revision}`))) return "pending";
    return result.transportAccepted ? "queued" : "cached";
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
