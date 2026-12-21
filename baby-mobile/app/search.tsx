import { useEffect, useRef, useState } from "react";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { readAccessKey } from "../lib/changes";
import { settledRecords, stillThere } from "../lib/use-gallery";
import { useDeleted } from "../lib/use-care-summary";
import { byDay, readMatches, searchKinds, searchPage, searchRows } from "../lib/search";
import { placesFor } from "../lib/app-places";
import { dayKey, keyDate } from "../lib/tracker";
import { profileToday, timingChild } from "../lib/timing";
import { Button, Copy, Empty, Grouped, Loading, Row, Screen } from "@/components/ui";
import { HeaderSearch } from "@/components/header-search";
import { RecordMenuRow } from "../components/row-menu";
import { DeleteQuestions } from "../components/record-menu";
import { CareActions, headerActions } from "@/components/tab-stack";
import { dayTitle } from "@/components/tracker-day";

/** The rows read so far, and what /changes had said was removed when the first read started (`stillThere`). */
type Found = { key: string; rows: BabyRecord[]; offset: number; more: boolean; seen: ReadonlySet<string> };

const statusLines = {
  offline: "Offline. Searching what’s on this phone.",
  failed: "Couldn’t reach Håfa. Searching what’s on this phone.",
  slow: "Håfa is slow. Showing what’s on this phone for now.",
  online: "Notes, questions, visits, logs, firsts and shots.",
};
/** At the largest text the line under the box filled the screen above the keyboard, so the matches were out of sight (#909). */
const statusLimit = 1.5;
const longestStatus = Object.values(statusLines).reduce((a, b) => (b.length > a.length ? b : a));
/**
 * How long a read may take before the phone's own matches show. A server that hangs rather than refusing would otherwise
 * leave "Searching…" up until the request gives up, 45 seconds later. The read goes on, and its answer replaces these.
 */
export const slowSearchMs = 7000;

/**
 * One search across her notes, questions, visits, logs, firsts and shots (D6), opened from Tracker's header. The API
 * returns only what this account may read; offline, it searches what's on the phone and says so.
 */
