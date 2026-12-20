import type { BabyRecord, EditorDraft, LocalFile } from "./models";

/** Opening an empty composer does not create an unfinished task. A restored
 * draft, existing record or deliberately changed care form remains recoverable. */
export function keepDraft(draft: EditorDraft, changed = false) {
  return !!(draft.existing || draft.title.trim() || draft.body.trim() || draft.files.length ||
    draft.data.url?.trim() || draft.data.attachment_ids?.length || draft.data.record_ids?.length ||
    draft.data.items?.length || (changed && ["feeding", "sleep", "diaper", "spit_up"].includes(draft.kind)));
}

/** The same value however its keys were ordered or left out, for telling a draft from what's saved. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)]));
}

type DraftFile = Pick<LocalFile, "id" | "uploaded_id">;

/** Compare the same ordered album before and after an upload is acknowledged. */
function comparable({ kind, data }: Pick<BabyRecord, "kind" | "data">, files: readonly DraftFile[], uploads: Record<string, string>, partial: boolean) {
  const ids = new Set(data.attachment_ids ?? []);
  for (const file of files) ids.add(file.uploaded_id ?? uploads[file.id] ?? `local:${file.id}`);
  const result = { ...data, attachment_ids: [...ids] };
  // The server drops the widget origin on every app edit. It is never a user edit.
  if (kind === "diaper") delete result.source;
  if ((kind === "journal" || kind === "milestone") && result.caregivers === false) delete result.caregivers;
  if (kind === "journal" && result.concern === false) delete result.concern;
  // The source cache drops these two read-only fields. Never compare a truncated cache with a full draft.
  if (partial) {
    delete result.source_text;
    delete result.evidence;
  }
  // Optional fields cleared by the editor come back omitted or null from the API.
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value != null && value !== ""));
}

/** A missing original still allows draft recovery. Only compare editable values, never sync metadata. */
export function discardable(draft: EditorDraft, saved: BabyRecord | undefined, kept: readonly DraftFile[] = [],
  uploads: Record<string, string> = {}) {
  if (!draft.existing) return keepDraft(draft);
  if (!saved || draft.feed_timing) return true;
  const partial = saved.kind === "source" && !!saved.cache_partial;
  return draft.title !== saved.title || draft.body !== saved.body || (draft.occurred_at !== saved.occurred_at &&
    Date.parse(draft.occurred_at) !== Date.parse(saved.occurred_at)) ||
    (draft.child_id ?? null) !== (saved.child_id ?? null) || draft.shared !== undefined ||
    !same(comparable(draft, draft.files, uploads, partial), comparable(saved, kept, uploads, partial));
}
