import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import type { BabyRecord } from "@/lib/models";
import { ownUploads } from "../lib/family-access";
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
export default function Photos() {
  const b = useBaby(), c = useColors(), { child: childId } = useLocalSearchParams<{ child?: string }>(), deleted = useDeleted(),
    child = b.state.bootstrap?.children.find((one) => one.id === childId),
    [read, setRead] = useState<BabyRecord[]>(), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0),
    [type, setType] = useState<GalleryType>("all"), [source, setSource] = useState<GallerySource | "all">("all"), [shown, setShown] = useState(pageSize);
  useEffect(() => {
    if (!childId) return;
    let active = true;
    const lease = b.api.lease();
    setFailed(false);
    void allPages((page) => b.api.records({ files: true, child_id: childId, kinds: galleryKinds, ...page })).then((rows) => {
      b.api.assertLease(lease);
      if (active && b.current()) setRead(rows);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [childId, b.api, b.owner, b.state.bootstrap?.generation, attempt]);
  // With no signal, what's on this phone shows, and says so.
  const items = useMemo(() => galleryItems(mergeRows(read ?? [], b.records, deleted), b.state.bootstrap, childId ?? "", ownUploads(b.state)),
    [read, b.records, b.state.bootstrap, childId]);
  // Sorted once per choice, not as each tile learns its type, so nothing moves while the grid loads.
  const showing = useMemo(() => filterItems(items, type, source), [items, type, source]);
  const sources = (Object.keys(sourceWords) as GallerySource[]).filter((one) => items.some((item) => item.source === one));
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
    {!read && !failed && !items.length ? <Loading label="Looking for photos and papers…" />
      : !showing.length ? <Copy tone="muted">{items.length ? "Nothing here with this choice." : "No photos or papers yet. Photos on moments, milestones, diapers, concerns and the journal show here, with visit and hospital papers."}</Copy>
      : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {showing.slice(0, shown).map((item) => <PressTarget key={item.id} accessibilityRole="button"
          accessibilityLabel={`${isPaper(item) ? "Paper" : "Photo"} from ${sourceWords[item.source]}, ${friendlyDate(item.record.occurred_at.slice(0, 10))}`}
          onPress={() => router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source } })}
          style={{ width: "32%", aspectRatio: 1, borderRadius: 10, overflow: "hidden", backgroundColor: c.surface }}>
          <SavedThumb id={item.id} />
        </PressTarget>)}
      </View>}
    {showing.length > shown && <Button secondary title="Show more" onPress={() => setShown((n) => n + pageSize)} />}
  </Screen>;
}
