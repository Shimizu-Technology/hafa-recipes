import { useRef } from "react";
import { useBaby } from "@/lib/context";
import { messageFor } from "@/lib/models";
import { careWrite, logCare } from "@/lib/quick-care";
import { pendingRecords } from "@/lib/outbox";
import { keyDate } from "@/lib/tracker";
import { visitEvent, visitOnCalendar, type WellVisit } from "@/lib/well-visits";
import { tap, useToast } from "@/components/ui";

/** Puts a suggested checkup on the child's calendar, all day on its date as an appointment she can move, with Undo. */
export function useAddVisit() {
  // A second tap while the first is still saving adds nothing: one appointment, whichever screen asked.
  const b = useBaby(), toast = useToast(), adding = useRef(false);
  return async (visit: Pick<WellVisit, "title">, childId: string, day: string, birthDate?: string | null) => {
    if (birthDate && day < birthDate)
      return toast(`Choose a date from ${keyDate(birthDate).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}.`);
    // The save can finish a moment before the button leaves the screen, so what's on this phone decides too.
    if (adding.current || visitOnCalendar(pendingRecords(b.latest()), visit, childId)) return;
    adding.current = true;
    const { title, child_id, occurred_at, data } = visitEvent(visit, childId, day, b.state.bootstrap!.profile.timezone);
    try {
      const undo = await logCare(b, { ...careWrite("event", child_id, data, occurred_at), title });
      tap("success");
      toast("Added to your calendar.", { label: "Undo", onPress: async () => {
        try { await undo(); } catch (e) { toast(messageFor(e)); }
      } });
    } catch (e) { toast(messageFor(e)); } finally { adding.current = false; }
  };
}
