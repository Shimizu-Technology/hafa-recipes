import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import type { BabyRecord, DeviceState } from "@/lib/models";
import { ownUploads } from "../lib/family-access";
import { readAccessKey } from "../lib/changes";
import { knownNotPhoto } from "../lib/concerns";
import { recordDay } from "../lib/tracker";
import { filterItems, galleryItems, galleryKinds, isPaper, mergeRows, sourceWords, type GallerySource, type GalleryType } from "../lib/gallery";
import { allPages } from "../lib/use-events";
import { useDeleted } from "../lib/use-care-summary";
import { SavedThumb } from "@/components/saved-thumb";
import { Button, Copy, FilterChips, Loading, Notice, PressTarget, Screen, useColors } from "@/components/ui";

/** Enough to fill a small phone's screen a few times over. More load only when she asks, so no tile below is fetched. */
const pageSize = 24;

/**
 * One baby's Photos & papers (#990): what's saved on their entries, in one place, read only. The list is read from the
 * API, which leaves out what this account can't open, and every id is checked again here before a tile asks for it.
 * The rows stay in memory, so nothing new is kept on the phone.
 */
/**
 * What a read depended on: this baby, and each space's role and access version, including ones a /changes pass has seen.
 * When any of it moves (a parent takes a moment back from caregivers, #988), the rows read before stop counting in that
 * very render, so no tile mounts for an id that's no longer hers to open.
 */
const readKey = (state: Pick<DeviceState, "bootstrap" | "changes">, childId?: string) =>
  JSON.stringify([childId, readAccessKey(state.bootstrap), Object.entries(state.changes?.access ?? {}).sort()]);

export default function Photos() {
  const b = useBaby(), c = useColors(), { child: childId } = useLocalSearchParams<{ child?: string }>(), deleted = useDeleted(),
    bootstrap = b.state.bootstrap, child = bootstrap?.children.find((one) => one.id === childId),
    key = readKey(b.state, childId),
    [read, setRead] = useState<{ key: string; rows: BabyRecord[] }>(), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0),
    [type, setType] = useState<GalleryType>("all"), [chosen, setSource] = useState<GallerySource | "all">("all"), [shown, setShown] = useState(pageSize),
    [known, setKnown] = useState(0), rows = read?.key === key ? read.rows : undefined;
  useEffect(() => {
    if (!childId) return;
    let active = true;
    const lease = b.api.lease();
    setFailed(false);
    void allPages((page) => b.api.records({ files: true, child_id: childId, kinds: galleryKinds, ...page })).then((found) => {
      b.api.assertLease(lease);
      // A read that lands after what she may see moved is dropped, and the one started after the move is kept.
      if (active && b.current() && readKey(b.latest ? b.latest() : b.state, childId) === key) setRead({ key, rows: found });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [key, b.api, b.owner, bootstrap?.generation, b.changeTick, attempt]);
  // With no signal, what's on this phone shows, and says so.
  const items = useMemo(() => galleryItems(mergeRows(rows ?? [], b.records, deleted), bootstrap, childId ?? "", ownUploads(b.state, rows)),
    [rows, b.records, b.state, deleted, bootstrap, childId]);
  const sources = (Object.keys(sourceWords) as GallerySource[]).filter((one) => items.some((item) => item.source === one)),
    // A place that's gone (its last item deleted or taken back) shows everything again rather than an empty choice.
    source = chosen === "all" || sources.includes(chosen) ? chosen : "all";
  // Sorted once per choice, and again only when a tile turns out to be a file, not as each one loads.
  const showing = useMemo(() => filterItems(items, type, source), [items, type, source, known]);
  if (!child) return <Screen title="Photos & papers" back><Notice>This baby isn’t on this phone.</Notice></Screen>;
  return <Screen title="Photos & papers" subtitle={child.name} back>
    <View style={{ gap: 8 }}>
      {/* Capped, so at the largest text the grid still starts on a small phone's first screen. */}
      <FilterChips wrap maxFontSizeMultiplier={1.5} label="Show" value={type} onChange={(value) => { setType(value as GalleryType); setShown(pageSize); }} options={[
        { label: "All", value: "all" }, { label: "Photos", value: "photos" }, { label: "Papers", value: "papers" }]} />
      {sources.length > 1 && <FilterChips maxFontSizeMultiplier={1.5} label="From" value={source} onChange={(value) => { setSource(value as GallerySource | "all"); setShown(pageSize); }}
        options={[{ label: "Everywhere", value: "all" }, ...sources.map((one) => ({ label: sourceWords[one], value: one }))]} />}
    </View>
    {failed && <View style={{ gap: 8 }}>
      <Notice>{items.length ? "Showing what’s on this phone. Older photos and papers need a connection." : "Photos and papers need a connection to load."}</Notice>
      <Button secondary title="Try again" onPress={() => setAttempt((n) => n + 1)} />
    </View>}
    {!rows && !failed && !items.length ? <Loading label="Looking for photos and papers…" />
      : !showing.length ? <Copy tone="muted">{items.length ? "Nothing here with this choice." : "No photos or papers yet. Photos on moments, milestones, diapers, concerns and the journal show here, with visit and hospital papers."}</Copy>
      : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {showing.slice(0, shown).map((item) => <PressTarget key={item.id} accessibilityRole="button"
          accessibilityLabel={`${isPaper(item) ? "Paper" : "Photo"} from ${sourceWords[item.source]}, ${friendlyDate(recordDay(item.record.occurred_at, bootstrap?.profile.timezone))}`}
          onPress={() => router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source } })}
          style={{ width: "32%", aspectRatio: 1, borderRadius: 10, overflow: "hidden", backgroundColor: c.surface }}>
          <SavedThumb id={item.id} onKnown={() => { if (knownNotPhoto(item.id)) setKnown((n) => n + 1); }} />
        </PressTarget>)}
      </View>}
    {showing.length > shown && <Button secondary title="Show more" onPress={() => setShown((n) => n + pageSize)} />}
  </Screen>;
}
