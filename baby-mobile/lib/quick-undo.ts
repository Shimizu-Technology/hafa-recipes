import { AccessibilityInfo } from "react-native";
import { messageFor, type BabyRecord } from "./models";
import { careWrite, holdLonger, logCare, queueSleepEnds, sleepsChanged, takeBack } from "./quick-care";
import { undoGrace, undoShown } from "./running-feed";

type Account = Parameters<typeof logCare>[0];
type Toast = (message: string, action?: { label: string; until?: number; held?: boolean; onPress: () => void | Promise<void> }) => unknown;

/**
 * End a running sleep now, held on this phone while Undo shows, as Today's End does: Undo takes it back from the queue,
 * and a change on the other phone is settled the same way. Throws when the write fails.
 */
export async function endSleepWithUndo(b: Account, toast: Toast, id: string) {
  const at = new Date(), before = b.state.bootstrap?.spaces,
    shown = undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false)),
    ids = await queueSleepEnds(b, [id], at, shown + undoGrace, before);
  if (!ids) return void toast(sleepsChanged);
  // Undo's time starts when its toast shows, and the End waits that long too.
  const until = Date.now() + shown;
  await holdLonger(b, ids, until + undoGrace);
  toast("Sleep ended.", { label: "Undo", until, held: true, onPress: async () => {
    try {
      if (!(await takeBack(b, ids))) throw Error("This sleep has already ended. You can change it in Tracker.");
      toast("Undone.");
    } catch (e) { toast(messageFor(e)); }
  } });
}

/**
 * A small spit-up after this feed, in one tap, the way a quick log saves: at once, linked to the feed, with Undo. The
 * outbox holds it behind the feed's own save while that's still on this phone (`waitingForEarlier`). A plain small
 * spit-up never asks to call the doctor (`spitUpCall`), so nothing needs to open.
 */
export async function smallSpitUp(b: Account, toast: Toast, feed: BabyRecord) {
  const shown = undoShown(await AccessibilityInfo.isScreenReaderEnabled().catch(() => false)),
    record = careWrite("spit_up", feed.child_id, { type: "spit_up", size: "small", feed_id: feed.id }),
    undo = await logCare(b, record, undefined, undefined, true),
    until = Date.now() + shown;
  toast("Small spit-up logged.", { label: "Undo", until, onPress: async () => {
    try { await undo(); toast("Undone."); } catch (e) { toast(messageFor(e)); }
  } });
}
