import { useRef, useState } from "react";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { ApiError } from "../lib/api";
import { messageFor, type BottleSize, type Child } from "../lib/models";
import { withSavedChild } from "../lib/child-today";
import { rowFence } from "../lib/spaces";
import { sameSpace } from "../lib/child-setup";
import { pendingRecords } from "../lib/outbox";
import { lastAmountUnit } from "../lib/quick-care";
import { amountWords, bottleFits, bottleMax } from "../lib/bottle-leftover";
import { Button, Copy, tap, useToast } from "./ui";
import { Sheet, SheetProblem } from "./sheet";
import { AmountStepper } from "./quick-log";

const sameSize = (a: BottleSize | null | undefined, b: BottleSize | null | undefined) => (!a && !b) || (!!a && !!b && a.amount === b.amount && a.unit === b.unit);
const readSize = (value: unknown): BottleSize | null => {
  const size = value as BottleSize | null | undefined;
  return size && typeof size.amount === "number" && (size.unit === "ml" || size.unit === "oz") && bottleFits(size) ? size : null;
};

/**
 * How much formula the family makes per bottle, saved with the baby so every phone that logs for them starts a formula bottle from it
 * and count down its leftover on Today. Only a parent sees this screen. Saving needs a signal: it is never queued, so a
 * failed save says nothing was saved (as with When to go).
 */
export function UsualBottle({ child, startOpen = false }: { child: Child; startOpen?: boolean }) {
  const b = useBaby(), toast = useToast(), saved = readSize(child.details?.bottle),
    // Opened from the row on the baby's page: the sheet is the field, so it opens over the page and nothing moves.
    [draft, setDraft] = useState<BottleSize | null>(() => startOpen ? start() : null), [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), inFlight = useRef(false);
  function start(): BottleSize {
    return saved ?? (lastAmountUnit(pendingRecords(b.state)) === "ml" ? { amount: 60, unit: "ml" } : { amount: 2, unit: "oz" });
  }
  function open() {
    tap();
    setProblem("");
    setDraft(start());
  }
  async function save(next: BottleSize | null) {
    // A second tap while the first is on its way would arrive with the old revision and read as a conflict.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem("");
    try {
      const generation = b.state.bootstrap!.generation,
        result = await b.api.child({ id: child.id, revision: child.revision, details: { bottle: next } }, rowFence(child, generation)),
        kept = readSize(result.details?.bottle);
      // An API that hasn't learned the setting drops it without saying so: that isn't a save.
      if (!sameSize(kept, next)) throw Error("That couldn’t be saved yet. Try again after updating Håfa Baby.");
      let applied = false;
      await b.commit((s) => {
        const held = s.bootstrap?.children.find((one) => one.id === result.id);
        const alreadyHere = !!held && held.revision === result.revision && sameSize(readSize(held.details?.bottle), next);
        applied = sameSpace(s, generation) && !!held && held.space_id === child.space_id && held.generation === child.generation && (result.revision > held.revision || alreadyHere);
        return applied ? { ...s, bootstrap: withSavedChild(s.bootstrap!, result) } : s;
      });
      tap("success");
      setDraft(null);
      toast(!applied ? "Saved, but it was changed again at the same time. What’s showing is the newest."
        : next ? `Saved. Formula bottles start at ${amountWords(next.amount, next.unit)}.` : "Cleared usual bottle size.");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) void Promise.resolve(b.refresh()).catch(() => undefined);
      setProblem(failure instanceof ApiError && failure.status === 0 ? "Couldn’t confirm the save. Check the size shown before changing it again." : messageFor(failure));
    } finally { inFlight.current = false; setBusy(false); }
  }
  const sentence = saved ? `Usual formula bottle: ${amountWords(saved.amount, saved.unit)}` : "Usual formula bottle: not set",
    fits = !!draft && bottleFits(draft);
  return <View style={{ gap: 8 }}>
    <View accessible accessibilityLabel={saved ? `${sentence}. A leftover counts down for 1 hour on Today.` : `${sentence}.`}>
      <Copy kind="label" numeric>{sentence}</Copy>
      <Copy kind="small" tone="muted">{saved ? `Formula bottles start at this for everyone who cares for ${child.name}. What’s left is good for 1 hour from the start of the feed, and Today counts it down.`
        : "Set how much formula you make per bottle. Log what was drunk, and Today counts down the leftover for 1 hour."}</Copy>
    </View>
    {/* The editor opens over the page, so nothing on the profile moves for it (UI-07). */}
    <Button secondary title={saved ? "Change usual bottle" : "Set usual bottle"} accessibilityLabel={`${sentence}. ${saved ? "Change it" : "Set it"}`} onPress={open} />
    <Sheet visible={!!draft} title="Usual formula bottle" busy={busy} onClose={() => { if (!inFlight.current) setDraft(null); }}>{!!draft && <>
      <Copy kind="small" tone="muted">How much formula you make per bottle, such as 1 scoop to 60 mL. Saved for {child.name}.</Copy>
      <AmountStepper amount={draft} label="Usual bottle" onChange={(next) => setDraft({ amount: next.amount, unit: next.unit })}
        note={draft.amount <= 0 ? "Enter a valid amount" : fits ? undefined : `Up to ${amountWords(bottleMax[draft.unit], draft.unit)}`} />
      <Button title="Save" busy={busy} disabled={!fits || sameSize(draft, saved)} onPress={() => void save(draft)} />
      <SheetProblem>{problem}</SheetProblem>
      <Button variant="ghost" title="Cancel" disabled={busy} onPress={() => { if (!inFlight.current) setDraft(null); }} />
      {!!saved && <Button variant="ghost" title="Clear usual bottle" disabled={busy} onPress={() => void save(null)} />}
    </>}</Sheet>
  </View>;
}
