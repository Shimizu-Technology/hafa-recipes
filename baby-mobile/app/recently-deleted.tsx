import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import { Image } from "expo-image";
import { useBaby } from "@/lib/context";
import { messageFor, type TrashItem } from "../lib/models";
import { fileToken } from "../lib/photo-cache";
import { daysLeft, trashCaption } from "../lib/recently-deleted";
import { tileCell } from "../components/album-tile";
import { ActionSheet } from "../components/detail-chrome";
import { Button, Copy, Icon, Loading, Notice, PressTarget, Screen, fonts, typeScale, useColors, useToast } from "@/components/ui";

/**
 * Recently Deleted, as in Photos on the iPhone: what she deleted in the last 30 days, newest first, each with the days
 * it has left. Only she sees what she deleted. Read when it opens and kept in memory only, like the album.
 */
export default function RecentlyDeleted() {
  const b = useBaby(), toast = useToast(), [items, setItems] = useState<TrashItem[]>(), [failed, setFailed] = useState(false),
    [attempt, setAttempt] = useState(0), [chosen, setChosen] = useState<TrashItem>(), [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    b.api.trash().then((answer) => { if (active) setItems(answer.items); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [attempt]);
  /** Its own space's fence: a restore or Delete now goes only there. */
  const fence = (item: TrashItem) => ({ generation: b.state.bootstrap?.spaces?.find((space) => space.id === item.space_id)?.generation ?? 0, space_id: item.space_id });
  async function act(item: TrashItem, go: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await go();
      setItems((now) => now?.filter((one) => one.id !== item.id));
      toast(done);
      void b.sync();
    } catch (error) {
      toast(messageFor(error));
    } finally {
      setBusy(false);
    }
  }
  const restore = (item: TrashItem) => void act(item, () => b.api.restoreTrash(item, fence(item)), "Restored.");
  const deleteNow = (item: TrashItem) => Alert.alert("Delete now?", "This can’t be undone.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete now", style: "destructive", onPress: () => void act(item, () => b.api.deleteTrash(item, fence(item)), "Deleted.") },
  ]);
  return <Screen title="Recently Deleted" back>
    <Copy tone="muted">Moments, notes and photos you deleted stay here for 30 days, then they’re erased. Only you see what you deleted.</Copy>
    {failed ? <View style={{ gap: 8 }}>
      <Notice>Recently Deleted needs a connection to load.</Notice>
      <Button secondary title="Try again" onPress={() => setAttempt((n) => n + 1)} />
    </View>
      : !items ? <Loading label="Looking for what you deleted…" />
      : !items.length ? <Copy tone="muted">Nothing deleted in the last 30 days.</Copy>
      : <View testID="recently-deleted" style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -1 }}>
        {items.map((item) => <DeletedTile key={item.id} item={item} timeZone={b.state.bootstrap?.profile.timezone} onPress={() => setChosen(item)} />)}
      </View>}
    <ActionSheet visible={!!chosen} onClose={() => setChosen(undefined)} title={chosen && trashCaption(chosen, b.state.bootstrap?.profile.timezone)}
      actions={chosen ? [
        { title: chosen.kind === "file" ? "Restore photo" : "Restore", icon: "arrow-undo-outline", disabled: busy, onPress: () => restore(chosen) },
        { title: "Delete now", icon: "trash-outline", destructive: true, disabled: busy, onPress: () => deleteNow(chosen) },
      ] : []} />
  </Screen>;
}

/** Its first photo, or its words when it has none, with the days it has left on a strip that's always there. */
function DeletedTile({ item, timeZone, onPress }: { item: TrashItem; timeZone?: string; onPress: () => void }) {
  const b = useBaby(), c = useColors(), photo = item.files.find((file) => file.mime_type.startsWith("image/")),
    [token, setToken] = useState<string | null>(null), left = daysLeft(item.purge_after, Date.now());
  useEffect(() => {
    let active = true;
    if (photo) void fileToken(b).then((value) => { if (active) setToken(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [photo?.id]);
  const words = item.entry.title || item.entry.body || (item.files.length ? "File" : "Entry");
  return <View style={tileCell}>
    <PressTarget accessibilityRole="button" accessibilityLabel={`${trashCaption(item, timeZone)}, ${left}`} onPress={onPress}
      style={{ flex: 1, overflow: "hidden", backgroundColor: c.surface }}>
      {photo ? token && <Image cachePolicy="memory" contentFit="cover" style={{ flex: 1 }} source={{
        uri: `${b.api.trashFileUrl(item.id, photo.id)}?size=thumb`, cacheKey: `trash:${item.id}:${photo.id}`,
        headers: { Authorization: `Bearer ${token}`, ...b.api.fileHeaders() } }} />
        : <View style={{ flex: 1, padding: 8, gap: 4 }}>
          <Icon name={item.files.length ? "document-outline" : "document-text-outline"} color={c.muted} />
          <Copy kind="small" lines={3}>{words}</Copy>
        </View>}
      <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 6, paddingVertical: 3, backgroundColor: "rgba(0,0,0,0.45)" }}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.5} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: "#fff" }}>{left}</Text>
      </View>
    </PressTarget>
  </View>;
}
