import { useEffect } from "react";
import { Linking } from "react-native";
import { useBaby } from "@/lib/context";
import { askToNotify, useNotifyStatus } from "@/lib/reminder-permission";
import { Row } from "./ui";

const details = {
  granted: "On",
  ask: "Off · Turn on for reminders and family news",
  denied: "Off on this phone, so this opens your phone’s Settings",
};

/**
 * iOS lists no Notifications switch in its Settings until the app has asked once, so while the phone can still ask,
 * this asks here. Only once it's been refused does it open the phone's Settings.
 */
export function NotificationsRow({ onError }: { onError: (message: string) => void }) {
  const b = useBaby(), [status, look] = useNotifyStatus();
  // Allowed, whether here or in the phone's Settings: make sure the API knows where to send.
  useEffect(() => { if (status === "granted") void b.registerPush(); }, [status]);
  const openSettings = () => void Linking.openSettings().catch(() => onError("Open your phone’s Settings to change notification permissions."));
  async function press() {
    if (status !== "ask") return openSettings();
    await askToNotify("all");
    await look();
  }
  return <Row title="Notifications" detail={status ? details[status] : undefined} icon="notifications-outline" onPress={() => void press()} />;
}
