import type { createWorkoutsApi } from "./api";
import { draftKey, type drafts } from "./drafts";
import type { Workout } from "./models";
import type { WatchSaveStatus } from "./watch-publisher";

type DraftStore = ReturnType<typeof drafts>;
type Rejection = "http-404" | "http-409" | "http-410" | "http-422" | "cancelled" | "dismissed" | "watch-context-too-large";
export interface ClassSave {
  owner: string;
  generation: number;
  id: string;
  body: string;
  accepted?: Workout;
  notDispatched?: true;
  rejected?: boolean;
  reason?: Rejection;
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
type AcceptedSave = ClassSave & { accepted: Workout };
type Handoff = (entry: AcceptedSave, signal: AbortSignal) => Promise<WatchSaveStatus | undefined>;
type Background = (controller: AbortController) => Promise<() => void>;
type Completion = { body: string; workout: Workout; watch: Promise<WatchSaveStatus | undefined> };

const kind = (generation: number, id: string) => `class-save:${generation}:${id}`;
const inFlight = new Map<string, { completion: Promise<Completion>; controller: AbortController }>();

export function retireClassSave(scope: ClassSaveScope, entry: ClassSave, reason?: "watch-context-too-large") {
  if (!scope.current()) return;
  const key = kind(scope.generation, entry.id);
  return reason
    ? scope.drafts.save(scope.owner, key, { ...entry, rejected: true, reason })
    : scope.drafts.remove(scope.owner, key);
}

export async function dismissClassSave(scope: Pick<ClassSaveScope, "owner" | "generation" | "drafts" | "current">, id: string, dismiss: boolean) {
  const slot = kind(scope.generation, id);
  inFlight.get(draftKey(scope.owner, slot))?.controller.abort();
  const entry = await scope.drafts.load<ClassSave>(scope.owner, slot);
  if (entry && scope.current())
    await scope.drafts.save(scope.owner, slot, { ...entry, rejected: true, reason: dismiss ? "dismissed" : "cancelled" });
}

export function saveClass(
  scope: ClassSaveScope, id: string, body?: string, background?: Background, handoff?: Handoff,
): Promise<Completion> {
  const { owner, generation, drafts } = scope;
  const slot = kind(generation, id), key = draftKey(owner, slot);
  const pending = inFlight.get(key);
  // Both recovery and the Save button use the same covered operation and handoff result.
  if (pending) return pending.completion;

  const controller = new AbortController();
  let end: (() => void) | undefined;
  let expire!: () => void;
  const expiry = new Promise<"pending">(resolve => { expire = () => resolve("pending"); });
  controller.signal.addEventListener("abort", expire, { once: true });
  const check = () => {
    if (controller.signal.aborted || !scope.current()) throw Error("Class Save was interrupted. Your request is kept for recovery.");
  };
  const finish = () => {
    controller.signal.removeEventListener("abort", expire);
    end?.();
    inFlight.delete(key);
  };
  const completion = (async () => {
    check();
    let entry = await drafts.load<ClassSave>(owner, slot);
    check();
    if (entry && (entry.owner !== owner || entry.generation !== generation || entry.id !== id))
      throw Error("This class Save belongs to another training setup.");
    const alreadyAccepted = entry?.reason === "watch-context-too-large" && entry.accepted && body !== undefined;
    const changed = body !== undefined && entry?.body !== body;
    const corrected = entry?.rejected && (!entry.reason || entry.reason === "http-422") && changed;
    if (entry?.rejected && !corrected && !alreadyAccepted) throw Error("This class Save cannot be retried. Review the import or start a new one.");
    if (!entry || corrected || (entry.notDispatched && !entry.accepted && changed)) {
      if (body === undefined) throw Error("Class Save is no longer pending.");
      entry = { owner, generation, id, body, notDispatched: true };
      await drafts.save(owner, slot, entry);
    }
    check();
    if (!scope.foreground()) throw Error("Open Håfa Workouts to continue saving your class.");
    end = await background?.(controller);
    check();
    let accepted = entry.accepted;
    if (!accepted) {
      const request = entry;
      try {
        accepted = await scope.accept(id, request.body, generation, controller.signal, scope.foreground,
          request.notDispatched ? async () => {
            check();
            // Once transport may see these bytes, recovery must reuse them after an interruption.
            entry = { ...request, notDispatched: undefined };
            await drafts.save(owner, slot, entry);
            check();
          } : undefined);
      } catch (error) {
        const { status, local } = error as { status?: number; local?: boolean };
        if (!local && (status === 404 || status === 409 || status === 410 || status === 422) &&
          !controller.signal.aborted && scope.current())
          await drafts.save(owner, slot, { ...entry, rejected: true, reason: `http-${status}` satisfies Rejection });
        throw error;
      }
      check();
      entry = { ...entry, notDispatched: undefined, accepted };
      await drafts.save(owner, slot, entry);
    }
    let handoffResult: ReturnType<Handoff> | WatchSaveStatus | undefined;
    if (alreadyAccepted) handoffResult = "too_large";
    else if (handoff) {
      if (controller.signal.aborted) handoffResult = expiry;
      else if (scope.current()) handoffResult = handoff({ ...entry, accepted }, controller.signal);
    }
    // The UI wait is separate. Retain the assertion through handoff or its expiry.
    const watch = Promise.race([Promise.resolve(handoffResult), expiry]).finally(finish);
    void watch.catch(() => undefined);
    return { body: entry.body, workout: accepted, watch };
  })();
  inFlight.set(key, { completion, controller });
  void completion.catch(finish);
  return completion;
}

export async function recoverClassSaves(scope: ClassSaveScope, handoff?: Handoff, background?: Background) {
  if (!scope.current() || !scope.foreground()) return;
  const prefix = draftKey(scope.owner, kind(scope.generation, ""));
  for (const key of await scope.storage.getAllKeys()) {
    if (!scope.current() || !scope.foreground()) return;
    if (!key.startsWith(prefix)) continue;
    try {
      const id = decodeURIComponent(key.slice(prefix.length));
      const { watch } = await saveClass(scope, id, undefined, background, handoff);
      await watch;
    } catch { /* Keep unresolved requests scoped to this owner and generation. */ }
  }
}
