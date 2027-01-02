import { useEffect, useMemo, useRef, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord } from "@/lib/models";
import { useLibraryHistory } from "@/lib/use-library-history";
import { changeCategory } from "@/lib/categories";
import { replaceRecord } from "@/lib/outbox";
import { journalHome } from "../../../lib/use-open-journal";
import { askV2Active } from "@/lib/ask-sources";
import { Button, Card, FilterChips, Grouped, Copy, Empty, Loading, Notice, QuietRow, Row, Screen, useToast } from "@/components/ui";
import { SavedSelection } from "@/components/saved-post-row";
import { RecordRow } from "@/components/record-row";
import { SyncStatus } from "@/components/sync-status";
import { ChildFilter } from "@/components/child-filter";
import { CategoryPicker } from "@/components/category-picker";
import { ImportUpdates } from "@/components/import-updates";
import { OrganizeWaiting } from "../../../components/organize-waiting";
import { HeaderSearch } from "@/components/header-search";
import { Swell } from "@/components/motion";
import { HeaderIconButton, HeaderPill, TabActions, headerActions } from "@/components/tab-stack";
import { Disclosure } from "@/components/disclosure";
import { SuggestionLine } from "@/components/tips";
import { byStart, profileToday, timingChild, timingContext } from "@/lib/timing";
import { beyondShelves, nowShelfTitle, savedSections, withLoaded, withSynced } from "../../../lib/saved-sections";
import { NowShelf, SavedSections } from "../../../components/saved-sections";
import { acceptMessage, acceptSuggestions, createsCategory, decidable, decisionError, dismissMessage, dismissSuggestion, needsAnotherCategory,
  restoreSuggestion, undoAccepted, undoMessage, type AcceptOutcome } from "@/lib/suggestions";

