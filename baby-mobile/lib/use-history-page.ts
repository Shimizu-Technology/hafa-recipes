import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { currentListRows, readAccessKey, readStillFits } from "./changes";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { replaceRecord } from "@/lib/outbox";
import { createHistoryPager, historyRows } from "@/lib/history";

/**
 * One filtered, searchable history: what's on the phone first, then pages from the server. Journal and Care logs each
 * hold one, so a search or a filter in one never changes the other.
 */
export function useHistoryPage(filter: string, q: string, scopedChild?: string | null) {
  const b = useBaby(),
    [loading, setLoading] = useState(false),
    [historyError, setHistoryError] = useState(""),
    [page, setPage] = useState<{ key: string; ticket: number; ids: string[] | null; more: boolean } | null>(null);
  const latest = useRef(b);
  latest.current = b;
  const view = { filter, childId: scopedChild === undefined ? b.state.selectedChild : scopedChild, query: q },
    key = JSON.stringify([b.owner, b.state.bootstrap?.generation, view.childId, view.filter, q.trim()]),
    viewKey = useRef(key),
    lastFocusedKey = useRef<string | null>(null),
    localChanges = useRef<{ key: string; ids: Set<string> }>({ key, ids: new Set() });
  viewKey.current = key;
  if (localChanges.current.key !== key) localChanges.current = { key, ids: new Set() };
  for (const change of b.state.outbox) if (change.type === "save") localChanges.current.ids.add(change.record.id);
  const pager = useRef(createHistoryPager(async (filters, current, restart) => {
    const account = latest.current, lease = account.api.lease(),
      generation = account.state.bootstrap?.generation, capturedKey = viewKey.current;
    let snapshot = account.state;
    // A newly synced arrival can change even an empty search or sort above
    // the requested offset. Retry from the top once with the same filters.
    // Reset and snapshot are separate feed responses. If the first retry
    // starts between them, allow one final read after the snapshot changes.
    for (let attempt = 0; attempt < 3; attempt++) {
      const replaying = !!snapshot.changes?.resync?.length;
      const { bootstrap, laborArrivalVersion } = snapshot;
      const access = readAccessKey(bootstrap);
      const response = await account.api.records(attempt ? { ...filters, offset: 0 } : filters);
      if (!current() || !account.current() || capturedKey !== viewKey.current) return response;
      account.api.assertLease(lease);
      let retry = false;
      await account.commit((state) => {
        account.api.assertLease(lease);
        if (!current() || capturedKey !== viewKey.current || state.bootstrap?.generation !== generation) return state;
        if (!readStillFits(state, bootstrap ?? {}, access, snapshot.changes?.access) ||
            (state.laborArrivalVersion !== laborArrivalVersion && filters.kinds?.includes("journal"))) {
          snapshot = state;
          retry = true;
          return state;
        }
        const rows = currentListRows(state, response.items, laborArrivalVersion);
        return { ...state, records: rows.reduce(replaceRecord, state.records) };
      });
      if (!retry || !current() || !account.current() || capturedKey !== viewKey.current) return response;
      restart();
      if (attempt === 1 && !replaying) break;
    }
    throw new Error("Entries changed while loading. Try again.");
  }));
  async function loadHistory(ticket: number, capturedKey: string) {
    if (!pager.current.current(ticket) || capturedKey !== viewKey.current || pager.current.snapshot().busy) return;
    setLoading(true);
    try {
      const response = await pager.current.next();
      if (!response || !pager.current.current(ticket) || capturedKey !== viewKey.current || !latest.current.current()) return;
      const snapshot = pager.current.snapshot();
      setPage({ key: capturedKey, ticket, ids: snapshot.ids, more: snapshot.more });
      setHistoryError("");
    } catch (e) {
      if (pager.current.current(ticket) && capturedKey === viewKey.current) {
        setHistoryError(messageFor(e));
        setPage({ key: capturedKey, ticket, ids: null, more: pager.current.snapshot().more });
      }
    } finally {
      if (pager.current.current(ticket) && capturedKey === viewKey.current) setLoading(false);
    }
  }
  useFocusEffect(useCallback(() => {
    const retained = lastFocusedKey.current === key;
    const ticket = pager.current.reset(view, retained);
    lastFocusedKey.current = key;
    localChanges.current = { key, ids: new Set(latest.current.state.outbox.flatMap((m) => m.type === "save" ? [m.record.id] : [])) };
    setPage({ key, ticket, ids: retained ? pager.current.snapshot().ids : null, more: true });
    setHistoryError("");
    setLoading(true);
    const timer = setTimeout(() => void loadHistory(ticket, key), q.trim() ? 350 : 0);
    return () => { clearTimeout(timer); pager.current.cancel(); };
  }, [key]));
  async function refresh() {
    const capturedTicket = pager.current.snapshot().ticket;
    await b.sync();
    // Sync can outlive this child/filter view or a navigation away.
    if (!b.current() || key !== viewKey.current || !pager.current.current(capturedTicket)) return;
    const ticket = pager.current.reset(view, true);
    setPage({ key, ticket, ids: pager.current.snapshot().ids, more: true });
    setHistoryError("");
    await loadHistory(ticket, key);
  }
  return {
    records: historyRows(b.state, view, page?.key === key ? page.ids : null, [...localChanges.current.ids]),
    loading, historyError, refresh,
    /** Whether the server has older entries for what's shown. */
    more: !historyError && page?.key === key && page.more,
    retry: () => void loadHistory(pager.current.snapshot().ticket, key),
    loadMore: () => page?.key === key && void loadHistory(page.ticket, key),
  };
}
