import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { activeInterval } from "./active-timers";
import { useFocusEffect } from "expo-router";
import { currentListRows } from "./changes";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord, type DeviceState, type Kind, type RecordPage } from "./models";
import { instant, newestFirst, runningFeed } from "./feed-reducer";
import { pendingRecords } from "./outbox";
import { spacesLive } from "./spaces";
import { ApiError } from "./api";

const glanceKinds: readonly Kind[] = ["feeding", "sleep", "diaper"];

/** A successful scoped response replaces cached matches; private cached care is
 * a fallback only before the first response or while offline. Local saves and
 * deletes still win, including saves that finish syncing while Today is open.
 * `arrived`: a row the change feed brought after that response, shown before Today reads again. */
export function todayCareRows(
  state: DeviceState,
  childId: string | null,
  ids: readonly string[] | null,
  retainedLocal: readonly string[] = [],
  retainedDeleted: readonly string[] = [],
  limit = 3,
  kinds: readonly Kind[] = glanceKinds,
  accepts?: (row: BabyRecord) => boolean,
  arrived?: (row: BabyRecord) => boolean
) {
  const remote = ids === null ? null : new Set(ids),
    deleted = new Set(retainedDeleted),
    local = new Set([
      ...retainedLocal,
      ...state.outbox.flatMap((change) => (change.type === "save" ? [change.record.id] : [])),
    ]);
  return pendingRecords(state)
    .filter((row) => kinds.includes(row.kind) && (!accepts || accepts(row)))
    .filter((row) => !deleted.has(row.id))
    .filter((row) => !childId || !row.child_id || row.child_id === childId)
    .filter((row) => remote === null || remote.has(row.id) || local.has(row.id) || !!arrived?.(row))
    .sort(newestFirst)
    .slice(0, limit);
}
/** The server's `server_now`, only when it's a time that can be read. An older API, or anything garbled, is none. */
const serverNow = (value: unknown) => (typeof value === "string" && Number.isFinite(new Date(value).getTime()) ? value : null);
/** Inside a read's `occurred_from`/`occurred_to`, either of which may be open. */
const inWindow = (row: BabyRecord, from?: string, to?: string) =>
  (!from || Date.parse(row.occurred_at) >= Date.parse(from)) && (!to || Date.parse(row.occurred_at) < Date.parse(to));
/**
 * Rows the server changed after this view's last read (by the server's own clock, `server_now`), in its window. Only the
 * change feed can have put those here, so they show at once instead of after Today's next read. None without a server time.
 */
export function arrivedSince(serverAt: string | null | undefined, from?: string, to?: string) {
  const since = serverAt ? Date.parse(serverAt) : NaN;
  if (!Number.isFinite(since)) return undefined;
  return (row: BabyRecord) => Date.parse(row.updated_at) > since && inWindow(row, from, to);
}
const queuedSave = (state: DeviceState, id: string) => state.outbox.some((change) => change.type === "save" && change.record.id === id);
/** Enough recent care for today's totals at newborn frequency (about 30 entries a day per baby). */
export const glanceLimit = 100;
/** How often Today looks for what the other phone logged, while it's on screen and the API can't say what changed. */
export const carePollMs = 15_000;

