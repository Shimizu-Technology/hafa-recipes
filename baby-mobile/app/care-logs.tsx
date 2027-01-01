import { useEffect, useState } from "react";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useHistoryPage } from "../lib/use-history-page";
import { careFilters } from "../lib/use-open-journal";
import { Button, Copy, FilterChips, Grouped, Empty, Loading, Notice, QuietRow, Screen } from "@/components/ui";
import { HeaderSearch } from "@/components/header-search";
import { RecordMenuRow } from "../components/row-menu";
import { DeleteQuestions } from "../components/record-menu";
import { ChildFilter, everyBaby } from "@/components/child-filter";
import { assignmentLabel } from "../lib/spaces";
import { SyncStatus } from "@/components/sync-status";
import { CareActions, headerActions } from "@/components/tab-stack";

const extraChips = [
  { label: "Medicine", value: "medicine" },
  { label: "Temperature", value: "temperature" },
  { label: "Pumping", value: "pumping" },
];
const extraEmpty: Record<string, [string, string]> = {
  medicine: ["No medicine logged yet", "Use Medicine in Add to log it."],
  temperature: ["No temperatures logged yet", "Use Temperature in Add to log it."],
  pumping: ["No pumping logged yet", "Use Pumping in Add to log it."],
};

const empty: Record<string, string> = {
  feeding: "No feeds logged yet", spit_up: "No spit-ups logged yet", diaper: "No diapers logged yet", sleep: "No sleep logged yet", contraction: "No contractions logged yet",
};
/** Every care log, newest first, with its own chips and search. Today and Tracker open it; Journal is her writing only (D5). */
export default function CareLogs() {
  const params = useLocalSearchParams<{ filter?: string; child?: string }>();
  const b = useBaby();
  if (params.child && params.child !== everyBaby && !b.state.bootstrap?.children.some(one => one.id === params.child)) {
    return <Screen title="Care logs" back>
      <Notice>That baby’s profile is no longer available. Open Care logs to see the profiles on this account.</Notice>
      <Button secondary title="Open Care logs" onPress={() => router.replace({ pathname: "/care-logs", params: { filter: params.filter } })} />
    </Screen>;
  }
  // Everything, chosen on a page opened for one baby, stays everyone's here, whoever is selected elsewhere (#1206).
  return <AvailableCareLogs scoped={params.child === everyBaby ? null : params.child || undefined} filter={params.filter} />;
}

function AvailableCareLogs({ scoped, filter: requested }: { scoped?: string | null; filter?: string }) {
  const b = useBaby(),
    children = b.state.bootstrap?.children ?? [],
    selected = children.find(one => one.id === b.state.selectedChild)?.id,
    child = scoped !== undefined ? scoped : selected ?? (children.length === 1 ? children[0].id : null),
    shownBaby = children.length > 1 ? children.find(one => one.id === child) : undefined,
    [filter, setFilter] = useState(requested && careFilters.includes(requested) ? requested : "care"),
    [q, setQ] = useState("");
  useEffect(() => { if (requested && careFilters.includes(requested)) setFilter(requested); }, [requested]);
  const { records, loading, historyError, refresh, more, retry, loadMore } = useHistoryPage(filter, q, child);
  return (
    <Screen title="Care logs" onRefresh={refresh} back>
      <Stack.Screen options={headerActions(<CareActions />)} />
      <HeaderSearch value={q} onChange={setQ} placeholder="Search care logs" />
      <SyncStatus reserve snug="gap" />
      {/* A log deleted from its long press that the other phone changed first asks here. */}
      <DeleteQuestions />
      <ChildFilter scroll chosen={scoped} onChoose={scoped !== undefined ? (id) => router.setParams({ child: id || everyBaby }) : undefined} />
      {/* Several babies: whose logs these are, or that they're every baby's. The same line either way, so a chip moves nothing. */}
      {children.length > 1 && <Copy kind="small" tone="muted">{shownBaby ? `Care logs for ${assignmentLabel(shownBaby, b.state.bootstrap!)}.` : "Every baby’s care logs."}</Copy>}
      <FilterChips
        value={filter}
        label="Show"
        options={[
          { label: "All care", value: "care" },
          { label: "Feeds", value: "feeding" },
          { label: "Spit-ups", value: "spit_up" },
          { label: "Diapers", value: "diaper" },
          { label: "Sleep", value: "sleep" },
          { label: "Contractions", value: "contraction" },
          ...extraChips.filter(({ value }) => value === filter || b.records.some(row => row.kind === value)),
        ]}
        onChange={setFilter}
      />
      {/* The same page Tracker opens, for the baby shown here. Under the chips, so it never moves as they change. */}
      <QuietRow title="Doctor summary" detail="One page to bring to an appointment" onPress={() => router.push({ pathname: "/doctor-summary", params: !child && (scoped === null || children.length > 1) ? { choose: "1" } : { child: child ?? undefined } })} />
      {!!historyError && <>
        <Notice error>{historyError} Logs already on this device are shown below.</Notice>
        <Button secondary title="Try loading again" busy={loading} onPress={retry} />
      </>}
      {loading && !records.length ? <Loading label="Loading care logs…" /> : records.length ? (
        <Grouped separatorInset={72}>
          {records.map((r) => (
            <RecordMenuRow key={r.id} record={r} pending={b.state.outbox.some((m) => m.type === "save" && m.record.id === r.id)} />
          ))}
        </Grouped>
      ) : (
        <Empty
          icon="time-outline"
          title={q.trim() ? "No matching logs" : extraEmpty[filter]?.[0] ?? empty[filter] ?? "No care logged yet"}
          body={q.trim() ? "Try a different phrase or clear your search." : filter === "spit_up" ? "Use Spit-up in Add or open a feed to log what happened." : extraEmpty[filter]?.[1] ?? "Log a feed, sleep or diaper from Today. Your care logs will be here."}
          action={q.trim() ? <Button secondary title="Clear search" onPress={() => setQ("")} />
            : filter !== "care" ? <Button secondary title="Show all care" onPress={() => setFilter("care")} /> : undefined}
        />
      )}
      {more && <Button secondary title={q.trim() ? "Load more matches" : "Load older logs"} busy={loading} onPress={loadMore} />}
      {/* Visits aren't care logs: past checkups, and the pregnancy's, are on their own page. */}
      <QuietRow title="Well visits & shots" detail="Past visits, including pregnancy" onPress={() => router.push({ pathname: "/well-visits", params: child ? { child } : {} })} />
      <View style={{ height: 55 }} />
    </Screen>
  );
}
