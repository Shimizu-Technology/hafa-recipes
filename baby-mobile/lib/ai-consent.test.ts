import { beforeEach, expect, it, vi } from "vitest";

type Button = { text: string; onPress?: () => void };
const alert = vi.hoisted(() => ({ calls: [] as { body: string; buttons: Button[]; options?: { onDismiss?: () => void } }[], platform: { OS: "ios" } }));
vi.mock("react-native", () => ({
  Alert: { alert: (_title: string, body: string, buttons: Button[], options?: { onDismiss?: () => void }) => {
    alert.calls.push({ body, buttons, options });
  } },
  Platform: alert.platform,
}));

import { AI_CONSENT_BODY, ASK_CONSENT_BODY, DICTATION_LINE, DICTATION_NOTICE_BODY, SEARCH_AGE_BODY, acknowledgeAsk, chooseSearchAge, consentCopy, ensureAiConsent, ensureDictationConsent, needsAskAcknowledgment, needsSearchAgeChoice } from "./ai-consent";
import { KEEP_DAYS } from "./dictation";

function baby(consent: boolean, profileSave = vi.fn(async (value: { ai_consent: boolean }) => ({ ...value })), extra: Record<string, unknown> = {}) {
  const state = { bootstrap: { generation: 3, profile: { ai_consent: consent, display_name: "Kai" }, ...extra } };
  return {
    state,
    api: { profile: profileSave },
    commit: vi.fn(async (change: (s: typeof state) => typeof state) => { Object.assign(state, change(state)); }),
  } as never as Parameters<typeof ensureAiConsent>[0] & { state: typeof state; api: { profile: typeof profileSave } };
}
const press = (label: string) => alert.calls.at(-1)!.buttons.find((button) => button.text === label)!.onPress!();

beforeEach(() => { alert.calls = []; });

it("proceeds without asking when permission already exists", async () => {
  const b = baby(true);
  await expect(ensureAiConsent(b)).resolves.toBe(true);
  expect(alert.calls).toHaveLength(0);
  expect(b.api.profile).not.toHaveBeenCalled();
});

it("saves permission only after Allow processing, then proceeds", async () => {
  const b = baby(false);
  const result = ensureAiConsent(b);
  press("Allow processing");
  await expect(result).resolves.toBe(true);
  expect(b.api.profile).toHaveBeenCalledWith({ ai_consent: true }, 3);
  expect(b.state.bootstrap.profile.ai_consent).toBe(true);
});

it.each([
  ["Keep off", () => press("Keep off")],
  ["dismissal", () => alert.calls.at(-1)!.options!.onDismiss!()],
])("does not save or proceed after %s", async (_label, decline) => {
  const b = baby(false);
  const result = ensureAiConsent(b);
  decline();
  await expect(result).resolves.toBe(false);
  expect(b.api.profile).not.toHaveBeenCalled();
});

it("does not proceed when saving permission fails", async () => {
  const b = baby(false, vi.fn(async () => { throw new Error("offline"); }));
  const result = ensureAiConsent(b);
  press("Allow processing");
  await expect(result).rejects.toThrow("offline");
  expect(b.state.bootstrap.profile.ai_consent).toBe(false);
});

it("tells people what is shared before they allow it", () => {
  expect(AI_CONSENT_BODY).toMatch(/text, images, audio or sampled video frames/);
  expect(AI_CONSENT_BODY).toMatch(/relevant Baby records and recent conversation/);
});

const withAsk = (version: number | null, acknowledged?: number, consent = true) => ({
  generation: 3, ask_consent_version: version, children: [], ai_available: true,
  profile: { ai_consent: consent, ai_consent_version: acknowledged, display_name: "Kai", timezone: "Pacific/Guam" },
});

