import * as Crypto from "expo-crypto";
import { FeedEnded } from "./feed-ended";
import { FinishedFeed, type FinishedChoice } from "./finished-feed";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useFocusEffect } from "expo-router";
import { AccessibilityInfo, Animated, Keyboard, ScrollView, Text, TextInput, View, useWindowDimensions } from "react-native";
import { useBaby } from "@/lib/context";
import { pendingRecords, undoable } from "../lib/outbox";
import { messageFor, type BabyRecord, type Child } from "@/lib/models";
import { feedTotals, retimedActions, runningFeed, runningLimit, touchedRecently, withFeedAction, type RunningFeed } from "@/lib/feed-reducer";
import { careGlance, nextSide } from "@/lib/care-glance";
import { amendCare, bottleStart, careWrite, changeUnit, holdLonger, lastAmountUnit, logCare, queueSleepEnds, sleepsChanged, stepAmount, takeBack, type AmountChoice, type BottleChoice } from "@/lib/quick-care";
import { volumeUnit } from "../lib/units";
import { nbsp, dots, careSummary, contentWords, diaperColorSwatches, diaperWords, duration, friendlyTime, hasPoo, textureNoteLimit, textureOptions, withDiaperTexture, type PoopColor } from "@/lib/care-format";
import { activeTimer, clockText, type FeedSide } from "@/lib/feed-timer";
import { feedWrite, queueFeedTap, startFeed, type FeedControl, undoGrace, undoShown } from "@/lib/running-feed";
import { router } from "expo-router";
import { Button, Card, Chips, Copy, Icon, KeyboardDone, PressTarget, easeOut, fonts, radii, tap, typeScale, undoSettle, useColors, useToast, type IconName } from "./ui";
import { useReducedMotion } from "./motion";
import { useSecondClock } from "./feed-timer";
import { TimeChip, TimeChoices, type PastDay } from "./quick-time";
import { zonedInstant } from "@/lib/tracker";
import { trackerRoute, trackers, type Tracker } from "../lib/trackers";
import { useOpenOnce } from "./more-logs";
import { addsDiaperPhotos, spaceForNew } from "../lib/spaces";
import { amountWords, bottleFits, bottleGoodFor, bottleInHand, bottleMax, formulaAdditions, leftAfter, leftoverAt, sourceStart, type BottleLeftover, type BottleSource } from "../lib/bottle-leftover";
import type { BottleSize } from "../lib/models";
import { HeldLine } from "./held-line";
import { StoolLine } from "./doctor-line";
import { doctorLine, isStoolCall, type StoolCall } from "../lib/doctor-line";
import { stoolLines } from "../lib/medical-wording";
import { useBoundaryClock } from "./care-glance";
import { wordsLimit } from "../lib/text-limit";
import { getDockedFooterHeight, useTabBarHeight } from "../lib/bottom-overlay";

export { sleepsChanged };

const quickTiles = trackers.filter((tracker) => tracker.opens === "quick-log");
const word = { left: "Left", right: "Right", both: "Both" } as const;
const other = (side: FeedSide): FeedSide => (side === "left" ? "right" : "left");
/** Every night target is at least this tall. */
export const quickTarget = 56;
/** The longest Tap to fix waits for what it writes first: a write that never settles still opens Edit, on what's there. */
export const fixWait = 3000;
/** The least space between Undo and anything else on its row that takes a tap. */
export const undoClearance = 16;
/**
 * How far the status's words grow with text size: as far as the app's toasts, so what just saved keeps its Undo, and a
 * running card its End, above the dock on a small phone.
 */
export const statusTextLimit = 2;
/**
 * The width left for the words of what just saved, on one row with the time, Undo a full clearance from both, and the ×.
 * Estimated from the text sizes, on Today's and Tracker's card, 16 pt in from each edge.
 */
function savedRowRoom({ width, fontScale, time, undo }: { width: number; fontScale: number; time?: string; undo: boolean }) {
  const text = Math.min(fontScale, statusTextLimit),
    chip = time ? rowGap + 36 + time.length * 7.4 * Math.min(fontScale, 1.4) : 0,
    undoBox = undo ? undoClearance + 32 + 44 * text : 0,
    close = (undo ? undoClearance : rowGap) + 44;
  // The card's own edge takes 2 pt.
  return width - 34 - 12 - chip - undoBox - close;
}
/**
 * Whether what just saved fits on one row with its ×, which takes one line of "✓ Saved · Fix". Without the time or
 * without Undo it fits on any phone; with both, at 100% text, a clock time ("10:40 PM") needs a 393 pt phone or wider.
 */
export function savedRowFits(row: Parameters<typeof savedRowRoom>[0]) {
  return savedRowRoom(row) >= 84 * Math.min(row.fontScale, statusTextLimit);
}
/** What saved, as the row shows it: an amount stays whole, after a dot like the line under it ("Formula · 3 oz"). */
export const savedLabel = (label: string) => dots(label.replace(/, (?=\d)/g, " · ").replace(/(\d) (oz|mL)\b/g, `$1${nbsp}$2`));
const rowGap = 10;

export type Saved = { key: number; label: string;
  /** `mine` takes what its row changes on the entry, so a delete from Undo follows those and nothing else (`undoSaved`). */
  undo?: (() => Promise<unknown>) & { mine?: Set<string> }; recordId?: string; at?: string; follow?: "note" | "color";
  /** A held tap: Undo goes at this moment, whatever else happens on screen, so it never outlasts the hold. */
  until?: number;
  /** What a held tap queued. Undo shows only while all of it can still be taken back (`undoable`). */
  held?: string[];
  /** Faded out, but still holding its place, so the tiles under it don't jump. See `keepPlace`. */
  faded?: boolean;
  /** A baby's temperature, as typed. Whether it's a fever under 12 weeks is worked out from the reading as it is now (`readingFever`). */
  temperature?: { childId: string; value: unknown; unit: unknown } };
/** The row's time is up, where tiles sit right under it: it fades and they stay put, in case a thumb is on its way to one. */
export const keepPlace = (saved: Saved) => (current: Saved | null) => (current?.key === saved.key ? { ...current, faded: true } : current);
const placeBack = (current: Saved | null) => (current?.faded ? null : current);
/** She's gone, so it can give its place back without moving anything under her. `leaveBehind` is anything else that ends when she leaves. */
export function usePlaceBackOnLeaving(setSaved: (change: typeof placeBack) => void, leaveBehind?: () => void) {
  useFocusEffect(useCallback(() => () => { setSaved(placeBack); leaveBehind?.(); }, []));
}
type Texture = NonNullable<BabyRecord["data"]["texture"]>;
type TextureFollow = {
  texture?: Texture | null;
  textureNote?: string | null;
  onTexture?: (value: Texture | null) => void;
  onTextureNote?: (note: string) => unknown;
};
const swatches: { label: string; value?: PoopColor; fill?: string }[] = [...diaperColorSwatches, { label: "Other" }];
const diaperChoices = [{ label: "Pee", type: "wet" }, { label: "Poo", type: "dirty" }, { label: "Both", type: "both" }, { label: "Dry", type: "dry" }] as const;
type DiaperType = (typeof diaperChoices)[number]["type"];

/**
 * Two across in a half-width tile, a choice's word stops at 1.6 times its size, so "Formula" and "Both" stay whole on an SE
 * at the largest text and the choices stay in the panel's first screen (#909).
 */
export const twoAcrossTextLimit = 1.6;
// Status cards and panels can render separately. All their save buttons use
// the same write guard, including a panel opened while another tap is pending.
const QuickWritePending = createContext(false);

/**
 * Whether names she typed are too long to sit side by side on a small phone: in a third of a row "Cholecalciferol" would
 * split, and a long name would make a tall, thin button. A letter is about 10pt wide, and three lines are enough.
 */
export function longNames(names: readonly string[]) {
  const letters = Math.floor(((319 - 8 * (names.length - 1)) / names.length - 12) / 10.4);
  return names.length > 1 && names.some((name) => name.trim().length > 3 * letters || name.trim().split(/\s+/).some((word) => word.length > letters));
}
/**
 * One big choice inside a panel or running card. The dark fill (`strong`) says one thing: chosen, or the one button that
 * saves. `suggested` is only a tint: what's likely next, not chosen yet.
 */
export function Option({ label, detail, spoken, hint, strong, suggested, capped, height = 76, wraps, wide, twoColumns, singleLine, disabled: unavailable, pending, onPress }: { label: string; detail?: string;
  /** What VoiceOver reads, when label and detail together don't read as one phrase. */
  spoken?: string; hint?: string; strong?: boolean; suggested?: boolean; height?: number;
  /** Its words stop growing where two across do, so a long label stays whole in the large-text dock. */
  capped?: boolean;
  /** One of too many for a row, so it wraps rather than splitting a word. */
  wraps?: boolean;
  /** A whole row each, for names she typed that are too long for a third of one (`longNames`). */
  wide?: boolean; twoColumns?: boolean; singleLine?: boolean; disabled?: boolean; pending?: string; onPress: () => void }) {
  const disabled = useContext(QuickWritePending) || !!unavailable,
    c = useColors(), { fontScale, width } = useWindowDimensions(), limit = twoColumns || capped ? twoAcrossTextLimit : wordsLimit(18, width, 24),
    ink = strong ? c.onAction : suggested ? c.accentText : c.text;
  return <PressTarget accessibilityRole="button" accessibilityState={{ busy: !!pending, disabled: !!disabled }} accessibilityLabel={pending ?? spoken ?? (detail ? `${label}, ${detail}` : label)} accessibilityHint={hint} disabled={disabled} onPress={onPress}
    style={{ flexGrow: 1, flexBasis: twoColumns ? "45%" : wide || fontScale >= 1.5 ? "100%" : wraps ? "30%" : 0, minWidth: 0, minHeight: Math.max(quickTarget, height), borderRadius: 20, paddingVertical: 8, paddingHorizontal: 6,
      alignItems: "center", justifyContent: "center", backgroundColor: strong ? c.action : suggested ? c.accentTint : c.tile }}>
    <Text key={fontScale} maxFontSizeMultiplier={limit} style={{ fontFamily: fonts.semibold, fontSize: 18, lineHeight: 23, textAlign: "center", color: ink }} numberOfLines={pending || singleLine ? 1 : undefined} adjustsFontSizeToFit={!!pending || singleLine}>{pending ?? label}</Text>
    {!!detail && <Text key={`d:${fontScale}`} accessibilityElementsHidden={!!pending} maxFontSizeMultiplier={limit} style={{ opacity: pending ? 0 : 1, fontFamily: fonts.semibold, fontSize: 12, lineHeight: 15, textAlign: "center", color: strong || suggested ? ink : c.muted }}>{detail}</Text>}
  </PressTarget>;
}

/**
 * In the large-text dock a tile's word stops at twice its size, beside its icon, so the four tiles stay two short rows
 * and a small phone keeps most of its screen for the page above them.
 */
