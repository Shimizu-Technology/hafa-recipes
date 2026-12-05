import { Linking, View, useWindowDimensions } from "react-native";
import { afterHoursLabel, callLabel, dialUrl, type CallLine } from "../lib/contacts";
import { Button, Copy, useToast } from "@/components/ui";

/** Phone links labelled with what she typed: the office, then after hours when there's one. It says nothing about when to call. */
export function CallContact({ line }: { line: CallLine }) {
  const { phone, after_hours_phone: afterHours } = line.contact, office = dialUrl(phone), late = dialUrl(afterHours);
  if (!office && !late) return null;
  return <View style={{ gap: 8 }}>
    <Copy kind="label">{line.heading}</Copy>
    {!!office && <Dial url={office} number={phone!} label={callLabel(line.contact, !!late)} />}
    {!!late && <Dial url={late} number={afterHours!} label={afterHoursLabel(afterHours!)} />}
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
