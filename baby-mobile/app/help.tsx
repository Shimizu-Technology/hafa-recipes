import { HealthNote } from "../components/health-note";
import { Linking, View } from "react-native";
import { router } from "expo-router";
import { cdcUrgentClosing, cdcUrgentOpening, cdcUrgentSigns, cdcWarningSignsSource, cdcWarningSignsUrl, helpLines, stoolLine, stoolSource, stoolUrl, babyFeverLine, babyFeverUrl, babyIllnessUrl, babyBreathingUrl, babyEmergencySigns, newbornErSigns, feedingWarningSigns, babyTemperatureNote, cdcReuseNote } from "@/lib/medical-wording";
import { useBabyIfSignedIn } from "@/lib/context";
import { callLines, nextContactPrompt, peopleEditable } from "../lib/contacts";
import { profileToday } from "@/lib/timing";
import { Button, Copy, QuietRow, Screen, Section, useToast } from "@/components/ui";
import { CallContact } from "@/components/call-contact";
import { canChangeBaby } from "../lib/spaces";
import { Disclosure } from "@/components/disclosure";
import { MedicalSource } from "@/components/medical-source";

/** The everyday things, in a line or two each, for a tired parent or a grandparent's first time (#909). Folded, so 911 and the signs come first. */
const howTo = [
  { title: "Log a feed, diaper or sleep", steps: "On Today, tap its button. A diaper is one more tap: Pee, Poo, Both or Dry. To add its details in the same save, like a photo, color or a note, tap the button under those four instead, then Save. A feed or a sleep keeps time until you tap to end it. Add, in the middle of the bar at the bottom, has everything else." },
  { title: "Take back what you just saved", steps: "Tap Undo in the message at the bottom of the screen, while it shows." },
  { title: "Change or delete something", steps: "Open it, then tap Edit at the top right. Delete is at the bottom, or in Details for a journal entry." },
  { title: "Time contractions", steps: "Tap Add, then Contraction timer. Tap Start when one begins and Stop when it ends. Tap any row in the list to fix its times. Your first person to call is right under it. From 37 weeks it’s on Today too." },
  { title: "Call someone", steps: "Tap Help at the top of any tab, any log and most pages (not while you set up a profile or write a note). 911 and your people to call are first. Edit beside People to call changes who’s there." },
  { title: "Get ready for a checkup", steps: "Open Tracker, then Doctor summary: one page with your questions, notes and daily totals." },
  { title: "Share with your family", steps: "On Today, tap the circle at the top right, then Family, to invite a partner or a caregiver." },
  { title: "Make the words bigger", steps: "Håfa Baby uses your phone’s text size. On iPhone: Settings, then Display & Brightness, then Text Size." },
  { title: "Give vitamin D or a medicine", steps: "The first time, tap Add, then Medicine. Type its name and dose, then Save. After that, tap Log again on its card on Today. Daily check shows whether it was given today." },
  { title: "See what someone else logged", steps: "When you come back to the app, While you were away on Today says what others logged. On Tracker, tap Care logs for every log, newest first." },
  { title: "Add a photo", steps: "Tap Add, then Photo. Choose your photos, add a few words if you like, then tap Save." },
  { title: "Find a photo or a paper", steps: "On Today, tap Photos & papers. Every photo and paper is there, newest first." },
  { title: "Write down a checkup", steps: "Open the visit from Next up on Today, or from Calendar in Tracker. Tap Measurements for weight and length, Shots, or What they said." },
  { title: "Find anything", steps: "Tap the magnifying glass at the top of Today or Tracker and type a word, like photos, weight or doctor." },
];

/** At the largest text a name or a long word in a button broke in two on an SE. Twice the size keeps it whole (#909). */
export const helpTextLimit = 2;

/** Fixed help works offline. The people to call come straight after 911, with Edit there, then the other urgent numbers. */
export default function Help() {
  return <HelpPage />;
}

