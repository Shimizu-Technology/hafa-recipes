/**
 * The mic and the recording bar that takes the composer's place while she talks.
 *
 * Done is the filled pill at the far right, exactly where Send sits in the composer, so the thumb that always sends
 * lands on the safe choice: her words go into the box to read before they're sent. A misheard dose or name is caught
 * there, not after Ask has answered it. Send now is the outlined arrow beside it, one tap for when she can't look.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Alert, Animated, Easing, Platform, Text, View, findNodeHandle, useWindowDimensions } from "react-native";
import { useReducedMotion } from "./motion";
import { Icon, PressTarget, fonts, useColors, type IconName } from "./ui";
import {
  failureCopy, formatElapsed, incomplete, nearLimitCopy, noticeLine, noticeText, retryable, speechLength, spokenElapsed, totalSeconds,
  type DictationState, type MeterStore, type StopReason,
} from "../lib/dictation";
import type { Dictation } from "../lib/use-dictation";
import { afterSpeech } from "../lib/speech";

const control = 46;
/** The mic, beside Send. */
export function MicButton({ onPress, disabled }: { onPress: () => void; disabled: boolean }) {
  const c = useColors();
  return <PressTarget accessibilityRole="button" accessibilityLabel="Talk instead of typing"
    accessibilityHint="Records what you say and adds it to your question" accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} hitSlop={4}
    style={{ width: control, height: control, alignSelf: "flex-end", borderRadius: control / 2, alignItems: "center", justifyContent: "center",
      backgroundColor: c.surface, borderWidth: 1, borderColor: c.outline }}>
    <Icon name="mic-outline" size={23} color={c.action} />
  </PressTarget>;
}

function Round({ icon, label, onPress, filled = false, outlined = false, refTo, disabled = false }: {
  icon: IconName; label: string; onPress: () => void; filled?: boolean; outlined?: boolean; refTo?: React.Ref<View>; disabled?: boolean;
}) {
  const c = useColors();
  return <PressTarget ref={refTo} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4}
    disabled={disabled} accessibilityState={disabled ? { disabled } : undefined}
    style={{ width: control, height: control, borderRadius: control / 2, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.4 : 1,
      backgroundColor: filled ? c.action : outlined ? "transparent" : c.soft, ...(outlined ? { borderWidth: 1.5, borderColor: c.action } : {}) }}>
    <Icon name={icon} size={22} color={filled ? c.onAction : c.action} />
  </PressTarget>;
}
function Pill({ title, label, onPress, refTo }: { title: string; label?: string; onPress: () => void; refTo?: React.Ref<View> }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <PressTarget ref={refTo} accessibilityRole="button" accessibilityLabel={label ?? title} onPress={onPress} hitSlop={4}
    style={{ minHeight: control, minWidth: 88, paddingHorizontal: 20, paddingVertical: 10, borderRadius: control / 2, alignItems: "center", justifyContent: "center",
      backgroundColor: c.action, flexGrow: fontScale >= 1.5 ? 1 : 0 }}>
    <Text key={fontScale} style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22, color: c.onAction, textAlign: "center" }}>{title}</Text>
  </PressTarget>;
}
function Line({ children, tone, live = false }: { children: React.ReactNode; tone?: "muted" | "error"; live?: boolean }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <Text key={fontScale} accessibilityLiveRegion={live ? "polite" : undefined}
    style={{ fontFamily: fonts.regular, fontSize: 15, lineHeight: 20, flexShrink: 1, color: tone === "error" ? c.error : tone === "muted" ? c.muted : c.text }}>{children}</Text>;
}

