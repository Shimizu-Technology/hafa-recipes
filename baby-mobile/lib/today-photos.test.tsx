import { readFileSync } from "node:fs";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type RecordData, type TodayPhoto } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";

const mock = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), back: vi.fn(), toast: vi.fn(), params: { child: "mia" } as Record<string, string>,
  reduced: false as boolean | null, reader: false, readerListeners: new Set<(on: boolean) => void>(), appState: "active" as string, appListeners: new Set<(state: string) => void>(),
  read: null as null | (() => Promise<unknown[]>), fontScale: 1, width: 390, scrollToOffset: vi.fn(), share: vi.fn(async () => undefined),
  focus: null as null | ((on: boolean) => void), nav: null as null | { push: (name: string) => void; tab: (name: string) => void; back: () => void }, height: 844, insets: { left: 0, right: 0 }, mounts: 0, announce: vi.fn() }));
vi.mock("react-native", async () => {
  const { createElement, forwardRef, useEffect, useImperativeHandle } = await import("react");
  class Value { constructor(public value: number) {} setValue(value: number) { this.value = value; } stopAnimation() {} interpolate() { return this; } }
  // Every page is drawn, in order, so a test can see the whole list; scrolling it by hand is recorded.
  const FlatList = forwardRef(({ data, renderItem, keyExtractor, ...props }: any, ref) => {
    useImperativeHandle(ref, () => ({ scrollToOffset: mock.scrollToOffset }));
    // Each time it's drawn afresh, it opens at its initialScrollIndex.
    useEffect(() => { mock.mounts++; }, []);
    return createElement("FlatList", props, data.map((item: unknown, index: number) => createElement("Page", { key: keyExtractor(item) }, renderItem({ item, index }))));
  });
  return { View: "View", ScrollView: "ScrollView", Text: "Text", FlatList, Modal: "Modal", StatusBar: "StatusBar", Pressable: "Pressable", Platform: { OS: "ios" },
    AccessibilityInfo: {
      announceForAccessibility: mock.announce,
      isScreenReaderEnabled: vi.fn(() => Promise.resolve(mock.reader)),
      addEventListener: vi.fn((event: string, cb: (on: boolean) => void) => {
        if (event === "screenReaderChanged") mock.readerListeners.add(cb);
        return { remove: () => { mock.readerListeners.delete(cb); } };
      }),
    },
    AppState: {
      get currentState() { return mock.appState; },
      addEventListener: vi.fn((_event: string, cb: (state: string) => void) => {
        mock.appListeners.add(cb);
        return { remove: () => { mock.appListeners.delete(cb); } };
      }),
    },
    useWindowDimensions: () => ({ fontScale: mock.fontScale, width: mock.width, height: mock.height }),
    Animated: { View: "AnimatedView", Value } };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, ...mock.insets }) }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo-router", async () => {
  const { useEffect, useState } = await import("react");
  // The app's navigators, as React Navigation keeps them: the root stack (the tabs, then any page, sheet or modal pushed
  // over them), the tabs, and Today's own stack. Focus is read from their state, as `useIsFocused` reads it, and each
  // navigator tells its screens' "state" listeners after it changes. Today's screen is "index" in "(today)" in "(tabs)".
  const nav = { root: ["(tabs)"], tab: "(today)", sets: new Set<() => void>(), listening: new Set<{ level: number; run: () => void }>() };
  const focused = () => nav.root.at(-1) === "(tabs)" && nav.tab === "(today)";
  const states = [() => ({ index: 0, routes: [{ name: "index" }] }),
    () => { const routes = ["(today)", "tracker", "library", "ask"].map((name) => ({ name })); return { index: routes.findIndex((one) => one.name === nav.tab), routes }; },
    () => ({ index: nav.root.length - 1, routes: nav.root.map((name) => ({ name })) })];
  const screen = (level: number): any => ({ isFocused: focused, getState: states[level], getParent: () => level < 2 ? screens[level + 1] : undefined,
    addListener: (type: string, run: () => void) => {
      if (type !== "state") return () => undefined;
      const one = { level, run };
      nav.listening.add(one);
      return () => { nav.listening.delete(one); };
    } });
  const screens = [0, 1, 2].map(screen);
  const go = (level: number, change: () => void) => {
    change();
    nav.sets.forEach((set) => set());
    [...nav.listening].forEach((one) => { if (one.level === level) one.run(); });
  };
  mock.nav = { push: (name) => go(2, () => nav.root.push(name)), tab: (name) => go(1, () => { nav.tab = name; }), back: () => go(2, () => nav.root.pop()) };
  // Away behind a page pushed over the tabs, and back to Today.
  mock.focus = (on) => on ? go(2, () => { nav.root = ["(tabs)"]; nav.tab = "(today)"; }) : mock.nav!.push("photos");
  const useIsFocused = () => {
    const [, redraw] = useState(0);
    useEffect(() => { const set = () => redraw((n) => n + 1); nav.sets.add(set); return () => { nav.sets.delete(set); }; }, []);
    return focused();
  };
  return { router: { push: mock.push, back: mock.back }, useLocalSearchParams: () => mock.params, useIsFocused, useNavigation: () => screens[0], useFocusEffect: (run: () => void) => {
    const on = useIsFocused();
    useEffect(() => on ? run() : undefined, [run, on]);
  } };
});
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("./use-events", () => ({ allPages: async (read: (page: object) => unknown) => { read({}); return mock.read ? await mock.read() : []; } }));
vi.mock("./use-care-summary", () => ({ useDeleted: () => new Set<string>() }));
vi.mock("@/components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("../components/motion", async () => {
  const actual = await vi.importActual<typeof import("../components/motion")>("../components/motion");
  return { ...actual, useReducedMotion: () => mock.reduced };
});
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("../lib/files", () => ({ openAttachment: mock.share }));
const ui = vi.hoisted(() => ({ Button: "Button", Copy: "Copy", Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Screen: "Screen", Row: "Row",
  radii: { tile: 22, card: 24 }, space: { gutter: 16 }, tap: () => undefined, fonts: {}, typeScale: { subhead: {}, headline: {}, footnote: {} },
  useColors: () => ({ surface: "#fff", soft: "#eee", addFill: "#a55", scrim: "#0006", muted: "#777", accentText: "#a55", border: "#ddd" }),
  useClosingToast: () => mock.toast, useToast: () => mock.toast }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
import { TodayPhotoStrip, useTodayPhotoStrip, cardHeight, doorWords, pageWidth, photoHeight, sheetsOverToday, turnMs } from "../components/today-photos";
import ChooseTodayPhotos from "../app/today-photos";
import { canShow, pendingShares, canChangeToday, listWith, legacyTodayPhotos, momentLine, onlyParent, pendingStatus, roomOnToday, todayFull, uploadingCaption, waitingFor, withChosen, withLanded } from "./today-photos";
import { bootstrapChildren, mergeChildToday, withSavedChild } from "./child-today";
import { ApiError } from "./api";
import { SavedNotKept, changeTodayPhotos, changedBabies, useShowOnToday, useTodayPhotos } from "./use-today-photos";
import { stillThere } from "./use-gallery";
import { forgetAttachmentTypes, rememberAttachmentType } from "./concerns";
const stillThereForTest = (read: BabyRecord[], state: any) => stillThere(read, new Set(), state);

let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: BabyRecord["kind"], data: RecordData): BabyRecord => ({ id, kind, title: id, body: "", child_id: "mia",
  occurred_at: "2026-12-01T00:00:00Z", data: { ...data, attachment_ids: [`${id}-file`] }, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
// A moment shown to caregivers, a milestone, a parent-only journal entry, and a visit's paper.
const rows = [row("moment", "journal", { moment: true, caregivers: true }), row("milestone", "milestone", {}), row("journal", "journal", {}),
  row("visit", "event", { category: "appointment" })];
const pick = (...ids: string[]): TodayPhoto[] => ids.map((id) => ({ id: `${id}-file`, child: "mia" }));
/** The API's answer to a save: her list with each baby that was sent replaced, merged as it does (#1021). */
const answered = (profile: any, { today_photos_by_child: babies = {}, ...change }: any) => ({ ...profile, ...change,
  today_photos: Object.entries(babies).reduce((list: TodayPhoto[], [child, ids]) => listWith(list, child, ids as string[]), profile.today_photos ?? []) });
function setup(role: "parent" | "caregiver", chosen: TodayPhoto[], read: BabyRecord[] = rows) {
  const state = { ...emptyState(), bootstrap: { generation: 1, profile: { timezone: "Pacific/Guam", display_name: "", ai_consent: false, today_photos: chosen },
    children: [{ id: "mia", name: "Mia", space_id: "fam" }],
    spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role, generation: 1, access_version: 1 }] } } as any;
  mock.read = async () => read;
  const account: any = { owner: "owner", state, records: [], current: () => true, latest: () => account.state, getToken: vi.fn(async () => "token"),
    online: true, syncing: false, changeTick: 0, bootstrapFresh: () => true,
    commit: vi.fn(async (change: (s: any) => any) => { account.state = change(account.state); }),
    api: { records: vi.fn(), attachment: vi.fn(async (id: string) => ({ id, mime_type: id.endsWith("-pdf") ? "application/pdf" : "image/jpeg" })), lease: () => 1, assertLease: () => undefined, attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}),
      profile: vi.fn(async (change: any) => answered(account.state.bootstrap.profile, change)) } };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