const noRows: BabyRecord[] = [];
type CareReadOptions = { quiet?: boolean; keepError?: boolean };
/** Today's latest care by default. Tracker asks for a day's window instead, of every kind, over more pages, for one baby. */
export function useTodayCare({ kinds = glanceKinds, occurred_from, occurred_to, pages = 1, limit = glanceLimit, poll = true, child, accepts, skip = false }: {
  kinds?: readonly Kind[]; occurred_from?: string; occurred_to?: string; pages?: number; limit?: number; poll?: boolean; child?: string | null;
  /** Reads nothing until it's false: a read only some taps ask for (the contraction timer's earlier days). */
  skip?: boolean;
  /** Stats uses its exact profile and time window for cache admission and offline reads. */
  accepts?: (row: BabyRecord) => boolean;
} = {}) {
  const b = useBaby(),
    childId = child === undefined ? b.state.selectedChild : child,
    key = JSON.stringify([b.owner, b.state.bootstrap?.generation, b.api.lease(), childId, occurred_from, occurred_to, poll, kinds, skip, !!accepts]),
    // With change-fetching, the provider's own pass says when there's something to read.
    timed = poll && !spacesLive(b.state.bootstrap),
    tick = b.changeTick ?? 0;
  const latest = useRef(b),
    viewKey = useRef(key),
    active = useRef(false),
    request = useRef(0),
    reading = useRef<{ key: string; result: ReturnType<typeof readWindow> } | undefined>(undefined),
    answers = useRef(0),
    looking = useRef(false),
    // A change arrived while a look was out: that look may predate it, so one more follows.
    again = useRef(false),
    // Which look is this view's: a baby or day switch, or leaving the view, moves it on, so an older look's end can't
    // clear `looking` or start another for the new one.
    lookToken = useRef(0),
    latestLookAgain = useRef<() => void>(() => undefined),
    seenTick = useRef(tick),
    local = useRef({ key, ids: new Set<string>(), deleted: new Set<string>() });
  latest.current = b;
  viewKey.current = key;
  if (local.current.key !== key) local.current = { key, ids: new Set(), deleted: new Set() };
  for (const change of b.state.outbox) {
    if (change.type === "save") local.current.ids.add(change.record.id);
    if (change.type === "delete") local.current.deleted.add(change.record.id);
  }
  const [page, setPage] = useState<{ key: string; ids: string[]; absentFeeds?: WeakSet<BabyRecord>; multiPage: boolean; incomplete: boolean; seq: number; serverAt: string | null } | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(""),
    /** The last quiet look failed. What's on screen stays, and a panel showing a "Last" can say it may be behind. */
    [staleFor, setStaleFor] = useState<string | null>(null),
    // Only for the view whose look failed. Another baby's hasn't had a failed look yet.
    stale = staleFor === key;
  function refresh(options?: CareReadOptions) {
    const result = readWindow(options);
    reading.current = { key, result };
    return result.then(() => undefined);
  }

  /** `quiet` is the background look: no spinner, and a failure leaves what's on screen alone. */
  async function readWindow({ quiet = false, keepError = false }: CareReadOptions = {}) {
    if (!active.current) return;
    const account = latest.current,
      arrivalVersion = account.state.laborArrivalVersion,
      capturedKey = key,
      // Only use an unfiltered time range to rule out cached feeds. Capture exact
      // objects before the request so a concurrent sync or queued edit still wins.
      cachedFeeds = childId && !occurred_from && !occurred_to && kinds.includes("feeding")
        ? account.state.records.filter(row => row.kind === "feeding" && row.child_id === childId && !queuedSave(account.state, row.id))
        : undefined,
      ticket = ++request.current,
      lease = account.api.lease(),
      generation = account.state.bootstrap?.generation,
      // Saves already finished as this look begins. Its answer has the last word on those. Anything queued now, or
      // queued later, could land after the API has read, so this look can't speak for it.
      settled = [...local.current.ids].filter((id) => !queuedSave(account.state, id));
    const valid = () =>
      active.current && request.current === ticket && capturedKey === viewKey.current && account.current() &&
      latest.current.owner === account.owner && latest.current.api === account.api && account.api.lease() === lease;
    if (!quiet) {
      setLoading(true);
      if (!keepError) setError("");
    }
    try {
      const items: BabyRecord[] = [], seen = new Set<string>(), accepted = new Set<string>();
      let firstBoundary: BabyRecord | undefined;
      let response: RecordPage, fetched = 0, overlapped = false, serverAt: string | null = null, onePage = false;
      do {
        response = await account.api.records({ kinds, child_id: childId, include_general: !accepts,
          unassigned: accepts && childId === null ? true : undefined, limit: Math.min(limit, glanceLimit), offset: fetched || undefined, occurred_from, occurred_to });
        account.api.assertLease(lease);
        if (!valid()) return;
        // The first page's: what it holds is everything logged before then, by the server's clock. Nothing else stands in for it.
        // Only one page answering the whole read says what's gone: pages read one after another can shift as another phone writes between them.
        if (!fetched) {
          serverAt = serverNow(response.server_now);
          onePage = !response.has_more;
          firstBoundary = response.items.at(-1);
        }
        fetched += response.items.length;
        // Another phone writing between pages shifts them, so one can come back twice (and another be skipped).
        for (const row of response.items) {
          if (seen.has(row.id)) overlapped = true;
          seen.add(row.id);
          if (accepts && !accepts(row)) continue;
          if (!accepted.has(row.id)) { accepted.add(row.id); items.push(row); }
        }
      } while (response.has_more && response.items.length && fetched < pages * glanceLimit);
      // Without change-fetching nothing else tells this phone another phone deleted a contraction. A complete answer (nothing more to read)
      // does: one the API doesn't have, that this phone isn't sending and that was saved before the API answered, is gone. (An alert's
      // retraction depends on it, #979.)
      const cutoff = serverAt ? Date.parse(serverAt) : NaN, window = (row: BabyRecord) => inWindow(row, occurred_from, occurred_to),
        answered = new Set(items.map((row) => row.id)),
        sweeps = (state: DeviceState) => !accepts && !overlapped && !response.has_more && Number.isFinite(cutoff) && typeof childId === "string" && !spacesLive(state.bootstrap) && kinds.includes("contraction"),
        missing = (state: DeviceState, row: BabyRecord) => row.kind === "contraction" && row.child_id === childId && window(row) && !answered.has(row.id) && !local.current.ids.has(row.id) && !queuedSave(state, row.id) && Date.parse(row.updated_at) <= cutoff,
        // Pages read one after another can shift as another phone writes between them, so a contraction they don't have may only
        // have been skipped. Each is asked about by itself, a few a read, and goes once the API says it doesn't exist (#991). One
        // it still has was skipped: it joins the answer. Anything else (no signal, a refusal) ends the asking: the ones the API
        // already said don't exist still go, and the rest wait for the next read.
        confirmed = new Set<string>(),
        // What a lookup found that no longer counts here (moved to another baby, or another time): it goes over the copy kept,
        // so that copy stops being asked about and the next ones get their turn.
        moved: BabyRecord[] = [];
      const now = latest.current.state;
      if (!onePage && sweeps(now)) {
        for (const row of now.records.filter((one) => missing(now, one)).slice(0, 5)) {
          if (!valid()) return;
          try {
            const live = await account.api.record(row.id);
            if (live.kind === "contraction" && live.child_id === childId && window(live)) { if (!seen.has(live.id)) { seen.add(live.id); answered.add(live.id); items.push(live); } }
            else moved.push(live);
          } catch (failure) {
            if (!(failure instanceof ApiError && failure.status === 404)) break;
            confirmed.add(row.id);
          }
        }
        account.api.assertLease(lease);
        if (!valid()) return;
      }
      await account.commit((state) => {
        account.api.assertLease(lease);
        if (!valid() || state.bootstrap?.generation !== generation) return state;
        // Merge a whole window once. Preserve replaceRecord's newest insertion first for equal times.
        const cached = new Map(state.records.map(row => [row.id, row]));
        const updates = new Map<string, BabyRecord>();
        for (const row of currentListRows(state, [...items, ...moved], arrivalVersion)) {
          const prior = updates.get(row.id) ?? cached.get(row.id);
          if (local.current.deleted.has(row.id) || (prior && prior.revision > row.revision)) continue;
          updates.delete(row.id);
          updates.set(row.id, row);
        }
        const records = updates.size
          ? [...Array.from(updates.values()).reverse(), ...state.records.filter(row => !updates.has(row.id))]
            .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
          : state.records;
        const kept = sweeps(state) ? records.filter((row) => !(missing(state, row) && (onePage || confirmed.has(row.id)))) : records;
        return { ...state, records: kept };
      });
      if (valid()) {
        // Gone from this answer means gone: another phone deleted it, and it mustn't stay as the last dose.
        for (const id of settled) if (!queuedSave(latest.current.state, id)) local.current.ids.delete(id);
        // /records orders by occurred_at DESC, UUID ASC. Even with more pages,
        // a missing feed before the first page's last row would have been returned.
        // Do not extend that boundary across separately fetched pages.
        const edge = firstBoundary;
        const missingFeeds = cachedFeeds?.filter(row => !answered.has(row.id) && !local.current.ids.has(row.id)) ?? [];
        const outside = (row: BabyRecord) => {
          if (onePage || !edge) return false;
          const difference = instant(row.occurred_at) - instant(edge.occurred_at);
          return difference < 0 || (difference === 0 && row.id.toLowerCase() > edge.id.toLowerCase());
        };
        // A timer outside this page may have ended or been deleted. Only a confirmed
        // timer should block a backfill locally. The guarded POST still checks under
        // lock if the phone goes offline or the parent saves before this read returns.
        const uncertain = new Set(missingFeeds.filter(row => outside(row) && runningFeed([row], childId))),
          candidate = runningFeed([...items, ...uncertain], childId)?.record,
          excluded = missingFeeds.filter(row => !outside(row) || uncertain.has(row)),
          absentFeeds = cachedFeeds && (onePage || edge) ? new WeakSet(excluded) : undefined,
          seq = ++answers.current;
        setError("");
        setPage({ key: capturedKey, multiPage: !onePage, absentFeeds, ids: items.map((row) => row.id), incomplete: response.has_more || overlapped, seq, serverAt });
        setStaleFor(null);
        if (candidate && uncertain.has(candidate)) {
          void account.api.record(candidate.id).then(live => {
            if (!valid() || live.id !== candidate.id || live.revision !== candidate.revision || live.data.state !== "running" ||
                !runningFeed([live], childId)) return;
            setPage(current => current?.seq === seq
              ? { ...current, absentFeeds: new WeakSet(excluded.filter(row => row !== candidate)) }
              : current);
          }).catch(() => {
            // Neither a missing row nor an unavailable lookup proves the cached timer is live.
          });
        }
        return { items, arrivalVersion, serverAt, complete: onePage && !overlapped };
      }
    } catch (failure) {
      if (valid() && quiet) setStaleFor(capturedKey);
      if (valid() && !quiet) {
        setPage(null);
        setError(messageFor(failure));
      }
    } finally {
      // A quiet sync can supersede the initial read. Only the newest request can clear its spinner.
      if (valid()) setLoading(false);
    }
  }
  /** A quiet look for what changed, never two at once: ticks while one is out make one more after it, however many there were. */
  function lookAgain() {
    // Never in the background: coming back reads anyway.
    if (!active.current || AppState.currentState !== "active") return;
    if (looking.current) { again.current = true; return; }
    const token = ++lookToken.current;
    looking.current = true;
    again.current = false;
    void refresh({ quiet: true }).finally(() => {
      if (lookToken.current !== token) return;
      looking.current = false;
      if (again.current) latestLookAgain.current();
    });
  }
  latestLookAgain.current = lookAgain;
  useEffect(() => {
    if (seenTick.current === tick) return;
    seenTick.current = tick;
    lookAgain();
  }, [tick]);
  useFocusEffect(useCallback(() => {
    if (skip) return;
    active.current = true;
    local.current = {
      key,
      ids: new Set(latest.current.state.outbox.flatMap((change) => change.type === "save" ? [change.record.id] : [])),
      deleted: new Set(latest.current.state.outbox.flatMap((change) => change.type === "delete" ? [change.record.id] : [])),
    };
    void refresh();
    // Never in the background (the timer itself rests there, and looks once on coming back), and never on top of a look still under way.
    const stop = timed ? activeInterval(() => {
      if (!looking.current) latestLookAgain.current();
    }, carePollMs, true) : undefined;
    return () => { active.current = false; request.current++; lookToken.current++; looking.current = false; again.current = false; stop?.(); };
  }, [key, timed, skip]));
  const ids = page?.key === key ? page.ids : null,
    // One past the limit shows whether this phone's own unsent rows pushed a read row off the end.
    // Skipped, it reads and works out nothing: the timer's older-days read sits skipped on every render until she asks.
    arrived = page?.key === key ? arrivedSince(page.serverAt, occurred_from, occurred_to) : undefined,
    merged = skip ? noRows : todayCareRows(b.state, childId, ids, [...local.current.ids], [...local.current.deleted], limit + 1, kinds, accepts, arrived),
    all = merged.slice(0, limit);
  let absentFeeds = page?.key === key ? page.absentFeeds : undefined;
  // On offline open or refocus there is no server page. Only the displayed care
  // window can establish a local timer. An older cached copy may have been deleted.
  // Exclude exact cache objects only, so a new sync or pending local write still wins.
  if (!skip && !ids && childId && !occurred_from && !occurred_to && kinds.includes("feeding") && merged.length > limit) {
    const visible = new Set(all.map(row => row.id));
    absentFeeds = new WeakSet(b.state.records.filter(row =>
      row.child_id === childId && row.kind === "feeding" && !visible.has(row.id)));
  }
  async function finishRead() {
    // Save can happen before React renders the answer. Reconcile it for this calculation without rewriting the cache.
    let read = reading.current;
    while (read?.key === key) {
      const result = await read.result;
      if (read === reading.current) {
        if (!result || viewKey.current !== key) return;
        const account = latest.current, state = account.latest?.() ?? account.state;
        const received = new Set(result.items.map(row => row.id));
        const arrivedAfterRead = arrivedSince(result.serverAt, occurred_from, occurred_to);
        const rows = currentListRows(state, result.items, result.arrivalVersion)
          .filter(row => !local.current.deleted.has(row.id));
        const cached = state.records.filter(row => !received.has(row.id) && !local.current.deleted.has(row.id) && (
          !result.complete || local.current.ids.has(row.id) || arrivedAfterRead?.(row) ||
          !kinds.includes(row.kind) || (!!childId && row.child_id !== childId) ||
          !inWindow(row, occurred_from, occurred_to) || (accepts && !accepts(row))
        ));
        // The outbox still has the last word, including edits and deletes queued while the read was in flight.
        return pendingRecords({ ...state, records: [...rows, ...cached] });
      }
      read = reading.current;
    }
  }
  return {
    rows: all.slice(0, 3),
    all,
    /** The API has answered for this view. Before that, `all` is only what this phone had. */
    read: page?.key === key,
    multiPage: page?.key === key && page.multiPage,
    absentFeeds,
    /**
     * The API's latest answer for this view: `seq` goes up with each one, and `serverAt` is the server's `server_now` for it,
     * or null from an API too old to send one. Nothing here leans on the phone's clock.
     */
    answer: page?.key === key ? { seq: page.seq, serverAt: page.serverAt } : null,
    /** The API had more than the pages read, its pages overlapped as another phone wrote, or unsent rows pushed read ones past the limit: `all` may be missing some. */
    incomplete: page?.key === key && (page.incomplete || merged.length > limit),
    loading,
    error,
    stale,
    refresh,
    finishRead,
  };
}