export default function Library() {
  const b = useBaby();
  // At the largest text the pill becomes an icon, as on Ask, so the word Help, Select and the account fit beside the title on an SE.
  const { fontScale } = useWindowDimensions(), large = fontScale >= 1.5;
  const [q, setQ] = useState(""), [opened, setOpened] = useState<{ childId: string | null; ids: Set<string>; from: string } | null>(null), [view, setView] = useState("all"), [collection, setCollection] = useState("");
  const [selecting, setSelecting] = useState(false), [selected, setSelected] = useState<string[]>([]);
  const [organizing, setOrganizing] = useState(false), [error, setError] = useState("");
  const [lastChange, setLastChange] = useState<{ record: BabyRecord; added: string[] } | null>(null);
  const [undoing, setUndoing] = useState(false), undoBusy = useRef(false), [scan, setScan] = useState(0);
  const toast = useToast(), [deciding, setDeciding] = useState(""), decidingRef = useRef(false),
    [chooseFor, setChooseFor] = useState<string[]>([]), params = useLocalSearchParams<{ view?: string; at?: string }>();
  const today = profileToday(new Date(), b.state.bootstrap?.profile.timezone), tipsChild = timingChild(b.state, today),
    context = timingContext(tipsChild, today), timedView = view === "now" || view === "upcoming",
    timed = timedView && tipsChild && context ? { mode: view, childId: tipsChild.id, context } as const : undefined;
  useEffect(() => { if (params.view && ["inbox", "all", "now", "upcoming", "categories"].includes(params.view)) chooseView(params.view); },
    [params.view, params.at]);
  // For now and Coming up need a current week or age; without one (a past due date, a removed child) show everything.
  useEffect(() => { if (timedView && !context) chooseView("all"); }, [timedView, !!context]);
  useEffect(() => { setOpened(null); }, [b.state.selectedChild]);
  const history = useLibraryHistory({ kind: "source", childId: b.state.selectedChild, query: q,
    collectionId: collection || undefined, uncategorized: view === "inbox", timing: timed });
  const rows = timed?.mode === "upcoming" ? [...history.rows].sort(byStart(timed.context.stage)) : history.rows,
    // A post with an unsynced save keeps its suggestion until the save reaches the server.
    suggested = view === "inbox" && !collection ? rows.filter((row) => decidable(b.state, row)) : [];
  // All saved reads as shelves: what's for this week, then each category, then what isn't sorted. Search and the other
  // chips keep the flat list. Select keeps whichever is showing, with each row a checkbox at its own size (UI-07).
  const shelves = view === "all" && !collection && !q && !!rows.length,
    now = useLibraryHistory({ kind: "source", childId: b.state.selectedChild, query: "",
      timing: tipsChild && context ? { mode: "now", childId: tipsChild.id, context } : undefined }, shelves && !!context);
  const categories = useLibraryHistory({ kind: "collection", childId: null, query: "" }),
    knownCategories = [...categories.rows, ...b.records.filter((row) => row.kind === "collection")];
  const category = categories.rows.find((r) => r.id === collection);
  // What this phone holds and the first page. Once More posts is open, an older post that loads joins the list at the
  // bottom and no shelf, so nothing above Load more moves (UI-07). New and synced posts still go to their shelf.
  const before = opened?.childId === b.state.selectedChild ? opened : null, everything = useMemo(() => withLoaded(b.records, history.rows), [b.records, history.rows]),
    held = useMemo(() => before ? everything.filter((row) => row.kind !== "source" || before.ids.has(row.id) || row.occurred_at > before.from) : everything, [everything, before]),
    grouped = useMemo(() => savedSections(held, categories.rows, b.state.selectedChild), [held, categories.rows, b.state.selectedChild]),
    // Shelves show the newest few of each; the rest are one tap away under them, older ones included.
    byTopic = shelves && !!grouped.sections.length, oldest = history.rows.reduce((end, row) => row.occurred_at < end ? row.occurred_at : end, history.rows[0]?.occurred_at ?? ""),
    listed = useMemo(() => withSynced(history.rows, everything, b.state.selectedChild, before?.from ?? oldest), [history.rows, everything, b.state.selectedChild, before?.from, oldest]),
    rest = useMemo(() => beyondShelves(grouped, listed), [grouped, listed]),
    offersRest = byTopic && !before && (!!rest.length || (history.more && !history.loading && !history.error)),
    pendingIds = new Set(b.state.outbox.flatMap((m) => m.type === "save" ? [m.record.id] : [])), pending = (id: string) => pendingIds.has(id);
  const drafts = Object.entries(b.state.drafts).filter(([, d]) => d.kind === "source" &&
    (d.title.trim() || d.body.trim() || d.data.url || d.files.length));
  function chooseView(value: string) {
    setView(value); setOpened(null); setCollection(""); setSelected([]); setSelecting(false); setError(""); setChooseFor([]);
  }
  /** The shelves as they are now, with everything loaded so far. */
  const shelvesNow = () => ({ childId: b.state.selectedChild, ids: new Set(everything.map((row) => row.id)), from: oldest });
  function openCategory(id: string) {
    chooseView("categories"); setCollection(id);
  }
  function toggle(id: string) {
    setSelected((ids) => ids.includes(id) ? ids.filter((value) => value !== id) : ids.length < 100 ? [...ids, id] : ids);
  }
  async function categorized(record: BabyRecord, added: string[]) {
    try {
      await b.commit((s) => ({ ...s, records: replaceRecord(s.records, record) }));
      setOrganizing(false); setSelecting(false); setSelected([]); setChooseFor([]); setError("");
      // An older post she just filed shows on its shelf.
      setOpened((current) => current && shelvesNow());
      history.refresh(); categories.refresh();
      setLastChange({ record, added });
    } catch (failure) { setError(messageFor(failure)); }
  }
  async function undoCategory() {
    if (!lastChange || undoBusy.current) return;
    const change = lastChange;
    undoBusy.current = true; setUndoing(true); setError("");
    try {
      const result = await changeCategory(b.api, change.record.id, change.added, b.state.bootstrap!.generation, "remove");
      await b.commit((s) => ({ ...s, records: replaceRecord(s.records, result.record) }));
      history.refresh(); categories.refresh();
      setLastChange((current) => current === change ? null : current);
    } catch (failure) { setError(messageFor(failure)); }
    finally { undoBusy.current = false; setUndoing(false); }
  }
  /** One decision at a time; the ref stops a double tap before the busy state renders. */
  async function decide(key: string, action: () => Promise<void>) {
    if (decidingRef.current) return;
    decidingRef.current = true; setDeciding(key); setError(""); setChooseFor([]);
    try { await action(); } finally { decidingRef.current = false; setDeciding(""); history.refresh(); categories.refresh(); }
  }
  function undo(outcome: AcceptOutcome) {
    return decide("undo", async () => {
      const result = await undoAccepted(b, outcome);
      toast(undoMessage(result), result.remaining ? { label: "Try again", onPress: () => undo(result.remaining!) } : undefined);
    });
  }
  function accept(sources: BabyRecord[], key: string) {
    return decide(key, async () => {
      try {
        const outcome = await acceptSuggestions(b, sources);
        if (outcome.full.length) setChooseFor(outcome.full.map((item) => item.record_id));
        toast(acceptMessage(outcome), outcome.accepted.length ? { label: "Undo", onPress: () => undo(outcome) } : undefined);
      } catch (failure) {
        setError(decisionError(failure));
        if (needsAnotherCategory(failure)) setChooseFor(sources.map((row) => row.id));
      }
    });
  }
  function dismiss(source: BabyRecord) {
    return decide(source.id, async () => {
      try {
        const { status, before } = await dismissSuggestion(b, source);
        toast(dismissMessage(status), before ? { label: "Undo", onPress: async () => {
          try { await restoreSuggestion(b, source.id, before); } catch (failure) { toast(decisionError(failure)); }
          finally { history.refresh(); }
        } } : undefined);
      } catch (failure) { setError(decisionError(failure)); }
    });
  }
  const listingCategories = view === "categories" && !collection;
  return <Screen title="Saved"
    onRefresh={() => { setOpened(null); history.refresh(); categories.refresh(); setScan((n) => n + 1); }}
    footer={selecting ? <Button title={`Choose category · ${selected.length} selected`} disabled={!selected.length}
      onPress={() => setOrganizing(true)} /> : lastChange ? <Swell key={`${lastChange.record.id}:${lastChange.added.join(",")}`}><Card tone="soft">
      <Copy lines={2}>Saved to {lastChange.record.title}.</Copy>
      {lastChange.added.length > 0 && <Button secondary title="Undo category change" busy={undoing} onPress={() => void undoCategory()} />}
      <Button variant="ghost" title="Dismiss confirmation" disabled={undoing} onPress={() => setLastChange(null)} />
    </Card></Swell> : undefined}>
    <Stack.Screen options={headerActions(<TabActions action={large
      ? <HeaderIconButton icon={selecting ? "close" : "checkmark-circle-outline"} label={selecting ? "Cancel" : "Select"}
        disabled={listingCategories || !history.rows.length} onPress={() => { setSelecting(!selecting); setSelected([]); }} />
      : <HeaderPill title={selecting ? "Cancel" : "Select"}
        disabled={listingCategories || !history.rows.length} onPress={() => { setSelecting(!selecting); setSelected([]); }} />} />)} />
    {/* The sync line's room is kept, tight under search, so organizing's "syncing" never moves the card she tapped. */}
    <HeaderSearch value={q} onChange={(value) => { setQ(value); setOpened(null); }} placeholder="Search Saved" />
    <SyncStatus reserve snug="gap" />
    <ChildFilter scroll />
    <FilterChips value={collection ? `topic:${collection}` : view} label="Saved" options={[
      { label: "All saved", value: "all" },
      ...(context ? [{ label: "For now", value: "now" }, { label: "Coming up", value: "upcoming" }] : []),
      { label: "Needs a category", value: "inbox" },
      // Her own topics come next, one tap each; the last chip lists them with counts for editing.
      ...categories.rows.map((row) => ({ label: row.title, value: `topic:${row.id}` })),
      { label: "Categories", value: "categories", icon: "folder-outline" as const },
    ]} onChange={(value) => value.startsWith("topic:") ? openCategory(value.slice(6)) : chooseView(value)} />
    {!!error && <Notice error>{error}</Notice>}
    {/* Posts saved while automatic organizing was off, or whose read failed: one tap reads them all. It stays put, only
      resting, while she selects, so the list under it doesn't jump when Select is tapped. */}
    {!q && !collection && (view === "all" || view === "inbox") && <OrganizeWaiting scan={scan} disabled={selecting} />}
    {chooseFor.length > 0 && !organizing && <Button secondary title="Choose another category" icon="folder-outline"
      onPress={() => { setSelected(chooseFor); setOrganizing(true); }} />}
    {listingCategories ? <>
      {categories.rows.map((r) => <Row key={r.id} title={r.title} detail={(r.data.record_ids?.length ?? 0) === 1 ? "1 saved item" : `${r.data.record_ids?.length ?? 0} saved items`}
        icon="folder-outline" onPress={() => openCategory(r.id)} />)}
      {!categories.rows.length && !categories.loading && <Copy tone="muted">Select saved items to create your first category.</Copy>}
      {categories.loading && <Loading label="Loading categories…" />}
      {!!categories.error && <><Notice error>{categories.error}</Notice><Button secondary title="Try loading categories again" onPress={categories.refresh} /></>}
      {categories.more && <Button secondary title="Load more categories" busy={categories.loading} onPress={() => void categories.loadMore()} />}
      <Button secondary title="Organize Saved" onPress={() => chooseView("all")} />
    </> : <>
      {category && <Button variant="ghost" title={`Edit category: ${category.title}`} icon="pencil-outline"
        onPress={() => router.push({ pathname: "/edit", params: { kind: "collection", id: category.id } })} />}
      {category && askV2Active(b.state.bootstrap) && <Button variant="ghost" title="Ask about this category" icon="sparkles-outline"
        onPress={() => router.push({ pathname: "/ask-entry", params: { record_id: category.id } })} />}
      {!!history.error && <><Notice error>{history.error} What you saved on this device is still here.</Notice>
        <Button secondary title="Try loading posts again" onPress={history.refresh} busy={history.loading} /></>}
      {suggested.length > 0 && <Button secondary icon="checkmark-done-outline" busy={deciding === "all"} disabled={!!deciding || selecting}
        title={suggested.length === 1 ? "Accept suggestion" : `Accept all ${suggested.length} suggestions`}
        onPress={() => void accept(suggested, "all")} />}
      {/* Resting while she selects, as Organize does: its covers open posts, and it stays put so nothing under it moves.
          Outside the selection, so it draws no ticks, and VoiceOver skips it until she's done. */}
      {shelves && !!context && <View pointerEvents={selecting ? "none" : "auto"} style={{ opacity: selecting ? 0.4 : 1 }}
        accessibilityElementsHidden={selecting} importantForAccessibility={selecting ? "no-hide-descendants" : "auto"}>
        <NowShelf title={nowShelfTitle(context, tipsChild, today)} rows={now.rows} count={now.rows.length} pending={pending}
          onSeeAll={() => chooseView("now")} />
      </View>}
      <SavedSelection.Provider value={selecting ? { selected, toggle } : null}>
      {history.loading && !rows.length ? <Loading label="Loading Saved…" /> : byTopic ? <>
        {/* A section's See all and Sort do nothing while she selects, so a stray tap can't drop what she's ticked. */}
        <SavedSections sections={grouped.sections} unsorted={grouped.unsorted} pending={pending} onOpenCategory={selecting ? () => undefined : openCategory}
          onSeeUnsorted={selecting ? () => undefined : () => chooseView("inbox")} extra={(record) => decidable(b.state, record) && <SuggestionLine record={record} busy={!!deciding || selecting}
            isNew={createsCategory(record.data.suggested_category!, knownCategories)}
            onAccept={() => void accept([record], record.id)} onDismiss={() => void dismiss(record)} />} />
        {!!before && !!rest.length && <View style={{ gap: 10 }}>
          <Copy kind="heading">More posts</Copy>
          <Grouped separatorInset={fontScale >= 2 ? 16 : 94}>{rest.map((record) => <RecordRow key={record.id} record={record} pending={pending(record.id)} />)}</Grouped>
        </View>}
        {offersRest && <Button secondary title="Show more posts" onPress={() => {
          setOpened(shelvesNow());
          if (!rest.length) void history.loadMore();
        }} />}
      </> : rows.length ? (
        <Grouped separatorInset={94}>
          {rows.map((record) => <View key={record.id}>
            <RecordRow record={record} pending={b.state.outbox.some((m) => m.type === "save" && m.record.id === record.id)} />
            {view === "inbox" && decidable(b.state, record) && <SuggestionLine record={record} busy={!!deciding || selecting}
              isNew={createsCategory(record.data.suggested_category!, knownCategories)}
              onAccept={() => void accept([record], record.id)} onDismiss={() => void dismiss(record)} />}
          </View>)}
        </Grouped>
      ) : <Empty drawing={q || view === "all" ? "saved" : undefined} title={q ? "No matching posts" : view === "now" ? "Nothing for right now yet" : view === "upcoming" ? "Nothing coming up yet"
        : view === "inbox" ? "You’re caught up." : "Tips you save from TikTok and other apps land here"}
        body={q ? "Try another phrase. Search includes text inside what you saved." : timed
          ? "Saved tips that mention a pregnancy week or a child’s age show up here. You can add timing to any saved item."
          : view === "inbox"
          ? "New saves stay here until you choose a category. Your organized posts are in All saved."
          : "In TikTok, Instagram or any app, tap Share and choose Håfa Baby. Or paste a link. You can sort it into a category later."}
        action={<Button secondary title={view === "inbox" ? "See all Saved" : "Save a post"}
          onPress={() => view === "inbox" ? chooseView("all") : router.push({ pathname: "/edit", params: { kind: "source" } })} />} />}
      </SavedSelection.Provider>
      {history.more && !history.error && (!byTopic || !!before) && <Button secondary title="Load more posts" busy={history.loading} onPress={() => void history.loadMore()} />}
      {selecting && <Copy kind="small" tone="muted">Select up to 100 posts. Your selection stays while you choose a category.</Copy>}
    </>}
    <ImportUpdates />
    {drafts.length > 0 && <Disclosure title={`Unfinished drafts · ${drafts.length}`}>
      {drafts.map(([key, draft]) => <Row key={key} title={draft.title || "Continue your draft"} detail="Saved privately on this device"
        icon="pencil-outline" onPress={() => router.push({ pathname: "/edit", params: { draft: key, kind: "source" } })} />)}
    </Disclosure>}
    {/* Posts live here and her own writing doesn't, so someone looking for it in Saved can still get there. */}
    {!selecting && <QuietRow title="Your journal" detail="Your own entries and doctor questions are kept there" onPress={() => router.push(journalHome())} />}
    {organizing && <CategoryPicker sourceIds={selected} onClose={() => setOrganizing(false)} onSaved={(r, ids) => void categorized(r, ids)} />}
  </Screen>;
}
