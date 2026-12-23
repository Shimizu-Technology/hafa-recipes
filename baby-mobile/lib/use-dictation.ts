import { useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { useBaby } from "./context";
import { ensureDictationConsent } from "./ai-consent";
import { uploadSender, nativePorts } from "./dictation-native";
import { DictationController, dictationConfig, idleState, takeCeiling, type DictationState } from "./dictation";
import { liveSessions, recover } from "./dictation-files";
import { cacheFs } from "./dictation-fs";

/** The last screen's dispose, so the next one offers a kept recording only once it's written out. */
let settling: Promise<unknown> = Promise.resolve();

/**
 * Voice typing for one text box, reusable by any composer (Ask today; journal notes later). `target` names the box
 * (Ask's draft key): words recorded for one box only ever land in that one.
 *
 * - Another account or child: what's held is discarded. A late answer never lands.
 * - The same account and child, another box (or this screen closing): it's finalised and kept, and offered again.
 * - AI permission withdrawn: discarded.
 * - Leaving the screen, locking or leaving the app finalises and keeps it, with Continue offered on return.
 * - `deliver` gets the joined words once `canDeliver` is true (the box takes input), and only then is the audio deleted.
 */
export function useDictation({ target, active, canDeliver, deliver }: {
  target: string; active: boolean; canDeliver: boolean; deliver: (text: string, sendAfter: boolean) => void;
}) {
  const b = useBaby(), config = dictationConfig(b.state.bootstrap),
    owner = b.owner, child = b.state.selectedChild ?? null, consent = !!b.state.bootstrap?.profile.ai_consent,
    person = JSON.stringify([owner, child]), ceiling = config ? takeCeiling(config) : 0,
    [state, setState] = useState<DictationState>(idleState),
    controller = useRef<DictationController | null>(null),
    live = useRef({ b, person, deliver });
  live.current = { b, person, deliver };
  useEffect(() => {
    if (!config || !owner) return;
    const account = b, api = b.api, made = new DictationController(nativePorts({
      transcribe: (take, progress, signal, timeoutMs) => api.dictate(take, uploadSender, { progress, signal, timeoutMs }).then((reply) => reply.text),
      online: () => live.current.b.online !== false,
      current: () => account.current() && live.current.b.owner === owner,
    }), owner, child, ceiling);
    let gone = false;
    controller.current = made;
    liveSessions.add(made.id);
    const unsubscribe = made.subscribe(setState);
    setState(made.state);
    const fs = cacheFs();
    if (fs) void settling.then(() => gone ? undefined : recover(fs, owner, child)).then((found) => {
      if (gone || !found) return;
      if (found.offer) {
        made.adopt(found.offer);
        // Kept from before AI permission was withdrawn: not hers to send now.
        if (!live.current.b.state.bootstrap?.profile.ai_consent) void made.discard();
      }
      if (found.lost) made.notify("lost");
    }).catch(() => undefined);
    return () => {
      gone = true;
      unsubscribe();
      if (controller.current === made) controller.current = null;
      setState(idleState);
      // Same person: kept for the next box or screen. Another account or child: gone.
      const keep = live.current.person === person;
      settling = made.dispose(keep ? "keep" : "discard").catch(() => undefined).finally(() => liveSessions.delete(made.id));
    };
  }, [person, target, !!config, ceiling]);
  // Permission withdrawn, here or on another phone.
  useEffect(() => { if (!consent) void controller.current?.discard(); }, [consent]);
  useEffect(() => { if (!active) controller.current?.leave(); }, [active]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => { if (next === "background") controller.current?.background(); });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    const made = controller.current;
    if (state.phase !== "ready" || !canDeliver || !active || !made || state.text === undefined) return;
    live.current.deliver(state.text, state.sendAfter);
    void made.delivered();
  }, [state.phase, canDeliver, active]);
  const starting = useRef(false);
  return {
    state, available: !!config, ceiling,
    /** The mic: consent or the one-time note first, then the system's own permission. A second tap meanwhile does nothing. */
    async start() {
      const made = controller.current;
      if (!made || starting.current || (made.state.phase !== "idle" && made.state.phase !== "stopped")) return;
      starting.current = true;
      try {
        if (!(await ensureDictationConsent(live.current.b))) return;
        await controller.current?.start();
      } catch { controller.current?.notify("start_failed"); } finally { starting.current = false; }
    },
    pause: () => controller.current?.pause(),
    resume: () => controller.current?.resume(),
    finish: (sendAfter: boolean) => void controller.current?.finish(sendAfter),
    retry: () => controller.current?.retry(),
    cancel: () => void controller.current?.cancel(),
    discard: () => void controller.current?.discard(),
    dismiss: () => controller.current?.dismissNotice(),
    openSettings: () => { controller.current?.dismissNotice(); void Linking.openSettings().catch(() => undefined); },
  };
}
export type Dictation = ReturnType<typeof useDictation>;