export const dockTextLimit = 2;
/** The dock's four tiles, in the thumb's reach just above the tab bar. */
function Tile({ icon, label, hint, primary, open, many, twoColumns, docked, onPress }: { icon: IconName; label: string; hint?: string;
  /** The one she taps most, in a tint that stays dim at night. */
  primary?: boolean; open?: boolean;
  /** More than a row's worth, so they wrap rather than squeeze. */
  many?: boolean; twoColumns?: boolean;
  /** In the dock at large text: icon beside the word, a quick target tall, words up to `dockTextLimit`. */
  docked?: boolean; onPress: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <PressTarget accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ expanded: !!open }} onPress={onPress}
    style={{ flexGrow: 1, flexBasis: twoColumns || (fontScale >= 1.3 && fontScale < 2) ? "45%" : fontScale >= 2 ? "100%" : many ? "22%" : 0, minWidth: 0, minHeight: docked ? quickTarget : 76,
      paddingVertical: docked ? 6 : 10, paddingHorizontal: docked ? 8 : 4, borderRadius: radii.tile, flexDirection: docked ? "row" : "column",
      alignItems: "center", justifyContent: "center", gap: docked ? 8 : 5, backgroundColor: primary ? c.accentTint : c.surface,
      borderWidth: 2, borderColor: open ? c.accent : "transparent" }}>
    <Icon name={icon} size={24} color={c.accentText} />
    {/* One word stays whole, a little smaller if four tiles share the row, or beside its icon in a half-width docked tile on an SE. */}
    <Text key={fontScale} maxFontSizeMultiplier={docked ? dockTextLimit : 0} numberOfLines={label.includes(" ") ? undefined : 1} adjustsFontSizeToFit={!label.includes(" ")} minimumFontScale={docked ? 0.7 : 0.8}
      style={{ flexShrink: docked ? 1 : undefined, fontFamily: fonts.semibold, fontSize: 13, lineHeight: 16, textAlign: "center", color: primary ? c.accentText : c.text }}>{label}</Text>
  </PressTarget>;
}

type PendingTap = { id: string; action: FeedControl | "sleep"; at: Date };

/** One row of controls in the same order while timing, paused, or asking about a forgotten end. */
function RunningCard({ feed, timeZone, writing, onAction }: { feed: RunningFeed; writing?: PendingTap; timeZone?: string | null; onAction: (kind: FeedControl) => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    pending = writing?.id === feed.record.id ? writing.action : undefined,
    tick = useSecondClock(!feed.paused),
    // Freeze at the tap even while the accessibility check or local write is slow.
    now = writing && (pending === "pause" || pending === "finish") ? writing.at : tick,
    ending = useState<string | null>(null), [, setEnding] = ending,
    [savingEnd, setSavingEnd] = useState(false),
    side = feed.segments[feed.segments.length - 1].side, opposite = other(side),
    totals = feedTotals(feed.segments, now), spent = clockText(totals[side] * 1000),
    status = feed.paused ? "Paused" : "Feeding",
    earlier = feed.side === "both" ? ` · ${word[opposite]} ${clockText(totals[opposite] * 1000)} · Total ${clockText(totals.total * 1000)}` : "",
    long = totals.total * 1000 >= runningLimit, overdue = long && !feed.paused,
    recent = touchedRecently(feed.record, now), length = duration(totals.total / 60),
    began = friendlyTime(feed.started_at, now, timeZone).replace(/^(Yesterday|Today)\b/, (word) => word.toLowerCase()),
    opens = { accessibilityRole: "button" as const, accessibilityHint: "Opens this feed", onPress: () => router.push({ pathname: "/record/[id]", params: { id: feed.record.id } }) },
    eyebrow = (text: string) => <Text key={`e:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} numberOfLines={1} adjustsFontSizeToFit style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: c.accentText }}>{text}</Text>,
    locked = !!writing || savingEnd,
    controls = <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Option label="Switch" singleLine detail={`to ${word[opposite]}`} spoken={`Switch to ${word[opposite]}`} height={quickTarget}
        disabled={locked || feed.paused} pending={pending === "switch" ? "Switching…" : undefined} onPress={() => { if (!feed.paused) onAction("switch"); }} />
      <Option label={feed.paused ? "Resume" : "Pause"} singleLine height={quickTarget} disabled={locked}
        pending={pending === "pause" ? "Pausing…" : pending === "resume" ? "Resuming…" : undefined}
        onPress={() => onAction(feed.paused ? "resume" : "pause")} />
      <Option label="Done" detail={long ? "ended now" : undefined} singleLine spoken={overdue ? `Done — ended now, ${length} feed` : "Done"} strong={!overdue || recent}
        height={quickTarget} hint="Records how long this feed took" disabled={locked} pending={pending === "finish" ? "Stopping…" : undefined} onPress={() => onAction("finish")} />
    </View>;
  // Another feed's card starts closed.
  useEffect(() => setEnding(null), [feed.record.id]);
  return <View style={{ backgroundColor: c.surface, borderRadius: radii.card, padding: 10, gap: 8 }}>
    <PressTarget {...opens} accessibilityLabel={`${overdue ? "Still feeding?" : status}, ${side} side, started ${began}, ${length} total. You can put the phone down; it stays saved.`}
      style={{ minHeight: quickTarget, justifyContent: "center", paddingHorizontal: 4 }}>
      {eyebrow(overdue ? "Still feeding?" : status + earlier)}
      <Text key={`t:${fontScale}`} maxFontSizeMultiplier={1.4} numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: fonts.semibold, fontSize: 26, lineHeight: 32, color: c.text, fontVariant: ["tabular-nums"] }}>
        {`${word[side]} · ${overdue ? `started ${began}` : spent}`}
      </Text>
      {long && <Text key={`c:${fontScale}`} maxFontSizeMultiplier={1.4} style={{ ...typeScale.footnote, color: c.muted }}>{`${feed.paused ? "Active" : "Running"} ${length}. Say when it ended so the log is right.`}</Text>}
    </PressTarget>
    {controls}
    <FeedEnded key={feed.record.id} record={feed.record} timeZone={timeZone} strong={overdue && !recent} disabled={!!writing} onSaving={setSavingEnd}
      label={overdue ? "It ended at…" : "Ended earlier…"} quiet={!overdue} ending={ending} />
  </View>;
}

/**
 * A running sleep, like a running feed: how long so far, and End in one tap. Ending says when it ended; when it began
 * stays as it was. Sleeps started on two phones end together, as they do from the Sleep panel.
 */
function SleepCard({ sleeps, timeZone, pending, onEnd, onStart }: { sleeps: BabyRecord[]; pending?: boolean; timeZone?: string | null; onEnd: () => void;
  /** It began earlier than it says: the new start. "Now" means it just began. */
  onStart: (iso: string) => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), now = useSecondClock(true), sleep = sleeps[0], [moving, setMoving] = useState(false),
    spent = clockText(now.getTime() - new Date(sleep.occurred_at).getTime()),
    // Mid-sentence, "Yesterday 11:40 PM" reads as "yesterday 11:40 PM".
    since = friendlyTime(sleep.occurred_at, now, timeZone).replace(/^Yesterday\b/, "yesterday"),
    end = sleeps.length === 2 ? "End both" : sleeps.length > 2 ? `End all ${sleeps.length}` : "End";
  return <View style={{ backgroundColor: c.surface, borderRadius: radii.card, padding: 10, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
    {/* Read as one line, and not again every second. */}
    <PressTarget accessibilityRole="button" accessibilityHint="Opens this sleep" onPress={() => router.push({ pathname: "/record/[id]", params: { id: sleep.id } })}
      accessibilityLabel={sleeps.length > 1 ? `${sleeps.length} sleeps running, the newest since ${since}` : `Asleep since ${since}`}
      style={{ flexGrow: 1, flexBasis: fontScale >= 1.3 ? "100%" : "auto", minHeight: quickTarget, justifyContent: "center", paddingHorizontal: 4 }}>
      <Text key={`e:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} style={{ ...typeScale.footnote, fontFamily: fonts.semibold, color: c.accentText }}>{sleeps.length > 1 ? `${sleeps.length} sleeps running` : "Sleeping"}</Text>
      <Text key={`t:${fontScale}`} maxFontSizeMultiplier={1.4} numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 26, lineHeight: 32, color: c.text, fontVariant: ["tabular-nums"] }}>{spent}</Text>
    </PressTarget>
    <View style={{ flexGrow: 1, flexBasis: fontScale >= 1.3 ? "100%" : 120, flexDirection: "row", gap: 8 }}>
      <Option label={end} disabled={!!pending} pending={pending ? "Ending…" : undefined} strong height={quickTarget} hint={sleeps.length > 1 ? "Records that these sleeps ended just now" : "Records that this sleep ended just now"} onPress={onEnd} />
    </View>
    {/* Started earlier than the tap? Its start, one tap from Today. */}
    {sleeps.length === 1 && <View style={{ flexBasis: "100%", alignItems: "flex-start" }}>
      <TimeChip label={`since ${since}`} open={moving} onPress={() => { tap(); setMoving(!moving); }} />
    </View>}
    {sleeps.length === 1 && moving && <View style={{ flexBasis: "100%" }}>
      <TimeChoices value={sleep.occurred_at} now={now} timeZone={timeZone} onChange={(iso) => {
        setMoving(false);
        // Never later than now, or than it has already run.
        onStart(new Date(Math.min(Date.now(), iso ? new Date(iso).getTime() : Date.now())).toISOString());
      }} />
    </View>}
  </View>;
}

/**
 * Words she types on a saved row (its note, or a texture note): what's in the box now, what the phone has kept, the
 * write on its way, if any, and words whose write just failed. `gen` moves on when the box is reset, a write is given
 * up on, or a newer write takes over, so a write from before can't say it was kept. `sent` is null once a write was
 * given up on: it may still land, so whatever is in the box is written again, after it (writes are queued in order).
 */
export type Draft = { text: string; sent: string | null; gen: number; failed?: string; writing?: { text: string; gen: number; done: Promise<boolean> } };
export const newDraft = (sent: string): Draft => ({ text: sent, sent, gen: 0 });
/** Something in the box isn't kept yet, or is on its way. The row stays while it is, so the words can't be lost. */
export const draftUnsent = (draft: Draft) => draft.text.trim() !== draft.sent || !!draft.writing;
/** The box starts again at `value`, already kept (a texture that's no longer Other takes its note with it). */
export function resetDraft(draft: Draft, value: string) {
  Object.assign(draft, { text: value, sent: value, gen: draft.gen + 1, failed: undefined, writing: undefined });
}
/**
 * A write that never answered: the words stay unsent, and the next try starts a write of its own. What's kept is no
 * longer known (that write may still land), so even an emptied box is written, after it.
 */
export function abandonDraft(draft: Draft) {
  if (!draft.writing) return;
  Object.assign(draft, { gen: draft.gen + 1, sent: null, failed: draft.writing.text, writing: undefined });
}
/**
 * Writes what's in the box unless it's already kept. It counts as sent only once the phone has kept it, so a write that
 * fails leaves it unsent, and a second call while one is on its way waits on that write instead of making another. A
 * send made for her (`auto`: leaving a box, or the screen) doesn't retry words that just failed, so one failure is one
 * toast; her × or a change to the words does. Answers whether it's kept (`false` from `write` is a failure it has said).
 * A write that newer words took over from answers as they do, so a wait on it ends with what's now in the box.
 */
export function sendDraft(draft: Draft, write: (text: string) => unknown, auto = false): Promise<boolean> {
  const text = draft.text.trim();
  // Back to what's kept, with other words still on their way: those would land, so these are written again, after them.
  if (text === draft.sent && !draft.writing) return Promise.resolve(true);
  if (draft.writing?.text === text && draft.writing.gen === draft.gen) return draft.writing.done;
  if (auto && draft.failed === text) return Promise.resolve(false);
  // Newer words take over from a write on its way: that one, answering late or out of order, no longer counts, and what's
  // kept isn't known until the newer one answers (the older may land and the newer fail).
  if (draft.writing) Object.assign(draft, { gen: draft.gen + 1, sent: null });
  const gen = draft.gen;
  const done: Promise<boolean> = Promise.resolve()
    .then(() => write(text))
    .then((result) => result !== false, () => false)
    .then((kept) => {
      if (draft.writing?.done === done) draft.writing = undefined;
      // Taken over: as the newer write answers, or, with none on its way (the box was reset), failed only if what's in
      // the box now is what failed. Anything else is still to be written, by whoever waited on this.
      if (draft.gen !== gen) return draft.writing ? draft.writing.done : draft.failed !== draft.text.trim();
      if (kept) Object.assign(draft, { sent: text, failed: undefined });
      else draft.failed = text;
      return kept;
    });
  draft.writing = { text, gen, done };
  return done;
}

