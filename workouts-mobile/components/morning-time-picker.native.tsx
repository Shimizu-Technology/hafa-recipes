import { useState } from "react";
import { Platform } from "react-native";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import type { MorningTimePickerProps } from "./morning-time-picker";
import { Button, Copy } from "./ui";

export function MorningTimePicker({ value, onChange, disabled }: MorningTimePickerProps) {
  const [open, setOpen] = useState(false);
  const date = new Date();
  date.setHours(value.hour, value.minute, 0, 0);
  const ios = Platform.OS === "ios";
  return (
    <>
      {ios ? <Copy kind="label">Reminder time</Copy> : (
        <Button
          title={`Reminder time · ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`}
          secondary
          disabled={disabled}
          onPress={() => setOpen(true)}
        />
      )}
      {(ios || open) && (
        <DateTimePicker
          value={date}
          mode="time"
          display={ios ? "compact" : "default"}
          disabled={disabled}
          onDismiss={() => setOpen(false)}
          onValueChange={(_event, chosen) => {
            setOpen(false);
            if (chosen) onChange({ hour: chosen.getHours(), minute: chosen.getMinutes() });
          }}
        />
      )}
    </>
  );
}