/** Bars drawn from the real microphone level, newest on the right. Reduce Motion: one calm meter that fills and settles. */
export function Levels({ levels, paused, reduced }: { levels: number[]; paused: boolean; reduced: boolean }) {
  const c = useColors(), [width, setWidth] = useState(0), color = paused ? c.muted : c.accentText;
  const last = levels.length ? levels.slice(-4).reduce((sum, level) => sum + level, 0) / Math.min(4, levels.length) : 0;
  if (reduced) return <View accessible={false} style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: c.soft, overflow: "hidden" }}>
    <View style={{ width: `${Math.round((paused ? 0 : last) * 100)}%`, height: 8, borderRadius: 4, backgroundColor: color }} />
  </View>;
  const count = Math.max(8, Math.floor(width / 5)), shown = levels.slice(-count), padded = [...Array(Math.max(0, count - shown.length)).fill(0), ...shown];
  return <View accessible={false} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    style={{ flex: 1, height: 28, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2, overflow: "hidden" }}>
    {width > 0 && padded.map((level, index) => <View key={index} style={{ width: 3, borderRadius: 1.5, height: 3 + Math.round(level * 25), backgroundColor: color, opacity: paused ? 0.6 : 1 }} />)}
  </View>;
}
/** Sending: real bytes. Transcribing: the server gives no count, so a slow sweep shows it's alive (still under Reduce Motion). */
function Progress({ fraction, reduced }: { fraction: number | null; reduced: boolean }) {
  const c = useColors(), sweep = useRef(new Animated.Value(0)).current, [width, setWidth] = useState(300);
  useEffect(() => {
    if (fraction !== null || reduced) return;
    const loop = Animated.loop(Animated.timing(sweep, { toValue: 1, duration: 1600, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== "web" }));
    loop.start();
    return () => loop.stop();
  }, [fraction === null, reduced]);
  return <View accessible={false} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ height: 6, borderRadius: 3, backgroundColor: c.soft, overflow: "hidden" }}>
    {fraction !== null ? <View style={{ width: `${Math.max(2, Math.round(fraction * 100))}%`, height: 6, borderRadius: 3, backgroundColor: c.accentText }} />
      // Still, but plainly a part and not a full bar, in the same strong colour as the rest.
      : reduced ? <View style={{ width: "35%", alignSelf: "center", height: 6, borderRadius: 3, backgroundColor: c.accentText }} />
      : <Animated.View style={{ width: "35%", height: 6, borderRadius: 3, backgroundColor: c.accentText,
        transform: [{ translateX: sweep.interpolate({ inputRange: [0, 1], outputRange: [-width * 0.35, width] }) }] }} />}
  </View>;
}

const stopped: Record<StopReason, string> = {
  interrupted: "Stopped for a call, Siri or an alarm.",
  background: "Stopped when you left the app.",
  left: "Stopped when you left Ask.",
  route: "Stopped when the microphone changed.",
  disk: "Stopped because your phone is almost out of space.",
  cancelled: "Not sent.",
  recovered: "A recording from earlier, kept on this phone.",
  error: "The microphone stopped.",
  limit: "The mic was on a long while, so it stopped by itself.",
};
/** A clock that moves on its own while the server works, so a long transcription never looks frozen. */
function useNow(running: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}
const idleMeter = { levels: [] as number[], seconds: 0 };
const noMeter = { get: () => idleMeter, subscribe: () => () => undefined };
/** The live bars and clock. Only this redraws as she talks: Ask itself doesn't. */
function LiveMeter({ meter, paused, reduced }: { meter: MeterStore | null; paused: boolean; reduced: boolean }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), store = meter ?? noMeter,
    { levels, seconds } = useSyncExternalStore(store.subscribe, store.get), stacked = fontScale >= 1.6;
  // VoiceOver reads the time to the minute, so the label doesn't change under it every second.
  return <View accessible accessibilityRole="timer" accessibilityLabel={`${paused ? "Paused" : "Recording"}, ${seconds < 60 ? "under a minute" : spokenElapsed(Math.floor(seconds / 60) * 60)}`}
    style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: 12, minHeight: 28 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: stacked ? undefined : 1 }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: paused ? c.muted : c.accent }} />
      <Levels levels={levels} paused={paused} reduced={reduced} />
    </View>
    <Text key={fontScale} style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22, color: c.text, fontVariant: ["tabular-nums"] }}>{formatElapsed(seconds)}</Text>
  </View>;
}