/** The optional row after a diaper: colour for a poo, and a note. Skipping it costs nothing. */
function Follow({ colors, under, color, texture, note, textureNote, onNoteChange, onTextureNoteChange, onNoteDone, onTextureLeft, onColor, onTexture, onFocusChange, onOpen, onPhoto }: {
  colors: boolean; color?: PoopColor; texture?: Texture | null;
  /** The doctor line for the colour she chose, straight under the colours, so she needn't scroll or close anything to see it. */
  under?: React.ReactNode;
  /** What she's typed, kept by the row, so it outlives this (another panel opening hides it) and the row knows what's unsent. */
  note: string; textureNote: string;
  onNoteChange: (text: string) => void; onTextureNoteChange: (text: string) => void;
  /** She left a box: what's in it is sent. `asked`: she pressed Done, so words that just failed are tried again. */
  onNoteDone: (asked?: boolean) => void;
  /** The texture is no longer Other, so its note goes. */
  onTextureLeft: () => void;
  /** Opens this diaper to add photos to it, what she wrote here sent first. Only where she can add them. */
  onPhoto?: () => unknown;
  onColor: (value?: PoopColor) => void; onTexture?: (value: Texture | null) => void; onFocusChange: (holding: boolean) => void;
  /** She opened the rest, so the row gives her as long as any other touch does. */
  onOpen: () => void }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(), input = useRef<TextInput>(null), [other, setOther] = useState(false),
    // Colours first: the rest waits behind one button, in whose place it opens. What's already there is never hidden.
    [open, setOpen] = useState(!!texture || !!note || !!textureNote), wantsNote = useRef(false),
    // The dock grows upward from its bottom edge, so there the rest opens over the colours: they, and the button that opens
    // and closes it, stay under her thumb (UI-07).
    up = useContext(GrowsUp);
  useEffect(() => { if (open && wantsNote.current) { wantsNote.current = false; input.current?.focus(); } }, [open]);
  // Hidden while a box has focus (another panel opening over it), no blur comes: it isn't held for that any more.
  useEffect(() => () => onFocusChange(false), []);
  const noteStyle = { minHeight: 52, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16, backgroundColor: c.tile, color: c.text, fontFamily: fonts.regular, fontSize: 16, lineHeight: 21 };
  const detailsButton = { minHeight: quickTarget, borderRadius: 16, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: c.tile } as const;
  const details = open && <>
    {colors && <>
      <Copy kind="small">Texture</Copy>
      <Chips label="Texture" options={textureOptions} value={texture ?? ""} onChange={(value) => {
        if (texture === "other") {
          onTextureLeft();
          onFocusChange(false);
        }
        onTexture?.(value === texture ? null : value as Texture);
      }} />
      {texture === "other" && <TextInput accessibilityLabel="Texture note" value={textureNote} placeholder="Texture note (optional)"
        placeholderTextColor={c.muted} selectionColor={c.accentText} returnKeyType="done" maxLength={textureNoteLimit} maxFontSizeMultiplier={0}
        onChangeText={onTextureNoteChange} onFocus={() => onFocusChange(true)} onSubmitEditing={() => onNoteDone(true)}
        onBlur={() => { onNoteDone(); onFocusChange(false); }} style={noteStyle} />}
    </>}
    <View style={{ flexDirection: up ? "row" : "column", gap: 8 }}>
    <TextInput key={fontScale} ref={input} accessibilityLabel="Add a note" value={note} onChangeText={onNoteChange} placeholder={other ? "What color? (optional)" : "Add a note (optional)"} placeholderTextColor={c.muted} selectionColor={c.accentText}
      returnKeyType="done" maxLength={1000} maxFontSizeMultiplier={0} onFocus={() => onFocusChange(true)} onSubmitEditing={() => onNoteDone(true)}
      onBlur={() => { onNoteDone(); onFocusChange(false); }}
      style={{ ...noteStyle, ...(up ? { flex: 1 } : {}) }} />
    {/* In the dock it sits beside the note, so the dock is no taller for the button that closes it. */}
    {!!onPhoto && <PressTarget accessibilityRole="button" accessibilityLabel="Add photo" accessibilityHint="Opens this diaper so you can add photos. What you wrote here stays."
      onPress={onPhoto} style={detailsButton}>
      <Icon name="camera-outline" size={20} color={c.accentText} />
      <Text key={`p:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} style={{ flexShrink: 1, fontFamily: fonts.semibold, fontSize: 15, lineHeight: 19, color: c.text }}>{up ? "Photo" : "Add photo"}</Text>
    </PressTarget>}
    </View>
  </>;
  return <View style={{ gap: 8, paddingHorizontal: 12, paddingBottom: 12 }}>
    {up && details}
    {colors && <View accessibilityRole="radiogroup" accessibilityLabel="Color" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {swatches.map((swatch) => {
        const on = swatch.value ? color === swatch.value : other;
        return <PressTarget key={swatch.label} accessibilityRole="radio" accessibilityLabel={swatch.label} accessibilityState={{ selected: on }}
          onPress={() => {
            tap();
            // Other has no stored colour: she says what it was in the note.
            if (!swatch.value) { setOther(!other); if (color) onColor(undefined); if (!other) { if (open) input.current?.focus(); else { wantsNote.current = true; setOpen(true); } } return; }
            setOther(false);
            onColor(on ? undefined : swatch.value);
          }}
          style={{ flexGrow: 1, flexBasis: fontScale >= 2 ? "45%" : fontScale >= 1.3 ? "30%" : "22%", minWidth: 0, minHeight: quickTarget, borderRadius: 16, paddingVertical: 6, alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: on ? c.action : c.tile }}>
          <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: swatch.fill ?? "transparent", borderWidth: 1, borderColor: c.outline }} />
          <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ fontFamily: fonts.semibold, fontSize: 12, lineHeight: 15, color: on ? c.onAction : c.text }}>{swatch.label}</Text>
        </PressTarget>;
      })}
    </View>}
    {under}
    {(!open || up) && <PressTarget accessibilityRole="button" accessibilityLabel={open ? "Hide details" : `Add details: ${[colors && "texture", "a note", onPhoto && "a photo"].filter(Boolean).join(", ")}`} accessibilityState={{ expanded: open }}
      // Closing takes a box she's typing in with it, and no blur comes, so what's in it is sent here.
      onPress={() => { tap(); if (open) { onNoteDone(); onFocusChange(false); } setOpen(!open); onOpen(); }} style={detailsButton}>
      <Icon name={open ? "remove" : "add"} size={20} color={c.accentText} />
      <Text key={`a:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} style={{ flexShrink: 1, fontFamily: fonts.semibold, fontSize: 15, lineHeight: 19, color: c.text }}>{open ? "Hide details" : "Add details"}</Text>
    </PressTarget>}
    {!up && details}
  </View>;
}

