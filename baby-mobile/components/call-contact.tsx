import { Linking, View, useWindowDimensions } from "react-native";
import { afterHoursLabel, callLabel, dialUrl, type CallLine } from "../lib/contacts";
import { Button, Copy, useToast } from "@/components/ui";

/**
 * Phone links labelled with what she typed: the office, then after hours when there's one. The only word on when to call
 * is her own (`note`). Someone listed without a call button, or with nothing to dial, shows as text.
 */
export function CallContact({ line, limit }: { line: CallLine;
  /** How far the name and its buttons grow with text size. Unlimited unless the screen says (Help: #909). */
  limit?: number }) {
  const { phone, after_hours_phone: afterHours } = line.contact, office = dialUrl(phone), late = dialUrl(afterHours), dial = line.dial !== false && (!!office || !!late);
  if (!dial && !line.heading && !phone && !line.note) return null;
  return <View style={{ gap: 8 }}>
    {!!line.heading && <Copy kind="label" limit={limit}>{line.heading}</Copy>}
    {!!line.note && <Copy kind="small" tone="muted" limit={limit}>{line.note}</Copy>}
    {!dial && !!phone && <Copy numeric limit={limit}>{phone}</Copy>}
    {dial && !!office && <Dial url={office} number={phone!} label={callLabel(line.contact, !!late)} limit={limit} />}
    {dial && !!late && <Dial url={late} number={afterHours!} label={afterHoursLabel(afterHours!)} limit={limit} />}
  </View>;
}

/** Opens the phone app on the number, or says the number when this device can't call. */
function useDial() {
  const toast = useToast();
  return (url: string, number: string) => void Linking.openURL(url).catch(() => toast(`This device couldn’t do that. The number is ${number}.`));
}

function Dial({ url, number, label, limit }: { url: string; number: string; label: string; limit?: number }) {
  const dial = useDial(), { fontScale } = useWindowDimensions(),
    // At the largest sizes a number in the button breaks mid-digits, so it goes under the button, where the smaller text fits.
    apart = fontScale >= 2;
  return <>
    <Button numeric secondary title={apart ? (label.includes("\n") ? label.split("\n")[0] : "Call") : label} accessibilityLabel={label.replace("\n", ", ")}
      maxFontSizeMultiplier={limit} onPress={() => dial(url, number)} />
    {apart && <Copy numeric kind="small" tone="muted" limit={limit}>{number}</Copy>}
  </>;
}

/** The text stops growing here, so the button never takes the timer's first screen. Twice the size still reads easily. */
const pinnedTextLimit = 2;
/**
 * One full-width "Call <name>" on the contraction timer's first screen (`pinnedCall`). Just the name, so it stays one line
 * on a small phone; the number is read out with it, and is on the call sheet below.
 */
export function PinnedCall({ line }: { line: CallLine }) {
  const dial = useDial(), { phone, name } = line.contact, url = dialUrl(phone), who = name?.trim() || phone!;
  if (!url) return null;
  return <Button size="lg" icon="call" title={`Call ${who}`} accessibilityLabel={who === phone ? `Call ${phone}` : `Call ${who}, ${phone}`}
    maxFontSizeMultiplier={pinnedTextLimit} onPress={() => dial(url, phone!)} />;
}
