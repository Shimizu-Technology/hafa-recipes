import { useEffect, useState, type ReactNode } from "react";
import { Stack, router } from "expo-router";
import { View } from "react-native";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "@/lib/today-care";
import { sleepGlanceDetail, careGlance } from "@/lib/care-glance";
import { friendlyTime } from "@/lib/care-format";
import { contractionLimit, runningContractions } from "../../../lib/contractions";
import { routineToday, routineReminderLabel } from "@/lib/today-routines";
import { activeTimer } from "@/lib/feed-timer";
import { runningFeed } from "@/lib/feed-reducer";
import { dayKey, dayRange, recordDay, summaryLine } from "@/lib/tracker";
import { dayOverlay } from "@/lib/care-summary";
import { useCareSummary } from "@/lib/use-care-summary";
import { Button, Card, Copy, Grouped, PressTarget, Icon, Notice, Row, Screen, radii, tap, typeScale, useColors, type IconName } from "@/components/ui";
import { kindIcon, RecordRow } from "@/components/record-row";
import { ChildFilter } from "@/components/child-filter";
import { SyncMark, SyncStatus } from "@/components/sync-status";
import { DueReminders } from "@/components/due-reminders";
import { NewsAsk } from "@/components/news-ask";
import { NotifyPrompt } from "@/components/notify-prompt";
import { DeleteQuestions } from "../../../components/record-menu";
import { WaitingShares } from "@/components/waiting-shares";
import { CareGlance, useMinuteClock } from "@/components/care-glance";
import { WhileYouSlept } from "@/components/while-you-slept";
import { MedicineToday } from "@/components/medicine-today";
import { BabySetupCard } from "@/components/stage-options";
import { canAddBaby, canChangeBaby, familySpaces, offeredTrackers } from "../../../lib/spaces";
import { lastChangeLine, loggedWord } from "../../../lib/logged-by";
import { LegacyTimer } from "@/components/feed-timer";
import { QuickLog, type LogNews } from "@/components/quick-log";
import { MoreLogs } from "@/components/more-logs";
import { TrackerSuggestion } from "@/components/tracker-suggestion";
import { trackerOnForChild } from "../../../lib/trackers";
import { PregnancyHero, TipSection, WeekDetails } from "@/components/tips";
import { AgeCard } from "@/components/age-card";
import { NextEvent } from "@/components/event-row";
import { SearchButton, TabActions, headerActions } from "@/components/tab-stack";
import { ageLine, dueLine, pregnancyProgress, profileToday, timingChild, todayStage, trackerStage } from "@/lib/timing";
import { findBag, isBag, packedLine } from "../../../lib/hospital-bag";
import { hiddenOnToday, weekPlan } from "../../../lib/this-week";
import { BirthWelcome, ThisWeek } from "../../../components/this-week";
import { useTimingTips } from "@/lib/use-timing-tips";
import { careLogs, journalHome } from "../../../lib/use-open-journal";
import { useTodayPhotoStrip } from "../../../components/today-photos";
import { birthDayDetail, birthDayDue, birthSteps } from "../../../lib/birth-day";
import { olderCareChild } from "../../../lib/child-home";
import { TodayDoctorLines, useDoctorLines } from "../../../components/today-doctor-lines";
import { OlderChildPlaces } from "../../../components/older-child-places";
import { activeTimeoutAt } from "../../../lib/active-timers";

/** Medicine has its own read, so a few days of feeds and diapers can't push the last dose of Vitamin D out of the care page. */
const medicineKind = ["medicine" as const];
const recentFeedMs = 24 * 60 * 60_000;

