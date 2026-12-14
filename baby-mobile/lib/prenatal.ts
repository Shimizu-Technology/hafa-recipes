import { recordDay } from "./tracker";
import type { Child, EditorDraft } from "./models";
import { statedExpecting } from "./expecting";
/** Calendar-day arithmetic, independent of DST and device timezone. */
export const pregnancyVisit = (day: string, birth?: string | null) => !birth || day < birth;
export function estimatedAge(day: string, due: string | null | undefined, birth?: string | null) {
  if (!due || !pregnancyVisit(day, birth)) return null;
  const days = 280 + Math.round((Date.parse(day + "T00:00:00Z") - Date.parse(due + "T00:00:00Z")) / 86400000);
  return Number.isFinite(days) && days >= 0 && days < 315 ? `${Math.floor(days / 7)} weeks ${days % 7} days` : null;
}
export function snapshotVisit(draft: EditorDraft, due: string | null | undefined, birth?: string | null): EditorDraft {
  if (draft.kind === "event" && !pregnancyVisit(recordDay(draft.occurred_at, draft.data.timezone), birth))
    return draft.data.due_date_snapshot ? { ...draft, data: { ...draft.data, due_date_snapshot: null } } : draft;
  return draft.kind === "event" && draft.data.category === "appointment" && due && !draft.data.due_date_snapshot
    ? { ...draft, data: { ...draft.data, due_date_snapshot: due } } : draft;
}

/** Kept after a category edit, with a fallback for visits saved before the marker. */
export function medicalVisit(data: EditorDraft["data"]) {
  return data.category === "appointment" || data.medical_visit === true || data.birth_record === true || [data.results, data.result_status, data.follow_up, data.from_visit, data.clinician_age, data.due_date_snapshot, data.provider_default_at].some((value) => value != null);
}

/**
 * Whether a visit gets the pregnancy's weeks ("Estimated from due date", "Clinic’s stated week"). A baby's visit does. A
 * parent's own visit does only when that parent is the one expecting, once the family has confirmed who that is, so the
 * other parent's "Me" visit never says 37 weeks. Until it's confirmed, or with no parent to tell apart, every visit has
 * them, so a wrong guess never takes them from her.
 */
export function visitHasWeeks(visit: Pick<EditorDraft, "child_id">, parent: string | null | undefined, pregnancy: Pick<Child, "details"> | undefined) {
  const expecting = statedExpecting(pregnancy);
  return !!visit.child_id || !parent || !expecting || expecting === parent;
}
/** Recover the pregnancy behind a babyless visit's due-date snapshot, including after birth. */
export function pregnancyForVisit(visit: Pick<EditorDraft, "child_id" | "data" | "existing">, children: Child[], space?: string): Child | undefined {
  const linked = children.find((child) => child.id === visit.child_id);
  if (linked) return linked;
  if (visit.child_id) return undefined;
  // A snapshot alone records a date, not a link to a child with that date.
  if (visit.existing && !visit.data.for_member && !visit.data.clinician_age) return undefined;
  const scoped = space ? children.filter((child) => child.space_id === space) : children;
  const samePregnancy = (matches: Child[]) => matches.length && matches.every((child) => child.birth_date === matches[0].birth_date) ? matches[0] : undefined;
  if (visit.data.due_date_snapshot) {
    const local = scoped.filter((child) => child.due_date === visit.data.due_date_snapshot);
    if (local.length) return samePregnancy(local);
    // Personal pasted visits may have borrowed the due date from a family pregnancy.
    const matched = children.filter((child) => child.due_date === visit.data.due_date_snapshot);
    if (matched.length) return samePregnancy(matched);
  }
  // A deleted profile leaves no child link. Keep the postpartum cutoff for
  // an older clinic note, but never infer a due date from a remaining sibling.
  if (visit.existing && !visit.data.for_member) {
    const only = scoped.length === 1 && scoped[0];
    return only && only.birth_date && !visit.data.due_date_snapshot && visit.data.clinician_age
      ? { ...only, due_date: null } : undefined;
  }
  // A baby born since keeps the due date it had, so the one still on the way is the pregnancy when there's only one.
  const pregnancies = scoped.filter((child) => child.due_date), expecting = pregnancies.filter((child) => !child.birth_date);
  return pregnancies.length === 1 ? pregnancies[0] : expecting.length === 1 ? expecting[0] : undefined;
}
