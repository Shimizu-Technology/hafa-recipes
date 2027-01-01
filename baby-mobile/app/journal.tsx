import { useEffect, useReducer, useState } from "react";
import { Redirect, Stack, router, useLocalSearchParams } from "expo-router";
import { View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { useHistoryPage } from "../lib/use-history-page";
import { Button, Copy, FilterChips, Grouped, Empty, Loading, Notice, Row, Screen, useToast } from "@/components/ui";
import { HeaderSearch } from "@/components/header-search";
import { firstWords, writtenTitle } from "../lib/journal-title";
import { hasItsBox, withoutGoneVisit } from "../lib/visits";
import { concernLabel, isConcern } from "../lib/concerns";
import { isMoment, momentLabel } from "../lib/moments";
import { assignmentLabel } from "../lib/spaces";
import { writeFor, type EditRoute } from "../lib/entry-shape";
import { RecordRow } from "@/components/record-row";
import { ChildFilter, everyBaby } from "@/components/child-filter";
import { SyncStatus } from "@/components/sync-status";
import { LinkQuestions } from "@/components/visit-sections";
import { CareActions, HeaderIconButton, HeaderPill, headerActions } from "@/components/tab-stack";
import { careFilters } from "../lib/use-open-journal";
import { keepSearch, pruneSearches, searchScope, typedSearch } from "../lib/journal-search";
/** Journal is her writing only (D5). Care logs are their own page, in Tracker. */
const writingFilters = ["timeline", "writing", "journal", "question"];
export function JournalContent() {
  const params = useLocalSearchParams<{ filter?: string; at?: string; child?: string }>(), b = useBaby();
  // A child's home opens it on that child (#1206). One whose profile has gone, or who this account no longer sees, isn't guessed at.
  if (params.child && params.child !== everyBaby && !b.state.bootstrap?.children.some((one) => one.id === params.child)) {
    return <Screen title="Journal" back>
      <Stack.Screen options={headerActions(<CareActions />)} />
      <Notice>That baby’s profile is no longer available. Open Journal to see the entries you can still read.</Notice>
      <Button secondary title="Open Journal" onPress={() => router.replace({ pathname: "/journal", params: params.filter ? { filter: params.filter } : {} })} />
    </Screen>;
  }
  // Everything, chosen on a page opened for one baby, stays everyone's here, whoever is selected elsewhere.
  return <AvailableJournal scoped={params.child === everyBaby ? null : params.child || undefined} />;
}

function AvailableJournal({ scoped }: { scoped?: string | null }) {
  const params = useLocalSearchParams<{ filter?: string; at?: string; child?: string }>();
  const b = useBaby(), toast = useToast(), boot = b.state.bootstrap,
    // The baby this page shows: the one it was opened for, none when that's Everything, or the one selected everywhere.
    shown = scoped === undefined ? boot?.children.find((one) => one.id === b.state.selectedChild)?.id ?? null : scoped,
    // What she typed is kept for this account, session and scope (lib/journal-search.ts), so another baby's page, or this
    // one after its access changed, reads with its own search from its first render, not a step behind (#1206).
    scope = searchScope(b.owner, boot, shown, scoped === null, b.state.changes?.access),
    [, refreshSearch] = useReducer((revision: number) => revision + 1, 0),
    q = typedSearch(b.api, scope),
    [filter, setFilter] = useState(params.filter === "all" ? "writing" : params.filter && writingFilters.includes(params.filter) ? params.filter : "journal"),
    setQ = (text: string) => { keepSearch(b.api, scope, text); refreshSearch(); },
    // The filter goes in the route, so a reload or back finds it; it says nothing private.
    chooseFilter = (next: string) => { setFilter(next); router.setParams({ filter: next }); };
  useEffect(() => {
    if (params.filter === "all") setFilter("writing");
    else if (params.filter && writingFilters.includes(params.filter)) setFilter(params.filter);
  }, [params.filter, params.at]);
  useEffect(() => { pruneSearches(b.api, b.owner, boot, b.state.changes?.access); }, [b.api, b.owner, boot, b.state.changes?.access]);
  const { records, loading, historyError, refresh, more, retry, loadMore } = useHistoryPage(filter, q, shown);
  // With one baby there's nothing else she could be looking at. With several, the page says whose it is, or that it's everyone's.
  const babies = boot?.children ?? [], several = babies.length > 1,
    shownBaby = babies.find((child) => child.id === shown),
    whose = shownBaby ? `Entries for ${assignmentLabel(shownBaby, boot!)}, and those for no baby in particular.` : "Every baby’s entries, and those for no baby in particular.",
    // Write starts for the baby shown, and a draft already kept stays with the baby it was for.
    // Everything chosen on this page (null) says so to Write, so it doesn't start on the one Today shows.
    about = scoped !== undefined ? scoped : several ? shownBaby?.id ?? null : undefined,
    writing = (): EditRoute => writeFor<EditRoute>(filter === "question" ? { kind: "question" } : { kind: "journal", mode: "note" }, about);
  async function openDraft(draft: string, kind: string) {
    try {
      if (withoutGoneVisit(b.state, draft, b.records) !== b.state) await b.commit((state) => withoutGoneVisit(state, draft, b.records));
      router.push({ pathname: "/edit", params: { draft, kind } });
    } catch (e) { toast(messageFor(e)); }
  }
  const expecting = (shownBaby ? [shownBaby] : babies).some(child => child.due_date && !child.birth_date),
    importNotes = <Row title="Bring in pregnancy notes" detail="Paste, review, then save" icon="document-text-outline" onPress={() => router.push("/paste-visits")} />,
    large = useWindowDimensions().fontScale >= 1.5,
    openWrite = () => router.push({ pathname: "/edit", params: { ...writing() } }),
    // A pushed screen has no tab bar, so Add isn't there to write from; fold to a circle at large text beside Help.
    write = large ? <HeaderIconButton icon="create-outline" label="Write" onPress={openWrite} /> : <HeaderPill title="Write" onPress={openWrite} />;
  return (
    <Screen
      title="Journal"
      onRefresh={refresh}
      back
    >
      <Stack.Screen options={headerActions(<CareActions action={write} />)} />
      <HeaderSearch value={q} onChange={setQ} placeholder={large ? "Search Journal" : "Search notes and questions"} />
      <SyncStatus reserve snug="gap" />
      <ChildFilter scroll chosen={shown} onChoose={scoped !== undefined ? (id) => router.setParams({ child: id || everyBaby }) : undefined} />
      <FilterChips
        value={filter}
        label="Show"
        options={[
          { label: "Timeline", value: "timeline" },
          { label: "All writing", value: "writing" },
          { label: "Notes", value: "journal" },
          { label: "Doctor questions", value: "question" },
        ]}
        onChange={chooseFilter}
      />
      {expecting && importNotes}
      {/* A baby's page here still holds what she wrote for no baby in particular, and that's easy to miss. Always there with several, so a chip moves nothing. */}
      {several && <Copy kind="small" tone="muted">{whose}</Copy>}
      {filter === "question" && <Row title="Doctor summary" detail="One page with your questions, notes and daily totals"
        icon="document-text-outline" onPress={() => router.push({ pathname: "/doctor-summary", params: !shownBaby && (scoped === null || several) ? { choose: "1" } : { child: shownBaby?.id } })} />}
      {/* The next visit for the baby this page shows, or anyone's with Everything, as the chips change. */}
      {filter === "question" && <LinkQuestions rows={records} child={shownBaby?.id ?? null} />}
      {!!historyError && <>
        <Notice error>{historyError} Entries already on this device are shown below.</Notice>
        <Button secondary title="Try loading again" busy={loading} onPress={retry} />
      </>}
      {Object.entries(b.state.drafts)
        .filter(([key, d]) => !key.startsWith("chat:") && !hasItsBox(key, b.records, boot) && (d.kind === "journal" || d.kind === "question"))
        .map(([key, d]) => {
          // A concern's draft is one per baby, so it says whose, ahead of what she wrote. It's usually shared, not private.
          // With several babies, every draft says whose it is, since it opens for that baby whichever this page shows.
          const baby = isConcern(d) || several ? babies.find((child) => child.id === d.child_id) : undefined,
            whoseDraft = several && !isConcern(d) ? baby ? assignmentLabel(baby, boot!) : d.child_id ? "Profile no longer available" : "For me" : undefined,
            words = writtenTitle(d) || firstWords(d.body);
          return <Row
            key={key}
            title={isConcern(d) ? [concernLabel, baby ? assignmentLabel(baby, boot!) : d.child_id ? "Profile no longer available" : undefined].filter(Boolean).join(" · ") : isMoment(d) ? momentLabel : words || "Continue writing"}
            detail={isConcern(d) || isMoment(d) ? [words, whoseDraft, "Unfinished draft"].filter(Boolean).join(" · ") : [whoseDraft, "Unfinished draft"].filter(Boolean).join(" · ")}
            icon="pencil-outline"
            onPress={() => void openDraft(key, d.kind)}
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
          // Only over a journal that's been read and is empty, not one that couldn't load. Much sits above it here.
          tight
          drawing={q.trim() || filter === "question" || historyError ? undefined : "journal"}
          title={q.trim() ? "No matching entries" : filter === "question" ? "No doctor questions yet." : "A place for your own words."}
          body={q.trim() ? "Try a different phrase or clear your search." : filter === "question" ? "Write down what you want to ask, and bring it to your next visit." : "Write a thought, save a photo, or record something you want to ask about. It doesn’t have to be polished."}
          action={q.trim() ? <Button secondary title="Clear search" onPress={() => setQ("")} /> : undefined}
        />
      )}
      {more && <Button secondary title={q.trim() ? "Load more matches" : "Load older entries"} busy={loading} onPress={loadMore} />}
      {!expecting && importNotes}
      <View style={{ height: 55 }} />
    </Screen>
  );
}

/** An old link to Journal's care logs (`/journal?filter=care`, a feed or diaper filter) lands on Care logs. */
export default function Journal() {
  const { filter, child } = useLocalSearchParams<{ filter?: string; child?: string }>();
  return filter && careFilters.includes(filter) ? <Redirect href={{ pathname: "/care-logs", params: { filter, ...(child ? { child } : {}) } }} /> : <JournalContent />;
}