/** Everything between tapping the mic and the words landing in the box. Nothing at all while idle. */
export function DictationBar({ dictation }: { dictation: Dictation }) {
  const c = useColors(), reduced = useReducedMotion() ?? true, { state } = dictation, done = useRef<View>(null), discard = useRef<View>(null), again = useRef<View>(null),
    now = useNow(state.phase === "sending"),
    waited = state.sending ? Math.max(0, (now - state.sending.started) / 1000) : 0,
    failure = state.failure ?? "server", canRetry = retryable(failure);
  // VoiceOver lands on the next step once it has said what happened, never over it: Done as recording starts, Use
  // this after a stop (Continue when nothing was kept), Try again (or Discard) after a failure.
  useEffect(() => {
    if (!["recording", "stopped", "failed"].includes(state.phase)) return;
    const target = state.phase === "failed" && !canRetry ? discard : state.phase === "stopped" && !state.takes.length ? again : done;
    let showing = true;
    void afterSpeech().then(() => {
      const node = showing && target.current && findNodeHandle(target.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
    return () => { showing = false; };
  }, [state.phase]);
  if (state.phase === "idle" || state.phase === "ready") return state.notice ? <NoticeBar state={state} dictation={dictation} /> : null;
  const kept = totalSeconds(state), time = formatElapsed(kept);
  function confirmCancel() {
    const total = Math.max(kept, dictation.meter?.get().seconds ?? 0);
    // A long talk isn't lost to one stray tap. Recording goes on while she decides, and Keep changes nothing. Delete is
    // bound to this recording now: a call, a lock or the limit stopping it meanwhile keeps it hers to delete, but once
    // it's used, discarded, wiped or another chat is on screen, Delete does nothing. Sign-out and wipes never ask.
    if (total < 30) return dictation.discard();
    const remove = dictation.discardThis();
    Alert.alert("Delete this recording?", `${spokenElapsed(total)} of recording will be deleted. Parts already sent to be turned into text can’t be called back.`, [
      { text: "Keep", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: remove },
    ]);
  }
  const frame = { gap: 10, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 24, backgroundColor: c.surface } as const,
    row = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 } as const;
  const actions = (left: React.ReactNode, finish = true) => <View style={row}>
    {left}
    <View style={{ flex: 1, minWidth: 0 }} />
    {/* A part already known missing: the words wait in the box to be checked, never sent by themselves. */}
    {finish && <Round icon="arrow-up" outlined label="Send now" disabled={incomplete(state.takes) || !!state.lostSeconds} onPress={() => dictation.finish(true)} />}
    {finish && <Pill refTo={done} title={state.phase === "stopped" ? "Use this" : "Done"}
      label={state.phase === "stopped" ? "Use this recording" : "Done, add to my question"} onPress={() => dictation.finish(false)} />}
  </View>;

  if (state.phase === "starting" || state.phase === "closing") return <View style={frame}>
    <Line tone="muted">{state.phase === "starting" ? "Starting the microphone…" : "Saving your recording…"}</Line>
    {state.phase === "starting" && actions(<Round icon="close" label="Cancel" onPress={dictation.discard} />, false)}
  </View>;
  if (state.phase === "recording" || state.phase === "paused") {
    const paused = state.phase === "paused";
    return <View style={frame}>
      <LiveMeter meter={dictation.meter} paused={paused} reduced={reduced} />
      {paused && <Line>{state.notice === "dropped" || state.notice === "unsaved" ? `Paused. ${noticeText(state.notice, state.lostSeconds)}`
        : state.pauseReason === "silence" ? "Still there? It was quiet for a while, so recording paused. Everything is kept." : "Paused. Everything so far is kept."}</Line>}
      {state.offlineStart && <Line tone="muted">You’re offline. Your words will come once you’re connected.</Line>}
      {state.nearLimit && !paused && <Line tone="muted">{nearLimitCopy}</Line>}
      {actions(<>
        <Round icon="close" label={paused ? "Discard recording" : "Cancel recording"} onPress={confirmCancel} />
        {paused ? <Round icon="mic" label="Resume recording" onPress={dictation.resume} /> : <Round icon="pause" label="Pause recording" onPress={dictation.pause} />}
      </>)}
    </View>;
  }
  // Nothing kept yet (a call the moment it started): nothing to use or send, only Continue or Discard.
  if (state.phase === "stopped") return <View style={frame}>
    <Line>{`${stopped[state.stopReason ?? "interrupted"]} ${state.takes.length ? `${time} kept.` : "Nothing was recorded yet."}`}</Line>
    {state.cut && <Line tone="muted">The app closed while you were talking, so the last bit may be missing.</Line>}
    {!!state.notice && <Line tone="muted">{noticeLine(state)}</Line>}
    {actions(<>
      <Round icon="trash-outline" label="Discard recording" onPress={confirmCancel} />
      {state.stopReason !== "limit" && <Round refTo={again} icon="mic" label="Continue recording" onPress={() => void dictation.start()} />}
      {state.notice === "denied" && <Pill title="Open Settings" onPress={dictation.openSettings} />}
    </>, state.takes.length > 0)}
  </View>;
  if (state.phase === "sending") {
    const sending = state.sending, waiting = sending?.stage === "waiting", uploading = sending?.stage === "uploading" || !sending,
      fraction = uploading && sending ? sending.fraction : null,
      part = sending && sending.parts > 1 ? ` Part ${sending.part} of ${sending.parts}.` : "";
    const again = Math.max(1, Math.ceil(((sending?.until ?? now) - now) / 1000));
    // Not one accessible block: VoiceOver reaches the line and Stop separately. The changes are announced, not ticked.
    return <View style={frame}>
      <Line>{waiting ? `Håfa Baby is busy. Trying again in ${again} s… Your recording is kept.`
        : uploading ? `Sending your recording${fraction !== null ? ` · ${Math.round(fraction * 100)}%` : "…"}`
        : `Turning ${speechLength(sending?.seconds ?? kept)} into text… ${formatElapsed(waited)}`}{part}</Line>
      <Progress fraction={fraction} reduced={reduced} />
      {actions(<Round icon="close" label="Stop. Keep the recording" onPress={dictation.cancel} />, false)}
    </View>;
  }
  // failed
  return <View style={frame}>
    <Line tone="error">{failureCopy[failure]}</Line>
    <View style={row}>
      <Round refTo={discard} icon="trash-outline" label="Discard recording" onPress={confirmCancel} />
      <View style={{ flex: 1, minWidth: 0 }} />
      {canRetry && <Pill refTo={done} title="Try again" onPress={dictation.retry} />}
    </View>
  </View>;
}

function NoticeBar({ state, dictation }: { state: DictationState; dictation: Dictation }) {
  const c = useColors(), notice = state.notice!;
  return <View style={{ gap: 10, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 24, backgroundColor: c.tile }}>
    <Line live>{noticeLine(state)}</Line>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "flex-end" }}>
      <Round icon="close" label="Close" onPress={dictation.dismiss} />
      {notice === "denied" && <Pill title="Open Settings" onPress={dictation.openSettings} />}
      {/* About the recording before this one: the one on screen is still hers to use. */}
      {!state.earlier && (notice === "no_speech" || notice === "start_failed" || notice === "unsaved") && <Pill title="Record again" onPress={() => void dictation.start()} />}
      {/* Nothing was recorded: AI permission didn't save, so this tries that again. */}
      {notice === "consent_failed" && <Pill title="Try again" onPress={() => void dictation.start()} />}
    </View>
  </View>;
}
