import { removedWarning, waitingShareCount, useWaitingShareCount } from "@/lib/waiting-shares";
import { recoverySummary } from "@/lib/outbox";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { router } from "expo-router";
import { revokeShareSession } from "@/lib/share-session-state";
import { useBaby } from "@/lib/context";
import { ASK_CONSENT_BODY, acknowledgeAsk, confirmAskActions, needsAskAcknowledgment } from "@/lib/ai-consent";
import { ASK_ACTIONS_WORDING, askActionsNewer, messageFor, type AskActions, type Bootstrap } from "@/lib/models";
import { ApiError } from "@/lib/api";
import { confirmAccountDeletion } from "@/lib/account-deletion";
import { exportFile } from "@/lib/files";
import { Button, Card, Choice, Copy, Row, Screen, Section, useToast } from "@/components/ui";
import { SettingsGroup } from "@/components/settings-group";

/** Offered to this build, in exactly the wording it shows, while AI is on and its answers' permission is current. */
function grantable(bootstrap: Bootstrap | null | undefined) {
  const actions = bootstrap?.ask_actions;
  return !!actions && actions.offered !== false && actions.consent_version === ASK_ACTIONS_WORDING && !!actions.state &&
    !!bootstrap!.profile.ai_consent && !needsAskAcknowledgment(bootstrap);
}
const ASK_ACTIONS_REREAD = new Set(["ask_actions_changed", "ask_actions_review", "ask_actions_unavailable"]);

