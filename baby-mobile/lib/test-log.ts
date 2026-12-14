import { canChangeBaby, generationOf, spacesLive } from "./spaces";
import type { Bootstrap, EditorDraft } from "./models";
import { doctorVisit, quickEvent } from "./events";

/**
 * Add → Test: a test or checkup that's already happened, logged as the same doctor's appointment a visit is, so it shows in
 * Calendar and on the visit's page. Its draft is kept per baby, apart from Add → Visit's and from any booking.
 */
export const testSlot = (child: string) => `new:test:${child}`;
export const isTestSlot = (slot: string) => slot.startsWith("new:test:");
/** The baby a test's slot was kept for. */
export const testSlotChild = (slot: string) => (isTestSlot(slot) ? slot.slice("new:test:".length) || undefined : undefined);

/** A test follows the child's calendar, even when new personal notes default to Just me. */
export function testTarget(boot: Bootstrap | undefined, slot: string) {
  const child = boot?.children.find(one => one.id === testSlotChild(slot));
  if (!boot || !child || !canChangeBaby(boot, child) || boot.active === false) return;
  const space_id = spacesLive(boot) ? child.space_id : undefined;
  if (spacesLive(boot) && !space_id) return;
  return { child_id: child.id, space_id, generation: generationOf(boot, space_id),
    shared: space_id ? space_id !== boot.personal_space_id : undefined };
}

export function matchesTest(d: EditorDraft, target: ReturnType<typeof testTarget>) {
  return !!target && !d.existing && !d.event_edit && d.kind === "event" && d.data.category === "appointment" &&
    d.data.completed_test && !d.data.recurrence && !d.data.reminder_minutes?.length && !d.data.for_member &&
    d.child_id === target.child_id && d.space_id === target.space_id && (d.shared === target.shared || (d.shared === undefined && target.shared === false)) && d.generation === target.generation;
}

/** A new one: a timed appointment for this baby, now, on the minute, with no name, no reminder and nothing decided for her. */
export function testDraft(draft: EditorDraft, child: string, now = new Date()): EditorDraft {
  const visit = { ...draft, ...quickEvent(draft, doctorVisit) }, at = new Date(now);
  at.setSeconds(0, 0);
  return { ...visit, title: "", child_id: child, occurred_at: at.toISOString(), data: { ...visit.data, completed_test: true, recurrence: null, reminder_minutes: [] } };
}

/** What she's typed beyond a name still keeps the draft: a doctor, the results, what's next. */
export const testWords = (draft: EditorDraft) =>
  !!(draft.data.clinician_age?.trim() || draft.data.attendees?.length || (draft.data.result_status && draft.data.result_status !== "unknown") || draft.data.doctor?.trim() || draft.data.results?.trim() || draft.data.follow_up?.trim() || draft.data.location?.trim() || draft.body.trim());

/** Done means it's happened: today a minute ahead is fine, anything later isn't. */
export const testTimeProblem = (draft: EditorDraft, now = Date.now()) =>
  new Date(draft.occurred_at).getTime() > now + 60_000 ? "A test you’re logging has already happened. Choose a time that’s passed, or book it as a visit." : "";
