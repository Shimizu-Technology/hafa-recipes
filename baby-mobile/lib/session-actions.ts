import type { BabyRecord, EndSet, RecordData, SessionAction } from "./models";
import { instant } from "./feed-reducer";

/**
 * Mirror of `reduce_session` in the API's sessions.py. Each tap and stop has its own identity and needs no revision,
 * so two phones add up rather than conflict, and a retry changes nothing. It depends only on the set of actions.
 * An end set by hand (`end_set`) stands over every stop.
 */
export function reduceSession(actions: readonly SessionAction[] = [], endSet?: EndSet) {
  const undone = new Set(actions.flatMap((action) => (action.action === "undo" && action.target ? [action.target] : []))),
    live = actions.filter((action) => action.action !== "undo" && !undone.has(action.id)),
    time = (a: SessionAction, b: SessionAction) => instant(a.at) - instant(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    taps = live.filter((action) => action.action === "tap").sort(time),
    stops = live.filter((action) => action.action === "finish").sort(time);
  return { taps, count: taps.length, end_at: endSet?.at ?? stops[0]?.at };
}
/** As many replaced set ends as the API keeps (`END_SET_EARLIER`). */
const keptEarlier = 20;
/** Whether this set end, or one it replaced, is already in (`end_set_knows` in sessions.py). */
export const endSetKnows = (data: Pick<RecordData, "end_set">, id: string) => data.end_set?.id === id || !!data.end_set?.earlier?.some((one) => one.id === id);


/** A record with one more action, as the API will store it. Applying the same action twice changes nothing. */
export function withSessionAction(record: BabyRecord, action: SessionAction): BabyRecord {
  const known = record.data.session_actions ?? [];
  if (known.some((item) => item.id === action.id) || endSetKnows(record.data, action.id)) return record;
  // A new end replaces the one before it whole. Whether it was chosen from the newest end is the API's to say.
  const previous = record.data.end_set,
    end_set: EndSet | undefined = action.action !== "set_end" ? previous
      : { id: action.id, at: action.at, base: action.base ?? null,
        ...(previous ? { earlier: [...(previous.earlier ?? []), { id: previous.id, at: previous.at, base: previous.base ?? null }].slice(-keptEarlier) } : {}) },
    session_actions = action.action === "set_end" ? known : [...known, action],
    { count, end_at } = reduceSession(session_actions, end_set);
  // A phone whose clock runs behind can stop a session before the start another phone gave it.
  const end = end_at && instant(end_at) < instant(record.occurred_at) ? record.occurred_at : end_at;
  const data: RecordData = { ...record.data, session_actions, ...(end_set ? { end_set } : {}), end_at: end, ...(record.kind === "kick_session" ? { count } : {}) };
  return { ...record, data };
}
