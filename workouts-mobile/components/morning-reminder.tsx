import { useState } from "react";
import { defaultMorningTime, morningPermissionDenied, type RemindersController } from "@/lib/reminders";
import { MorningTimePicker } from "./morning-time-picker";
import { Button, Card, Choice, Notice } from "./ui";

export function MorningReminder({ controller }: { controller: RemindersController }) {
  const initial = controller.snapshot().settings.morning;
  const [enabled, setEnabled] = useState(!!initial);
  const [time, setTime] = useState(initial ?? defaultMorningTime);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      await controller.saveMorning(enabled ? time : null);
      setSaved(true);
    } catch (problem) {
      setEnabled(!!controller.snapshot().settings.morning);
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Choice
        label="Morning reminder"
        detail="Get a daily reminder to import today’s class. The time follows this device."
        selected={enabled}
        busy={busy}
        onPress={() => {
          if (busy) return;
          setEnabled(!enabled);
          setSaved(false);
          setError("");
        }}
      />
      {enabled && <MorningTimePicker value={time} disabled={busy} onChange={(value) => {
        setTime(value);
        setSaved(false);
      }} />}
      <Button title="Save morning reminder" busy={busy} onPress={() => { void save(); }} />
      {saved && <Notice>{enabled ? "Morning reminder saved." : "Morning reminder is off."}</Notice>}
      {!!error && <Notice error>{error}</Notice>}
      {error === morningPermissionDenied && (
        <Button title="Open Settings" secondary onPress={() => {
          void controller.openSettings().catch(() => setError("Open Settings on your phone and allow notifications for Håfa Workouts."));
        }} />
      )}
    </Card>
  );
}
