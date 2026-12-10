import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { router, usePathname } from "expo-router";
import { useBaby } from "@/lib/context";
import { ownContractions } from "../lib/contractions";
import { laborView } from "../lib/labor";
import { midPass, sessionEndOf, useLaborWatcher, type Watched } from "../lib/labor-alert";
import { alertEffects } from "../lib/labor-alert-effects";
import { activeRule, alertNotice, alertOver } from "../lib/labor-rule";
import { familySpaces } from "../lib/spaces";
import { pregnancyProgress, profileToday, timingChild } from "../lib/timing";
import { useToast } from "@/components/ui";

/** Ticks every 30 seconds while it's wanted and the app is in front, and not at all in the background. */
function useWatcherClock(wanted: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!wanted) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => { if (timer) clearInterval(timer); timer = undefined; };
    const start = () => { stop(); setNow(new Date()); timer = setInterval(() => setNow(new Date()), 30_000); };
    if (AppState.currentState === "active") start();
    const subscription = AppState.addEventListener("change", (status) => { if (status === "active") start(); else stop(); });
    return () => { stop(); subscription.remove(); };
  }, [wanted]);
  return now;
}

/**
 * Mounted once, inside the signed-in provider: the one place her rule is checked (#979), for every baby she's still
 * expecting (not only the one the timer follows), over the contractions this phone has (`b.records`, the outbox applied), whichever screen
 * she's on. Her partner's phone raises it too once their contractions sync. The timer only shows what's kept here; anywhere
 * else a toast says it and opens that baby's timer. It also takes the Lock Screen notice away when its session is
 * over, the baby is born or has gone, or she's no longer in that family.
 */
export function LaborAlertWatcher() {
  const b = useBaby(), toast = useToast(), pathname = usePathname(), bootstrap = b.state.bootstrap, timeZone = bootstrap?.profile.timezone,
    children = (bootstrap?.children ?? []).filter((child) => !child.birth_date), alerts = b.state.laborAlerts ?? {}, unborn = new Set(children.map((child) => child.id)),
    // A family whose snapshot was reset is being sent again, page by page, and a pass of changes can have pages left: the babies and rows aren't gone, so nothing is judged from them until it's all in.
    // Wanted while there's a baby she's expecting, a live alert, or an alert left behind for a baby who is born or gone (so a cleanup that failed is tried again).
    clock = useWatcherClock(children.length > 0 || Object.entries(alerts).some(([id, alert]) => !alert.retracted || !unborn.has(id))), now = new Date(Math.max(clock.getTime(), Date.now())),
    today = profileToday(clock, timeZone), records = b.records;
  const watched: Watched[] = children.map((child) => ({
    id: child.id, midPass: midPass(b.state, child.id), rows: ownContractions(records, child.id),
    rule: activeRule(child, child.due_date ? pregnancyProgress(child.due_date, today)?.week : undefined),
    // Without the family's members (a call this runs without), a solo parent in a family whose expecting parent isn't confirmed reads
    // "neutral" here, where the timer, which has them, says "your". Never "your" on her partner's phone, which is the case that matters.
    voice: laborView(child, b.owner, bootstrap?.people, { inFamily: familySpaces(bootstrap).some((space) => space.id === child.space_id), members: null }).voice,
  }));
  const timerChild = timingChild(b.state, today)?.id;
  useLaborWatcher(watched, now, (id, words) => {
    // On the timer for that baby the banner is the signal. Anywhere else, a toast that opens it, on that baby.
    if (pathname === "/contractions" && timerChild === id) return;
    toast(words, { label: "Open", onPress: async () => {
      // Only once that baby is selected does it open: if the phone couldn't keep that, or the baby has gone since, she stays where she is and is told, never taken to another baby's timer.
      let chosen = false;
      try {
        await b.commit((s) => { chosen = !!s.bootstrap?.children.some((child) => child.id === id); return chosen ? { ...s, selectedChild: id } : s; });
        if (chosen) router.push("/contractions"); else toast("That baby isn’t here any more.");
      } catch { toast("Couldn’t open that baby’s timer. Open it from Today."); }
    } });
  });
  // Notices for alerts that no longer matter: the baby is shown as born, or the session is over. An alert for a baby that's merely not here is left alone: a
  // reset or a failed read isn't a reason to lose it, and `withoutFamily`/`fencedState` prune the ones really gone.
  const cleared = useRef(new Set<string>()), clearing = useRef(new Set<string>());
  /** Takes a notice away once it's really gone: if the phone refuses, it's tried again on a later tick, one at a time. */
  const clearOnce = (marker: string, take: () => Promise<boolean | void>) => {
    if (cleared.current.has(marker) || clearing.current.has(marker)) return;
    clearing.current.add(marker);
    void Promise.resolve().then(take).then((done) => { if (done !== false) cleared.current.add(marker); }, () => undefined).finally(() => { clearing.current.delete(marker); });
  };
  useEffect(() => {
    if (!bootstrap) return;
    for (const [id, alert] of Object.entries(alerts)) {
      const one = bootstrap.children.find((kid) => kid.id === id), key = `${id}:${alertNotice(alert)}`;
      // A baby who is unborn again (a birth Undone) has no cleanup behind it: a later birth clears again, even for the same alert.
      if (one && !one.birth_date) for (const marker of [...cleared.current]) if (marker.startsWith(`born:${id}:`)) cleared.current.delete(marker);
      if (one?.birth_date) {
        // A baby shown as born (a birth still queued, or just confirmed with its Undo showing) has no notice to wait for: it goes, once it's really gone. The alert itself is kept, hidden (the timer reads
        // it only for an unborn baby), with its dismissal, so Undoing the birth brings it back. It's removed only once its session is over, which is past any Undo.
        clearOnce(`born:${key}`, () => alertEffects.clearLockScreen(b.owner ?? "", id));
        const birthQueued = b.state.outbox.some((m) => m.type === "child_birth" && m.child_id === id && !!m.birth_date);
        if (birthQueued || clearing.current.has(key) || midPass(b.state, id) || !alertOver(ownContractions(records, id), sessionEndOf(alert, ownContractions(records, id), now), now)) continue;
        clearing.current.add(key);
        // Done only once the alert is really gone, so a failed save is tried again.
        void Promise.resolve(b.commit((s) => { const { [id]: _, ...rest } = s.laborAlerts ?? {}; return { ...s, laborAlerts: rest }; })).catch(() => undefined).finally(() => { clearing.current.delete(key); });
      } else if (one && !midPass(b.state, id) && alertOver(ownContractions(records, id), sessionEndOf(alert, ownContractions(records, id), now), now)) {
        // That alert's own notice only: one that has replaced it (a new session, this very render) keeps its.
        clearOnce(`over:${key}`, () => alertEffects.clearLockScreen(b.owner ?? "", id, alertNotice(alert)));
      }
    }
  });
  // And any left on the phone for a baby she's no longer expecting (the baby is born, or its family was left or removed), whatever the list says,
  // never for a baby this phone still holds an alert for. A family whose snapshot is coming back keeps its babies' alerts (the list below includes
  // them), so no family's reset holds up another's cleanup.
  const keep = [...new Set([...unborn, ...Object.keys(alerts)])].sort().join(",");
  useEffect(() => { if (bootstrap && b.owner) void alertEffects.reconcile(b.owner, keep ? keep.split(",") : []); }, [keep, !!bootstrap, b.owner]);
  return null;
}
