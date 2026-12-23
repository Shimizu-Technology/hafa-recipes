import { spaceOf } from "../lib/spaces";
import { removedFrom } from "../lib/changes";
import { PhotoPreview } from "./photo-preview";
import { useContext, useEffect, useRef, useState } from "react";
import { ActionSheetIOS, ActivityIndicator, FlatList, Alert, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View, useColorScheme, useWindowDimensions } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Image } from "expo-image";
import { Stack } from "expo-router";
import { friendlyTime } from "@/lib/care-format";
import { useBaby } from "@/lib/context";
import { BannerShown } from "../lib/offline-account";
import type { EditorDraft } from "@/lib/models";
import { photoLimit, type EntryMode } from "../lib/entry-shape";
import { tooLong } from "../lib/text-limits";
import { concernLabel } from "../lib/concerns";
import { momentLabel } from "../lib/moments";
import { DateField } from "./date-field";
import { SavedThumb } from "./saved-thumb";
import { offersVideo } from "../lib/video-upload";
import { Button, Copy, Icon, Loading, Notice, PressTarget, TopBar, fonts, radii, sectionHeadingLimit, space, tap, typeScale, useColors, type IconName } from "./ui";

export type AttachKind = "photo" | "camera" | "document" | "video" | "original-video";
const pageInk = { fontSize: 18, lineHeight: 27, fontFamily: fonts.regular };
/** A title at the largest text would fill the page before she'd written a word. */
const titleTextLimit = 1.6;
/** From this size the date's words don't fit beside Save, so it's a calendar that says them when tapped. */
const dateWordsFit = 1.35;
/** The Photo editor's one line is at least this tall. */
const rowHeight = 52;
/** Row words grow this far with text size, and wrap to two lines at most, so they always fit their row's room. */
const rowTextLimit = 1.4;
/**
 * Each row's room above the writing: two lines of its largest words at her text size. A row that can't be used is a line
 * in the same room, so swapping one for the other never moves the rows under it (UI-07).
 */
export const rowRoom = (fontScale: number) => Math.ceil(8 + 2 * 24 * Math.min(Math.max(fontScale, 1), rowTextLimit));
/** The Photo editor's strip: this tall from the first draw, so photos arriving never push the rows under it. */
export const stripHeight = 116;

/** Keep Back in the same place while opening a journal entry over a slow connection. */
export function ComposerOpening() {
  const c = useColors(), underBanner = useContext(BannerShown);
  return <SafeAreaView edges={underBanner ? ["left", "right"] : ["top", "left", "right"]} style={{ flex: 1, backgroundColor: c.background }}>
    <Stack.Screen options={{ headerShown: false }} />
    <TopBar back close={false} />
    <Loading label="Opening your journal entry…" />
  </SafeAreaView>;
}
function Tile({ label, onRemove, children }: { label: string; onRemove: () => void; children: React.ReactNode }) {
  const c = useColors();
  return <View style={{ width: 96, height: 96 }}>
    <View style={{ flex: 1, borderRadius: radii.thumb, overflow: "hidden", backgroundColor: c.soft }}>{children}</View>
    <PressTarget accessibilityRole="button" accessibilityLabel={`Remove ${label}`} hitSlop={6} onPress={onRemove}
      style={{ position: "absolute", top: -6, right: -6, width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
      <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: c.action }}>
        <Icon name="close" size={15} color={c.onAction} />
      </View>
    </PressTarget>
  </View>;
}
/** One row above the writing. Its room is the same whatever it holds, so swapping what's in it moves nothing under it. */
export function Row({ children }: { children: React.ReactNode }) {
  const { fontScale } = useWindowDimensions();
  return <View testID="entry-row" style={{ height: rowRoom(fontScale), justifyContent: "center" }}>{children}</View>;
}
/** Chips for a row, capped so they fit its room. */
export const rowChipLimit = rowTextLimit;
/** A switch drawn by the app, so it looks the same on iOS 18 and 26. VoiceOver reads its name and whether it's on. */
export function SwitchRow({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const c = useColors();
  return <Row><PressTarget accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: on }} onPress={() => { tap(); onPress(); }}
    style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12 }}>
    <Text numberOfLines={2} maxFontSizeMultiplier={rowTextLimit} style={{ ...typeScale.body, flex: 1, color: c.text }}>{label}</Text>
    <View style={{ width: 51, height: 31, borderRadius: 16, padding: 2, alignItems: on ? "flex-end" : "flex-start", backgroundColor: on ? c.action : c.soft }}>
      <View style={{ width: 27, height: 27, borderRadius: 14, backgroundColor: c.background }} />
    </View>
  </PressTarget></Row>;
}
/** What a row says when its control isn't there, in the same room. */
export const RowLine = ({ children }: { children: string }) => <Row><Copy kind="small" tone="muted" lines={2} limit={rowTextLimit}>{children}</Copy></Row>;
function DockButton({ icon, label, badge, disabled, onPress }: { icon: IconName; label: string; badge?: number; disabled?: boolean; onPress: () => void }) {
  const c = useColors();
  return <PressTarget accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.4 : 1 }}>
    <Icon name={icon} size={23} />
    {!!badge && <View style={{ position: "absolute", top: 3, right: 1, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 3, alignItems: "center", justifyContent: "center", backgroundColor: c.action }}>
      <Text allowFontScaling={false} style={{ fontFamily: fonts.bold, fontSize: 11, lineHeight: 13, color: c.onAction, fontVariant: ["tabular-nums"] }}>{badge}</Text>
    </View>}
  </PressTarget>;
}

