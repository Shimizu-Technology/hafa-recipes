import type { BabyRecord, EditorDraft, LocalFile } from "./models";

/** Opening an empty composer does not create an unfinished task. A restored
 * draft, existing record or deliberately changed care form remains recoverable. */
export function keepDraft(draft: EditorDraft, changed = false) {
  return !!(draft.existing || draft.title.trim() || draft.body.trim() || draft.files.length ||
    draft.data.url?.trim() || draft.data.attachment_ids?.length || draft.data.record_ids?.length ||
    draft.data.items?.length || (changed && ["feeding", "sleep", "diaper"].includes(draft.kind)));
}

/** The same value however its keys were ordered or left out, for telling a draft from what's saved. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)]));
}

/**
 * Whether Discard has anything to throw away. A new entry has what keepDraft keeps. A saved entry has a draft that isn't
 * what's saved: a value, a note, the baby, the time, a sharing choice, or a photo staged or taken off here that isn't
 * what the entry carries (`kept`, its files still on their way). One that can't be found to compare is offered Discard.
 */
export function discardable(draft: EditorDraft, saved: BabyRecord | undefined, kept: readonly Pick<LocalFile, "id">[] = [], changed = false) {
  if (!draft.existing) return keepDraft(draft, changed);
  if (!saved) return true;
  return draft.title !== saved.title || draft.body !== saved.body || draft.occurred_at !== saved.occurred_at ||
    (draft.child_id ?? null) !== (saved.child_id ?? null) || draft.shared !== undefined || !same(draft.data, saved.data) ||
    draft.files.length !== kept.length || draft.files.some((file) => !kept.some((one) => one.id === file.id));
}
