import { removedFrom } from "./changes";
import { holdsSpace } from "./family-access";
import { isWaterStep } from "./hospital-visit";
import { askingAgain, queuedChain, reviewStop, undoable, waitingForEarlier } from "./outbox";
import { same } from "./same";
import { familySpaces } from "./spaces";
import type { DeviceState, Mutation, RecordWrite } from "./models";

/**
 * Build 85 family Birth day creates that start author-only (#1114, Dec 14 decision), found in the outbox as that build
 * left them, for the reconciliation that follows. Pure: nothing here sends, edits, reorders or discards. Each chain is
 * the exact queued objects in their order, so ids, payloads, family target, revisions and Undo stay as they were.
 */
export type LegacyPrivateStep = "check" | "water" | "labor" | "other" | "sent_home" | "left_home" | "checked_in" | "admitted";
/** Why a chain waits for review rather than a retry. */
export type LegacyChainHold =
  | "personal_reset" | "family_lost" | "stale_generation" | "not_parent" | "child_lost" | "left_family" | "erased" | "gone"
  | "conflict" | "files" | "linked" | "review" | "kept_on_phone" | "error" | "ambiguous" | "shared_addition";
export interface LegacyBirthChain {
  record_id: string;
  step: LegacyPrivateStep;
  /** The family and generation the create was queued for, and its baby: never retargeted here. */
  space_id: string;
  generation: number;
  child_id: string | null;
  /** The queued create, then every change queued after it on the same entry, as the same objects. */
  mutations: readonly Mutation[];
  /** It ends with a delete, which the API keeps as a tombstone so a late retry can't bring it back. */
  deleted: boolean;
  /** A save the API refused: it goes again only when she taps Retry. */
  needs_retry: boolean;
  /**
   * `hold`: review before anything goes. `undo`: still inside its Undo window, so it's left alone. `capability`: safe,
   * waiting for a fresh private write grant. `retry`: wait for explicit Retry. `ready`: eligible for reconciliation.
   */
  status: "hold" | "undo" | "capability" | "retry" | "ready";
  holds: LegacyChainHold[];
}
export interface LegacyChainOptions {
  /** Whether this phone holds a fresh private write grant for this family at this generation (`api.ts`, `canWriteLabor`). */
  canWrite?: (fence: { space_id: string; generation: number }) => boolean;
  /** Personal generation from the original queue context. Never substitute a fresh bootstrap. Unknown means hold. */
  personalGeneration?: number;
  now?: number;
}

const logistics: Record<string, string> = { left_home: "Left for the hospital", checked_in: "Checked in", admitted: "Staying (admitted)" };
const privateSteps = new Set(["check", "labor", "other", "sent_home"]);
// The only details a shared logistics step can carry beside its label and time (`labor_build85_normalize.py`, `BARE_DEFAULTS`).
const bareDefaults: Record<string, unknown> = { attachment_ids: [], provenance: "caregiver_observation", just_me: false };
/**
 * What a refused private create left on a Build 85 phone: any 5xx (`api.ts`), including the API's recoverable
 * `capability_required` and `storage_unavailable` answers, and this build's own stop when the write grant changes mid-send.
 */
export const legacyRetryErrors: ReadonlySet<string> = new Set([
  "Håfa Baby could not save this change. It is safe on this phone. Retry later.",
  "Birth day access changed. Retry this save after syncing.",
]);

/** The private-default step a create is, as the API decides it (`build85_private_step`), or null for a shared or other row. */
export function legacyPrivateStep(record: Pick<RecordWrite, "kind" | "title" | "body" | "data">): LegacyPrivateStep | null {
  const step = record.data.birth_step;
  if (record.kind !== "journal" || !step) return null;
  if (isWaterStep(record)) return "water";
  if (step in logistics) {
    const details = Object.entries(record.data).filter(([key, value]) => key !== "birth_step" && value != null);
    const bare = record.title === logistics[step] && !record.body.trim() && details.every(([key, value]) => same(value, bareDefaults[key]));
    return bare ? null : step;
  }
  return privateSteps.has(step) ? step : null;
}

