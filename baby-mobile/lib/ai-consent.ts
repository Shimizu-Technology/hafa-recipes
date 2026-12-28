import { Alert, Platform } from "react-native";
import type { useBaby } from "./context";
import type { Bootstrap } from "./models";
import { isCaregiver } from "./spaces";

export const AI_CONSENT_TITLE = "Allow optional AI processing?";
/**
 * How long a recording is kept, as lib/dictation-files.ts keeps it: on the phone until its words are in the box, or up
 * to `KEEP_DAYS` (lib/dictation.ts, 7) when that couldn't finish; the API's temporary copy goes when its request ends.
 */
const DICTATION_KEPT =
  "The recording stays on this phone only until its words are in the question box, or for up to 7 days if that couldn't " +
  "finish. Our server doesn't keep it.";
/** What happens to a recording, said the same way in consent, Privacy and at the first mic tap. */
export const DICTATION_LINE =
  "When you use the mic in Ask, your recording is sent to OpenAI in parts as you talk, to turn it into text. Cancel " +
  `stops what hasn't gone yet but can't call back what has. ${DICTATION_KEPT} `;
export const AI_CONSENT_BODY =
  "When you process a post, OpenAI receives its text, images, audio or sampled video frames. " +
  "When you use Ask, OpenAI receives your question, relevant Baby records and recent conversation. " +
  "Recipes and Workouts data are not included. You can turn this off at any time in Settings.";

/** While the new Ask is on. Everyone reads this before their questions go to it. */
export const ASK_CONSENT_BODY =
  "When you process a post, OpenAI receives its text, images, audio or sampled video frames. " +
  "When you use Ask, OpenAI receives your question, the Baby records Ask looks up to answer it, and recent conversation. " +
  "When Ask searches the web, a search query made only from your question is sent to OpenAI's web search. " +
  "Personal or sensitive details in your question may remain in that query, even after filtering. " +
  "Your baby's rough age goes with it only if you choose that separately. " +
  "If you share a family space, every parent's Ask can use what's shared there. Your private journal goes only to your own Ask. " +
  "Recipes and Workouts data are not included. You can turn this off at any time in Settings.";
export const ASK_UPDATE_TITLE = "Ask can now do more";

/**
 * Only where the mic is offered: an iPhone, with dictation on. Everywhere else consent reads as before. Every iPhone
 * build running this code has the recorder: updates reach only binaries with the same native fingerprint.
 */
export const micOffered = (bootstrap: Bootstrap | null | undefined) =>
  Platform.OS === "ios" && !!bootstrap?.ai_available && bootstrap.dictation?.available === true;
/** A consent body, with the mic's sentence before the closing lines when the mic is offered. */
export function withMic(body: string, bootstrap: Bootstrap | null | undefined) {
  return micOffered(bootstrap) ? body.replace("Recipes and Workouts", `${DICTATION_LINE}Recipes and Workouts`) : body;
}
export function consentCopy(bootstrap: Bootstrap | null | undefined) {
  return withMic(bootstrap?.ask_consent_version ? ASK_CONSENT_BODY : AI_CONSENT_BODY, bootstrap);
}

/** AI is on, but this person hasn't seen what the new Ask does. They stay on the old Ask until they have. */
export function needsAskAcknowledgment(bootstrap: Bootstrap | null | undefined) {
  return !!bootstrap?.ask_consent_version && !!bootstrap.profile.ai_consent &&
    bootstrap.profile.ai_consent_version !== bootstrap.ask_consent_version;
}

export const SEARCH_AGE_TITLE = "Include your baby’s age in searches?";
export const SEARCH_AGE_BODY =
  "When Ask searches health sites, it can add your baby’s rough age, like “3 weeks old”, so what it finds fits better. " +
  "OpenAI's web search receives it with your question. Your baby’s name and birth date are never added. " +
  "You can change this at any time in Settings.";
