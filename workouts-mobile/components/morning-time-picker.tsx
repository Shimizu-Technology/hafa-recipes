import type { ReminderTime } from "@/lib/reminders";
import { Copy } from "./ui";

export interface MorningTimePickerProps {
  value: ReminderTime;
  onChange(value: ReminderTime): void;
  disabled: boolean;
}

export function MorningTimePicker(_: MorningTimePickerProps) {
  return <Copy>The morning reminder is available in the installed app.</Copy>;
}
