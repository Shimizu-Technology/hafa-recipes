import { Alert, Linking } from "react-native";
import { dialUrl, feverCallNumber } from "./contacts";
import { spitUpCallLine, spitUpCallTitle, spitUpErLine } from "./medical-wording";
import type { Bootstrap } from "./models";
import type { SpitUpCall } from "./spit-up";

/**
 * What a save says at once about blood, green or yellow, or a third forceful vomit in a day, with the baby's doctor to
 * call, or Help with none saved. `then` runs on every answer, before the phone or Help opens, so she comes back to the
 * page it leaves. After this it's on Today, the entry and its row (`doctorLine`), on both parents' phones.
 */
export function spitUpAlert({ call, childId, bootstrap, then, openHelp, failed }: {
  call: SpitUpCall; childId: string | null | undefined; bootstrap: Bootstrap | null | undefined;
  then?: () => void; openHelp: () => void; failed: (message: string) => void;
}) {
  const doctor = bootstrap?.children.find((one) => one.id === childId)?.details?.doctor,
    dials = feverCallNumber(bootstrap?.children.find((one) => one.id === childId), bootstrap)?.dials ?? [],
    // The after-hours one is first when there's one (`feverCallNumber`), and the button says so, short enough for an alert's one line.
    which = (at: number) => !at && dialUrl(doctor?.after_hours_phone) ? "Call after hours " : dials.length > 1 ? "Call office " : "Call ";
  Alert.alert(spitUpCallTitle, [call === "bile" && spitUpErLine, spitUpCallLine].filter(Boolean).join("\n\n"), [
    ...dials.map(({ phone }, at) => ({ text: `${which(at)}${phone}`, onPress: () => {
      then?.();
      void Linking.openURL(dialUrl(phone)!).catch(() => failed(`This device couldn’t do that. The number is ${phone}.`));
    } })),
    ...(dials.length ? [] : [{ text: "Open Help", onPress: () => { then?.(); openHelp(); } }]),
    { text: "OK", onPress: then },
  ], { cancelable: false });
}