/** The settings that are seldom changed and hard to undo, a tap away from Settings. `/settings?section=ai` lands here, with AI first. */
export default function PrivacyData() {
  const b = useBaby(), waiting = useWaitingShareCount(),
    toast = useToast(),
    profile = b.state.bootstrap!.profile,
    actions = b.state.bootstrap!.ask_actions,
    // A saved grant shows either way, to take back.
    offered = grantable(b.state.bootstrap),
    // Ask's answers come first: their newer permission is reviewed in its own disclosure before changes can be.
    reviewFirst = !!actions && !actions.granted && profile.ai_consent && needsAskAcknowledgment(b.state.bootstrap),
    [busy, setBusy] = useState(false),
    working = useRef(false);
  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      // A toast, where she is: the button that failed may be far down the page, and nothing above it moves (UI-07).
      toast(messageFor(e));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function consent(value: boolean) {
    await run(async () => {
      const version = b.state.bootstrap!.ask_consent_version;
      const result = await b.api.profile({ ai_consent: value,
        ...(!value ? { auto_process_shares: false } : version ? { acknowledge_ai_consent_version: version } : {}) }, b.state.bootstrap!.generation);
      // The API takes Ask's changes back with AI. Turning AI on again never brings them back.
      await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result,
        ...(!result.ai_consent && s.bootstrap!.ask_actions ? { ask_actions: { ...s.bootstrap!.ask_actions, granted: false } } : {}) } }));
      toast(value ? "AI processing enabled." : "AI permission removed.");
    });
  }
  /**
   * A grant reads its disclosure, then goes against the account, generation and state read as it opened, or not at all.
   * The whole of it runs under `run`, so a second tap can't open a second disclosure or send twice.
   */
  function grant() {
    void run(async () => {
      const opened = b.latest().bootstrap ?? b.state.bootstrap!, lease = b.api.lease(), g = opened.generation,
        state = opened.ask_actions?.state;
      if (!grantable(opened) || !state) return;
      if (!(await confirmAskActions())) return;
      // Anything that changed while she read it (another phone, AI turned off, a new account) sends her back to look again.
      if (!still(lease, g, state) || !grantable(b.latest().bootstrap)) {
        toast("This permission changed. Review it again before allowing changes.");
        return;
      }
      await send(() => b.api.grantAskActions(state, g), lease, g, state);
    });
  }
  function revoke() {
    void run(async () => {
      const opened = b.latest().bootstrap ?? b.state.bootstrap!;
      await send(() => b.api.revokeAskActions(opened.generation), b.api.lease(), opened.generation, opened.ask_actions?.state);
    });
  }
  function still(lease: number, g: number, state: string | undefined) {
    const now = b.latest().bootstrap;
    return b.current() && b.api.lease() === lease && now?.generation === g && now.ask_actions?.state === state;
  }
  async function send(write: () => Promise<Partial<AskActions>>, lease: number, g: number, opened: string | undefined) {
    let result: Partial<AskActions>;
    try {
      result = await write();
    } catch (e) {
      // A later change on this phone answers for itself.
      if (e instanceof ApiError && e.code === "ask_actions_superseded") return;
      // Changed, paused or waiting on answers' review: she sees the current state and decides again. Never sent again for her.
      if (e instanceof ApiError && e.code && ASK_ACTIONS_REREAD.has(e.code)) void b.sync().catch(() => undefined);
      throw e;
    }
    let applied = false;
    await b.commit((s) => {
      const now = s.bootstrap;
      // The same account and generation, and nothing newer synced in while this was out: another phone's revoke or AI
      // off stays. Without a state to compare (a paused revoke), only if nothing has moved since it was sent.
      if (!now || !b.current() || b.api.lease() !== lease || now.generation !== g) return s;
      if (result.state ? askActionsNewer(now.ask_actions?.state, result.state) : now.ask_actions?.state !== opened) return s;
      if (result.granted && !now.profile.ai_consent) return s;
      applied = true;
      // With nothing left to offer or take back (revoked while paused), an API sends only `granted: false`: the row goes.
      return { ...s, bootstrap: { ...now,
        ask_actions: result.state && typeof result.consent_version === "number"
          ? { consent_version: result.consent_version, granted: result.granted === true, offered: result.offered, state: result.state }
          : undefined } };
    });
    if (!applied) {
      // What's on this phone is newer than this answer: reread rather than claim it.
      void b.sync().catch(() => undefined);
      return;
    }
    toast(result.granted ? "Ask can prepare changes for you to review." : "Ask won't prepare changes. Answers stay on.");
  }
  return (
    <Screen title="Privacy & data" back>
      <Card tone="soft">
        <Copy kind="heading">Optional AI processing</Copy>
        {b.state.bootstrap!.ask_consent_version ? <Copy>{ASK_CONSENT_BODY}</Copy> : <Copy>
          When you request processing, OpenAI receives the selected source text, images, audio or sampled video frames.
          When you ask a question, OpenAI receives your question, relevant authorized Baby records, and recent
          conversation context.
        </Copy>}
        <Copy tone="muted">
          Recipes and Workouts data are not included. You can withdraw permission at any time. Previously processed
          results stay in your library until you delete them. Imported advice does not activate a care schedule.
        </Copy>
        <Choice
          label="Allow my selected Baby information to be processed by OpenAI"
          selected={profile.ai_consent}
          disabled={busy}
          onPress={() => {
            if (profile.ai_consent) void consent(false);
            else
              Alert.alert(
                "Allow optional AI processing?",
                b.state.bootstrap!.ask_consent_version ? ASK_CONSENT_BODY
                  : "OpenAI will process the sources and personal context described here when you use imports or Ask. You can turn this off at any time.",
                [
                  { text: "Keep off", style: "cancel" },
                  { text: "Allow processing", onPress: () => void consent(true) },
                ]
              );
          }}
        />
        <Button variant="ghost" title="Read privacy details" onPress={() => router.push("/privacy")} />
        <Choice label="Automatically organize posts I share" selected={profile.auto_process_shares === true}
          disabled={busy || !profile.ai_consent}
          detail={profile.ai_consent ? "New shared posts process automatically. Existing saved items are kept as they are."
            : "Allow AI processing above to enable this. Saving originals always works."}
          onPress={() => {
            const save = () => void run(async () => {
              const enabled = !profile.auto_process_shares;
              const result = await b.api.profile({ auto_process_shares: enabled }, b.state.bootstrap!.generation);
              await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
              // The API has the last word: permission may have been withdrawn on another phone.
              toast(result.auto_process_shares ? "Shared posts will process automatically." : "Automatic processing is off. Originals stay saved.");
            });
            if (profile.auto_process_shares) save();
            else Alert.alert("Automatically process shared posts?",
              "New posts you share with Baby will be sent to OpenAI for processing. You can keep browsing, and turn this off at any time.",
              [{ text: "Keep off", style: "cancel" }, { text: "Allow processing", onPress: save }]);
          }} />
        {actions && <Choice label="Let Ask prepare changes for me to review" selected={actions.granted && profile.ai_consent}
          disabled={busy || !(actions.granted || offered)}
          detail={!profile.ai_consent ? "Allow AI processing above to enable this. Manual logging always works."
            : offered ? "Nothing is saved until you confirm it. Answers work either way, and you can always log by hand."
              : actions.granted ? "Ask isn't preparing changes right now. You can still turn this off. Answers and manual logging keep working."
                : reviewFirst ? "Review what Ask's answers use first, then you can allow changes. Manual logging always works."
                  : "Not available on this version of Baby. Answers and manual logging keep working."}
          onPress={() => { if (actions.granted) revoke(); else if (offered) grant(); }} />}
        {reviewFirst && <Button variant="ghost" title="Review Ask's answers" disabled={busy}
          onPress={() => void run(async () => { await acknowledgeAsk(b); })} />}
      </Card>
      <SettingsGroup title="On this phone" note="Private drafts and offline entries are stored with device-protected storage. Signing out clears this account’s local files and reminders. Unsynced work should be synced or exported first.">
        <Row
          title="Saved changes & recovery"
          numericDetail
          detail={`${recoverySummary(b.state)}${waiting ? ` · ${waiting} ${waiting === 1 ? "share" : "shares"} waiting` : ""} · ${b.online ? "Online" : "Offline"}`}
          icon="cloud-upload-outline"
          onPress={() => router.push("/sync")}
        />
      </SettingsGroup>
      <Section title="Your information">
        <Button
          secondary
          title="Export my Baby data"
          icon="download-outline"
          busy={busy}
          onPress={() =>
            void run(async () => {
              await exportFile(() => b.api.export(), b.latest, b.owner);
            })
          }
        />
        <Copy kind="small" tone="muted">
          The export contains saved server records. Sync pending changes before exporting. Attachments remain separate
          private files.
        </Copy>
      </Section>
      <Section title="Delete">
        <Copy kind="small" tone="muted">
          These cannot be undone. Export anything you want to keep first.
        </Copy>
        <Button
          variant="destructive"
          title="Delete my Baby data"
          busy={busy}
          onPress={async () => {
            const waiting = await waitingShareCount();
            Alert.alert(
              "Delete all Baby information?",
              `This permanently removes your Baby records, files, conversations, and profiles. Recipes, Workouts, and your Håfa login remain. Older offline changes will not restore deleted data. Export anything you need first.${waiting ? ` ${removedWarning(waiting)}` : ""}`,
              [
                { text: "Keep my data", style: "cancel" },
                {
                  text: "Delete Baby data",
                  style: "destructive",
                  onPress: () =>
                    void run(async () => {
                      await b.erase();
                      toast("Your Baby space was cleared.");
                    }),
                },
              ]
            );
          }}
        />
        <Button
          variant="destructive"
          title="Delete my entire Håfa account"
          busy={busy}
          onPress={async () => {
            const waiting = await waitingShareCount();
            confirmAccountDeletion(() =>
              void run(async () => {
                await revokeShareSession();
                await b.api.deleteAccount();
                await b.signOut();
              }), waiting ? removedWarning(waiting) : undefined
            );
          }}
        />
      </Section>
    </Screen>
  );
}