/** What just saved, with Undo. It fades on its own; nothing here needs an answer. */
export function SavedRow({ saved, compact, under, over, within, color, texture, textureNote, photos, now, day, timeZone, onUndo, onGone, onMove, onColor, onTexture, onTextureNote, onNote }: TextureFollow & { saved: Saved;
  /** A diaper she can add photos to: Add photo opens it, as Tap to fix does. */
  photos?: boolean;
  /** Another log is open: one line with Undo, so the dock never buries the page. */
  compact?: boolean;
  under?: React.ReactNode;
  /** What a docked row needs her to read first: a card over it, or the same words `within` it where its own take two lines. */
  over?: React.ReactNode; within?: React.ReactNode; color?: PoopColor; now: Date; day?: PastDay; timeZone?: string | null; onUndo: () => void; onGone: () => void;
  onMove: (iso: string | null) => void; onColor: (value?: PoopColor) => void; onNote: (note: string) => unknown }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(), reduced = useReducedMotion(), fade = useRef(new Animated.Value(1)).current,
    [choosing, setChoosing] = useState(false), [holding, setHolding] = useState(false), [touched, setTouched] = useState(0),
    undone = useRef(false),
    // A double tap's second tap lands just after this appears. Undo waits until it can't be that.
    appeared = useRef(Date.now()),
    /** The second tap of a double tap on Done or End lands here. Nothing on the row answers it. */
    settled = (times = 1) => Date.now() - appeared.current >= times * undoSettle,
    touch = () => setTouched((value) => value + 1),
    toast = useToast(),
    /**
     * What she types in the note and texture note. Kept here, not in `Follow`, so it outlives another panel opening (which
     * hides `Follow`), and so this row knows whether anything is unsent: while it is, the row neither fades nor goes.
     */
    drafts = useRef({ note: newDraft(""), texture: newDraft((textureNote ?? "").trim()) }).current,
    [noteText, setNoteText] = useState(""), [textureText, setTextureText] = useState(textureNote ?? ""),
    [unsent, setUnsent] = useState(false),
    writes = useRef({ onNote, onTextureNote }),
    anyUnsent = () => draftUnsent(drafts.note) || draftUnsent(drafts.texture),
    review = () => { if (!gone.current) setUnsent(anyUnsent()); },
    /** Sends what she has written that isn't kept yet; true once all of it is. Nothing after Undo: the entry is gone. */
    flush = (auto: boolean) => {
      if (undone.current) return Promise.resolve(true);
      const all = Promise.all([
        sendDraft(drafts.note, (text) => writes.current.onNote(text), auto),
        sendDraft(drafts.texture, (text) => writes.current.onTextureNote?.(text), auto),
      ]).then((kept) => kept.every(Boolean));
      review();
      void all.then(review);
      return all;
    },
    /** Opening it to fix it is under way, so a second tap doesn't open it twice. */
    opening = useRef(false),
    /** Tap to fix tried to write what she wrote, and is opening Edit: the row going doesn't try it again. */
    fixed = useRef(false),
    /** Ends the wait before Tap to fix opens Edit: Undo or the row going away cancels it. */
    stopFix = useRef<() => void>(undefined),
    gone = useRef(false),
    /**
     * Her × is taking the row away. Set in the tap itself, so an Undo in the same frame, or an Edit still waiting on what
     * she wrote, finds it at once: a kept-in-place row stays mounted after its ×, so `gone` never says so. Cleared again if
     * what she wrote couldn't be kept, so the row is hers to try again.
     */
    dismissed = useRef(false),
    /** Her × said to keep the entry, so its Undo is done with, even if the row has to stay open (`dismiss`). */
    kept = useRef(false), [keptShown, setKept] = useState(false),
    /**
     * She's leaving this row: what she wrote is sent (unless she undid the entry), tried again if it just failed, and it
     * goes back to fading once that's kept, so nothing waits on a screen she can't see. Done when what she wrote is written.
     */
    letGo = () => { setHolding(false); setChoosing(false); return flush(fixed.current); },
    /** Its "saved" was said to VoiceOver: once for each save, not again as she writes its note. */
    announced = useRef<Saved["key"] | undefined>(undefined);
  writes.current = { onNote, onTextureNote };
  useFocusEffect(useCallback(() => () => { void letGo(); }, []));
  // The row can leave while she's mid-note (a new log replaces it). What she wrote stays unless she undid the entry, and
  // words that just failed are tried once more, in case the phone can keep them now. Not when Tap to fix has just tried
  // them on its way to Edit: one failure, one toast.
  useEffect(() => () => { gone.current = true; stopFix.current?.(); void flush(fixed.current); }, []);
  useEffect(() => {
    if (saved.faded) { fade.setValue(0); return; }
    let active = true, timer: ReturnType<typeof setTimeout> | undefined;
    fade.setValue(1);
    void AccessibilityInfo.isScreenReaderEnabled().then((reader) => {
      if (!active) return;
      if (reader && !touched && announced.current !== saved.key) {
        announced.current = saved.key;
        AccessibilityInfo.announceForAccessibility(`${saved.label} saved.${saved.undo ? " Undo available." : ""}`);
      }
      // Never fade while something she wrote isn't kept, or while she is choosing a time or writing a note. The log
      // itself has already gone: Undo deletes it.
      if (unsent || ((holding || choosing) && !compact)) return;
      const shown = saved.until ? Math.max(0, saved.until - Date.now()) : undoShown(reader);
      timer = setTimeout(() => {
        if (reduced) return onGone();
        Animated.timing(fade, { toValue: 0, duration: 240, easing: easeOut, useNativeDriver: true }).start(({ finished }) => { if (finished) onGone(); });
      }, shown);
    });
    return () => { active = false; if (timer) clearTimeout(timer); fade.stopAnimation(); };
  }, [saved.key, saved.faded, holding, choosing, touched, compact, unsent]);
  // At the largest text, or where the words, the time, Undo and the × don't fit on one row (`savedRowFits`), the words get
  // their own row with the ×, and the time and Undo go under them, so the words never squeeze. Every target stays a
  // night target (56 pt) and Undo a full clearance from the ×, so below the largest text only the top padding tightens.
  const time = saved.at ? friendlyTime(saved.at, now, timeZone) : undefined,
    large = fontScale >= 2,
    stacked = large || !savedRowFits({ width, fontScale, time, undo: !!saved.undo }),
    label = savedLabel(saved.label), textScale = Math.min(fontScale, statusTextLimit),
    // One line where the words fit, a little smaller if that's all it takes: "Formula · 3 oz" on two lines pressed on Undo.
    // The guess is on the wide side: a second line is better than a cut amount.
    oneLine = label.length * 8 * 0.85 * textScale <= (stacked ? width - 34 - 24 - rowGap - 44 : savedRowRoom({ width, fontScale, time, undo: !!saved.undo })),
    // Words on two lines fill the row's height, so they get their own room above and below rather than touching its edges.
    said = (detail: string) => <View style={{ flex: 1, minWidth: 0, paddingVertical: oneLine ? 0 : 8 }}>
      <Text key={`l:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} {...(oneLine ? { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.8 } : {})}
        style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 19, color: c.text }}>{label}</Text>
      {/* The tick sits with "Saved", so the words above have the row's whole width. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Icon name="checkmark-circle" size={Math.round(14 * textScale)} color={c.accentText} />
        <Text key={`s:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} style={{ ...typeScale.caption, color: c.muted, flexShrink: 1 }}>{dots(detail)}</Text>
      </View>
    </View>,
    undo = !!saved.undo && <PressTarget accessibilityRole="button" accessibilityLabel={`Undo ${saved.label}`}
      // After a ×, still in its place (nothing moves), but dimmed and doing nothing: she chose to keep the entry.
      disabled={keptShown} accessibilityState={keptShown ? { disabled: true } : undefined}
      // Twice as long as the rest of the row: it's always on the right, where Done, End or Save formula was a moment before.
      onPress={() => { if (!settled(2) || undone.current || dismissed.current || kept.current) return; undone.current = true; stopFix.current?.(); onUndo(); }}
      // Always on the right, as on every toast. Whatever sits beside it that takes a tap (the words, or the time) stays a full clearance away.
      style={{ minHeight: quickTarget, minWidth: quickTarget, paddingHorizontal: 16, alignItems: "center", justifyContent: "center",
        ...(!stacked && (saved.recordId || saved.at) ? { marginLeft: undoClearance - rowGap } : {}) }}>
      <Text key={`u:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} style={{ fontFamily: fonts.bold, fontSize: 16, lineHeight: 20, color: c.accentText }}>Undo</Text>
    </PressTarget>;
  /**
   * The ×: only the row goes, as it would by itself. The entry stays, and Undo goes with the row. What she's written in it
   * is kept first, and the row goes only once all of it is, including anything she changed while it was being written
   * (sent once more). If it can't be kept, or the phone doesn't answer within `fixWait`, the row stays open with her
   * words in it to try again, and doesn't fade while they're unsent; its Undo stays done with. Like Undo, and for as long, it ignores the
   * second tap of the double tap that saved, and a second × while the first is writing.
   */
  async function dismiss() {
    if (!settled(2) || saved.faded || undone.current || dismissed.current || gone.current) return;
    dismissed.current = kept.current = true;
    setKept(true);
    stopFix.current?.();
    Keyboard.dismiss();
    // Each round writes what she changed while the last was writing; past a few, she's still typing: the row stays, and says so.
    for (let round = 0; ; round++) {
      if (round === 4) {
        toast("Your note isn't saved yet. Tap × to try again.");
        break;
      }
      let waited: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([flush(false), new Promise<"late">((done) => { waited = setTimeout(() => done("late"), fixWait); })]);
      clearTimeout(waited);
      if (gone.current || undone.current) return;
      if (outcome === "late") {
        abandonDraft(drafts.note);
        abandonDraft(drafts.texture);
        toast("Your note isn't saved yet. Tap × to try again.");
        break;
      }
      // It couldn't be kept, and the write's own toast said why.
      if (!outcome) break;
      if (!anyUnsent()) {
        setHolding(false);
        setChoosing(false);
        onGone();
        return;
      }
    }
    dismissed.current = false;
    review();
  }
  // A full clearance from Undo when it's beside it, as everything else that takes a tap is.
  const close = <PressTarget accessibilityRole="button" accessibilityLabel="Dismiss" onPress={dismiss}
    style={{ width: 44, minHeight: quickTarget, alignItems: "center", justifyContent: "center", ...(!stacked && saved.undo ? { marginLeft: undoClearance - rowGap } : {}) }}>
    <Icon name="close" size={20} color={c.muted} />
  </PressTarget>;
  /** Opens what saved, the same one, once what she wrote is written. */
  async function openFix() {
    if (!saved.recordId || !settled() || opening.current || dismissed.current) return;
    opening.current = true;
    tap();
    // What she wrote is written first, so Edit opens on it, but never after more than `fixWait`.
    let waited: ReturnType<typeof setTimeout> | undefined;
    const written = letGo().catch(() => undefined /* Edit still opens, on what's there. */);
    const outcome = await Promise.race([written, new Promise<void>((done) => {
      waited = setTimeout(done, fixWait);
      stopFix.current = () => { clearTimeout(waited); done(); };
    })]);
    clearTimeout(waited);
    stopFix.current = undefined;
    opening.current = false;
    // She undid it or dismissed it while it was being written, or the row is gone: there's nothing here to fix.
    if (undone.current || dismissed.current || gone.current) return;
    // What she wrote couldn't be kept, and its toast said so: the row stays, open, with her words in it, for her to try
    // again (Tap to fix, Done or ×), rather than Edit opening without them. Only a write that never answered (`fixWait`)
    // lets Edit open anyway.
    if (outcome === false) return;
    // What she changes in Edit, photos too, isn't this row's to undo: its Undo goes as she leaves, so coming back can't delete it.
    fixed.current = true;
    onGone();
    router.push({ pathname: "/edit", params: { id: saved.recordId! } });
  }
  const words = saved.recordId && !saved.faded
      ? <PressTarget accessibilityRole="button" accessibilityLabel={`Saved: ${saved.label}`} accessibilityHint="Opens it so you can fix it"
        onPress={() => openFix()} style={{ flex: stacked ? undefined : 1, minWidth: 0, minHeight: quickTarget, flexDirection: "row", alignItems: "center", gap: rowGap }}>
        {said("Saved · Fix")}
      </PressTarget>
      : <View style={{ flex: stacked ? undefined : 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: rowGap }}>{said("Saved")}</View>,
    chip = !!time && <TimeChip label={time} open={choosing} onPress={() => { if (!settled() || dismissed.current || undone.current) return; tap(); setChoosing(!choosing); }}
      // Nothing of the chip reaches toward Undo.
      hitSlop={{ top: 8, bottom: 8, left: 8, right: saved.undo ? 0 : 8 }} />;
  return <>{!stacked && over}<Animated.View pointerEvents={saved.faded ? "none" : undefined} accessibilityElementsHidden={saved.faded ? true : undefined} importantForAccessibility={saved.faded ? "no-hide-descendants" : undefined}
    style={{ opacity: fade, borderRadius: radii.toast, backgroundColor: c.surface, borderWidth: 1, borderColor: c.outline }}>
    {stacked
      // The largest text, or no room for one row: what saved on its own lines, then the time and Undo on theirs, at opposite ends and a full
      // clearance below the words, so nothing squeezes the words to a letter a line. A long time ("Yesterday 11:45 PM")
      // wraps under Undo rather than pushing out of the card.
      ? <View style={{ paddingTop: large ? 8 : 4, paddingHorizontal: 12, paddingBottom: 4, gap: within ? 0 : undoClearance }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: rowGap }}><View style={{ flex: 1, minWidth: 0 }}>{words}</View>{close}</View>
        {/* Its source's link is as tall as the clearance it stands in for. */}
        {within}
        {(chip || undo) && <View style={{ flexDirection: "row", alignItems: "center", justifyContent: chip && undo ? "space-between" : "flex-end", flexWrap: "wrap", gap: undoClearance }}>
          {chip}
          {undo}
        </View>}
      </View>
      : <View style={{ flexDirection: "row", alignItems: "center", gap: rowGap, minHeight: quickTarget, paddingLeft: 12 }}>
        {words}
        {chip}
        {undo}
        {close}
      </View>}
    {choosing && !compact && !!saved.at && <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
      <TimeChoices value={saved.at} now={now} day={day} timeZone={timeZone} onChange={(iso) => { setChoosing(false); onMove(iso); touch(); }} />
    </View>}
    {!!saved.follow && !compact && <Follow colors={saved.follow === "color"} under={under} onOpen={touch} color={color} texture={texture} note={noteText} textureNote={textureText} onFocusChange={setHolding}
      onNoteChange={(text) => { drafts.note.text = text; setNoteText(text); review(); }}
      onTextureNoteChange={(text) => { drafts.texture.text = text; setTextureText(text); review(); }}
      // Her × sends what's there itself; a box losing focus as it puts the keyboard away doesn't send it again. Done, her
      // own ask, tries again words that just failed; a blur alone doesn't, so one failure is one toast.
      onNoteDone={(asked) => { if (!dismissed.current) void flush(!asked); }}
      // While her × is keeping what's here, the colour and texture hold still, as the time and Undo do.
      onTextureLeft={() => { if (dismissed.current) return; resetDraft(drafts.texture, ""); setTextureText(""); review(); }}
      onTexture={(value) => { if (dismissed.current) return; onTexture?.(value); touch(); }}
      onColor={(value) => { if (dismissed.current) return; onColor(value); touch(); }}
      onPhoto={photos && saved.recordId ? () => openFix() : undefined} />}
  </Animated.View></>;
}

/**
 * The line under the colours. At the largest text it can come up under the edge of the page, so a message over the page
 * says it too: scrolling to it would move the colours from under her finger (UI-07).
 */
function SaidInSight({ line, children }: { line: StoolCall; children: React.ReactNode }) {
  const box = useRef<View>(null), toast = useToast(), { height } = useWindowDimensions(), tabs = useTabBarHeight();
  useEffect(() => { box.current?.measureInWindow?.((_x, y, _width, tall) => { if (y + Math.min(tall, 160) > height - tabs - getDockedFooterHeight()) toast(stoolLines[line]); }); }, []);
  return <View ref={box} collapsable={false}>{children}</View>;
}

/**
 * True where a panel's bottom edge holds still and it grows upward: Today's and Tracker's docks, over the tiles at the
 * bottom of the screen. Anywhere else (the log sheet, Add) a panel reads top-down from where it opened.
 */
export const GrowsUp = createContext(false);

/** A log's panel: what it's for, and when it happened. */
export function Panel({ title, detail, at, now, day, timeZone, needTime, onTime, children }: { title: string; detail?: string; at: string | null; now: Date; day?: PastDay; timeZone?: string | null;
  /** She tried to save on another day before saying when. */
  needTime?: boolean; onTime: (iso: string | null) => void; children: React.ReactNode }) {
  // On another day "now" would be wrong, so the times are already open, and asking. Nothing saves until she answers.
  const c = useColors(), { fontScale, width } = useWindowDimensions(), [open, setOpen] = useState(!!day), up = useContext(GrowsUp),
    showing = open || !!needTime, asking = !!day && !at;
  // The times open on the side away from her choices (UI-07): above them in a dock, which grows upward, and under them
  // everywhere else, so the Save or the side she's reaching for stays where it was.
  const times = <>
    {needTime && asking && <Text accessibilityLiveRegion="polite" key={`n:${fontScale}`} maxFontSizeMultiplier={wordsLimit(12, width)} style={{ ...typeScale.caption, color: c.accentText, paddingHorizontal: 2 }}>Choose a time first.</Text>}
    {showing && <TimeChoices value={at ?? (day ? zonedInstant(day.key, 12, 0, day.timezone).toISOString() : now.toISOString())} now={now} day={day} timeZone={timeZone} onChange={(iso) => { onTime(iso); setOpen(false); }} />}
  </>;
  return <View style={{ backgroundColor: c.surface, borderRadius: radii.card, padding: 12, gap: 10 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      {/* At most twice its size, so at the largest text the choices under it are still in sight without scrolling the panel. */}
      <Text key={fontScale} maxFontSizeMultiplier={statusTextLimit} style={{ flexShrink: 1, fontFamily: fonts.semibold, fontSize: 15, lineHeight: 19, color: c.text, paddingHorizontal: 2 }}>
        {title}{detail ? <Text style={{ fontFamily: fonts.regular, fontSize: 13, color: c.muted }}>{`  ${dots(detail)}`}</Text> : null}
      </Text>
      <TimeChip label={at ? friendlyTime(at, now, timeZone) : day ? "Choose a time" : "Now"} open={showing} asking={asking} onPress={() => { tap(); setOpen(!showing); }} />
    </View>
    {up && times}
    {children}
    {!up && times}
  </View>;
}

const amountDone = "amount-done";
/** An amount to step up or down, whose middle changes the unit. */
export function AmountStepper({ amount, onChange, note, keep, steps, label = "Amount" }: { amount: AmountChoice; onChange: (next: AmountChoice) => void; note?: string; label?: string;
  /** A note that comes and goes ("Same as last time"): its line is kept while it's gone, so the buttons under it never move. */
  keep?: string; steps?: Record<"oz" | "ml", number>; }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), [text, setText] = useState<string | null>(null),
    shown = note ?? "Tap the number to type it",
    room = [shown, keep ?? "", "Tap the number to type it"].reduce((long, line) => (line.length > long.length ? line : long)),
    unitWord = amount.unit === "oz" ? "oz" : "mL",
    step = (direction: 1 | -1, label: string) => <PressTarget accessibilityRole="button" accessibilityLabel={label} onPress={() => { tap(); setText(null); onChange({ unit: amount.unit, amount: stepAmount(amount, direction, steps) }); }}
      style={{ width: 64, minHeight: quickTarget, alignItems: "center", justifyContent: "center" }}>
      <Icon name={direction > 0 ? "add" : "remove"} size={24} color={c.text} />
    </PressTarget>,
    // Both units in sight, so the one she wants is one tap whatever else is on the panel.
    unit = (value: "oz" | "ml", word: string, spoken: string) => {
      const on = amount.unit === value;
      return <PressTarget key={value} accessibilityRole="radio" accessibilityLabel={spoken} accessibilityState={{ selected: on, checked: on }} onPress={() => { if (on) return; tap(); setText(null); onChange(amount.amount > 0 ? changeUnit(amount, steps) : { unit: value, amount: 0 }); }}
        style={{ minWidth: 48, minHeight: 56, alignItems: "center", justifyContent: "center", borderRadius: 13, backgroundColor: on ? c.action : "transparent" }}>
        <Text key={fontScale} maxFontSizeMultiplier={1.6} style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, color: on ? c.onAction : c.text }}>{word}</Text>
      </PressTarget>;
    };
  return <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 20, backgroundColor: c.tile }}>
    {step(-1, "Less")}
    <View style={{ flex: 1, minHeight: quickTarget, alignItems: "center", justifyContent: "center", paddingVertical: 4, gap: 2 }}>
      {/* In large text the unit goes under the number whatever its width, so a step from 3 to 3.5 can't wrap it there and push the milks down. */}
      <View style={{ flexDirection: fontScale >= 1.5 ? "column" : "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 8 }}>
        <TextInput key={fontScale} accessibilityLabel={`${label} in ${unitWord}`} value={text ?? String(amount.amount)} keyboardType="decimal-pad" selectTextOnFocus selectionColor={c.accentText} maxLength={8} inputAccessoryViewID={amountDone} maxFontSizeMultiplier={statusTextLimit}
          onChangeText={(typed) => {
            const decimal = typed.trim().replace(",", ".");
            setText(typed);
            onChange({ unit: amount.unit, amount: /^(?:\d+\.?\d*|\.\d+)$/.test(decimal) ? Number(decimal) : 0 });
          }}
          style={{ minWidth: 48, minHeight: 44, borderBottomWidth: 1, borderBottomColor: c.muted, textAlign: "center", fontFamily: fonts.semibold, fontSize: 20, lineHeight: 25, color: c.text, fontVariant: ["tabular-nums"] }} />
        <View accessibilityRole="radiogroup" accessibilityLabel="Unit" style={{ flexDirection: "row", borderRadius: 14, padding: 2, backgroundColor: c.surface }}>
          {unit("oz", "oz", "Ounces")}
          {unit("ml", "mL", "Milliliters")}
        </View>
      </View>
      <View>
        {/* The longest line it can show holds the room, unseen; what it shows now sits over it. */}
        <Text key={`k:${fontScale}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" maxFontSizeMultiplier={statusTextLimit} style={{ ...typeScale.caption, textAlign: "center", opacity: 0 }}>{room}</Text>
        <Text key={`d:${fontScale}`} maxFontSizeMultiplier={statusTextLimit} style={{ ...typeScale.caption, color: c.muted, textAlign: "center", position: "absolute", top: 0, left: 0, right: 0 }}>{shown}</Text>
      </View>
      <KeyboardDone id={amountDone} />
    </View>
    {step(1, "More")}
  </View>;
}

/** What the panel asks for. `made` and `from_bottle` are settled as it saves (`formulaAdditions`), against the rows then. */
type BottleSave = Pick<BottleChoice, "amount" | "unit" | "contents"> & { made?: BottleSize | null; from_bottle?: string | null };
/** The longest each line can be, to hold its room (UI-07): sizes stop at `bottleMax`, and mL keep their tenth. */
const leftRoom = "Leaves 999.99 mL · good for 1 hour", sizeRoom = "999.99 mL in the bottle";

/**
 * The amount, the unit, and the two milks. Choosing a milk saves it. With a usual formula bottle set (or one still in
 * hand), formula also says how much was made, or that it's the same bottle, so Today can count down what's left. Past its
 * hour the same bottle can still be chosen, as it's what she drank, but the log starts from a new one.
 */
function BottlePanel({ start, usual, rows, childId, detail, at, now, day, timeZone, needTime, onTime, onSave, twoColumns }: { start: BottleChoice; usual: BottleSize | null; rows: readonly BabyRecord[]; childId: string; detail?: string; at: string | null; now: Date; day?: PastDay; timeZone?: string | null; needTime?: boolean; onTime: (iso: string | null) => void; onSave: (bottle: BottleSave) => void; twoColumns?: boolean }) {
  const c = useColors(), { fontScale } = useWindowDimensions(),
    // Read once as it opens, against the time it really is (the screen's clock can be half a minute behind), so the choice
    // can't vanish under her thumb as the hour runs out (UI-07). The save checks it again (`formulaAdditions`): kept open
    // past the hour, it's still from that bottle, with no new hour.
    offer = () => day ? null : bottleInHand(rows, new Date(), childId),
    [opened, setOpened] = useState(offer),
    // Back to Now from a time she set, it's read again then: the bottle the other phone deleted or replaced meanwhile isn't offered.
    [lastAt, setLastAt] = useState(at),
    openedNow = lastAt !== at && !at ? offer() : opened,
    // A time she sets is hers to change: the bottle is the one in hand then, if any, so a feed moved to before it was made
    // isn't offered it. It's read when she sets the time, not again as the rows refresh: the other phone deleting
    // the bottle never swaps her source (and what she typed) for a new bottle. The save checks it (`formulaAdditions`).
    time = at ? new Date(at) : now,
    [timed, setTimed] = useState<{ at: string | null; left: BottleLeftover | null }>({ at: null, left: null }),
    leftAtTime = timed.at === at ? timed.left : at ? leftoverAt(rows, time, childId) : null,
    leftover = !at ? openedNow : leftAtTime,
    [source, setSource] = useState<BottleSource>(() => sourceStart(opened)),
    // The bottle she tapped as past its hour. It takes that tap, not one from inside the hour: the log never starts from one by itself.
    [picked, setPicked] = useState<string | null>(null),
    fromLeft = source === "leftover" && !!leftover && (!leftover.expired || picked === leftover.bottleId),
    // The very first bottle starts at the usual size, not 3 oz.
    fresh = start.fromLast || !usual ? { amount: start.amount, unit: start.unit } : { amount: usual.amount, unit: usual.unit },
    firstDrank = (from: BottleSource): AmountChoice => (from === "leftover" && leftover ? { amount: leftover.amount, unit: leftover.unit } : fresh),
    [bottle, setBottle] = useState<AmountChoice>(() => firstDrank(source)),
    // Which bottle Drank was started from: a time moved from one bottle's hour into another's starts it again too.
    drawn = fromLeft ? leftover!.bottleId : "new",
    [shown, setShown] = useState(drawn),
    // What was left in it, as Drank started. The other phone's feed from it since makes that less.
    offered = fromLeft ? `${leftover!.amount} ${leftover!.unit}` : "",
    [started, setStarted] = useState(offered),
    // Whether Drank is hers now, even set to what it started from.
    [hers, setHers] = useState(false),
    [made, setMade] = useState<BottleSize | null>(() => usual ?? (opened?.expired ? null : opened?.made) ?? null),
    // From a leftover with no usual size set, it's still formula with a bottle to show.
    formula = !!made || fromLeft,
    invalid = bottle.amount <= 0 || bottle.amount > 10000,
    same = !fromLeft && start.fromLast && bottle.amount === start.amount && bottle.unit === start.unit,
    left = fromLeft ? leftAfter({ amount: leftover!.amount, unit: leftover!.unit }, bottle) : made ? leftAfter(made, bottle) : 0,
    unit = fromLeft ? leftover!.unit : made?.unit ?? "ml",
    // When what it leaves stops being good: the leftover's own hour, or a new bottle's from its time. Ticked right then.
    // Its bottle's start as the rows have it now: corrected on the other phone, the hour it keeps moves with it (the source doesn't).
    kept = fromLeft ? rows.find((row) => row.id === leftover!.bottleId) : undefined,
    until = fromLeft ? (kept && Number.isFinite(Date.parse(kept.occurred_at)) ? Date.parse(kept.occurred_at) + bottleGoodFor : Date.parse(leftover!.goodUntil)) : time.getTime() + bottleGoodFor,
    clock = useBoundaryClock(now, until),
    // A feed logged more than an hour back has nothing still good, whichever bottle it came from. On another day with no
    // time yet, it was then, not now: nothing it leaves is good now either.
    passed = (!!day && !at) || until <= clock.getTime(),
    leaves = left > 0 ? `Leaves ${amountWords(left, unit)} · ${passed ? "past 1 hour" : fromLeft ? "keeps its hour" : "good for 1 hour"}` : "Nothing left over",
    step = (direction: 1 | -1) => <PressTarget accessibilityRole="button" accessibilityLabel={direction > 0 ? "More made" : "Less made"} disabled={fromLeft}
      importantForAccessibility={fromLeft ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={fromLeft}
      onPress={() => { if (!made) return; tap(); setMade({ unit: made.unit, amount: Math.min(bottleMax[made.unit], stepAmount(made, direction)) }); }}
      style={{ width: 64, minHeight: quickTarget, alignItems: "center", justifyContent: "center", opacity: fromLeft ? 0 : 1 }}>
      <Icon name={direction > 0 ? "add" : "remove"} size={24} color={c.text} />
    </PressTarget>;
  if (timed.at !== at) setTimed({ at, left: leftAtTime });
  if (lastAt !== at) {
    setLastAt(at);
    setOpened(openedNow);
  }
  if (shown !== drawn) {
    // Chosen, offered no longer for the time she set, or another bottle's for it: Drank starts again from that bottle.
    setShown(drawn);
    setStarted(offered);
    setBottle(firstDrank(fromLeft ? "leftover" : "new"));
    setHers(false);
  } else if (started !== offered) {
    // Less in the same bottle now: Drank follows it, unless she's set her own.
    setStarted(offered);
    if (!hers) setBottle(firstDrank("leftover"));
  }
  function choose(from: string) {
    // Kept even when it's what's showing already: her tap says which, so a time she sets after can't bring the other back.
    if (from !== (fromLeft ? "leftover" : "new")) tap();
    setSource(from as BottleSource);
    setPicked(from === "leftover" && leftover?.expired ? leftover.bottleId : null);
  }
  return <Panel title="Bottle" detail={detail} at={at} now={now} day={day} timeZone={timeZone} needTime={needTime} onTime={onTime}>
    {!!leftover && <Chips label="Formula" value={fromLeft ? "leftover" : "new"} onChange={choose} limit={statusTextLimit}
      options={[{ label: leftover.expired ? "Same bottle, past 1 hour" : `Same bottle, ${amountWords(leftover.amount, leftover.unit)} left`, value: "leftover" }, { label: "New bottle", value: "new" }]} />}
    {/* The same row either way, its size line holding the room of the longer wording, so choosing never moves the milks under it (UI-07). */}
    {formula && <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 20, backgroundColor: c.tile }}>
        {step(-1)}
        <View style={{ flex: 1 }}>
          <HeldLine room={sizeRoom} limit={statusTextLimit} style={{ textAlign: "center", fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22 }}
            text={fromLeft ? `${amountWords(leftover!.amount, leftover!.unit)} in the bottle` : `Made ${amountWords(made!.amount, made!.unit)}`} />
        </View>
        {step(1)}
      </View>
      <HeldLine tone="muted" text={leaves} room={leftRoom} limit={statusTextLimit} />
    </View>}
    {formula && <Copy kind="small" tone="muted" limit={statusTextLimit} lines={1}>Drank</Copy>}
    {/* A new source starts its own Drank, so what she typed for the other can't stay on screen. */}
    <AmountStepper key={drawn} amount={bottle} onChange={(next) => { setBottle(next); setHers(true); }} label={formula ? "Drank" : "Amount"} note={invalid ? "Enter a valid amount" : same ? "Same as last time" : undefined} keep="Same as last time" />
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {(["breast_milk", "formula"] as const).map((contents) => <Option key={contents} label={`Save ${contentWords[contents].toLowerCase()}`} height={64} twoColumns={twoColumns}
        disabled={invalid} onPress={() => { if (!invalid) onSave({ ...bottle, contents, ...(contents === "formula" ? { made, from_bottle: fromLeft ? leftover!.bottleId : null } : {}) }); }} />)}
    </View>
  </Panel>;
}

