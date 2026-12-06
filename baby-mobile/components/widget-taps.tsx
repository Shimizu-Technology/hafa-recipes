import { useEffect, useState } from "react";
import { Alert, AppState } from "react-native";
import { useBaby } from "@/lib/context";
import * as Care from "@/modules/hafa-baby-care/src";
import { careTapLabel } from "../lib/care-widget";
import { Button, Card, Copy, Notice, Section } from "./ui";

/**
 * Taps from the widgets or the Lock Screen the API hasn't confirmed yet. The widget extension sends them, not the app's
 * outbox, so they're read from the App Group each time this shows, and after each sync.
 */
export function WidgetTaps() {
  const b = useBaby(), [rows, setRows] = useState<Care.PendingCareTap[]>(() => Care.pendingCareTaps());
  useEffect(() => {
    setRows(Care.pendingCareTaps());
    const app = AppState.addEventListener("change", (state) => { if (state === "active") setRows(Care.pendingCareTaps()); });
    return () => app.remove();
  }, [b.syncing, b.changeTick]);
  if (!rows.length) return null;
  const discard = (tap: Care.PendingCareTap) => Alert.alert("Discard this widget tap?", "It may already have reached Håfa if the phone lost signal while sending. This can’t be undone.", [
    { text: "Keep it", style: "cancel" },
    { text: "Discard", style: "destructive", onPress: () => { Care.discardCareTaps([tap.id]); setRows(Care.pendingCareTaps()); } },
  ]);
  return <Section title="Widget taps · not sent">
    {rows.map((tap) => <Card key={tap.id}>
      <Copy kind="label">{careTapLabel(tap)}</Copy>
      <Copy kind="small" tone="muted">{new Date(tap.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</Copy>
      {tap.last_error ? <Notice>{tap.last_error}</Notice> : <Copy kind="small" tone="muted">Sends when Håfa Baby can reach the server.</Copy>}
      <Button variant="destructive" title="Discard this widget tap" onPress={() => discard(tap)} />
    </Card>)}
  </Section>;
}