/** Today's pages, in her order. */
const pages = () => all("Pressable").filter((n) => n.props.accessibilityHint === "Opens it full screen");
/** Each page's first picture: the small one, or a file still on this phone. */
const thumbs = () => pages().map((n) => n.findAll((one) => String(one.type) === "Image")[0]);
/** Today's photos, in her order. */
const shown = () => thumbs().map((n) => n.props.source.uri.replace("https://api/", "").replace("?size=thumb", ""));
const thumbOf = (id: string) => thumbs().find((n) => n.props.source.uri.includes(id))!;
/** The page she's on: the one VoiceOver reads. */
const current = () => pages().find((n) => !n.props.accessibilityElementsHidden)!;
const pager = () => renderer!.root.find((n) => n.props.testID === "today-pager");
/** She swipes to a page and it settles there. */
const swipeTo = (page: number) => act(async () => { pager().props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: page * pageWidth(390) } } }); });
/** The line under the photo, and the "1 of 5" badge. */
const line = () => all("Text").find((n) => n.props.numberOfLines === 1)!.props.children;
const badge = () => all("Text").find((n) => /^\d+ of \d+$/.test(String(n.props.children)))?.props.children;
const room = cardHeight(358, 844);
/** Today, with the strip for one baby; switching babies draws the same strip again, as Today does. */
const Today = ({ child = "mia" }: { child?: string }) => <View><TodayPhotoStrip childId={child} /><Below /></View>;
const View = "View" as any, Below = "Below" as any;
async function mount(node: React.ReactElement) { await act(async () => { renderer = create(node); }); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); forgetAttachmentTypes(); mock.focus?.(true); mock.params = { child: "mia" }; mock.reduced = false; mock.reader = false; mock.readerListeners.clear(); mock.appState = "active"; mock.appListeners.clear(); mock.fontScale = 1; mock.width = 390;
  mock.height = 844; mock.insets = { left: 0, right: 0 }; mock.mounts = 0; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("with none chosen, a caregiver sees nothing, and nothing is read", async () => {
  setup("caregiver", []);
  await mount(<Today />);
  expect(renderer!.root.findAll((n) => n.props.testID === "today-photos")).toHaveLength(0);
  expect(mock.baby.api.records).not.toHaveBeenCalled();
});
it("keeps a fixed room from the first draw, so nothing under it moves as the photos arrive", async () => {
  setup("parent", pick("moment", "milestone"));
  let land!: (value: BabyRecord[]) => void;
  mock.read = () => new Promise((resolve) => { land = resolve; });
  // Drawn synchronously, before the read or the token: the room is already there, with one empty card holding the place.
  act(() => { renderer = create(<Today />); });
  const slot = () => renderer!.root.find((n) => n.props.testID === "today-photos").props.style.height;
  expect(slot()).toBe(room);
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Below")[0], async () => { land(rows); },
    { ignore: ["Image", "PressTarget", "Pressable", "Icon", "Copy", "FlatList", "Page", "View", "Text"] });
  expect(slot()).toBe(room);
  expect(shown()).toEqual(["moment-file", "milestone-file"]);
});
it("captions a card with its entry's title, or its day when it has none", async () => {
  const { captionFor } = await import("./today-photos");
  expect(captionFor({ kind: "journal", title: "Week 39 walk", occurred_at: "2026-12-09T00:00:00Z" }, "Pacific/Guam")).toBe("Week 39 walk");
  // An untitled journal entry stores "Journal entry", which says nothing on a photo.
  expect(captionFor({ kind: "journal", title: "Journal entry", occurred_at: "2026-12-09T00:00:00Z" }, "Pacific/Guam")).toBe("December 9, 2026");
  expect(captionFor({ kind: "milestone", title: " ", occurred_at: "2026-12-09T00:00:00Z" }, "Pacific/Guam")).toBe("December 9, 2026");
});
it("puts the moment's own line under its photo: its title, or its words' first line, or nothing", () => {
  expect(momentLine({ kind: "journal", title: "Week 39 walk", body: "Long walk\nby the beach" })).toBe("Week 39 walk");
  expect(momentLine({ kind: "journal", title: "Journal entry", body: "\n  Long walk  \nby the beach" })).toBe("Long walk");
  expect(momentLine({ kind: "milestone", title: " ", body: "" })).toBe("");
});
it("is one photo across the page, 4:3, and always the same room", () => {
  // Inside the page's 16pt gutters, as Screen lays it out, and no wider than its 720pt column.
  expect(pageWidth(390)).toBe(358);
  expect(photoHeight(358, 844)).toBe(269);
  expect(cardHeight(358, 844)).toBe(269 + 14 + 44);
  expect(pageWidth(1024)).toBe(688);
});
it("never taller than about a third of the screen: whole 4:3 on an iPhone, a little shorter on an SE, and never filling landscape or an iPad (review, Dec 11)", () => {
  // iPhone 16 and Pro Max: the whole 4:3.
  expect(photoHeight(pageWidth(390), 844)).toBe(269);
  expect(photoHeight(pageWidth(430), 932)).toBe(299);
  // iPhone SE: trimmed to a third of its height.
  expect(photoHeight(pageWidth(375), 667)).toBe(227);
  // Landscape, inside the notch's sides, and an iPad: never the 574pt card.
  expect(pageWidth(844, 94)).toBe(688);
  expect(pageWidth(700, 94)).toBe(574);
  expect(photoHeight(pageWidth(844, 94), 390)).toBe(133);
  expect(photoHeight(pageWidth(1024), 1366)).toBe(464);
});
it("fits inside the safe area's sides, and opens again on her photo when the screen turns (review, Dec 11)", async () => {
  setup("parent", pick("milestone", "moment", "journal"));
  await mount(<Today />);
  const width = () => current().props.style({ pressed: false }).width, slot = () => renderer!.root.find((n) => n.props.testID === "today-photos").props.style.height;
  expect(width()).toBe(358);
  await swipeTo(2);
  const drawn = mock.mounts;
  // Turned to landscape, with the sensor housing's inset on each side.
  mock.width = 700; mock.height = 390; mock.insets = { left: 47, right: 47 };
  await act(async () => { renderer!.update(<Today />); });
  expect(width()).toBe(574);
  expect(slot()).toBe(cardHeight(574, 390));
  // Drawn afresh at the new width, on the photo she was on, so it isn't left between two pages.
  expect(mock.mounts).toBe(drawn + 1);
  expect(pager().props.initialScrollIndex).toBe(2);
  expect(pager().props.getItemLayout(null, 2)).toEqual({ length: 574, offset: 1148, index: 2 });
});
it("swipes sideways through her photos in her order, with dots, a badge and each one's line, and nothing under it moves (Kami, Dec 11)", async () => {
  const titled = (id: string, title: string, body = "") => ({ ...row(id, "milestone", {}), title, body });
  setup("parent", pick("milestone", "moment", "journal", "p4", "p5"), [rows[0], rows[1], { ...rows[2], title: "Journal entry", body: "First bath\nShe loved it" },
    titled("p4", ""), titled("p5", "Grandma's visit")]);
  await mount(<Today />);
  expect(shown()).toEqual(["milestone-file", "moment-file", "journal-file", "p4-file", "p5-file"]);
  expect(current().props.accessibilityLabel).toBe("milestone, photo 1 of 5");
  expect(badge()).toBe("1 of 5");
  expect(line()).toBe("milestone");
  expect(all("View").filter((n) => n.props.style?.borderRadius === 3)).toHaveLength(5);
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Below")[0], () => swipeTo(2),
    { fixed: (n) => n.props.testID === "today-photos" });
  expect(current().props.accessibilityLabel).toBe("December 1, 2026, photo 3 of 5");
  expect(badge()).toBe("3 of 5");
  // An untitled journal entry: the first line of its words.
  expect(line()).toBe("First bath");
  // No title and no words: nothing under it but Photos ›.
  await swipeTo(3);
  expect(line()).toBe("");
  await swipeTo(4);
  expect(line()).toBe("Grandma's visit");
});
describe("Gentle auto-turn on Today's big photo (Leon, Dec 11, after build 77)", () => {
  const setApp = (state: string) => act(async () => { mock.appState = state; mock.appListeners.forEach((cb) => cb(state)); });
  const setReader = (on: boolean) => act(async () => { mock.reader = on; mock.readerListeners.forEach((cb) => cb(on)); });

  it("advances every 8 seconds with paging animation, keeps dots, badge and caption in sync, loops at the end, and never announces to VoiceOver", async () => {
    vi.useFakeTimers();
    setup("parent", pick("milestone", "moment", "journal"));
    await mount(<Today />);
    const side = pageWidth(390);
    expect(turnMs).toBe(8000);
    expect(badge()).toBe("1 of 3");
    expect(line()).toBe("milestone");
    // Before 8s: still on photo 1.
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs - 100); });
    expect(badge()).toBe("1 of 3");
    expect(mock.scrollToOffset).not.toHaveBeenCalled();
    // At 8s: advances to photo 2 without moving anything below.
    await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Below")[0],
      async () => { await vi.advanceTimersByTimeAsync(100); }, { fixed: (n) => n.props.testID === "today-photos" });
    expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: side, animated: true });
    expect(badge()).toBe("2 of 3");
    expect(line()).toBe("moment");
    expect(current().props.accessibilityLabel).toBe("moment, photo 2 of 3");
    expect(mock.announce).not.toHaveBeenCalled();
    // At 16s: photo 3; at 24s: loops back to photo 1.
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: side * 2, animated: true });
    expect(badge()).toBe("3 of 3");
    expect(line()).toBe("journal");
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: 0, animated: true });
    expect(badge()).toBe("1 of 3");
    expect(line()).toBe("milestone");
    expect(mock.announce).not.toHaveBeenCalled();
  });

  it("stops for the rest of the visit on any touch, scroll begin, tap or long press, and restarts on re-focus or returning to foreground", async () => {
    vi.useFakeTimers();
    setup("parent", pick("milestone", "moment", "journal"));
    await mount(<Today />);
    // Touch stops auto-turn for the rest of the visit.
    await act(async () => { pager().props.onTouchStart(); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 3); });
    expect(badge()).toBe("1 of 3");
    expect(mock.scrollToOffset).not.toHaveBeenCalled();
    // Leaving Today and returning restarts it.
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(badge()).toBe("2 of 3");
    // Scroll begin stops it again.
    await act(async () => { pager().props.onScrollBeginDrag(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("2 of 3");
    // Backgrounding and returning to foreground restarts it.
    await setApp("background");
    expect(vi.getTimerCount()).toBe(0);
    await setApp("active");
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(badge()).toBe("3 of 3");
    // Tap stops it even after the viewer closes.
    await act(async () => { current().props.onPress(); });
    await act(async () => { renderer!.root.find((n) => n.props.accessibilityLabel === "Close").props.onPress(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("3 of 3");
    // Long press also stops it even after peek closes.
    await act(async () => { mock.focus!(false); mock.focus!(true); });
    await act(async () => { current().props.onLongPress(); });
    await act(async () => { renderer!.root.find((n) => String(n.type) === "ActionSheet").props.onClose(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("3 of 3");
  });

  it("opens the second photo from VoiceOver's double tap on it, and stays stopped after the viewer closes (review, #1265)", async () => {
    vi.useFakeTimers();
    setup("parent", pick("milestone", "moment", "journal"));
    await mount(<Today />);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(badge()).toBe("2 of 3");
    await act(async () => { pages()[1].props.onAccessibilityTap(); });
    const viewer = renderer!.root.find((n) => n.props.testID === "photo-viewer");
    expect(viewer.props.initialScrollIndex).toBe(1);
    expect(viewer.props.data[1].key).toBe("moment-file");
    await act(async () => { renderer!.root.find((n) => n.props.accessibilityLabel === "Close").props.onPress(); });
    expect(renderer!.root.findAll((n) => n.props.testID === "photo-viewer")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 3); });
    expect(badge()).toBe("2 of 3");
    expect(mock.scrollToOffset).toHaveBeenCalledTimes(1);
  });

  it("is off when Reduce Motion or a screen reader is on, and stops immediately when a screen reader turns on", async () => {
    vi.useFakeTimers();
    mock.reduced = true;
    setup("parent", pick("milestone", "moment"));
    await mount(<Today />);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 3); });
    expect(badge()).toBe("1 of 2");
    expect(mock.scrollToOffset).not.toHaveBeenCalled();
    // Screen reader initially on.
    await act(async () => renderer?.unmount());
    mock.reduced = false;
    mock.reader = true;
    await mount(<Today />);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 3); });
    expect(badge()).toBe("1 of 2");
    // Screen reader turns off -> resumes; turns back on mid-timer -> clears immediately.
    await setReader(false);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await setReader(true);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("1 of 2");
  });

  it("is off with 1 photo, while uploading, while peek or viewer is open, and while removal or SavedNotKept is mid-change", async () => {
    vi.useFakeTimers();
    const account = setup("parent", pick("milestone"));
    await mount(<Today />);
    // 1 photo: never turns, no timer.
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 3); });
    expect(mock.scrollToOffset).not.toHaveBeenCalled();
    // 2 photos, viewer opened via accessibility action (not a touch): pauses while open, resumes when closed.
    await act(async () => renderer?.unmount());
    const account2 = setup("parent", pick("milestone", "moment", "journal"));
    await mount(<Today />);
    await act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "open" } }); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("1 of 3");
    await act(async () => { renderer!.root.find((n) => n.props.accessibilityLabel === "Close").props.onPress(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(badge()).toBe("2 of 3");
    // Peek open pauses auto-turn too.
    await act(async () => { current().props.onLongPress(); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("2 of 3");
    await act(async () => { renderer!.root.find((n) => String(n.type) === "ActionSheet").props.onClose(); });
    await act(async () => { mock.focus!(false); mock.focus!(true); });
    // Uploading photo: off while waiting.length > 0.
    account2.state = { ...account2.state, todayPending: [{ record: "new", child: "mia" }],
      outbox: [{ id: "s1", type: "save", generation: 1, record: { ...row("new", "journal", { moment: true }), data: { moment: true } },
        files: [{ id: "f1", uri: "file:///f1.jpg", name: "f1.jpg", mime_type: "image/jpeg" }] }] };
    await act(async () => { renderer!.update(<Today />); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(badge()).toBe("1 of 4");
    // Upload done -> back to saved photos; start a removal (mid-change) -> off while in flight and after SavedNotKept.
    account2.state = { ...account2.state, todayPending: [], outbox: [] };
    await act(async () => { renderer!.update(<Today />); });
    let finish!: () => void;
    account2.api.profile = vi.fn((change: any) => new Promise((resolve) => { finish = () => resolve(answered(account2.state.bootstrap.profile, change)); }));
    account2.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
    await act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "Remove from Today" } }); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(mock.scrollToOffset).toHaveBeenCalledTimes(1);
    // API accepts, commit fails -> SavedNotKept -> stays off while unkept.
    await act(async () => { finish(); });
    await act(async () => undefined);
    await act(async () => { renderer!.update(<Today />); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(mock.scrollToOffset).toHaveBeenCalledTimes(1);
    void account;
  });

  it("clears timers on blur, AppState background, child switch and unmount with no leak", async () => {
    vi.useFakeTimers();
    const account = setup("parent", [...pick("milestone", "moment"), { id: "moment-file", child: "leo" }, { id: "journal-file", child: "leo" }]);
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    await mount(<Today />);
    expect(vi.getTimerCount()).toBe(1);
    // Blur clears timer.
    await act(async () => { mock.focus!(false); });
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 2); });
    expect(mock.scrollToOffset).not.toHaveBeenCalled();
    // Refocus starts exactly 1 timer.
    await act(async () => { mock.focus!(true); });
    expect(vi.getTimerCount()).toBe(1);
    // AppState background clears timer.
    await setApp("background");
    expect(vi.getTimerCount()).toBe(0);
    await setApp("active");
    expect(vi.getTimerCount()).toBe(1);
    // Switching child clears Mia's timer and leaves at most 1 timer for Leo (no duplicate/leak).
    await act(async () => { renderer!.update(<Today child="leo" />); });
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
    // Unmount clears every timer.
    await act(async () => { renderer!.unmount(); renderer = undefined; });
    expect(vi.getTimerCount()).toBe(0);
  });
});
it("gives VoiceOver each page's label and actions to open it and move on, without the slide under Reduce Motion", async () => {
  mock.reduced = true;
  setup("parent", pick("milestone", "moment", "journal"));
  await mount(<Today />);
  // Only the page she's on is read; the others wait off to the side.
  expect(pages().filter((n) => !n.props.accessibilityElementsHidden)).toHaveLength(1);
  // The peek's own actions too, as the album's tiles offer them.
  expect(current().props.accessibilityActions.map((one: { name: string }) => one.name)).toEqual(["activate", "open", "next", "Remove from Today", "Share", "Open entry"]);
  await act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "next" } }); });
  expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: pageWidth(390), animated: false });
  expect(current().props.accessibilityLabel).toBe("moment, photo 2 of 3");
  // She's told where she is now.
  expect(mock.announce).toHaveBeenLastCalledWith("moment, photo 2 of 3");
  expect(current().props.accessibilityActions.map((one: { name: string }) => one.name)).toEqual(["activate", "open", "next", "previous", "Remove from Today", "Share", "Open entry"]);
  await act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "open" } }); });
  expect(renderer!.root.find((n) => n.props.testID === "photo-viewer").props.initialScrollIndex).toBe(1);
  // With motion on, it slides.
  mock.reduced = false;
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "previous" } }); });
  expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: 0, animated: true });
  expect(mock.announce).toHaveBeenLastCalledWith("milestone, photo 1 of 3");
});
it("lets VoiceOver Share, Open entry and Remove from Today from the photo itself (review, Dec 11)", async () => {
  const account = setup("parent", pick("milestone", "moment"));
  await mount(<Today />);
  const act11y = (name: string) => act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: name } }); });
  await act11y("Share");
  expect(mock.share).toHaveBeenCalledWith(account.api, "milestone-file", account.getToken, "owner", account.current);
  await act11y("Open entry");
  expect(mock.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: "milestone" }) }));
  expect(all("Modal")).toHaveLength(0);
  await act11y("Remove from Today");
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["moment-file"]);
  expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["moment-file"] } }, 1);
});
it("opens the photo she taps full screen, at that photo, and Photos › opens her album, Photos & papers (Kami, Dec 11; #909)", async () => {
  setup("parent", pick("milestone", "moment", "journal"));
  await mount(<Today />);
  expect(all("Modal")).toHaveLength(0);
  await swipeTo(2);
  await act(async () => { current().props.onPress(); });
  const viewer = renderer!.root.find((n) => n.props.testID === "photo-viewer");
  expect(viewer.props.initialScrollIndex).toBe(2);
  expect(viewer.props.data.map((one: { key: string }) => one.key)).toEqual(["milestone-file", "moment-file", "journal-file"]);
  expect(mock.push).not.toHaveBeenCalled();
  await act(async () => { all("PressTarget").find((n) => n.props.accessibilityLabel === "Photos & papers")!.props.onPress(); });
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: "mia" } });
});
it("loads the whole photo on the page she's on and the next one, and small pictures elsewhere", async () => {
  setup("parent", pick("milestone", "moment", "journal", "p4"), [...rows, row("p4", "milestone", {})]);
  await mount(<Today />);
  const whole = () => pages().map((page) => page.findAll((n) => String(n.type) === "Image").slice(1).map((n) => n.props.source.uri));
  expect(whole()).toEqual([["https://api/milestone-file"], ["https://api/moment-file"], [], []]);
  await swipeTo(2);
  expect(whole()).toEqual([[], [], ["https://api/journal-file"], ["https://api/p4-file"]]);
  expect(all("Image").every((n) => n.props.cachePolicy === "memory" && !n.props.source.cacheKey.includes("token"))).toBe(true);
});
it("long-press peeks as the album does, with Remove from Today, Share and Open entry", async () => {
  const account = setup("parent", pick("milestone", "moment"));
  await mount(<Today />);
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  expect(current().props.delayLongPress).toBe(350);
  await act(async () => { current().props.onLongPress(); });
  expect(sheet().props.visible).toBe(true);
  expect(sheet().props.title).toBe("milestone");
  expect(sheet().props.actions.map((one: { title: string }) => one.title)).toEqual(["Remove from Today", "Share", "Open entry"]);
  // Its picture opens the photo full screen.
  await act(async () => { sheet().props.preview.onPress(); });
  expect(renderer!.root.find((n) => n.props.testID === "photo-viewer").props.initialScrollIndex).toBe(0);
  await act(async () => { sheet().props.actions[1].onPress(); });
  expect(mock.share).toHaveBeenCalledWith(account.api, "milestone-file", account.getToken, "owner", account.current);
  await act(async () => { sheet().props.actions[2].onPress(); });
  expect(mock.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: "milestone" }) }));
  await act(async () => { sheet().props.actions[0].onPress(); });
  await act(async () => { renderer!.update(<Today />); });
  expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["moment-file"] } }, 1);
  expect(mock.toast).toHaveBeenLastCalledWith("Removed from Today.");
  expect(shown()).toEqual(["moment-file"]);
});
it("takes a photo off Today from the peek at once, puts it back if the write fails, and sends one write for a double tap (review, Dec 11)", async () => {
  const account = setup("parent", pick("milestone", "moment"));
  let answer!: (ok: boolean) => void;
  account.api.profile.mockImplementation((change: any) => new Promise((resolve, reject) => {
    answer = (ok) => ok ? resolve(answered(account.state.bootstrap.profile, change)) : reject(new Error("No signal."));
  }));
  await mount(<Today />);
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  await act(async () => { current().props.onLongPress(); });
  const remove = sheet().props.actions[0];
  await act(async () => { remove.onPress(); remove.onPress(); });
  // Gone, and she's told, before the API has answered.
  expect(shown()).toEqual(["moment-file"]);
  expect(mock.toast).toHaveBeenCalledTimes(1);
  expect(mock.toast).toHaveBeenLastCalledWith("Removed from Today.");
  expect(account.api.profile).toHaveBeenCalledTimes(1);
  await act(async () => { answer(false); });
  await act(async () => undefined);
  expect(mock.toast).toHaveBeenLastCalledWith(expect.stringMatching(/^Today didn’t change\./));
  expect(shown()).toEqual(["milestone-file", "moment-file"]);
  // She stays on the photo she moved to while it was gone.
  expect(current().props.accessibilityLabel).toBe("moment, photo 2 of 2");
  // Once it's back, it can be taken off again.
  await act(async () => { pages()[0].props.onLongPress(); });
  expect(sheet().props.title).toBe("milestone");
  await act(async () => { sheet().props.actions[0].onPress(); });
  expect(account.api.profile).toHaveBeenCalledTimes(2);
  await act(async () => { answer(true); });
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["moment-file"]);
});
it("keeps a photo off Today when the API took it off but this phone couldn't save that, and sends no stale list after (review, Dec 11)", async () => {
  const account = setup("parent", pick("milestone", "moment"));
  let server = account.state.bootstrap.profile;
  account.api.profile = vi.fn(async (change: any) => (server = answered(server, change)));
  // The API saves it; this phone's own save of the answer fails.
  account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
  await mount(<Today />);
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  await act(async () => { current().props.onLongPress(); });
  await act(async () => { sheet().props.actions[0].onPress(); });
  await act(async () => undefined);
  expect(server.today_photos).toEqual(pick("moment"));
  expect(mock.toast).toHaveBeenLastCalledWith(new SavedNotKept().message);
  expect(mock.toast).not.toHaveBeenCalledWith(expect.stringMatching(/^Today didn’t change/));
  expect(shown()).toEqual(["moment-file"]);
  // Her next change builds on what the API saved, never this phone's stale list with the first one back in it.
  await act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "Remove from Today" } }); });
  await act(async () => { renderer!.update(<Today />); });
  expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: [] } }, 1);
  expect(account.state.bootstrap.profile.today_photos).toEqual([]);
});
it("shares one at a time, greyed and saying so while one is going, and free again once it settles, even if it failed (review, Dec 11)", async () => {
  const account = setup("parent", pick("milestone", "moment"));
  const answers: ((ok: boolean) => void)[] = [];
  const later = () => new Promise<undefined>((resolve, reject) => { answers.push((ok) => ok ? resolve(undefined) : reject(new Error("No signal."))); });
  mock.share.mockImplementationOnce(later).mockImplementationOnce(later);
  await mount(<Today />);
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  const shareRow = () => sheet().props.actions.find((one: { title: string }) => one.title === "Share");
  const voShare = () => act(async () => { current().props.onAccessibilityAction({ nativeEvent: { actionName: "Share" } }); });
  await voShare();
  await voShare();
  expect(mock.share).toHaveBeenCalledTimes(1);
  expect(mock.toast).toHaveBeenLastCalledWith("Still working on the last one. Try again in a moment.");
  await act(async () => { current().props.onLongPress(); });
  expect(shareRow().disabled).toBe(true);
  await act(async () => { answers[0](false); });
  expect(mock.toast).toHaveBeenLastCalledWith("No signal.");
  expect(shareRow().disabled).toBe(false);
  await act(async () => { shareRow().onPress(); });
  expect(mock.share).toHaveBeenCalledTimes(2);
  await act(async () => { answers[1](true); });
  expect(shareRow().disabled).toBe(false);
  expect(mock.share).toHaveBeenLastCalledWith(account.api, "milestone-file", account.getToken, "owner", account.current);
});
it("peeks again after the pager is drawn afresh mid-swipe, as when a photo goes (review, Dec 11)", async () => {
  const account = setup("parent", pick("milestone", "moment", "journal"));
  await mount(<Today />);
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  await act(async () => { pager().props.onScrollBeginDrag(); });
  const before = mock.mounts;
  // A photo goes while her finger is down: the list is drawn again and never ends that drag.
  account.state = { ...account.state, removed: ["fam:moment"] };
  await act(async () => { renderer!.update(<Today />); });
  expect(mock.mounts).toBe(before + 1);
  await act(async () => { current().props.onLongPress(); });
  expect(sheet().props.visible).toBe(true);
});
it("doesn't peek while she's swiping, and settles on the page a slow drag ends on (review, Dec 11)", async () => {
  setup("parent", pick("milestone", "moment", "journal"));
  await mount(<Today />);
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  await act(async () => { pager().props.onScrollBeginDrag(); });
  await act(async () => { current().props.onLongPress(); });
  expect(sheet().props.visible).toBe(false);
  // Let go without a flick: no momentum follows on Android, so the drag's own end settles the page.
  await act(async () => { pager().props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: 2 * pageWidth(390) }, velocity: { x: 0 } } }); });
  expect(current().props.accessibilityLabel).toBe("journal, photo 3 of 3");
  await act(async () => { current().props.onLongPress(); });
  expect(sheet().props.visible).toBe(true);
  // A flick: still moving until its momentum ends.
  await act(async () => { sheet().props.onClose(); });
  await act(async () => { pager().props.onScrollBeginDrag(); });
  await act(async () => { pager().props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: 1.6 * pageWidth(390) }, velocity: { x: -1.2 } } }); });
  await act(async () => { pager().props.onMomentumScrollBegin(); });
  await act(async () => { current().props.onLongPress(); });
  expect(sheet().props.visible).toBe(false);
  await act(async () => { pager().props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: pageWidth(390) } } }); });
  expect(current().props.accessibilityLabel).toBe("moment, photo 2 of 3");
});
it("swipes only when there's more than one, with a badge that reads over any photo (review, Dec 11)", async () => {
  const account = setup("parent", pick("milestone", "moment"));
  await mount(<Today />);
  expect(pager().props.scrollEnabled).toBe(true);
  expect(all("View").find((n) => n.props.pointerEvents === "none")!.props.style.backgroundColor).toBe("rgba(0,0,0,0.6)");
  account.state = { ...account.state, removed: ["fam:moment"] };
  await act(async () => { renderer!.update(<Today />); });
  expect(pager().props.scrollEnabled).toBe(false);
});
it("keeps the line under the photo to VoiceOver only when it says more than the photo's label, and measures it again at a new text size (review, Dec 11)", async () => {
  setup("parent", pick("milestone", "journal"), [rows[1], { ...rows[2], title: "Journal entry", body: "First bath" }]);
  await mount(<Today />);
  const text = () => all("Text").find((n) => n.props.numberOfLines === 1)!;
  // The milestone's title is its label already.
  expect(text().props.accessibilityElementsHidden).toBe(true);
  expect(text().props.importantForAccessibility).toBe("no");
  await swipeTo(1);
  expect(current().props.accessibilityLabel).toBe("December 1, 2026, photo 2 of 2");
  expect(text().props.accessibilityElementsHidden).toBeUndefined();
  const before = text();
  mock.fontScale = 1.3;
  await act(async () => { renderer!.update(<Today />); });
  expect(text()).not.toBe(before);
});
it("lets a peek go when its photo is taken back while it's open", async () => {
  const account = setup("parent", pick("journal", "milestone"));
  await mount(<Today />);
  await act(async () => { current().props.onLongPress(); });
  account.state = { ...account.state, removed: ["fam:journal"] };
  await act(async () => { renderer!.update(<Today />); });
  expect(renderer!.root.find((n) => String(n.type) === "ActionSheet").props.visible).toBe(false);
});
it("keeps her on her photo when another is taken back, and moves to the next when hers is", async () => {
  const account = setup("parent", pick("moment", "journal", "milestone"));
  await mount(<Today />);
  await swipeTo(2);
  expect(current().props.accessibilityLabel).toBe("milestone, photo 3 of 3");
  // A partner moves the journal entry to Just me: it leaves at once, and she stays on the milestone.
  account.state = { ...account.state, removed: ["fam:journal"] };
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["moment-file", "milestone-file"]);
  expect(current().props.accessibilityLabel).toBe("milestone, photo 2 of 2");
  expect(pager().props.initialScrollIndex).toBe(1);
  // Now hers goes: the one before it takes its place at the end.
  account.state = { ...account.state, removed: ["fam:journal", "fam:milestone"] };
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => undefined);
  expect(shown()).toEqual(["moment-file"]);
  expect(current().props.accessibilityLabel).toBe("moment");
  expect(badge()).toBeUndefined();
});
it("moves to the next photo, not past it, when hers goes after others before it went (review, Dec 11)", async () => {
  const titled = (id: string) => ({ ...row(id, "milestone", {}), title: id.toUpperCase() });
  const account = setup("parent", pick("a", "b", "c", "d", "e"), ["a", "b", "c", "d", "e"].map(titled));
  await mount(<Today />);
  await swipeTo(2);
  expect(current().props.accessibilityLabel).toBe("C, photo 3 of 5");
  // A partner takes A and B off: she stays on C, now first.
  account.state = { ...account.state, removed: ["fam:a", "fam:b"] };
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => undefined);
  expect(current().props.accessibilityLabel).toBe("C, photo 1 of 3");
  // Then C: D takes its place, not E.
  account.state = { ...account.state, removed: ["fam:a", "fam:b", "fam:c"] };
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => undefined);
  expect(current().props.accessibilityLabel).toBe("D, photo 1 of 2");
});
it("never shows a caregiver a parent's own photo, a paper, or one that's been deleted", async () => {
  // A copy of her choices from when she could see them all; the journal entry is the parents' alone, the diaper is deleted.
  setup("caregiver", [...pick("journal", "visit", "gone"), ...pick("moment")]);
  await mount(<Today />);
  expect(shown()).toEqual(["moment-file"]);
  // Every one gone: the same room, with a way to choose again, and no photo asked for.
  setup("caregiver", pick("journal", "visit"));
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => undefined);
  expect(shown()).toEqual([]);
  expect(all("Copy")[0].props.children).toBe("Choose photos for Today");
});
it("skips a photo whose file won't open, quietly", async () => {
  setup("parent", pick("moment", "milestone"));
  await mount(<Today />);
  await act(async () => { thumbOf("moment-file").props.onError(); });
  expect(shown()).toEqual(["milestone-file"]);
});
it("tries a photo that failed again once the phone is back online, or Today is back in front (#1021)", async () => {
  const account = setup("parent", pick("moment", "milestone"));
  await mount(<Today />);
  // No signal: it won't load, so it leaves the stack.
  account.online = false;
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => { thumbOf("moment-file").props.onError(); });
  expect(shown()).toEqual(["milestone-file"]);
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Below")[0], async () => {
    account.online = true;
    renderer!.update(<Today />);
  }, { fixed: (n) => n.props.testID === "today-photos" });
  expect(shown()).toEqual(["moment-file", "milestone-file"]);
  // Failed while she was elsewhere in the app: back on Today, it's tried again.
  await act(async () => { thumbOf("moment-file").props.onError(); });
  await act(async () => { mock.focus!(false); });
  expect(shown()).toEqual(["milestone-file"]);
  await act(async () => { mock.focus!(true); });
  expect(shown()).toEqual(["moment-file", "milestone-file"]);
});
it("tries a photo that failed again when a new token comes (#1021)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const account = setup("parent", pick("moment", "milestone", "journal"));
  await mount(<Today />);
  // Its token ran out while it loaded: it leaves, and she swipes through the other two.
  await act(async () => { thumbOf("journal-file").props.onError(); });
  expect(shown()).not.toContain("journal-file");
  // Turning the page asks for a fresh token once the last has lapsed, and with it the photo is tried again.
  account.getToken.mockResolvedValue("token-2");
  vi.setSystemTime(Date.now() + 60_000);
  await swipeTo(1);
  expect(shown()).toContain("journal-file");
  expect(thumbOf("journal-file").props.source.headers.Authorization).toBe("Bearer token-2");
});
it("offers a journal photo from before the baby had a profile, on no baby", async () => {
  const unassigned = { ...row("early", "journal", {}), child_id: null, space_id: "mine" } as BabyRecord;
  setup("parent", [], [unassigned, ...rows]);
  await mount(<ChooseTodayPhotos />);
  expect(all("PressTarget").map((n) => n.findByType("SavedThumb" as any).props.id)).toEqual(["early-file", "moment-file", "milestone-file", "journal-file"]);
});
it("lets her choose and unchoose photos she can see, only photos, and saves them to her own profile", async () => {
  const account = setup("caregiver", pick("moment"));
  await mount(<ChooseTodayPhotos />);
  // The parents' journal photo and the visit's paper aren't offered.
  const tiles = () => all("PressTarget").map((n) => [n.findByType("SavedThumb" as any).props.id, n.props.accessibilityState.checked]);
  expect(tiles()).toEqual([["moment-file", true]]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(tiles()).toEqual([["moment-file", false]]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(tiles()).toEqual([["moment-file", true]]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
  expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: [] } }, 1);
  expect(account.state.bootstrap.profile.today_photos).toEqual([]);
  expect(mock.back).toHaveBeenCalled();
});
it("drops a choice that's gone once the list is read, and keeps the other babies' choices", async () => {
  const account = setup("parent", [{ id: "other-file", child: "leo" }, ...pick("gone", "milestone")]);
  await mount(<ChooseTodayPhotos />);
  expect(all("Copy")[1].props.children).toBe("1 of 11 chosen");
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
  // Only Mia's are sent: Leo's stay as the API has them.
  expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["milestone-file", "moment-file"] } }, 1);
  expect(account.state.bootstrap.profile.today_photos).toEqual([{ id: "other-file", child: "leo" }, ...pick("milestone", "moment")]);
});
it("stops at the most Today shows, across every baby", async () => {
  const others = Array.from({ length: legacyTodayPhotos - 1 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
  setup("parent", others);
  await mount(<ChooseTodayPhotos />);
  const words = all("Copy")[0].props.children;
  // Reaching the limit changes only the number on the counter's one line: nothing above the photos moves (UI-07).
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "PressTarget")[0],
    () => all("PressTarget")[0].props.onPress(), { ignore: ["Icon"] });
  // Two quick taps can't pass it either: the second counts the first.
  await act(async () => { all("PressTarget")[1].props.onPress(); all("PressTarget")[2].props.onPress(); });
  expect(all("PressTarget").map((n) => n.props.accessibilityState.checked)).toEqual([true, false, false]);
  expect(all("Copy")[0].props.children).toBe(words);
  expect(all("Copy")[1].props).toMatchObject({ children: "1 of 1 chosen", fit: true });
  // The count is what stops it: another baby's are never cut to make a list fit, since cutting one would take it off.
  expect(withChosen(mock.baby.state.bootstrap, "mia", ["a", "b", "c"]).filter((one) => one.child === "leo")).toEqual(others);
});
it("lets a choice that landed but is gone take no room from one she can see (#1030)", async () => {
  const account = setup("parent", [...Array.from({ length: 10 }, (_, n) => ({ id: `p${n}`, child: "leo" })), ...pick("moment")]);
  await mount(<ChooseTodayPhotos />);
  // Her other phone chose two more for Mia: one since deleted, and one there's still room for.
  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile,
    today_photos: [...pick("gone", "milestone"), ...account.state.bootstrap.profile.today_photos] } } };
  await act(async () => { renderer!.update(<ChooseTodayPhotos />); });
  expect(all("PressTarget").filter((n) => n.props.accessibilityState.checked).map((n) => n.findByType("SavedThumb" as any).props.id).sort()).toEqual(["milestone-file", "moment-file"]);
});
it("tells her when saving fails, and stays", async () => {
  const account = setup("parent", []);
  account.api.profile.mockRejectedValueOnce(new Error("offline"));
  await mount(<ChooseTodayPhotos />);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
  expect(mock.toast).toHaveBeenCalled();
  expect(mock.back).not.toHaveBeenCalled();
});

