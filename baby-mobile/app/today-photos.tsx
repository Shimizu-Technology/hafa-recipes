import { useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { friendlyDate } from "@/lib/care-format";
import { messageFor } from "@/lib/models";
import { knownNotPhoto } from "../lib/concerns";
import { recordDay } from "../lib/tracker";
import { sourceWords } from "../lib/gallery";
import { useGallery } from "../lib/use-gallery";
import { canShow, chosenFor, chosenPhotos, maxTodayPhotos, withChosen } from "../lib/today-photos";
import { SavedThumb } from "@/components/saved-thumb";
import { Button, Copy, Icon, Loading, Notice, PressTarget, Screen, useColors, useToast } from "@/components/ui";

/**
 * Choose photos for Today: the photos already saved for this baby that she can see (the same list as Photos & papers, so a
 * caregiver never sees a parent's own), tapped on or off. Kept in her own profile, so each person chooses their own.
 */
export default function TodayPhotos() {
  const b = useBaby(), c = useColors(), toast = useToast(), { child: childId } = useLocalSearchParams<{ child?: string }>(),
    bootstrap = b.state.bootstrap, child = bootstrap?.children.find((one) => one.id === childId),
    { rows, failed, items } = useGallery(childId, true),
    [picked, setPicked] = useState(() => chosenFor(bootstrap, childId ?? "")), [known, setKnown] = useState(0),
    [busy, setBusy] = useState(false), working = useRef(false);
  const photos = useMemo(() => items.filter(canShow), [items, known]),
    // Once the whole list is read, a choice that's gone (deleted, or no longer hers to see) isn't counted or kept.
    settled = !!rows && !failed, ids = new Set(photos.map((item) => item.id)),
    kept = settled ? picked.filter((id) => ids.has(id)) : picked,
    room = maxTodayPhotos - chosenPhotos(bootstrap).filter((one) => one.child !== childId).length,
    full = kept.length >= room;
  const toggle = (id: string) => setPicked((now) => now.includes(id) ? now.filter((one) => one !== id) : full ? now : [...now, id]);
  async function save() {
    if (working.current || !childId) return;
    working.current = true;
    setBusy(true);
    try {
      const result = await b.api.profile({ today_photos: withChosen(b.state.bootstrap, childId, kept) }, b.state.bootstrap!.generation);
      await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
      router.back();
    } catch (e) {
      toast(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  if (!child) return <Screen title="Photos for Today" back><Notice>This baby isn’t on this phone.</Notice></Screen>;
  return <Screen title="Photos for Today" subtitle={child.name} back
    footer={<Button title="Save" busy={busy} onPress={() => void save()} />}>
    {/* One line whose words change, so nothing moves as she taps. */}
    <Copy numeric kind="small" tone="muted">{full ? `${kept.length} chosen. That’s the most Today shows.` : `${kept.length} chosen. They take turns under the date on Today.`}</Copy>
    {failed && <Notice>{photos.length ? "Showing what’s on this phone. Older photos need a connection." : "Photos need a connection to load."}</Notice>}
    {!rows && !failed && !photos.length ? <Loading label="Looking for photos…" />
      : !photos.length ? <Copy tone="muted">{failed ? "" : "No photos yet. Photos on moments, milestones and the journal can show here."}</Copy>
      : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {photos.map((item) => {
          const on = kept.includes(item.id);
          return <PressTarget key={item.id} accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: !on && full }}
            accessibilityLabel={`Photo from ${sourceWords[item.source]}, ${friendlyDate(recordDay(item.record.occurred_at, bootstrap?.profile.timezone))}`}
            onPress={() => toggle(item.id)}
            style={{ width: "32%", aspectRatio: 1, borderRadius: 10, overflow: "hidden", backgroundColor: c.surface, borderWidth: 3, borderColor: on ? c.addFill : "transparent" }}>
            <SavedThumb id={item.id} onKnown={() => { if (knownNotPhoto(item.id)) setKnown((n) => n + 1); }} />
            {/* Over the photo, so a tap changes only its own mark. */}
            <View style={{ position: "absolute", top: 6, right: 6, width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center",
              backgroundColor: on ? c.addFill : "rgba(0,0,0,0.35)", borderWidth: 2, borderColor: "#fff" }}>
              {on && <Icon name="checkmark" size={16} color="#fff" />}
            </View>
          </PressTarget>;
        })}
      </View>}
  </Screen>;
}