/** The new Ask is on for her, and the API can include a baby's rough age in a search. Ask isn't part of helping as a caregiver. */
export function searchAgeOffered(bootstrap: Bootstrap | null | undefined) {
  return !!bootstrap?.ask_search_age_choice && !!bootstrap.ask_consent_version && !!bootstrap.profile.ai_consent &&
    !needsAskAcknowledgment(bootstrap) && !isCaregiver(bootstrap);
}
/** Asked once: while she hasn't said yes or no, and there's a baby with an age. */
export function needsSearchAgeChoice(bootstrap: Bootstrap | null | undefined) {
  return searchAgeOffered(bootstrap) && bootstrap!.profile.ask_search_age == null &&
    bootstrap!.children.some((child) => !!child.birth_date);
}
export async function saveSearchAge(b: ReturnType<typeof useBaby>, include: boolean) {
  const result = await b.api.profile({ choose_ask_search_age: include }, b.state.bootstrap!.generation);
  await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
}
let choosing = false;
/** Yes or no is saved; closing it without either leaves it to ask again. A second tap meanwhile does nothing. */
export async function chooseSearchAge(b: ReturnType<typeof useBaby>) {
  if (choosing) return;
  choosing = true;
  try { await askSearchAge(b); } finally { choosing = false; }
}
async function askSearchAge(b: ReturnType<typeof useBaby>) {
  const include = await new Promise<boolean | null>((resolve) =>
    Alert.alert(SEARCH_AGE_TITLE, SEARCH_AGE_BODY, [
      { text: "Don’t include", style: "cancel", onPress: () => resolve(false) },
      { text: "Include", onPress: () => resolve(true) },
    ], { onDismiss: () => resolve(null) }));
  if (include !== null) await saveSearchAge(b, include);
}

/** Ask in place instead of sending people to Settings. Resolves true only on "Allow processing". */
export function confirmAiConsent(body = AI_CONSENT_BODY, title = AI_CONSENT_TITLE): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      title,
      body,
      [
        { text: "Keep off", style: "cancel", onPress: () => resolve(false) },
        { text: "Allow processing", onPress: () => resolve(true) },
      ],
      { onDismiss: () => resolve(false) }
    )
  );
}

/** Same server change as the Settings switch: turn AI processing on for this account. */
export async function enableAiConsent(b: ReturnType<typeof useBaby>) {
  const bootstrap = b.state.bootstrap!;
  const result = await b.api.profile({ ai_consent: true,
    ...(bootstrap.ask_consent_version ? { acknowledge_ai_consent_version: bootstrap.ask_consent_version } : {}) }, bootstrap.generation);
  await b.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, profile: result } }));
}

/** True when AI may run now, asking for (and saving) consent first if needed. */
export async function ensureAiConsent(b: ReturnType<typeof useBaby>) {
  if (b.state.bootstrap?.profile.ai_consent) return true;
  if (!(await confirmAiConsent(consentCopy(b.state.bootstrap)))) return false;
  await enableAiConsent(b);
  return true;
}

/** Show what changed; on "Allow processing", record that this person saw this version. */
export async function acknowledgeAsk(b: ReturnType<typeof useBaby>) {
  if (!(await confirmAiConsent(withMic(ASK_CONSENT_BODY, b.state.bootstrap), ASK_UPDATE_TITLE))) return false;
  await enableAiConsent(b);
  return true;
}

export const DICTATION_NOTICE_TITLE = "Talk instead of typing";
export const DICTATION_NOTICE_BODY =
  "Your recording is sent to OpenAI in parts while you talk, to turn it into text, so your words are ready soon after you " +
  `finish. Cancel stops what hasn't gone yet, but it can't call back parts already sent. ${DICTATION_KEPT} ` +
  "You can read and change the words before you send.";
/** Resolves true on Continue. Shown once per phone to someone who agreed to AI before the mic existed. */
export function confirmDictation(): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(DICTATION_NOTICE_TITLE, DICTATION_NOTICE_BODY, [
      { text: "Not now", style: "cancel", onPress: () => resolve(false) },
      { text: "Continue", onPress: () => resolve(true) },
    ], { onDismiss: () => resolve(false) }));
}
/**
 * Before the first recording: permission to use AI if she hasn't given it (whose words now include the mic), or else,
 * once, what happens to a recording. True when she may record.
 */
export async function ensureDictationConsent(b: ReturnType<typeof useBaby>) {
  if (!b.state.bootstrap?.profile.ai_consent) {
    if (!(await ensureAiConsent(b))) return false;
  } else if (!b.state.dictationNoticeSeen) {
    if (!(await confirmDictation())) return false;
  } else return true;
  await b.commit((state) => ({ ...state, dictationNoticeSeen: true })).catch(() => undefined);
  return true;
}
