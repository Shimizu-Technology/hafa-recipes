import { nativeWatchBridge } from "@/lib/watch-native";
import { watchAccountKey } from "@/lib/watch-sync";
import { useEffect, useRef, useState } from "react";
import { useAccount } from "@/lib/use-account";
import { forgetSignedIn } from "@/lib/signed-in-store";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Card, Choice, Copy, Notice, Screen } from "@/components/ui";
import { useTraining } from "@/lib/context";
import { useReminders } from "@/components/reminders-provider";
import { collectSnapshotExport } from "@/lib/account";
import { savePrivateExport } from "@/lib/export-file";
import { logoutBinding, clearLogoutQueries } from "@/lib/logout-recovery";
import { logoutRecovery } from "@/lib/logout-recovery-native";
import { configuration } from "@/lib/config";
import { useExportJob } from "@/lib/use-export-job";
import { exportJobDescription, terminalExport } from "@/lib/export-jobs";
import { exportSaveMessage, interruptedSaveMessage, legacySaveRecovery, requireSameExportManifest } from "@/lib/export-save";
export default function AccountData() {
  const { api, owner, enrollment, storage, eraseLocalData, invalidateAccount, isCurrentAccount } = useTraining();
  const generation = enrollment?.generation ?? 0;
  const currentEnrollment = useRef(enrollment);
  currentEnrollment.current = enrollment;
  const { userId, sessionId } = useAccount();
  const exports = useExportJob(logoutBinding(configuration.clerkEnvironment, configuration.clerkKey, userId ?? ""));
  const exportView = exports.view;
  const cache = useQueryClient();
  const reminders = useReminders();
  const [mode, setMode] = useState<"none" | "workouts" | "account">("none");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const exportBusy = busy || exportView.busy;
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pendingCleanup, setPendingCleanup] = useState<number | null>(null);
  const lock = useRef(false);
  const mounted = useRef(true);
  const legacySave = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      mounted.current = false;
      legacySave.current?.abort();
    },
    []
  );
  useEffect(() => () => { legacySave.current?.abort(); }, [owner, generation, storage]);
  useEffect(() => {
    let current = true;
    void legacySaveRecovery(storage, owner, generation).pending().then((pending) => {
      if (current && pending) setMessage(interruptedSaveMessage);
    }).catch(() => { if (current) setError("The previous save could not be checked. Try local data cleanup before saving again."); });
    return () => { current = false; };
  }, [owner, generation, storage]);
  async function exportData() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    let snapshotId: string | null = null;
    let cleanupWarning = "";
    const operation = new AbortController();
    legacySave.current = operation;
    try {
      const guard = () => {
        if (
          !mounted.current ||
          operation.signal.aborted ||
          !isCurrentAccount() ||
          !storage.isCurrent() ||
          !currentEnrollment.current?.enrolled ||
          currentEnrollment.current.generation !== generation
        )
          throw Error("Export was cancelled because training enrollment changed.");
      };
      guard();
      const manifest = await api.createExportSnapshot(generation);
      snapshotId = manifest.id;
      guard();
      const data = await collectSnapshotExport(
        manifest,
        (page) => api.exportSnapshotPage(manifest.id, page, generation),
        guard
      );
      const recovery = legacySaveRecovery(storage, owner, generation);
      await recovery.begin(); guard();
      const result = await savePrivateExport(data, owner, guard, {
        signal: operation.signal,
        async revalidate() {
          guard();
          const fresh = await api.exportSnapshotManifest(manifest.id, generation, operation.signal);
          guard(); requireSameExportManifest(manifest, fresh);
        },
      });
      guard(); await recovery.finish(); guard(); setMessage(exportSaveMessage(result));
    } catch (e) {
      if (mounted.current && isCurrentAccount() && storage.isCurrent()) setError((e as Error).message);
    } finally {
      if (snapshotId) {
        try {
          await api.deleteExportSnapshot(snapshotId, generation);
        } catch {
          cleanupWarning =
            "The private server snapshot cleanup was not acknowledged. It expires automatically within10minutes.";
        }
      }
      if (cleanupWarning && mounted.current && isCurrentAccount() && storage.isCurrent()) setMessage((current) => `${current} ${cleanupWarning}`);
      lock.current = false;
      if (legacySave.current === operation) legacySave.current = null;
      if (mounted.current && isCurrentAccount() && storage.isCurrent()) setBusy(false);
    }
  }
  async function finishCleanup(retiredGeneration: number) {
    const failures: string[] = [];
    try {
      await (await nativeWatchBridge())?.purgeResults(owner, watchAccountKey(owner, retiredGeneration));
    } catch {
      failures.push("Watch results still need cleanup.");
    }
    try {
      await reminders.controller?.cleanupOwned();
    } catch {
      failures.push("Device reminders still need cleanup.");
    }
    try {
      await eraseLocalData();
    } catch {
      failures.push("Private drafts or temporary files still need cleanup.");
    }
    if (failures.length)
      throw Error(
        `Server data was already erased. ${failures.join(" ")} Retry device cleanup; do not repeat account deletion.`
      );
    setPendingCleanup(null);
    setMessage(
      "Workouts data was removed. You keep your Håfa login and your Recipes and Baby data. Old queued training is retired."
    );
    setMode("none");
    setConfirmed(false);
  }
  async function remove() {
    if (lock.current || exportView.busy || (!pendingCleanup && (!confirmed || mode === "none"))) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (pendingCleanup) {
        await finishCleanup(pendingCleanup);
        return;
      }
      await eraseLocalData();
      setMessage(
        "Private drafts and reminders were removed from this device. Requesting the chosen server deletion now…"
      );
      if (mode === "workouts") {
        const tombstone = await api.removeWorkoutsData(generation);
        cache.removeQueries({ predicate: (q) => q.queryKey[0] === owner && q.queryKey[1] !== "enrollment" });
        cache.setQueryData([owner, "enrollment"], tombstone);
        setPendingCleanup(generation);
        await finishCleanup(generation);
      } else {
        if (!userId || !sessionId) throw Error("Verify your current sign-in before deleting the account.");
        const acknowledgement = { version: 1 as const, owner, subject: userId, sessionId,
          binding: logoutBinding(configuration.clerkEnvironment, configuration.clerkKey, userId) };
        // As at every sign-out, the saved account goes first: a deleted account never opens offline.
        await forgetSignedIn();
        const result = await api.deleteHafaAccount();
        await logoutRecovery.acknowledge(acknowledgement, (record) => clearLogoutQueries(cache, record));
        invalidateAccount();
        if (mounted.current) setMessage(`${result.message}. Finishing device cleanup and sign-out…`);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Screen
      back
      title="Account and data"
      subtitle="One Håfa account works across Håfa apps. Choose what to remove carefully."
    >
      <Card>
        <Copy kind="heading">Export saved Workouts records</Copy>
        <Copy>
          This JSON includes server-saved library, plans, completed training, profile, permissions and available health
          projections. Device-only drafts and original records in Apple Health or Health Connect are separate. One
          captured private snapshot keeps all pages consistent. Privacy removal or permission revocation cancels the
          snapshot; start a fresh export if that happens.
        </Copy>
        {!enrollment?.enrolled ? <Notice>Set up your Workouts account before exporting saved server records.</Notice> : exports.useJobs ? <>
          {exportView.job && <Notice>{exportJobDescription(exportView.job, exportView.command?.cancel_requested)}</Notice>}
          {exportView.phase === "uncertain" && <Notice>
            This device retained the original export request. Check it or retry that same request; preparation may already have started.
          </Notice>}
          {exportView.command?.cancel_requested && !exportView.command.job_id && <Notice>
            Cancellation has no acknowledged server handle yet. Resolving the original request may briefly admit that same request before immediately cancelling it. It never creates a fresh request.
          </Notice>}
          {exportView.phase === "downloading" && <Notice>
            Downloading private pages: {exportView.pages} of {exportView.job?.manifest?.page_count ?? 0}. Only a complete file can be opened.
          </Notice>}
          {exportView.phase === "saving" && <Notice>Opening your device’s save options. Temporary records will be cleaned afterward.</Notice>}
          {!exportView.command && <Button title="Prepare private Workouts export" secondary
            disabled={!exports.enabled || exportBusy || exportView.phase === "loading"}
            busy={exportView.busy} onPress={() => { void exports.controller?.start(); }} />}
          {exportView.job?.status === "ready" && !exportView.command?.cancel_requested && !exportView.invalidated &&
            <Button title={exportView.error ? "Retry download and save" : "Save complete private export"}
              disabled={!exports.enabled || busy} busy={exportView.busy} onPress={() => { void exports.controller?.save(); }} />}
          {exportView.command && <Button title="Check this export" secondary
            disabled={!exports.enabled || exportBusy} onPress={exports.check} />}
          {exportView.command && !exportView.command.job_id &&
            <Button title={exportView.command.cancel_requested ? "Resolve original request and cancel" : "Retry original preparation request"} secondary disabled={!exports.enabled || exportBusy}
              onPress={() => { void exports.controller?.retryAdmission(); }} />}
          {exportView.command && (!exportView.job || !terminalExport(exportView.job) || exportView.job.cleanup_pending) &&
            <Button title={exportView.command.cancel_requested || exportView.job?.cleanup_pending ? "Retry cancellation and cleanup" : "Cancel and discard this export"}
              secondary disabled={!exports.enabled || exportBusy} onPress={() => { void exports.controller?.cancel(); }} />}
          {exportView.job && terminalExport(exportView.job) && !exportView.job.cleanup_pending &&
            <Button title="Start a fresh private export" secondary disabled={!exports.enabled || exportBusy}
              onPress={() => { void exports.controller?.start(); }} />}
          {exports.pollStopped && <Notice>Automatic checking paused after a bounded check period. Check this same export deliberately when you return.</Notice>}
          {exports.pollStopped && exportView.phase === "loading" && <Button title="Check original export recovery" secondary
            disabled={!exports.enabled || exportBusy} onPress={() => { void exports.controller?.restore(); }} />}
          {!!exportView.message && <Notice>{exportView.message}</Notice>}
          {!!exportView.error && <Notice error>{exportView.error}</Notice>}
        </> : exports.knownLegacy ? <Button
          title="Export private Workouts JSON"
          secondary
          disabled={!enrollment?.enrolled}
          busy={busy}
          onPress={() => {
            void exportData();
          }}
        /> : <>
          {!!exportView.error && <Notice error>{exportView.error}</Notice>}
          <Notice>{exports.pollStopped && exportView.phase === "loading" ? "Original export recovery is paused. Check that same request before preparing anything else." : exports.capability.isError ? "Export availability could not be checked. No new export was started." : exportView.error ? "The original export recovery handle needs review before a new export can be started." : "Checking export availability…"}</Notice>
          {exports.capability.isError && <Button title="Retry export availability" secondary disabled={!exports.enabled || busy}
            onPress={() => { void exports.capability.refetch(); }} />}
          {!!exportView.error && <Button title="Retry export recovery" secondary disabled={!exports.enabled || exportBusy}
            onPress={() => { void exports.controller?.restore(); }} />}
          {exports.pollStopped && exportView.phase === "loading" && <>
            <Button title="Check original export recovery" secondary disabled={!exports.enabled || exportBusy}
              onPress={() => { void exports.controller?.restore(); }} />
          </>}
        </>}
      </Card>
      <Card>
        <Copy kind="heading">Remove only Workouts data</Copy>
        <Copy>
          Erases local private drafts, pending commands and reminders first, then requests deletion of saved training.
          If the connection fails, device drafts remain erased and you can retry saved-data deletion. You keep your Håfa login
          and your Recipes and Baby data. Public Workouts sharing links stop working. Existing copies saved by other
          people stay theirs. Content-free import allowance records remain for up to 48 hours to enforce fair import limits;
          they contain no source text, images or workout content.
        </Copy>
        <Button
          title="Review Workouts-only removal"
          secondary
          disabled={!enrollment?.enrolled || exportBusy || !!pendingCleanup}
          onPress={() => {
            setMode("workouts");
            setConfirmed(false);
          }}
        />
      </Card>
      <Card>
        <Copy kind="heading">Delete the whole Håfa account</Copy>
        <Copy>
          Deletes your account and everything saved with it in every Håfa app, including Håfa Recipes and Håfa Baby,
          then signs you out. Sign-in records and uploaded files may take a little longer to clear. Copies you already
          shared with other people stay with them.
        </Copy>
        <Button
          title="Review whole-account deletion"
          secondary
          disabled={exportBusy || !!pendingCleanup}
          onPress={() => {
            setMode("account");
            setConfirmed(false);
          }}
        />
      </Card>
      <Notice>
        Removing app data does not erase workout records already written to Apple Health or Health Connect. Manage those
        records in your device's Health app.
      </Notice>
      {pendingCleanup && (
        <Button
          title="Retry device cleanup"
          busy={busy}
          onPress={() => {
            void remove();
          }}
        />
      )}
      {mode !== "none" && !pendingCleanup && (
        <Card>
          <Copy kind="heading">
            {mode === "workouts" ? "Confirm Workouts-only removal" : "Confirm deletion of your whole Håfa account"}
          </Copy>
          <Choice
            label={
              mode === "workouts"
                ? "I understand my saved training and device drafts will be erased."
                : "I understand my data in every Håfa app will be erased."
            }
            selected={confirmed}
            disabled={exportBusy}
            onPress={() => setConfirmed(!confirmed)}
          />
          <Button
            title={mode === "workouts" ? "Erase my Workouts data" : "Delete my whole Håfa account"}
            disabled={!confirmed || exportBusy}
            busy={busy}
            onPress={() => {
              void remove();
            }}
          />
          <Button
            title="Keep my data"
            secondary
            disabled={busy}
            onPress={() => {
              setMode("none");
              setConfirmed(false);
            }}
          />
        </Card>
      )}
      {!!message && <Notice>{message}</Notice>}
      {!!error && <Notice error>{error}</Notice>}
    </Screen>
  );
}