it("asks only for this baby's entries and ones on no baby, and keeps a card's small picture in memory only, never under its token", async () => {
  setup("parent", pick("moment"));
  await mount(<Today />);
  expect(mock.baby.api.records).toHaveBeenCalledWith(expect.objectContaining({ child_id: "mia", include_general: true }));
  const { cachePolicy, source } = all("Image")[0].props;
  expect(cachePolicy).toBe("memory");
  expect(source.uri).toBe("https://api/moment-file?size=thumb");
  expect(source.cacheKey).toMatch(/moment-file:thumb$/);
  expect(source.cacheKey).not.toContain("token");
});
it("draws her photos before Reduce Motion is known, since nothing moves by itself", async () => {
  mock.reduced = null;
  setup("parent", pick("moment", "milestone"));
  await mount(<Today />);
  expect(shown()).toEqual(["moment-file", "milestone-file"]);
  expect(renderer!.root.find((n) => n.props.testID === "today-photos").props.style.height).toBe(room);
});
it("drops a photo taken back from caregivers at once, even while this phone's copy still shows it, and never asks for it", async () => {
  // The read already leaves the moment out. This phone's copy still says caregivers may see it, and the bootstrap is a
  // version ahead of what the last /changes pass applied, so that copy can't be trusted yet.
  const account = setup("caregiver", pick("moment"), []);
  account.records = [rows[0]];
  account.state.bootstrap.spaces[1].access_version = 2;
  account.state.changes = { cursor: {}, access: { fam: 1 } };
  await mount(<Today />);
  expect(shown()).toEqual([]);
  // Once the pass catches up the copy counts again (here it's still shown to caregivers), so a settled phone works offline.
  account.state = { ...account.state, changes: { cursor: {}, access: { fam: 2 } } };
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["moment-file"]);
});
it("drops a photo a partner moved to Just me, including from a read that was on its way", async () => {
  const account = setup("parent", pick("journal", "milestone"));
  await mount(<Today />);
  expect(shown()).toEqual(["journal-file", "milestone-file"]);
  // A read starts (another change came in), and before it lands /changes says the entry left the family, with no new
  // access version. That read still lists it when it lands.
  let land!: (value: BabyRecord[]) => void;
  mock.read = () => new Promise((resolve) => { land = resolve; });
  account.changeTick = 1;
  await act(async () => { renderer!.update(<Today />); });
  const stale = land;
  // The read after the removal fails (no signal), so only what was read before is left to show.
  mock.read = async () => { throw Error("offline"); };
  account.state = { ...account.state, removed: ["fam:journal"] };
  account.changeTick = 2;
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["milestone-file"]);
  await act(async () => { stale(rows); });
  expect(shown()).toEqual(["milestone-file"]);
  // Even a read that lands still listing it after the removal doesn't bring it back.
  expect(stillThereForTest(rows, account.state)).not.toContainEqual(expect.objectContaining({ id: "journal" }));
  // Shared again: a read started after that removal brings it back.
  mock.read = async () => rows;
  account.changeTick = 3;
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["journal-file", "milestone-file"]);
});
it("won't let her choose a photo whose file won't open, and leaves its tile where it is", async () => {
  setup("parent", []);
  await mount(<ChooseTodayPhotos />);
  await act(async () => { all("SavedThumb")[0].props.onError(); });
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(all("PressTarget")[0].props.accessibilityState).toMatchObject({ checked: false, disabled: true });
  expect(all("PressTarget")).toHaveLength(3);
});
it("shows 24 at a time, and keeps a choice further down when she saves", async () => {
  const many = Array.from({ length: 30 }, (_, n) => row(`p${String(n).padStart(2, "0")}`, "milestone", {}));
  const account = setup("parent", pick("p29"), many);
  await mount(<ChooseTodayPhotos />);
  expect(all("PressTarget")).toHaveLength(24);
  expect(all("Copy")[1].props.children).toBe("1 of 12 chosen");
  await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
  // Nothing she chose was dropped, so there's nothing to send.
  expect(account.api.profile).not.toHaveBeenCalled();
  expect(account.state.bootstrap.profile.today_photos).toEqual(pick("p29"));
  await act(async () => { all("Button").find((n) => n.props.title === "Show more")!.props.onPress(); });
  expect(all("PressTarget")).toHaveLength(30);
});

