import type { Bootstrap, WebSource } from "./models";

/** True once this person has accepted what the new Ask does. Until then questions stay on the old path. */
export function askV2Active(bootstrap: Bootstrap | null | undefined) {
  return !!bootstrap?.ask_consent_version && !!bootstrap.profile.ai_consent &&
    bootstrap.profile.ai_consent_version === bootstrap.ask_consent_version;
}

/** The question box with AI off. It has one line, and these words have to fit it. */
export function unavailablePlaceholder(fontScale: number) {
  return fontScale >= 2.5 ? "Ask" : fontScale >= 1.5 ? "Question" : "Urgent? Ask here or open Help";
}

/** The note about sources belongs under an ordinary answer, not under "call 911". */
export function answeredCalmly(messages: readonly { role: string; help?: unknown }[]) {
  return messages.some((m) => m.role === "assistant") && !messages.some((m) => m.help);
}

export const CANT_ANSWER_LINE = "If this might be urgent, open Help or call 911.";

/** The whole reply when the last check failed: its "now" isn't about her (CHECK_FAILED in the API). */
const CHECK_FAILED = "Ask can't answer this right now.";

/** Words of a reply that asks her to act now. */
const actNow = /\b(?:911|988|1-?800|poison\w*|emergenc\w*|urgent\w*|immediate\w*|right away|seek|now|don['’]t wait|moving less|hospital|er)\b/i;

/**
 * An answer that only says Ask couldn't tell: Open Help follows it. The API sends poisoning and a baby moving less as
 * "cant_answer" too, so a reply that says anything about acting now keeps Open Help first.
 */
export function onlyCantTell(message: { help?: unknown; content: string }) {
  return message.help === "cant_answer" && message.content.includes(CANT_ANSWER_LINE)
    && !actNow.test(message.content.replace(CANT_ANSWER_LINE, "").replace(CHECK_FAILED, ""));
}

/** Only a real web link is ever handed to the phone to open. */
export function openableUrl(url: string) {
  return /^https?:\/\/[^\s\\\x00-\x1f\x7f]+$/i.test(url);
}

export function openableSources(sources: WebSource[] = []) {
  return sources.filter((source) => openableUrl(source.url));
}

export type AnswerPart = { text: string; url?: string };

/** An answer's text, with each [S1] reference and written-out link becoming something to tap. */
export function answerParts(message: string, sources: WebSource[] = [], { allowBareLinks = true } = {}): AnswerPart[] {
  const numbers = new Map(sources.map((source, index) => [source.ref, { url: source.url, number: index + 1 }]));
  const tokens = allowBareLinks ? /(\[S\d+\]|https?:\/\/[^\s)\]>"']+)/ : /(\[S\d+\])/;
  return message.split(tokens).filter(Boolean).flatMap((piece): AnswerPart[] => {
    const reference = /^\[(S\d+)\]$/.exec(piece);
    if (reference) {
      const known = numbers.get(reference[1]);
      return known && openableUrl(known.url) ? [{ text: `[${known.number}]`, url: known.url }] : [];
    }
    return allowBareLinks && openableUrl(piece) ? [{ text: piece, url: piece }] : [{ text: piece }];
  });
}
