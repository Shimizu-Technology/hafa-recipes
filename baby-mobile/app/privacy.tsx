import { Button, Card, Copy, Screen, Section } from "@/components/ui";
import { Linking } from "react-native";
import { router } from "expo-router";
import { useBabyIfSignedIn } from "@/lib/context";
import { ASK_CONSENT_BODY, micOffered } from "@/lib/ai-consent";
import { cleansVideo } from "@/lib/video-native";
/** The full policy. This page is the short version in the app, so a change to one is a change to both. */
const POLICY_URL = "https://shimizu-technology.com/hafa-baby/privacy";
export default function Privacy() {
  const bootstrap = useBabyIfSignedIn()?.state.bootstrap, askV2 = !!bootstrap?.ask_consent_version, mic = micOffered(bootstrap);
  return (
    <Screen title="Privacy" subtitle="Privacy & processing in Håfa Baby" back>
      <Section title="Your information">
        <Copy>
          Håfa Baby saves what you enter or add: profiles, care logs, journal entries, photos, videos, papers, saved posts
          and Ask chats. Some of it is sensitive health information about you and your child. We don’t show ads, sell your
          information or track you across other apps and websites.
        </Copy>
        <Copy>
          {/* A build from before videos were cleaned can still get this page over the air. */}
          {cleansVideo("video/quicktime")
            ? "We remove the hidden location and camera details from the photos and videos you add. Videos added with an earlier version of the app may still have theirs."
            : "We remove the hidden location and camera details from the photos you add. We don’t remove them from videos."}
        </Copy>
        <Copy>
          Your Håfa account also works in Recipes and Workouts, but Baby’s Ask doesn’t read anything from them. A child’s
          profile is a record in your space, not an account.
        </Copy>
      </Section>
      <Section title="Who can see it">
        <Copy>You start with a space only you can see. You can also create a family and invite people to it.</Copy>
        <Copy>Parents in the family can see and change what’s in the family space, and their Ask can read it.</Copy>
        <Copy>
          Caregivers can log care and see care logs, routines, the calendar and the child’s profile. For a doctor visit,
          they see its name, time, place and who’s going, but not its notes, results, papers, photos or videos. For other
          events, they see the notes too.
        </Copy>
        <Copy>
          Caregivers can’t see saved posts, doctor questions, journal entries, Birth day entries, your list of people to
          call, or most photos and videos. A parent can choose to show a moment, or a milestone’s photos and videos, to them.
        </Copy>
        <Copy>
          Only you can see your Ask chats and anything marked Just me. If you leave a family, what you logged there stays
          with it.
        </Copy>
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
          Journal entries, milestones and doctor questions you delete stay in Recently Deleted for 30 days, with everything
          attached to them, then are erased. So does a photo, video or paper you take off any entry. Other entries and
          their videos and PDFs are erased right away, but their photos, and papers you photographed, stay for the 30 days. Ask chats are erased right away.
        </Copy>
        <Copy>
          In Settings, under Privacy & data, you can export your saved Baby data, withdraw AI permission, delete your
          Baby data or delete your entire Håfa account.
        </Copy>
        <Copy>
          Deleting your Baby data leaves Recipes, Workouts and your login. If you’re in a family, leave it or delete it
          first. What you logged in a family you leave stays with its parents.
        </Copy>
        <Copy>
          Deleting your entire Håfa account removes your information from all three apps, except what you logged in a
          family, which stays with its parents. If you’re the family’s last parent, the family is erased too.
        </Copy>
      </Section>
      <Button secondary title="Read the full privacy policy" icon="open-outline"
        onPress={() => void Linking.openURL(POLICY_URL).catch(() => undefined)} />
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