describe("Photos you can find", () => {
  const tile = () => renderer!.root.findAll((n) => n.props.testID === "today-photos")[0];
  const file = (id: string) => ({ id, uri: `file:///kept/${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg" });
  const saving = (record: string, files: object[]) => ({ id: `save-${record}`, type: "save", generation: 1, record: { ...row(record, "journal", { moment: true }), data: { moment: true } }, files });
  const below = (root: any) => root.findAll((n: any) => String(n.type) === "Below")[0];

  /** The Photos row, there only with none on Today, and the photo's room, there only with some. */
  const photosRow = () => all("Row").find((n) => n.props.title === "Photos & papers");
  const pagerRoom = () => tile();
  const opened = () => mock.push.mock.calls.map(([to]) => to);
  const photosLink = () => all("PressTarget").find((n) => n.props.accessibilityLabel === "Photos & papers");
  it("with none chosen, a parent gets one Photos row from the first draw, never the empty room, and its count fills in without moving anything (Leon, Dec 11)", async () => {
    setup("parent", []);
    // The album has read their types before (Today never asks for them).
    for (const id of ["moment-file", "milestone-file", "journal-file"]) rememberAttachmentType(id, "image/jpeg");
    let land!: (value: BabyRecord[]) => void;
    mock.read = () => new Promise((resolve) => { land = resolve; });
    act(() => { renderer = create(<Today />); });
    // Before her album is read: the row, saying what it's for, on its one line.
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()!.props).toMatchObject({ detail: "Choose photos for Today", detailLines: 1, icon: "image-outline", hint: "Opens your album" });
    expect(photosLink()).toBeUndefined();
    await expectNothingAboveMoves(renderer!, below, async () => { land(rows); });
    expect(pagerRoom()).toBeUndefined();
    // Photos only: the visit's paper isn't counted.
    expect(photosRow()!.props.detail).toBe("3 photos · Choose some for Today");
    // One button: the row. No second Photos › under it, and no thumbnails to load.
    expect(all("PressTarget")).toHaveLength(0);
    expect(all("SavedThumb")).toHaveLength(0);
    await act(async () => { photosRow()!.props.onPress(); });
    expect(opened()).toEqual([{ pathname: "/photos", params: { child: "mia" } }]);
  });
  it("with photos chosen, shows the photo's room with Photos › under it, and no row", async () => {
    setup("parent", pick("moment"));
    act(() => { renderer = create(<Today />); });
    expect(pagerRoom().props.style.height).toBe(room);
    expect(photosRow()).toBeUndefined();
    await act(async () => undefined);
    expect(shown()).toEqual(["moment-file"]);
    expect(photosLink()).toBeDefined();
  });
  it("never counts a PDF as a photo: no count until this phone knows each file's type, and Today asks for none (Neon, #1046)", async () => {
    const scan = { ...row("scan", "journal", {}), data: { attachment_ids: ["scan-pdf"] } };
    const account = setup("parent", [], [scan, rows[0]]);
    rememberAttachmentType(rows[0].data.attachment_ids![0], "image/jpeg");
    await mount(<Today />);
    // The journal's file could be a PDF: no count yet, on the same one line, and nothing fetched to find out.
    expect(photosRow()!.props.detail).toBe("Choose photos for Today");
    expect(account.api.attachment).not.toHaveBeenCalled();
    // Once the album has read it (a PDF), the count fills in without moving anything below.
    await expectNothingAboveMoves(renderer!, below, async () => { rememberAttachmentType("scan-pdf", "application/pdf"); renderer!.update(<Today />); });
    expect(photosRow()!.props.detail).toBe("1 photo · Choose it for Today");
    expect(all("Image")).toHaveLength(0);
    expect(all("SavedThumb")).toHaveLength(0);
  });
  it("drops a photo a partner moved to Just me from the count at once (Neon, #1046)", async () => {
    const account = setup("parent", []);
    for (const id of ["moment-file", "milestone-file", "journal-file"]) rememberAttachmentType(id, "image/jpeg");
    await mount(<Today />);
    expect(photosRow()!.props.detail).toBe("3 photos · Choose some for Today");
    // The /changes pass says the moment left the family, with no new access version.
    account.state = { ...account.state, removed: ["fam:moment"] };
    await act(async () => { renderer!.update(<Today />); });
    expect(photosRow()!.props.detail).toBe("2 photos · Choose some for Today");
  });
  it("with an empty album, asks her to add some, and opens the album, never the composer", async () => {
    setup("parent", [], []);
    await mount(<Today />);
    expect(photosRow()!.props.detail).toBe("Add photos of Mia");
    await act(async () => { photosRow()!.props.onPress(); });
    expect(opened()).toEqual([{ pathname: "/photos", params: { child: "mia" } }]);
    // While she's expecting, it's for the bump.
    await act(async () => { renderer!.update(<View><TodayPhotoStrip childId="mia" expecting /><Below /></View>); });
    expect(photosRow()!.props.detail).toBe("Add bump photos");
  });
  it("words the row plainly, one photo or many, and without a count until it's read, or offline", () => {
    const empty = "Add photos of Mia";
    expect(doorWords({ read: false, failed: false, photos: 0, empty })).toBe("Choose photos for Today");
    expect(doorWords({ read: true, failed: false, photos: 0, empty })).toBe(empty);
    expect(doorWords({ read: true, failed: false, photos: 1, empty })).toBe("1 photo · Choose it for Today");
    expect(doorWords({ read: true, failed: false, photos: 27, empty })).toBe("27 photos · Choose some for Today");
    expect(doorWords({ read: false, failed: true, photos: 2, empty })).toBe("Choose photos for Today");
    expect(doorWords({ read: false, failed: true, photos: 0, empty })).toBe("Choose photos for Today");
  });
  it("opens the album even when Today is full, where she can swap one", async () => {
    setup("parent", Array.from({ length: legacyTodayPhotos }, (_, n) => ({ id: `p${n}`, child: "leo" })));
    await mount(<Today />);
    await act(async () => { photosRow()!.props.onPress(); });
    expect(opened()).toEqual([{ pathname: "/photos", params: { child: "mia" } }]);
    expect(mock.toast).not.toHaveBeenCalled();
  });
  it("shows nothing once she's switched it off in Buttons & cards", async () => {
    const account = setup("parent", []);
    account.state = { ...account.state, hiddenToday: ["photos:mia"] };
    await mount(<Today />);
    expect(photosRow()).toBeUndefined();
    expect(pagerRoom()).toBeUndefined();
  });
  it("with a photo for Today still uploading, shows it in the photo's room from the first draw, never the row", async () => {
    const account = setup("parent", []);
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
    act(() => { renderer = create(<Today />); });
    expect(photosRow()).toBeUndefined();
    expect(pagerRoom().props.style.height).toBe(room);
    expect(line()).toBe("New photo, uploading");
  });
  it("never swaps the row and the photo while she's looking, unless she did it (UI-07)", async () => {
    const account = setup("parent", []);
    await mount(<Today />);
    // Her other phone chooses some, and a sync brings her list in while Today is in front: the row stays.
    await expectNothingAboveMoves(renderer!, below, async () => {
      account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile, today_photos: pick("moment") } } };
      renderer!.update(<Today />);
    });
    expect(photosRow()).toBeDefined();
    // Back on Today, they're there.
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(photosRow()).toBeUndefined();
    expect(shown()).toEqual(["moment-file"]);
    // Her other phone takes it off: the room stays, as when every one she chose has gone, until she comes back.
    await expectNothingAboveMoves(renderer!, below, async () => {
      account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile, today_photos: [] } } };
      renderer!.update(<Today />);
    }, { fixed: (n) => n.props.testID === "today-photos" });
    expect(all("Copy").map((n) => n.props.children)).toEqual(["Choose photos for Today"]);
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
  });
  it("brings the photo she's adding, in the album or here, with its upload, and keeps the room through a failed upload", async () => {
    const account = setup("parent", []);
    await mount(<Today />);
    // She adds some in the album and comes back to Today while they upload.
    await act(async () => { mock.focus!(false); });
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1"), file("f2")])] };
    await act(async () => { renderer!.update(<Today />); });
    await act(async () => { mock.focus!(true); });
    expect(photosRow()).toBeUndefined();
    expect(line()).toBe("Uploading 1 of 2");
    // Its save is refused: the room stays while she's here.
    account.state = { ...account.state, outbox: [{ ...saving("new", [file("f1"), file("f2")]), error: "Refused." }] };
    await act(async () => { renderer!.update(<Today />); });
    expect(photosRow()).toBeUndefined();
    expect(pagerRoom().props.style.height).toBe(room);
    // One saved while Today is in front (the save comes back here) shows at once, as it's hers.
    await act(async () => { mock.focus!(false); });
    account.state = { ...account.state, todayPending: [], outbox: [] };
    await act(async () => { mock.focus!(true); });
    expect(photosRow()).toBeDefined();
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
    await act(async () => { renderer!.update(<Today />); });
    expect(photosRow()).toBeUndefined();
    expect(line()).toBe("New photo, uploading");
  });
  it("swaps to the row the moment she takes her last one off from the peek, and back if the write fails", async () => {
    const account = setup("parent", pick("moment"));
    let answer!: (ok: boolean) => void;
    account.api.profile.mockImplementation((change: any) => new Promise((resolve, reject) => {
      answer = (ok) => ok ? resolve(answered(account.state.bootstrap.profile, change)) : reject(new Error("No signal."));
    }));
    await mount(<Today />);
    const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
    await act(async () => { current().props.onLongPress(); });
    // In the same draw the room goes and the row is there, before the API answers: no empty room between.
    await act(async () => { sheet().props.actions[0].onPress(); });
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
    expect(mock.toast).toHaveBeenLastCalledWith("Removed from Today.");
    await act(async () => { answer(false); });
    await act(async () => undefined);
    expect(mock.toast).toHaveBeenLastCalledWith(expect.stringMatching(/^Today didn’t change\./));
    expect(photosRow()).toBeUndefined();
    expect(shown()).toEqual(["moment-file"]);
    // Taken off for good, the row stays.
    await act(async () => { current().props.onLongPress(); });
    await act(async () => { sheet().props.actions[0].onPress(); });
    await act(async () => { answer(true); });
    await act(async () => { renderer!.update(<Today />); });
    expect(account.state.bootstrap.profile.today_photos).toEqual([]);
    expect(photosRow()).toBeDefined();
  });
  it("swaps at once when she switches babies", async () => {
    const account = setup("parent", pick("moment"));
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    await mount(<Today />);
    expect(pagerRoom()).toBeDefined();
    await act(async () => { renderer!.update(<View><TodayPhotoStrip childId="leo" /><Below /></View>); });
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
  });
  /** Each write of her list waits for its own answer, in order. */
  function answerEach(account: any) {
    const answers: ((ok: boolean) => void)[] = [];
    account.api.profile.mockImplementation((change: any) => new Promise((resolve, reject) => {
      answers.push((ok) => ok ? resolve(answered(account.state.bootstrap.profile, change)) : reject(new Error("No signal.")));
    }));
    return answers;
  }
  const sheet = () => renderer!.root.find((n) => String(n.type) === "ActionSheet");
  const takeOff = async () => {
    await act(async () => { current().props.onLongPress(); });
    await act(async () => { sheet().props.actions[0].onPress(); });
  };
  it("never lets a failed write for one baby swap the one she's switched to (review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    const answers = answerEach(account);
    await mount(<Today />);
    await takeOff();
    expect(photosRow()).toBeDefined();
    await act(async () => { renderer!.update(<Today child="leo" />); });
    expect(photosRow()).toBeDefined();
    // Mia's write fails while Leo is in front: Leo keeps his row, not an empty room.
    await act(async () => { answers[0](false); });
    await act(async () => undefined);
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
    // Back on Mia, hers is back.
    await act(async () => { renderer!.update(<Today />); });
    expect(shown()).toEqual(["moment-file"]);
  });
  it("brings the photo back when an earlier one's write fails after the last has brought the row (review, Dec 11)", async () => {
    const account = setup("parent", pick("milestone", "moment"));
    const answers = answerEach(account);
    await mount(<Today />);
    await takeOff();
    expect(pagerRoom()).toBeDefined();
    await takeOff();
    expect(photosRow()).toBeDefined();
    // The first fails, the last goes through: the first is still on Today, so its photo is back.
    await act(async () => { answers[0](false); });
    await act(async () => undefined);
    expect(photosRow()).toBeUndefined();
    await act(async () => { answers[1](true); });
    await act(async () => { renderer!.update(<Today />); });
    expect(account.state.bootstrap.profile.today_photos).toEqual(pick("milestone"));
    expect(shown()).toEqual(["milestone-file"]);
  });
  it("brings the row with her last one off when another is off but this phone couldn't save that (review, Dec 11)", async () => {
    const account = setup("parent", pick("milestone", "moment"));
    // The first write: the API takes it, and this phone can't keep its answer. The second waits.
    account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
    await mount(<Today />);
    await takeOff();
    await act(async () => undefined);
    expect(mock.toast).toHaveBeenLastCalledWith(new SavedNotKept().message);
    answerEach(account);
    await takeOff();
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
  });
  it("keeps a photo the API took off, but this phone couldn't save, off when the row is drawn again (review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
    await mount(<Today />);
    await takeOff();
    await act(async () => undefined);
    expect(mock.toast).toHaveBeenLastCalledWith(new SavedNotKept().message);
    await act(async () => { renderer!.update(<Today child="leo" />); });
    await act(async () => { renderer!.update(<Today />); });
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
  });
  /** A sync brings her list as her other phone left it. */
  const synced = (account: any, list: TodayPhoto[]) => act(async () => {
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile, today_photos: list } } };
    renderer!.update(<Today />);
  });
  it("shows a photo chosen after her last one's removal couldn't be kept on this phone, on her next return (CodeRabbit, #1076)", async () => {
    const account = setup("parent", pick("moment"));
    // The API takes her last one off, and this phone can't keep its answer.
    account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
    await mount(<Today />);
    await takeOff();
    await act(async () => undefined);
    expect(mock.toast).toHaveBeenLastCalledWith(new SavedNotKept().message);
    expect(photosRow()).toBeDefined();
    // Her other phone chooses the milestone, and a sync brings it in while she's here: the row holds.
    await synced(account, pick("milestone"));
    expect(photosRow()).toBeDefined();
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(photosRow()).toBeUndefined();
    expect(shown()).toEqual(["milestone-file"]);
  });
  it("never swaps behind a sheet or a modal, and keeps the layout when it closes (re-review, Dec 11)", async () => {
    const account = setup("parent", []);
    await mount(<Today />);
    // A log sheet opens over Today, which is no longer focused but still shows round it: her other phone's choice waits.
    await act(async () => { mock.nav!.push("log/[tracker]"); });
    await synced(account, pick("moment"));
    expect(photosRow()).toBeDefined();
    // It closes: Today is focused again, and keeps the row she was looking at.
    await act(async () => { mock.nav!.back(); });
    expect(photosRow()).toBeDefined();
    // The same behind Add's modal.
    await act(async () => { mock.nav!.push("add"); });
    await act(async () => { mock.nav!.back(); });
    expect(photosRow()).toBeDefined();
    // A page opened from a sheet covers Today, so coming back decides again.
    await act(async () => { mock.nav!.push("log/[tracker]"); });
    await act(async () => { mock.nav!.push("record/[id]"); });
    await act(async () => { mock.nav!.back(); });
    await act(async () => { mock.nav!.back(); });
    expect(photosRow()).toBeUndefined();
    expect(shown()).toEqual(["moment-file"]);
  });
  it("tells Today when the strip is the album's row, in the same draw, so its places never show a second Photos & papers (#909)", async () => {
    /** Today's strip and its places' own row, there only when the strip isn't the album's row. */
    const WithPlaces = ({ child = "mia" }: { child?: string }) => {
      const { strip, albumRow } = useTodayPhotoStrip(child || undefined);
      return <View>{strip}<Below />{!albumRow && <Row title="Photos & papers" />}</View>;
    };
    const Row = "Row" as any, named = () => all("Row").filter((n) => n.props.title === "Photos & papers");
    const account = setup("parent", []);
    await mount(<WithPlaces />);
    // None chosen: the strip is the row, and the places leave theirs out. Its detail says it's the strip's.
    expect(named()).toHaveLength(1);
    expect(named()[0].props.detail).toBe("Choose photos for Today");
    // Her other phone chooses one while she's here: the strip holds, and so do the places.
    act(() => { account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile, today_photos: pick("moment") } } }; });
    await act(async () => { renderer!.update(<WithPlaces />); });
    expect(named()).toHaveLength(1);
    expect(named()[0].props.detail).toBe("Choose photos for Today");
    // Back on Today, both swap together: the photo, and the places' own row.
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(tile()).toBeDefined();
    expect(named()).toHaveLength(1);
    expect(named()[0].props.detail).toBeUndefined();
    await act(async () => renderer!.unmount());
    // A caregiver gets no strip row, so the places keep theirs; with no baby there's no strip at all.
    setup("caregiver", []);
    await mount(<WithPlaces />);
    expect(named()).toHaveLength(1);
    expect(named()[0].props.detail).toBeUndefined();
    await act(async () => renderer!.unmount());
    setup("parent", []);
    await mount(<WithPlaces child="" />);
    expect(named()).toHaveLength(1);
    expect(named()[0].props.detail).toBeUndefined();
  });
  it("knows every sheet and modal the root stack shows over Today (re-review, Dec 11)", () => {
    const layout = readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
    expect(new Set([...layout.matchAll(/name="([^"]+)" options=\{\{[^}]*\bpresentation:/g)].map((one) => one[1]))).toEqual(sheetsOverToday);
  });
  it("decides again on coming back from another tab, and only then (re-review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    await mount(<Today />);
    await act(async () => { mock.nav!.tab("tracker"); });
    await synced(account, []);
    expect(pagerRoom()).toBeDefined();
    await act(async () => { mock.nav!.tab("(today)"); });
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
  });
  it("decides again after a page she opened by a link, and after a swipe back she let go of (re-review, Dec 11)", async () => {
    // Opened by a link: the album over the tabs from the start, with Today under it never shown.
    await act(async () => { mock.nav!.push("photos"); });
    const account = setup("parent", []);
    await mount(<Today />);
    await synced(account, pick("moment"));
    await act(async () => { mock.nav!.back(); });
    expect(shown()).toEqual(["moment-file"]);
    // A swipe back she lets go of changes no state: Today stays out of sight, and its return decides again.
    await act(async () => { mock.nav!.push("photos"); });
    await synced(account, []);
    await act(async () => { mock.nav!.back(); });
    expect(photosRow()).toBeDefined();
  });
  it("never sticks on the row when her last one's write saves another that landed meanwhile (re-review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    const answers = answerEach(account);
    await mount(<Today />);
    // A write for Leo is on its way, so hers waits behind it, and reads her list when it goes.
    void changeTodayPhotos(account, (now) => [...now, { id: "leo-file", child: "leo" }]);
    await takeOff();
    expect(photosRow()).toBeDefined();
    // Her other phone's milestone lands first, so her write saves just that.
    await synced(account, pick("moment", "milestone"));
    await act(async () => { answers[0](true); });
    await act(async () => { answers[1](true); });
    await act(async () => { renderer!.update(<Today />); });
    expect(account.state.bootstrap.profile.today_photos.filter((one: TodayPhoto) => one.child === "mia")).toEqual(pick("milestone"));
    // While she's here, the row she chose stays; once she's been away, it's the photo.
    expect(photosRow()).toBeDefined();
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(shown()).toEqual(["milestone-file"]);
  });
  it("never sticks on an empty room when her write fails after a sync cleared her list (re-review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    const answers = answerEach(account);
    await mount(<Today />);
    await takeOff();
    await synced(account, []);
    await act(async () => { answers[0](false); });
    await act(async () => undefined);
    expect(mock.toast).toHaveBeenLastCalledWith(expect.stringMatching(/^Today didn’t change\./));
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
    // And it follows her list from then on.
    await synced(account, pick("moment"));
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(shown()).toEqual(["moment-file"]);
  });
  it("keeps the photo's room when one of hers fails after a sync cleared her list, while she's here (re-review, Dec 11)", async () => {
    const account = setup("parent", pick("moment", "milestone"));
    const answers = answerEach(account);
    await mount(<Today />);
    await takeOff();
    await synced(account, []);
    await act(async () => { answers[0](false); });
    await act(async () => undefined);
    expect(photosRow()).toBeUndefined();
    expect(pagerRoom().props.style.height).toBe(room);
    await act(async () => { mock.focus!(false); });
    await act(async () => { mock.focus!(true); });
    expect(photosRow()).toBeDefined();
  });
  it("keeps the row when she taps it after taking her last one off, until the write lands (review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    const answers = answerEach(account);
    await mount(<Today />);
    await takeOff();
    await act(async () => { photosRow()!.props.onPress(); });
    await act(async () => { mock.focus!(false); });
    expect(pagerRoom()).toBeUndefined();
    // Back before the write lands: her list still has it, but the row she chose stays, and stays once it has landed.
    await act(async () => { mock.focus!(true); });
    expect(pagerRoom()).toBeUndefined();
    await act(async () => { answers[0](true); });
    await act(async () => { renderer!.update(<Today />); });
    expect(account.state.bootstrap.profile.today_photos).toEqual([]);
    expect(photosRow()).toBeDefined();
  });
  it("decides again when her write lands while she's away, so coming back swaps nothing (re-review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    const answers = answerEach(account);
    await mount(<Today />);
    void changeTodayPhotos(account, (now) => [...now, { id: "leo-file", child: "leo" }]);
    await takeOff();
    await act(async () => { mock.focus!(false); });
    // Her other phone chose the milestone; her write goes after that and lands while she's in the album.
    await synced(account, pick("moment", "milestone"));
    await act(async () => { answers[0](true); });
    await act(async () => { answers[1](true); });
    await act(async () => { renderer!.update(<Today />); });
    expect(shown()).toEqual(["milestone-file"]);
    await act(async () => { mock.focus!(true); });
    expect(shown()).toEqual(["milestone-file"]);
  });
  it("keeps the row she chose when she switches back to a baby whose removal is still on its way (re-review, Dec 11)", async () => {
    const account = setup("parent", pick("moment"));
    account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam" });
    const answers = answerEach(account);
    await mount(<Today />);
    await takeOff();
    await act(async () => { renderer!.update(<Today child="leo" />); });
    await act(async () => { renderer!.update(<Today />); });
    expect(pagerRoom()).toBeUndefined();
    expect(photosRow()).toBeDefined();
    await act(async () => { answers[0](true); });
    await act(async () => { renderer!.update(<Today />); });
    expect(photosRow()).toBeDefined();
  });
  it("brings the photo when she shows one on Today whose upload has already landed (review, Dec 11)", async () => {
    const account = setup("parent", []);
    account.bootstrapFresh = () => false;
    await mount(<Today />);
    expect(photosRow()!.props.numericDetail).toBe(true);
    // Show on Today, from the toast after Add → Photo: nothing's left to upload.
    account.state = { ...account.state, records: [rows[0]], todayPending: [{ record: "moment", child: "mia" }] };
    await act(async () => { renderer!.update(<Today />); });
    expect(photosRow()).toBeUndefined();
    expect(shown()).toEqual(["moment-file"]);
  });
  it("says how far several uploads have got, and stays at the last while the entry saves", () => {
    expect(uploadingCaption([{}])).toBe("New photo, uploading");
    const eight = Array.from({ length: 8 }, (_, i) => ({ uploaded_id: i < 2 ? `server-${i}` : undefined }));
    expect(uploadingCaption(eight)).toBe("Uploading 3 of 8");
    expect(uploadingCaption(eight.map((_, i) => ({ uploaded_id: `server-${i}` })))).toBe("Uploading 8 of 8");
  });
  it("brings a photo she's just added into view, even when she was on another (review, Dec 11)", async () => {
    const account = setup("parent", pick("milestone", "moment"));
    await mount(<Today />);
    await swipeTo(1);
    expect(current().props.accessibilityLabel).toBe("moment, photo 2 of 2");
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
    await act(async () => { renderer!.update(<Today />); });
    await act(async () => undefined);
    expect(current().props.accessibilityLabel).toBe("New photo, uploading, photo 1 of 3");
    expect(pager().props.initialScrollIndex).toBe(0);
    // Then she can swipe on from it, and stays where she goes.
    await swipeTo(2);
    await act(async () => { renderer!.update(<Today />); });
    expect(current().props.accessibilityLabel).toBe("moment, photo 3 of 3");
  });
  it("puts them in her list once the save has gone, newest first, and lets the entry go", async () => {
    const landed = { ...row("new", "journal", { moment: true }), occurred_at: "2026-12-05T00:00:00Z" };
    const account = setup("parent", pick("milestone"), [landed, ...rows]);
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], records: [landed] };
    account.records = [landed];
    await mount(<Today />);
    await act(async () => undefined);
    expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["new-file", "milestone-file"] } }, 1);
    expect(account.state.todayPending).toEqual([]);
    await act(async () => { renderer!.update(<Today />); });
    expect(shown()).toEqual(["new-file", "milestone-file"]);
  });
  it("never pushes off one she chose to make room, and counts those on their way", () => {
    const full = { profile: { today_photos: Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, child: "mia" })) } } as any;
    expect(withLanded(full.profile.today_photos, [{ child: "mia", ids: ["a", "b"] }]).map((one) => one.id)).toEqual(["a", ...full.profile.today_photos.map((one: TodayPhoto) => one.id)]);
    expect(roomOnToday({ bootstrap: full, records: [], fileUploads: {}, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] } as any, "mia")).toBe(0);
  });
  it("counts photos that have landed but aren't in her list yet against the room (Neon, #1038)", () => {
    const full = { profile: { today_photos: Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, child: "mia" })) } } as any,
      landed = { ...row("new", "journal", { moment: true }), data: { moment: true, attachment_ids: ["x"] } };
    // Its save has gone, so nothing is queued, and the next settle will put "x" in her list.
    expect(roomOnToday({ bootstrap: full, records: [landed], fileUploads: {}, todayPending: [{ record: "new", child: "mia" }], outbox: [] } as any, "mia")).toBe(0);
    // Once it's in her list, it isn't counted twice.
    const settled = { profile: { today_photos: [...full.profile.today_photos.slice(1), { id: "x", child: "mia" }] } } as any;
    expect(roomOnToday({ bootstrap: settled, records: [landed], fileUploads: {}, todayPending: [{ record: "new", child: "mia" }], outbox: [] } as any, "mia")).toBe(1);
  });
  it("keeps diaper and health-concern photos off Today, while Photos & papers still has them", async () => {
    setup("parent", pick("diaper", "concern", "moment"), [row("diaper", "diaper", { type: "dirty" }), row("concern", "journal", { concern: true }), ...rows]);
    await mount(<Today />);
    expect(shown()).toEqual(["moment-file"]);
    await act(async () => { renderer!.update(<ChooseTodayPhotos />); });
    await act(async () => undefined);
    expect(all("SavedThumb").map((n) => n.props.id)).toEqual(["moment-file", "milestone-file", "journal-file"]);
  });
  it("lists a photo saved on two entries once", async () => {
    const both = { ...row("first", "milestone", {}), data: { attachment_ids: ["moment-file"] } } as BabyRecord;
    setup("parent", [], [both, ...rows]);
    await mount(<ChooseTodayPhotos />);
    expect(all("SavedThumb").map((n) => n.props.id)).toEqual(["moment-file", "milestone-file", "journal-file"]);
  });
  it("pages local previews when a large pick returns to the chooser", async () => {
    const account = setup("parent", []);
    const records = Array.from({ length: 11 }, (_, i) => "part" + i);
    account.state = { ...account.state, todayPending: records.map(record => ({ record, child: "mia", batch: "part0" })),
      outbox: records.map((record, i) => saving(record, Array.from({ length: i === 10 ? 3 : 10 }, (_, k) => file(record + "-" + k)))) };
    await mount(<ChooseTodayPhotos />);
    const tiles = () => all("View").filter(n => n.props.accessibilityLabel === "New photo, uploading. It’s on Today.");
    expect(tiles()).toHaveLength(24);
    await act(async () => { all("Button").find(n => n.props.title === "Show more")!.props.onPress(); });
    expect(tiles()).toHaveLength(48);
  });
  it("in the chooser, Add photos stays put, and new ones come back ticked while they upload", async () => {
    const account = setup("parent", pick("moment"));
    await mount(<ChooseTodayPhotos />);
    const add = (root: any) => root.findAll((n: any) => String(n.type) === "Row" && n.props.title === "Add photos")[0];
    await act(async () => { add(renderer!.root).props.onPress(); });
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "journal", moment: "1", photo: "many", child: "mia", today: "1" } });
    await expectNothingAboveMoves(renderer!, add, async () => {
      account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
      renderer!.update(<ChooseTodayPhotos />);
    });
    const waiting = all("View").find((n) => n.props.accessibilityLabel === "New photo, uploading. It’s on Today.")!;
    expect(waiting.props.accessibilityState).toEqual({ checked: true, disabled: true });
    expect(all("Copy")[1].props.children).toBe("2 of 12 chosen");
    // Landed: it's a tile like the others, still ticked, and Save keeps it.
    const landed = row("new", "journal", { moment: true });
    account.state = { ...account.state, outbox: [], records: [landed] };
    account.records = [landed];
    await act(async () => { renderer!.update(<ChooseTodayPhotos />); });
    expect(all("PressTarget").filter((n) => n.props.accessibilityState.checked).map((n) => n.findByType("SavedThumb" as any).props.id).sort()).toEqual(["moment-file", "new-file"]);
    await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["new-file", "moment-file"] } }, 1);
    expect(account.state.todayPending).toEqual([]);
  });
  it("offers Add photos only to a parent", async () => {
    setup("caregiver", pick("moment"));
    await mount(<ChooseTodayPhotos />);
    expect(all("Row")).toHaveLength(0);
  });
});

describe("Today photos fix round: settling safely", () => {
  const file = (id: string) => ({ id, uri: `file:///kept/${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg" });
  const saving = (record: string, files: object[], extra: object = {}) => ({ id: `save-${record}`, type: "save", generation: 1, record: { ...row(record, "journal", { moment: true }), data: { moment: true } }, files, ...extra });
  const landed = (id: string) => ({ ...row(id, "journal", { moment: true }), occurred_at: "2026-12-05T00:00:00Z" });
  const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });

  it("waits for a bootstrap read since launch or reconnect, so another phone's choices aren't written over", async () => {
    const account = setup("parent", pick("milestone"), [landed("new"), ...rows]);
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], records: [landed("new")] };
    let fresh = false;
    account.bootstrapFresh = () => fresh;
    await mount(<Today />);
    await flush();
    expect(account.api.profile).not.toHaveBeenCalled();
    // The fresh bootstrap lands, with a choice the other phone made meanwhile.
    fresh = true;
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile, today_photos: [{ id: "leo-file", child: "leo" }, ...pick("milestone")] } } };
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(1);
    expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["new-file", "milestone-file"] } }, 1);
    expect(account.state.bootstrap.profile.today_photos).toEqual([{ id: "leo-file", child: "leo" }, ...pick("new", "milestone")]);
  });
  it("sends writes of her list one at a time, each built on the one before", async () => {
    const account = setup("parent", []);
    const answers: ((value: unknown) => void)[] = [];
    account.api.profile = vi.fn((change: any) => new Promise((resolve) => answers.push(() => resolve(answered(account.state.bootstrap.profile, change)))));
    const add = (id: string) => (list: TodayPhoto[]) => [...list, { id, child: "mia" }];
    const first = changeTodayPhotos(account, add("a")), second = changeTodayPhotos(account, add("b"));
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(1);
    answers[0](undefined);
    await flush();
    answers[1](undefined);
    await Promise.all([first, second]);
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["a", "b"] } }, 1);
  });
  it("sends only the baby she changed, so her other phone's choice for another baby stays (#1021)", async () => {
    const account = setup("parent", pick("milestone"));
    // Her other phone already saved one for Leo; this phone hasn't read it yet.
    let server = { ...account.state.bootstrap.profile, today_photos: [{ id: "leo-file", child: "leo" }, ...pick("milestone")] };
    account.api.profile = vi.fn(async (change: any) => (server = answered(server, change)));
    await changeTodayPhotos(account, (list) => listWith(list, "mia", ["moment-file", "milestone-file"]));
    expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["moment-file", "milestone-file"] } }, 1);
    expect(account.state.bootstrap.profile.today_photos).toEqual([{ id: "leo-file", child: "leo" }, ...pick("moment", "milestone")]);
    // A change that leaves every baby's choices as they were sends nothing.
    await changeTodayPhotos(account, (list) => [...list.filter((one) => one.child === "mia"), ...list.filter((one) => one.child !== "mia")]);
    expect(account.api.profile).toHaveBeenCalledTimes(1);
  });
  it("tells her Today is full when her other phone filled it first, and keeps none of it, so what waits still waits", async () => {
    const account = setup("parent", Array.from({ length: 10 }, (_, n) => ({ id: `leo-${n}`, child: "leo" })));
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }] };
    const before = account.state;
    // The API keeps all of a save or none of it: with Leo's eleventh from the other phone, two for Mia don't fit.
    account.api.profile = vi.fn(async () => { throw new ApiError("Some details need review. Check your entries and try again.", 422); });
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["a", "b"]), () => true)).rejects.toThrow(todayFull);
    expect(account.state).toBe(before);
    // Any other failure is left as it was.
    account.api.profile = vi.fn(async () => { throw new ApiError("offline", 0); });
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["a"]))).rejects.toThrow("offline");
  });
  it("lets a read since a save this phone couldn't keep stand, rather than the save's older answer (review, Dec 11)", async () => {
    const account = setup("parent", pick("milestone", "moment"));
    account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["moment-file"]))).rejects.toBeInstanceOf(SavedNotKept);
    expect(account.state.bootstrap.profile.today_photos).toEqual(pick("milestone", "moment"));
    // A fresh read lands first, with a choice her other phone made since.
    const read = { ...account.state.bootstrap.profile, today_photos: pick("journal") };
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: read } };
    await changeTodayPhotos(account, (list) => listWith(list, "mia", ["journal-file", "moment-file"]));
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["journal-file", "moment-file"] } }, 1);
    expect(account.state.bootstrap.profile.today_photos).toEqual(pick("journal", "moment"));
  });
  it("lets a read since stand even when it reads the same as before the save, as when her other phone put it back", async () => {
    const account = setup("parent", pick("milestone", "moment"));
    account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["moment-file"]))).rejects.toBeInstanceOf(SavedNotKept);
    // Her other phone put the milestone back: a fresh read, the same as this phone held before the save.
    const read = { ...account.state.bootstrap.profile, today_photos: pick("milestone", "moment") };
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, profile: read } };
    // Adding one builds on the list this phone holds: the read, with the milestone back, not the save's older answer.
    await changeTodayPhotos(account, (list) => [...list, ...pick("journal")]);
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["milestone-file", "moment-file", "journal-file"] } }, 1);
  });
  it("says Today didn't change when the API refused, and holds nothing back for later", async () => {
    const account = setup("parent", pick("milestone"));
    account.api.profile = vi.fn(async () => { throw new ApiError("No signal.", 0); });
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", []))).rejects.not.toBeInstanceOf(SavedNotKept);
    expect(account.commit).not.toHaveBeenCalled();
  });
  it("names each baby whose choices changed, in their new order, and one with none left as empty", () => {
    const from = [{ id: "a", child: "mia" }, { id: "b", child: "mia" }, { id: "c", child: "leo" }, { id: "d", child: "ana" }];
    expect(changedBabies(from, from)).toEqual({});
    expect(changedBabies(from, [from[2], from[3], from[0], from[1]])).toEqual({});
    expect(changedBabies(from, [from[1], from[0], from[3], { id: "e", child: "kai" }])).toEqual({ mia: ["b", "a"], leo: [], kai: ["e"] });
  });
  it("treats a queued delete as deleted: nothing shows, nothing settles, and the entry goes once the delete has", async () => {
    const row1 = landed("new");
    const account = setup("parent", []);
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], records: [row1],
      outbox: [{ id: "d", type: "delete", generation: 1, record: row1 }] };
    expect(pendingStatus(account.state, { record: "new", child: "mia" })).toEqual({ waiting: [] });
    // Saved and then deleted before either went: its photos don't show as on their way either.
    expect(pendingStatus({ ...account.state, outbox: [saving("new", [file("f1")]), ...account.state.outbox] }, { record: "new", child: "mia" })).toEqual({ waiting: [] });
    await mount(<Today />);
    await flush();
    expect(account.api.profile).not.toHaveBeenCalled();
    expect(all("Image")).toHaveLength(0);
    account.state = { ...account.state, outbox: [], records: [] };
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.api.profile).not.toHaveBeenCalled();
    expect(account.state.todayPending).toEqual([]);
  });
  it("doesn't count a refused save as uploading, and lets go of one that left her family", async () => {
    const account = setup("parent", [], []);
    account.state = { ...account.state, todayPending: [{ record: "stuck", child: "mia" }, { record: "moved", child: "mia" }],
      outbox: [saving("stuck", [file("f1")], { error: "Refused" }), { ...saving("moved", [file("f2")]), id: "save-moved", left_space: "fam" }] };
    expect(roomOnToday(account.state, "mia")).toBe(legacyTodayPhotos);
    await mount(<Today />);
    await flush();
    // No stuck "uploading" photo: the Photos row is there.
    expect(all("Image")).toHaveLength(0);
    expect(all("Row")[0].props.detail).toBe("Add photos of Mia");
    expect(account.state.todayPending).toEqual([{ record: "stuck", child: "mia" }]);
  });
  it("doesn't count an edit queued behind a refused save as uploading", () => {
    const state = { ...emptyState(), todayPending: [{ record: "new", child: "mia" }],
      outbox: [saving("new", [file("f1")], { error: "Refused" }), { ...saving("new", [file("f1")]), id: "save-new-2" }] } as any;
    expect(pendingStatus(state, { record: "new", child: "mia" })).toEqual({ waiting: [] });
    expect(waitingFor(state, "mia")).toHaveLength(0);
  });
  it("shows a queued entry's photos once when it was edited again offline", () => {
    const state = { ...emptyState(), todayPending: [{ record: "new", child: "mia" }],
      outbox: [saving("new", [file("f1")]), { ...saving("new", [file("f1")]), id: "save-new-2" }] } as any;
    expect(waitingFor(state, "mia")).toHaveLength(1);
  });
  it("keeps a photo that lands while the chooser's Save is out, waiting for Today", async () => {
    const account = setup("parent", pick("moment"));
    const answers: (() => void)[] = [];
    account.api.profile = vi.fn((change: any) => new Promise((resolve) => answers.push(() => resolve(answered(account.state.bootstrap.profile, change)))));
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
    await mount(<ChooseTodayPhotos />);
    // She takes one off, so there's something to save.
    await act(async () => { all("PressTarget")[0].props.onPress(); });
    let saved: Promise<void> | undefined;
    await act(async () => { saved = all("Screen")[0].props.footer.props.onPress(); });
    // It lands while the write is out: it was still uploading on the page, so this Save didn't decide it.
    const done = landed("new");
    account.state = { ...account.state, outbox: [], records: [done] };
    account.records = [done];
    await act(async () => { answers[0](); await saved; });
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: [] } }, 1);
    expect(account.state.todayPending).toEqual([{ record: "new", child: "mia" }]);
  });
  it("saves a photo that landed in the same frame as her Save, ticked as the page showed it (#1030)", async () => {
    const account = setup("parent", pick("moment"), [landed("new"), ...rows]);
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
    await mount(<ChooseTodayPhotos />);
    // It lands, and she taps Save on the page that shows it as soon as it's drawn, before that render's effects run.
    let saved: Promise<void> | undefined;
    const SaveAtOnce = () => { React.useLayoutEffect(() => { saved ??= all("Screen")[0].props.footer.props.onPress(); }); return null; };
    const done = landed("new");
    account.state = { ...account.state, outbox: [], records: [done] };
    account.records = [done];
    await act(async () => { renderer!.update(<><ChooseTodayPhotos /><SaveAtOnce /></>); });
    await act(async () => { await saved; });
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["new-file", "moment-file"] } }, 1);
    expect(account.state.bootstrap.profile.today_photos).toEqual(pick("new", "moment"));
    expect(account.state.todayPending).toEqual([]);
  });
  it("runs again for an entry that landed while it was writing", async () => {
    const account = setup("parent", [], [landed("a"), landed("b"), ...rows]);
    const answers: (() => void)[] = [];
    account.api.profile = vi.fn((change: any) => new Promise((resolve) => answers.push(() => resolve(answered(account.state.bootstrap.profile, change)))));
    account.state = { ...account.state, todayPending: [{ record: "a", child: "mia" }, { record: "b", child: "mia" }], records: [landed("a")],
      outbox: [saving("b", [file("f1")])] };
    await mount(<Today />);
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(1);
    // b lands while a's write is out; nothing on screen changes after, so only the run after it can pick b up.
    account.state = { ...account.state, outbox: [], records: [landed("a"), landed("b")] };
    await act(async () => { renderer!.update(<Today />); });
    answers[0]();
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(2);
    answers[1]();
    await flush();
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["b-file", "a-file"] } }, 1);
    expect(account.state.todayPending).toEqual([]);
  });
  it("uses the slot hidden by a labor photo when an upload lands", async () => {
    const chosen = Array.from({ length: 12 }, (_, i) => ({ id: "p" + i, child: "mia" }));
    const account = setup("parent", chosen, [landed("a"), ...rows]);
    const labor = { ...landed("check"), data: { birth_step: "check", attachment_ids: ["p0"] } };
    account.state = { ...account.state, todayPending: [{ record: "a", child: "mia" }], records: [landed("a"), labor] };
    await mount(<Today />);
    await flush();
    expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["a-file", ...chosen.slice(1).map(p => p.id)] } }, 1);
    expect(account.state.todayPending).toEqual([]);
  });
  it("keeps one that failed to send, and tries again on the next sync", async () => {
    const account = setup("parent", [], [landed("a"), ...rows]);
    account.api.profile.mockRejectedValueOnce(new Error("offline"));
    account.state = { ...account.state, todayPending: [{ record: "a", child: "mia" }], records: [landed("a")] };
    await mount(<Today />);
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(1);
    expect(account.state.todayPending).toEqual([{ record: "a", child: "mia" }]);
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(1);
    // A sync sets `syncing` before its bootstrap lands: nothing is written on the old one then, only once it's done.
    account.syncing = true;
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.api.profile).toHaveBeenCalledTimes(1);
    account.syncing = false;
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.api.profile).toHaveBeenLastCalledWith({ today_photos_by_child: { mia: ["a-file"] } }, 1);
    expect(account.state.todayPending).toEqual([]);
  });
  it("shows photos still on this phone before a token arrives", async () => {
    const account = setup("parent", []);
    account.getToken = vi.fn(() => new Promise(() => undefined));
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], outbox: [saving("new", [file("f1")])] };
    await mount(<Today />);
    expect(all("Image").map((n) => n.props.source)).toEqual([{ uri: "file:///kept/f1.jpg" }]);
  });
  it("in the chooser, counts the other babies' photos on their way against the room", async () => {
    const account = setup("parent", Array.from({ length: 10 }, (_, n) => ({ id: `p${n}`, child: "leo" })));
    account.state = { ...account.state, todayPending: [{ record: "twins", child: "leo" }], outbox: [saving("twins", [file("f1"), file("f2")])] };
    await mount(<ChooseTodayPhotos />);
    expect(all("Copy")[1].props.children).toBe("0 of 0 chosen");
  });
});

