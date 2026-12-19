import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, Text, View, useWindowDimensions } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { AskTurn } from "@/lib/use-ask-session";
import type { ChatMessage } from "@/lib/models";
import { useAppActive, useReducedMotion } from "./motion";
import { Copy, Icon, PressTarget, fonts, radii, useColors, useToast } from "./ui";

const native = Platform.OS !== "web";
/** When each phase starts, in seconds. They're timed on the phone, so they never say what Ask found or wrote. */
export const phaseStarts = [0, 3, 10] as const;
/** Generic on purpose: the only name is the child this chat is already about, never anything from an entry or the model. */
export function askPhases(child?: string | null) {
  const name = child?.trim();
  return ["Checking your question", name ? `Looking through ${name}’s entries` : "Looking through your entries", "Checking the answer"];
}
export const phaseAt = (seconds: number) => phaseStarts.filter((start) => seconds >= start).length - 1;
/** What VoiceOver and TalkBack hear: the heading and the current phase, never the seconds. */
export function workingSummary(turn: Pick<AskTurn, "state">, phase: string) {
  return turn.state === "slow" ? "Still working. Your answer will appear here." : `Working on it. ${phase}.`;
}

/** The "now" step's ring: turning, or still under Reduce Motion (and until the system says which), and while she's away. */
function NowDot() {
  const c = useColors(), reduced = useReducedMotion(), awake = useAppActive(), turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced !== false || !awake) return;
    const spin = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: native }));
    spin.start();
    return () => spin.stop();
  }, [reduced, awake, turn]);
  return <Animated.View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: c.accent,
    borderTopColor: reduced === false ? "transparent" : c.accent,
    transform: reduced === false ? [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] : [] }} />;
}

/**
 * Ask working on her question, in three generic phases with the seconds so far. Every step is there from the start, so
 * the card keeps its size as it moves on. Each change is announced once, politely, at most every two seconds.
 */
export function AskWorking({ turn, child }: { turn: AskTurn; child?: string | null }) {
  const c = useColors(), [now, setNow] = useState(() => Date.now()), said = useRef({ text: "", at: 0 }),
    awake = useAppActive(), { fontScale } = useWindowDimensions(), stacked = fontScale >= 1.5;
  // The seconds rest while she's away, and catch up at once when she's back.
  useEffect(() => {
    if (!awake) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [awake]);
  const phases = askPhases(child), seconds = Math.max(0, Math.floor((now - turn.started) / 1000)),
    phase = phaseAt(seconds), slow = turn.state === "slow", summary = workingSummary(turn, phases[phase]);
  useEffect(() => {
    // Android hears the live region below; iOS needs telling.
    if (Platform.OS !== "ios" || said.current.text === summary) return;
    const timer = setTimeout(() => {
      said.current = { text: summary, at: Date.now() };
      AccessibilityInfo.announceForAccessibility(summary);
    }, Math.max(0, said.current.at + 2000 - Date.now()));
    return () => clearTimeout(timer);
  }, [summary]);
  return <View style={{ backgroundColor: c.surface, borderRadius: radii.grouped, borderWidth: 1, borderColor: c.border, paddingVertical: 12, paddingHorizontal: 14, gap: 10 }}>
    <View style={{ flexDirection: stacked ? "column" : "row", flexWrap: stacked ? "nowrap" : "wrap", justifyContent: "space-between", gap: stacked ? 2 : 8 }}>
      <View style={{ flexShrink: 1 }}><Copy kind="small" tone="muted">{slow ? "Still working…" : "Working on it"}</Copy></View>
      <View style={{ flexShrink: 0 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Copy kind="small" tone="muted" numeric>{`${seconds} s`}</Copy></View>
    </View>
    <View accessible accessibilityLabel={summary} accessibilityLiveRegion="polite" style={{ gap: 10 }}>
      {phases.map((label, index) => {
        const done = index < phase, current = index === phase;
        // The icon sits by the first line, so a label that wraps at large text doesn't leave it floating.
        return <View key={index} style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
          <View style={{ marginTop: 1 }}>{done ? <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: c.accentTint, alignItems: "center", justifyContent: "center" }}>
            <Icon name="checkmark" size={14} color={c.accentText} />
          </View> : current ? <NowDot />
            : <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderStyle: "dashed", borderColor: c.outline }} />}</View>
          <View style={{ flex: 1 }}><Copy tone={done || current ? undefined : "muted"}>{label}</Copy></View>
        </View>;
      })}
    </View>
    <Copy kind="small" tone="muted">{slow ? "Taking longer than usual. Keep Ask open, and the answer will appear here." : "Most answers take 10 to 20 seconds."}</Copy>
  </View>;
}

/**
 * Copy under an answer. Ask actions (#1261) will sit beside it in this row, each with its own confirm card; none are
 * built yet.
 */
export function AnswerActions({ text }: { text: string }) {
  const c = useColors(), toast = useToast(), { fontScale } = useWindowDimensions();
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
    <PressTarget accessibilityRole="button" accessibilityLabel="Copy answer"
      onPress={() => void Clipboard.setStringAsync(text).then((copied) => toast(copied ? "Answer copied." : "Couldn’t copy the answer."), () => toast("Couldn’t copy the answer."))}
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 22, backgroundColor: c.tile }}>
      <Icon name="copy-outline" size={18} color={c.accentText} />
      <Text key={fontScale} style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, color: c.accentText }}>Copy</Text>
    </PressTarget>
  </View>;
}

/** One announcement when an answer she was waiting for arrives, never chunk by chunk. */
export function useAnswerAnnouncement(turn: AskTurn | null, messages: ChatMessage[]) {
  const waiting = useRef<{ text: string; count: number } | null>(null);
  useEffect(() => {
    // How many messages were there when she asked, so the same question asked again isn't "answered" by the last reply.
    if (turn && turn.state !== "failed") { waiting.current ??= { text: turn.text, count: messages.length }; return; }
    const asked = waiting.current;
    waiting.current = null;
    // Only her own question's answer: not a conversation opened from History in the meantime.
    if (!turn && asked !== null && messages.length > asked.count && messages.at(-1)?.role === "assistant" && messages.at(-2)?.content === asked.text)
      AccessibilityInfo.announceForAccessibility("Answer ready.");
  }, [turn, messages]);
}
