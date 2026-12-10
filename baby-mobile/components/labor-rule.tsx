import { useEffect, useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { ApiError } from "../lib/api";
import { messageFor, type Child } from "../lib/models";
import { canChangeBaby, rowFence } from "../lib/spaces";
import { sameSpace } from "../lib/child-setup";
import { activeRule, defaultApplies, defaultRule, matchAction, matchHeadline, matchedHeadline, readRule, ruleLimits, ruleLine, ruleName, ruleOf, ruleSaved, sameRule, type LaborRule } from "../lib/labor-rule";
import type { Voice } from "../lib/labor";
import { friendlyTime } from "../lib/care-format";
import { Button, Copy, Icon, PressTarget, fonts, radii, space, tap, useColors, useToast } from "./ui";
import { Sheet, SheetProblem } from "./sheet";

/** Her doctor, in whose words it is: hers, the family's everyday ones, or her partner's view of her by name. */
const doctorOf = (voice: Voice) => voice === "mine" ? "your doctor" : voice === "neutral" ? "the doctor" : `${voice.name}’s doctor`;
const contractionsOf = (voice: Voice) => voice === "mine" ? "your contractions" : voice === "neutral" ? "the contractions" : `${voice.name}’s contractions`;

/**
 * "When to go", with her doctor's note at the top of the timer: the rule the timer checks (5-1-1 from 37 weeks until she
 * changes it to what her doctor said). The rule is saved with the baby, so both parents' phones use it. Only a parent can
 * change it (a caregiver reads it), and saving needs a signal: it is never queued, so a failed save says nothing was saved.
 */
export function WhenToGo({ child, week, voice = "mine" }: { child: Child; week?: number; voice?: Voice }) {
  const b = useBaby(), toast = useToast(), rule = ruleOf(child), active = activeRule(child, week), saved = ruleSaved(child), [draft, setDraft] = useState<LaborRule | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState(""),
    inFlight = useRef(false), mayChange = canChangeBaby(b.state.bootstrap, child), doctor = doctorOf(voice), applies = defaultApplies(week);
  // Demoted to caregiver while editing: nothing she could save any more.
  useEffect(() => { if (!mayChange) setDraft(null); }, [mayChange]);
  async function save(next: LaborRule | null) {
    // A second tap while the first is on its way would arrive with the old revision and read as a conflict.
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem("");
    try {
      const generation = b.state.bootstrap!.generation, result = await b.api.child({ id: child.id, revision: child.revision, details: { labor_rule: next } }, rowFence(child, generation)), kept = readRule(result.details?.labor_rule);
      // An API that hasn't learned the rule drops it without saying so: that isn't a save.
      if (next ? !sameRule(kept, next) : !!kept) throw Error("That couldn’t be saved yet. Try again after updating Håfa Baby.");
      // The answer goes over the baby this phone holds only while that's the same baby, in the same space and generation it was sent for, and only if it's newer:
      // another parent's later save that synced first stays (as in People to call).
      let applied = false;
      await b.commit((s) => {
        const held = s.bootstrap?.children.find((one) => one.id === result.id);
        const alreadyHere = !!held && held.revision === result.revision && (next ? sameRule(readRule(held.details?.labor_rule), next) : !readRule(held.details?.labor_rule));
        // Newer than what's held, or the very answer this phone already synced in: saved. A newer one by someone else is shown, and said so.
        applied = sameSpace(s, generation) && !!held && held.space_id === child.space_id && held.generation === child.generation && (result.revision > held.revision || alreadyHere);
        return applied ? { ...s, bootstrap: { ...s.bootstrap!, children: s.bootstrap!.children.map((one) => one.id === result.id ? result : one) } } : s;
      });
      tap("success");
      setDraft(null);
      // If a newer change came in first, what's showing is that one: not "saved" with the numbers she sent.
      toast(!applied ? "Saved, but it was changed again at the same time. The timer checks what’s showing now."
        : next ? `Saved. The timer checks for ${ruleName(next)}.` : applies ? `Back to ${ruleName(defaultRule)}.` : week === undefined ? "Cleared." : "Cleared. No default rule applies before 37 weeks.");
    } catch (failure) {
      // Someone changed the profile since: read it again, and she can save once more.
      if (failure instanceof ApiError && failure.status === 409) void Promise.resolve(b.refresh()).catch(() => undefined);
      // Rule changes aren't queued, but with no answer there's no telling if it went through: say so, and let her look before she changes it again.
      // Said in the sheet, which stays open, under its Save.
      setProblem(failure instanceof ApiError && failure.status === 0 ? "Couldn’t confirm the save. Check the rule shown before changing it again." : messageFor(failure));
    } finally { inFlight.current = false; setBusy(false); }
  }
  const sentence = active ? `${ruleLine(active)}${saved ? "" : ` (change to what ${doctor} said)`}` : "When to go: not set",
    asDoctorSaid = `As ${doctor} said. The timer tells you when ${contractionsOf(voice)} match it.`;
  return <View style={{ gap: space.sm }}>
    <View accessible accessibilityLabel={active ? `When to go: ${active.apart_min} minutes apart, ${active.long_min} ${active.long_min === 1 ? "minute" : "minutes"} long, for ${active.hours} ${active.hours === 1 ? "hour" : "hours"}` : sentence}>
      <Copy kind="label" numeric>{active ? ruleLine(active) : sentence}</Copy>
      <Copy kind="small" tone="muted">{!active ? (mayChange ? `If ${doctor} gave numbers for when to go, set them here. The timer tells you when ${contractionsOf(voice)} match them.` : "Not set. A parent in the family can set it.")
        : saved ? asDoctorSaid : `A common rule. Change it to what ${doctor} said. The timer tells you when ${contractionsOf(voice)} match it.`}</Copy>
      {/* So nobody is surprised when two phones taking turns don't add up: each person's own timing is judged on its own. */}
      {!!active && <Copy kind="small" tone="muted">The alert counts each person’s own timing.</Copy>}
    </View>
    {/* Always here, and the editor opens over the page, so nothing on the timer's screen grows or moves for it (UI-07). */}
    {mayChange && <Button secondary title={!active ? "Set when to go" : saved ? "Change when to go" : `Change to what ${doctor} said`} accessibilityLabel={`${sentence}. ${active ? "Change it" : "Set it"}`} onPress={() => { setProblem(""); setDraft(rule); }} />}
    {/* Closed only once nothing is on its way, read from the ref, so Cancel tapped with Save in the same moment can't close it. */}
    <Sheet visible={!!draft && mayChange} title="When to go" busy={busy} onClose={() => { if (!inFlight.current) setDraft(null); }}>{!!draft && <>
      <RuleStepper label="Minutes apart" unit="minutes apart" detail="from the start of one to the start of the next" value={draft.apart_min} range={ruleLimits.apart_min} busy={busy} onChange={(apart_min) => setDraft({ ...draft, apart_min })} />
      <RuleStepper label="Minutes each lasts" unit="minutes each lasts" value={draft.long_min} range={ruleLimits.long_min} busy={busy} onChange={(long_min) => setDraft({ ...draft, long_min })} />
      <RuleStepper label="For how many hours" unit="hours" value={draft.hours} range={ruleLimits.hours} busy={busy} onChange={(hours) => setDraft({ ...draft, hours })} />
      <Copy kind="small" numeric>{`Saves as ${ruleName(draft)}`}</Copy>
      <Button title="Save" busy={busy} disabled={sameRule(draft, rule) && saved} onPress={() => void save(draft)} />
      <SheetProblem>{problem}</SheetProblem>
      <Button variant="ghost" title="Cancel" disabled={busy} onPress={() => { if (!inFlight.current) setDraft(null); }} />
      {saved && <Button variant="ghost" title={applies ? `Use ${ruleName(defaultRule)} again` : "Clear saved rule"} disabled={busy} onPress={() => void save(null)} />}
    </>}</Sheet>
  </View>;
}

/** A whole number to step: both buttons are big targets, and the number between them reads aloud with its label. */
/** Both buttons are off while a save is on its way: the request already holds the numbers shown, so a later tap would be lost when it closes the editor. */
function RuleStepper({ label, unit, detail, value, range: [low, high], busy, onChange }: { label: string; unit: string; detail?: string; value: number; range: readonly [number, number]; busy: boolean; onChange: (value: number) => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    step = (direction: 1 | -1, name: string, limit: boolean) => <PressTarget accessibilityRole="button" accessibilityLabel={`${name} ${unit}`} accessibilityState={{ disabled: limit || busy }} disabled={limit || busy}
      onPress={() => { tap(); onChange(Math.min(high, Math.max(low, value + direction))); }} style={{ width: 64, minHeight: 56, alignItems: "center", justifyContent: "center", opacity: limit || busy ? 0.35 : 1 }}>
      <Icon name={direction > 0 ? "add" : "remove"} size={24} color={c.text} />
    </PressTarget>;
  return <View style={{ gap: 2 }}>
    <Copy kind="label">{label}</Copy>
    {!!detail && <Copy kind="small" tone="muted">{detail}</Copy>}
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: radii.notice, backgroundColor: c.surface }}>
      {step(-1, "Fewer", value <= low)}
      <Text key={fontScale} accessibilityLabel={`${value}`} maxFontSizeMultiplier={1.6} style={{ fontFamily: fonts.semibold, fontSize: 24, lineHeight: 30, color: c.text, fontVariant: ["tabular-nums"] }}>{value}</Text>
      {step(1, "More", value >= high)}
    </View>
  </View>;
}

