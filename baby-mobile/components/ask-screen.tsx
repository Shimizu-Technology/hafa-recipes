import { HealthNote } from "./health-note";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, ActivityIndicator, Linking, Text, TextInput, View, findNodeHandle, useWindowDimensions } from "react-native";
import { afterSpeech } from "../lib/speech";
import { Stack, router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { friendlyDate } from "@/lib/care-format";
import { useBaby } from "@/lib/context";
import { ASK_UPDATE_TITLE, acknowledgeAsk, chooseSearchAge, needsAskAcknowledgment, needsSearchAgeChoice } from "@/lib/ai-consent";
import { CANT_ANSWER_LINE, answeredCalmly, onlyCantTell, unavailablePlaceholder } from "../lib/ask-sources";
import { citationExcerpt, readableCitations } from "@/lib/chat-citations";
import { AnswerText, WebSources } from "./ask-answer";
import { AskChanges } from "./ask-changes";
import { AskHistory } from "./ask-history";
import { AskWorking, CopyAnswer, useAnswerAnnouncement } from "./ask-working";
import { kindIcon } from "@/components/record-row";
import { askDraftKey, useAskSession } from "@/lib/use-ask-session";
import { useDictation } from "../lib/use-dictation";
import { appendDictation, holdsAudio } from "../lib/dictation";
import { questionLimit, questionLimitLine } from "../lib/ask-limit";
import { DictationBar, MicButton } from "./dictation-bar";
import { askStarters } from "../lib/ask-starters";
import { profileToday, timingChild } from "../lib/timing";
import { kindName, messageFor, type Citation, type Proposal } from "@/lib/models";
import { babyLabel, canChangeBaby, isCaregiver } from "../lib/spaces";
import { Button, Card, Copy, FilterChips, Grouped, Icon, Loading, Notice, PressTarget, Row, Screen, Section, fonts, radii, sectionHeadingLimit, useColors, useToast } from "@/components/ui";
import { HeaderIconButton, HeaderPill, HelpButton, TabActions, headerActions } from "./tab-stack";
import { wordsLimit } from "../lib/text-limit";
/** Where an older conversation from History searches; new chats always search everything. */
const scopeLine = { all: "All your entries", library: "Saved only", journal: "Journal only", care: "Care logs only" } as const;

/** Starting points on a screen opened for one entry, so the first question is a tap away. */
export function focusSuggestions(kind: string | undefined, day: boolean) {
  if (day) return ["Summarize this day.", "When were the feeds and diapers?", "What should I mention to the doctor?"];
  if (kind === "collection") return ["Summarize the posts in this category.", "What do these posts agree on?", "Make a checklist from these posts."];
  if (kind === "source") return ["Summarize this post.", "What are the steps, in order?", "What could I ask my doctor about this?"];
  if (kind === "journal" || kind === "question") return ["Summarize what I wrote.", "Turn this into questions for my doctor."];
  return ["Explain this entry in plain words.", "What could I ask my doctor about this?"];
}
/** The switch's first chip, named for what the screen was opened on. */
export function focusLabel(kind: string | undefined, day: boolean) {
  return day ? "This day" : kind === "collection" ? "This category" : kind === "source" ? "This post" : "This entry";
}

/** How far the notices above the question box, and the lines over the questions to try, grow, so at the largest text the page's title and a whole question stay in sight. */
export const noticeTextLimit = 2;
/**
 * Why Ask can't answer most questions yet, as one compact line above the question box. The box itself always works:
 * the server answers anything urgent with the AI off, and a person shouldn't have to find that out in Settings.
 */
export function AiNotice({ service, consent }: { service: boolean; consent: boolean }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <View accessibilityRole="summary" style={{ flexDirection: fontScale >= 1.5 ? "column" : "row", alignItems: fontScale >= 1.5 ? "flex-start" : "center",
    gap: 10, paddingVertical: 10, paddingLeft: 14, paddingRight: consent ? 14 : 6, borderRadius: radii.notice, backgroundColor: c.tile }}>
    <Icon name={service ? "lock-closed-outline" : "cloud-offline-outline"} size={18} color={c.accentText} />
    <View style={{ flex: fontScale >= 1.5 ? undefined : 1 }}>
      <Copy kind="small" tone="muted" limit={noticeTextLimit}>{fontScale >= 1.5
        ? service ? "AI is off. Urgent? Open Help." : "AI unavailable. Urgent? Open Help."
        : service ? "AI is off. Ask uses your Baby entries only, never Recipes or Workouts."
        : "AI isn’t available on this service yet. Saved, Journal and care logs still work."}</Copy>
    </View>
    {!consent && <PressTarget accessibilityRole="button" accessibilityLabel="Review AI permission" onPress={() => router.push({ pathname: "/settings", params: { section: "ai" } })}
      style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: "center" }}>
      <Text key={fontScale} maxFontSizeMultiplier={noticeTextLimit} style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, color: c.accentText }}>Review</Text>
    </PressTarget>}
  </View>;
}
/** Ask keeps working as it did. This only offers the new one, and nothing changes until it is accepted. */
/** Whenever Ask can't answer: so a wording the urgent check misses, or no connection at all, still gets her to Help. */
export function CantAnswer({ error, retry }: { error: string; retry?: () => void }) {
  return <>
    <Notice error>{error}</Notice>
    <Copy kind="small">{CANT_ANSWER_LINE}</Copy>
    {/* Try again sends the same question with the same request ID, so the server never answers it twice. */}
    {retry && <Button title="Try again" icon="refresh" onPress={retry} />}
    <Button secondary title="Open Help" onPress={() => router.push("/help")} />
  </>;
}
/** Her question, on the right. One she sent that wasn't answered says so under it, and stays until she retries or moves on. */
/** A sent question longer than the old 4,000-character limit folds to its first lines, with Show more. */
export const foldedLines = 10;
export const isLongQuestion = (text: string) => text.length > 4000;
function Question({ text, failed = false }: { text: string; failed?: boolean }) {
  const c = useColors(), { fontScale, width } = useWindowDimensions(), long = isLongQuestion(text), [open, setOpen] = useState(false);
  return <View accessible accessibilityLabel={`You asked: ${text}${failed ? ". Not answered, kept on this phone." : ""}`}
    style={{ alignSelf: "flex-end", maxWidth: "86%", backgroundColor: c.action, opacity: failed ? 0.85 : 1, borderRadius: radii.bubble,
      borderBottomRightRadius: 6, paddingVertical: 12, paddingHorizontal: 16, gap: 4 }}>
    <Text key={fontScale} maxFontSizeMultiplier={wordsLimit(17, width)} numberOfLines={long && !open ? foldedLines : undefined}
      style={{ color: c.onAction, fontFamily: fonts.regular, fontSize: 17, lineHeight: 21.99 /* as Copy: a long question kept its last line */ }}>{text}</Text>
    {/* VoiceOver reads the whole question from the bubble's label, so this is for the eye. */}
    {long && <PressTarget accessibilityRole="button" accessibilityLabel={open ? "Show less" : "Show all of your question"} onPress={() => setOpen(!open)}
      style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-end" }}>
      <Text key={`more:${fontScale}`} style={{ color: c.onAction, fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, textDecorationLine: "underline" }}>{open ? "Show less" : "Show more"}</Text>
    </PressTarget>}
    {failed && <Text key={`meta:${fontScale}`} style={{ color: c.onAction, fontFamily: fonts.regular, fontSize: 12, lineHeight: 16, textAlign: "right" }}>Not answered · kept on this phone</Text>}
  </View>;
}

