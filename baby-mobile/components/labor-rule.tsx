import { useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { ApiError } from "../lib/api";
import { messageFor, type Child } from "../lib/models";
import { canChangeBaby, rowFence } from "../lib/spaces";
import { activeRule, defaultRule, matchWords, ruleLimits, ruleLine, ruleName, ruleOf, ruleSaved, sameRule, type LaborRule } from "../lib/labor-rule";
import type { Voice } from "../lib/labor";
import type { CallLine } from "../lib/contacts";
import { friendlyTime } from "../lib/care-format";
import { Button, Copy, Icon, PressTarget, fonts, radii, tap, useColors, useToast } from "./ui";
import { PinnedCall } from "./call-contact";

/**
 * "When to go", with her doctor's note at the top of the timer: the rule the timer checks (5-1-1 until she changes it
 * to what her doctor said). The rule is saved with the baby, so both parents' phones use it. Only a parent can change it
 * (a caregiver reads it), and saving needs a signal, as the baby's other settings do.
 */
export function WhenToGo({ child, week }: { child: Child; week?: number }) {
  const b = useBaby(), toast = useToast(), rule = ruleOf(child), active = activeRule(child, week), [draft, setDraft] = useState<LaborRule | null>(null), [busy, setBusy] = useState(false),
    mayChange = canChangeBaby(b.state.bootstrap, child);
  async function save(next: LaborRule | null) {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await b.api.child({ id: child.id, revision: child.revision, details: { labor_rule: next } }, rowFence(child, b.state.bootstrap!.generation));
      // An API that hasn't learned the rule drops it without saying so: that isn't a save.
      if (JSON.stringify(saved.details?.labor_rule ?? null) !== JSON.stringify(next)) throw Error("That couldn’t be saved yet. Try again after updating Håfa Baby.");
      await b.commit((s) => s.bootstrap ? { ...s, bootstrap: { ...s.bootstrap, children: s.bootstrap.children.map((one) => one.id === saved.id ? saved : one) } } : s);
      tap("success");
      setDraft(null);
      toast(next ? `Saved. The timer checks for ${ruleName(next)}.` : `Back to ${ruleName(defaultRule)}.`);
    } catch (failure) {
      // Someone changed the profile since: read it again, and she can save once more.
      if (failure instanceof ApiError && failure.status === 409) void Promise.resolve(b.refresh()).catch(() => undefined);
      toast(failure instanceof ApiError && failure.local ? "No signal right now. Change it again once you’re back online." : messageFor(failure));
    } finally { setBusy(false); }
  }
  const sentence = active ? `${ruleLine(rule)} ${ruleSaved(child) ? "" : "(change to what your doctor said)"}`.trim() : "When to go: not set";
  return <View style={{ gap: 8 }}>
    <View accessible accessibilityLabel={active ? `When to go: ${rule.apart_min} minutes apart, ${rule.long_min} ${rule.long_min === 1 ? "minute" : "minutes"} long, for ${rule.hours} ${rule.hours === 1 ? "hour" : "hours"}` : sentence}>
      <Copy kind="label" numeric>{active ? ruleLine(rule) : sentence}</Copy>
      <Copy kind="small" tone="muted">{!active ? "If your doctor gave you numbers for when to go, set them here. The timer tells you when your contractions match them."
        : ruleSaved(child) ? "As your doctor said. The timer tells you when your contractions match it." : "A common rule. Change it to what your doctor said. The timer tells you when your contractions match it."}</Copy>
    </View>
    {!draft && mayChange && <Button secondary title={!active ? "Set when to go" : ruleSaved(child) ? "Change when to go" : "Change to what my doctor said"} accessibilityLabel={`${sentence}. ${active ? "Change it" : "Set it"}`} onPress={() => setDraft(rule)} />}
    {!!draft && <View style={{ gap: 8 }}>
      <RuleStepper label="Minutes apart" unit="minutes apart" detail="from the start of one to the start of the next" value={draft.apart_min} range={ruleLimits.apart_min} onChange={(apart_min) => setDraft({ ...draft, apart_min })} />
      <RuleStepper label="Minutes each lasts" unit="minutes each lasts" value={draft.long_min} range={ruleLimits.long_min} onChange={(long_min) => setDraft({ ...draft, long_min })} />
      <RuleStepper label="For how many hours" unit="hours" value={draft.hours} range={ruleLimits.hours} onChange={(hours) => setDraft({ ...draft, hours })} />
      <Copy kind="small" numeric>{`Saves as ${ruleName(draft)}`}</Copy>
      <Button title="Save" busy={busy} disabled={sameRule(draft, rule) && ruleSaved(child)} onPress={() => void save(draft)} />
      <Button variant="ghost" title="Cancel" disabled={busy} onPress={() => setDraft(null)} />
      {ruleSaved(child) && <Button variant="ghost" title={`Use ${ruleName(defaultRule)} again`} disabled={busy} onPress={() => void save(null)} />}
    </View>}
  </View>;
}