/** The banner's text stops growing here, and its doctor's note shortens, so it stays short on an SE at the largest sizes. */
const bannerTextLimit = 1.3;
/**
 * Under the Start/Stop button and its Call, never over them, so it can't move the button, its clock or Call (UI-07). It
 * says one thing: her rule (the one that matched) is met, then her doctor's note; Dismiss is a quiet button apart from
 * Call, and takes an Undo. Once contractions have stopped (`past`, from `matchPast`) it says the rule matched, so a banner
 * still up half an hour later doesn't read as now.
 */
export function RuleBanner({ rule, voice, at, past = false, note, noteLabel, timeZone, now, onDismiss }: { rule: LaborRule; voice: Voice; at: string; past?: boolean; note?: string; noteLabel: string;
  timeZone?: string | null; now: Date; onDismiss: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <View accessible={false} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ gap: space.md, padding: space.gutter, borderRadius: radii.card, backgroundColor: c.accentTint, borderWidth: 2, borderColor: c.accentText }}>
    <Copy kind="label" limit={bannerTextLimit}>{past ? matchedHeadline(rule, voice) : matchHeadline(rule, voice)}</Copy>
    <Copy kind="small" limit={bannerTextLimit} lines={2}>{matchAction(voice)}</Copy>
    <Copy kind="small" tone="muted" numeric limit={bannerTextLimit}>{`Matched ${friendlyTime(at, now, timeZone)}`}</Copy>
    {!!note?.trim() && <View style={{ gap: 2 }}>
      <Copy kind="small" tone="muted" limit={bannerTextLimit} lines={1}>{noteLabel}</Copy>
      <Copy kind="small" limit={bannerTextLimit} lines={fontScale >= 1.3 ? 2 : 4}>{note.trim()}</Copy>
    </View>}
    <View style={{ marginTop: space.sm }}>
      <Button variant="ghost" title="Dismiss" accessibilityLabel="Dismiss this alert" maxFontSizeMultiplier={2} onPress={onDismiss} />
    </View>
  </View>;
}

/** The parked row's text stops growing here, so it stays one short row on an SE at the largest sizes. */
const parkedTextLimit = 1.4;
/** After a dismissal, for as long as its session goes on: one quiet row that brings the banner back, so a dismissal is never final. */
export function RuleParked({ rule, at, timeZone, now, onShow }: { rule: LaborRule; at: string; timeZone?: string | null; now: Date; onShow: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), detail = `${ruleName(rule)} at ${friendlyTime(at, now, timeZone)}`;
  return <PressTarget accessibilityRole="button" accessibilityLabel={`Rule matched. Show. ${detail}`} onPress={onShow}
    style={{ minHeight: 44, paddingVertical: space.sm, flexDirection: "row", alignItems: "center", gap: space.sm }}>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text key={fontScale} maxFontSizeMultiplier={parkedTextLimit} style={{ fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, color: c.text }}>Rule matched · Show</Text>
      <Text key={`d:${fontScale}`} maxFontSizeMultiplier={parkedTextLimit} style={{ fontFamily: fonts.regular, fontSize: 12, lineHeight: 16, color: c.muted, fontVariant: ["tabular-nums"] }}>{detail}</Text>
    </View>
    <Icon name="chevron-forward" size={16} color={c.muted} />
  </PressTarget>;
}
