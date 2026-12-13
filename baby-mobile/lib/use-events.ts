import { useCallback, useMemo, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { ApiError } from "./api";
import { calendarReadOutdated, currentListRows, readAccessKey, readStillFits } from "./changes";
import { useBaby } from "./context";
import { eventsByDay, visibleEvents, withEventRows } from "./events";
import type { BabyRecord, EventOccurrence, RecordPage } from "./models";
import { newerBirthRevision, startCalendarRead } from "./record-read";
import { mutationRecordIds } from "./outbox";
import { addDays } from "./tracker";
import { useDeleted } from "./use-care-summary";

const pageLimit = 100, keptFor = 30_000;
// Reopening the screen offline must not turn an interrupted lookup into proof of absence.
const interrupted = new WeakMap<object, { active: Map<object, string>; failed: Map<string, object> }>();
const lastKept = new WeakMap<object, number>();

/** Every page of a listing. A row that a new one shifts onto the next page still counts once. */
export async function allPages(read: (page: { limit: number; offset?: number }) => Promise<RecordPage>) {
  const rows = new Map<string, BabyRecord>();
  for (let page = 0, more = true; more; page++) {
    const answer = await read({ limit: pageLimit, offset: page * pageLimit || undefined });
    for (const row of answer.items) rows.set(row.id, row);
    more = answer.has_more;
  }
  return [...rows.values()];
}
/** Keeps every event on the phone, however old, so the calendar and the next event still work with no signal after a relaunch. */
export async function keepEvents(b: ReturnType<typeof useBaby>, purpose: "calendar" | "birth" = "calendar", childId = "") {
  // A complete snapshot can settle older failures, never another lookup
  // that is still reading pages. Keep one failed marker per child.
  const pending = interrupted.get(b.api) ?? { active: new Map<object, string>(), failed: new Map<string, object>() };
  interrupted.set(b.api, pending);
  const failures = new Map(pending.failed);
  const activeForChild = () => [...pending.active.values()].includes(childId);
  const first = !failures.has(childId) && !activeForChild();
  const token = {};
  if (purpose === "birth") pending.active.set(token, childId);
  for (let attempt = 0; attempt < 2; attempt++) {
    const start = b.latest(), access = readAccessKey(start.bootstrap), lease = b.api.lease();
    const calendar = startCalendarRead(b.api);
    let firstPage = true, through = 0;
    try {
      const rows = await allPages(async (page) => {
        const answer = await b.api.records({ kinds: ["event"], ...page });
        // Missing or invalid times make the entire snapshot inconclusive.
        through = Math.max(through, Date.parse(answer.server_now ?? ""));
        firstPage = false;
        return answer;
      });
      if (!b.current()) break;
      const disputed = new Set<string>();
      let retry = false, complete = false, childComplete = false, applied = false;
      await b.commit((state) => {
        b.api.assertLease(lease);
        if (state.bootstrap?.generation !== start.bootstrap?.generation) return state;
        // Request order need not match server read order. Recheck an overlap
        // instead of assuming either snapshot proves that an event is absent.
        if (!readStillFits(state, start.bootstrap ?? {}, access, start.changes?.access)) {
          retry = true;
          return state;
        }
        if (calendar.newerList() || calendar.newerDetail() || calendarReadOutdated(start, state)) {
          retry = true;
          // A feed update or local restore can commit before a newer calendar
          // revision. Only advance existing Birth records in the same grant.
          // A Birth event fetched during this list may already have been deleted.
          // Withhold only that exact copy until rechecked, unless the list
          // predates its creation. Never discard edits waiting on this phone.
          if (calendar.newerDetail() || calendar.newerList()) {
            const present = new Set(rows.map(row => row.id));
            const queued = new Set(state.outbox.flatMap(mutationRecordIds));
            const records = state.records.filter(row => {
              if (!calendar.readDuring(row) || present.has(row.id) || queued.has(row.id) ||
                  (through > 0 && Date.parse(row.created_at) > through)) return true;
              if (row.child_id) disputed.add(row.child_id);
              return false;
            });
            if (records.length !== state.records.length) {
              applied = true;
              state = { ...state, records };
            }
          }
          const byId = new Map(state.records.map(row => [row.id, row]));
          const eligible = currentListRows(state, rows, state.laborArrivalVersion);
          // Either snapshot may have missed a new Birth record. Keep the
          // child gated across relaunch until a fresh listing settles it.
          for (const row of eligible) {
            if (row.kind === "event" && row.data.birth_record === true && row.child_id && !byId.has(row.id))
              disputed.add(row.child_id);
          }
          if (disputed.size) state = { ...state,
            birthLookupPending: [...new Set([...(state.birthLookupPending ?? []), ...disputed])] };
          const updates = eligible.filter(row => newerBirthRevision(row, byId.get(row.id)));
          if (!updates.length) return state;
          applied = true;
          return withEventRows(state, updates, false);
        }
        // Removals have no kind on the wire. Match an uncached deletion by ID
        // instead of rejecting the entire calendar for an unrelated deletion.
        const kept = currentListRows(state, rows, state.laborArrivalVersion);
        if (kept.length !== rows.length && state.removed !== start.removed) {
          retry = true;
          return state;
        }
        complete = kept.length === rows.length;
        // A sibling awaiting ordered restore makes the calendar partial,
        // but does not make this child's paper lookup incomplete.
        if (!complete) {
          const ids = new Set(kept.map(row => row.id));
          if (purpose === "birth" && childId) {
            childComplete = rows.every(row => ids.has(row.id) || (row.child_id && row.child_id !== childId));
          }
          // All pages arrived. Preserve uncertain Birth records while
          // reconciling ordinary appointments against the complete list.
          for (const row of state.records) {
            if (row.kind === "event" && row.data.birth_record === true && !ids.has(row.id)) kept.push(row);
          }
        }
        const next = withEventRows(state, kept, true);
        applied = complete || next !== state;
        if (!next.birthLookupPending?.length || !(complete || childComplete)) return next;
        return { ...next, birthLookupPending: complete ? [] : next.birthLookupPending.filter(id => id !== childId) };
      });
      // A partial snapshot can still add a Birth record. Older reads
      // must recheck before treating its absence as authoritative.
      if (applied) {
        // A no-op list can confirm the cached object without replacing it.
        const seen = new Map(rows.map(row => [row.id, row.revision]));
        calendar.keepList(through, b.latest().records.filter(row => row.kind === "event" &&
          row.data.birth_record === true && seen.get(row.id) === row.revision));
      }
      for (const id of disputed) {
        // Only this retry or a later complete read may settle the omission.
        pending.failed.set(id, token);
        failures.set(id, token);
      }
      if (complete || childComplete) {
        pending.active.delete(token);
        for (const [id, prior] of failures) {
          if ((complete || id === childId) && pending.failed.get(id) === prior) pending.failed.delete(id);
        }
        return true;
      }
      if (!retry || !b.current()) break;
    } catch (error) {
      if (!b.current()) break;
      if (error instanceof ApiError && error.local && error.status === 410) continue;
      // Only a first network failure permits offline creation. A failed commit proves nothing about existing papers.
      pending.active.delete(token);
      if (firstPage && !attempt && first && !b.latest().birthLookupPending?.includes(childId) && !pending.failed.has(childId) && !activeForChild() &&
          error instanceof ApiError && error.status === 0 && !error.local && b.api.lease() === lease) {
        lastKept.delete(b.api);
        return "offline";
      }
      break;
    }
  }
  pending.active.delete(token);
  if (purpose === "birth") pending.failed.set(childId, token);
  lastKept.delete(b.api);
  return false;
}

/**
 * Occurrences on these calendar days, inclusive, by day. `GET /events` answers, since `/care/summary` has no future days,
 * and it's read on focus and whenever a queued change leaves. Queued changes show straight away.
 */
export function useEvents(childId: string | null, first: string, last: string) {
  const b = useBaby(), timezone = b.state.bootstrap?.profile.timezone, key = JSON.stringify([b.owner, b.state.bootstrap?.generation, childId, first, last]),
    waiting = b.state.outbox.length, tick = b.changeTick ?? 0, [answer, setAnswer] = useState<{ key: string; items: EventOccurrence[]; complete: boolean } | null>(null),
    [failed, setFailed] = useState(false), asked = useRef(0), shown = useRef(0), local = useRef(new Set<string>()), gone = useDeleted(), latest = useRef(b);
  latest.current = b;
  for (const change of b.state.outbox) if ((change.type === "save" && change.record.kind === "event") || change.type === "event_split") mutationRecordIds(change).forEach((id) => local.current.add(id));
  useFocusEffect(useCallback(() => {
    let active = true;
    const ticket = ++asked.current, account = latest.current;
    void account.api.events(first, last, childId).then((result) => {
      if (!active || ticket < shown.current) return;
      shown.current = ticket;
      setFailed(false);
      setAnswer({ key, items: result.items, complete: result.complete });
    }).catch(() => { if (active) setFailed(true); });
    if (Date.now() - (lastKept.get(account.api) ?? 0) > keptFor) {
      lastKept.set(account.api, Date.now());
      void keepEvents(account).catch(() => lastKept.delete(account.api));
    }
    return () => { active = false; };
  }, [key, waiting, tick]));
  const remote = answer?.key === key ? answer.items : undefined, { records, outbox } = b.state,
    items = useMemo(() => visibleEvents(b.state, remote, local.current, gone, childId, first, last, timezone), [records, outbox, remote, childId, first, last, timezone]),
    byDay = useMemo(() => eventsByDay(items, first, last, timezone), [items, first, last, timezone]);
  return { items, byDay, failed, complete: answer?.key === key ? answer.complete : true };
}
/** Enough ahead that a baptism months away still counts as next, inside the 400 days the API takes at once. */
export const useUpcomingEvents = (childId: string | null, today: string) => useEvents(childId, today, addDays(today, 399));
