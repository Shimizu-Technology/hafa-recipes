import { useRef, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useBaby } from "@/lib/context";
import { messageFor, type Kind } from "../lib/models";
import { bottleHeld, entryRoute, sourceWords, type GallerySource } from "../lib/gallery";
import { isLaborRecord, laborAttachmentIds } from "../lib/labor-media";
import { canChangeToday, canShow, chosenFor, listWith, laborPhoto, notShared, roomOnToday, sharesToday, todayFull } from "../lib/today-photos";
import { pendingRecords } from "../lib/outbox";
import { changeTodayPhotos } from "../lib/use-today-photos";
import { PrivateAttachment } from "@/components/private-attachment";
import { Grouped, Row, Screen, useToast } from "@/components/ui";

/**
 * One item from Photos & papers, as its entry shows it, with the way to that entry. The API decides whether it opens. A
 * photo that can be on Today goes on or comes off from here.
 */
export default function Photo() {
  const b = useBaby(), toast = useToast(), { id, record, kind, source, child } = useLocalSearchParams<{ id?: string; record?: string; kind?: Kind; source?: GallerySource; child?: string }>(),
    from = source && sourceWords[source], [busy, setBusy] = useState(false), working = useRef(false),
    baby = child ? b.state.bootstrap?.children.find((one) => one.id === child) : undefined, known = !!baby,
    rows = pendingRecords(b.state),
    entry = record ? rows.find((row) => row.id === record) : undefined,
    laborMedia = isLaborRecord(entry) || (!!id && laborAttachmentIds(rows, b.state.outbox).has(id)),
    on = !!id && !!child && !laborMedia && chosenFor(b.state.bootstrap, child).includes(id);
  async function toggle() {
    if (working.current || !id || !child || laborMedia) return;
    const latest = b.latest(), latestRows = pendingRecords(latest), latestEntry = record ? latestRows.find((row) => row.id === record) : undefined;
    if (isLaborRecord(latestEntry) || laborAttachmentIds(latestRows, latest.outbox).has(id)) return toast(laborPhoto);
    if (!on && !sharesToday(latest.bootstrap, child, latestEntry?.space_id)) return toast(notShared);
    if (!on && !roomOnToday(latest, child)) return toast(todayFull);
    working.current = true;
    setBusy(true);
    try {
      // From her list as it is when it's sent, so a choice that landed meanwhile stays.
      await changeTodayPhotos(b, (list) => {
        const chosen = list.filter((one) => one.child === child).map((one) => one.id);
        return listWith(list, child, on ? chosen.filter((one) => one !== id) : [id, ...chosen]);
      });
      toast(on ? "Taken off Today." : "On Today.");
    } catch (e) {
      toast(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return <Screen title={from ?? "Photo"} back>
    {!!id && <PrivateAttachment id={id} />}
    <Grouped>
      {/* The words change with the choice, and the row stays where it is. */}
      {/* With Today shared, only a parent of the baby changes it. */}
      {!!id && !!source && known && !laborMedia && canShow({ id, source, onFeed: bottleHeld(b.records).has(id) }) && canChangeToday(b.state.bootstrap, baby) && <Row title={on ? "Remove from Today" : "Show on Today"} icon={on ? "remove-circle-outline" : "add-circle-outline"}
        detail={busy ? "Saving…" : on ? "It takes turns under the date" : "Under the date, with your other photos"} onPress={() => void toggle()} />}
      {!!record && !!kind && <Row title="Go to the entry" detail={from ? `Saved in ${from}` : undefined} icon="document-text-outline"
        onPress={() => router.push(entryRoute({ id: record, kind }))} />}
    </Grouped>
  </Screen>;
}
