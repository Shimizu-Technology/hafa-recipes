import type { createWorkoutsApi } from "./api";
import { draftKey, type drafts } from "./drafts";
import type { Workout } from "./models";

type DraftStore = ReturnType<typeof drafts>;
export interface ClassSave {
  owner: string;
  generation: number;
  id: string;
  body: string;
  accepted?: Workout;
  rejected?: boolean;
}
export interface ClassSaveScope {
  owner: string;
  generation: number;
  drafts: DraftStore;
  storage: { getAllKeys(): Promise<readonly string[]> };
  current(): boolean;
  foreground(): boolean;
  accept: ReturnType<typeof createWorkoutsApi>["acceptImportBody"];
}
type Handoff = (entry: ClassSave, signal: AbortSignal) => void | Promise<void>;
type Background = (controller: AbortController) => Promise<() => void>;

const kind = (generation: number, id: string) => `class-save:${generation}:${id}`;
const inFlight = new Map<string, Promise<Workout>>();

export function retireClassSave(scope: ClassSaveScope, entry: ClassSave) {
  if (scope.current()) return scope.drafts.remove(scope.owner, kind(scope.generation, entry.id));
}

export function saveClass(
  scope: ClassSaveScope, id: string, body?: string, background?: Background, handoff?: Handoff,
): Promise<Workout> {
  const { owner, generation, drafts } = scope;
  const slot = kind(generation, id), key = draftKey(owner, slot);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const work = (async () => {
    const controller = new AbortController();
    const check = () => {
      if (controller.signal.aborted || !scope.current()) throw Error("Class Save was interrupted. Your request is kept for recovery.");
    };
    check();
    let entry = await drafts.load<ClassSave>(owner, slot);
    check();
    if (entry && (entry.owner !== owner || entry.generation !== generation || entry.id !== id))
      throw Error("This class Save belongs to another training setup.");
    if (!entry || (entry.rejected && body !== undefined && entry.body !== body)) {
      if (body === undefined) throw Error("Class Save is no longer pending.");
      entry = { owner, generation, id, body };
      await drafts.save(owner, slot, entry);
    }
    check();
    if (!scope.foreground()) throw Error("Open Håfa Workouts to continue saving your class.");
    const end = await background?.(controller);
    try {
      check();
      let accepted: Workout;
      try {
        accepted = await scope.accept(id, entry.body, generation, controller.signal, scope.foreground);
      } catch (error) {
        // A validation rejection permits an explicit corrected Save. An ambiguous failure
        // keeps the original bytes, since the first request may already have committed.
        if ((error as { status?: number }).status === 422 && scope.current() && !entry.accepted)
          await drafts.save(owner, slot, { ...entry, rejected: true });
        throw error;
      }
      check();
      entry = { ...entry, accepted, rejected: false };
      await drafts.save(owner, slot, entry);
      if (!controller.signal.aborted && scope.current()) await handoff?.(entry, controller.signal);
      return accepted;
    } finally {
      end?.();
    }
  })();
  inFlight.set(key, work);
  void work.finally(() => inFlight.delete(key)).catch(() => undefined);
  return work;
}

export async function recoverClassSaves(scope: ClassSaveScope, handoff?: Handoff) {
  if (!scope.current() || !scope.foreground()) return;
  const prefix = draftKey(scope.owner, kind(scope.generation, ""));
  for (const key of await scope.storage.getAllKeys()) {
    if (!scope.current() || !scope.foreground()) return;
    if (!key.startsWith(prefix)) continue;
    try {
      const id = decodeURIComponent(key.slice(prefix.length));
      if ((await scope.drafts.load<ClassSave>(scope.owner, kind(scope.generation, id)))?.rejected) continue;
      await saveClass(scope, id, undefined, undefined, handoff);
    } catch { /* Keep unresolved requests scoped to this owner and generation. */ }
  }
}
