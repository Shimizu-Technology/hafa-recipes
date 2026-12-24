import { askBodyBytes } from "./api";
import type { Bootstrap } from "./models";

/** What Ask takes in one question when the API doesn't say. */
export const DEFAULT_QUESTION_CHARS = 4000;
/** The one place the question limit is read: bootstrap's `ask.max_question_chars`, else 4000. */
export function questionLimit(bootstrap: Bootstrap | null | undefined) {
  const value = bootstrap?.ask?.max_question_chars;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : DEFAULT_QUESTION_CHARS;
}
/** Room the rest of Ask's request takes (context, IDs), so the question's own bytes are checked against what's left. */
const requestRoom = 2000;
/** The question's bytes as Ask's request carries it: UTF-8 inside JSON, escapes included. */
export function questionBytes(text: string) {
  let bytes = 0;
  for (const character of JSON.stringify(text)) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
/** Why this question can't be sent yet, or "" when it can. Every word stays in the box either way. */
export function questionLimitLine(text: string, limit: number) {
  // The API counts characters as code points: an emoji is one, though it's two in a JavaScript string.
  const characters = text.length > limit ? overLimitLine([...text].length, limit) : "";
  if (characters) return characters;
  // No character takes more than 6 bytes in JSON, so a short question needs no count.
  if (text.length * 6 <= askBodyBytes - requestRoom || questionBytes(text) <= askBodyBytes - requestRoom) return "";
  return "Your question is too long to send as written: emoji and some characters take extra room. Shorten it a little to send it. Nothing has been cut.";
}
/** Every word stays in the box; this says how far over it is, and Send waits until it fits. */
export function overLimitLine(length: number, limit: number) {
  const over = length - limit;
  if (over <= 0) return "";
  const count = (value: number) => value.toLocaleString("en-US");
  return `Your question is ${count(length)} characters. Ask takes up to ${count(limit)}, so shorten it by ${count(over)} to send it. Nothing has been cut.`;
}
