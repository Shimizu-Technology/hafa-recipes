import type { BabyRecord, DeviceState } from "./models";
import { addMutation, inheritedFiles, pendingRecords } from "./outbox";

/** Re-read the list inside the serialized write on both checklist screens. */
export function toggleChecklistItem(state: DeviceState, record: BabyRecord, id: string, changeId: string) {
  // A family move may have replaced this row with a private recovery
  // copy while the tap waited. Never recreate the old id.
  const current = pendingRecords(state).find(row => row.id === record.id && row.kind === "routine");
  if (!current || !state.bootstrap || current.space_id !== record.space_id || current.child_id !== record.child_id ||
      current.generation !== record.generation || !current.data.items?.some(item => item.id === id))
    throw Error("This list changed. Check Sync & recovery or reopen the list and try again.");
  const items = current.data.items.map(item => item.id === id ? { ...item, done: !item.done } : item);
  const next = addMutation(state, { id: changeId, generation: state.bootstrap.generation, type: "save",
    record: { ...current, data: { ...current.data, items } }, files: inheritedFiles(state, record.id) });
  if (!next.outbox.some(change => change.id === changeId)) throw Error("This list is no longer available.");
  return next;
}