/**
 * Writing, not filling in a form: an optional title in the serif face, then her words down the page. What else an entry
 * can have waits in the dock, which rides on the keyboard with Save, or behind it in the details sheet. `details` is what
 * the sheet holds, and it's what every other kind has on its form, so the rules for each stay in one place.
 */
export function JournalComposer({ draft, change, mode, rows, concern = false, moment = false, photoFirst = false, photoMax = photoLimit, sharing, caregivers, titleHidden, saved, error, busy, preparingVideo, status, details, canDiscard, deleting, onAttach, onRemoveFile, onRemoveSaved, onSave, onDiscard }: {
  draft: EditorDraft;
  /**
   * Photo: the photos in a strip on top, one line under them, then `rows`, with no page to write on. Note: `rows` above the
   * title and the writing. Either way `rows` are drawn from the start, so nothing she does moves them.
   */
  mode?: EntryMode;
  rows?: React.ReactNode;
  change: (value: Partial<EditorDraft>) => void;
  /** A health concern (lib/concerns.ts): the same page, asking what she noticed. */
  concern?: boolean;
  /** A good moment (lib/moments.ts): the same page, asking what happened, with its photo a tap away. */
  moment?: boolean;
  /** Opened by Add's Photo, with her photos on top: no keyboard comes up behind them, so Save is in sight when she's picked one. */
  photoFirst?: boolean;
  /** As many photos as a Photo takes: Add's takes a big pick, saved as entries of `photoLimit`. */
  photoMax?: number;
  /** Shared with family or Just me, on the page above the writing, so who'll read it is never behind a menu (#989). */
  sharing?: React.ReactNode;
  /** Whether caregivers see it too, on the page under its name, so the choice is never behind a menu. */
  caregivers?: React.ReactNode;
  /** Its stored title would only say the first line again, so the box starts blank. The title itself stays as it is until she types one. */
  titleHidden: boolean;
  /** The draft has reached this phone's storage. */
  saved: boolean;
  error: string;
  busy: boolean;
  preparingVideo?: boolean;
  /** Who can see this, and for which baby, when there's a choice. A privacy choice mustn't need opening anything to read. */
  status?: string;
  details: React.ReactNode;
  canDiscard: boolean;
  /** A saved entry's Delete, last in the details sheet, under Discard and apart from it (#1054). */
  deleting?: { title: string; onPress: () => void };
  onAttach: (kind: AttachKind) => void;
  onRemoveFile: (id: string) => void;
  onRemoveSaved: (id: string) => void;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const b = useBaby(), c = useColors(), scheme = useColorScheme(), safeArea = useSafeAreaInsets(), { fontScale, height: windowHeight } = useWindowDimensions(),
    title = useRef<TextInput>(null), body = useRef<TextInput>(null), scroller = useRef<ScrollView>(null),
    lastFocused = useRef<TextInput | null>(null), everSaved = useRef(false),
    page = useRef({ height: 0, offset: 0, bodyTop: 0, text: draft.body, caret: draft.body.length }),
    measureLater = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    [titleUntouched, setTitleUntouched] = useState(titleHidden), [measuring, setMeasuring] = useState<string | null>(null),
    [keyboard, setKeyboard] = useState(false), [sheet, setSheet] = useState(false), [picking, setPicking] = useState<Date | null>(null),
    // The details sheet stays drawn while it fades out, so it can say when it's gone; what was chosen in it waits till then.
    [sheetDrawn, setSheetDrawn] = useState(false), sheetOpen = useRef(false), afterSheet = useRef<(() => void) | null>(null),
    sheetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboard(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboard(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  // Once it's uploaded, a new photo is in both lists until the record settles. It's one photo, and the copy here shows offline.
  const localFiles = draft.files, held = new Set(localFiles.map((file) => file.uploaded_id ?? b.state.fileUploads?.[file.id])),
    // A queued edit may still show an attachment the server has removed from this entry.
    liveEntry = draft.existing ? b.state.records.find(row => row.id === draft.id) : undefined,
    seenLive = useRef<string | undefined>(undefined),
    missing = draft.existing && !liveEntry && (seenLive.current === draft.id || removedFrom(b.state, spaceOf(draft, b.state.bootstrap?.personal_space_id), draft.id)),
    savedIds = (draft.data.attachment_ids ?? []).filter((id) => !held.has(id)),
    count = savedIds.length + localFiles.length,
    shown = useRef(count), roomy = fontScale < dateWordsFit, photo = mode === "photo";
  useEffect(() => { if (liveEntry) seenLive.current = liveEntry.id; }, [liveEntry?.id]);
  // A photo she's just added can be below a long entry, and she should see it arrive.
  useEffect(() => {
    if (count > shown.current && !photo) setTimeout(() => scroller.current?.scrollToEnd({ animated: true }), 100);
    shown.current = count;
  }, [count]);
  // It saves in every pause, so once it's been said it stays said. Coming and going with each word would be a flicker to read.
  everSaved.current ||= saved;
  /** Scrolls so a line ending this far down the body is in sight. */
  function bringIntoView(height: number) {
    const { height: seen, offset, bodyTop } = page.current, bottom = bodyTop + height + 12 - seen;
    if (seen && bottom > offset) scroller.current?.scrollTo({ y: bottom, animated: false });
  }
  /** iOS follows the caret as keys are typed, but not through a paste or dictation, so those are brought into view here. */
  function followWriting(height: number) {
    if (!body.current?.isFocused()) return;
    clearTimeout(measureLater.current);
    if (page.current.caret >= page.current.text.length) return bringIntoView(height);
    // In the middle there's no asking where the caret is, so a hidden copy of the words before it says how far down that is.
    measureLater.current = setTimeout(() => setMeasuring(page.current.text.slice(0, page.current.caret)), 30);
  }
  // Nothing waits on a page that's gone: no alert from an editor she's left.
  useEffect(() => () => { clearTimeout(measureLater.current); clearTimeout(sheetTimer.current); afterSheet.current = null; }, []);
  /** Sets the keyboard aside for something on top of the page, and remembers where to put it back. */
  function stepAside() {
    lastFocused.current = body.current?.isFocused() ? body.current : title.current?.isFocused() ? title.current : null;
    Keyboard.dismiss();
  }
  function openSheet() {
    stepAside();
    // Opened again before the last close was over: that close's wait is over, and what it would have run with it.
    clearTimeout(sheetTimer.current);
    afterSheet.current = null;
    sheetOpen.current = true;
    setSheetDrawn(true);
    setSheet(true);
  }
  /** The sheet has gone: what she chose in it runs now, once. */
  function sheetGone() {
    clearTimeout(sheetTimer.current);
    const then = afterSheet.current;
    afterSheet.current = null;
    if (!sheetOpen.current) setSheetDrawn(false);
    then?.();
  }
  /**
   * Closes the sheet, and runs `then` once it has gone: iOS drops an alert shown over a sheet that's still closing, as
   * ActionSheet guards against. iOS says when it's gone; elsewhere, and if it never says, it runs just after.
   */
  function closeSheet(then?: () => void) {
    sheetOpen.current = false;
    afterSheet.current = then ?? null;
    setSheet(false);
    // The Modal's native window keeps focus until its fade ends, so a focus() here would be lost.
    if (!then) setTimeout(() => lastFocused.current?.focus(), 350);
    clearTimeout(sheetTimer.current);
    sheetTimer.current = setTimeout(sheetGone, Platform.OS === "ios" ? 400 : 0);
  }
  function attach() {
    const kinds: { kind: AttachKind; text: string }[] = [{ kind: "photo", text: "Photo library" }, { kind: "camera", text: "Take a photo" }, ...(photo ? [] : [{ kind: "document" as const, text: "Choose a file" }])];
    if (offersVideo(b.api, b.online) && count < photoMax) kinds.push(
      { kind: "video", text: "Choose video (up to 1080p)" }, { kind: "original-video", text: "Choose video (original quality)" });
    if (Platform.OS === "ios") ActionSheetIOS.showActionSheetWithOptions(
      { options: ["Cancel", ...kinds.map((k) => k.text)], cancelButtonIndex: 0, userInterfaceStyle: scheme === "dark" ? "dark" : "light" },
      (index) => { if (index > 0) onAttach(kinds[index - 1].kind); });
    else Alert.alert("Add to this entry", undefined, kinds.map((k) => ({ text: k.text, onPress: () => onAttach(k.kind) })), { cancelable: true });
  }
  function pickDate() {
    if (Platform.OS === "android") return openSheet();
    stepAside();
    const date = new Date(draft.occurred_at);
    setPicking(Number.isFinite(date.getTime()) ? date : new Date());
  }
  const localTile = (file: typeof localFiles[number]) => <Tile key={file.id} label={file.name} onRemove={() => onRemoveFile(file.id)}>
      {file.mime_type.startsWith("image/") ? <PhotoPreview tile photo={{ key: file.id, file, caption: file.name }}>
          <Image cachePolicy="none" source={{ uri: file.uri }} accessibilityLabel={file.name} contentFit="cover" style={{ flex: 1 }} />
        </PhotoPreview>
        : <View style={{ flex: 1, padding: 8, gap: 4, alignItems: "center", justifyContent: "center" }}>
          <Icon name={file.video_upload_id ? "videocam-outline" : "document-outline"} color={c.muted} />
          <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={{ ...typeScale.caption, color: c.text, textAlign: "center" }}>{file.name}</Text>
        </View>}
    </Tile>;
  const videos = offersVideo(b.api, b.online), addLabel = videos ? "Add photos or videos" : "Add photos";
  const addTile = count < photoMax ? <PressTarget accessibilityRole="button" accessibilityLabel={addLabel} onPress={videos ? attach : () => onAttach("photo")}
            style={{ width: 96, height: 96, borderRadius: radii.thumb, alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: c.soft }}>
            <Icon name="add" size={26} />
            <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={{ ...typeScale.caption, color: c.text, textAlign: "center" }}>{addLabel}</Text>
          </PressTarget> : null;
  const tiles = () => <>
    {savedIds.map((id, index) => <Tile key={id} label={`saved attachment ${index + 1}`} onRemove={() => onRemoveSaved(id)}>
      {missing || (liveEntry && liveEntry.revision > (draft.revision ?? 0) && !liveEntry.data.attachment_ids?.includes(id))
      ? <Icon name="image-outline" color={c.muted} />
      : <SavedThumb key={liveEntry?.revision ?? "uncached"} id={id} verify previewLabel={`Photo ${index + 1}`} />}</Tile>)}
    {localFiles.map(localTile)}
  </>;
  const when = friendlyTime(draft.occurred_at), tooMuch = tooLong(titleUntouched ? "" : draft.title, draft.body);
  // Under offline mode's banner, which has taken the top inset.
  const underBanner = useContext(BannerShown);
  return <SafeAreaView collapsable={false} edges={underBanner ? ["left", "right"] : ["top", "left", "right"]} style={{ flex: 1, backgroundColor: c.background }}>
    <Stack.Screen options={{ headerShown: false }} />
    <TopBar back close={false} trailing={(!!status || (everSaved.current && roomy)) && <Pressable accessibilityRole="button" accessibilityLabel={[status, everSaved.current ? "Draft saved" : "", "Details"].filter(Boolean).join(". ")} onPress={openSheet}
      style={{ flexShrink: 1, minHeight: 44, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 10 }}>
      {everSaved.current && roomy && <Text key={`s:${fontScale}`} numberOfLines={1} style={{ ...typeScale.caption, color: c.muted }}>Draft saved</Text>}
      {!!status && <Text key={`w:${fontScale}`} numberOfLines={1} maxFontSizeMultiplier={titleTextLimit} style={{ flexShrink: 1, fontFamily: fonts.medium, fontSize: 14, lineHeight: 19, color: c.text }}>{status}</Text>}
    </Pressable>} />
    <KeyboardAvoidingView collapsable={false} behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
      <ScrollView ref={scroller} style={{ flex: 1 }} alwaysBounceVertical scrollEventThrottle={64}
        onLayout={(event) => { page.current.height = event.nativeEvent.layout.height; }} onScroll={(event) => { page.current.offset = event.nativeEvent.contentOffset.y; }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentInsetAdjustmentBehavior="never" contentContainerStyle={{ flexGrow: 1, width: "100%", maxWidth: 720, alignSelf: "center", paddingHorizontal: 22, paddingTop: space.header }}>
        {!mode && (concern || moment) && <View style={{ paddingBottom: 8 }}><Copy kind="small" tone="muted">{concern ? concernLabel : momentLabel}</Copy></View>}
        {photo && localFiles.length > photoLimit && !savedIds.length ? (
          <FlatList horizontal testID="photo-strip" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            style={{ height: stripHeight, flexGrow: 0, marginHorizontal: -22 }}
            contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 10, gap: 14, alignItems: "flex-start" }}
            data={localFiles} keyExtractor={(file) => file.id} renderItem={({ item }) => localTile(item)}
            initialNumToRender={6} windowSize={3} maxToRenderPerBatch={6} ListFooterComponent={addTile} />
        ) : photo && <ScrollView horizontal testID="photo-strip" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ height: stripHeight, flexGrow: 0, marginHorizontal: -22 }}
          contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 10, gap: 14, alignItems: "flex-start" }}>
          {tiles()}
          {addTile}
        </ScrollView>}
        {preparingVideo && <Copy kind="small" tone="muted">Preparing video…</Copy>}
        {mode === "note" && <View style={{ paddingBottom: 12 }}>{rows}</View>}
        {/* Above the writing, so a line that wraps or a photo that arrives never moves it. */}
        {!!sharing && <View style={{ paddingBottom: 8 }}>{sharing}</View>}
        {!!caregivers && <View style={{ paddingBottom: 12 }}>{caregivers}</View>}
        {draft.data.provenance === "clinician_instruction" && <View style={{ paddingBottom: 8 }}><Copy kind="small" tone="muted">From your doctor · marked by you</Copy></View>}
        <TextInput key={`t:${fontScale}`} ref={title} accessibilityLabel={concern ? "What you noticed" : moment ? "What happened" : "Title, optional"} multiline={!photo} value={titleUntouched ? "" : draft.title} placeholder={concern ? "What did you notice?" : moment ? "What happened?" : "Title (optional)"}
          autoFocus={(concern || moment) && !photoFirst && !draft.existing} placeholderTextColor={c.muted} selectionColor={c.accentText}
          // Wraps instead of sliding sideways. Return goes on to the entry, and a pasted line break is only a space.
          scrollEnabled={false} submitBehavior={photo ? "blurAndSubmit" : "submit"} returnKeyType={photo ? "done" : "next"} onSubmitEditing={() => !photo && body.current?.focus()}
          onChangeText={(text) => { setTitleUntouched(false); change({ title: text.replace(/\s*\n\s*/g, " ") }); }} autoCapitalize="sentences" maxFontSizeMultiplier={titleTextLimit}
          style={{ ...(photo ? typeScale.title2 : typeScale.title1), padding: 0, color: c.text, textAlignVertical: "top", ...(photo ? { minHeight: rowHeight } : {}) }} />
        {photo && rows}
        {!photo && <TextInput key={`b:${fontScale}`} ref={body} accessibilityLabel="Your entry" value={draft.body} placeholder={concern ? fontScale >= 2 ? "Where, and since when?" : "Where, since when, and anything else for the doctor" : moment ? "Anything to add (optional)" : fontScale >= 2 ? "How are you doing?" : "How are you doing? What would you like to remember?"} placeholderTextColor={c.muted} selectionColor={c.accentText}
          multiline scrollEnabled={false} autoFocus={!concern && !moment && !photoFirst && !draft.existing}
          onChangeText={(text) => { page.current.text = text; change({ body: text }); }}
          onSelectionChange={(event) => { page.current.caret = event.nativeEvent.selection.end; }}
          onLayout={(event) => { page.current.bodyTop = event.nativeEvent.layout.y; }} onContentSizeChange={(event) => followWriting(event.nativeEvent.contentSize.height)} autoCapitalize="sentences" maxFontSizeMultiplier={0}
          style={{ ...pageInk, marginTop: 12, padding: 0, color: c.text, textAlignVertical: "top" }} />}
        {measuring !== null && <Text key={`m:${fontScale}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" maxFontSizeMultiplier={0}
          onLayout={(event) => { bringIntoView(event.nativeEvent.layout.height); setMeasuring(null); }}
          style={{ ...pageInk, position: "absolute", left: 22, right: 22, opacity: 0 }}>{`${measuring}\u200b`}</Text>}
        {!photo && count > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, paddingTop: 22 }}>{tiles()}</View>}
        {/* The rest of the page is still the page. */}
        <Pressable accessible={false} onPress={() => (photo ? title : body).current?.focus()} style={{ flexGrow: 1, minHeight: 96 }} />
      </ScrollView>
      {!!(tooMuch || error) && <ScrollView style={{ flexGrow: 0, maxHeight: windowHeight * 0.25 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 6 }}><Notice error>{tooMuch || error}</Notice></ScrollView>}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingTop: 6, paddingBottom: keyboard ? 6 : Math.max(6, safeArea.bottom),
        borderTopWidth: 0.5, borderColor: c.border, backgroundColor: c.background, width: "100%", maxWidth: 720, alignSelf: "center" }}>
        <DockButton icon="image-outline" badge={count} onPress={attach} disabled={photo && count >= photoMax}
          label={photo ? count >= photoMax ? `${count} photos, as many as ${photoMax > photoLimit ? "one Photo takes" : "one entry holds"}` : count ? `Add photos. ${count} added.` : "Add photos"
            : count ? `Add a photo or file. ${count} added.` : "Add a photo or file"} />
        {roomy
          ? <PressTarget accessibilityRole="button" accessibilityLabel={`Date and time, ${when}`} onPress={pickDate} style={{ flexShrink: 1, minHeight: 44, justifyContent: "center" }}>
            <View style={{ minHeight: 32, paddingHorizontal: 12, borderRadius: 16, justifyContent: "center", backgroundColor: c.soft }}>
              <Text key={`d:${fontScale}`} numberOfLines={1} style={{ fontFamily: fonts.medium, fontSize: 14, lineHeight: 19, color: c.text, fontVariant: ["tabular-nums"] }}>{when}</Text>
            </View>
          </PressTarget>
          : <DockButton icon="calendar-outline" label={`Date and time, ${when}`} onPress={pickDate} />}
        <DockButton icon="ellipsis-horizontal" label="Details" onPress={openSheet} />
        <View style={{ flex: 1 }} />
        <PressTarget accessibilityRole="button" accessibilityLabel={draft.existing ? "Save changes" : photo ? "Save photo" : mode === "note" ? "Save note" : "Save journal entry"} accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={onSave}
          style={{ minHeight: 44, paddingHorizontal: 18, paddingVertical: 6, borderRadius: 999, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: c.action }}>
          {busy ? <ActivityIndicator color={c.onAction} /> : fontScale < 2 && <Icon name="checkmark" size={18} color={c.onAction} />}
          <Text key={`v:${fontScale}`} numberOfLines={1} maxFontSizeMultiplier={1.6} style={{ fontFamily: fonts.semibold, fontSize: 17, lineHeight: 22, color: c.onAction }}>Save</Text>
        </PressTarget>
      </View>
    </KeyboardAvoidingView>
    {sheetDrawn && <Modal visible={sheet} transparent animationType="fade" onRequestClose={() => closeSheet()} onDismiss={sheetGone}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close details" onPress={() => closeSheet()} style={{ flexGrow: 1, minHeight: 44 }} />
        <View style={{ maxHeight: "88%", borderTopLeftRadius: radii.hero, borderTopRightRadius: radii.hero, backgroundColor: c.background }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 22, gap: 18 }}>
            {details}
            {Platform.OS === "android" && <DateField label="Date and time" value={draft.occurred_at} onChange={(occurred_at) => change({ occurred_at })} />}
            <Copy kind="small" tone="muted">{everSaved.current ? "Draft saved privately on this device." : "Your draft stays on this device while you write."}</Copy>
            {/* Each asks first, so each waits for the sheet to go. */}
            {/* A saved entry reopened as it was has nothing to discard; a staged photo alone is something. */}
            {canDiscard &&
              <Button variant="discard" icon="arrow-undo-outline" title={draft.existing ? "Discard changes" : "Discard draft"} disabled={busy} onPress={() => closeSheet(onDiscard)} />}
            {!!deleting && <Button variant="delete" icon="trash-outline" title={deleting.title} disabled={busy} onPress={() => closeSheet(deleting.onPress)} />}
          </ScrollView>
          <View style={{ paddingHorizontal: 22, paddingTop: 8, paddingBottom: Math.max(14, safeArea.bottom) }}>
            <Button secondary title="Done" onPress={() => closeSheet()} />
          </View>
        </View>
      </View>
    </Modal>}
    {!!picking && <Modal transparent animationType="fade" onRequestClose={() => setPicking(null)}>
      <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: c.scrim }}>
        <View style={{ gap: 12, padding: 22, paddingBottom: Math.max(14, safeArea.bottom), borderTopLeftRadius: radii.hero, borderTopRightRadius: radii.hero, backgroundColor: c.background }}>
          <Copy kind="heading" limit={sectionHeadingLimit}>Date and time</Copy>
          <DateTimePicker value={picking} mode="datetime" display="spinner" themeVariant={scheme === "dark" ? "dark" : "light"} onChange={(_, date) => { if (date) setPicking(date); }} />
          <Button title="Use this date" onPress={() => { change({ occurred_at: picking.toISOString() }); setPicking(null); lastFocused.current?.focus(); }} />
          <Button secondary title="Cancel" onPress={() => { setPicking(null); lastFocused.current?.focus(); }} />
        </View>
      </View>
    </Modal>}
  </SafeAreaView>;
}