/** Every retained or offline Build 85 private-default family create in the outbox, with the chain queued after it. */
export function legacyBirthChains(state: Pick<DeviceState, "outbox" | "bootstrap" | "records" | "removed">, options: LegacyChainOptions = {}): LegacyBirthChain[] {
  const { bootstrap } = state, now = options.now ?? Date.now(), chains: LegacyBirthChain[] = [];
  state.outbox.forEach((create) => {
    if (create.type !== "save" || create.record.revision || create.draft_only) return;
    const id = create.record.id, space = create.space_id ?? create.record.space_id;
    // Only the first change to an entry can be its create, and only for one the API hasn't shown this phone.
    if (waitingForEarlier(state.outbox, create)) return;
    if (state.records.some((row) => row.id === id && row.revision > 0)) return;
    if (!space || space === bootstrap?.personal_space_id) return;
    const created = legacyPrivateStep(create.record), mutations = queuedChain(state.outbox, create),
      later = mutations.slice(1);
    // Plain shared logistics stays as it is. Private details added after it are a shared step's addition, not a create.
    if (!created) {
      if (create.record.kind === "journal" && create.record.data.birth_step &&
          (create.files.length || later.some((m) => m.type === "save" && (m.files.length || legacyPrivateStep(m.record)))))
        chains.push(chainOf(create, mutations, create.record.data.birth_step as LegacyPrivateStep, ["shared_addition"]));
      return;
    }
    chains.push(chainOf(create, mutations, created, holdsFor(state, create, mutations, options)));
  });
  return chains.map((chain) => {
    if (chain.status === "hold") return chain;
    if (chain.mutations.some((m) => undoable(m, now))) return { ...chain, status: "undo" };
    if (!options.canWrite?.({ space_id: chain.space_id, generation: chain.generation })) return chain;
    return { ...chain, status: chain.needs_retry ? "retry" : "ready" };
  });
}

function chainOf(create: Extract<Mutation, { type: "save" }>, mutations: Mutation[], step: LegacyPrivateStep, holds: LegacyChainHold[]): LegacyBirthChain {
  return {
    record_id: create.record.id, step, space_id: (create.space_id ?? create.record.space_id)!, generation: create.generation,
    child_id: create.record.child_id, mutations, deleted: mutations.at(-1)?.type === "delete",
    needs_retry: mutations.some((m) => "error" in m && !!m.error), status: holds.length ? "hold" : "capability", holds,
  };
}

function holdsFor(state: Pick<DeviceState, "bootstrap" | "removed">, create: Extract<Mutation, { type: "save" }>, mutations: Mutation[],
  options: LegacyChainOptions): LegacyChainHold[] {
  const { bootstrap } = state, space = (create.space_id ?? create.record.space_id)!, holds = new Set<LegacyChainHold>(),
    family = familySpaces(bootstrap).find((one) => one.id === space);
  if (!bootstrap?.personal_space_id || bootstrap.active !== true ||
      options.personalGeneration === undefined || bootstrap.generation !== options.personalGeneration) holds.add("personal_reset");
  if (!family) holds.add("family_lost");
  else if (!holdsSpace(bootstrap, space, create.generation)) holds.add("stale_generation");
  else if (family.role !== "parent") holds.add("not_parent");
  if (family && !bootstrap?.children.some((child) => child.id === create.record.child_id && child.space_id === space)) holds.add("child_lost");
  if (create.record.child_id && removedFrom(state, space, create.record.child_id)) holds.add("child_lost");
  if (removedFrom(state, space, create.record.id) || state.removed?.includes(create.record.id)) holds.add("erased");
  // A 410 can remove the create while its revision-zero edits still name it in their base.
  // An open Journal draft can lose that base too. Its pending row still carries display
  // timestamps, unlike the original stepWrite payload.
  if (!create.base || create.base.after.length || "created_at" in create.record || "updated_at" in create.record ||
      create.record.revision !== undefined || create.record.generation !== undefined) holds.add("ambiguous");
  const predecessors: string[] = [];
  for (const m of mutations) {
    if (m.type !== "save" && m.type !== "delete") { holds.add("ambiguous"); continue; }
    if (m.left_space) holds.add("left_family");
    if (m.localOnly) holds.add("kept_on_phone");
    if (m.conflict || askingAgain(m)) holds.add("conflict");
    else if (reviewStop(m.error)) holds.add("review");
    else if (m.error && !legacyRetryErrors.has(m.error)) holds.add("error");
    // Each later change was queued on this phone against the same family, generation and unsent row.
    if ((m.record.space_id && m.record.space_id !== space) ||
        (m.record.generation !== undefined && m.record.generation !== create.generation) ||
        (m.space_id ?? m.record.space_id) !== space || m.generation !== create.generation || m.record.id !== create.record.id ||
        (m !== create && m.record.revision)) holds.add("ambiguous");
    if (m.type === "save" && !same(m.base?.after, predecessors)) holds.add("ambiguous");
    predecessors.push(m.id);
    if (m.type === "delete") continue;
    if (m.gone) holds.add("gone");
    // The API keeps files on the phone until the private upload path exists.
    if (m.files.length || m.record.data.attachment_ids?.length) holds.add("files");
    if (m.record.data.event_id || m.record.data.own_event_id) holds.add("linked");
    // A later save can't change which baby or kind of step this is. Taking details back off a step is still its edit.
    if (m.record.kind !== "journal" || m.record.child_id !== create.record.child_id || m.record.data.birth_step !== create.record.data.birth_step ||
        isWaterStep(m.record) !== isWaterStep(create.record))
      holds.add("ambiguous");
  }
  return [...holds];
}