export default function Today() {
  const b = useBaby(), c = useColors(),
    now = useMinuteClock(),
    children = b.state.bootstrap!.children,
    // The profile's calendar day, as the API counts pregnancy weeks and baby age.
    today = profileToday(now, b.state.bootstrap!.profile.timezone),
    child = timingChild(b.state, today),
    older = !!child && olderCareChild(child, today),
    records = b.records.filter((r) => !r.child_id || r.child_id === child?.id),
    // Both reads are for the baby Today shows, even with none picked and two babies, so one look always gets both answers.
    latestCare = useTodayCare({ child: child?.id ?? null }),
    // This baby's newest medicine, enough for every row from the last few days and the last time of each daily check.
    medicineCare = useTodayCare({ kinds: medicineKind, child: child?.id ?? null }),
    glance = careGlance(latestCare.all, child?.id ?? null, now, b.state.bootstrap!.profile.timezone),
    // The bag has its own row, so the Lists row never takes its name.
    routines = records.filter((r) => routineToday(r, now) && !isBag(r)),
    bag = findBag(b.records),
    stage = todayStage(child, today),
    pregnant = stage === "pregnancy",
    expecting = pregnant || stage === "needs_birth",
    // A named baby with no date could be either stage, so care only stays for one who already has some logged.
    showCare = !!child && !expecting && (stage !== "none" || latestCare.all.some((row) => row.child_id === child.id)),
    tipsNow = useTimingTips(pregnant ? child : null, "now", 5, today),
    tipsNext = useTimingTips(pregnant ? child : null, "upcoming", 3, today),
    // A device timer is from an older build: it finishes the old way, on its own card, and is gone.
    timer = activeTimer(b.state),
    running = runningFeed(latestCare.all, child?.id ?? null, now),
    timezone = b.state.bootstrap!.profile.timezone,
    todayKey = dayKey(today),
    todayWindow = dayRange(todayKey, timezone),
    spitUpCare = useTodayCare({ kinds: ["spit_up"], child: child?.id ?? null, skip: !showCare,
      occurred_from: todayWindow.from, occurred_to: todayWindow.to }),
    // Whichever baby it's about, or none, so a page with nothing logged of its own shows it too.
    doctor = useDoctorLines(todayKey, expecting),
    careError = latestCare.error || medicineCare.error || (showCare && spitUpCare.error) || doctor.care.error,
    summary = useCareSummary(child?.id ?? null, todayKey, todayKey, { poll: true });
  const sleepEntry = glance.openSleep ?? glance.lastSleep,
    sleepTitle = glance.openSleeps.length > 1 ? `${glance.openSleeps.length} sleeps running` : glance.openSleep ? "Sleeping now" : "Sleep",
    sleepDetail = sleepGlanceDetail(glance, now, timezone),
    lastChange = child ? lastChangeLine(glance.lastDiaper, child, b.state.bootstrap, b.owner) : "",
    routine = routines[0],
    trackerAge = child ? trackerStage(child, today) : "born",
    // A sleep already running keeps its button until it's ended, switched off or not.
    tiles = child ? offeredTrackers(b.state.bootstrap, child, trackerAge).filter((tracker) => trackerOnForChild(tracker, trackerAge, child, today) || (tracker.id === "sleep" && !!glance.openSleep)) : [],
    showing = (...ids: string[]) => tiles.some((tracker) => ids.includes(tracker.id)),
    parentHere = child ? canChangeBaby(b.state.bootstrap, child) : canAddBaby(b.state.bootstrap),
    whatShows = child && parentHere && <Row title="Buttons & cards" detail={tiles.length ? "Choose which trackers show here" : "Everything’s off. Choose what gets a button."}
      icon="options-outline" onPress={() => router.push({ pathname: "/what-shows", params: { child: child.id } })} />,
    // The same quiet two rows before and after the birth, so her writing never moves.
    keptRows = [
      <Row key="routines" numericDetail title={routine?.title || "Lists & routines"}
        detail={routine?.data.reminder_at ? routineReminderLabel(routine) : routine ? "Your next checklist · Lists & routines" : "Checklists, chosen plans and reminders"}
        icon="checkmark-circle-outline" onPress={() => router.push("/routines")} />,
      <Row key="journal" title="Journal" detail="Your entries and doctor questions" icon="book-outline" onPress={() => router.navigate(journalHome())} />,
    ];
  const titleText = child?.name.trim() || "Today";
  // Her age and the date share one line, so when she last fed comes right under her name.
  // The date stops growing at twice its size, so beside the sync mark it never breaks mid-word at the largest text.
  // The quiet sync line keeps its room at the end of the date, so a log's "syncing" never moves the page under her thumb,
  // and no empty line sits under the date (Leon, Dec 9). What needs her still gets its own row.
  const dateLine = <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ flex: 1 }}><Copy numeric kind="small" tone="muted" limit={2}>{[child && showCare ? ageLine(child, today) : "", today.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })].filter(Boolean).join(" · ")}</Copy></View>
      <SyncMark />
    </View>,
    // Her chosen photos, under the date. From 37 weeks the contraction timer stays above them. With none chosen it's her
    // album's "Photos & papers" row, and then the places below leave out their own, so one screen never shows the name twice.
    // Both are decided in the same draw, from what this phone holds, so they only ever swap together (#909).
    photos = useTodayPhotoStrip(child?.id, expecting), photoStrip = photos.strip,
    photosHidden = !!child && hiddenOnToday(b.state.hiddenToday, `photos:${child.id}`),
    leadWithAlbum = older && !photoStrip && !photosHidden,
    albumPlace = !!child && !photos.albumRow && <Row title="Photos & papers" detail="Every photo and paper, in one place" icon="images-outline" onPress={() => router.push({ pathname: "/photos", params: { child: child.id } })} />;
  // One birth path: the same short screen as "Baby's here?".
  const addBirth = () => child && router.push({ pathname: "/birth", params: { id: child.id } });
  const [, setContractionExpiry] = useState(0);
  const [calendarRefresh, setCalendarRefresh] = useState(0);
  const contractionNow = new Date(Math.max(now.getTime(), Date.now()));
  const activeContractions = child ? runningContractions(b.records, child.id, contractionNow) : [];
  const nextContractionExpiry = activeContractions.reduce<number | null>((soonest, row) => {
    const end = new Date(row.occurred_at).getTime() + contractionLimit;
    return !Number.isFinite(end) ? soonest : soonest === null ? end : Math.min(soonest, end);
  }, null);
  useEffect(() => {
    if (nextContractionExpiry === null) return;
    if (nextContractionExpiry <= Date.now()) return;
    return activeTimeoutAt(() => setContractionExpiry((n) => n + 1), nextContractionExpiry);
  }, [nextContractionExpiry]);
  const timingRow = activeContractions.length > 0 && <Row
    title={activeContractions.length > 1 ? `${activeContractions.length} contractions timing now` : "Contraction timing now"}
    numericDetail
    detail={`Started ${friendlyTime(activeContractions[0].occurred_at, now, timezone)} · Tap to open timer`}
    icon="pulse-outline"
    onPress={() => router.push("/contractions")}
  />;
  // From 37 weeks the timer leads, above the week and every one-time card, so in labor it's on a small phone's first screen.
  // Switched off in Buttons & cards, it isn't promoted, and a contraction timing now keeps its usual place.
  const timerTile = tiles.find((tracker) => tracker.id === "contractions"),
    timerFirst = pregnant && !!timerTile && (pregnancyProgress(child!.due_date!, today)?.week ?? 0) >= 37,
    gridTiles = timerFirst ? tiles.filter((tracker) => tracker !== timerTile) : tiles;
  if (expecting && child) return (
    <Screen title={titleText}>
      <Stack.Screen options={{ title: titleText, ...headerActions(<TabActions action={<SearchButton />} />) }} />
      {/* From 37 weeks the timer leads, right under the date. */}
      {timerFirst ? <>
        {dateLine}
        <View style={{ gap: 4 }}>
          {timingRow || <Row title={timerTile!.label} detail={timerTile!.detail} icon={timerTile!.icon}
            onPress={() => { tap(); router.push("/contractions"); }} />}
          <SyncStatus only="alerts" />
        </View>
      </> : <View style={{ gap: 4 }}>
        {dateLine}
        <SyncStatus only="alerts" />
      </View>}
      {/* The baby switch goes above the photos, so switching babies never moves it. */}
      {children.length > 1 && <ChildFilter scroll />}
      {photoStrip}
      <DeleteQuestions />
      <DueReminders />
      <LegacyTimer />
      {!timerFirst && timingRow}
      {pregnant ? <PregnancyHero child={child} now={today} /> : <Card tone="hero" style={{ gap: 12 }}>
        <Copy kind="label">Add the birth date</Copy>
        <Copy numeric kind="small" tone="muted">{`${dueLine(child.due_date!, today)}. Add the birth date to start feeding, sleep and diaper logs and see tips for this age.`}</Copy>
        {/* A parent's to say, as "Baby's here?" is: a caregiver sees the date once it's added. */}
        {parentHere && <Button title="Add the birth date" onPress={addBirth} />}
      </Card>}
      {/* Each form opens in a sheet over the page, so the tiles and everything above them stay where they are. */}
      {tiles.length ? <MoreLogs child={child} shown={gridTiles} title="" big /> : whatShows}
      {/* Right under the tiles, so in labour she needn't scroll for it. */}
      {pregnant && parentHere && <Row title="Baby’s here?" wrapDetail detail="Add the day and time, tell your family, and start the care logs" icon="heart-outline"
        hint="Opens one short screen" onPress={() => router.push({ pathname: "/birth", params: { id: child.id } })} />}
      {/* From 37 weeks, under Baby's here?: when they left, checked in and labor started, for remembering later. */}
      {pregnant && parentHere && birthDayDue(child, pregnancyProgress(child.due_date!, today)?.week) && <Row title="Birth day" numericDetail detailLines={1}
        detail={birthDayDetail(birthSteps(b.records, child.id), now, timezone, undefined, b.units)} icon="time-outline" onPress={() => router.push({ pathname: "/birth-day", params: { child: child.id } })} />}
      {/* Cards that arrive after the page has drawn go under the week and the tiles, so one showing up never moves them. */}
      <NewsAsk />
      <NotifyPrompt />
      <WaitingShares />
      {pregnant && <WeekDetails child={child} now={today} tips={tipsNow.rows} />}
      {pregnant && <ThisWeek child={child} today={today} />}
      <NextEvent childId={child.id} today={todayKey} now={now} />
      {pregnant && <TipSection title="Coming up" view="upcoming" rows={tipsNext.rows} showTiming />}
      <Grouped>
        {/* From the third trimester, where she'd look for it, when This week (which leads with it) is hidden or has ended. It's also in Lists & routines. */}
        {pregnant && (pregnancyProgress(child.due_date!, today)?.week ?? 0) >= 28 && (hiddenOnToday(b.state.hiddenToday, "this_week")
          || !weekPlan(pregnancyProgress(child.due_date!, today)?.week ?? 0)) && <Row key="bag" numericDetail title="Hospital bag"
          detail={bag ? packedLine(bag) : "A starter list to pack from"} icon="bag-handle-outline" onPress={() => router.push("/hospital-bag")} />}
        <Row title="Well visits & shots" icon={kindIcon.custom}
          onPress={() => router.push({ pathname: "/well-visits", params: { child: child.id } })} />
        {keptRows}
        {/* Last, so the rows above stay where they were. */}
        {albumPlace}
      </Grouped>
    </Screen>
  );
  const feedsShow = showing("breast", "bottle"),
    recentFeeds = older ? latestCare.all.filter((row) => row.kind === "feeding" && row.child_id === child?.id
      && Date.parse(row.occurred_at) >= now.getTime() - recentFeedMs) : [],
    feedGlance = child && showCare && (running || (feedsShow && (!older || recentFeeds.length > 0)))
      && <CareGlance child={child} rows={older ? recentFeeds : latestCare.all} now={now} running={running} timeZone={timezone} sides={showing("breast")}
        whoLogged={(row) => loggedWord(row, b.state.bootstrap, b.owner)} />,
    spitUpsToday = spitUpCare.all.filter(row => row.kind === "spit_up" && row.child_id === child?.id && recordDay(row.occurred_at, timezone) === todayKey),
    todayWords = summaryLine(dayOverlay(b.state, child?.id ?? null, timezone, now, summary.known)(summary.days?.[todayKey], todayKey), { feeds: feedsShow, diapers: showing("diaper"), sleep: showing("sleep") }),
    todayLine = `Today: ${todayWords}`;
  const nextOnCalendar = <NextEvent childId={child?.id ?? null} today={todayKey} now={now} quiet={showCare}
    visitChild={older ? child ?? undefined : undefined} refreshKey={calendarRefresh} />;
  // In large text the dock fills the bottom half of a small phone, so a running sleep or what just saved leads the page.
  // A diaper or reading that needs the doctor leads the page too, for both parents: there it never moves what she's
  // reading or tapping, and says so if she's further down. With the log on the page itself, it goes right under the log.
  // `saying` is the entry what just saved is already saying it for, under its colours: this has it once that goes.
  const doctorCard = (saying?: string) => {
    const entries = doctor.entries.filter(({ record }) => record.id !== saying);
    return entries.length > 0 && <TodayDoctorLines entries={entries} now={now} />;
  };
  // One wrapper whether or not there's a card, so one coming or going never redraws what just saved from scratch: her
  // half-typed note, an open time picker and Undo stay as they are.
  const leading = (status: ReactNode, card = doctorCard()) => (status || card) && <View style={{ gap: 12 }}>{status}{card}</View>;
  /** What a doctor line that's just come has to say, short of the one the panel she saved it in already says. */
  const doctorNews = (saying?: string | null) => {
    const one = doctor.waiting.find((each) => each.id !== saying);
    return { count: doctor.arrivals, words: one?.words, quiet: !one };
  };
  const screen = (footer?: ReactNode, quickStatus?: ReactNode, quickContent?: ReactNode, arrivals?: number, about?: LogNews) => (
    <Screen title={titleText} onRefresh={older ? () => setCalendarRefresh((key) => key + 1) : undefined}
      footer={footer} lead={footer ? leading(quickStatus, doctorCard(about?.saying)) : quickStatus} leadKey={footer ? (arrivals ?? 0) + doctor.arrivals : arrivals}
      leadNews={[{ count: arrivals ?? 0, words: about?.words }, ...(footer ? [doctorNews(about?.saying)] : [])]}>
      <Stack.Screen options={{ title: titleText, ...headerActions(<TabActions action={<SearchButton />} />) }} />
      <View style={{ gap: 4 }}>
        {dateLine}
        <SyncStatus only="alerts" />
      </View>
      {/* The baby switch goes above the photos, so switching babies never moves it. */}
      {children.length > 1 && <ChildFilter scroll />}
      {older && child ? <OlderChildPlaces child={child.id} photos={photoStrip || (leadWithAlbum && albumPlace)} /> : !photos.albumRow && photoStrip}
      <DeleteQuestions />
      <DueReminders />
      {stage === "none" && (parentHere ? <BabySetupCard child={child} /> : <Notice>A parent adds the baby’s details, and Today fills in.</Notice>)}
      {timer ? <LegacyTimer /> : !older && feedGlance}
      {showCare && !!todayWords && <PressTarget accessibilityRole="button" accessibilityLabel={todayLine} accessibilityHint="Opens Stats in Tracker"
        // To the numbers behind the line. Today's own logs are the Tracker tab's first view, one tap away already (#11).
        onPress={() => router.navigate({ pathname: "/tracker", params: { view: "stats", at: String(Date.now()) } })}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 4 }}>
        <View style={{ flexShrink: 1 }}><Copy numeric kind="small" tone="muted">{todayLine}</Copy></View>
        <Icon name="chevron-forward" size={16} color={c.muted} />
      </PressTarget>}
      {quickContent}
      {!footer && doctorCard()}
      {/* With no photos to show, the way into her album waits under when she last fed. Chosen ones stay on top (Kami, Dec 11). */}
      {!older && photos.albumRow && photoStrip}
      {/* Under the tiles, from bundled lines and this phone's records, so it's drawn with the page and moves nothing later. */}
      {stage === "baby" && child && <AgeCard child={child} today={today} now={now} />}
      {/* Drawn with the page, under the tiles, so the cards that arrive later go below it. Hiding it only takes it away. */}
      {!older && !!child && parentHere && stage === "baby" && <BirthWelcome child={child} today={today} family={familySpaces(b.state.bootstrap).some((space) => space.id === child.space_id)} />}
      {/* Cards that arrive after the page has drawn go under the glance and the tiles, so one showing up never moves them. */}
      {child && showCare && <WhileYouSlept childId={child.id} rows={[...latestCare.all, ...medicineCare.all]} answers={[latestCare.answer, medicineCare.answer]} now={now}
        refresh={() => Promise.all([latestCare.refresh({ quiet: true }), medicineCare.refresh({ quiet: true }), doctor.care.refresh({ quiet: true })])} />}
      <NotifyPrompt />
      <WaitingShares />
      {child && showCare && <MedicineToday child={child} rows={medicineCare.all} now={now} />}
      {stage === "none" && !showCare && <Copy kind="small" tone="muted">In the meantime</Copy>}
      {showCare && (older || !tiles.length) && whatShows}
      {!older && !!child && parentHere && stage === "baby" && <TrackerSuggestion child={child} today={today} now={now} />}
      {!older && nextOnCalendar}
      {/* The places come before the long week cards, so at the largest text they're a few swipes down, not forty (#909). */}
      <Grouped>
        {showCare && showing("sleep") && <Row title={sleepTitle} detail={sleepDetail} numericDetail icon={kindIcon.sleep}
          onPress={() => router.push(sleepEntry ? { pathname: "/record/[id]", params: { id: sleepEntry.id } } : careLogs)} />}
        {showCare && showing("diaper") && <Row title={`${glance.diapers.total} diaper${glance.diapers.total === 1 ? "" : "s"} today`} numericTitle numericDetail
          detail={[`${glance.diapers.wet} pee · ${glance.diapers.dirty} poo`, lastChange].filter(Boolean).join("\n")} detailLines={lastChange ? 2 : undefined} icon={kindIcon.diaper}
          onPress={() => router.push(careLogs)} />}
        {/* The photo strip's tile is Today's one door to a Photo, so there's no Keep a moment row here. */}
        {showCare && !showing("milestone") && <Row title="Milestones" detail="CDC’s list, and your keepsakes" icon={kindIcon.milestone} onPress={() => router.push("/milestones")} />}
        {showCare && !older && !showing("shot") && <Row title="Well visits & shots" detail="Suggested visits, and the shots you record" icon={kindIcon.custom} onPress={() => router.push("/well-visits")} />}
        {keptRows}
        <Row title="Care logs" numericDetail detail={showCare && feedsShow ? `${glance.feeds} feed${glance.feeds === 1 ? "" : "s"} today · All care logs` : showCare ? "All care logs" : "Feeding, sleep and diaper logs"}
          icon="time-outline" onPress={() => router.push(older && child ? { ...careLogs, params: { ...careLogs.params, child: child.id } } : careLogs)} />
        {!leadWithAlbum && albumPlace}
      </Grouped>
      {/* The older child's glance has its place at the end from the first draw, so a late read can't move a control. */}
      {older && !timer && feedGlance}
      {showCare && spitUpsToday.length > 0 && <Grouped>
        {spitUpsToday.slice(0, 3).map(record => <RecordRow key={record.id} record={record} now={now}
          pending={b.state.outbox.some(change => change.type === "save" && change.record.id === record.id)} />)}
        {spitUpsToday.length > 3 && <Row title="All spit-up logs" onPress={() => router.push({ pathname: "/care-logs", params: { filter: "spit_up", child: child?.id } })} />}
      </Grouped>}
      {/* A visit can wrap at large text sizes or bring in questions after the calendar loads. */}
      {older && nextOnCalendar}
      {!!child && !!careError && <View style={{ gap: 8 }}>
        <Notice error>{careError} Showing care already on this device.</Notice>
        <Button secondary title="Try loading care again" busy={latestCare.loading || medicineCare.loading || doctor.care.loading || (showCare && spitUpCare.loading)}
          onPress={() => void Promise.all([latestCare.refresh({ keepError: true }), medicineCare.refresh({ keepError: true }), doctor.care.refresh({ keepError: true }), ...(showCare ? [spitUpCare.refresh({ keepError: true })] : [])])} />
      </View>}
    </Screen>
  );
  return child && showCare ? <QuickLog key={child.id} child={child} rows={latestCare.all} absentFeeds={latestCare.absentFeeds} now={now} tiles={tiles}
    who={children.length > 1 ? child.name : undefined} renderDock={screen} docked={!older} /> : screen();
}
