import { AccessibilityInfo } from "react-native";

/** What VoiceOver is saying for us now, so a move of focus waits for it instead of cutting it off. */
let speaking: Promise<void> = Promise.resolve();
/** Says it, and remembers it's being said: until VoiceOver says it's finished, or long enough for it to have. */
export function announce(text: string) {
  AccessibilityInfo.announceForAccessibility(text);
  speaking = new Promise<void>((resolve) => {
    const finished = AccessibilityInfo.addEventListener?.("announcementFinished", (event: { announcement?: string }) => {
      if (event?.announcement === text) done();
    });
    const cap = setTimeout(done, Math.min(10000, 1200 + text.length * 70));
    function done() { clearTimeout(cap); finished?.remove(); resolve(); }
  });
}
/**
 * Resolves once the last announcement is over, and at least `ms` from now: then focus can move without cutting in. One
 * that starts while it waits (Ask's "Added to your question", said just after it asked) is waited for too.
 */
export async function afterSpeech(ms = 350) {
  await new Promise((resolve) => setTimeout(resolve, ms));
  for (let said = speaking; ; said = speaking) { await said; if (said === speaking) return; }
}
