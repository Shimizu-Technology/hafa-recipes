import { useWindowDimensions, View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { noticeTitle, waitingToSend, recoverySummary, heldUpgradeNotice } from "../lib/outbox";
import { Copy, Icon, PressTarget, Row, space, useColors } from "./ui";
import { wordsScale } from "../lib/text-limit";
/** The one quiet line, at its height: what a reserved slot holds while there's nothing to say. */
const lineHeight = 44;
/**
 * `reserve` keeps the quiet line's room while there's nothing to say, for a screen whose controls sit under it: the tap
 * that queues a change, and the sync that sends it, never move them.
 * `snug` takes that much of the page's own space off above and below the line, which has air of its own, so its kept
 * room isn't a blank band. What needs her keeps the page's full spacing. Give it to a direct child of the page: outside
 * a smaller wrapper's edge, taps don't land. "air", for a line right under the header, takes off only the room its words
 * leave, so they keep the header's own gap at every text size (UI-08).
 * "gap" fits the line inside the page's own gap between two controls, with a few points around its words at every text
 * size, so its kept room looks like any other gap: under a search field it was a blank band twice as tall.
 * `only` splits it in two for a screen whose quiet line goes under its controls: "alerts" is what needs her (sign-in,
 * a failed change, a notice, unfinished drafts), kept where she'll see it; "line" is the quiet line on its own.
 */
export function SyncStatus({ reserve = false, snug, only }: { reserve?: boolean; snug?: "gap" | { above?: number | "air"; below?: number }; only?: "alerts" | "line" }) {
  const b = useBaby(), c = useColors(), { fontScale, width } = useWindowDimensions(), scale = wordsScale(14, fontScale, width), gap = snug === "gap", room = gap ? undefined : snug,
    above = room?.above === "air" ? Math.max(0, (lineHeight - 19 * scale) / 2) : room?.above ?? 0,
    // In a gap, the page's own space above and below goes, and what's left is the words and their air.
    slot = gap ? { height: Math.max(space.section, Math.ceil(19 * scale) + 8), justifyContent: "center", marginVertical: -space.section } as const
      : { minHeight: lineHeight, justifyContent: "center", marginTop: -above, marginBottom: -(room?.below ?? 0) } as const;
  const alert = only === "line" ? null : syncAlert(b, c.muted);
  if (alert) return alert;
  // An alert is up, said elsewhere on the page: the line has nothing to add.
  const said = only === "line" && !!syncAlert(b, c.muted);
  const waiting = waitingToSend(b.state), offline = !b.online || b.unreachable;
  // The same words, unseen and unread, so the slot is the line's height at every text size.
  if (only === "alerts" || said || (!offline && !waiting.length)) return reserve && only !== "alerts" ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
    style={{ ...slot, opacity: 0 }}>
    <Copy kind="small" tone="muted" lines={1}>Saved on this phone · syncing</Copy>
  </View> : null;
  const message = offline ? waiting.length ? "Saved on this phone · offline" : "Offline · showing what’s on this phone"
    : b.syncing ? "Saved on this phone · syncing" : "Saved on this phone";
  return <PressTarget accessibilityRole="button" accessibilityLabel={`${message}. Review sync status`}
    // Taps reach down into whatever room the next control leaves, never up over the search field.
    hitSlop={gap ? { bottom: 14 } : undefined} onPress={() => router.push("/sync")} style={slot}>
    <Copy kind="small" tone="muted" lines={1}>{message}</Copy>
  </PressTarget>;
}

/**
 * Today's quiet line, at the end of the date instead of on a row of its own, so Today keeps no empty line under the date
 * (Leon, Dec 9). Its room is always kept, at the width of its longest words, so the date never rewraps when it shows.
 * What needs her still goes in `<SyncStatus only="alerts" />`. `start` sets its words at the start of that room, for a
 * mark that follows a name.
 */
export function SyncMark({ start }: { start?: boolean }) {
  const b = useBaby(), c = useColors(), said = !!syncAlert(b, c.muted), waiting = waitingToSend(b.state), offline = !b.online || b.unreachable,
    message = said || (!offline && !waiting.length) ? null : offline ? waiting.length ? "Saved on this phone · offline" : "Offline · showing what’s on this phone"
      : b.syncing ? "Saved on this phone · syncing" : "Saved on this phone",
    words = !message ? "" : offline ? "Offline" : b.syncing ? "Syncing" : "Not sent yet",
    mark = (text: string, hidden = false) => <View accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      style={{ flexDirection: "row", alignItems: "center", gap: 4, opacity: hidden ? 0 : 1 }}>
      <Icon name={offline ? "cloud-offline-outline" : "cloud-upload-outline"} size={14} color={c.muted} />
      <Copy kind="small" tone="muted" lines={1} limit={1.3}>{text}</Copy>
    </View>;
  // Negative vertical margin keeps the 44pt target and accessibility frame from making the 19pt date row taller (UI-07).
  return <View style={{ minHeight: lineHeight, marginVertical: -12.5, justifyContent: "center" }}>
    {/* Unseen, it holds the room of the longest words. */}
    {mark("Not sent yet", true)}
    {!!message && <PressTarget accessibilityRole="button" accessibilityLabel={`${message}. Review sync status`}
      onPress={() => router.push("/sync")}
      style={{ position: "absolute", top: 0, bottom: 0, ...(start ? { left: 0 } : { right: 0 }), minWidth: lineHeight, minHeight: lineHeight, alignItems: start ? "flex-start" : "flex-end", justifyContent: "center" }}>
      {mark(words)}
    </PressTarget>}
  </View>;
}

/** What needs her, or null when sync is just quietly getting on with it. */
function syncAlert(b: ReturnType<typeof useBaby>, muted: string) {
  if (b.needsSignIn)
    return <Row title="Sign-in needed to sync" detail="Your entries and drafts are saved on this phone."
      icon="cloud-upload-outline" onPress={() => router.push("/sync")} />;
  const drafts = b.state.heldDrafts?.length ?? 0, notice = b.state.feedNotices?.find((one) => !drafts || one !== heldUpgradeNotice);
  if (notice) return <><Row title={noticeTitle(notice)} detail={notice} icon="information-circle-outline" hint="Dismisses this" trailing={<Icon name="close" size={17} color={muted} />}
    onPress={() => void b.commit((state) => ({ ...state, feedNotices: state.feedNotices?.filter((one) => one !== notice) }))} />
    {!!drafts && <Row title={recoverySummary(b.state)} detail="Your unfinished words stay on this phone. Review them when you’re ready." icon="document-text-outline" onPress={() => router.push("/sync")} />}</>;
  const waiting = waitingToSend(b.state), failed = waiting.filter(m => (m.error || m.conflict) && !m.localOnly).length;
  // Not reaching Håfa isn't a problem to fix: her work waits here, and goes when it can.
  if (failed || (b.error && !b.unreachable))
    return <Row title={failed ? `${failed} change${failed === 1 ? " needs" : "s need"} attention` : "Sync needs attention"}
      detail={[(!b.unreachable && b.error) || "Your work is safe on this phone. Review the failed changes.", drafts ? `${drafts} unfinished draft${drafts === 1 ? " is" : "s are"} also kept here.` : ""].filter(Boolean).join(" ")}
      icon="cloud-upload-outline" onPress={() => router.push("/sync")} />;
  if (drafts) return <Row title={recoverySummary(b.state)} detail={b.state.feedNotices?.includes(heldUpgradeNotice) ? heldUpgradeNotice : "Your unfinished words stay on this phone. Review them when you’re ready."} icon="document-text-outline" onPress={() => router.push("/sync")} />;
  return null;
}