it("names OpenAI, web search, family sharing and the private journal", () => {
  expect(ASK_CONSENT_BODY).toMatch(/OpenAI/);
  expect(ASK_CONSENT_BODY).toMatch(/a search query made only from your question is sent to OpenAI's web search/);
  expect(ASK_CONSENT_BODY).toMatch(/Personal or sensitive details in your question may remain in that query, even after filtering/);
  expect(ASK_CONSENT_BODY).toMatch(/rough age goes with it only if you choose that separately/);
  expect(ASK_CONSENT_BODY).not.toMatch(/names removed|none of your records/);
  expect(ASK_CONSENT_BODY).toMatch(/every parent's Ask can use what's shared/);
  expect(ASK_CONSENT_BODY).toMatch(/private journal goes only to your own Ask/);
  // Privacy & data leaves its own line out when it shows this, so it has to be here, once.
  expect(ASK_CONSENT_BODY.match(/Recipes and Workouts data are not included\./g)).toHaveLength(1);
});

it("shows the old words until the new Ask is on", () => {
  expect(consentCopy(withAsk(null))).toBe(AI_CONSENT_BODY);
  expect(consentCopy(withAsk(1))).toBe(ASK_CONSENT_BODY);
});

it.each([
  ["the new Ask is off", withAsk(null, 0), false],
  ["AI is off", withAsk(1, 0, false), false],
  ["already acknowledged", withAsk(1, 1), false],
  ["an older version", withAsk(2, 1), true],
  ["never acknowledged", withAsk(1), true],
])("asks to review when %s: %s", (_label, bootstrap, expected) => {
  expect(needsAskAcknowledgment(bootstrap)).toBe(expected);
});

const born = [{ id: "a", name: "Juniper", revision: 1, birth_date: "2026-12-01" }];
const withAge = (change: object = {}, profile: object = {}, seen = 1) => {
  const base = withAsk(1, seen);
  return { ...base, ask_search_age_choice: true, children: born, ...change, profile: { ...base.profile, ...profile } } as never;
};
it.each([
  ["she hasn't chosen", withAge(), true],
  ["she said yes", withAge({}, { ask_search_age: true }), false],
  ["she said no", withAge({}, { ask_search_age: false }), false],
  ["the API can't", withAge({ ask_search_age_choice: undefined }), false],
  ["the baby isn't born", withAge({ children: [{ ...born[0], birth_date: null }] }), false],
  ["she hasn't read what Ask does", withAge({}, {}, 0), false],
  ["AI is off", withAge({}, { ai_consent: false }), false],
  ["she's helping as a caregiver", withAge({ spaces: [{ id: "f", kind: "family", role: "caregiver", status: "active" }] }), false],
])("asks about the baby's age in searches when %s: %s", (_label, bootstrap, expected) => {
  expect(needsSearchAgeChoice(bootstrap)).toBe(expected);
});

it("saves yes or no about the baby's age, and nothing when it's only closed", async () => {
  expect(SEARCH_AGE_BODY).toMatch(/OpenAI's web search receives it/);
  for (const [answer, saved] of [["Include", true], ["Don’t include", false]] as const) {
    const b = baby(true), done = chooseSearchAge(b);
    press(answer);
    await done;
    expect(b.api.profile).toHaveBeenCalledWith({ choose_ask_search_age: saved }, 3);
  }
  const failing = baby(true, vi.fn(async () => { throw new Error("offline"); })), failed = chooseSearchAge(failing);
  press("Include");
  await expect(failed).rejects.toThrow("offline");
  const b = baby(true), done = chooseSearchAge(b);
  alert.calls.at(-1)!.options!.onDismiss!();
  await done;
  expect(b.api.profile).not.toHaveBeenCalled();
});

it("acknowledges only after Allow processing, sending the version the server asked for", async () => {
  const b = baby(true);
  Object.assign(b.state.bootstrap, { ask_consent_version: 1 });
  const accepted = acknowledgeAsk(b);
  press("Allow processing");
  await expect(accepted).resolves.toBe(true);
  expect(b.api.profile).toHaveBeenCalledWith(expect.objectContaining({ acknowledge_ai_consent_version: 1 }), 3);
  (b.api.profile as unknown as ReturnType<typeof vi.fn>).mockClear();
  const declined = acknowledgeAsk(b);
  press("Keep off");
  await expect(declined).resolves.toBe(false);
  expect(b.api.profile).not.toHaveBeenCalled();
});

it("turning AI on while the new Ask is on counts as seeing its words, and not before", async () => {
  const b = baby(false);
  Object.assign(b.state.bootstrap, { ask_consent_version: 1 });
  const on = ensureAiConsent(b);
  press("Allow processing");
  await on;
  expect(b.api.profile).toHaveBeenCalledWith(expect.objectContaining({ acknowledge_ai_consent_version: 1 }), 3);
  const off = baby(false), plain = ensureAiConsent(off);
  press("Allow processing");
  await plain;
  expect(off.api.profile).toHaveBeenCalledWith(expect.not.objectContaining({ acknowledge_ai_consent_version: expect.anything() }), 3);
});

const mic = { ai_available: true, dictation: { available: true } };
it("says the mic only where it's offered: sent to OpenAI in parts as she talks, Cancel can't call back what's gone, how long the phone keeps it", () => {
  for (const body of [DICTATION_LINE, DICTATION_NOTICE_BODY]) {
    expect(body).toMatch(/sent to OpenAI in parts (as|while) you talk/);
    expect(body).toMatch(/can't call back/);
    // True to lib/dictation-files.ts: the phone holds it until its words land, or up to KEEP_DAYS when that couldn't
    // finish; the API's temporary copy is gone when its request ends (api/app/domains/baby/dictation.py).
    expect(body).toContain(`The recording stays on this phone only until its words are in the question box, or for up to ${KEEP_DAYS} days if that couldn't finish. Our server doesn't keep it.`);
    expect(body).not.toMatch(/Håfa Baby doesn't keep/);
  }
  // The everyday words don't mention a mic while dictation is off.
  for (const body of [AI_CONSENT_BODY, ASK_CONSENT_BODY]) expect(body).not.toMatch(/mic|recording/);
  expect(consentCopy({ ai_available: true } as never)).not.toContain(DICTATION_LINE);
  expect(consentCopy(mic as never)).toContain(DICTATION_LINE);
  expect(consentCopy({ ...mic, ask_consent_version: 1 } as never)).toContain(DICTATION_LINE);
  alert.platform.OS = "android";
  try { expect(consentCopy(mic as never)).not.toContain(DICTATION_LINE); } finally { alert.platform.OS = "ios"; }
});
it("the first mic tap without AI permission asks for it, with the mic in its words, and needs no second note", async () => {
  const b = baby(false, undefined, mic);
  const result = ensureDictationConsent(b);
  expect(alert.calls).toHaveLength(1);
  expect(alert.calls[0].body).toContain(DICTATION_LINE);
  press("Allow processing");
  await expect(result).resolves.toBe(true);
  expect((b.state as { dictationNoticeSeen?: boolean }).dictationNoticeSeen).toBe(true);
});
it("someone who agreed before the mic existed sees what happens to a recording once, at the first tap", async () => {
  const b = baby(true);
  const first = ensureDictationConsent(b);
  expect(alert.calls).toHaveLength(1);
  press("Continue");
  await expect(first).resolves.toBe(true);
  expect(b.api.profile).not.toHaveBeenCalled();
  await expect(ensureDictationConsent(b)).resolves.toBe(true);
  expect(alert.calls).toHaveLength(1);
});
it("Not now records nothing and doesn't start", async () => {
  const b = baby(true);
  const result = ensureDictationConsent(b);
  press("Not now");
  await expect(result).resolves.toBe(false);
  expect(b.commit).not.toHaveBeenCalled();
});
