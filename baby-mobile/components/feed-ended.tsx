import { useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { useBaby } from "@/lib/context";
import { messageFor, type BabyRecord } from "@/lib/models";
import { duration, friendlyTime } from "@/lib/care-format";
import { feedLengthAt, instant, suggestedFeedEnd, validFeedEnd } from "@/lib/feed-reducer";
import { endFeedAt, undoGrace, undoShown } from "../lib/running-feed";
import { holdLonger } from "../lib/quick-care";
import { Sheet, SheetProblem } from "./sheet";
import { DateField } from "./date-field";
import { Button, Copy, useToast } from "./ui";

/** Said instead of saving a feed whose end is its start. */
export const noLength = "That ends it where it started, with no length. If the timer was started by mistake, open it and delete it. To log an earlier feed, use Log a finished feed in Breastfeed.";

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
    // What the end can't go before, said: the start, or the last switch.
    switched = taps.filter((action) => action.action === "switch").sort((x, y) => instant(y.at) - instant(x.at))[0],
    switchAtBound = switched && instant(switched.at) >= instant(record.occurred_at) && Date.parse(switched.at) === lastTap.getTime(),
    boundary = taps.find(tap => (tap.action === "pause" || tap.action === "resume") && Date.parse(tap.at) === lastTap.getTime()),
    since = boundary ? `${boundary.action === "pause" ? "Paused" : "Resumed"} at ${friendlyTime(boundary.at, new Date(), timeZone)}.` : switchAtBound ? `Last switch, to ${switched.side === "left" ? "Left" : "Right"}: ${friendlyTime(switched.at, new Date(), timeZone)}.`
      : `Started ${(taps.find(action => action.action === "start")?.side ?? record.data.side) === "right" ? "Right" : "Left"}: ${friendlyTime(record.occurred_at, new Date(), timeZone)}.`,
    // Ending where it started would save a feed with no length.
    empty = length === 0,
    // A fix that stops at the last side tap keeps that tap's own text: the API's microseconds are what `validFeedEnd` compares.
    exact = (iso: string) => taps.filter((action) => new Date(action.at).getTime() === Date.parse(iso)).sort((x, y) => instant(y.at) - instant(x.at))[0]?.at ?? iso;
  async function save() {
    if (!at || disabled || saving.current) return;
    if (!validFeedEnd(record, at)) { setError("Choose a time after the last timer tap and no later than now."); return; }
    if (empty) { setError(noLength); return; }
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
  const cancel = () => { if (saving.current) return; setError(""); setAt(null); };
  return <Sheet visible title="When did the feed end?" busy={busy} onClose={cancel}>
    <Copy kind="small">{`${since} Choose an end time ${boundary ? "at or after the last timer tap" : switchAtBound ? "at or after the last switch" : "after the start"} and no later than now.`}</Copy>
    <DateField disabled={busy} label="It ended at" value={at} onChange={(iso) => setAt(exact(iso))} timeZone={timeZone} maximumDate={new Date()} nudges={Date.now() - lastTap.getTime() <= 5 * 60_000 ? undefined : () => ({ earliest: boundary || switchAtBound ? lastTap : new Date(lastTap.getTime() + 1), latest: new Date(), exact: true })} />
    {length != null && <Copy kind="label" numeric>{empty ? noLength : `Feed length: ${duration(length)}`}</Copy>}
    <Button title="Save end time" busy={busy} disabled={disabled || empty} onPress={() => void save()} />
    <SheetProblem>{error}</SheetProblem>
    <Button secondary title="Still feeding / Cancel" disabled={busy} onPress={cancel} />
  </Sheet>;
}