describe("Today shared between the parents (Leon, Dec 11)", () => {
  const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
  /** An API with shared Today: each baby has its list, and her profile's copy is only for older builds. */
  function shared(ids: string[], read: BabyRecord[] = rows, role: "parent" | "caregiver" = "parent") {
    const account = setup(role, [{ id: "stale-copy", child: "mia" }], read);
    // A caregiver's copy of the baby never has the list.
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, shared_today: true,
      children: [{ id: "mia", name: "Mia", space_id: "fam", revision: 1, generation: 1, ...role === "parent" ? { today_photos: ids, today_revision: 1 } : {} }] } };
    // The API's answer: the photos named come off, and those added go first, onto the list as it is there.
    const receipts = new Set<string>();
    account.api.todayPhotos = vi.fn(async (child: any, { add, remove, after, before, before_fallback = [], automatic = [] }: { add: string[]; remove: string[]; after?: string; before?: string; before_fallback?: string[]; automatic?: string[] }) => {
      add = add.filter(id => !automatic.includes(id) || !receipts.has(id));
      automatic.forEach(id => receipts.add(id));
      const now = account.server ?? account.state.bootstrap.children.find((one: any) => one.id === child.id);
      const kept = now.today_photos.filter((id: string) => !remove.includes(id));
      if (before && !kept.includes(before)) before = before_fallback.find(id => kept.includes(id));
      const offset = after && kept.includes(after) ? kept.indexOf(after) + 1
        : before && kept.includes(before) ? kept.indexOf(before) : after ? kept.length : 0;
      kept.splice(offset, 0, ...add.filter(id => !kept.includes(id)));
      account.server = { ...now, today_photos: kept, today_revision: now.today_revision + 1 };
      return account.server;
    });
    return account;
  }
  const mia = () => mock.baby.state.bootstrap.children.find((one: any) => one.id === "mia");

  it("reads each baby's shared list, not her own copy, and gives each baby its own twelve", async () => {
    const { chosenPhotos, chosenFor } = await import("./today-photos");
    const account = shared(["moment-file"]);
    expect(chosenPhotos(account.state.bootstrap)).toEqual([{ id: "moment-file", child: "mia" }]);
    expect(chosenFor(account.state.bootstrap, "mia")).toEqual(["moment-file"]);
    const twoBabies = { ...account.state, bootstrap: { ...account.state.bootstrap, children: [...account.state.bootstrap.children,
      { id: "leo", name: "Leo", space_id: "fam", revision: 1, today_photos: Array.from({ length: legacyTodayPhotos }, (_, n) => `p${n}`) }] } };
    expect(roomOnToday(twoBabies, "leo")).toBe(0);
    expect(roomOnToday(twoBabies, "mia")).toBe(legacyTodayPhotos - 1);
    // A caregiver's copy of a baby has no list at all.
    expect(chosenPhotos({ ...account.state.bootstrap, children: [{ id: "mia", name: "Mia", revision: 1 }] })).toEqual([]);
  });
  it("rejects a legacy retry without replacing the list or writing a temporarily trashed photo out of Today", async () => {
    const account = shared(["moment-file", "milestone-file"]);
    account.api.readBootstrap = vi.fn(async () => ({ ...account.state.bootstrap, children: [{ ...mia(), today_photos: ["moment-file"] }] }));
    await expect(changeTodayPhotos(account, list => list, undefined, "mia")).rejects.toThrow(/server version/);
    expect(account.api.readBootstrap).toHaveBeenCalledOnce();
    expect(account.api.todayPhotos).not.toHaveBeenCalled();
    expect(mia().today_photos).toEqual(["moment-file", "milestone-file"]);
  });
  it("saves only what she added and took off, so the other parent's change since stays", async () => {
    const account = shared(["moment-file", "milestone-file"]);
    // The other parent added one this phone hasn't read yet.
    account.server = { ...mia(), today_photos: ["theirs", "moment-file", "milestone-file"], today_revision: 2 };
    await changeTodayPhotos(account, (list) => listWith(list, "mia", ["journal-file", "moment-file"]));
    expect(account.api.todayPhotos).toHaveBeenCalledWith(expect.objectContaining({ id: "mia", space_id: "fam" }),
      { add: ["journal-file"], remove: ["milestone-file"] }, 1);
    expect(account.api.profile).not.toHaveBeenCalled();
    expect(mia().today_photos).toEqual(["journal-file", "theirs", "moment-file"]);
    expect(mia().today_revision).toBe(3);
  });
  it("tells her a Just me photo can't go on Today, in the chooser before anything is sent, and from the API", async () => {
    const mine = { ...row("private", "journal", { moment: true }), space_id: "mine" };
    const account = shared([], [...rows, mine]);
    await mount(<ChooseTodayPhotos />);
    await flush();
    const tile = () => all("PressTarget").find((n) => String(n.props.accessibilityLabel).startsWith("Photo") && n.props.id === "private-file")
      ?? renderer!.root.findAll((n) => n.props.id === "private-file" && typeof n.props.onPress === "function")[0];
    await act(async () => { tile().props.onPress(); });
    expect(mock.toast).toHaveBeenCalledWith("Just me photos can’t go on Today. Share the moment with the family first.");
    expect(tile().props.accessibilityState.checked).toBe(false);
    // Should the API find it (say it moved to Just me on the other phone), she's told the same.
    account.api.todayPhotos.mockRejectedValueOnce(new ApiError("Just me photos can’t go on Today. Share the moment with the family first.", 422));
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["moment-file"])))
      .rejects.toThrow("Just me photos can’t go on Today. Share the moment with the family first.");
    const refused = "Birth day photos can’t go on Today. Choose another photo.";
    account.api.todayPhotos.mockRejectedValueOnce(new ApiError(refused, 422));
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["moment-file"]))).rejects.toThrow(refused);
    account.api.todayPhotos.mockRejectedValueOnce(new ApiError("Some details need review.", 422));
    await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["moment-file"]))).rejects.toThrow(todayFull);
  });
  it("shows the other parent's change on the pager in place, and nothing under it moves", async () => {
    shared(["moment-file"]);
    await mount(<Today />);
    await flush();
    expect(shown()).toEqual(["moment-file"]);
    const slot = () => renderer!.root.find((n) => n.props.testID === "today-photos").props.style.height;
    // Her phone reads the other parent's change (/changes), while she's on Today.
    await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Below")[0], async () => {
      await mock.baby.commit((s: any) => ({ ...s, bootstrap: { ...s.bootstrap, children: s.bootstrap.children.map((one: any) =>
        ({ ...one, today_photos: ["milestone-file", "moment-file"], today_revision: 2 })) } }));
      renderer!.update(<Today />);
    }, { ignore: ["Image", "PressTarget", "Pressable", "Icon", "Copy", "FlatList", "Page", "View", "Text"] });
    expect(shown()).toEqual(["milestone-file", "moment-file"]);
    expect(slot()).toBe(room);
  });
  it("puts a photo she added for Today on the shared list once its entry saves, but not one kept Just me", async () => {
    const landed = (id: string, space: string) => ({ ...row(id, "journal", { moment: true }), space_id: space });
    const account = shared([], [landed("a", "fam"), landed("b", "mine"), ...rows]);
    account.state = { ...account.state, todayPending: [{ record: "a", child: "mia" }, { record: "b", child: "mia" }],
      records: [landed("a", "fam"), landed("b", "mine")] };
    await mount(<Today />);
    await flush();
    expect(account.api.todayPhotos).toHaveBeenCalledWith(expect.objectContaining({ id: "mia" }), { add: ["a-file"], remove: [] }, 1);
    expect(account.state.todayPending).toEqual([]);
    expect(mia().today_photos).toEqual(["a-file"]);
  });

  const landedRow = (id: string, space = "fam") => ({ ...row(id, "journal", { moment: true }), space_id: space });
  /** She asked for this entry's photos on Today, and its save has gone. */
  const asked = (account: any, ...landed: BabyRecord[]) => {
    account.state = { ...account.state, todayPending: landed.map((one) => ({ record: one.id, child: "mia" })), records: landed };
  };
  it("keeps a partially landed pick together through a chooser save", async () => {
    const account = shared([], [landedRow("a")]);
    asked(account, landedRow("a"));
    account.state.todayPending = ["a", "b"].map(record => ({ record, child: "mia", batch: "a" }));
    account.state.outbox = [{ type: "save", id: "save-b", record: landedRow("b"), space_id: "fam", generation: 1,
      files: [{ id: "last", uri: "file:///last.jpg", name: "last.jpg", mime_type: "image/jpeg" }] }];
    await mount(<ChooseTodayPhotos />);
    await flush();
    expect(all("SavedThumb").map(n => n.props.id)).not.toContain("a-file");
    await act(async () => { all("Screen")[0].props.footer.props.onPress(); await flush(); });
    expect(account.api.todayPhotos).not.toHaveBeenCalled();
    expect(account.state.todayPending).toHaveLength(2);
  });
  it.each([{ error: "Storage full" }, { attempts: 1, hold_until: new Date(Date.now() + 60000).toISOString() }])(
    "shows finished photos while the remaining upload is paused %o", async pause => {
      const account = shared([], [landedRow("a")]);
      asked(account, landedRow("a"));
      mia().today_more = [];
      account.state.todayPending = ["a", "b"].map(record => ({ record, child: "mia", batch: "a" }));
      account.state.outbox = [{ type: "save", id: "save-b", record: landedRow("b"), space_id: "fam", generation: 1, ...pause,
        files: [{ id: "last", uri: "file:///last.jpg", name: "last.jpg", mime_type: "image/jpeg" }] }];
      await mount(<Today />);
      await flush();
      expect(account.api.todayPhotos.mock.calls[0][1].add).toEqual(["a-file"]);
      expect(account.state.todayPending).toEqual([{ record: "b", child: "mia", batch: "a", after: "a-file" }]);
      account.state = { ...account.state, records: [landedRow("a"), landedRow("b")], outbox: [] };
      await act(async () => { renderer!.update(<Today />); });
      await flush();
      expect(account.api.todayPhotos.mock.calls.at(-1)[1]).toMatchObject({ after: "a-file", add: ["b-file"] });
      expect(account.server.today_photos).toEqual(["a-file", "b-file"]);
    });
  it.each([true, false])("keeps a resumed pick together when its last confirmed photo is removed ahead of an unrelated photo (vault failed %s)", async failed => {
    const account = shared(["unrelated"]);
    mia().today_more = [];
    const first = landedRow("a"), last = landedRow("b");
    const ids = Array.from({ length: 12 }, (_, i) => "picked-" + i);
    first.data.attachment_ids = ids.slice(0, 10);
    last.data.attachment_ids = ids.slice(10);
    asked(account, first);
    account.state.todayPending = ["a", "b"].map(record => ({ record, child: "mia", batch: "pick" }));
    account.state.outbox = [{ type: "save", id: "save-b", record: last, space_id: "fam", generation: 1, error: "Storage full",
      files: [{ id: "last", uri: "file:///last.jpg", name: "last.jpg", mime_type: "image/jpeg" }] }];
    if (failed) account.commit.mockImplementationOnce(async () => { throw Error("storage full"); });
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual([...ids.slice(0, 10), "unrelated"]);
    account.server = { ...account.server, today_photos: [...ids.slice(0, 9), "unrelated"], today_revision: account.server.today_revision + 1 };
    Object.assign(mia(), account.server);
    account.state = { ...account.state, records: [first, last], outbox: [] };
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.server.today_photos).toEqual([...ids.slice(0, 9), ...ids.slice(10), "unrelated"]);
  });
  it("uses the reply for placement even when a newer list lands before the vault commit", async () => {
    const account = shared(["c-file"]);
    mia().today_more = [];
    asked(account, landedRow("a"));
    account.state.todayPending = ["a", "b"].map(record => ({ record, child: "mia", batch: "pick" }));
    account.state.outbox = [{ type: "save", id: "save-b", record: landedRow("b"), space_id: "fam", generation: 1,
      error: "Storage full", files: [] }];
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    send.mockImplementationOnce(async (...args: unknown[]) => {
      const reply = await apply(...args);
      account.server = { ...reply, today_photos: ["x-file", "c-file"], today_revision: reply.today_revision + 1 };
      Object.assign(mia(), account.server);
      return reply;
    });
    await mount(<Today />);
    await flush();
    expect(mia().today_photos).toEqual(["x-file", "c-file"]);
    expect(account.state.todayPending).toEqual([expect.objectContaining({ record: "b", after: "a-file", before: "c-file" })]);
    account.state = { ...account.state, records: [landedRow("a"), landedRow("b")], outbox: [] };
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.server.today_photos).toEqual(["x-file", "b-file", "c-file"]);
  });
  it("does not display an acknowledged pending part removed before vault recovery", async () => {
    const account = shared([]);
    mia().today_more = [];
    asked(account, landedRow("a"));
    account.commit.mockImplementationOnce(async () => { throw Error("storage full"); });
    await expect(changeTodayPhotos(account, () => [{ id: "a-file", child: "mia" }], () => true)).rejects.toBeInstanceOf(SavedNotKept);
    Object.assign(mia(), { today_photos: ["x-file"], today_revision: 5 });
    let chosen: string[] = [];
    function ReadChoices() { chosen = useTodayPhotos("mia").chosen; return null; }
    await mount(<ReadChoices />);
    expect(chosen).toEqual(["x-file"]);
    expect(account.state.todayPending).toHaveLength(1);
  });
  it("keeps resumed photos behind the surviving part when the last photo was removed", async () => {
    const account = shared(["a-file"]);
    mia().today_more = [];
    asked(account, landedRow("b"), landedRow("c"));
    account.state.todayPending = ["b", "c"].map(record => ({ record, child: "mia", batch: "a", after: "gone-file" }));
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(["a-file", "b-file", "c-file"]);
  });
  it("prepends a manual album add independently of another part waiting before the same photo", async () => {
    const account = shared(["c-file"], [landedRow("u"), landedRow("b")]);
    mia().today_more = [];
    account.state.todayPending = [{ record: "b", child: "mia", batch: "a", before: "c-file" }];
    account.server = { ...mia(), today_photos: ["x-file", "c-file"] };
    await changeTodayPhotos(account, now => [{ id: "u-file", child: "mia" }, ...now]);
    expect(account.server.today_photos).toEqual(["u-file", "x-file", "c-file"]);
    expect(account.state.todayPending).toHaveLength(1);
  });
  it("keeps the first anchor on a server that only understands before", async () => {
    const account = shared([]);
    mia().today_more = [];
    const ids = Array.from({ length: 102 }, (_, i) => "picked-" + i);
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    send.mockImplementationOnce(apply).mockImplementationOnce(async () => {
      await apply(mia(), { add: ["theirs"], remove: [] });
      throw new ApiError("Extra input", 422);
    });
    await changeTodayPhotos(account, () => ids.map(id => ({ id, child: "mia" })));
    expect(send.mock.calls[1][1].before_fallback).toEqual([ids[101]]);
    expect(send.mock.calls[2][1]).toEqual({ add: ids.slice(0, 100), remove: [], before: ids[100] });
    expect(account.server.today_photos).toEqual(["theirs", ...ids]);
  });
  it.each(["between requests", "removed anchor", "lost tail", "before retry", "synced before retry", "lost first reply"])("keeps a leading pick together when another parent prepends %s", async timing => {
    const account = shared([]);
    mia().today_more = [];
    const removed = timing === "removed anchor" || timing === "lost tail";
    const ids = Array.from({ length: removed ? 102 : 101 }, (_, i) => "picked-" + i);
    const entries = Array.from({ length: 11 }, (_, i) => {
      const entry = landedRow("part-" + i);
      entry.data.attachment_ids = ids.slice(i * 10, i * 10 + 10);
      return entry;
    });
    asked(account, ...entries);
    account.state.todayPending = entries.map(entry => ({ record: entry.id, child: "mia", batch: "pick" }));
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    if (timing === "lost first reply" || timing === "lost tail") send.mockImplementationOnce(async (...args: unknown[]) => {
      await apply(...args);
      await apply(mia(), { add: ["theirs"], remove: removed ? [ids[100]] : [] });
      throw Error("Lost reply.");
    });
    else send.mockImplementationOnce(apply).mockImplementationOnce(async (...args: unknown[]) => {
      expect(account.server.today_photos).toEqual(ids.slice(100));
      await apply(mia(), { add: ["theirs"], remove: timing === "removed anchor" ? [ids[100]] : [] });
      if (timing !== "removed anchor" && timing !== "between requests") throw Error("No signal.");
      return apply(...args);
    });
    await mount(<Today />);
    await flush();
    if (timing !== "removed anchor" && timing !== "between requests") {
      expect(account.state.todayPending).toHaveLength(11);
      if (timing === "synced before retry" || timing === "lost first reply" || timing === "lost tail") Object.assign(mia(), account.server);
      account.changeTick = 1;
      await act(async () => { renderer!.update(<Today />); });
      await flush();
    }
    expect(account.server.today_photos).toEqual(["theirs", ...ids.filter((_, i) => !removed || i !== 100)]);
    expect(account.state.todayPending).toHaveLength(0);
  });
  it("keeps a synced tail behind a co-parent addition when the chooser adds another photo", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => "picked-" + i);
    const entries = Array.from({ length: 11 }, (_, i) => {
      const entry = landedRow("part-" + i);
      entry.data.attachment_ids = ids.slice(i * 10, i * 10 + 10);
      return entry;
    });
    const account = shared(["x-file", ids[100]], [landedRow("u"), landedRow("x"), ...entries]);
    mia().today_more = [];
    asked(account, ...entries);
    account.state.todayPending = entries.map(entry => ({ record: entry.id, child: "mia", batch: "pick" }));
    account.syncing = true;
    await mount(<Today />);
    await flush();
    expect(shown()).toEqual(["x-file", ...ids]);
    await act(async () => { renderer!.update(<ChooseTodayPhotos />); });
    await flush();
    await act(async () => {
      renderer!.root.findAll(one => one.props.id === "u-file" && typeof one.props.onPress === "function")[0].props.onPress();
    });
    await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
    await flush();
    expect(account.server.today_photos).toEqual(["u-file", "x-file", ...ids]);
    expect(account.state.todayPending).toHaveLength(0);
  });
  it.each([true, false])("resumes after a confirmed hundred and respects a shared removal (%s)", async removed => {
    const account = shared(["anchor"]);
    mia().today_more = [];
    const ids = Array.from({ length: 101 }, (_, i) => "resumed-" + i);
    const entries = Array.from({ length: 11 }, (_, i) => {
      const entry = landedRow("part-" + i);
      entry.data.attachment_ids = ids.slice(i * 10, i * 10 + 10);
      return entry;
    });
    asked(account, ...entries);
    account.state.todayPending = entries.map(entry => ({ record: entry.id, child: "mia", batch: "pick", after: "anchor" }));
    const send = account.api.todayPhotos, original = send.getMockImplementation();
    send.mockImplementationOnce(original).mockRejectedValueOnce(new Error("No signal."));
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(["anchor", ...ids.slice(0, 100)]);
    expect(account.state.todayPending).toHaveLength(11);
    if (removed) {
      account.server = { ...account.server, today_photos: account.server.today_photos.filter((id: string) => id !== ids[30]), today_revision: account.server.today_revision + 1 };
      Object.assign(mia(), account.server);
    }
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.server.today_photos).toEqual(["anchor", ...ids.filter(id => !removed || id !== ids[30])]);
    expect(account.state.todayPending).toHaveLength(0);
  });
  it("retries an anchored resume on the earlier unlimited API without before", async () => {
    const account = shared(["a-file", "c-file"]);
    mia().today_more = [];
    asked(account, landedRow("b"));
    account.state.todayPending = [{ record: "b", child: "mia", batch: "a", after: "a-file", before: "c-file" }];
    account.api.todayPhotos.mockRejectedValueOnce(new ApiError("Extra input", 422));
    await mount(<Today />);
    await flush();
    expect(account.api.todayPhotos.mock.calls[0][1].before).toBe("c-file");
    expect(account.api.todayPhotos.mock.calls[1][1]).toEqual({ after: "a-file", add: ["b-file"], automatic: ["b-file"], remove: [] });
    expect(account.server.today_photos).toEqual(["a-file", "b-file", "c-file"]);
    expect(account.state.todayPending).toHaveLength(0);
  });
  it("respects a manual add removed by a co-parent while the rest of a pick uploads", async () => {
    const account = shared([]);
    mia().today_more = [];
    const first = landedRow("a"), last = landedRow("b");
    const ids = Array.from({ length: 12 }, (_, i) => "picked-" + i);
    first.data.attachment_ids = ids.slice(0, 10);
    last.data.attachment_ids = ids.slice(10);
    asked(account, first);
    account.state.todayPending = ["a", "b"].map(record => ({ record, child: "mia", batch: "pick" }));
    account.state.outbox = [{ type: "save", id: "save-b", record: last, space_id: "fam", generation: 1,
      files: [{ id: "last", uri: "file:///last.jpg", name: "last.jpg", mime_type: "image/jpeg" }] }];
    await changeTodayPhotos(account, list => listWith(list, "mia", [ids[0]]));
    expect(account.server.today_photos).toEqual([ids[0]]);
    account.server = { ...account.server, today_photos: [], today_revision: account.server.today_revision + 1 };
    Object.assign(mia(), account.server);
    account.state = { ...account.state, records: [first, last], outbox: [] };
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(ids.slice(1));
    expect(account.state.todayPending).toHaveLength(0);
  });
  it("uses the surviving next photo when the former predecessor is gone", async () => {
    const account = shared(["x-file", "c-file"]);
    mia().today_more = [];
    asked(account, landedRow("b"));
    account.state.todayPending = [{ record: "b", child: "mia", batch: "a", after: "a-file", before: "c-file" }];
    account.server = { ...mia(), today_photos: ["x-file", "y-file", "c-file"] };
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(["x-file", "y-file", "b-file", "c-file"]);
  });
  it("keeps a resumed leading part beside the next one when another parent prepends a photo", async () => {
    const account = shared(["c-file"]);
    mia().today_more = [];
    asked(account, landedRow("b"));
    account.state.todayPending = [{ record: "b", child: "mia", batch: "a", after: "a-file", before: "c-file" }];
    account.server = { ...mia(), today_photos: ["x-file", "c-file"] };
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(["x-file", "b-file", "c-file"]);
    expect(account.state.todayPending).toHaveLength(0);
  });
  it("keeps the middle part in order when the server loses the preceding photo before sync", async () => {
    const account = shared(["a-file", "c-file"]);
    mia().today_more = [];
    asked(account, landedRow("b"));
    account.state.todayPending = [{ record: "b", child: "mia", batch: "a", after: "a-file", before: "c-file" }];
    account.server = { ...mia(), today_photos: ["c-file"] };
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(["b-file", "c-file"]);
    expect(account.state.todayPending).toHaveLength(0);
  });
  it("inserts the middle part before a later upload when the first part has been removed", async () => {
    const account = shared(["p-file"]);
    mia().today_more = [];
    asked(account, landedRow("c"));
    account.state.todayPending = ["b", "c"].map(record => ({ record, child: "mia", batch: "a", after: "a-file" }));
    account.state.outbox = [{ type: "save", id: "save-b", record: landedRow("b"), space_id: "fam", generation: 1,
      attempts: 1, hold_until: new Date(Date.now() + 60000).toISOString(),
      files: [{ id: "middle", uri: "file:///middle.jpg", name: "middle.jpg", mime_type: "image/jpeg" }] }];
    await mount(<Today />);
    await flush();
    expect(account.server.today_photos).toEqual(["p-file", "c-file"]);
    expect(account.state.todayPending[0].before).toBe("c-file");
    account.state = { ...account.state, records: [landedRow("b"), landedRow("c")], outbox: [] };
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.server.today_photos).toEqual(["p-file", "b-file", "c-file"]);
  });
  it("adds all parts of a pick in their original order", async () => {
    const account = shared([], [landedRow("a"), landedRow("b")]);
    asked(account, landedRow("a"), landedRow("b"));
    account.state.todayPending = account.state.todayPending.map((one: object) => ({ ...one, batch: "a" }));
    await mount(<Today />);
    await flush();
    expect(account.api.todayPhotos.mock.calls[0][1].add).toEqual(["a-file", "b-file"]);
  });
  it.each([true, false])("remembers the first reply after a removal before the second reply (anchored %s)", async anchored => {
    const base = anchored ? ["anchor"] : [];
    const account = shared(base);
    mia().today_more = [];
    const ids = Array.from({ length: 201 }, (_, i) => "photo-" + i);
    const entries = Array.from({ length: 21 }, (_, i) => {
      const entry = landedRow("part-" + i);
      entry.data.attachment_ids = ids.slice(i * 10, i * 10 + 10);
      return entry;
    });
    asked(account, ...entries.slice().reverse());
    if (anchored) account.state.todayPending = entries.map(entry => ({ record: entry.id, child: "mia", batch: "pick", after: "anchor" }));
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    send.mockImplementationOnce(apply).mockImplementationOnce(async (...args: unknown[]) => {
      expect(account.server.today_photos).toEqual(anchored ? ["anchor", ...ids.slice(0, 100)] : [ids[200]]);
      account.server = { ...account.server, today_photos: anchored ? ["anchor", ...ids.slice(1, 100)] : [], today_revision: account.server.today_revision + 1 };
      return apply(...args);
    }).mockRejectedValueOnce(new Error("No signal."));
    await mount(<Today />);
    await flush();
    expect(send).toHaveBeenCalledTimes(3);
    expect(mia().today_photos).toEqual(anchored ? ["anchor", ...ids.slice(1, 200)] : ids.slice(100, 200));
    account.changeTick = 1;
    await act(async () => { renderer!.update(<Today />); });
    await flush();
    expect(account.server.today_photos).toEqual(anchored ? ["anchor", ...ids.slice(1)] : ids.slice(0, 200));
    expect(account.state.todayPending).toHaveLength(0);
  });

  let showOnToday: ReturnType<typeof useShowOnToday>;
  const Show = () => { showOnToday = useShowOnToday(); return null; };

  describe("caregivers (review, Dec 11)", () => {
    it("can't change a baby's Today once it's shared: only a parent of that baby can", () => {
      const account = shared([], rows, "caregiver"), baby = account.state.bootstrap.children[0];
      expect(canChangeToday(account.state.bootstrap, baby)).toBe(false);
      expect(canChangeToday(shared([]).state.bootstrap, baby)).toBe(true);
      // Before shared Today each person had her own, a caregiver too.
      expect(canChangeToday({ ...account.state.bootstrap, shared_today: undefined }, baby)).toBe(true);
    });
    it("gives a caregiver no chooser, only why", async () => {
      shared([], rows, "caregiver");
      await mount(<ChooseTodayPhotos />);
      expect(all("Notice").map((n) => n.props.children)).toEqual(["Only a parent chooses Today’s photos."]);
      expect(all("Screen")[0].props.footer).toBeUndefined();
    });
    it("never puts a caregiver's photo on its way to Today, and says why", async () => {
      const account = shared([], [landedRow("a"), ...rows], "caregiver");
      account.state = { ...account.state, records: [landedRow("a")] };
      await mount(<Show />);
      expect(await showOnToday("a", "mia")).toBe(onlyParent);
      expect(account.state.todayPending).toBeUndefined();
    });
    it("lets a caregiver's waiting photo go without sending it, as after she's made a caregiver", async () => {
      const account = shared([], [landedRow("a"), ...rows], "caregiver");
      asked(account, landedRow("a"));
      await mount(<Today />);
      await flush();
      expect(account.api.todayPhotos).not.toHaveBeenCalled();
      expect(account.state.todayPending).toEqual([]);
    });
    it.each(["reply", "commit"])("retries pending choices after an access update at %s that leaves the parent in place", async timing => {
      const account = shared([], [landedRow("a")]);
      asked(account, landedRow("a"));
      const send = account.api.todayPhotos, apply = send.getMockImplementation();
      send.mockImplementationOnce(async (...args: unknown[]) => {
        const reply = await apply(...args);
        if (timing === "reply") account.state.bootstrap.spaces[1].access_version++;
        else account.commit.mockImplementationOnce(async (write: (state: any) => any) => {
          account.state.bootstrap.spaces[1].access_version++;
          account.state = write(account.state);
        });
        return reply;
      });
      await mount(<Today />);
      await flush();
      expect(account.state.todayPending).toHaveLength(1);
      account.changeTick = 1;
      await act(async () => { renderer!.update(<Today />); });
      await flush();
      expect(account.state.todayPending).toEqual([]);
      expect(mia().today_photos).toEqual(["a-file"]);
    });
    it("lets a waiting photo go when the API says she isn't the baby's parent now, and never sends it again", async () => {
      const account = shared([], [landedRow("a"), ...rows]);
      asked(account, landedRow("a"));
      account.api.todayPhotos = vi.fn(async () => { throw new ApiError("Only a parent can change Today’s photos", 403); });
      await mount(<Today />);
      await flush();
      expect(account.api.todayPhotos).toHaveBeenCalledTimes(1);
      expect(account.state.todayPending).toEqual([]);
      account.changeTick = 1;
      await act(async () => { renderer!.update(<Today />); });
      await flush();
      expect(account.api.todayPhotos).toHaveBeenCalledTimes(1);
    });
    it("keeps a waiting photo when a save fails for any other reason, to try again", async () => {
      const account = shared([], [landedRow("a"), ...rows]);
      asked(account, landedRow("a"));
      account.api.todayPhotos = vi.fn(async () => { throw new ApiError("Couldn’t reach Håfa", 0); });
      await mount(<Today />);
      await flush();
      expect(account.state.todayPending).toEqual([{ record: "a", child: "mia" }]);
    });
  });

  describe("answers that land out of order (review, Dec 11)", () => {
    const baby = (extra: object = {}) => ({ id: "mia", name: "Mia", space_id: "fam", generation: 1, revision: 2, today_photos: ["b", "a"], today_revision: 3, ...extra });
    it("keeps a newer list this phone has over an older answer's, and takes a newer answer's", () => {
      const older = baby({ name: "Mia Rose", revision: 3, today_photos: ["a"], today_revision: 2 });
      expect(mergeChildToday(baby(), older, true)).toEqual({ ...older, today_photos: ["b", "a"], today_revision: 3 });
      const newer = baby({ today_photos: ["c", "b", "a"], today_revision: 4 });
      expect(mergeChildToday(baby(), newer, true)).toBe(newer);
    });
    it("takes the answer's list in another space or generation, without one when she isn't the parent, or before shared Today", () => {
      const older = baby({ today_photos: ["a"], today_revision: 1 });
      expect(mergeChildToday(baby(), { ...older, space_id: "other" }, true)).toEqual({ ...older, space_id: "other" });
      expect(mergeChildToday(baby(), { ...older, generation: 2 }, true)).toEqual({ ...older, generation: 2 });
      const { today_photos: _, today_revision: __, ...plain } = older;
      expect(mergeChildToday(baby(), plain, true)).toEqual(plain);
      expect(mergeChildToday(baby(), older, false)).toBe(older);
    });
    it("keeps it over a bootstrap, and over a baby edit's answer, read before her Today change landed", () => {
      const state = shared(["b", "a"]).state;
      state.bootstrap.children = [baby()];
      const read = { ...state.bootstrap, children: [baby({ today_photos: ["a"], today_revision: 2, name: "Mia Rose" })] };
      expect(bootstrapChildren(state.bootstrap, read)).toEqual([baby({ name: "Mia Rose" })]);
      expect(withSavedChild(state.bootstrap, baby({ revision: 3, today_photos: ["a"], today_revision: 2 })).children).toEqual([baby({ revision: 3 })]);
    });
  });

  it("in the chooser, sends only what she ticked and unticked, so the other parent's change while it's open stays (review, Dec 11)", async () => {
    const account = shared(["moment-file", "milestone-file"]);
    await mount(<ChooseTodayPhotos />);
    await flush();
    // The other parent takes the milestone off and puts the journal photo on, and this phone reads it while it's open.
    account.server = { ...mia(), today_photos: ["journal-file", "moment-file"], today_revision: 2 };
    await act(async () => {
      await account.commit((s: any) => ({ ...s, bootstrap: { ...s.bootstrap, children: [account.server] } }));
      renderer!.update(<ChooseTodayPhotos />);
    });
    const tile = (id: string) => renderer!.root.findAll((n) => n.props.id === id && typeof n.props.onPress === "function")[0];
    // She takes the moment off.
    await act(async () => { tile("moment-file").props.onPress(); });
    await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
    expect(account.api.todayPhotos).toHaveBeenCalledWith(expect.objectContaining({ id: "mia" }), { add: [], remove: ["moment-file"] }, 1);
    expect(mia().today_photos).toEqual(["journal-file"]);
  });

  it("in a full chooser, never takes off a photo the other parent added that it had no room to tick (review, Dec 11)", async () => {
    const many = Array.from({ length: 13 }, (_, n) => row(`p${n}`, "journal", { moment: true }));
    const account = shared(many.slice(0, 12).map((one) => `${one.id}-file`), many);
    await mount(<ChooseTodayPhotos />);
    await flush();
    // The other parent swaps p0 for p12 while it's open: twelve on Today, and this page has no room left to tick p12.
    account.server = { ...mia(), today_photos: ["p12-file", ...many.slice(1, 12).map((one) => `${one.id}-file`)], today_revision: 2 };
    await act(async () => {
      await account.commit((s: any) => ({ ...s, bootstrap: { ...s.bootstrap, children: [account.server] } }));
      renderer!.update(<ChooseTodayPhotos />);
    });
    const tile = (id: string) => renderer!.root.findAll((n) => n.props.id === id && typeof n.props.onPress === "function")[0];
    // She unticks p1 and saves: only p1 comes off; p12, which she never saw ticked, stays.
    await act(async () => { tile("p1-file").props.onPress(); });
    await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
    const sent = account.api.todayPhotos.mock.calls.at(-1)[1];
    expect(sent.remove).toContain("p1-file");
    expect(sent.remove).not.toContain("p12-file");
  });

  it("sends nothing when only the order changed: the API keeps the list newest first (review, Dec 11)", async () => {
    const account = shared(["moment-file", "milestone-file"]);
    await changeTodayPhotos(account, (list) => listWith(list, "mia", ["milestone-file", "moment-file"]));
    expect(account.api.todayPhotos).not.toHaveBeenCalled();
  });

  it("counts a landed photo against its own baby's room, not another baby's list, and not one the next settle lets go (review, Dec 11)", () => {
    const account = shared([]);
    const state = { ...account.state, bootstrap: { ...account.state.bootstrap, children: [...account.state.bootstrap.children,
      { id: "leo", name: "Leo", space_id: "fam", revision: 1, today_photos: ["a-file"], today_revision: 1 }] },
    todayPending: [{ record: "a", child: "mia" }, { record: "b", child: "mia" }], records: [landedRow("a"), landedRow("b", "mine")] };
    // Mia's own list doesn't have a-file, so it takes her room; b is Just me, so it takes none.
    expect(roomOnToday(state, "mia")).toBe(legacyTodayPhotos - 1);
  });

  it("doesn't show a landed photo on Today that the next settle lets go (review, Dec 11)", async () => {
    const account = shared(["moment-file"], [landedRow("b", "mine"), ...rows]);
    asked(account, landedRow("b", "mine"));
    // Before the settle can run.
    account.bootstrapFresh = () => false;
    await mount(<Today />);
    await flush();
    expect(shown()).toEqual(["moment-file"]);
  });

  describe("a save the API took but this phone couldn't keep, with Today shared (#1076)", () => {
    it("shows what the API saved, and her next change builds on it", async () => {
      const account = shared(["moment-file", "milestone-file"]);
      account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
      await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["milestone-file"]))).rejects.toBeInstanceOf(SavedNotKept);
      expect(mia().today_photos).toEqual(["moment-file", "milestone-file"]);
      await mount(<Today />);
      await flush();
      expect(shown()).toEqual(["milestone-file"]);
      // Kept first, then only her new change is sent.
      await changeTodayPhotos(account, (list) => listWith(list, "mia", []));
      expect(account.api.todayPhotos).toHaveBeenLastCalledWith(expect.objectContaining({ id: "mia" }), { add: [], remove: ["milestone-file"] }, 1);
      expect(mia().today_photos).toEqual([]);
    });
    it("keeps a newer list this phone read since, over the one it couldn't keep", async () => {
      const account = shared(["moment-file", "milestone-file"]);
      account.commit.mockImplementationOnce(async () => { throw new Error("The phone is full."); });
      await expect(changeTodayPhotos(account, (list) => listWith(list, "mia", ["milestone-file"]))).rejects.toBeInstanceOf(SavedNotKept);
      // The other parent's later change reaches this phone first.
      await account.commit((s: any) => ({ ...s, bootstrap: { ...s.bootstrap, children: [{ ...mia(), today_photos: ["journal-file", "milestone-file"], today_revision: 5 }] } }));
      await mount(<Today />);
      await flush();
      expect(shown()).toEqual(["journal-file", "milestone-file"]);
      await changeTodayPhotos(account, (list) => list);
      expect(mia().today_photos).toEqual(["journal-file", "milestone-file"]);
    });
    it("keeps the babies a save got through when a later one fails", async () => {
      const account = shared(["moment-file"]);
      account.state.bootstrap.children.push({ id: "leo", name: "Leo", space_id: "fam", revision: 1, generation: 1, today_photos: [], today_revision: 1 });
      const answer = account.api.todayPhotos.getMockImplementation();
      account.api.todayPhotos.mockImplementation(async (child: any, change: any) => {
        if (child.id === "leo") throw new ApiError("Today shows up to 12 photos. Take one off in Photos for Today first", 422);
        return answer(child, change);
      });
      await expect(changeTodayPhotos(account, (list) => listWith(listWith(list, "mia", ["journal-file", "moment-file"]), "leo", ["x"])))
        .rejects.toThrow(todayFull);
      expect(mia().today_photos).toEqual(["journal-file", "moment-file"]);
      expect(account.state.bootstrap.children.find((one: any) => one.id === "leo").today_photos).toEqual([]);
    });
  });
});

