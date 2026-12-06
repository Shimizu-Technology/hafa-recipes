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
/** `onChange` runs after a discard, so a screen that counts taps (Sync's all-clear) renders again. */
export function WidgetTaps({ onChange }: { onChange?: () => void } = {}) {
  const b = useBaby(), read = () => Care.pendingCareTaps(b.owner),
    [rows, setRows] = useState<Care.PendingCareTap[] | null>(read), [error, setError] = useState("");
  useEffect(() => {
    setRows(read());
    const app = AppState.addEventListener("change", (state) => { if (state === "active") setRows(read()); });
    return () => app.remove();
  }, [b.syncing, b.changeTick, b.owner]);
  const discard = (tap: Care.PendingCareTap) => Alert.alert("Discard this widget tap?", "It may already have reached Håfa if the phone lost signal while sending. This can’t be undone.", [
    { text: "Keep it", style: "cancel" },
    { text: "Discard", style: "destructive", onPress: () => {
      try {
        Care.discardCareTaps([tap.id], b.owner);
        setError("");
      } catch {
        // The tap stays listed; nothing was removed.
        setError("Håfa Baby couldn’t discard this widget tap. Try again.");
      }
      setRows(read());
      onChange?.();
    } },
  ]);
  if (rows === null) return <Section title="Widget taps">
    <Notice error>Håfa Baby couldn’t check widget taps. They’re still saved on this phone. Try again in a moment.</Notice>
  </Section>;
  if (!rows.length) return null;
  return <Section title="Widget taps · not sent">
    {!!error && <Notice error>{error}</Notice>}
    {rows.map((tap) => <Card key={tap.id}>
      <Copy kind="label">{careTapLabel(tap)}</Copy>
      <Copy kind="small" tone="muted">{new Date(tap.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</Copy>
      {tap.last_error ? <Notice>{tap.last_error}</Notice> : <Copy kind="small" tone="muted">Sends when Håfa Baby can reach the server.</Copy>}
      <Button variant="destructive" title="Discard this widget tap" onPress={() => discard(tap)} />
    </Card>)}
  </Section>;
}
