import { Button, Card, Copy, Screen, Section } from "@/components/ui";
import { router } from "expo-router";
import { useBabyIfSignedIn } from "@/lib/context";
import { ASK_CONSENT_BODY, micOffered } from "@/lib/ai-consent";
export default function Privacy() {
  const bootstrap = useBabyIfSignedIn()?.state.bootstrap, askV2 = !!bootstrap?.ask_consent_version, mic = micOffered(bootstrap);
  return (
    <Screen title="Privacy" subtitle="Privacy & processing in Håfa Baby" back>
      <Section title="Your information">
        <Copy>
          Håfa Baby stores the profiles, care entries, journal writing, sources, files, routines, and conversations you
          choose to save. Each account has its own private information. A baby profile is part of the parent’s account
          and has no login.
        </Copy>
        <Copy>Using the same Håfa account does not connect your Recipes or Workouts history to Baby’s assistant.</Copy>
      </Section>
      <Section title="Optional AI">
        <Copy>
          AI is off until you give explicit permission. When you request it, OpenAI processes selected source text,
          images, audio or sampled video frames to organize sources. Questions can include relevant Baby records and
          recent conversation context. Turn permission off in Settings to stop new AI requests.
        </Copy>
        {askV2 && <Copy>{ASK_CONSENT_BODY}</Copy>}
        {/* 7 days is lib/dictation.ts KEEP_DAYS. */}
        {mic && <Copy>
          Voice typing (iPhone): when you tap the mic in Ask, your recording is saved in parts every few minutes and each
          part is sent to OpenAI while you talk, only to turn it into text. Cancel stops what hasn’t gone yet, but it
          can’t call back parts already sent. Our server doesn’t keep the recording. On your phone, it’s deleted once
          the words are in your question box or you discard it. If the app closes, sending can’t finish or you leave
          that chat first, the finished parts wait on your phone, for that chat only, for up to 7 days. Signing out,
          erasing your Baby data or turning AI permission off deletes them at once.
        </Copy>}
        <Copy>
          Saved summaries and conversations remain until you delete them. AI may miss details or make mistakes. Original
          sources remain available, and proposed records are reviewed before saving. Imported advice does not activate
          reminders.
        </Copy>
      </Section>
      <Section title="On this device">
        <Copy>
          Native private drafts, cached records, and queued changes use AES-GCM encryption with a device-only key
          protected by Keychain/Keystore. Recent saved records are cached for offline access; your unsynced entries and
          drafts are kept until you save or discard them. Selected files are copied into the app’s device-protected
          private container. They are cleared for this account when you sign out. Web previews keep private drafts only
          in memory.
        </Copy>
        <Copy>
          Your phone’s lock and security settings also matter. Sharing or exporting creates a copy outside Håfa Baby
          that you control. Reminder notifications use general wording rather than journal or care details.
        </Copy>
      </Section>
      <Section title="Control & deletion">
        <Copy>
          You can edit or delete records, export your saved Baby data, withdraw AI permission, and delete the whole Baby
          space from Settings. Deleting Baby data leaves Recipes, Workouts, and your login intact. Deleting the entire
          Håfa account removes information across the Håfa apps.
        </Copy>
      </Section>
      <Button secondary title="About the health information" onPress={() => router.push("/health-information")} />
      <Card tone="soft">
        <Copy kind="heading">Care decisions stay with you and your clinician.</Copy>
        <Copy>
          This is a tool for organizing information and personal observations. Saved creator advice, your own notes, and
          clinician-entered instructions are different sources. The assistant is not a clinician or an emergency
          service.
        </Copy>
      </Card>
      <Button
        secondary
        title="Go back"
        onPress={() => (router.canGoBack() ? router.back() : router.replace("/sign-in"))}
      />
    </Screen>
  );
}
