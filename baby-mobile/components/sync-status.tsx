import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { noticeTitle, waitingToSend, recoverySummary, heldUpgradeNotice } from "../lib/outbox";
import { Copy, Icon, PressTarget, Row, useColors } from "./ui";
/** The one quiet line, at its height: what a reserved slot holds while there's nothing to say. */
const lineHeight = 44;
/**
 * `reserve` keeps the quiet line's room while there's nothing to say, for a screen whose controls sit under it: the tap
 * that queues a change, and the sync that sends it, never move them.
 * `only` splits it in two for a screen whose quiet line goes under its controls: "alerts" is what needs her (sign-in,
 * a failed change, a notice, unfinished drafts), kept where she'll see it; "line" is the quiet line on its own.
 */
export function SyncStatus({ reserve = false, only }: { reserve?: boolean; only?: "alerts" | "line" }) {
  const b = useBaby(), c = useColors();
  const alert = only === "line" ? null : syncAlert(b, c.muted);
  if (alert) return alert;
  // An alert is up, said elsewhere on the page: the line has nothing to add.
  const said = only === "line" && !!syncAlert(b, c.muted);
  const waiting = waitingToSend(b.state), offline = !b.online || b.unreachable;
  // The same words, unseen and unread, so the slot is the line's height at every text size.
  if (only === "alerts" || said || (!offline && !waiting.length)) return reserve && only !== "alerts" ? <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none"
    style={{ minHeight: lineHeight, justifyContent: "center", opacity: 0 }}>
    <Copy kind="small" tone="muted" lines={1}>Saved on this phone · syncing</Copy>
  </View> : null;
  const message = offline ? waiting.length ? "Saved on this phone · offline" : "Offline · showing what’s on this phone"
    : b.syncing ? "Saved on this phone · syncing" : "Saved on this phone";
  return <PressTarget accessibilityRole="button" accessibilityLabel={`${message}. Review sync status`}
    onPress={() => router.push("/sync")} style={{ minHeight: lineHeight, justifyContent: "center" }}>
    <Copy kind="small" tone="muted" lines={1}>{message}</Copy>
  </PressTarget>;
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
