import { birthDraftHidden } from "../lib/family-access";
import { WaitingShares } from "@/components/waiting-shares";
import { WidgetTaps } from "@/components/widget-taps";
import { careTapCount } from "@/lib/care-widget";
import { useState } from "react";
import { Alert } from "react-native";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { ApiError } from "@/lib/api";
import { friendlyDate } from "@/lib/care-format";
import { messageFor, pendingChanges, type BabyRecord, type Mutation } from "@/lib/models";
import { diaperPhotosStopped, diaperWithoutPhotos, canSendHeldToFamily, measureLinkMessage, measuresWithoutVisit, shotLinkMessage, personalRecovery, keepVisitInPersonal, keepHeldDraft, latestHeldSave, sendHeldToFamily, heldDraftWarning, laterChangesNotice, queuedChain, retryMutation, StaleChildRead, staleChildReads, waitingForEarlier, waitingForImport, withoutOwnVisit } from "@/lib/outbox";
import { exportDeviceBackup } from "@/lib/files";
import { PrivateAttachment } from "@/components/private-attachment";
import { falseAlarmLine, savedDetails, waterLine } from "../lib/saved-details";
import { signInAgainNotice } from "../lib/auth-recovery";
import { offlineBanner } from "../lib/offline-account";
import { recordDay } from "@/lib/tracker";
import { startLocked } from "../lib/contractions";
import { trackerForKey } from "../lib/trackers";
import { Button, Card, Copy, Empty, Notice, Screen, Section, useToast } from "@/components/ui";
export function rebase(row: Mutation, saved: BabyRecord, personal?: string): Mutation {
  const revision = saved.revision;
  if (row.type !== "save" && row.type !== "delete") return row;
  if (row.type === "delete") return { ...retryMutation(row), record: { ...row.record, revision } };
  // A contraction the timer touched keeps the saved start, stops and end: a replayed start could move its end, and the
  // queued copy is what the editor reads next, so it must show the times locked too (startLocked).
  if (row.record.kind === "contraction" && startLocked(saved)) {
    const { session_actions, end_at, end_set } = saved.data, { end_set: _, ...data } = row.record.data;
    return { ...retryMutation(row), record: { ...row.record, revision, occurred_at: saved.occurred_at, data: { ...data, session_actions, end_at, ...(end_set ? { end_set } : {}) } } };
  }
  // Her own visit link stays while the saved row is in her personal space. Moved to the family, it goes.
  const family = !!saved.space_id && saved.space_id !== personal;
  return { ...retryMutation(row), record: { ...(family ? withoutOwnVisit(row.record) : row.record), revision } };
}
export default function Sync() {
  // "Everything is caught up" only when no widget tap waits either (null: the queue couldn't be checked).
  const b = useBaby(), [, setTapChange] = useState(0), widgetTaps = careTapCount(b.owner),
    toast = useToast(),
    [error, setError] = useState(""),
    [remote, setRemote] = useState<Record<string, BabyRecord>>({}),
    [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  }
  async function discard(m: Mutation) {
    if (b.syncing) throw Error("Wait for the current sync to finish before discarding a queued change.");
    // Once sent, the API may already have it, so this phone asks before forgetting it and showing the old copy again.
    const unread = Error("This change may already be saved. Reconnect to check it before discarding.");
    if (m.left_space) { await b.discardQueued(m.id); return; }
    if ((m.type === "feed_action" || m.type === "session_action") && m.sent) {
      const row = await b.api.record(m.record_id).catch((e) => {
        if (e instanceof ApiError && !e.local && e.status === 404) return null;
        throw unread;
      });
      await b.discardQueued(m.id, row);
    } else if ((m.type === "child_birth" || m.type === "child_tracking") && m.sent) {
      // A pull can take in a newer copy of the baby between this read and the Discard's write. What the other phone changed
      // in it is only in the API's copy, so a read that's older by then is read again (`StaleChildRead`), a few times.
      for (let read = 1; ; read++) {
        const fresh = await b.api.bootstrap().catch(() => { throw unread; });
        try {
          await b.discardQueued(m.id, undefined, fresh.children.find((child) => child.id === m.child_id));
          break;
        } catch (failure) {
          if (!(failure instanceof StaleChildRead) || read >= staleChildReads) throw failure;
        }
      }
    } else await b.discardQueued(m.id, remote[m.id]);
    // Other offline revisions may share these private original files. Explicit device cleanup clears them safely.
  }
  /** One durable write takes these together, so she's told how many before it happens. */
  const alsoGone = (m: Mutation) => laterChangesNotice(queuedChain(b.state.outbox, m).length - 1);
  async function retry(m: Mutation) {
    await b.commit((s) => ({
      ...s,
      outbox: s.outbox.map((row) => (row.id === m.id ? retryMutation(row) : row)),
    }));
    await b.sync();
  }
  return (
    <Screen
      title="Sync & recovery"
      subtitle="Review what’s waiting, recover a conflict, or keep a text backup."
      back
    >
      <WaitingShares />
      <WidgetTaps onChange={() => setTapChange((change) => change + 1)} />
      {!!error && <Notice error>{error}</Notice>}
      {!b.needsSignIn && !!b.error && b.error !== error && <Notice error>{b.error}</Notice>}
      <Notice>
        {b.needsSignIn
          ? signInAgainNotice
          : b.signInUnreachable
          ? offlineBanner
          : b.online && !b.unreachable
          ? "Changes sync independently. Failed changes wait for your review; later changes to the same entry wait too."
          : "You’re offline. Your entries and drafts are kept privately on this device."}
      </Notice>
      {b.needsSignIn ? <Button title="Sign in again" busy={busy} onPress={() => void run(b.signInAgain)} /> : <Button
        title={b.signInUnreachable ? "Waiting for sign-in" : b.syncing ? "Syncing…" : "Sync now"}
        disabled={b.signInUnreachable}
        icon="sync-outline"
        busy={b.syncing || busy}
        onPress={() => void run(b.sync)}
      />}
      {!!b.state.heldDrafts?.length && <Section title="Unfinished drafts · not sent">
        {b.state.heldDrafts.map((held) => {
          if (birthDraftHidden(b.state, held)) return <Notice key={held.id}>Sync again to check access to your Birth day draft.</Notice>;
          const latest = latestHeldSave(held),
          personal = personalRecovery(b.state, { id: held.id, type: "save", generation: held.draft.generation ?? 1,
            space_id: held.draft.space_id, record: held.draft, files: held.draft.files }) &&
            (held.followups ?? []).every((m) => personalRecovery(b.state, m));
          return <Card key={held.id}>
          <Copy kind="heading">{held.draft.title || "Untitled draft"}</Copy>
          <Copy selectable>{held.draft.body || "Your unfinished details and files are kept here."}</Copy>
          <Copy kind="small" tone="muted">{held.draft.files.length ? `${held.draft.files.length} local file(s). ` : ""}{held.uncertain ? "This may be unfinished. Nothing here will be sent without your choice." : "This draft won’t sync."}{personal && " Keeping it saves a personal copy, without the family baby or visit link."}</Copy>
          {!personal && !!held.draft.body && <Copy kind="small" tone="muted">Press and hold the text to copy it back into your entry.</Copy>}
          {personal && <Button secondary title="Keep this draft in my personal space" disabled={busy || b.syncing} onPress={() => Alert.alert("Keep this draft?", heldDraftWarning(held.followups?.length), [
            { text: "Cancel", style: "cancel" }, { text: "Keep this draft", onPress: () => void run(async () => {
              await b.commit((s) => keepHeldDraft(s, held.id, Crypto.randomUUID)); await b.sync();
            }) },
          ])} />}
          {latest && <>
            <Copy kind="label">Later saved version</Copy><Copy>{latest.record.body || latest.record.title}</Copy>
            {personal && <Button secondary title="Keep the later saved version privately" disabled={busy || b.syncing} onPress={() => Alert.alert("Keep the later version?", heldDraftWarning(held.followups?.length), [
              { text: "Cancel", style: "cancel" }, { text: "Keep later version", onPress: () => void run(async () => { await b.commit((s) => keepHeldDraft(s, held.id, Crypto.randomUUID, true)); await b.sync(); }) },
            ])} />}
          </>}
          {canSendHeldToFamily(b.state, held) && <Button title="Send to family" disabled={busy || b.syncing} onPress={() => Alert.alert("Send to family?", `This shares the draft shown above${held.followups?.length ? " and its later saved changes" : ""} with your family.`, [
            { text: "Keep reviewing", style: "cancel" }, { text: "Send to family", onPress: () => void run(async () => { await b.commit((s) => sendHeldToFamily(s, held.id)); await b.sync(); }) },
          ])} />}
          <Button variant="discard" icon="arrow-undo-outline" title="Discard this unfinished draft" disabled={busy || b.syncing} onPress={() => Alert.alert("Discard this draft?", heldDraftWarning(held.followups?.length), [
            { text: "Keep draft", style: "cancel" }, { text: "Discard draft", style: "destructive", onPress: () => void run(async () => {
              await b.discardHeld(held.id);
            }) },
          ])} />
        </Card>; })}
      </Section>}
      {b.state.outbox.length ? (
        <Section title={pendingChanges(b.state.outbox.length)}>
          {b.state.outbox.map((m) => (
            <Card key={m.id}>
              <Copy kind="heading">
                {m.type === "import"
                  ? "Source import"
                  : m.type === "feed_action"
                  ? "Feeding update"
                  : m.type === "session_action"
                  ? m.action.action === "set_end" ? "Contraction end" : "Timer update"
                  : m.type === "child_birth"
                  ? "Birth date"
                  : m.type === "child_tracking"
                  ? "Buttons & cards"
                  : m.type === "reminder_prefs"
                  ? "Reminder settings"
                  : m.type === "event_split"
                  ? m.event.title
                  : m.type === "delete"
                    ? "Delete: " + m.record.title
                    : m.record.title}
              </Copy>
              <Copy kind="small" tone="muted">
                {m.left_space
                  ? "Not sent"
                  : m.localOnly
                  ? "Kept on this phone · not syncing"
                  : m.conflict
                  ? "Needs a conflict review"
                  : m.error
                    ? "Needs your attention"
                    : (waitingForEarlier(b.state.outbox, m) || waitingForImport(b.state.imports, m))
                      ? "Waiting for an earlier change to this entry"
                      : "Safely queued on this device"}
              </Copy>
              {m.type === "import" ? (
                <Copy>{m.url || m.text || "Attached source files"}</Copy>
              ) : m.type === "feed_action" || m.type === "session_action" ? (
                <Copy>{`Saved at ${new Date(m.action.at).toLocaleTimeString()}.`}</Copy>
              ) : m.type === "child_birth" ? (
                <Copy>{m.birth_date ? `Born ${friendlyDate(m.birth_date)}.` : "Taking the birth date back."}</Copy>
              ) : m.type === "child_tracking" ? (
                <Copy>{`${Object.entries(m.tracking).filter(([id]) => trackerForKey(id)).map(([id, on]) => `${trackerForKey(id)!.label} ${on ? "on" : "off"}`).join(", ") || "A suggestion answered"}.`}</Copy>
              ) : m.type === "reminder_prefs" ? (
                <Copy>Your reminder settings, waiting to be saved.</Copy>
              ) : m.type === "event_split" ? (
                <Copy>{`Changes ${m.series.title} from ${friendlyDate(recordDay(m.from_start, m.series.data.timezone))} on. Discarding this keeps every date as it was.`}</Copy>
              ) : (
                <>
                  <Copy>{m.record.body || "Care details and attachments are saved with this change."}</Copy>
                  {/* Her choices for the water breaking, to set beside the saved version's before one replaces the other. */}
                  {!!m.record.data?.water && <Copy kind="small">{waterLine(m.record.data.water)}</Copy>}
                  {m.record.data?.false_alarm === true && <Copy kind="small">{falseAlarmLine}</Copy>}
                </>
              )}
              {m.error && <Notice error>{m.error}</Notice>}
              {m.type === "save" && diaperPhotosStopped(b.state, m) && <Button secondary title="Send without photos" disabled={b.syncing || busy}
                onPress={() => Alert.alert(m.record.kind === "spit_up" ? "Send this spit-up without photos?" : "Send this diaper without photos?", "The original time and details will still be sent. The photos will be removed from this queued entry.", [
                  { text: "Cancel", style: "cancel" },
                  { text: "Send without photos", onPress: () => void run(async () => {
                    // A previous create may have succeeded before its reply was lost. Keep the same ID even after a 404.
                    const saved = await b.api.record(m.record.id).catch(e => {
                      if (e instanceof ApiError && !e.local && e.status === 404) return null;
                      throw Error("Reconnect to check whether this entry was already saved.");
                    });
                    if (saved) throw Error("This entry is already saved. Check the saved entry before discarding this change.");
                    await b.commit(s => diaperWithoutPhotos(s, m));
                    await b.sync();
                  }) },
                ])} />}
              {m.type === "save" && !m.gone && (m.error === measureLinkMessage && m.record.kind === "growth" || m.error === shotLinkMessage && m.record.kind === "custom") && <Button secondary title="Keep without the visit link" disabled={b.syncing || busy} onPress={() => void run(async () => {
                await b.commit((s) => { const held = s.outbox.find((row) => row.id === m.id); return held ? measuresWithoutVisit(s, held) : s; });
                toast(m.record.kind === "custom" ? "Kept in Well visits & shots, without the visit link." : "Kept in Growth, without the visit link.");
                await b.sync();
              })} />}
              {m.type === "save" && !m.gone && !!m.error && (m.record.kind === "journal" || m.record.kind === "question" && !!m.record.data.event_id) && personalRecovery(b.state, m) && <>
                <Notice>This keeps one private Journal entry without unavailable baby or visit links. Stopped changes to this entry are combined.</Notice>
                <Button secondary title="Save privately in Journal" disabled={b.syncing || busy} onPress={() => void run(async () => {
                  let kept = false;
                  await b.commit((s) => { const held = s.outbox.find((row) => row.id === m.id), next = held ? keepVisitInPersonal(s, held, Crypto.randomUUID) : s; kept = next !== s; return next; });
                  if (kept) toast("Kept privately in Journal. Not attached to the shared visit.");
                  else setError("Nothing was copied: this change is no longer available. You can still discard this change.");
                  await b.sync();
                })} />
              </>}
              {!m.left_space && m.conflict && (m.type === "save" || m.type === "delete") && (
                <>
                  <Button
                    secondary
                    title="Load saved version to compare"
                    busy={busy}
                    onPress={() =>
                      void run(async () => {
                        const saved = await b.api.record(m.record.id);
                        setRemote((prior) => ({ ...prior, [m.id]: saved }));
                      })
                    }
                  />
                  {remote[m.id] && (
                    <Card tone="soft">
                      <Copy kind="label" tone="muted">
                        Current saved version
                      </Copy>
                      <Copy kind="heading">{remote[m.id].title}</Copy>
                      <Copy>{remote[m.id].body || "No written notes."}</Copy>
                      {savedDetails(remote[m.id].data as Record<string, unknown>).map((line) => <Copy key={line} kind="small">{line}</Copy>)}
                      {(remote[m.id].data?.attachment_ids ?? []).map((id) => <PrivateAttachment key={id} id={id} />)}
                      <Copy kind="small" tone="muted">
                        Updated {new Date(remote[m.id].updated_at).toLocaleString()}
                      </Copy>
                      <Button
                        secondary
                        title={m.type === "delete" ? "Delete this reviewed version" : "Save my version after review"}
                        onPress={() =>
                          Alert.alert(
                            m.type === "delete"
                              ? "Delete the reviewed server version?"
                              : "Replace the reviewed server version?",
                            "Your local change will be applied to the version shown here. If it changes again, another review is required.",
                            [
                              { text: "Keep reviewing", style: "cancel" },
                              {
                                text: m.type === "delete" ? "Delete version" : "Save my version",
                                style: m.type === "delete" ? "destructive" : "default",
                                onPress: () =>
                                  void run(async () => {
                                    await b.commit((s) => ({
                                      ...s,
                                      outbox: s.outbox.map((row) =>
                                        row.id === m.id ? rebase(row, remote[m.id], s.bootstrap?.personal_space_id) : row
                                      ),
                                    }));
                                    await b.sync();
                                  }),
                              },
                            ]
                          )
                        }
                      />
                      <Button
                        variant="ghost"
                        disabled={b.syncing || busy}
                        title="Keep the server version"
                        onPress={() =>
                          Alert.alert(
                            "Discard this local change?",
                            `The reviewed server version will be kept. This removes the local change shown above. ${alsoGone(m)}`.trim(),
                            [
                              { text: "Cancel", style: "cancel" },
                              {
                                text: "Discard local change",
                                style: "destructive",
                                onPress: () => void run(() => discard(m)),
                              },
                            ]
                          )
                        }
                      />
                    </Card>
                  )}
                </>
              )}
              {personalRecovery(b.state, m) && m.conflict && m.type === "save" && !m.gone && (
                <Button
                  secondary
                  title="Keep my version as a new entry"
                  onPress={() =>
                    void run(async () => {
                      await b.commit((s) => ({
                        ...s,
                        outbox: s.outbox.map((row) =>
                          row.id === m.id && row.type === "save" && personalRecovery(s, row)
                            ? {
                                ...retryMutation(row),
                                record: {
                                  ...row.record,
                                  id: Crypto.randomUUID(),
                                  revision: undefined,
                                  data: {
                                    ...row.record.data,
                                    ...(row.record.kind === "routine" ? { enabled: false } : {}),
                                  },
                                },
                                error: undefined,
                                conflict: false,
                              }
                            : row
                        ),
                      }));
                      await b.sync();
                    })
                  }
                />
              )}
              {personalRecovery(b.state, m) && !m.localOnly && (m.error || m.conflict) && !(m.type === "save" && m.gone) && (
                <Button secondary title="Keep on this phone" disabled={b.syncing || busy}
                  onPress={() => void run(async () => {
                    await b.commit(s => ({ ...s, outbox: s.outbox.map(row => row.id === m.id && personalRecovery(s, row) && !(row.type === "save" && row.gone) ? { ...row, localOnly: true } : row) }));
                  })} />
              )}
              {!m.left_space && !m.conflict && !(m.type === "save" && m.gone) && (m.error || m.localOnly) && (
                <Button secondary title="Retry" busy={busy} onPress={() => void run(() => retry(m))} />
              )}
              <Button
                variant="discard"
                icon="arrow-undo-outline"
                disabled={b.syncing || busy}
                title="Discard this queued change"
                onPress={() =>
                  Alert.alert(
                    "Discard this change?",
                    `${alsoGone(m) || "This removes this unsynced change."} You can export a text backup first.`,
                    [
                      { text: "Keep change", style: "cancel" },
                      { text: "Discard change", style: "destructive", onPress: () => void run(() => discard(m)) },
                    ]
                  )
                }
              />
            </Card>
          ))}
        </Section>
      ) : !b.state.heldDrafts?.length && widgetTaps === 0 ? (
        <Empty
          icon="cloud-done-outline"
          title="Everything is caught up."
          body="There are no pending changes on this device. Your unfinished drafts stay here until you save or discard them."
        />
      ) : null}
      <Button
        secondary
        title="Export a private device text backup"
        icon="download-outline"
        busy={busy}
        onPress={() =>
          void run(async () => {
            await exportDeviceBackup(b.latest, b.owner);
            toast("Device text backup shared.");
          })
        }
      />
    </Screen>
  );
}