export function useLogFlow<P extends string>(pastDay?: PastDay,
  /** Takes over from the row that says it saved, for a page that closes when something's logged. `current` is whether she's still on what she saved from. */
  afterSave?: (saved: Saved, current: boolean) => void) {
  const b = useBaby(), toast = useToast(),
    [panel, setPanel] = useState<P | null>(null),
    [at, setAt] = useState<string | null>(null),
    [saved, setSaved] = useState<Saved | null>(null),
    /**
     * The temperature whose fever line is showing. It's kept apart from `saved`, so tidying away a faded row never takes
     * the line with it: only Undo, leaving the screen, or the baby changing (`setNotice(null)`) does.
     */
    [notice, setNotice] = useState<Saved | null>(null),
    [needTime, setNeedTime] = useState(false),
    // A ref, not state, so two taps in the same frame cannot both start a write.
    writing = useRef(false),
    keys = useRef(0),
    /** Moves on whenever what's open changes, so a save finishing late leaves what she's doing now alone. */
    views = useRef(0),
    /** When this entry happened. On another day only she can say, so until she has, nothing saves. */
    when = () => {
      if (at) return new Date(at);
      if (!pastDay) return new Date();
      tap();
      setNeedTime(true);
      return null;
    },
    change = (iso: string | null) => { setAt(iso); setNeedTime(false); };
  /** `action` answers null when, by the time it ran, there was nothing it could do: then nothing shows as saved. */
  async function save(label: string, action: () => Promise<(() => Promise<unknown>) | null>, { onError, ...details }: Pick<Saved, "recordId" | "at" | "follow" | "until" | "temperature"> & { onError?: (message: string) => void } = {},
    /** What's only known once the write is done, such as when Undo's time ends. */
    after?: () => Pick<Saved, "until" | "held">) {
    if (writing.current) {
      onError?.("Another log is saving. Try again in a moment.");
      return;
    }
    writing.current = true;
    const view = views.current;
    try {
      const undo = await action(), current = view === views.current;
      if (!undo) return;
      tap("success");
      if (current) {
        setPanel(null);
        setAt(null);
        setNeedTime(false);
      }
      const done = { key: ++keys.current, label, undo, ...details, ...after?.() };
      if (current && done.temperature) setNotice(done);
      if (afterSave) afterSave(done, current); else setSaved(done);
    } catch (e) { (onError ?? toast)(messageFor(e)); }
    finally { writing.current = false; }
  }
  /** A follow-up to what just saved. It is its own queued change, so it works offline and Undo still removes the entry. */
  /** Returns when it's written, for anything that must wait for it. */
  function amend(change: Parameters<typeof amendCare>[2]) {
    if (!saved?.recordId) return undefined;
    // Undo's delete follows this change, as its own, before it's queued.
    const id = Crypto.randomUUID();
    saved.undo?.mine?.add(id);
    // Whether the phone kept it, for what must wait on that (a × with a note in it). A failure says so in a toast.
    return amendCare(b, saved.recordId, change, id).then(() => true, (e) => { toast(messageFor(e)); return false; });
  }
  async function undo() {
    if (!saved?.undo) return;
    const action = saved.undo, key = saved.key;
    setSaved(null);
    setNotice((shown) => (shown?.key === key ? null : shown));
    tap();
    try { await action(); } catch (e) { toast(messageFor(e)); }
  }
  function toggle(name: P) {
    tap();
    views.current++;
    setAt(null);
    setNeedTime(false);
    setSaved(placeBack);
    setPanel(panel === name ? null : name);
  }
  /** Something else opened, or the baby changed. */
  function close() {
    views.current++;
    setPanel(null);
    setAt(null);
    setNeedTime(false);
    setSaved(placeBack);
  }
  return { panel, at, saved, setSaved, notice, setNotice, needTime, when, change, save, amend, undo, toggle, close };
}

