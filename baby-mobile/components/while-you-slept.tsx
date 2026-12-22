import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { AppState, Dimensions, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "@/lib/models";
import { awayLast, awaySince, awaySummary, awayWindow, awayWords } from "@/lib/while-you-slept";
import { careLogs } from "../lib/use-open-journal";
import { whileActive } from "../lib/active-timers";
import { Button, Card, Copy, PressTarget } from "./ui";

/** One read's latest answer, as `useTodayCare` gives it. */
export type AwayAnswer = { seq: number; serverAt: string | null } | null;
interface AwayLook {
  child: string;
  /** Each read's answer number when the look began. Only a later answer speaks for this look. */
  base: number[];
  window: { since: string | null; until: string } | null;
  dismissed: boolean;
}

/**
 * A look starts each time Today comes into view or the app comes back from the background. Once every read has answered
 * since then, its window runs from the mark the last look saved to when the server answered, and that exact time is saved
 * as the next look's start (per child, in this person's own device state on this phone). Looks never overlap or leave a gap,
 * and the phone's clock never decides anything. A look with something to show is only saved once she's seen it: the card
 * came on screen, or she tapped it or Got it. Until then the next look still starts from the last mark, so nothing is lost
 * to a card that sat below the fold. Dismissing only closes the card.
 */
export function useAwayLook(childId: string | null, answers: readonly AwayAnswer[], refresh?: () => unknown) {
  const b = useBaby(), latest = useRef(b), heard = useRef(answers), again = useRef(refresh), [look, setLook] = useState<AwayLook | null>(null);
  latest.current = b;
  heard.current = answers;
  again.current = refresh;
  useFocusEffect(useCallback(() => {
    if (!childId) return;
    const open = () => setLook({ child: childId, base: heard.current.map((answer) => answer?.seq ?? 0), window: null, dismissed: false });
    open();
    // Back from the background is a new look, so it asks the API rather than waiting for the next timed one. Control Center
    // or a call only makes the app inactive for a moment: the card she's reading stays.
    let away = false;
    const app = AppState.addEventListener("change", (status) => {
      if (status === "background") away = true;
      else if (status === "active" && away) { away = false; open(); void again.current?.(); }
    });
    return () => app.remove();
  }, [childId]));
  const seqs = answers.map((answer) => answer?.seq ?? 0).join(",");
  useEffect(() => {
    if (!look || look.child !== childId || look.window || !answers.every((answer, i) => answer && answer.seq > (look.base[i] ?? 0))) return;
    const window = awayWindow(latest.current.state.todaySeen?.[look.child], answers.map((answer) => answer!.serverAt));
    if (window) setLook({ ...look, window });
  }, [seqs, look, childId]);
  const saved = useRef<AwayLook | null>(null),
    seen = () => {
      if (!look?.window || saved.current === look) return;
      saved.current = look;
      const { child, window } = look;
      void latest.current.commit((state) => ({ ...state, todaySeen: { ...state.todaySeen, [child]: window.until } })).catch(() => undefined);
    };
  return { look, seen, dismiss: () => { seen(); setLook((now) => (now ? { ...now, dismissed: true } : now)); } };
}

/** How often a card waiting below the fold checks whether she has scrolled to it. */
const lookEvery = 700;
/**
 * Calls `onSeen` once enough of the view is on screen to read its heading, checking only while this screen and the app are
 * in front. `waiting` is what it waits for (this look), or null for nothing.
 */
function useOnScreen(view: RefObject<View | null>, waiting: object | null, onSeen: () => void) {
  const report = useRef(onSeen);
  report.current = onSeen;
  useFocusEffect(useCallback(() => {
    if (!waiting) return;
    let done = false, stop = () => {};
    const check = () => view.current?.measureInWindow((_x, y, _width, height) => {
      // Its heading is clear of the bars at the top and bottom of the screen by about a line.
      if (done || !(height > 0 && y >= 100 && y + Math.min(height, 72) <= Dimensions.get("window").height - 100)) return;
      done = true;
      stop();
      report.current();
    });
    // Looks at once, and again each time the app comes back; never while it's away, when nothing can be seen.
    stop = whileActive(() => {
      if (done) return;
      check();
      if (done) return;
      const timer = setInterval(check, lookEvery);
      return () => clearInterval(timer);
    });
    return () => { done = true; stop(); };
  }, [waiting]));
}

/** "While you were away": what the other parent logged since this person last looked. It needs no push, and hides nothing. */
export function WhileYouSlept({ childId, rows, answers, now, refresh }: { childId: string; rows: BabyRecord[]; answers: readonly AwayAnswer[]; now: Date; refresh?: () => unknown }) {
  const b = useBaby(), timeZone = b.state.bootstrap!.profile.timezone, { look, seen, dismiss } = useAwayLook(childId, answers, refresh), card = useRef<View>(null),
    window = look && look.child === childId && !look.dismissed ? look.window : null,
    people = window?.since ? awaySummary(rows, childId, window.since, window.until, b.state.bootstrap, b.owner) : [];
  // With nothing to show there's nothing to miss, so the look is saved straight away.
  useEffect(() => { if (window && !people.length) seen(); }, [window, people.length]);
  useOnScreen(card, people.length ? look : null, seen);
  if (!window?.since || !people.length) return null;
  const { since } = window;
  const sinceWords = awaySince(since, now, timeZone),
    spoken = `While you were away. ${sinceWords}. ${people.map((person) => `${person.name}: ${awayWords(person)}. ${awayLast(person, now, timeZone)}`).join(". ")}.`;
  return <View ref={card} collapsable={false}><Card style={{ gap: 12, padding: 18 }}>
    <PressTarget accessibilityRole="button" accessibilityLabel={spoken} accessibilityHint="Opens Care logs" style={{ gap: 8 }}
      onPress={() => { seen(); router.push(careLogs); }}>
      <View style={{ gap: 2 }}>
        <Copy kind="heading">While you were away</Copy>
        <Copy numeric kind="small" tone="muted">{sinceWords}</Copy>
      </View>
      {people.map((person) => <View key={person.id} style={{ gap: 2 }}>
        <Copy numeric kind="label">{`${person.name}: ${awayWords(person)}`}</Copy>
        <Copy numeric kind="small" tone="muted">{awayLast(person, now, timeZone)}</Copy>
      </View>)}
    </PressTarget>
    <Button secondary size="lg" title="Got it" accessibilityLabel="Got it, close this summary" onPress={dismiss} />
  </Card></View>;
}