describe("More than twelve on Today (Dec 14)", () => {
  const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
  const id = (n: number) => `p${String(n).padStart(2, "0")}`;
  /** `count` photos on milestones for Mia, and her shared list from an API that keeps more: the first 12, then the rest. */
  function many(count: number, chosen: string[], more = true) {
    const read = Array.from({ length: count }, (_, n) => row(id(n), "milestone", {}));
    const account = setup("parent", [], read), ids = chosen.map((one) => `${one}-file`);
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, shared_today: true,
      children: [{ id: "mia", name: "Mia", space_id: "fam", revision: 1, generation: 1, today_revision: 1,
        today_photos: more ? ids.slice(0, 12) : ids, ...more ? { today_more: ids.slice(12) } : {} }] } };
    let server = account.state.bootstrap.children[0];
    account.api.readBootstrap = vi.fn(async () => ({ ...account.state.bootstrap, children: [server] }));
    account.api.todayPhotos = vi.fn(async (_child: any, { add, remove, after, before }: { add: string[]; remove: string[]; after?: string; before?: string }) => {
      const kept = [...server.today_photos, ...server.today_more ?? []].filter((one: string) => !remove.includes(one));
      const index = after && kept.includes(after) ? kept.indexOf(after) + 1
        : before && kept.includes(before) ? kept.indexOf(before) : after ? kept.length : 0;
      kept.splice(index, 0, ...add.filter(one => !kept.includes(one)));
      server = { ...server, today_photos: kept.slice(0, 12), today_more: kept.slice(12), today_revision: server.today_revision + 1 };
      return server;
    });
    return account;
  }
  const mia = () => mock.baby.state.bootstrap.children.find((one: any) => one.id === "mia");
  const ids40 = Array.from({ length: 40 }, (_, n) => id(39 - n));

  it("knows the limit from the API: unbounded from one that sends the rest apart, 12 from one before it or before shared Today", async () => {
    const { todayLimit, chosenFor } = await import("./today-photos");
    const account = many(40, ids40);
    expect(todayLimit(account.state.bootstrap)).toBe(Infinity);
    expect(chosenFor(account.state.bootstrap, "mia")).toEqual(ids40.map((one) => `${one}-file`));
    expect(roomOnToday(account.state, "mia")).toBe(Infinity);
    expect(todayLimit(many(3, ["p00"], false).state.bootstrap)).toBe(legacyTodayPhotos);
    expect(todayLimit({ ...account.state.bootstrap, shared_today: false })).toBe(legacyTodayPhotos);
  });

  it("never cuts a list to fit: what she chose is kept in her order, and the API decides", () => {
    const chosen = Array.from({ length: 40 }, (_, n) => `x${n}`), other = { id: "o", child: "leo" };
    expect(listWith([other], "mia", chosen)).toEqual([other, ...chosen.map((one) => ({ id: one, child: "mia" }))]);
    expect(withLanded([], [{ child: "mia", ids: chosen }], true, 100)).toHaveLength(40);
    // From an API before it, only as many land as fit, and none she chose is pushed off.
    expect(withLanded(pick("a"), [{ child: "mia", ids: chosen }], true).map((one) => one.id)).toEqual([...chosen.slice(0, 11), "a-file"]);
  });

  it("keeps the rest apart through a newer answer and this phone's own change", async () => {
    const { holding, chosenFor } = await import("./today-photos");
    const account = many(20, ids40.slice(0, 20));
    const kept = mergeChildToday(mia(), { ...mia(), today_photos: ["x"], today_more: [], today_revision: 0 }, true);
    expect(kept.today_more).toHaveLength(8);
    const held = holding(account.state.bootstrap, [{ id: "a", child: "mia" }, { id: "b", child: "mia" }]);
    expect(held.children[0]).toMatchObject({ today_photos: ["a", "b"], today_more: [] });
    expect(chosenFor(held, "mia")).toEqual(["a", "b"]);
  });

  it("turns through 40 with at most nine dots, says where she is, and jumps back to the first", async () => {
    vi.useFakeTimers();
    many(40, ids40);
    await mount(<Today />);
    expect(shown()).toHaveLength(40);
    expect(badge()).toBe("1 of 40");
    const dots = () => all("View").filter((n) => [2, 3].includes(n.props.style?.borderRadius) && n.props.style?.width <= 6);
    expect(dots()).toHaveLength(9);
    // The dot past the window is smaller, so she can tell there are more.
    expect(dots().map((n) => n.props.style.width)).toEqual([6, 6, 6, 6, 6, 6, 6, 6, 4]);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: pageWidth(390), animated: true });
    expect(badge()).toBe("2 of 40");
    await swipeTo(20);
    expect(dots()).toHaveLength(9);
    expect(dots().findIndex((n) => n.props.style.backgroundColor === "#a55")).toBe(4);
    await swipeTo(39);
    expect(current().props.accessibilityLabel).toMatch(/, photo 40 of 40$/);
    expect(current().props.accessibilityActions.map((one: any) => one.name)).toContain("previous");
    expect(current().props.accessibilityActions.map((one: any) => one.name)).not.toContain("next");
    expect(dots().findIndex((n) => n.props.style.backgroundColor === "#a55")).toBe(8);
    await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
    expect(mock.scrollToOffset).toHaveBeenLastCalledWith({ offset: 0, animated: false });
    expect(badge()).toBe("1 of 40");
  });

  it("appends after a missing anchor without restoring it", async () => {
    const account = many(2, [id(0)]);
    const answer = await account.api.todayPhotos(mia(), { add: ["new"], remove: [], after: "gone" });
    expect(answer.today_photos).toEqual([id(0) + "-file", "new"]);
  });
  it("installs the personal reply when the family role changes in the commit queue", async () => {
    const account = many(2, []);
    const boot = account.state.bootstrap;
    const personal = { ...mia(), id: "leo", space_id: boot.personal_space_id };
    boot.children.unshift(personal);
    account.api.todayPhotos.mockResolvedValueOnce({ ...personal, today_photos: ["private"], today_revision: 2 })
      .mockResolvedValueOnce({ ...mia(), today_photos: ["shared"], today_revision: 2 });
    account.commit.mockImplementationOnce(async (write: (s: any) => any) => {
      boot.spaces[1].role = "caregiver";
      delete mia().today_photos;
      delete mia().today_more;
      account.state = write(account.state);
    });
    await expect(changeTodayPhotos(account, () => [{ id: "private", child: "leo" }, { id: "shared", child: "mia" }])).rejects.toThrow();
    expect(account.state.bootstrap.children.find((c: any) => c.id === "leo").today_photos).toEqual(["private"]);
    expect(mia().today_photos).toBeUndefined();
  });

  it("keeps an independent personal save when the family refuses the next change", async () => {
    const account = many(2, []);
    const boot = account.state.bootstrap;
    const personal = { ...mia(), id: "leo", space_id: boot.personal_space_id };
    boot.children.unshift(personal);
    account.api.todayPhotos.mockResolvedValueOnce({ ...personal, today_photos: ["private"], today_revision: 2 })
      .mockRejectedValueOnce(new ApiError("Access changed", 403));
    await expect(changeTodayPhotos(account, () => [{ id: "private", child: "leo" }, { id: "shared", child: "mia" }])).rejects.toThrow();
    expect(account.state.bootstrap.children.find((c: any) => c.id === "leo").today_photos).toEqual(["private"]);
    expect(mia().today_photos).toEqual([]);
  });

  it.each(["role", "generation", "lease", "server"])("discards the committed tail after a %s change", async loss => {
    const account = many(103, []);
    const ids = Array.from({ length: 103 }, (_, n) => id(n) + "-file");
    const send = account.api.todayPhotos;
    send.mockImplementationOnce(send.getMockImplementation()).mockImplementationOnce(async () => {
      const boot = account.state.bootstrap;
      if (loss === "role") {
        boot.spaces[1].role = "caregiver";
        delete boot.children[0].today_photos;
        delete boot.children[0].today_more;
      } else if (loss === "generation") boot.children[0].generation++;
      else if (loss === "lease") account.api.assertLease = () => { throw Error("changed"); };
      else throw new ApiError("Access changed", 403);
      return { ...boot.children[0], today_photos: ids.slice(0, 12), today_more: ids.slice(12), today_revision: 3 };
    });
    await expect(changeTodayPhotos(account, list => listWith(list, "mia", ids))).rejects.toThrow();
    expect(mia().today_photos ?? []).toEqual([]);
    expect(mia().today_more ?? []).toEqual([]);
  });
  it("keeps an interrupted removal of photo 13 open until the server can confirm the whole list", async () => {
    const account = many(13, Array.from({ length: 13 }, (_, i) => id(i)));
    const last = id(12) + "-file", send = account.api.todayPhotos;
    send.mockRejectedValueOnce(Error("offline"));
    await mount(<ChooseTodayPhotos />);
    await flush();
    await act(async () => {
      renderer!.root.findAll(one => one.props.id === last && typeof one.props.onPress === "function")[0].props.onPress();
    });
    const save = async () => {
      await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
      await flush();
    };
    await save();
    account.api.readBootstrap.mockResolvedValueOnce({ ...account.state.bootstrap, children: [{ ...mia(), today_more: undefined }] });
    await save();
    expect(mock.back).not.toHaveBeenCalled();
    expect(mock.toast).toHaveBeenLastCalledWith(expect.stringMatching(/server version/));
    expect(send).toHaveBeenCalledTimes(1);
    expect(mia().today_more).toEqual([last]);
    await save();
    expect(send.mock.calls[1][1].remove).toEqual([last]);
    expect(mia().today_more).toEqual([]);
    expect(mock.back).toHaveBeenCalledOnce();
  });

  it.each([true, false])("keeps a co-parent addition between the first two replies on manual chooser retry unless reselected (%s)", async reselect => {
    const account = many(201, Array.from({ length: 201 }, (_, i) => id(i)));
    const ids = Array.from({ length: 201 }, (_, i) => id(i) + "-file");
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    send.mockImplementationOnce(apply).mockImplementationOnce(async (...args: unknown[]) => {
      await apply(mia(), { add: [ids[0]], remove: [] });
      return apply(...args);
    }).mockRejectedValueOnce(Error("offline"));
    await mount(<ChooseTodayPhotos />);
    await flush();
    for (let page = 0; page < 8; page++) await act(async () => {
      all("Button").find(n => n.props.title === "Show more")!.props.onPress();
    });
    await act(async () => {
      const tiles = new Map(renderer!.root.findAll(one => !!one.props.id && typeof one.props.onPress === "function").map(one => [one.props.id, one]));
      for (const key of ids) tiles.get(key)!.props.onPress();
    });
    const save = async () => {
      await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
      await flush();
    };
    await save();
    expect([...mia().today_photos, ...mia().today_more]).toEqual([ids[0], ids[200]]);
    if (reselect) {
      for (let tap = 0; tap < 2; tap++) await act(async () => renderer!.root.findAll(one =>
        one.props.id === ids[0] && typeof one.props.onPress === "function")[0].props.onPress());
    }
    await save();
    expect([...mia().today_photos, ...mia().today_more]).toEqual(reselect ? [] : [ids[0]]);
  });

  it.each([true, false])("keeps a co-parent removal between the first two replies on manual chooser retry unless reselected (%s)", async reselect => {
    const account = many(201, []);
    const ids = Array.from({ length: 201 }, (_, i) => id(i) + "-file");
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    send.mockImplementationOnce(apply).mockImplementationOnce(async (...args: unknown[]) => {
      await apply(mia(), { add: [], remove: [ids[200]] });
      return apply(...args);
    }).mockRejectedValueOnce(Error("offline"));
    await mount(<ChooseTodayPhotos />);
    await flush();
    for (let page = 0; page < 8; page++) await act(async () => {
      all("Button").find(n => n.props.title === "Show more")!.props.onPress();
    });
    await act(async () => {
      const tiles = new Map(renderer!.root.findAll(one => !!one.props.id && typeof one.props.onPress === "function").map(one => [one.props.id, one]));
      for (const key of ids) tiles.get(key)!.props.onPress();
    });
    const save = async () => {
      await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
      await flush();
    };
    await save();
    expect([...mia().today_photos, ...mia().today_more]).toEqual(ids.slice(100, 200));
    if (reselect) {
      for (let tap = 0; tap < 2; tap++) await act(async () => renderer!.root.findAll(one =>
        one.props.id === ids[200] && typeof one.props.onPress === "function")[0].props.onPress());
    }
    await save();
    expect([...mia().today_photos, ...mia().today_more]).toEqual(reselect ? ids : ids.slice(0, 200));
  });

  it("restores a reselected photo after its removal response was lost", async () => {
    const account = many(1, [id(0)]);
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    send.mockImplementationOnce(async (...args: unknown[]) => { await apply(...args); throw Error("offline"); });
    await mount(<ChooseTodayPhotos />);
    await flush();
    for (let i = 0; i < 2; i++) {
      await act(async () => renderer!.root.findAll(one =>
        one.props.id === id(0) + "-file" && typeof one.props.onPress === "function")[0].props.onPress());
      await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
      await flush();
    }
    expect(send.mock.calls.at(-1)[1].add).toEqual([id(0) + "-file"]);
    expect(mia().today_photos).toEqual([id(0) + "-file"]);
  });
  it.each(["confirmed", "lost", "refresh", "extend"])("reconciles the committed tail after an interrupted pick (%s)", async mode => {
    const account = many(104, []);
    const send = account.api.todayPhotos, apply = send.getMockImplementation();
    if (mode === "lost" || mode === "refresh") send.mockImplementationOnce(async (...args: unknown[]) => { await apply(...args); throw Error("offline"); });
    else send.mockImplementationOnce(apply).mockRejectedValueOnce(new Error("offline"));
    await mount(<ChooseTodayPhotos />);
    await flush();
    for (let page = 0; page < 4; page++) await act(async () => {
      all("Button").find(n => n.props.title === "Show more")!.props.onPress();
    });
    const toggleAll = async () => act(async () => {
      for (let i = 0; i < 103; i++) renderer!.root.findAll(one =>
        one.props.id === id(i) + "-file" && typeof one.props.onPress === "function")[0].props.onPress();
    });
    const save = async () => {
      await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
      await flush();
    };
    await toggleAll();
    await save();
    expect(mia().today_photos).toHaveLength(mode === "lost" || mode === "refresh" ? 0 : 3);
    if (mode === "extend") await act(async () => renderer!.root.findAll(one =>
      one.props.id === id(103) + "-file" && typeof one.props.onPress === "function")[0].props.onPress());
    else await toggleAll();
    if (mode === "refresh") {
      account.state.bootstrap.children = [await apply(mia(), { add: [], remove: [] })];
      await act(async () => { renderer!.update(<ChooseTodayPhotos />); });
    }
    await save();
    if (mode === "extend") expect([...mia().today_photos, ...mia().today_more]).toEqual(Array.from({ length: 104 }, (_, n) => id(n) + "-file"));
    else {
      expect(send.mock.calls.at(-1)[1].remove).toHaveLength(3);
      expect(mia().today_photos).toEqual([]);
    }
  });
  it("keeps a committed tail on interruption and retries only the missing prefix", async () => {
    const account = many(103, []);
    const ids = Array.from({ length: 103 }, (_, n) => id(n) + "-file");
    const save = () => changeTodayPhotos(account, list => listWith(list, "mia", ids));
    account.api.todayPhotos.mockImplementationOnce(account.api.todayPhotos.getMockImplementation()).mockRejectedValueOnce(new Error("offline"));
    await expect(save()).rejects.toThrow("offline");
    expect(mia().today_photos).toEqual(ids.slice(100));
    await save();
    expect([...mia().today_photos, ...mia().today_more]).toEqual(ids);
    expect(account.api.todayPhotos.mock.calls.map((call: any) => call[1].add.length)).toEqual([3, 100, 100]);
  });
  it("lets her choose 32 in the chooser, says how many, and sends them in the order she ticked", async () => {
    const account = many(40, []);
    await mount(<ChooseTodayPhotos />);
    await flush();
    await act(async () => { all("Button").find((n) => n.props.title === "Show more")!.props.onPress(); });
    const tile = (n: number) => renderer!.root.findAll((one) => one.props.id === `${id(n)}-file` && typeof one.props.onPress === "function")[0];
    const order = Array.from({ length: 32 }, (_, n) => (n * 7) % 40);
    for (const n of order) await act(async () => { tile(n).props.onPress(); });
    expect(all("Copy").find((n) => /chosen$/.test(String(n.props.children)))!.props.children).toBe("32 chosen");
    // Room for more: one she didn't tick can still be.
    const unticked = Array.from({ length: 40 }, (_, n) => n).find((n) => !order.includes(n))!;
    expect(tile(unticked).props.accessibilityState).toMatchObject({ checked: false, disabled: false });
    await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
    await flush();
    expect(account.api.todayPhotos).toHaveBeenCalledTimes(1);
    expect(account.api.todayPhotos.mock.calls[0][1]).toEqual({ add: order.map((n) => `${id(n)}-file`), remove: [] });
    expect([...mia().today_photos, ...mia().today_more]).toEqual(order.map((n) => `${id(n)}-file`));
  });

  it("from an API before it, the chooser still stops at 12 and sends nothing past it", async () => {
    many(20, [], false);
    await mount(<ChooseTodayPhotos />);
    await flush();
    const tile = (n: number) => renderer!.root.findAll((one) => one.props.id === `${id(n)}-file` && typeof one.props.onPress === "function")[0];
    for (let n = 0; n < 13; n++) await act(async () => { tile(n).props.onPress(); });
    expect(all("Copy").find((n) => /chosen$/.test(String(n.props.children)))!.props.children).toBe("12 of 12 chosen");
    expect(tile(12).props.accessibilityState).toMatchObject({ checked: false, disabled: true });
  });

  it("takes one off from 40 and sends only that, so none past the first 12 comes off", async () => {
    const account = many(40, ids40);
    await changeTodayPhotos(account, (list) => listWith(list, "mia", list.filter((one) => one.id !== "p05-file").map((one) => one.id)));
    expect(account.api.todayPhotos.mock.calls[0][1]).toEqual({ add: [], remove: ["p05-file"] });
    expect([...mia().today_photos, ...mia().today_more]).toHaveLength(39);
  });

  it("puts every photo of a composer's moment on a Today of 31 once its save has gone, from an API that keeps more", async () => {
    const landed = { ...row("new", "journal", { moment: true }), data: { moment: true, attachment_ids: ["n1", "n2"] } };
    const account = many(31, ids40.slice(9));
    account.state = { ...account.state, todayPending: [{ record: "new", child: "mia" }], records: [landed] };
    account.records = [landed];
    expect(roomOnToday(account.state, "mia")).toBe(Infinity);
    await mount(<Today />);
    await flush();
    expect(account.api.todayPhotos.mock.calls[0][1]).toEqual({ add: ["n1", "n2"], remove: [] });
    expect(account.state.todayPending).toEqual([]);
    expect([...mia().today_photos, ...mia().today_more]).toHaveLength(33);
  });
});

