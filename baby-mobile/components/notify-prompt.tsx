import { useState } from "react";
import { useBaby } from "@/lib/context";
import { newsAskFor } from "../lib/news-ask";
import { notifyReason, requestNotify, useNotifyStatus } from "../lib/reminder-permission";
import { Button, Card, Copy, useToast } from "./ui";

/**
 * Once, on Today, while this phone has never been asked: without it iOS has no Notifications switch to find. The card
 * is the reason, so "Turn on" goes straight to the phone's question. "Not now" is kept for this person on this phone.
 */
export function NotifyPrompt() {
  const b = useBaby(), toast = useToast(), [busy, setBusy] = useState(false),
    // The partner's labor-news card asks the same question in its own words, and its answer counts here too.
    due = !!b.state.bootstrap?.reminders?.push && !b.state.notifyAskSeen && !b.state.newsAskSeen && !newsAskFor(b.state, b.owner),
    [status, look] = useNotifyStatus(due);
  if (!due || status !== "ask") return null;
  const answered = () => b.commit((state) => ({ ...state, notifyAskSeen: true })).catch(() => undefined);
  async function turnOn() {
    setBusy(true);
    try {
      if (await requestNotify() === "granted") {
        void b.registerPush();
        toast("Done. Reminders and family news will reach this phone.");
      } else toast("Notifications are off. You can turn them on later in Settings.");
    } finally {
      await answered();
      await look();
      setBusy(false);
    }
  }
  return <Card style={{ gap: 12 }}>
    <Copy kind="label">Turn on notifications</Copy>
    <Copy kind="small" tone="muted">{`${notifyReason} You can change it later in Settings.`}</Copy>
    <Button title="Turn on notifications" icon="notifications-outline" busy={busy} onPress={() => void turnOn()} />
    <Button variant="ghost" title="Not now" disabled={busy} onPress={() => void answered()} />
  </Card>;
}
