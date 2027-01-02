import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { kindName, messageFor, type AskChange, type BabyRecord, type Bootstrap } from "@/lib/models";
import { callFor, changeStatus, editorDraft, editSlot, fellThrough, holds, keptAsCopy, leftInEditor, knownGone, removeAskChange, saveAskChanges, secondDoses, standsAsAdded, startsFeed, stuckChange, undoAskChanges, undoFor, undoableChanges, waitingChange, whoSees, type ChangeStatus } from "../lib/ask-changes";
import { friendlyDate, friendlyTime } from "../lib/care-format";
import { useOpenHelp } from "./over-page";
import { spitUpAlert } from "../lib/spit-up-alert";
import { heldUntil, pendingRecords } from "../lib/outbox";
import { holdLonger } from "../lib/quick-care";
import { goesToRecentlyDeleted } from "../lib/recently-deleted";
import { askToNotify } from "../lib/reminder-permission";
import { undoGrace, undoShown, undoWindow } from "../lib/running-feed";
import { babyLabel } from "../lib/spaces";
import { recordDay } from "../lib/tracker";
import { anotherDose } from "./another-dose";
import { StoolLine } from "./doctor-line";
import { FeverCall } from "./fever-call";
import { recordIcon } from "./record-row";
import { Button, Card, Copy, Icon, Notice, PressTarget, useColors, useToast } from "./ui";

const verb = { add: "Add", edit: "Change", delete: "Delete", tap: "Change" } as const, tapTitle = { switch: "Switch sides", pause: "Pause feed", resume: "Resume feed", finish: "End feed" } as const;
/** "Add feeding", "Change event": what a change does, for the row's heading and VoiceOver. */
export function changeTitle(change: AskChange) {
  if (change.tap && change.tap.action in tapTitle) return tapTitle[change.tap.action];
  if (startsFeed(change)) return "Start feed";
  const name = kindName[change.kind];
  return `${verb[change.action] ?? "Change"} ${name ? name.toLowerCase() : "entry"}`;
}
/** An entry kept by its day, with no time of its own to say. */
const dayOnly = (row: BabyRecord) => !!row.data.all_day || row.kind === "milestone" || (row.kind === "custom" && row.data.label === "Shot");
/** Which entry a change is to, by what she knows it as: its own title, whose it is, and when it was unless a line below says. */
export function which(change: AskChange, bootstrap: Bootstrap | undefined, row?: BabyRecord) {
  const at = change.was?.occurred_at ?? change.occurred_at, zone = bootstrap?.profile.timezone;
  const title = change.was?.title ?? change.title, child = (bootstrap?.children.length ?? 0) > 1 && bootstrap!.children.find((one) => one.id === (change.was && "child_id" in change.was ? change.was.child_id : change.child_id));
  return [title !== kindName[change.kind] && title, child && babyLabel(child, bootstrap), change.kind !== "routine" && !change.lines.some((line) => line.label === "When") &&
    (row && dayOnly(row) ? friendlyDate(recordDay(at, row.data.timezone ?? zone)) : friendlyTime(at, undefined, zone))].filter(Boolean).join(" · ");
}
/** What she saved from Edit is hers, not just what this card had. */
const fromEdit = "Saved from Edit";
const done = { add: "Saved", edit: "Saved", delete: "Deleted", tap: "Saved" } as const;
export function statusWords(change: AskChange, status: ChangeStatus, row?: BabyRecord, isGone = true) {
  if (status === "saved") {
    const still = (!row && !isGone) || change.action === "delete" || (row && (change.action === "edit" ? holds(row, change.now!) : change.action === "tap" || startsFeed(change) || standsAsAdded(row, change)));
    return still ? done[change.action] : !row ? "Not there now" : change.action === "edit" && holds(row, change.was!) ? "Back to how it was" : "Saved, with changes";
  }
  return status === "undone" ? "Undone" : status === "removed" ? "Not saved" : status === "changed" ? "This entry changed since. Ask again to use what it says now."
    : status === "unknown" ? "This version of the app can’t save this one. Update Håfa Baby, or add it yourself." : "";
}
export function saveWords(open: readonly AskChange[], others = false) {
  const deletes = open.filter((change) => change.action === "delete").length, saves = open.length - deletes;
  if (others && !deletes) return saves > 1 ? `Save the other ${saves}` : "Save the other one";
  if (open.length === 1 && (open[0].tap || startsFeed(open[0]))) return changeTitle(open[0]);
  return open.length === 1 ? (deletes ? "Delete" : open[0].action === "edit" ? "Save change" : "Save") : !saves ? `Delete ${deletes} entries` : deletes ? `Save ${saves} and delete ${deletes}` : `Save all ${saves}`;
}