/** Over a log form (`over`) it closes back to the form, and People to call is changed from its own page instead. */
export function HelpPage({ over = false }: { over?: boolean }) {
  const toast = useToast(),
    open = (url: string, label: string) => void Linking.openURL(url).catch(() => toast(`This device couldn’t do that. ${label.replace(/^(Call|Text) /, "The number is ")}.`)),
    bootstrap = useBabyIfSignedIn()?.state.bootstrap,
    today = profileToday(new Date(), bootstrap?.profile.timezone),
    prompt = nextContactPrompt(bootstrap, today, (child) => canChangeBaby(bootstrap, child)),
    calls = callLines(bootstrap, today), editable = !over && peopleEditable(bootstrap),
    [first, ...others] = helpLines,
    line = (one: typeof first) => <View key={one.name} style={{ gap: 8 }}>
      {one.name !== "911" && <Copy kind="label" limit={helpTextLimit}>{one.name}</Copy>}
      {one.actions.map((action, index) => <Button key={action.url} numeric secondary={index > 0 || one.name !== "911"} title={action.label} maxFontSizeMultiplier={helpTextLimit}
        onPress={() => open(action.url, action.label)} />)}
      {!!one.note && <Copy kind="small" tone="muted">{one.note}</Copy>}
      {!!one.source && <MedicalSource source={one.source.name} url={one.source.url} />}
    </View>;
  return <Screen title="Help" back={!over} close={over}>
    <View style={{ gap: 18 }}>
      {line(first)}
      {/* Where she goes for a number at 3am: right under 911, and changed from here. */}
      {(calls.length > 0 || editable) && <View style={{ gap: 12 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Copy kind="label" limit={helpTextLimit}>People to call</Copy>
          {editable && <Button variant="ghost" title="Edit" accessibilityLabel="Edit people to call" maxFontSizeMultiplier={helpTextLimit} onPress={() => router.push("/people")} />}
        </View>
        {calls.map((call) => <CallContact key={call.key} line={call} limit={helpTextLimit} />)}
        {!!prompt && !over && <QuietRow title={prompt.title} onPress={() => router.push(prompt.child ? { pathname: "/people", params: { doctor: prompt.child } } : "/people")} />}
      </View>}
      {others.map(line)}
    </View>
    <Section title="When your baby seems unwell">
      <Copy kind="label" limit={helpTextLimit}>Call 911 now for these baby emergency signs</Copy>
      <Button title="Call 911 now for your baby" maxFontSizeMultiplier={helpTextLimit} onPress={() => open("tel:911", "Call 911")} />
      {babyEmergencySigns.map((sign) => <Copy key={sign}>{`• ${sign}`}</Copy>)}
      <MedicalSource source="AAP, newborn emergency signs" url={babyIllnessUrl} />
      <MedicalSource source="AAP, breathing trouble" url={babyBreathingUrl} />
      <Copy kind="label">Go to the ER now for these baby signs</Copy>
      {newbornErSigns.map((sign) => <Copy key={sign}>{`• ${sign}`}</Copy>)}
      <MedicalSource source="AAP, when a newborn needs the ER" url={babyIllnessUrl} />
      <Copy>Call your baby’s doctor now if your baby seems sick or hurt. This is not every warning sign.</Copy>
      <Copy>{babyFeverLine}</Copy>
      <Copy>{babyTemperatureNote}</Copy>
      <MedicalSource source="AAP, fever and your baby" url={babyFeverUrl} />
      <MedicalSource source="AAP, fever in a young baby" url={babyIllnessUrl} />
      <Copy>{stoolLine}</Copy>
      <MedicalSource source={stoolSource} url={stoolUrl} />
      <Copy kind="label">Feeding and diaper warning signs</Copy>
      <Copy>CDC lists these concerns for newborn breastfeeding. Speak to your baby’s doctor right away if you are worried. These are warning signs, not a feeding schedule or a verdict from your logs.</Copy>
      {feedingWarningSigns.map((sign) => <Copy key={sign}>{`• ${sign}`}</Copy>)}
      <Copy>These logs cannot tell you that your baby is okay.</Copy>
      <MedicalSource source="CDC, newborn breastfeeding basics" url="https://www.cdc.gov/infant-toddler-nutrition/breastfeeding/newborn-basics.html" />
    </Section>
    <Section title="Urgent maternal warning signs">
      <Copy>{cdcUrgentOpening}</Copy>
      <View style={{ gap: 4 }}>
        {cdcUrgentSigns.map((sign) => <Disclosure key={sign.title} title={sign.title}><Copy>{sign.detail}</Copy></Disclosure>)}
      </View>
      <Copy>{cdcUrgentClosing}</Copy>
      <MedicalSource source={cdcWarningSignsSource} url={cdcWarningSignsUrl} />
      <Copy kind="small" tone="muted">{cdcReuseNote}</Copy>
    </Section>
    <Section title="How to use Håfa Baby">
      <View style={{ gap: 4 }}>
        {howTo.map((one) => <Disclosure key={one.title} title={one.title}><Copy>{one.steps}</Copy></Disclosure>)}
      </View>
    </Section>

    <HealthNote />
  </Screen>;
}
