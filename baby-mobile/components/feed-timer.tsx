import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, Text, View, useWindowDimensions } from "react-native";
import { useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type FeedTimer } from "@/lib/models";
import { friendlyTime } from "@/lib/care-format";
import {
  activeMs,
  changeTimer,
  clockText,
  currentSide,
  isPaused,
  pauseTimer,
  resumeTimer,
  spokenTimer,
  switchSide,
} from "@/lib/feed-timer";
import { activeTimer } from "@/lib/feed-timer";
import { finishTimer } from "@/lib/running-feed";
import { Button, Card, Copy, fonts, tap, useColors, useToast } from "./ui";

/** Tick once a second only while the timer runs, Today is focused, and the app is in front. */
export function useSecondClock(running: boolean) {
  const [now, setNow] = useState(() => new Date()),
    [focused, setFocused] = useState(true),
    [foreground, setForeground] = useState(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );
  // Inactive too (Control Center, a call, the phone locking): nothing on screen needs the seconds then.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => setForeground(status === "active"));
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!running || !focused || !foreground) return;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [running, focused, foreground]);
  return now;
}

const sideTitle = { left: "Left side", right: "Right side" } as const;

/** The running breastfeed: one place to switch, pause, finish or discard it. */
export function FeedTimerCard({
  timer,
  childName,
  onDone,
}: {
  timer: FeedTimer;
  childName: string;
  onDone: (timer: FeedTimer) => Promise<void>;
}) {
  type Action = "stop" | "switch" | "pause" | "resume" | "discard";
  const b = useBaby(),
    c = useColors(),
    { fontScale } = useWindowDimensions(),
    toast = useToast(),
    paused = isPaused(timer),
    now = useSecondClock(!paused),
    side = currentSide(timer),
    [busy, setBusy] = useState<Action | null>(null),
    // A ref, not state, so two taps in the same frame cannot both start a write.
    working = useRef(false);
  async function run(kind: Action, action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(kind);
    try {
      await action();
    } catch (e) {
      toast(messageFor(e));
    } finally {
      working.current = false;
      setBusy(null);
    }
  }
  const change = (kind: Action, next: (current: FeedTimer, at: Date) => FeedTimer | undefined) => {
    const at = new Date();
    return run(kind, () => b.commit((state) => changeTimer(state, timer.started_at, current => next(current, at))));
  };
  function cancel() {
    Alert.alert("Discard this feeding timer?", "The time so far will not be saved.", [
      { text: "Keep timing", style: "cancel" },
      { text: "Discard", style: "destructive", onPress: () => void change("discard", () => undefined) },
    ]);
  }
  return (
    <Card tone="hero">
      <View accessible accessibilityLabel={`Feeding ${childName}. ${spokenTimer(timer, now)}`} style={{ gap: 2 }}>
        <Copy numeric kind="small" tone="muted">
          {`Feeding ${childName} · started ${friendlyTime(timer.started_at, now)}${paused ? " · paused" : ""}`}
        </Copy>
        <Text
          key={fontScale}
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
          style={{ color: c.text, fontSize: 44, lineHeight: 50, fontFamily: fonts.semibold, fontVariant: ["tabular-nums"] }}
        >
          {clockText(activeMs(timer, now))}
        </Text>
        <Copy kind="small" tone="muted">{sideTitle[side]}</Copy>
      </View>
      <Button icon="stop" title="Stop" busy={busy === "stop"} disabled={!!busy} onPress={() => void run("stop", () => onDone(timer))} />
      <View style={{ flexDirection: fontScale >= 1.3 ? "column" : "row", gap: 12 }}>
        <View style={{ flexGrow: fontScale >= 1.3 ? 0 : 1, flexBasis: fontScale >= 1.3 ? undefined : 0, minWidth: 0 }}>
          <Button
            secondary
            icon="swap-horizontal"
            title="Switch"
            accessibilityLabel={`Switch to ${side === "left" ? "right" : "left"}`}
            disabled={!!busy || paused}
            busy={busy === "switch"}
            onPress={() => void change("switch", switchSide)}
          />
        </View>
        <View style={{ flexGrow: fontScale >= 1.3 ? 0 : 1, flexBasis: fontScale >= 1.3 ? undefined : 0, minWidth: 0 }}>
          <Button
            secondary
            icon={paused ? "play" : "pause"}
            lines={1}
            title={busy === "pause" ? "Pausing…" : busy === "resume" ? "Resuming…" : paused ? "Resume" : "Pause"}
            disabled={!!busy}
            busy={busy === "pause" || busy === "resume"}
            onPress={() => void change(paused ? "resume" : "pause", paused ? resumeTimer : pauseTimer)}
          />
        </View>
      </View>
      <Button variant="ghost" title="Cancel timer" busy={busy === "discard"} disabled={!!busy} onPress={cancel} />
    </Card>
  );
}

/** A timer started on an older build, on whichever screen she's logging from. It finishes here, then is gone. */
export function LegacyTimer() {
  const b = useBaby(), toast = useToast(), timer = activeTimer(b.state),
    child = timer && b.state.bootstrap!.children.find((row) => row.id === timer.child_id);
  if (!timer || !child) return null;
  return <FeedTimerCard timer={timer} childName={child.name} onDone={async (running) => {
    const { summary, undo } = await finishTimer(b, running);
    tap();
    toast(`${summary} · logged`, { label: "Undo", onPress: async () => {
      try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
    } });
  }} />;
}