/** One line of what changes: a new value alone, an old one struck through before the new, or a delete's as it stands. */
function Line({ line, change }: { line: AskChange["lines"][number]; change: AskChange }) {
  const { fontScale } = useWindowDimensions(), c = useColors(), stacked = fontScale >= 1.5,
    was = line.before ?? "Nothing", now = line.after ?? "Nothing",
    changes = change.action === "edit" || change.action === "tap",
    said = changes ? `${line.label}, from ${was} to ${now}` : `${line.label}, ${change.action === "delete" ? was : now}`;
  return <View accessible accessibilityLabel={said} style={{ flexDirection: stacked ? "column" : "row", gap: stacked ? 0 : 10 }}>
    <View style={stacked ? undefined : { width: 104 }}><Copy kind="small" tone="muted">{line.label}</Copy></View>
    <View style={stacked ? undefined : { flex: 1 }}>
      {changes ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
        <Copy kind="small" tone="muted" numeric>{was}</Copy>
        <Icon name="arrow-forward" size={14} color={c.muted} />
        <Copy kind="label" numeric>{now}</Copy>
      </View> : <Copy kind="small" numeric>{change.action === "delete" ? was : now}</Copy>}
    </View>
  </View>;
}

/**
 * What Ask prepared, under its answer. Nothing is saved until she taps Save, and every value it would write is on the
 * card. She can take one off, edit a new one first, and undo what she saved. `active` is false once a newer answer has
 * a card of its own, so an old one can't be saved by mistake.
 */