/**
 * The entries an answer used, folded to one row with how many. A tap opens the same list under it, and closes it again.
 */
function FromYourEntries({ citations, action, onToggle }: { citations: Citation[];
  /** Sits beside the row, or after it and its open list at larger text sizes, where the row needs the whole width. */
  action: ReactNode;
  /** Told before it opens or closes, so the chat holds still rather than following its end. */
  onToggle: () => void }) {
  const c = useColors(), { fontScale } = useWindowDimensions(), [open, setOpen] = useState(false), count = citations.length;
  // At 2× and up the words take the whole width, with the count and chevron under them, as Row does. "entries", its
  // longest word, then fits even on a 320pt phone at the largest size, so it never needs to be set smaller.
  const full = fontScale >= 2, stacked = fontScale >= 1.5;
  const toggle = () => { onToggle(); setOpen(!open); };
  return <View style={{ gap: 8 }}>
    <View style={stacked ? undefined : { flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={stacked ? undefined : { flex: 1, minWidth: 0 }}>
        <Grouped>
          <PressTarget accessibilityRole="button" accessibilityLabel={`From your entries, ${count}`}
            accessibilityHint={open ? "Hides the list" : "Shows the entries this answer used"}
            accessibilityState={{ expanded: open }} onPress={toggle}
            style={{ minHeight: 52, paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, backgroundColor: c.surface }}>
            <View style={full ? { flexBasis: "100%" } : { flex: 1, minWidth: 0 }}><Copy>From your entries</Copy></View>
            <Copy numeric tone="muted">{count}</Copy>
            {full && <View style={{ flex: 1 }} />}
            <Icon name={open ? "chevron-up" : "chevron-down"} size={17} color={c.muted} />
          </PressTarget>
        </Grouped>
      </View>
      {!stacked && action}
    </View>
    {open && <Grouped>{citations.map((citation, sourceIndex) => (
      <Row
        key={citation.id}
        title={`${sourceIndex + 1}. ${citation.title}`}
        detail={citationExcerpt(citation) || undefined}
        icon={(citation.kind && kindIcon[citation.kind]) || "bookmark-outline"}
        hint="Opens this entry"
        onPress={() => router.push({ pathname: "/record/[id]", params: { id: citation.id } })}
      />
    ))}</Grouped>}
    {stacked && action}
  </View>;
}

export function AskUpdateNotice({ onReview, age = false }: { onReview: () => void; age?: boolean }) {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return <View accessibilityRole="summary" style={{ flexDirection: fontScale >= 1.5 ? "column" : "row", alignItems: fontScale >= 1.5 ? "flex-start" : "center",
    gap: 10, paddingVertical: 10, paddingLeft: 14, paddingRight: 6, borderRadius: radii.notice, backgroundColor: c.tile }}>
    <Icon name="sparkles-outline" size={18} color={c.accentText} />
    <View style={{ flex: fontScale >= 1.5 ? undefined : 1 }}>
      <Copy kind="small" tone="muted" limit={noticeTextLimit}>{age ? "Ask can include your baby’s rough age when it searches health sites."
        : `${ASK_UPDATE_TITLE}: it can look through everything you can see, and search trusted sites online.`}</Copy>
    </View>
    <PressTarget accessibilityRole="button" accessibilityLabel={age ? "Review whether searches include your baby’s age" : "Review what Ask can do"} onPress={onReview}
      style={{ minHeight: 44, paddingHorizontal: 12, justifyContent: "center" }}>
      <Text key={fontScale} maxFontSizeMultiplier={noticeTextLimit} style={{ fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, color: c.accentText }}>Review</Text>
    </PressTarget>
  </View>;
}
/** Ask isn't part of helping as a caregiver, whichever link lands here. Her own chats stay stored, for when she leaves. */
export default function AskScreen({ back = false }: { back?: boolean }) {
  const bootstrap = useBaby().state.bootstrap, { child } = useLocalSearchParams<{ child?: string }>(),
    asked = child ? bootstrap?.children.find((one) => one.id === child) : undefined;
  if (isCaregiver(bootstrap))
    return <Screen title="Ask" back={back}><Notice>Ask isn’t part of helping as a caregiver. Your own chats are kept, and they’re here again if you leave the family.</Notice></Screen>;
  // A link for one baby (the age page) asks about her only: gone, or not a baby this account is a parent of, it never
  // falls back to another baby or fills in her question. Removed while open, the chat closes the same way.
  if (child && (!asked || !canChangeBaby(bootstrap, asked)))
    return <Screen title="Ask" back={back}><Notice>That baby’s profile is no longer available.</Notice></Screen>;
  return <AskChat back={back} />;
}
function AskChat({ back }: { back: boolean }) {
  const [screenFocused, setScreenFocused] = useState(false);
  useFocusEffect(useCallback(() => { setScreenFocused(true); return () => setScreenFocused(false); }, []));
  const b = useBaby(),
    params = useLocalSearchParams<{ record_id?: string; date?: string; question?: string; child?: string }>(),
    { fontScale, height, width } = useWindowDimensions(),
    composerMinimum = Math.max(46, Math.ceil(17 * fontScale * 1.45 + 24)),
    chat = useAskSession(params.record_id, screenFocused, params.date, params.child || undefined),
    { question, messages, history, showHistory, busy, error, send, openHistory, load, turn } = chat;
  useAnswerAnnouncement(turn, messages);
  // The chat follows its end as messages come. Opening or closing an answer's entries holds it still, so the list she
  // opened stays where she tapped, until anything adds to the chat or changes it: a message, the turn, Ask working, an
  // error, another chat, or History. Remounted, it holds nothing.
  const thisChat = askDraftKey(chat.context, chat.conversation),
    changes = [messages.length, messages.at(-1), turn?.state, busy, error, thisChat, showHistory],
    [held, setHeld] = useState(false), [lastSeen, setLastSeen] = useState(changes);
  if (changes.some((value, at) => value !== lastSeen[at])) { setLastSeen(changes); if (held) setHeld(false); }
  const [composerContentHeight, setComposerContentHeight] = useState(composerMinimum);
  const focusedDay = chat.context.focus_date, focused = !!chat.context.record_id || !!focusedDay,
    askedAbout = b.state.bootstrap!.children.find((child) => child.id === chat.context.child_id),
    focusedCategory = b.records.some((row) => row.id === chat.context.record_id && row.kind === "collection"),
    // Opened on one entry or day: a two-chip switch, "This post" or "Everything", always above the question box.
    home = chat.focusContext, homeKind = b.records.find((row) => row.id === home?.record_id)?.kind,
    homeLabel = focusLabel(homeKind, !!home?.focus_date),
    // One name for what's in focus, used the same way by the heading, the question box and VoiceOver.
    focusName = focusLabel(b.records.find((row) => row.id === chat.context.record_id)?.kind, !!focusedDay).toLowerCase(),
    today = profileToday(new Date(), b.state.bootstrap!.profile.timezone),
    // A new chat's first questions follow the baby's stage: after the birth, the logs, not the hospital bag.
    starters = focused ? focusSuggestions(b.records.find((row) => row.id === chat.context.record_id)?.kind, !!focusedDay)
      : askStarters(askedAbout ?? timingChild(b.state, today), today);
  async function review(proposal: Proposal) {
    const result = await chat.review(proposal);
    if (result) router.push({ pathname: "/edit", params: { draft: result.key, kind: result.kind } });
  }
  // Only the newest card can still be saved: a later one replaces it.
  const lastChanges = messages.reduce((last, message, index) => message.changes?.length ? index : last, -1);
  const latestAnswer = [...messages].reverse().find((message) => message.role === "assistant"),
    urgentReply = !showHistory && ["urgent_maternal", "harm", "baby_unwell"].includes(latestAnswer?.help ?? ""),
    // A failed question stays on screen after its error is cleared, as opening History does.
    failed = !!error || turn?.state === "failed",
    needsHelp = !showHistory && (!!latestAnswer?.help || failed);
  const input = useRef<TextInput>(null), focusing = useRef(0), shownChat = askDraftKey(chat.context),
    limit = questionLimit(b.state.bootstrap), limitLine = turn ? "" : questionLimitLine(question, limit), over = !!limitLine,
    // A recording belongs to the chat it began in: its context, not its id, so an id that arrives a moment late
    // doesn't end it. Its words go after what's typed there now; a question that wasn't answered is put aside, as typing would.
    dictation = useDictation({ place: askDraftKey(chat.context), child: chat.context.child_id ?? null, active: screenFocused,
      resolved: !chat.resolving, canDeliver: !busy && !chat.resolving,
      here: () => { const now = chat.live(); return now.resolving ? null : askDraftKey(now.context); },
      deliver: (text, sendAfter) => {
        const next = appendDictation(turn ? "" : chat.live().question, text);
        chat.setQuestion(next);
        if (sendAfter && !questionLimitLine(next, limit)) return void send();
        // After what VoiceOver is saying (a part left out, say), not over it; and only while this chat is still the one
        // shown and these are the latest words (a blur, History, another chat or newer words let it go).
        const asked = ++focusing.current;
        void afterSpeech().then(() => {
          const node = asked === focusing.current && input.current && findNodeHandle(input.current);
          if (node) AccessibilityInfo.setAccessibilityFocus(node);
        });
      } }),
    // A recording on its way locks the chat it's for: no new chat, History or switch until it lands or goes.
    dictating = holdsAudio(dictation.state) || dictation.state.phase === "ready",
    recordingBar = dictation.state.phase !== "idle" && dictation.state.phase !== "ready";
  useEffect(() => () => { focusing.current++; }, [screenFocused, showHistory, shownChat]);
  // A question handed over by a link (the age page's "Ask about 3 weeks") goes in the box, never sent, and only once the
  // chat is ready, into an empty box: a draft she already has there stays as she left it.
  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || !params.question || !screenFocused || chat.resolving) return;
    offered.current = true;
    const now = chat.live();
    if (!now.question.trim() && !now.messages.length && !turn) chat.setQuestion(params.question.slice(0, limit));
  }, [params.question, screenFocused, chat.resolving]);
  // One at a time, so a second tap never opens it twice or saves over an answer still on its way.
  const reviewingAge = useRef(false), reviewAge = () => {
    if (reviewingAge.current) return;
    reviewingAge.current = true;
    void chooseSearchAge(b).catch((e) => toast(messageFor(e))).finally(() => { reviewingAge.current = false; });
  };
  // Her words go with the old chat, and a long one she dictated can be put back.
  const cleared = useRef<{ valid: () => boolean; hide: () => void } | null>(null), newChat = () => {
    cleared.current?.hide();
    const undo = chat.startNew();
    cleared.current = undo ? { valid: undo.valid, hide: toast("Question cleared", { label: "Undo", onPress: undo.putBack }) } : null;
  };
  // Its Undo goes as soon as it has nowhere to put them: she typed or dictated something, opened another chat or left.
  useEffect(() => {
    if (cleared.current && (showHistory || dictating || !cleared.current.valid())) { cleared.current.hide(); cleared.current = null; }
  });
  useEffect(() => () => cleared.current?.hide(), []);
  const available = b.state.bootstrap!.ai_available && b.state.bootstrap!.profile.ai_consent,
    canSend = !busy && !chat.resolving && !turn && !!question.trim() && !over && !dictating,
    retrying = !!error && !!chat.requestId && !turn,
    c = useColors(), toast = useToast(),
    answered = answeredCalmly(messages),
    seen = !!b.state.askNoticeSeen,
    // New chat and History stay in the header from every state. Neither can interrupt an answer on its way.
    locked = chat.resolving || busy || dictating,
    large = fontScale >= 1.5,
    // It's about her privacy, so on an empty chat it's in sight as the page opens, over the question box. Once she's
    // typing or speaking, beside an entry's switch, or in large text, that room is needed and it's last on the page.
    ageOffer = available && !needsHelp && !showHistory && !messages.length && !turn && needsSearchAgeChoice(b.state.bootstrap)
      && <AskUpdateNotice age onReview={reviewAge} />,
    agePinned = !large && !home && !question.trim() && !recordingBar && !dictation.state.notice,
    // An answer that only couldn't tell has its own quiet Open Help, so it isn't pinned a second time.
    pinsHelp = needsHelp && large && (failed || !latestAnswer || !onlyCantTell(latestAnswer)),
    historyTitle = showHistory ? "Done" : "History",
    // History can't open over a held recording, but Done always closes it: a kept one can be offered while it's open.
    historyLocked = chat.resolving || (dictating && !showHistory),
    // Help keeps its word, as on every other care screen, so on a narrow bar, and beside a Back button, the other two give
    // way and become circles.
    // On the tab, the shared header actions already lead with Help.
    circles = back || large || width < 390 || fontScale > 1.15,
    actions = <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {back && <HelpButton />}
      {circles ? <HeaderIconButton icon="create-outline" label="New chat" disabled={locked} onPress={newChat} />
        : <HeaderPill title="New chat" disabled={locked} onPress={newChat} />}
      {circles ? <HeaderIconButton icon={showHistory ? "close" : "time-outline"} label={historyTitle} disabled={historyLocked} onPress={() => void openHistory()} />
        : <HeaderPill title={historyTitle} disabled={historyLocked} onPress={() => void openHistory()} />}
    </View>;
  // The reminder about sources appears under her first answer, and stays out of every chat after that.
  const [showNotice, setShowNotice] = useState(false);
  useEffect(() => {
    if (!answered) return setShowNotice(false);
    if (seen) return;
    setShowNotice(true);
    void b.commit((state) => ({ ...state, askNoticeSeen: true })).catch(() => undefined);
  }, [answered, seen]);
  return (
    <Screen
      key={showHistory ? "history" : "conversation"}
      onRefresh={() => b.sync()}
      back={back}
      title={focused ? "Ask about this" : "Ask"}
      subtitle={focusedDay ? friendlyDate(focusedDay) : focused ? chat.focusedTitle ?? "Your selected saved entry"
        // What Ask is for is said until she has asked something; then the chat starts at the top. In large text it would
        // fill the screen, and the questions to try say it.
        : showHistory || messages.length || turn || large ? undefined : "Ask anything. It can read what you’ve logged."}
      followEnd={!showHistory && (messages.length > 0 || !!turn || (busy && !chat.resolving)) && !held}
      footer={<View style={{ gap: 10 }}>
        {pinsHelp && <>
          {latestAnswer?.help === "baby_unwell" && latestAnswer.content.startsWith("Call 911 now.") && <Button title="Call 911 now" onPress={() => void Linking.openURL("tel:911").catch(() => toast("Call 911 from your phone."))} />}
          <Button title="Open Help" onPress={() => router.push("/help")} />
        </>}
        {!available && !urgentReply && !pinsHelp && <AiNotice service={b.state.bootstrap!.ai_available} consent={b.state.bootstrap!.profile.ai_consent} />}
        {available && !urgentReply && !pinsHelp && needsAskAcknowledgment(b.state.bootstrap) && <AskUpdateNotice onReview={() => void acknowledgeAsk(b).catch(() => undefined)} />}
        {agePinned && ageOffer}
        {/* Capped at 1.5× so, at the largest text sizes, the switch stays one short row above the question box. */}
        {!!home && !showHistory && <View style={{ opacity: dictating ? 0.5 : 1 }}><FilterChips wrap disabled={dictating} maxFontSizeMultiplier={1.5} label="What Ask looks at" value={chat.onFocus ? "entry" : chat.context.record_id || focusedDay ? "" : "all"}
          onChange={(value) => chat.switchFocus(value === "entry" ? "entry" : "all")}
          options={[{ label: homeLabel, value: "entry", icon: home.focus_date ? "calendar-outline" : homeKind === "collection" ? "folder-outline" : "bookmark-outline" },
            { label: "Everything", value: "all", icon: "albums-outline" }]} /></View>}
        {over && !recordingBar && <Copy kind="small" tone="error">{limitLine}</Copy>}
        {recordingBar || dictation.state.notice ? <DictationBar dictation={dictation} /> : null}
        {!recordingBar && <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10 }}>
          <TextInput
            ref={input}
            key={fontScale}
            accessibilityLabel={focused ? `Ask about ${focusName}` : "Your question"}
            value={turn ? "" : question}
            onChangeText={chat.setQuestion}
            placeholder={available ? fontScale >= 2.5 ? "Ask…" : fontScale >= 1.5 ? "Question" : focused ? `Ask about ${focusName}…` : "Ask anything…"
              : unavailablePlaceholder(fontScale)}
            placeholderTextColor={c.muted}
            selectionColor={c.accentText}
            editable={!busy && !chat.resolving}
            multiline
            onContentSizeChange={(event) => setComposerContentHeight(Math.ceil(event.nativeEvent.contentSize.height))}
            // Typing stops at the limit. Words she dictated past it all stay: Send waits, and the line above says by how much.
            maxLength={question.length > limit ? undefined : limit}
            maxFontSizeMultiplier={0}
            scrollEnabled
            style={{ flex: 1, ...(large ? { height: Math.max(composerMinimum, Math.min(composerContentHeight, height * 0.2)) } : {}), maxHeight: Math.max(composerMinimum, Math.min(height * 0.3, 132 * Math.max(1, fontScale))),
              minHeight: composerMinimum, borderRadius: 24,
              backgroundColor: c.surface, color: c.text, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12,
              fontFamily: fonts.regular, fontSize: 17, lineHeight: 22 }}
          />
          {dictation.available && <MicButton disabled={busy || chat.resolving || showHistory || (!!turn && turn.state !== "failed")} onPress={() => void dictation.start()} />}
          <PressTarget
            accessibilityRole="button"
            accessibilityLabel={retrying ? "Retry this question" : "Send question"}
            accessibilityState={{ disabled: !canSend, busy }}
            disabled={!canSend}
            onPress={() => void send()}
            style={{ width: 46, height: 46, alignSelf: "flex-end", borderRadius: 23, alignItems: "center", justifyContent: "center",
              backgroundColor: c.action }}
          >
            {busy ? <ActivityIndicator color={c.onAction} /> : <Icon name={retrying ? "refresh" : "arrow-up"} color={c.onAction} size={24} />}
          </PressTarget>
        </View>}
      </View>}
    >
      <Stack.Screen options={headerActions(back ? actions : <TabActions action={actions} />)} />
      {focused && (
        <>
          <Notice>{focusedDay ? "Questions start with this day’s log." : focusedCategory ? "Questions start with the posts in this category." : "Questions use this saved entry and its own child profile, including general entries."}</Notice>
          {/* A focused chat opened from History has no switch below, so it keeps its own way out. */}
          {!home && <Button secondary disabled={dictating} title={focusedDay ? "Ask about everything" : "Ask without a specific entry"} onPress={() => chat.selectScope("all")} />}
        </>
      )}
      {/* Off its entry: say so plainly, beside the switch's way back. */}
      {!!home && !focused && !showHistory && <Copy kind="small" tone="muted">{`Asking about everything. Tap “${homeLabel}” below to go back to it.`}</Copy>}
      <Copy kind="small" tone="muted" limit={noticeTextLimit}>
        {[chat.context.child_id ? "For " + (askedAbout ? babyLabel(askedAbout, b.state.bootstrap) : "the conversation’s child profile") : "",
          // A conversation keeps searching where it began, so it says so next to the child.
          focusedDay || focusedCategory ? "" : focused ? (chat.context.child_id ? "" : "General / personal entry") : scopeLine[chat.context.scope]].filter(Boolean).join(" · ")}
      </Copy>
      {chat.resolving && !busy && (
        <Button secondary title="Try opening this entry again" onPress={chat.retryFocus} />
      )}
      {showHistory && <AskHistory items={history} manageable={!!b.state.bootstrap!.ask_consent_version} onOpen={(id) => void load(id)}
        onRename={chat.renameConversation} onDelete={chat.deleteConversation} />}
      {!showHistory && !messages.length && !turn && (
        <View style={{ gap: 12 }}>
          {/* Capped, so the largest text doesn't break a word in two on a phone's width. */}
          {(!!focused || !large) && <Copy kind="heading" limit={sectionHeadingLimit}>{focused ? `Ask about ${focusName}.` : "Start with something on your mind."}</Copy>}
          <Copy tone="muted" limit={noticeTextLimit}>
            {focusedDay
              ? "Ask for a summary or find a detail. You will review any proposed changes."
              : focused
              ? "Ask for a summary, find a detail, or draft a question for your doctor. You will review any proposed changes."
              : "Try one of these:"}
          </Copy>
          {!chat.resolving && <Grouped separatorInset={16}>{starters.map((text) => (
            <PressTarget key={text} accessibilityRole="button" accessibilityLabel={`Ask: ${text}`}
              accessibilityHint={available ? "Sends this question" : "Puts it in the question box. Sending needs AI permission."}
              disabled={dictating}
              onPress={() => available ? void chat.ask(text) : chat.setQuestion(text)}
              style={{ minHeight: 52, paddingHorizontal: 16, paddingVertical: 14, flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: c.surface }}>
              <View style={{ flex: 1 }}><Copy>{text}</Copy></View>
              <Icon name="arrow-up-circle-outline" size={20} color={c.accentText} />
            </PressTarget>
          ))}</Grouped>}
        </View>
      )}
      {!showHistory && messages.map((m, index) =>
        m.role === "user" ? <Question key={m.id ?? index} text={m.content} /> : (
          <View key={m.id ?? index} style={{ gap: 12 }}>
            {!!m.help && !onlyCantTell(m) && <Button title="Open Help" onPress={() => router.push("/help")} />}
            <AnswerText text={readableCitations(m.content, m.citations)} sources={m.sources}
              richText={m.rich_message && readableCitations(m.rich_message, m.citations)} markdown={m.markdown} />
            {onlyCantTell(m) && <Button secondary title="Open Help" onPress={() => router.push("/help")} />}
            {/* Open or shut for this answer in this chat only: another chat's answer in the same place starts shut. */}
            {!!m.citations?.length && <FromYourEntries key={`${thisChat}:${m.id ?? index}`} citations={m.citations} onToggle={() => setHeld(true)}
              action={<CopyAnswer text={readableCitations(m.content, m.citations)} />} />}
            <WebSources sources={m.sources} />
            {!!m.changes?.length && <AskChanges key={`changes:${thisChat}:${m.id ?? index}`} changes={m.changes} active={index === lastChanges} />}
            {m.proposal && (
              <Card tone="soft">
                <Copy kind="heading">Proposed: {m.proposal.title}</Copy>
                {/* A build without an editor for this kind can't open it, so it says what to do instead. */}
                {kindName[m.proposal.kind] ? <>
                  <Copy tone="muted">Nothing has been added or activated. Review and edit this suggestion first.</Copy>
                  <Button secondary title="Review suggestion" onPress={() => void review(m.proposal!)} />
                </> : <Copy tone="muted">Nothing has been added. This version of the app can’t open this suggestion, so add it yourself if you’d like it.</Copy>}
              </Card>
            )}
            {!m.citations?.length && <CopyAnswer text={readableCitations(m.content, m.citations)} />}
          </View>
        )
      )}
      {!showHistory && !!turn && <>
        <Question text={turn.text} failed={turn.state === "failed"} />
        {turn.state === "failed" ? <CantAnswer error={error || "Not answered yet."} retry={() => void send()} />
          : <AskWorking turn={turn} child={askedAbout?.name} />}
      </>}
      {!!error && (!turn || showHistory) && <CantAnswer error={error} />}
      {busy && !turn && <Loading label="Looking through your saved entries…" />}
      {!showHistory && showNotice && !urgentReply && (
        <Copy kind="small" tone="muted">
          Saved advice, your own observations and clinician instructions are different sources. Check the original and
          bring health decisions to your clinician.
        </Copy>
      )}
      {!urgentReply && <HealthNote />}
      {!agePinned && ageOffer}
    </Screen>
  );
}
