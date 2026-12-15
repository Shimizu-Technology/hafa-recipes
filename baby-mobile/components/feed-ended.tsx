import { useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord } from "@/lib/models";
import { duration } from "@/lib/care-format";
import { feedLengthAt, instant, suggestedFeedEnd, validFeedEnd } from "@/lib/feed-reducer";
import { endFeedAt, undoGrace, undoShown } from "../lib/running-feed";
import { holdLonger } from "../lib/quick-care";
import { DateField } from "./date-field";
import { Button, Copy, Notice, useToast } from "./ui";

/**
 * "It ended at…" for a feed nobody finished: a suggested time she can change, and how long that makes the feed,
 * so a wrong save is obvious before she taps Save. `strong` makes it the page's main action.
 */
export function FeedEnded({ record, timeZone, strong, label = "It ended at…", quiet, disabled, onSaving, ending }: { record: BabyRecord; timeZone?: string | null; strong?: boolean;
  /** What the closed button says. Under the hour it's "Ended earlier…", a quiet way back from a timer left running. */
  label?: string; quiet?: boolean; disabled?: boolean; onSaving?: (busy: boolean) => void;
  /** The time she's choosing, kept by the card, so the form stays open with it when the card turns into "Still feeding?". */
  ending?: [string | null, (at: string | null) => void] }) {
  const b = useBaby(), toast = useToast(), own = useState<string | null>(null), [at, setAt] = ending ?? own,
    [busy, setBusy] = useState(false), [error, setError] = useState(""),
    // A ref, not state, so a double tap can't queue two finishes with Undo for only one.
    saving = useRef(false),
    length = at ? feedLengthAt(record, at) : undefined,
    // No earlier than the last side tap, and never ahead of now.
    taps = (record.data.actions ?? []).filter((action) => Number.isFinite(new Date(action.at).getTime())),
    lastTap = new Date(Math.max(new Date(record.occurred_at).getTime(), ...taps.map((action) => new Date(action.at).getTime()))),
    // A fix that stops at the last side tap keeps that tap's own text: the API's microseconds are what `validFeedEnd` compares.
    exact = (iso: string) => taps.filter((action) => new Date(action.at).getTime() === Date.parse(iso)).sort((x, y) => instant(y.at) - instant(x.at))[0]?.at ?? iso;
  async function save() {
    if (!at || disabled || saving.current) return;
    if (!validFeedEnd(record, at)) { setError("Choose a time after the last timer tap and no later than now."); return; }
    saving.current = true;
    setBusy(true); onSaving?.(true); setError("");
    try {
      // Held on this phone while Undo shows, like Done. Its time on screen starts when the toast does, however long the
      // write took, and the finish waits that long too.
      const shown = undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false)),
        { id, undo } = await endFeedAt(b, record.id, at, shown + undoGrace), until = Date.now() + shown;
      await holdLonger(b, [id], until + undoGrace);
      setAt(null);
      toast("Feed end saved.", { label: "Undo", until, held: true, onPress: async () => {
        try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { setError(messageFor(e)); }
    finally { saving.current = false; setBusy(false); onSaving?.(false); }
  }
  if (!at) return <Button secondary={!strong && !quiet} variant={quiet ? "ghost" : undefined} title={label} disabled={disabled} onPress={() => { setError(""); setAt(suggestedFeedEnd(record)); }} />;
  return <>
    <Copy>Suggested time. Change it if it’s wrong, then save.</Copy>
    <DateField label="It ended at" value={at} onChange={(iso) => setAt(exact(iso))} timeZone={timeZone} maximumDate={new Date()} nudges={() => ({ earliest: lastTap, latest: new Date() })} />
    {length != null && <Copy kind="label" numeric>{`That makes a ${duration(length)} feed.`}</Copy>}
    {!!error && <Notice error>{error}</Notice>}
    <Button title="Save end time" disabled={disabled} busy={busy} onPress={() => void save()} />
    <Button secondary title="Still feeding / Cancel" disabled={busy} onPress={() => { setError(""); setAt(null); }} />
  </>;
}
