import { useEffect, useState } from "react";
import { Redirect, Stack, router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useHistoryPage } from "../lib/use-history-page";
import { Button, Copy, HeaderAction, FilterChips, Grouped, Empty, Loading, Notice, Row, Screen } from "@/components/ui";
import { HeaderSearch } from "@/components/header-search";
import { firstWords, writtenTitle } from "../lib/journal-title";
import { concernLabel, isConcern } from "../lib/concerns";
import { isMoment, momentLabel } from "../lib/moments";
import { babyLabel } from "../lib/spaces";
import { RecordRow } from "@/components/record-row";
import { ChildFilter } from "@/components/child-filter";
import { SyncStatus } from "@/components/sync-status";
import { LinkQuestions } from "@/components/visit-sections";
import { headerActions } from "@/components/tab-stack";
import { careFilters } from "../lib/use-open-journal";
/** Journal is her writing only (D5). Care logs are their own page, in Tracker. */
const writingFilters = ["timeline", "writing", "journal", "question"];
export function JournalContent() {
  const params = useLocalSearchParams<{ filter?: string; at?: string }>();
  const b = useBaby(),
    [filter, setFilter] = useState(params.filter && writingFilters.includes(params.filter) ? params.filter : "journal"),
    [q, setQ] = useState("");
  useEffect(() => {
    if (params.filter === "all") setFilter("writing");
    else if (params.filter && writingFilters.includes(params.filter)) setFilter(params.filter);
  }, [params.filter, params.at]);
  const { records, loading, historyError, refresh, more, retry, loadMore } = useHistoryPage(filter, q);
  // With one baby there's nothing else she could be looking at.
  const shownBaby = (b.state.bootstrap?.children.length ?? 0) > 1 ? b.state.bootstrap!.children.find((child) => child.id === b.state.selectedChild) : undefined;
  const write = <HeaderAction title="Write" onPress={() => router.push({ pathname: "/edit", params: filter === "question" ? { kind: "question" } : { kind: "journal", mode: "note" } })} />;
  return (
    <Screen
      title="Journal"
      onRefresh={refresh}
      back
      // A pushed screen has no tab bar, so Add isn't there to write from.
      action={write}
    >
      <Stack.Screen options={headerActions(write)} />
      <HeaderSearch value={q} onChange={setQ} placeholder="Search notes and questions" />
      <SyncStatus reserve />
      <ChildFilter scroll />
      <FilterChips
        value={filter}
        label="Show"
        options={[
          { label: "Timeline", value: "timeline" },
          { label: "All writing", value: "writing" },
          { label: "Notes", value: "journal" },
          { label: "Doctor questions", value: "question" },
        ]}
        onChange={setFilter}
      />
      <Row title="Bring in pregnancy notes" detail="Paste, review, then save" icon="document-text-outline" onPress={() => router.push("/paste-visits")} />
      {/* A baby's page here still holds what she wrote for no baby in particular, and that's easy to miss. */}
      {!!shownBaby && <Copy kind="small" tone="muted">{`${shownBaby.name.trim() || "This baby"}’s entries, and those for no baby in particular.`}</Copy>}
      {filter === "question" && <Row title="Doctor summary" detail="One page with your questions, notes and daily totals"
        icon="document-text-outline" onPress={() => router.push({ pathname: "/doctor-summary", params: { child: b.state.selectedChild ?? undefined } })} />}
      {filter === "question" && <LinkQuestions rows={records} />}
      {!!historyError && <>
        <Notice error>{historyError} Entries already on this device are shown below.</Notice>
        <Button secondary title="Try loading again" busy={loading} onPress={retry} />
      </>}
      {Object.entries(b.state.drafts)
        .filter(([key, d]) => !key.startsWith("chat:") && (d.kind === "journal" || d.kind === "question"))
        .map(([key, d]) => {
          // A concern's draft is one per baby, so it says whose, ahead of what she wrote. It's usually shared, not private.
          const baby = isConcern(d) ? b.state.bootstrap?.children.find((child) => child.id === d.child_id) : undefined,
            words = writtenTitle(d) || firstWords(d.body);
          return <Row
            key={key}
            title={isConcern(d) ? [concernLabel, baby && babyLabel(baby, b.state.bootstrap)].filter(Boolean).join(" · ") : isMoment(d) ? momentLabel : words || "Continue writing"}
            detail={isConcern(d) || isMoment(d) ? [words, "Unfinished draft"].filter(Boolean).join(" · ") : "Unfinished draft"}
            icon="pencil-outline"
            onPress={() => router.push({ pathname: "/edit", params: { draft: key, kind: d.kind } })}
          />;
        })}
      {loading && !records.length ? <Loading label="Loading your journal…" /> : records.length ? (
        <Grouped separatorInset={72}>
          {records.map((r) => (
            <RecordRow
              key={r.id}
              record={r}
              pending={b.state.outbox.some((m) => m.type === "save" && m.record.id === r.id)}
            />
          ))}
        </Grouped>
      ) : (
        <Empty
          icon="book-outline"
          title={q.trim() ? "No matching entries" : filter === "question" ? "No doctor questions yet." : "A place for your own words."}
          body={q.trim() ? "Try a different phrase or clear your search." : filter === "question" ? "Write down what you want to ask, and bring it to your next visit." : "Write a thought, save a photo, or record something you want to ask about. It doesn’t have to be polished."}
          action={q.trim() ? <Button secondary title="Clear search" onPress={() => setQ("")} /> : undefined}
        />
      )}
      {more && <Button secondary title={q.trim() ? "Load more matches" : "Load older entries"} busy={loading} onPress={loadMore} />}
      <View style={{ height: 55 }} />
    </Screen>
  );
}

/** An old link to Journal's care logs (`/journal?filter=care`, a feed or diaper filter) lands on Care logs. */
export default function Journal() {
  const { filter } = useLocalSearchParams<{ filter?: string }>();
  return filter && careFilters.includes(filter) ? <Redirect href={{ pathname: "/care-logs", params: { filter } }} /> : <JournalContent />;
}
