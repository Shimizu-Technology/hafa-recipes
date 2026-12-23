import { useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { useBaby } from "./context";
import { ensureDictationConsent } from "./ai-consent";
import { nativePorts, nativeSender } from "./dictation-native";
import { DictationController, dictationConfig, idleState, type DictationState } from "./dictation";
import { liveSessions, recover } from "./dictation-files";
import { cacheFs, nativeAudio, partUri } from "./dictation-fs";
import { dictationModule } from "../modules/hafa-baby-dictation/src";

/** The last screen's dispose, so the next one offers a kept recording only once it's written out. */
let settling: Promise<unknown> = Promise.resolve();

/**
 * Voice typing for one text box, reusable by any composer (Ask today). iOS only: anywhere else `available` is false.
 *
 * - `target` names the box: words recorded for one box only ever land in that one. It must not change while a chat
 *   settles its own id, or a live recording would be finalised under her.
 * - `child` is the child the box is about (Ask's chat context), not whichever child is selected elsewhere.
 * - Another account or child, signing out, or AI permission withdrawn: what's held is discarded. A late answer never lands.
 * - The same account and child, another box or this screen closing: finalised and kept, and offered again.
 * - `deliver` gets the joined words once `canDeliver` is true (the box takes input), and only then is the audio deleted.
 */
export function useDictation({ target, child, active, canDeliver, deliver }: {
  target: string; child: string | null; active: boolean; canDeliver: boolean; deliver: (text: string, sendAfter: boolean) => void;
}) {
  const b = useBaby(), on = dictationConfig(b.state.bootstrap, !!dictationModule),
    owner = b.owner, consent = !!b.state.bootstrap?.profile.ai_consent,
    person = JSON.stringify([owner, child]),
    [state, setState] = useState<DictationState>(idleState),
    [made, setMade] = useState<DictationController | null>(null),
    controller = useRef<DictationController | null>(null),
    live = useRef({ b, person, deliver, active });
  live.current = { b, person, deliver, active };
  useEffect(() => {
    const native = dictationModule;
    if (!on || !owner || !native) return;
    const account = b, api = b.api, send = nativeSender(native), ports = nativePorts({
      transcribe: (take, progress, signal, timeoutMs) => api.dictate(take, send, { progress, signal, timeoutMs }).then((reply) => reply.text),
      online: () => live.current.b.online !== false,
      current: () => account.current() && live.current.b.owner === owner,
    });
    if (!ports) return;
    const next = new DictationController(ports, owner, child);
    let gone = false;
    controller.current = next;
    setMade(next);
    liveSessions.add(next.id);
    const unsubscribe = next.subscribe(setState);
    setState(next.state);
    const fs = cacheFs(), audio = nativeAudio();
    if (fs && audio) void settling.then(() => gone ? undefined : recover(fs, audio, owner, child)).then((found) => {
      if (gone || !found) return;
      if (found.offer) {
        next.adopt(found.offer, partUri);
        // Kept from before AI permission was withdrawn: not hers to send now.
        if (!live.current.b.state.bootstrap?.profile.ai_consent) void next.discard();
      }
      if (found.lost) next.notify("lost");
    }).catch(() => undefined);
    return () => {
      gone = true;
      unsubscribe();
      if (controller.current === next) controller.current = null;
      setMade(null);
      setState(idleState);
      // Same person, still signed in: kept for the next box or screen. Another account or child, or signed out: gone.
      const keep = live.current.person === person && account.current() && live.current.b.owner === owner;
      settling = next.dispose(keep ? "keep" : "discard").catch(() => undefined).finally(() => liveSessions.delete(next.id));
    };
  }, [person, target, on]);
  // Permission withdrawn, here or on another phone.
  useEffect(() => { if (!consent) void controller.current?.discard(); }, [consent]);
  useEffect(() => { if (!active) controller.current?.leave(); }, [active]);
  // The phone stops a recording itself when the app leaves the foreground; this picks up what it kept on return.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => { if (next === "active") void controller.current?.sync(); });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    const current = controller.current;
    if (state.phase !== "ready" || !canDeliver || !active || !current || state.text === undefined) return;
    live.current.deliver(state.text, state.sendAfter);
    void current.delivered();
  }, [state.phase, canDeliver, active]);
  const starting = useRef(false);
  return {
    state, available: on, meter: made?.meter ?? null,
    /** The mic: consent or the one-time note first, then the system's own permission. A second tap meanwhile does nothing. */
    async start() {
      const current = controller.current;
      if (!current || starting.current || (current.state.phase !== "idle" && current.state.phase !== "stopped")) return;
      starting.current = true;
      try {
        let allowed: boolean;
        try { allowed = await ensureDictationConsent(live.current.b); } catch {
          // Saying yes to AI needs the server, and that didn't go through: nothing about the microphone.
          if (controller.current === current) current.notify("consent_failed");
          return;
        }
        // Only the same screen, still showing, still for the same person, starts after the question.
        if (!allowed || controller.current !== current || !live.current.active) return;
        await current.start();
      } finally { starting.current = false; }
    },
    pause: () => void controller.current?.pause(),
    resume: () => void controller.current?.resume(),
    finish: (sendAfter: boolean) => void controller.current?.finish(sendAfter),
    retry: () => controller.current?.retry(),
    cancel: () => void controller.current?.cancel(),
    discard: () => void controller.current?.discard(),
    dismiss: () => controller.current?.dismissNotice(),
    openSettings: () => { controller.current?.dismissNotice(); void Linking.openSettings().catch(() => undefined); },
  };
}
export type Dictation = ReturnType<typeof useDictation>;