type QuickProps = {
  child: Child;
  rows: BabyRecord[];
  /** Cached feeds missing from the current read, including older timers awaiting confirmation. */
  absentFeeds?: WeakSet<BabyRecord>;
  /** Tracker can see older feeds outside the recent timer window. */
  dayRows?: BabyRecord[];
  now: Date;
  /** Logging a day that isn't today: entries get that day's time, and nothing runs. */
  pastDay?: PastDay;
  /** Where the page doesn't already say whose log this is: the panel and what saved both name the baby. */
  who?: string;
  afterSave?: (saved: Saved, current: boolean) => void;
  /** A sheet (Add): a diaper's photo and details take its place, so Save and Back land where she was before it. */
  opensInPlace?: boolean;
};
type QuickPanelName = "breast" | "bottle" | "diaper" | "sleep";

/** What the breast, bottle, diaper and sleep panels know and do, so anywhere that shows `QuickPanels` logs the same way. */
export function useQuickLog({ child, rows, absentFeeds, dayRows, now, pastDay, who, afterSave, opensInPlace }: QuickProps) {
  const b = useBaby(), toast = useToast(), openOnce = useOpenOnce(),
    [pending, setPending] = useState<PendingTap>(),
    flow = { ...useLogFlow<QuickPanelName>(pastDay, afterSave), pending },
    { when } = flow,
    save: typeof flow.save = (label, action, details, after) => flow.save(who ? `${label}, for ${who}` : label, action, details, after),
    timeZone = b.state.bootstrap!.profile.timezone,
    // A timer started on an older build is still running; it finishes on its own card first.
    legacyTimer = activeTimer(b.state)?.child_id === child.id,
    running = pastDay ? undefined : runningFeed(rows, child.id, now),
    next = running ? undefined : nextSide(rows, child.id),
    // On another day, that day's own feeds too: the bottle in hand then can be older than the recent ones.
    bottleRows = pastDay && dayRows ? [...rows, ...dayRows] : rows,
    openSleeps = pastDay ? [] : careGlance(rows, child.id, now, timeZone).openSleeps, openSleep = openSleeps[0],
    last = rows.find((row) => row.kind === "feeding" && row.child_id === child.id && row.data.method === "breast"),
    savedRow = flow.saved?.recordId ? b.records.find((row) => row.id === flow.saved!.recordId) : undefined,
    /** A feed that's already over, being set up to save whole: what it starts from. Closing the panel lets it go. */
    [finishing, setFinishing] = useState<{ side?: FeedSide | "both"; start: string | null } | null>(null);
  // A tap meant for one baby can't land on the other.
  useEffect(() => flow.close, [child.id]);
  useEffect(() => setFinishing(null), [flow.panel, child.id]);
  function toggle(name: QuickPanelName) {
    if (name === "breast" && legacyTimer && !pastDay) return toast("A feeding timer is running. Finish it from the timer above.");
    flow.toggle(name);
  }
  function side(choice: FeedSide | "both", live = false) {
    const time = when();
    if (!time) return;
    // Choosing a time means logging a past feed unless she explicitly starts a timer.
    if (pastDay || (flow.at && !live)) return setFinishing({ side: choice, start: new Date(Math.floor(time.getTime() / 60_000) * 60_000).toISOString() });
    if (choice === "both") {
      const record = careWrite("feeding", child.id, { method: "breast", side: "both" }, time);
      return save("Both sides", () => startFeed(b, record), { recordId: record.id, at: record.occurred_at });
    }
    const record = feedWrite(child.id, choice, time);
    return save(word[choice], () => startFeed(b, record), { recordId: record.id, at: record.occurred_at });
  }
  /** Opens a feed that's already over, from the time she chose. With none it ended just now, and its length says when it began. */
  function finish() {
    tap();
    setFinishing({ start: flow.at });
  }
  /** A finished feed in one write: no timer, and a length only when she gave one. It can't end the feed that's running. */
  function finished(choice: FinishedChoice, onError: (message: string) => void) {
    const record = careWrite("feeding", child.id, { method: "breast", side: choice.side, ...(choice.minutes ? { duration_minutes: choice.minutes } : {}) }, new Date(choice.start));
    record.preserve_running_feed = true;
    return save(careSummary("feeding", record.data, record.occurred_at), () => logCare(b, record, (state) => {
      // Checked in the write, with what this phone holds then: another phone may have started one since she opened this. Newer
      // than it, this would be the newest feed and end it.
      const feed = runningFeed(pendingRecords(state).filter(row => !absentFeeds?.has(row)), child.id);
      if (feed && Date.parse(choice.start) >= Math.min(Date.parse(feed.started_at), Date.parse(feed.record.occurred_at)))
        throw Error("A feed is running for this baby. Log this one before it started, or end that one first.");
      return state;
    }, undefined, true), { recordId: record.id, onError });
  }
  function bottle({ made, from_bottle, ...choice }: BottleSave) {
    const time = when();
    if (!time) return;
    // The bottle is checked again now, against the rows as they are: deleted on the other phone, the feed saves with no
    // link and no bottle of its own, never as a new hour on old formula.
    const record = careWrite("feeding", child.id, { method: "bottle", amount: choice.amount, unit: choice.unit, ...(choice.contents ? { contents: choice.contents } : {}),
      ...(choice.contents === "formula" ? formulaAdditions(from_bottle, made, bottleRows, time, child.id) : {}) }, time);
    return save(`${choice.contents ? contentWords[choice.contents] : "Bottle"}, ${choice.amount} ${choice.unit === "oz" ? "oz" : "mL"}`,
      () => logCare(b, record, undefined, undefined, true), { recordId: record.id, at: record.occurred_at });
  }
  function diaper(type: DiaperType) {
    const time = when();
    if (!time) return;
    const record = careWrite("diaper", child.id, { type }, time);
    // "Both" is the small button's word. Away from Pee and Poo beside it, what was saved says which two.
    return save(diaperWords[type], () => logCare(b, record, undefined, undefined, true), { recordId: record.id, at: record.occurred_at, follow: hasPoo(type) ? "color" : "note" });
  }
  /**
   * A diaper with a photo, colour, texture or a note, saved once from its own page: for this baby, at the time chosen
   * here (on another day, asked first). Nothing is saved until she taps Save there, so it can't be logged twice.
   */
  function diaperDetails() {
    const time = when();
    if (!time) return;
    openOnce({ pathname: "/edit", params: { kind: "diaper", details: "1", child: child.id, when: time.toISOString() } }, !!opensInPlace);
  }
  /** On another day a sleep is logged whole: when it started, and how long. */
  function sleepFor(minutes: number) {
    const start = when();
    if (!start) return;
    const record = careWrite("sleep", child.id, { end_at: new Date(start.getTime() + minutes * 60_000).toISOString() }, start);
    return save(careSummary("sleep", record.data, record.occurred_at), () => logCare(b, record, undefined, undefined, true), { recordId: record.id, at: record.occurred_at });
  }
  /** Ends every running sleep at `time` by setting when it ended. When it began never moves. */
  function endSleeps(time: Date) {
    if (!openSleep) return;
    // The family as it is when she taps. If her place there changes while the screen reader is asked, nothing ends and the
    // card stays as it was. All or none, and she's told, so it doesn't look like a tap that didn't land.
    const before = b.state.bootstrap?.spaces,
      // A sleep can't end before it began, even if the chosen time says so.
      first = { ...openSleep.data, end_at: new Date(Math.max(time.getTime(), new Date(openSleep.occurred_at).getTime())).toISOString() };
    // Held while Undo shows, like a feed's Done, so Undo only takes it back. Once the other phone's end has stood instead, there's nothing to undo.
    return heldTap(openSleeps.length > 1 ? `${openSleeps.length} sleeps ended` : careSummary("sleep", first, openSleep.occurred_at), async (hold) => {
      const ids = await queueSleepEnds(b, openSleeps.map((row) => row.id), time, hold, before);
      if (!ids) toast(sleepsChanged);
      return ids && { ids, undo: async () => { if (!(await takeBack(b, ids))) throw Error("This sleep has already ended. You can change it in Tracker."); } };
    }, { id: openSleep.id, action: "sleep", at: time });
  }
  function sleep() {
    const time = when();
    if (!time) return;
    if (openSleep) return endSleeps(time);
    const record = careWrite("sleep", child.id, {}, time);
    return save("Sleep started", () => logCare(b, record, undefined, undefined, true), { recordId: record.id, at: record.occurred_at });
  }
  /** A timer tap waits on this phone as long as Undo is offered, however long that is for her. Tapping what saved opens the record. */
  async function heldTap(label: string, action: (hold: number) => Promise<{ ids: string[]; undo: () => Promise<unknown> } | null>, tap: PendingTap) {
    let until = 0, held: string[] = [];
    // Claim the write before the first await, including the VoiceOver check.
    return save(label, async () => {
      setPending(tap);
      try {
        const shown = undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false));
        const queued = await action(shown + undoGrace);
        if (!queued) return null;
        // Undo's time starts once the tap is written, however long that took, and what this tap queued waits that long too.
        until = Date.now() + shown;
        held = queued.ids;
        await holdLonger(b, held, until + undoGrace);
        return queued.undo;
      } finally { setPending(undefined); }
    }, { recordId: tap.id }, () => ({ until, held }));
  }
  return { child, rows, dayRows, bottleRows, now, pastDay, who, flow, timeZone, legacyTimer, running, next, openSleep, openSleeps, last, savedRow, finishing, setFinishing, toggle, side, finish, finished, bottle, diaper, diaperDetails, sleepFor, sleep, endSleeps, heldTap };
}
type Quick = ReturnType<typeof useQuickLog>;

