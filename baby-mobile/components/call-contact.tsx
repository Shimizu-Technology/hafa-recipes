import { Linking, View, useWindowDimensions } from "react-native";
import { afterHoursLabel, callLabel, dialUrl, type CallLine } from "../lib/contacts";
import { Button, Copy, useToast } from "@/components/ui";

/**
 * Phone links labelled with what she typed: the office, then after hours when there's one. The only word on when to call
 * is her own (`note`). Someone listed without a call button, or with nothing to dial, shows as text.
 */
export function CallContact({ line }: { line: CallLine }) {
  const { phone, after_hours_phone: afterHours } = line.contact, office = dialUrl(phone), late = dialUrl(afterHours), dial = line.dial !== false && (!!office || !!late);
  if (!dial && !line.heading && !phone && !line.note) return null;
  return <View style={{ gap: 8 }}>
    {!!line.heading && <Copy kind="label">{line.heading}</Copy>}
    {!!line.note && <Copy kind="small" tone="muted">{line.note}</Copy>}
    {!dial && !!phone && <Copy numeric>{phone}</Copy>}
    {dial && !!office && <Dial url={office} number={phone!} label={callLabel(line.contact, !!late)} />}
    {dial && !!late && <Dial url={late} number={afterHours!} label={afterHoursLabel(afterHours!)} />}
  </View>;
}

function Dial({ url, number, label }: { url: string; number: string; label: string }) {
  const toast = useToast(), { fontScale } = useWindowDimensions(),
    // At the largest sizes a number in the button breaks mid-digits, so it goes under the button, where the smaller text fits.
    apart = fontScale >= 2;
  return <>
    <Button numeric secondary title={apart ? (label.includes("\n") ? label.split("\n")[0] : "Call") : label} accessibilityLabel={label.replace("\n", ", ")}
      onPress={() => void Linking.openURL(url).catch(() => toast(`This device couldn’t do that. The number is ${number}.`))} />
    {apart && <Copy numeric kind="small" tone="muted">{number}</Copy>}
  </>;
}
