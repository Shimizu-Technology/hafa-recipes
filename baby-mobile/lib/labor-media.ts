import type { BabyRecord, DeviceState, Mutation, RecordWrite } from "./models";

/** Existing labor keys on journal entries whose media stays out of Photos & papers, Today and caregiver views (#1111). */
export const laborJournalKeys = ["birth_step", "check", "water", "sent_home"] as const;

/** Aligned with Ask #1128 (3059ca565): any non-null, non-empty-string value counts as labor (including false, 0, whitespace, {}). */
const hasLaborValue = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

/** Whether a record or draft is a labor/birth-day journal entry (non-null, non-empty-string labor key). */
export function isLaborRecord(
  row: Pick<BabyRecord, "kind" | "data"> | Pick<RecordWrite, "kind" | "data"> | null | undefined,
): boolean {
  if (!row || row.kind !== "journal" || !row.data) return false;
  const data = row.data as Record<string, unknown>;
  return laborJournalKeys.some((key) => hasLaborValue(data[key]));
}

/**
 * Every attachment id (and queued local upload id) linked to any labor journal entry in `rows` or `outbox`.
 * Used across Photos & papers, Today suggestions/chooser and the Today strip so mixed caches and linked media never leak.
 */
export function laborAttachmentIds(
  rows: readonly Pick<BabyRecord, "kind" | "data">[],
  outbox: readonly Mutation[] = [],
): Set<string> {
  const hidden = new Set<string>();
  for (const row of rows) {
    if (!isLaborRecord(row)) continue;
    for (const id of row.data.attachment_ids ?? []) hidden.add(id);
  }
  for (const m of outbox) {
    if (m.type !== "save" || !isLaborRecord(m.record)) continue;
    for (const id of m.record.data.attachment_ids ?? []) hidden.add(id);
    for (const file of m.files ?? []) {
      hidden.add(file.id);
      if (file.uploaded_id) hidden.add(file.uploaded_id);
    }
  }
  return hidden;
}

/** Whether `recordId` is a labor journal entry in this phone's records or queued saves. */
export function isLaborRecordId(
  state: Pick<DeviceState, "records" | "outbox">,
  recordId: string | undefined,
): boolean {
  if (!recordId) return false;
  for (const m of state.outbox) {
    if (m.type === "save" && m.record.id === recordId && isLaborRecord(m.record)) return true;
  }
  const row = state.records.find((one) => one.id === recordId);
  return isLaborRecord(row);
}