/** A quick tile says what's under way, so it reads the same wherever it's shown. */
export function quickFace({ running, legacyTimer, openSleep, openSleeps, pastDay }: Quick, tracker: Tracker): { icon: IconName; label: string; hint: string } {
  if (tracker.id === "breast" && (running || legacyTimer) && !pastDay) return { icon: tracker.icon, label: running?.paused ? "Paused" : "Feeding", hint: tracker.detail! };
  if (tracker.id === "sleep" && openSleep) return { icon: "moon", label: "Sleeping", hint: openSleeps.length > 1 ? `${openSleeps.length} sleeps are running. Ends them` : "Ends the current sleep" };
  return { icon: tracker.icon, label: tracker.label, hint: tracker.detail! };
}

/** What just saved, a running feed or sleep, and whichever quick panel is open. Its tiles can be anywhere. */
export function QuickPanels({ quick, keepsPlace, section = "all", pageSays, twoColumns }: { quick: Quick;
  /** The tiles are right under this, rather than docked at the bottom where it can't move them. */
  keepsPlace?: boolean;
  section?: "all" | "status" | "panel";
  /** Today's own card with the doctor line is right under this, so it isn't said twice. In large text this says it, and the card waits (`LogNews`). */
  pageSays?: boolean;
  twoColumns?: boolean;
}) {
  const b = useBaby(), toast = useToast(), { child, rows, now, pastDay, who, flow, timeZone, running, next, openSleep, openSleeps, last, savedRow, finishing, setFinishing, side, finish, finished, bottle, diaper, diaperDetails, sleepFor, sleep, endSleeps, heldTap } = quick,
    { at, saved, setSaved, needTime, change, amend, undo } = flow, whose = who ? `For ${who}` : undefined,
    panel = section === "status" ? null : flow.panel,
    // Diaper photos are a family's parents', or hers: a caregiver is offered the details without them.
    photos = (space?: string) => addsDiaperPhotos(b.state.bootstrap, space ?? spaceForNew(b.state, { kind: "diaper", child_id: child.id, data: {} })),
    showStatus = section !== "panel";
  // Docked tiles sit under the status and anchor it; the lead and an inline log read from the top.
  const topDown = section === "status" || !!keepsPlace;
  // In the dock, with what just saved, on the side away from the tiles, so choosing White moves none of the buttons. It's
  // read from the saved entry, so a corrected colour takes it away. After this it's on Today, the entry and its row.
  const call = showStatus && !pageSays && !!saved && !saved.faded && savedRow && doctorLine(savedRow, b.state.bootstrap, b.records),
    // Read top-down, it goes straight under the colours, and grows only what's below the one she tapped.
    underColors = topDown && saved?.follow === "color" && !flow.panel;
  const doctor = !!call && isStoolCall(call) && (underColors ? <SaidInSight key={call} line={call}><StoolLine compact line={call} childId={savedRow!.child_id} /></SaidInSight>
    : <Card style={{ paddingTop: 12, paddingBottom: 2, paddingHorizontal: 14 }}>{/* Read top-down, Today's own card waits while this says it, so this has the doctor to call. */}
      <StoolLine compact line={call} childId={topDown ? savedRow!.child_id : undefined} /></Card>);
  const justSaved = showStatus && !!saved && <SavedRow key={saved.key} saved={saved.held && !saved.held.every((id) => undoable(b.state.outbox.find((m) => m.id === id))) ? { ...saved, undo: undefined } : saved} compact={!!flow.panel} under={underColors && doctor}
      // Docked, it's over the row, or in it where the row is on two lines: a second card there ran off the top of a small phone.
      over={!topDown && doctor} within={!topDown && !!call && isStoolCall(call) && <StoolLine compact line={call} />} now={now} day={pastDay} timeZone={timeZone} color={savedRow?.data.color ?? undefined}
      texture={savedRow?.data.texture} textureNote={savedRow?.data.texture_note} photos={savedRow?.kind === "diaper" && photos(savedRow.space_id)} onUndo={() => void undo()}
      onGone={() => setSaved(keepsPlace ? keepPlace(saved) : (current) => (current?.key === saved.key ? null : current))}
      onMove={(iso) => {
        const moved = iso ?? new Date().toISOString();
        setSaved({ ...saved, at: moved });
        // A running feed's time is its start, so the clock on the card follows. The API moves its own copy the same way.
        amend((row) => ({ occurred_at: moved, ...(row.data.actions ? { data: { ...row.data, actions: retimedActions(row.data.actions, moved) } } : {}) }));
      }}
      // An explicit null clears it: the API keeps a field a PATCH leaves out.
      onColor={(color) => amend((row) => ({ data: { ...row.data, color: color ?? null } }))}
      onTexture={(texture) => amend((row) => ({ data: withDiaperTexture(row.data, texture) }))}
      onTextureNote={(note) => amend((row) => row.data.texture === "other" ? { data: withDiaperTexture(row.data, "other", note) } : {})}
      onNote={(note) => amend((row) => (row.body === note ? {} : { body: note }))} />;
  return <QuickWritePending.Provider value={!!flow.pending}>
    {/* Docked at the bottom, what just saved grows upward over the running card, which stays put. Read top-down (the
      large-text lead, or inline above the tiles), it goes under the card instead, so a Switch never pushes down the card
      it was tapped on. */}
    {!topDown && justSaved}
    {showStatus && running && <RunningCard feed={running} writing={flow.pending} timeZone={timeZone}
      onAction={(kind) => {
        const at = new Date(),
          label = kind === "finish" ? careSummary("feeding", withFeedAction(running.record.data, { id: "preview", action: "finish", at: at.toISOString() }), running.started_at)
            : kind === "switch" ? `Switched to ${word[other(running.segments[running.segments.length - 1].side)]}`
            : kind === "pause" ? "Feed paused" : "Feed resumed";
        void heldTap(label, async (hold) => {
          const { id, undo } = await queueFeedTap(b, running, kind, at, hold);
          return { ids: [id], undo };
        }, { id: running.record.id, action: kind, at });
      }} />}
    {showStatus && openSleep && <SleepCard sleeps={openSleeps} pending={flow.pending?.id === openSleep.id} timeZone={timeZone} onEnd={() => void endSleeps(new Date())}
      onStart={(occurred_at) => void amendCare(b, openSleep.id, () => ({ occurred_at })).catch((e) => toast(messageFor(e)))} />}
    {topDown && justSaved}
    {topDown && !underColors && doctor}
    {panel === "breast" && finishing && <FinishedFeed side={finishing.side} start={finishing.start} now={now} timeZone={timeZone} next={next} running={running ?? runningFeed(rows, child.id, now)} pastDay={!!pastDay}
      childId={child.id} rows={rows} dayRows={quick.dayRows} detail={whose} onCancel={() => { tap(); setFinishing(null); }} onSave={finished} />}
    {panel === "breast" && !finishing && <Panel title={at || pastDay ? "Finished feed" : "Which side?"} detail={[whose, last?.data.side ? `Last: ${word[last.data.side]}, ${friendlyTime(last.occurred_at, now, timeZone)}` : ""].filter(Boolean).join(" · ") || undefined} at={at} now={now} day={pastDay} timeZone={timeZone} needTime={needTime} onTime={change}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {(["left", "right", "both"] as const).map((choice) => {
          const detail = choice === next ? "Next" : "";
          return <Option key={choice} label={word[choice]} suggested={choice === next} detail={detail || undefined} twoColumns={twoColumns}
            onPress={() => void side(choice)} />;
        })}
      </View>
      {!pastDay && (at ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {(["left", "right"] as const).map(choice => <Option key={choice} label={`Start ${choice} timer`}
          detail={`Still feeding since ${friendlyTime(at, now, timeZone)}`} twoColumns onPress={() => void side(choice, true)} />)}
      </View> : <Option capped={twoColumns} label="Log a finished feed" detail="Start time and duration or end time" height={quickTarget} onPress={finish} />)}
    </Panel>}
    {panel === "bottle" && <BottlePanel start={bottleStart(rows, child.id, lastAmountUnit(pendingRecords(b.state)) ?? volumeUnit(b.units))} usual={child.details?.bottle && bottleFits(child.details.bottle) ? child.details.bottle : null}
      rows={quick.bottleRows} childId={child.id} detail={whose} at={at} now={now} day={pastDay} timeZone={timeZone} needTime={needTime} onTime={change} onSave={(choice) => void bottle(choice)} twoColumns={twoColumns} />}
    {panel === "diaper" && <Panel title="Diaper" detail={whose} at={at} now={now} day={pastDay} timeZone={timeZone} needTime={needTime} onTime={change}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {diaperChoices.map((choice) => <Option key={choice.type} label={choice.label} twoColumns={twoColumns} onPress={() => void diaper(choice.type)} />)}
      </View>
      {/* On its own row under the four, so a quick tap still saves in one, and none of them moves. */}
      <View style={{ flexDirection: "row" }}>
        <Option capped={twoColumns} label={photos() ? "Add photo & details" : "Add details"} detail={photos() ? "Photo, color or a note, then Save" : "Color or a note, then Save"} height={quickTarget}
          hint="Nothing is saved until you tap Save" onPress={diaperDetails} />
      </View>
    </Panel>}
    {panel === "sleep" && <Panel title={openSleeps.length > 1 ? `${openSleeps.length} sleeps running` : openSleep ? `Sleeping since ${friendlyTime(openSleep.occurred_at, now, timeZone)}` : pastDay ? "Sleep, how long?" : "Sleep"} detail={whose} at={at} now={now} day={pastDay} timeZone={timeZone} needTime={needTime} onTime={change}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {pastDay ? ([["30 min", 30], ["1 hr", 60], ["2 hr", 120], ["3 hr", 180]] as const).map(([label, minutes]) => <Option key={label} label={label} onPress={() => void sleepFor(minutes)} />)
          : <Option label={openSleeps.length === 2 ? "End both" : openSleeps.length > 2 ? `End all ${openSleeps.length}` : openSleep ? "End" : "Start"} strong disabled={!!flow.pending} pending={flow.pending?.id === openSleep?.id && flow.pending?.action === "sleep" ? "Ending…" : undefined} onPress={() => void sleep()} />}
      </View>
    </Panel>}
  </QuickWritePending.Provider>;
}

