import { useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { useBaby } from "./context";
import { ensureDictationConsent } from "./ai-consent";
import { nativePorts, nativeSender } from "./dictation-native";
import { DictationController, adoptOwed, dictationConfig, idleState, sameBinding, type Binding, type DictationState } from "./dictation";
import { forgetSession, recover } from "./dictation-files";
import { indexFs, nativeAudio, partUri, wipeDictation } from "./dictation-fs";
import { dictationModule } from "../modules/hafa-baby-dictation/src";

/** The last screen's dispose, so the next one offers a kept recording only once it's written out. */
let settling: Promise<unknown> = Promise.resolve();

/**
 * Voice typing for one chat's text box, reusable by any composer (Ask today). iOS only: anywhere else `available` is false.
 *
 * - `place` and `child` name the chat. A recording made here belongs here (lib/dictation.ts `Binding`): its words go
 *   into this chat's box only, and only while `here()` (read from the live chat when the words are ready, never from
 *   this render) still says it's on screen. Otherwise they wait for her there, and never send themselves.
 * - Another chat or child, or this screen closing: finalised and kept on the phone for that chat.
 * - Signed out, erased or AI permission withdrawn: every recording on the phone goes. A late answer never lands.
 * - Nothing kept from before is offered until this chat has been shown and has `resolved` (an entry's own child is
 *   known), and then only its own.
 */
export function useDictation({ place, child, active, resolved, canDeliver, here, deliver }: {
  place: string; child: string | null; active: boolean; resolved: boolean; canDeliver: boolean;
  here: () => string | null; deliver: (text: string, sendAfter: boolean) => void;
}) {
  const b = useBaby(), on = dictationConfig(b.state.bootstrap, !!dictationModule),
    owner = b.owner, consent = !!b.state.bootstrap?.profile.ai_consent, generation = b.state.bootstrap?.generation ?? null,
    binding: Binding = { owner, generation, child, place },
    key = JSON.stringify(binding),
    [state, setState] = useState<DictationState>(idleState),
    [made, setMade] = useState<DictationController | null>(null),
    [shown, setShown] = useState(active),
    /** Moves on each time the app comes to the front, so a recovery that couldn't read the phone's index asks again. */
    [front, setFront] = useState(0),
    controller = useRef<DictationController | null>(null),
    live = useRef({ b, deliver, active, here });
  live.current = { b, deliver, active, here };
  /** Still this account, not leaving, and AI permission still on. */
  const keeps = (account = live.current.b) => account.keeps() && account.owner === owner && !!account.state.bootstrap?.profile.ai_consent;
  useEffect(() => {
    const native = dictationModule;
    if (!on || !owner || !native) return;
    const account = b, api = b.api, send = nativeSender(native), ports = nativePorts({
      transcribe: (take, progress, signal, timeoutMs) => api.dictate(take, send, { progress, signal, timeoutMs }).then((reply) => reply.text),
      online: () => live.current.b.online !== false,
      current: () => account.current() && keeps(),
      // Read as each request goes, from the live account: never this render's.
      consented: () => !!live.current.b.state.bootstrap?.profile.ai_consent,
    });
    if (!ports) return;
    // The whole recording's ceiling (bootstrap `max_seconds`); `max_bytes` is one part's, which parts stay well inside.
    const next = new DictationController(ports, binding, b.state.bootstrap?.dictation?.max_seconds);
    controller.current = next;
    setMade(next);
    const unsubscribe = next.subscribe(setState);
    setState(next.state);
    return () => {
      unsubscribe();
      if (controller.current === next) controller.current = null;
      setMade(null);
      setState(idleState);
      // Another chat or this screen closing keeps it for this chat. Signed out, erased or withdrawn: it goes.
      settling = next.dispose(account.current() && keeps() ? "keep" : "discard").catch(() => undefined);
    };
  }, [key, on]);
  // A tab mounted behind another (Ask is) does nothing with the phone's kept recordings until she first opens it.
  useEffect(() => { if (active) setShown(true); }, [active]);
  const recovered = useRef<DictationController | null>(null), idle = state.phase === "idle" && !state.takes.length;
  useEffect(() => {
    const next = made, fs = indexFs(), audio = nativeAudio();
    // Nothing kept is offered without AI permission: on at the moment it's offered, not only when this chat opened. Nor
    // while she has a recording of her own on screen: it's offered once she's done with that.
    if (!next || !shown || !resolved || !consent || !idle || recovered.current === next || !fs || !audio) return;
    recovered.current = next;
    const allowed = () => controller.current === next && !!live.current.b.state.bootstrap?.profile.ai_consent && keeps();
    // She tapped the mic before this came (or the phone couldn't read its index yet): nothing is offered or used up, and
    // it's all tried again once she's done with that recording (or the app is next in front).
    const free = () => next.state.phase === "idle" && !next.state.takes.length,
      again = () => { if (recovered.current === next) recovered.current = null; };
    // Kept by this chat's last screen but not on disk yet (the phone refused the write): taken over from memory, and
    // still owed if this screen can't take it. Tried again only once this pass has answered: never two at once, or one
    // cut-off warning would be told twice.
    void settling.then(async () => {
      if (!allowed()) return;
      const owedLater = !free();
      if (!owedLater) adoptOwed(next, partUri);
      const found = await recover(fs, audio, next.binding);
      if (!allowed()) return;
      if (found.unreadable || !free()) return again();
      // Taken: once she's done with it (idle again), the next pass offers the chat's next kept recording, if any. It
      // never asks by itself: only idle coming back runs it, and a refused or empty offer doesn't ask again.
      if (found.offer && next.adopt(found.offer, partUri)) again();
      if (found.lost) { next.notify("lost"); found.told?.forEach((id) => void forgetSession(fs, id).catch(() => undefined)); }
      // Taken over now, like an offer above: once she's done with it, the next pass offers whatever else is kept.
      if (owedLater) { if (!free() || adoptOwed(next, partUri)) again(); }
    }).catch(() => undefined);
  }, [made, shown, resolved, consent, front, idle]);
  // Permission withdrawn, here or on another phone: everything kept on the phone goes, and the wipe empties this screen
  // with it (its microphone, parts and words), on the line every start waits on.
  const hadConsent = useRef(consent);
  useEffect(() => {
    if (hadConsent.current && !consent) void wipeDictation();
    hadConsent.current = consent;
  }, [consent]);
  useEffect(() => { if (!active) controller.current?.leave(); }, [active]);
  // The phone stops a recording itself when the app leaves the foreground; this picks up what it kept on return. The
  // saves closed screens owe are written by the sweep the app runs then (app/_layout.tsx), as every sweep does first.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      void controller.current?.sync();
      setFront((count) => count + 1);
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    // The words come from the controller on screen now, never from this render's state: in the commit that swaps in
    // another chat's controller, the state rendered is still the old chat's.
    const current = controller.current, ready = current?.state;
    if (!canDeliver || !active || !current || ready?.phase !== "ready" || ready.text === undefined) return;
    // The chat on screen right now, from the live session: in the commit where she comes back to another child's
    // chat, this render still names the old one.
    const account = live.current.b, there: Binding = {
      owner: account.owner, generation: account.state.bootstrap?.generation ?? null, child: current.binding.child, place: live.current.here() ?? "",
    };
    if (!sameBinding(current.binding, there) || !keeps(account)) return current.hold();
    live.current.deliver(ready.text, ready.sendAfter);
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
        const had = !!live.current.b.state.bootstrap?.profile.ai_consent;
        let allowed: boolean;
        try { allowed = await ensureDictationConsent(live.current.b); } catch {
          // Saying yes to AI needs the server, and that didn't go through: nothing about the microphone.
          if (controller.current === current) current.notify("consent_failed");
          return;
        }
        // Only the same screen, still showing, still for the same person, starts after the question; and not if
        // permission was withdrawn on another phone while the note was open.
        if (!allowed || controller.current !== current || !live.current.active) return;
        if (had && !live.current.b.state.bootstrap?.profile.ai_consent) return;
        await current.start();
      } finally { starting.current = false; }
    },
    pause: () => void controller.current?.pause(),
    resume: () => void controller.current?.resume(),
    finish: (sendAfter: boolean) => void controller.current?.finish(sendAfter),
    retry: () => controller.current?.retry(),
    cancel: () => void controller.current?.cancel(),
    discard: () => void controller.current?.discard(),
    /**
     * For a question before deleting: a Delete bound to this screen and the recording on it now. Answered later (after
     * a call, a lock, a chat change or a sign-out), it does nothing unless both are still the same.
     */
    discardThis: () => {
      const asked = controller.current, which = asked?.which;
      return () => { if (asked && controller.current === asked && which !== undefined) void asked.discardIf(which); };
    },
    dismiss: () => controller.current?.dismissNotice(),
    openSettings: () => { controller.current?.dismissNotice(); void Linking.openSettings().catch(() => undefined); },
  };
}
export type Dictation = ReturnType<typeof useDictation>;
