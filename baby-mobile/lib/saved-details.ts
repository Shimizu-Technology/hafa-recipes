import type { CheckDetails, SentHomeDetails, WaterDetails } from "./models";
import { checkWords, sentHomeReasonWords } from "./hospital-visit";
import { waterWords } from "./water";

/** The parts of a saved entry's data she can read, so a conflict review shows what she's about to replace. */
const hidden = new Set(["attachment_ids", "provenance", "request_id", "signature", "thumbnail_url", "mime_type", "generation", "evidence", "record_ids", "event_id", "just_me", "log_form", "timing_source", "source"]);
const longest = 200;
const label = (key: string) => (key[0].toUpperCase() + key.slice(1)).replace(/_/g, " ");
function shown(value: unknown) {
  if (typeof value === "string") return value.length > longest ? value.slice(0, longest) + "…" : value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.every((one) => typeof one === "string" || typeof one === "number") ? value.join(", ") : String(value.length);
  return "";
}
/** How the water broke, as the Birth day row says it, so a conflict review never hides the other parent's choices. */
export const waterLine = (water: WaterDetails) => `Water: ${waterWords(water) || "nothing chosen yet"}`;
export const falseAlarmLine = "Marked false alarm";
export const checkLine = (check: CheckDetails) => `Check: ${checkWords(check) || "nothing entered yet"}`;
export const sentHomeLine = (sentHome: SentHomeDetails) => {
  const text = [sentHomeReasonWords(sentHome.reasons), sentHome.instructions?.trim()].filter(Boolean).join(" · ");
  return `Sent home: ${text || "nothing entered yet"}`;
};
export function savedDetails(data: Record<string, unknown> | undefined) {
  return Object.entries(data ?? {}).filter(([key]) => !hidden.has(key))
    .map(([key, value]) => key === "water" && value && typeof value === "object" && !Array.isArray(value) ? { key: "", text: waterLine(value as WaterDetails) }
      : key === "check" && value && typeof value === "object" && !Array.isArray(value) ? { key: "", text: checkLine(value as CheckDetails) }
      : key === "sent_home" && value && typeof value === "object" && !Array.isArray(value) ? { key: "", text: sentHomeLine(value as SentHomeDetails) }
      : key === "false_alarm" ? { key: "", text: value === true ? falseAlarmLine : "" } : { key, text: shown(value) })
    .filter(({ text }) => !!text)
    .map(({ key, text }) => (key ? `${label(key)}: ${text}` : text));
}