/** Large layouts give the status and optional trackers room inside the page. */
const tilesInline = 1.5;
/** Something new to show: a save, or a feed or sleep that's started running. Something going away isn't. */
export function statusArrived(before: readonly string[], after: readonly string[]) {
  return after.some((id) => !before.includes(id));
}
/** What's new in the status, for the page: what to say about it, and the entry whose doctor line it's already saying. */
export type LogNews = { words?: string; saying?: string };
/** What just saved, in a sentence: "Poo saved.", and a tap that says what it did as it is ("Sleep started."). */
export function savedWords({ label, recordId }: Pick<Saved, "label" | "recordId">, runningId?: string) {
  // With several babies a label ends with whose it is ("Left, for Juniper"), which goes last here too.
  const [, what, whose = ""] = /^(.*?)(, for .+)?$/s.exec(label)!;
  if (recordId && recordId === runningId && (what === word.left || what === word.right)) return `Feed started, ${what.toLowerCase()} side${whose}.`;
  return /^(Slept|Switched|Feed (paused|resumed))|\b(started|ended)$/.test(what) ? `${what}${whose}.` : `${what} saved${whose}.`;
}
export function QuickLog({ tiles = quickTiles, renderDock, docked = !!renderDock, ...props }: QuickProps & {
  /** What this baby has on. A tile with no quick panel goes where it goes. */
  tiles?: readonly Tracker[];
  /** With renderDock, false keeps all tiles inline. Without it, true means the caller has put the log in its footer. */
  docked?: boolean;
  /**
   * Today can place the quick actions in its footer and the status and other tiles in its scroll content. `arrivals`
   * counts what's newly in the status, so the page can bring it into view.
   */
  renderDock?: (footer?: ReactNode, status?: ReactNode, otherTiles?: ReactNode, arrivals?: number, about?: LogNews) => ReactNode;
}) {
  const b = useBaby(), quick = useQuickLog(props), { fontScale, height } = useWindowDimensions(), open = useOpenOnce(),
    { saved } = quick.flow,
    // Every running sleep counts, not just the newest: another phone ending one shows nothing new.
    showing = [...(saved && !saved.faded ? [`saved:${saved.key}`] : []), ...(quick.running ? [`feed:${quick.running.record.id}`] : []),
      ...quick.openSleeps.map((row) => `sleep:${row.id}`)],
    // State, not a ref: a render React throws away can't count an arrival that never showed.
    [arrivals, setArrivals] = useState(() => ({ showing, count: showing.length ? 1 : 0 }));
  if (showing.join() !== arrivals.showing.join())
    setArrivals({ showing, count: arrivals.count + (statusArrived(arrivals.showing, showing) ? 1 : 0) });
  const shown = saved && !saved.faded ? saved : null, line = shown && quick.savedRow ? doctorLine(quick.savedRow, b.state.bootstrap, b.records) : null,
    news: LogNews = { words: shown ? savedWords(shown, quick.running?.record.id) : quick.running ? "A feed is running." : quick.openSleep ? "A sleep is running." : undefined,
      saying: isStoolCall(line) ? quick.savedRow!.id : undefined };
  usePlaceBackOnLeaving(quick.flow.setSaved);
  if (!renderDock && !tiles.length && !showing.length && !saved) return null;
  function tileGrid(items: readonly Tracker[], twoColumns = false) {
    if (!items.length) return null;
    return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {items.map((tracker, at) => tracker.opens === "quick-log"
        ? <Tile key={tracker.id} primary={at === 0} many={items.length > 4} twoColumns={twoColumns} docked={twoColumns} {...quickFace(quick, tracker)} open={quick.flow.panel === tracker.id} onPress={() => quick.toggle(tracker.id as QuickPanelName)} />
        : <Tile key={tracker.id} many={items.length > 4} icon={tracker.icon} label={tracker.label} hint={tracker.detail} onPress={() => { const to = trackerRoute(tracker, { child: quick.child.id, day: quick.pastDay?.key }); if (tracker.opens === "panel") open(to); else { tap(); router.push(to); } }} />)}
    </View>;
  }
  const largeText = fontScale >= tilesInline;
  const coreTiles = tiles.filter((tracker) => tracker.opens === "quick-log");
  const isDocked = docked && (!renderDock || coreTiles.length > 0);
  if (renderDock && isDocked && largeText) {
    const footer = quick.flow.panel ? <View style={{ gap: 4 }}>
      <ScrollView style={{ flexGrow: 0, maxHeight: height * 0.52 }} keyboardShouldPersistTaps="handled">
        <GrowsUp.Provider value><QuickPanels quick={quick} section="panel" twoColumns /></GrowsUp.Provider>
      </ScrollView>
      <Button title="Close" accessibilityLabel="Close quick log" variant="ghost" maxFontSizeMultiplier={1.6} onPress={quick.flow.close} />
    </View> : tileGrid(coreTiles, true);
    const status = (quick.flow.saved || quick.running || quick.openSleep) && <View style={{ gap: 8 }}>
      <QuickPanels quick={quick} section="status" />
    </View>;
    return renderDock(footer, status, tileGrid(tiles.filter((tracker) => tracker.opens !== "quick-log")), arrivals.count, news);
  }
  const log = (shown: readonly Tracker[]) => <View style={{ gap: 8 }}>
    <QuickPanels quick={quick} keepsPlace={!isDocked} pageSays={!!renderDock && !isDocked} />
    {tileGrid(shown)}
  </View>;
  if (!renderDock) return isDocked ? <GrowsUp.Provider value>{log(tiles)}</GrowsUp.Provider> : log(tiles);
  if (!isDocked) return renderDock(undefined, undefined, log(tiles));
  // The dock holds the four she taps most and nothing else, so a tracker switched on (Growth, from the birth) can't add
  // a row under them and lift them up the screen. The others scroll with the page, as they do in large text.
  return renderDock(<GrowsUp.Provider value>{log(coreTiles)}</GrowsUp.Provider>, undefined, tileGrid(tiles.filter((tracker) => tracker.opens !== "quick-log")));
}
