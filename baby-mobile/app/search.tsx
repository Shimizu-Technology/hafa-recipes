import { useEffect, useRef, useState } from "react";
import { Stack } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { readAccessKey } from "../lib/changes";
import { settledRecords } from "../lib/use-gallery";
import { useDeleted } from "../lib/use-care-summary";
import { byDay, readMatches, searchKinds, searchPage, searchRows } from "../lib/search";
import { dayKey, keyDate } from "../lib/tracker";
import { profileToday } from "../lib/timing";
import { Button, Copy, Empty, Grouped, Loading, Screen } from "@/components/ui";
import { HeaderSearch } from "@/components/header-search";
import { RecordRow } from "@/components/record-row";
import { CareActions, headerActions } from "@/components/tab-stack";
import { dayTitle } from "@/components/tracker-day";

type Found = { key: string; rows: BabyRecord[]; offset: number; more: boolean };

/**
 * One search across her notes, questions, visits, logs, firsts and shots (D6), opened from Tracker's header. The API
 * returns only what this account may read; offline, it searches what's on the phone and says so.
 */
export default function Search() {
  const b = useBaby(), deleted = useDeleted(), bootstrap = b.state.bootstrap,
    [q, setQ] = useState(""),
    [found, setFound] = useState<Found>(),
    [loading, setLoading] = useState(false),
    [failed, setFailed] = useState(false),
    query = q.trim(),
    offline = b.online === false || b.unreachable,
    // What a read depended on: who's asking, what they may see now, and the words.
    key = JSON.stringify([b.owner, bootstrap?.generation, readAccessKey(bootstrap), query]),
    latestKey = useRef(key),
    timezone = bootstrap?.profile.timezone,
    today = dayKey(profileToday(new Date(), timezone));
  latestKey.current = key;
  const read = (offset: number) => {
    const lease = b.api.lease();
    return readMatches((at) => b.api.search(query, undefined, undefined, { kinds: searchKinds, limit: searchPage, offset: at }), query, offset)
      .then((page) => { b.api.assertLease(lease); return page; });
  };
  useEffect(() => {
    setFailed(false);
    if (!query || offline) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => void read(0)
      .then((page) => { if (active && b.current()) setFound({ key, ...page }); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); }), 350);
    return () => { active = false; clearTimeout(timer); };
  }, [key, offline]);
  async function loadMore() {
    if (!found || found.key !== key || loading) return;
    const captured = key;
    setLoading(true);
    try {
      const page = await read(found.offset);
      if (latestKey.current === captured && b.current()) setFound({ key: captured, rows: [...found.rows, ...page.rows], offset: page.offset, more: page.more });
    } catch {
      if (latestKey.current === captured) setFailed(true);
    } finally {
      if (latestKey.current === captured) setLoading(false);
    }
  }
  // Online, the API's rows with what's waiting to sync over them. Offline or unreachable, everything on the phone.
  const onPhone = offline || failed,
    pending = new Set(b.state.outbox.flatMap((m) => (m.type === "save" ? [m.record.id] : []))),
    settled = settledRecords({ ...b.state, records: b.records }),
    local = onPhone ? settled : settled.filter((row) => pending.has(row.id)),
    fromApi = !onPhone && found?.key === key ? found.rows : [],
    rows = query ? searchRows(fromApi, local, deleted, query) : [],
    days = byDay(rows, timezone),
    waiting = !!query && !onPhone && found?.key !== key,
    label = (day: string) => day.slice(0, 4) === today.slice(0, 4) ? dayTitle(day, today)
      : keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return (
    <Screen title="Search" back>
      <Stack.Screen options={headerActions(<CareActions />)} />
      <HeaderSearch value={q} onChange={setQ} placeholder="Search everything" autoFocus />
      {/* Always one line, so going offline swaps its words and moves nothing below. */}
      <Copy kind="small" tone="muted">{offline ? "Offline. Searching what’s on this phone."
        : failed ? "Couldn’t reach Håfa. Searching what’s on this phone."
        : "Notes, questions, visits, logs, firsts and shots."}</Copy>
      {!query ? <Empty icon="search" title="Search everything" body="Find a note, a doctor question, a visit, a log, a first or a shot." />
        : waiting && !rows.length ? <Loading label="Searching…" />
        : rows.length ? days.map(({ day, rows: dayRows }) => (
          <View key={day} style={{ gap: 8 }}>
            <Copy kind="small" tone="muted">{label(day)}</Copy>
            <Grouped separatorInset={72}>
              {dayRows.map((row) => <RecordRow key={row.id} record={row} pending={pending.has(row.id)} />)}
            </Grouped>
          </View>
        ))
        : <Empty icon="search" title="No matches" body={onPhone ? "Nothing on this phone matches. Try again once you’re online." : "Try a different word."}
            action={<Button secondary title="Clear search" onPress={() => setQ("")} />} />}
      {!onPhone && found?.key === key && found.more && <Button secondary title="Load more matches" busy={loading} onPress={() => void loadMore()} />}
      <View style={{ height: 55 }} />
    </Screen>
  );
}
