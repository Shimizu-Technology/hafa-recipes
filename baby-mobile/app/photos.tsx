import { useMemo, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import { knownNotPhoto } from "../lib/concerns";
import { recordDay } from "../lib/tracker";
import { filterItems, isPaper, sourceWords, type GallerySource, type GalleryType } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { useAddPhotos } from "../lib/use-today-photos";
import { canChangeBaby } from "../lib/spaces";
import { SavedThumb } from "@/components/saved-thumb";
import { Button, Copy, FilterChips, Grouped, Loading, Notice, PressTarget, Row, Screen, useColors, useToast } from "@/components/ui";

/** Enough to fill a small phone's screen a few times over. More load only when she asks, so no tile below is fetched. */
const pageSize = 24;

/** One baby's Photos & papers (#990): what's saved on their entries, in one place, read only (`useGallery`). */
export default function Photos() {
  const b = useBaby(), c = useColors(), toast = useToast(), add = useAddPhotos(), { child: childId } = useLocalSearchParams<{ child?: string }>(),
    bootstrap = b.state.bootstrap, child = bootstrap?.children.find((one) => one.id === childId),
    { rows, failed, items, retry } = useGallery(childId),
    [type, setType] = useState<GalleryType>("all"), [chosen, setSource] = useState<GallerySource | "all">("all"), [shown, setShown] = useState(pageSize),
    [known, setKnown] = useState(0);
  const sources = (Object.keys(sourceWords) as GallerySource[]).filter((one) => items.some((item) => item.source === one)),
    // A place that's gone (its last item deleted or taken back) shows everything again rather than an empty choice.
    source = chosen === "all" || sources.includes(chosen) ? chosen : "all";
  // Sorted once per choice, and again only when a tile turns out to be a file, not as each one loads.
  const showing = useMemo(() => filterItems(items, type, source), [items, type, source, known]);
  if (!child) return <Screen title="Photos & papers" back><Notice>This baby isn’t on this phone.</Notice></Screen>;
  return <Screen title="Photos & papers" subtitle={child.name} back>
    {/* Always here, so nothing above the grid arrives once photos load. A moment is a parent's to keep, so only they add. */}
    <Grouped>
      {canChangeBaby(bootstrap, child) && <Row title="Add photos" detail="Pick a few, add a line if you like, and Save" icon="camera-outline"
        onPress={() => add(child.id, false, toast)} />}
      <Row title="Choose photos for Today" detail="A few to show under the date" icon="albums-outline"
        onPress={() => router.push({ pathname: "/today-photos", params: { child: child.id } })} />
    </Grouped>
    <View style={{ gap: 8 }}>
      {/* Capped, so at the largest text the grid still starts on a small phone's first screen. */}
      <FilterChips wrap maxFontSizeMultiplier={1.5} label="Show" value={type} onChange={(value) => { setType(value as GalleryType); setShown(pageSize); }} options={[
        { label: "All", value: "all" }, { label: "Photos", value: "photos" }, { label: "Papers", value: "papers" }]} />
      {sources.length > 1 && <FilterChips maxFontSizeMultiplier={1.5} label="From" value={source} onChange={(value) => { setSource(value as GallerySource | "all"); setShown(pageSize); }}
        options={[{ label: "Everywhere", value: "all" }, ...sources.map((one) => ({ label: sourceWords[one], value: one }))]} />}
    </View>
    {failed && <View style={{ gap: 8 }}>
      <Notice>{items.length ? "Showing what’s on this phone. Older photos and papers need a connection." : "Photos and papers need a connection to load."}</Notice>
      <Button secondary title="Try again" onPress={retry} />
    </View>}
    {!rows && !failed && !items.length ? <Loading label="Looking for photos and papers…" />
      : !showing.length ? <Copy tone="muted">{items.length ? "Nothing here with this choice." : "No photos or papers yet. Photos on moments, milestones, diapers, concerns and the journal show here, with visit and hospital papers."}</Copy>
      : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {showing.slice(0, shown).map((item) => <PressTarget key={item.id} accessibilityRole="button"
          accessibilityLabel={`${isPaper(item) ? "Paper" : "Photo"} from ${sourceWords[item.source]}, ${friendlyDate(recordDay(item.record.occurred_at, bootstrap?.profile.timezone))}`}
          onPress={() => router.push({ pathname: "/photo", params: { id: item.id, record: item.record.id, kind: item.record.kind, source: item.source, child: child.id } })}
          style={{ width: "32%", aspectRatio: 1, borderRadius: 10, overflow: "hidden", backgroundColor: c.surface }}>
          <SavedThumb id={item.id} onKnown={() => { if (knownNotPhoto(item.id)) setKnown((n) => n + 1); }} />
        </PressTarget>)}
      </View>}
    {showing.length > shown && <Button secondary title="Show more" onPress={() => setShown((n) => n + pageSize)} />}
  </Screen>;
}
