import { useEffect, useRef } from "react";
import { router, usePathname } from "expo-router";
import { useBaby } from "@/lib/context";
import { ownContractions } from "../lib/contractions";
import { laborView } from "../lib/labor";
import { useLaborWatcher } from "../lib/labor-alert";
import { alertEffects } from "../lib/labor-alert-effects";
import { activeRule, alertOver } from "../lib/labor-rule";
import { familySpaces } from "../lib/spaces";
import { pregnancyProgress, profileToday, timingChild } from "../lib/timing";
import { useMinuteClock } from "@/components/care-glance";
import { useToast } from "@/components/ui";

/**
 * Mounted once, inside the signed-in provider: checks her rule over the contractions this phone has, whichever screen
 * she's on, so her partner's phone raises it too once their contractions sync (#979). The banner itself lives on the
 * timer; anywhere else a toast says it and opens the timer. Also takes the Lock Screen notice away when its session is
 * over, or the baby is born or gone.
 */
export function LaborAlertWatcher() {
  const b = useBaby(), toast = useToast(), pathname = usePathname(), minute = useMinuteClock(), now = new Date(Math.max(minute.getTime(), Date.now())),
    timeZone = b.state.bootstrap?.profile.timezone, today = profileToday(minute, timeZone), child = timingChild(b.state, today),
    unborn = !!child && !child.birth_date, childId = unborn ? child!.id : null,
    week = unborn && child!.due_date ? pregnancyProgress(child!.due_date, today)?.week : undefined,
    rule = unborn ? activeRule(child, week) : null, rows = childId ? ownContractions(b.records, childId) : [],
    voice = unborn ? laborView(child, b.owner, b.state.bootstrap?.people, { inFamily: familySpaces(b.state.bootstrap).some((space) => space.id === child!.space_id), members: null }).voice : "neutral" as const;
  useLaborWatcher(childId, rows, rule, now, voice, false, (words) => {
    if (pathname !== "/contractions") toast(words, { label: "Open", onPress: () => router.push("/contractions") });
  });
  // Notices for alerts that no longer matter: the session is over, the baby is born or has gone.
  const cleared = useRef(new Set<string>());
  useEffect(() => {
    if (!b.state.bootstrap) return;
    for (const [id, alert] of Object.entries(b.state.laborAlerts ?? {})) {
      const one = b.state.bootstrap?.children.find((kid) => kid.id === id), key = `${id}:${alert.at}`;
      if (cleared.current.has(key)) continue;
      if (!one || one.birth_date) {
        cleared.current.add(key);
        void alertEffects.clearLockScreen(id);
        void Promise.resolve(b.commit((s) => { const { [id]: _, ...rest } = s.laborAlerts ?? {}; return { ...s, laborAlerts: rest }; })).catch(() => undefined);
      } else if (alertOver(ownContractions(b.records, id), alert, now)) {
        cleared.current.add(key);
        void alertEffects.clearLockScreen(id);
      }
    }
  });
  return null;
}