export function AskChanges({ changes, active }: { changes: readonly AskChange[]; active: boolean }) {
  const b = useBaby(), toast = useToast(), openHelp = useOpenHelp(), c = useColors(), rows = pendingRecords(b.state), now = Date.now(),
    [busy, setBusy] = useState(false), [error, setError] = useState(""), working = useRef(false), [, redraw] = useState(0),
    status = new Map(changes.map((change) => [change.id, changeStatus(b.state, change, rows)])),
    waiting = changes.filter((change) => status.get(change.id) === "open"),
    // One she changed with Edit and left is saved there, not here over her words.
    // Its card was prepared as one, so the rest isn't saved without it unless she takes it off.
    blocked = changes.filter((change) => ["changed", "unknown"].includes(status.get(change.id)!)),
    left = waiting.filter((change) => leftInEditor(b.state, change, b.owner, rows)), open = waiting.filter((change) => !left.includes(change)),
    saved = changes.filter((change) => b.state.askChanges?.[change.id]?.state === "saved"),
    stuck = saved.filter((change) => stuckChange(b.state, change)),
    // A delete's time to undo is short. What she saved with it can still be put back after.
    undoable = saved.filter((change) => undoableChanges(b.state, [change], now + undoGrace, rows)),
    lately = saved.filter((change) => now - Date.parse(b.state.askChanges![change.id].at) < undoFor),
    { fever, stool } = callFor(b.state, lately),
    // A held delete goes when its Undo does, so the button leaves with it.
    held = saved.flatMap((change) => { const m = b.state.outbox.find((one) => one.id === change.id); return m?.type === "delete" || m?.type === "feed_action" ? [heldUntil(m, now)] : []; }).filter(Boolean),
    until = held.length ? Math.min(...held) : 0;
  useEffect(() => {
    if (!until) return;
    const timer = setTimeout(() => redraw((n) => n + 1), Math.max(0, until - undoGrace - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [until]);
  // Still the card to answer: not one a newer answer has replaced, or whose chat has closed.
  const answering = useRef(active);
  useEffect(() => { answering.current = active; return () => { answering.current = false; }; }, [active]);
  // One write at a time, so a second tap can't save while the first is still being written.
  async function once(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setError("");
    try { await action(); } catch (failure) { setError(messageFor(failure)); }
    finally { working.current = false; setBusy(false); }
  }
  const save = () => once(async () => {
    // A dose from Ask asks as one from Today or Add does, before anything in the card is saved. One the other phone logs
    // while she's being asked is asked about too, and a card that's no longer the one to answer saves nothing.
    const shown = b.latest?.() ?? b.state, agreed = new Set<string>();
    for (;;) {
      const doses = secondDoses(b.latest?.() ?? b.state, open, b.owner).filter((dose) => !agreed.has(dose.key));
      if (!doses.length) break;
      if (!(await anotherDose(doses, b.state.bootstrap?.profile.timezone)) || !answering.current) return;
      doses.forEach((dose) => agreed.add(dose.key));
    }
    const reader = await AccessibilityInfo.isScreenReaderEnabled().catch(() => false), waits = open.filter((change) => change.action === "delete" || change.action === "tap").map((change) => change.id);
    await saveAskChanges(b, open, undoWindow(reader), undefined, shown);
    // As every delete and timer tap here: Undo's time starts once it's written, and what it takes back waits a moment past it.
    if (waits.length) await holdLonger(b, waits, Date.now() + undoShown(reader) + undoGrace).catch(() => undefined);
    toast(open.every((change) => change.action === "delete") ? "Deleted." : "Saved.");
    const after = b.latest?.() ?? b.state, spitUp = callFor(after, open).spitUp;
    if (spitUp) spitUpAlert({ call: spitUp.call, childId: spitUp.child, bootstrap: after.bootstrap, openHelp, failed: toast });
    const reminds = open.find((change) => { const data = (change.now ?? change.entry)?.data; return change.kind === "routine" ? data?.enabled : change.kind === "event" && data?.reminder_minutes?.length; });
    if (reminds && (await askToNotify("event").catch(() => "granted" as const)) !== "granted") toast("Saved. To be reminded, turn on notifications for Håfa Baby in your phone’s Settings.");
  });
  const undo = () => once(async () => { await undoAskChanges(b, undoable); toast("Undone."); });
  const edit = (change: AskChange) => once(async () => {
    const key = editSlot(change), draft = b.state.drafts[key] ?? editorDraft(b.state, change, b.owner);
    if (!draft) throw Error("You can’t add that from this phone any more.");
    await b.saveDraft(key, draft);
    router.push({ pathname: "/edit", params: { draft: key, kind: change.kind } });
  });
  const offered = active && waiting.length > 0,
    fell = (change: AskChange) => fellThrough(b.state, change, rows.find((one) => one.id === change.record_id)),
    did = changes.filter((change) => status.get(change.id) === "saved" && !fell(change)), gone = did.filter((change) => change.action === "delete" && !stuck.includes(change)),
    heading = offered ? "Check this before you save it" : stuck.length ? "This needs a look" : did.length ? (did.every((change) => change.action === "delete") ? "Deleted" : "Saved") : changes.some((change) => status.get(change.id) === "undone") ? "Undone" : "Not saved";
  return <Card tone="soft" style={{ gap: 14 }}>
    <Copy kind="heading">{heading}</Copy>
    {changes.map((change, index) => {
      const at = status.get(change.id)!, row = rows.find((one) => one.id === change.record_id), editable = offered && at === "open", who = editable ? whoSees(b.state, change, b.owner, rows) : null,
        away = !row && !knownGone(b.state, change), didnt = stuck.includes(change), words = didnt ? "This hasn’t gone through. It’s kept on this phone." : at === "open" ? (active ? "" : "Not saved") : fell(change) ? (change.action !== "delete" ? "Not saved" : row ? "Not deleted: this entry is still here." : "Not deleted")
          : keptAsCopy(b.state, change) ? "Saved as a private entry of its own instead."
          : b.state.askChanges?.[change.id]?.mutation && (row || away) ? fromEdit : statusWords(change, at, row, !away), title = changeTitle(change),
        fine = words === done[change.action] || words === fromEdit, waits = fine && !!waitingChange(b.state, change),
        named = change.action === "edit" || change.action === "tap" ? which(change, b.state.bootstrap, row) : "";
      return <View key={change.id} style={{ gap: 8, ...(index ? { paddingTop: 14, borderTopWidth: 1, borderColor: c.border } : {}) }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Icon name={recordIcon({ kind: change.kind, data: { ...row?.data, ...(change.now ?? change.entry)?.data } })} size={20} color={change.action === "delete" ? c.error : c.accentText} />
          <View style={{ flex: 1 }}><Copy kind="label" tone={change.action === "delete" ? "error" : undefined}>{title}</Copy></View>
          {editable && change.action === "add" && !startsFeed(change) && <PressTarget accessibilityRole="button" accessibilityLabel={`Edit before saving: ${title}`} disabled={busy}
            onPress={() => void edit(change)} style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", marginVertical: -8 }}>
            <Copy kind="label" tone="accent">Edit</Copy>
          </PressTarget>}
          {(editable || (offered && blocked.includes(change))) && <PressTarget accessibilityRole="button" accessibilityLabel={`Don’t ${title.toLowerCase()}`} accessibilityHint="Takes this one off the card" disabled={busy}
            onPress={() => void once(() => removeAskChange(b, change))} hitSlop={6} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", margin: -8 }}>
            <Icon name="close" size={20} color={c.muted} />
          </PressTarget>}
        </View>
        {!!named && <Copy kind="small" tone="muted">{named}</Copy>}
        <View style={{ gap: 6 }}>
          {change.lines.map((line) => <Line key={line.label} line={line} change={change} />)}
          {!!who?.seen && <Line line={{ label: "Seen by", before: null, after: who.seen }} change={change} />}
        </View>
        {who?.unassigned && <Copy kind="small">{who.seen === "Family" ? "This goes to your family, and that baby is only yours, so it’s saved without a baby on it." : "Only you will see this, so it’s saved without a baby on it."}</Copy>}
        {who?.offVisit && <Copy kind="small">It can’t be kept on that visit, so it’s saved on its own.</Copy>}
        {editable && left.includes(change) && <Copy kind="small" tone="error">You changed this one in Edit and haven’t saved it. Tap Edit to finish.</Copy>}
        {editable && !!change.similar && <Notice>{`Possible repeat: ${change.similar}.`}</Notice>}
        {editable && change.every_date && <Notice error>This takes every date of this repeating event.</Notice>}
        {!!words && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {fine && <Icon name="checkmark-circle" size={18} color={c.accentText} />}
          <View style={{ flex: 1 }}><Copy kind="small" tone={at === "changed" || didnt || fell(change) ? "error" : "muted"}>{waits ? `${words} on this phone${!b.online || b.unreachable ? " · offline" : b.syncing ? " · syncing" : ""}` : words}</Copy></View>
          {didnt ? <Button variant="ghost" title="Review" accessibilityLabel={`Review what stopped this ${kindName[change.kind]?.toLowerCase()}`} onPress={() => router.push("/sync")} />
            : at === "saved" && change.action !== "delete" && (!!row || away) && !keptAsCopy(b.state, change) && <Button variant="ghost" title="Open" accessibilityLabel={`Open this ${kindName[change.kind]?.toLowerCase()}`}
              onPress={() => router.push({ pathname: "/record/[id]", params: { id: change.record_id } })} />}
        </View>}
      </View>;
    })}
    {!!fever && <FeverCall childId={fever} />}
    {stool.map(({ child, line }) => <StoolLine key={`${child}:${line}`} line={line} childId={child} />)}
    {!!error && <Notice error>{error}</Notice>}
    {offered && !!blocked.length && <Notice error>{`${blocked.length > 1 ? "Some of these" : "One of these"} can’t be saved as it was. Take it off with ✕ to save the rest, or ask again.`}</Notice>}
    {offered && !!open.length && !blocked.length && <>
      <Button title={saveWords(open, !!left.length)} busy={busy} onPress={() => void save()} />
      <Copy kind="small" tone="muted" align="center">Nothing is saved until you tap this.</Copy>
    </>}
    {!!undoable.length && <Button variant="discard" title={undoable.length < saved.length ? undoable.length > 1 ? `Undo the other ${undoable.length}` : "Undo the other change" : undoable.length > 1 ? `Undo all ${undoable.length}` : "Undo"} busy={busy} onPress={() => void undo()} />}
    {!!gone.length && !gone.some((change) => undoable.includes(change)) && goesToRecentlyDeleted(b.state.bootstrap, gone.map((change) => change.kind)) && <Copy kind="small" tone="muted">Deleted entries stay in Recently Deleted for a while.</Copy>}
  </Card>;
}