export default function Search() {
  const b = useBaby(), deleted = useDeleted(), bootstrap = b.state.bootstrap,
    // The baby the page Search was opened from shows (Tracker's day), else Today's. One no longer here isn't swapped for a sibling (#1206).
    { child: inView } = useLocalSearchParams<{ child?: string }>(),
    [q, setQ] = useState(""),
    [found, setFound] = useState<Found>(),
    [loading, setLoading] = useState(false),
    [failed, setFailed] = useState(false),
    [slow, setSlow] = useState(false),
    query = q.trim(),
    offline = b.online === false || b.unreachable,
    // What a read depended on: who's asking, what they may see now (as /changes last applied it too), and the words.
    key = JSON.stringify([b.owner, bootstrap?.generation, readAccessKey(bootstrap), Object.entries(b.state.changes?.access ?? {}).sort(), query]),
    // Every read takes the next ticket and only the newest lands, even when the words come back to an earlier key.
    ticket = useRef(0),
    timezone = bootstrap?.profile.timezone,
    today = dayKey(profileToday(new Date(), timezone));
  const read = (offset: number, isActive: () => boolean) => {
    const lease = b.api.lease(), seen = new Set((b.latest ? b.latest() : b.state).removed ?? []);
    return readMatches((at) => b.api.search(query, undefined, undefined, { kinds: searchKinds, limit: searchPage, offset: at }), query, offset, undefined, isActive)
      .then((page) => { b.api.assertLease(lease); return { ...page, seen }; });
  };
  useEffect(() => {
    setFailed(false);
    setSlow(false);
    if (!query || offline) { ticket.current++; setLoading(false); return; }
    const mine = ++ticket.current, active = () => ticket.current === mine;
    setLoading(true);
    // Once the read settles, either way, it's no longer slow, so its timer goes too.
    const late = setTimeout(() => { if (active()) setSlow(true); }, 350 + slowSearchMs),
      timer = setTimeout(() => void read(0, active)
        .then((page) => { if (active() && b.current()) setFound({ key, ...page }); })
        .catch(() => { if (active()) setFailed(true); })
        .finally(() => { clearTimeout(late); if (active()) setLoading(false); }), 350);
    return () => { ticket.current++; clearTimeout(timer); clearTimeout(late); };
  }, [key, offline]);
  async function loadMore() {
    if (!found || found.key !== key || loading) return;
    const mine = ++ticket.current, active = () => ticket.current === mine;
    setLoading(true);
    try {
      const page = await read(found.offset, active);
      // The rows read before, less any /changes has said left since, go on with this page's removals: a row taken out
      // and put back before this page was read lists again, and one taken out after it still drops (`stillThere`).
      const earlier = stillThere(found.rows, found.seen, { ...(b.latest ? b.latest() : b.state), records: b.records });
      if (active() && b.current()) setFound({ key, rows: [...earlier, ...page.rows], offset: page.offset, more: page.more, seen: page.seen });
    } catch {
      if (active()) setFailed(true);
    } finally {
      if (active()) setLoading(false);
    }
  }
  // Online, the API's rows with what's waiting to sync over them. Offline, unreachable or slow to answer, everything on the phone.
  const answered = found?.key === key,
    late = slow && !answered,
    onPhone = offline || failed || late,
    pending = new Set(b.state.outbox.flatMap((m) => (m.type === "save" ? [m.record.id] : []))),
    settled = settledRecords({ ...b.state, records: b.records }),
    local = onPhone ? settled : settled.filter((row) => pending.has(row.id)),
    // Less any the API has since said left their space, so one a partner moved to Just me doesn't open to a 404 (#1039).
    fromApi = !onPhone && answered ? stillThere(found.rows, found.seen, { ...b.state, records: b.records }) : [],
    rows = query ? searchRows(fromApi, local, deleted, query) : [],
    days = byDay(rows, timezone),
    waiting = !!query && !onPhone && !answered,
    more = !onPhone && answered && found.more,
    // The screens her words name, above her entries, so "photos" or "doctor" goes somewhere (#909), for the baby Today shows. They're on the phone, so offline too.
    placesChild = inView ? bootstrap?.children.find((one) => one.id === inView) : timingChild(b.state, profileToday(new Date(), timezone)),
    places = query ? placesFor(query, bootstrap, placesChild, !!inView && !placesChild) : [],
    label = (day: string) => day.slice(0, 4) === today.slice(0, 4) ? dayTitle(day, today)
      : keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return (
    <Screen title="Search" back>
      <Stack.Screen options={headerActions(<CareActions />)} />
      <HeaderSearch value={q} onChange={setQ} placeholder="Search everything" autoFocus />
      {/* A log deleted from its long press that the other phone changed first asks here. */}
      <DeleteQuestions />
      {/* As tall as its longest words at any text size, so going offline swaps them and moves nothing below. */}
      <View>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ opacity: 0 }}>
          <Copy kind="small" limit={statusLimit}>{longestStatus}</Copy>
        </View>
        <View style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
          <Copy kind="small" tone="muted" limit={statusLimit}>{statusLines[offline ? "offline" : failed ? "failed" : late ? "slow" : "online"]}</Copy>
        </View>
      </View>
      {places.length > 0 && <View style={{ gap: 8 }}>
        <Copy kind="small" tone="muted">In the app</Copy>
        <Grouped>
          {places.map((place) => <Row key={place.title} title={place.title} detail={place.detail} onPress={() => router.push(place.href)} />)}
        </Grouped>
      </View>}
      {!query ? <Empty icon="search" title="Search everything" body="Find a note, a doctor question, a visit, a log, a first or a shot, or a place in the app, like Photos." />
        : waiting && !rows.length ? <Loading label="Searching…" />
        : rows.length ? days.map(({ day, rows: dayRows }) => (
          <View key={day} style={{ gap: 8 }}>
            <Copy kind="small" tone="muted">{label(day)}</Copy>
            <Grouped separatorInset={72}>
              {dayRows.map((row) => <RecordMenuRow key={row.id} record={row} pending={pending.has(row.id)} />)}
            </Grouped>
          </View>
        ))
        // A batch that read only entries matched by a flag isn't the end while the API has more.
        : more ? <Empty icon="search" title="No matches yet" body="None in the entries read so far. Load more to look further back." />
        // A place above is the answer, so no "No matches" under it.
        : places.length ? null
        : <Empty icon="search" title="No matches" body={offline || failed ? "Nothing on this phone matches. Try again once you’re online."
            : late ? "Nothing on this phone matches yet. Still waiting on Håfa." : "Try a different word."}
            action={<Button secondary title="Clear search" onPress={() => setQ("")} />} />}
      {more && <Button secondary title="Load more matches" busy={loading} onPress={() => void loadMore()} />}
      <View style={{ height: 55 }} />
    </Screen>
  );
}