it.each(["saved", "local", "private"])("opens the %s attachment full screen, zooms and closes without sharing", async (kind) => {
  const { PhotoPreview } = await import("../components/photo-preview");
  vi.useFakeTimers({ toFake: ["Date"] });
  const account = setup("parent", []);
  const file = kind === "local" ? { id: "pic", name: "Photo", mime_type: "image/jpeg", uri: "file:///pic.jpg" } : undefined;
  await mount(<PhotoPreview photo={{ key: "pic", caption: "Photo", file, journalOnly: kind === "private" }}><React.Fragment /></PhotoPreview>);
  const button = (label: string) => all("PressTarget").find(node => node.props.accessibilityLabel === label)!;
  await act(async () => button("View photo full screen, Photo").props.onPress());
  expect(all("Modal")).toHaveLength(1);
  const zoom = all("ScrollView").find(node => node.props.maximumZoomScale === 4)!;
  const full = all("Image").at(-1)!;
  expect(full.props.source.uri).toBe(file?.uri ?? ("https://api/pic" + (kind === "private" ? "?size=journal" : "")));
  if (kind === "private") {
    expect(all("Image")).toHaveLength(1);
    expect(full.props.cachePolicy).toBe("none");
  }
  const originalUri = full.props.source.uri;
  account.getToken.mockResolvedValue("fresh");
  if (kind === "private") vi.setSystemTime(Date.now() + 60_000);
  await act(async () => full.props.onError());
  await act(async () => button("Try again").props.onPress());
  expect(all("Image").at(-1)).not.toBe(full);
  if (!file) {
    expect(account.getToken).toHaveBeenLastCalledWith({ skipCache: true });
    expect(all("Image").at(-1)!.props.source.headers.Authorization).toBe("Bearer fresh");
  }
  expect(all("Image").at(-1)!.props.source.uri).toBe(originalUri);
  await act(async () => zoom.props.onScrollEndDrag({ nativeEvent: { zoomScale: 2, contentOffset: { y: -100 } } }));
  expect(all("Modal")).toHaveLength(1);
  await act(async () => button("Close").props.onPress());
  expect(all("Modal")).toHaveLength(0);
  expect(mock.share).not.toHaveBeenCalled();
});


it("keeps private recoveries out of Today and pending shares", () => {
  const account = setup("parent", []), record = row("private", "journal", { private_recovery: true });
  const state = { ...account.state, records: [record] }, pending = { record: record.id, child: "mia" };
  expect(canShow({ record, id: "private-file", source: "journal" })).toBe(false);
  expect(pendingStatus(state, pending)).toBe("drop");
  expect(pendingShares(state, pending)).toBe(false);
});

it("offers a retry when a saved photo cannot get its first token", async () => {
  const { PhotoPreview } = await import("../components/photo-preview");
  const account = setup("parent", []);
  account.getToken.mockRejectedValueOnce(new Error("offline"));
  await mount(<PhotoPreview photo={{ key: "pic", caption: "Photo" }}><React.Fragment /></PhotoPreview>);
  const press = (label: string) => act(async () => { await all("PressTarget").find(node => node.props.accessibilityLabel === label)!.props.onPress(); });
  await press("View photo full screen, Photo");
  await press("Try again");
  expect(all("Image").at(-1)!.props.source.uri).toBe("https://api/pic");
});
