import type { Mutation } from "./models";

export function mutationRecordId(change: Mutation) {
  if (change.type === "child_birth" || change.type === "child_tracking") return change.child_id;
  if (change.type === "reminder_prefs") return change.id;
  if (change.type === "event_split") return change.series.id;
  return change.type === "save" || change.type === "delete" ? change.record.id : change.record_id;
}
/** Every record a change touches. Only a split has two, and each waits on what's before it. */
export function mutationRecordIds(change: Mutation) {
  if (change.type === "event_split") return [change.series.id, change.event.id];
  const id = mutationRecordId(change);
  return id ? [id] : [];
}
export function queuedChain(outbox: Mutation[], change: Mutation) {
  const at = outbox.findIndex((m) => m.id === change.id), ids = new Set(mutationRecordIds(change));
  return at < 0 ? [] : outbox.slice(at).filter((m, index) => {
    const mine = mutationRecordIds(m);
    if (index && !mine.some((id) => ids.has(id))) return false;
    // A split takes both events along, so what follows on either goes with it.
    mine.forEach((id) => ids.add(id));
    return true;
  });
}