/** A whole number to step: both buttons are big targets, and the number between them reads aloud with its label. */
function RuleStepper({ label, unit, detail, value, range: [low, high], onChange }: { label: string; unit: string; detail?: string; value: number; range: readonly [number, number]; onChange: (value: number) => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    step = (direction: 1 | -1, name: string, off: boolean) => <PressTarget accessibilityRole="button" accessibilityLabel={`${name} ${unit}`} accessibilityState={{ disabled: off }} disabled={off}
      onPress={() => { tap(); onChange(Math.min(high, Math.max(low, value + direction))); }} style={{ width: 64, minHeight: 56, alignItems: "center", justifyContent: "center", opacity: off ? 0.35 : 1 }}>
      <Icon name={direction > 0 ? "add" : "remove"} size={24} color={c.text} />
    </PressTarget>;
  return <View style={{ gap: 2 }}>
    <Copy kind="label">{label}</Copy>
    {!!detail && <Copy kind="small" tone="muted">{detail}</Copy>}
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 20, backgroundColor: c.surface }}>
      {step(-1, "Fewer", value <= low)}
      <Text key={fontScale} accessibilityLabel={`${value}`} maxFontSizeMultiplier={1.6} style={{ fontFamily: fonts.semibold, fontSize: 24, lineHeight: 30, color: c.text, fontVariant: ["tabular-nums"] }}>{value}</Text>
      {step(1, "More", value >= high)}
    </View>
  </View>;
}

/**
 * Under the Start/Stop button, never over it, so it can't move the button or its clock (UI-07). It says one thing: her
 * rule is met. With her doctor's note and the call button she already has, and a Dismiss that Undo takes back.
 */
export function RuleBanner({ rule, voice, at, note, noteLabel, call, timeZone, now, onDismiss }: { rule: LaborRule; voice: Voice; at: string; note?: string; noteLabel: string; call: CallLine | null;
  timeZone?: string | null; now: Date; onDismiss: () => void }) {
  const c = useColors(), words = matchWords(rule, voice);
  return <View accessible={false} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ gap: 10, padding: 16, borderRadius: radii.card, backgroundColor: c.accentTint, borderWidth: 2, borderColor: c.accentText }}>
    <Copy kind="label">{words}</Copy>
    <Copy kind="small" tone="muted" numeric>{`Matched ${friendlyTime(at, now, timeZone)}`}</Copy>
    {!!note?.trim() && <View style={{ gap: 2 }}>
      <Copy kind="small" tone="muted">{noteLabel}</Copy>
      <Copy kind="small" lines={4}>{note.trim()}</Copy>
    </View>}
    {!!call && <PinnedCall line={call} />}
    <Button secondary title="Dismiss" accessibilityLabel="Dismiss this alert" onPress={onDismiss} />
  </View>;
}
