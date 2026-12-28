import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const account = vi.hoisted(() => ({ current: null as null | { state: { bootstrap: { ask_consent_version: number | null; dictation?: { available: boolean } } } } }));
const openURL = vi.hoisted(() => vi.fn(async () => true));
const cleans = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/video-native", () => ({ cleansVideo: () => cleans.value }));
vi.mock("react-native", () => ({ Linking: { openURL } }));
vi.mock("expo-router", () => ({ router: {} }));
vi.mock("@/lib/context", () => ({ useBabyIfSignedIn: () => account.current }));
vi.mock("@/lib/ai-consent", () => ({ ASK_CONSENT_BODY: "NEW ASK WORDS",
  micOffered: (bootstrap?: { dictation?: { available?: boolean } }) => bootstrap?.dictation?.available === true }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Screen: "Screen", Section: "Section" }));
import Privacy from "../app/privacy";
import { KEEP_DAYS } from "./dictation";

let renderer: ReactTestRenderer | undefined;
const words = () => renderer!.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => n.props.children).join(" ");
beforeEach(() => { cleans.value = true; openURL.mockClear(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("opens signed out, when there is no account to read", async () => {
  account.current = null;
  await act(async () => { renderer = create(<Privacy />); });
  expect(words()).toMatch(/AI is off until you give explicit permission/);
  expect(words()).not.toMatch(/NEW ASK WORDS/);
});

it.each([[null, false], [1, true]])("with the new Ask at version %s, its words show: %s", async (version, shown) => {
  account.current = { state: { bootstrap: { ask_consent_version: version } } };
  await act(async () => { renderer = create(<Privacy />); });
  expect(words().includes("NEW ASK WORDS")).toBe(shown);
});

it("says what happens to a mic recording where the mic is offered, and how long a kept one waits", async () => {
  account.current = { state: { bootstrap: { ask_consent_version: 1, dictation: { available: true } } } };
  await act(async () => { renderer = create(<Privacy />); });
  expect(words()).toMatch(/when you tap the mic in Ask, your recording is saved in parts every few minutes and each part is sent to OpenAI while you talk, only to turn it into text/);
  expect(words()).toMatch(/can’t call back parts already sent/);
  expect(words()).not.toMatch(/Håfa Baby doesn’t keep/);
  expect(words()).toMatch(/Our server doesn’t keep the recording\. On your phone, it’s deleted once the words are in your question box or you discard it\./);
  expect(words()).toMatch(new RegExp(`If the app closes, sending can’t finish or you leave that chat first, the finished parts wait on your phone, for that chat only, for up to ${KEEP_DAYS} days\\. Signing out, erasing your Baby data or turning AI permission off deletes them at once`));
});
it("says nothing about a mic where there's none: today's server, an older one, or signed out", async () => {
  for (const current of [null, { state: { bootstrap: { ask_consent_version: 1 } } }, { state: { bootstrap: { ask_consent_version: 1, dictation: { available: false } } } }]) {
    account.current = current;
    await act(async () => { renderer = create(<Privacy />); });
    expect(words()).not.toMatch(/Voice typing/);
    act(() => renderer?.unmount());
  }
  renderer = undefined;
});
it("says who in a family sees what, and opens the full policy", async () => {
  account.current = null;
  await act(async () => { renderer = create(<Privacy />); });
  expect(words()).toMatch(/Caregivers can log care .* they see its name, time, place and who’s going, but not its notes, results, papers, photos or videos\. For other events, they see the notes too\./);
  expect(words()).toMatch(/Caregivers can’t see saved posts, doctor questions, journal entries/);
  expect(words()).toMatch(/or most photos and videos\. A parent can choose to show a moment, or a milestone’s photos and videos, to them\./);
  expect(words()).toMatch(/If you’re in a family, leave it or delete it first\./);
  expect(words()).toMatch(/If you’re the family’s last parent, the family is erased too\./);
  expect(words()).toMatch(/Only you can see your Ask chats and anything marked Just me/);
  expect(words()).toMatch(/Recently Deleted for 30 days/);
  act(() => renderer!.root.findAll((n) => (n.type as unknown) === "Button").find((n) => n.props.title === "Read the full privacy policy")!.props.onPress());
  expect(openURL).toHaveBeenCalledWith("https://shimizu-technology.com/hafa-baby/privacy");
});
it("says location comes out of videos only on a build that takes it out, and that older videos may keep theirs", async () => {
  account.current = null;
  cleans.value = true;
  await act(async () => { renderer = create(<Privacy />); });
  expect(words()).toMatch(/We remove the hidden location and camera details from the photos and videos you add\. Videos added with an earlier version of the app may still have theirs\./);
  await act(async () => renderer!.unmount());
  cleans.value = false;
  await act(async () => { renderer = create(<Privacy />); });
  expect(words()).toMatch(/details from the photos you add\. We don’t remove them from videos\./);
});
