import { PhotoPreview } from "../../components/photo-preview";
import { toggleChecklistItem } from "../../lib/checklist-toggle";
import { FeedSpitUps, SpitUpRecordDetail } from "../../components/spit-up";
import { spitUpLine } from "../../lib/spit-up";
import { EntryDoctorLine } from "../../components/doctor-line";
import { FeedEnded } from "../../components/feed-ended";
import { sourceTitle } from "@/lib/source-title";
import { writtenTitle } from "../../lib/journal-title";
import { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { Image } from "expo-image";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { careSummary, duration, friendlyTime, isCare, summaryHoldsTitle } from "@/lib/care-format";
import { contractionDetail, contractionLimit, isContractionTiming, lasted, ownContractions, restBefore, secondsWords } from "../../lib/contractions";
import { queueSessionAction } from "../../lib/quick-care";
import { feedOverdue, feedProgress, feedTotals, reduceFeed, runningFeedLabel } from "@/lib/feed-reducer";
import { clockText } from "../../lib/feed-timer";
import { kindName, kindWord, messageFor, type BabyRecord } from "@/lib/models";
import { moreKinds } from "../../lib/more-logs";
import { shotTimeZone, useVisitInfo } from "../../lib/visit-titles";
import { datedOnly, shotLabel } from "../../lib/well-visits";
import { keyDate, recordDay } from "@/lib/tracker";
import { inheritedFiles, mutationRecordId, pendingRecords } from "@/lib/outbox";
import { readRecord } from "../../lib/record-read";
import { PrivateAttachment } from "@/components/private-attachment";
import { VideoUploadStatus } from "../../components/video-upload-status";
import { Button, Card, Chips, Choice, Copy, Grouped, Loading, Notice, Row, Screen, Section, useToast } from "@/components/ui";
import { RecordRow } from "@/components/record-row";
import { SourceHero } from "@/components/saved-post-row";
import { profileToday, timingChild, tipTopic } from "@/lib/timing";
import { timingDistance } from "../../lib/source-reading";
import { SourceContent, SourceMore } from "@/components/source-content";
import { RecordVisit } from "@/components/visit-sections";
import { RelatedRows } from "../../components/related-rows";
import { ShareToggle } from "@/components/share-toggle";
import { duplicateHint, duplicateOf, loggedByName } from "../../lib/logged-by";
import { SourceRecovery } from "@/components/source-recovery";
import { addsDiaperPhotos, babyLabel, familySpaces, isCaregiver } from "../../lib/spaces";
import { ApiError } from "../../lib/api";
import { useOpenJournal } from "../../lib/use-open-journal";
import { DeleteQuestions, RecordMenu } from "../../components/record-menu";
import { AskButton } from "../../components/tab-stack";
import { bottlePhotos, concernLabel, isConcern, photoCount, waitingFiles } from "../../lib/concerns";
import { isMoment, momentLabel } from "../../lib/moments";
import { isBirthStep } from "../../lib/hospital-visit";
import { paperProblems, visitPapers, withoutWaitingPaper } from "../../lib/visit-papers";
import { useDeleteEntry } from "../../components/delete-entry";
import { endSleepWithUndo } from "../../lib/quick-undo";
import { activeTimeoutAt } from "../../lib/active-timers";
import { isUndoneHere } from "../../lib/undone-here";

function PrivateRecovery({ id }: { id: string }) {
  const deletion = useDeleteEntry(id, undefined, () => router.canGoBack() ? router.back() : router.replace("/"));
  return <>
    <Notice>This recovered photo stays private to this space. It won’t appear in Today or Ask.</Notice>
    {deletion && <Button secondary icon="trash-outline" title="Delete recovered photo" onPress={deletion.ask} />}
  </>;
}

export default function RecordDetail() {
  const { id } = useLocalSearchParams<{ id: string }>(),
    b = useBaby(),
    focused = useIsFocused(),
    shown = useRef(false),
    toast = useToast(),
    openJournal = useOpenJournal(),
    [error, setError] = useState(""),
    /** A failed action says so in a toast over the page, so nothing above what she tapped moves (UI-07). */
    fail = (message: string) => { if (message) toast(message); },
    [missing, setMissing] = useState(false),
    [, setContractionTick] = useState(0),
    stopping = useRef(false),
    ending = useRef(false),
    record = b.records.find((r) => r.id === id),
    shot = record?.kind === "custom" && record.data.label === shotLabel,
    visitInfo = useVisitInfo(b, shot && typeof record.data.event_id === "string" ? [record.data.event_id] : []),
    pending = b.state.outbox.some((m) => mutationRecordId(m) === id && m.type !== "import");
  const contractionStartMs = record?.kind === "contraction" && !record.data.end_at
    ? new Date(record.occurred_at).getTime()
    : null;
  useEffect(() => {
    if (contractionStartMs === null || !Number.isFinite(contractionStartMs)) return;
    const at = contractionStartMs + contractionLimit;
    if (at <= Date.now()) return;
    return activeTimeoutAt(() => setContractionTick((n) => n + 1), at);
  }, [contractionStartMs]);
  /** Reads it from the service, and says plainly when it's gone: deleted, or the other parent made it private. */
  function load(active = () => true) {
    const gone = "This entry isn’t here any more. It may have been deleted, or someone made it private.";
    return readRecord(b, id, active)
      .then((found) => {
        // The service still has one this phone is deleting, until the delete reaches it, and can answer just as it does.
        // While a family's rows are being brought back, one missing says nothing.
        const now = b.latest(), here = !!now.changes?.resync?.length || pendingRecords(now).some((r) => r.id === id);
        if ((!found || !here) && active()) {
          setError(gone);
          setMissing(true);
        }
      })
      .catch((e) => {
        if (active()) {
          setError(e instanceof ApiError && e.status === 404 ? gone : messageFor(e));
          setMissing(true);
        }
      });
  }
  // A row can go while it's open, so this also runs when it leaves the list.
  useEffect(() => {
    if (record && !record.cache_partial) { shown.current = true; return; }
    // Her own Undo took back what she just saved, so this page goes with it, to where she logged it from.
    if (!record && shown.current && isUndoneHere(id) && focused && router.canGoBack()) return router.back();
    let active = true;
    void load(() => active);
    return () => {
      active = false;
    };
  }, [id, !!record]);
  async function update(data: BabyRecord["data"]) {
    if (!record) return;
    try {
      await b.queue({
        id: Crypto.randomUUID(),
        generation: b.state.bootstrap!.generation,
        type: "save",
        record: { ...record, data },
        // Files still waiting to upload go with it, so this save, now the latest, doesn't drop a photo she hasn't taken off.
        files: inheritedFiles(b.state, record.id),
      });
      toast("Saved.");
    } catch (e) {
      fail(messageFor(e));
    }
  }
  /** The same held End as Today's, so Undo takes it back here and a change on the other phone is settled the same way. */
  async function finishSleep() {
    if (!record || ending.current) return;
    ending.current = true;
    try {
      await endSleepWithUndo(b, toast, record.id);
    } catch (e) {
      fail(messageFor(e));
    } finally {
      ending.current = false;
    }
  }
  async function stopContraction() {
    if (!record || stopping.current) return;
    const finishedAt = new Date();
    if (!isContractionTiming(record, finishedAt)) {
      setContractionTick((n) => n + 1);
      return;
    }
    stopping.current = true;
    try {
      const actionId = await queueSessionAction(b, record.id, { action: "finish", at: finishedAt.toISOString() });
      toast("Stopped", {
        label: "Undo",
        onPress: async () => {
          try {
            await queueSessionAction(b, record.id, { action: "undo", target: actionId, at: new Date().toISOString() });
            toast("Undone.");
          } catch (e) {
            toast(messageFor(e));
          }
        },
      });
    } catch (e) {
      fail(messageFor(e));
    } finally {
      stopping.current = false;
    }
  }
  if (!record)
    return (
      <Screen title={missing ? "Entry unavailable" : "Opening your entry"} back>
        {error ? <Notice error>{error}</Notice> : <Loading />}
        <Button
          secondary
          title="Try again"
          onPress={() => {
            setMissing(false);
            setError("");
            void load();
          }}
        />
      </Screen>
    );
  if (record.kind === "event") return <Redirect href={{ pathname: "/event/[id]", params: { id: record.id } }} />;
  const source = record.kind === "source",
    child = b.state.bootstrap!.children.find((c) => c.id === record.child_id),
    title = record.kind === "source" ? sourceTitle(record) : record.kind === "journal" ? writtenTitle(record) : record.title,
    data = record.data,
    progress = record.kind === "feeding" ? feedProgress(record, b.records) : undefined,
    feed = progress ? reduceFeed(data.actions) : undefined,
    breakdown = feed && (feed.paused && progress === "running" || progress === "finished" && feed.duration_minutes === data.duration_minutes && feed.side === data.side)
      ? feedTotals(feed.segments) : undefined,
    // Care and the timers read on the family's clock, as they do in Tracker. Everything else keeps the phone's.
    clock = isCare(record.kind) || record.kind === "contraction" || record.kind === "kick_session" || moreKinds.includes(record.kind) ? b.state.bootstrap?.profile.timezone : undefined,
    dateOnly = datedOnly(record),
    summary = record.kind !== "spit_up" && moreKinds.includes(record.kind) ? careSummary(record.kind, data, record.occurred_at, undefined, undefined, b.units) : "",
    // From the latest queued save, so a photo added and then taken off again offline isn't shown or counted.
    stuck = paperProblems(b.state, record.id),
    // The latest save's waiting photos, and any a refused save still holds, with its Remove. One a later save took off
    // isn't shown again.
    localFiles = [...waitingFiles(b.state, record), ...visitPapers(b.state, record).waiting.filter((file) => !!stuck[file.id])]
      .filter((file, index, all) => all.findIndex((other) => other.id === file.id) === index),
    heading = data.label ?? (isConcern(record) ? concernLabel : isMoment(record) ? momentLabel : kindWord(record.kind));
  return (
    <Screen
      // A saved post’s own title is its heading, so the bar just says back and Edit.
      title={source ? "" : heading}
      back
      numericSubtitle
      subtitle={source ? undefined : (dateOnly ? keyDate(recordDay(record.occurred_at, shot ? shotTimeZone(record, visitInfo, b.state.bootstrap!.profile.timezone) : b.state.bootstrap?.profile.timezone)).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })
        : friendlyTime(record.occurred_at, undefined, clock)) + (child ? " · " + babyLabel(child, b.state.bootstrap) : "")}
    >
      {/* Edit at the top right opens the editor, where Delete is; a saved post's organize and share sit beside it under More actions, and Ask after Help. */}
      {!data.private_recovery && <RecordMenu record={record} title={heading} onError={fail}
        ask={!isCaregiver(b.state.bootstrap) && !isBirthStep(record) && <AskButton title={source ? "" : heading} menu={!!source}
          hint={record.kind === "collection" ? "Opens Ask about the posts in this category, with a switch to everything" : "Opens Ask about this entry, with a switch to everything"}
          onPress={() => router.push({ pathname: "/ask-entry", params: { record_id: record.id } })} />} />}
      {source ? <SourceHero record={record} title={title} topic={tipTopic(record, b.records.filter((row) => row.kind === "collection"))}
        distance={timingDistance(data.relevance, child ?? timingChild(b.state), profileToday(new Date(), b.state.bootstrap?.profile.timezone))} />
        : !!title && !summaryHoldsTitle(record.kind, title, summary) && title !== (data.label ?? kindName[record.kind]) && <Copy kind="heading">{title}</Copy>}
      <DeleteQuestions recordId={record.id} />
      {record.data.provenance === "clinician_instruction" && (
        <Notice>From your doctor · marked by you. Keep the original context and date with this note.</Notice>
      )}
      {record.cache_partial && (
        <Notice>This device has a partial offline copy. Reconnect to load the complete source before editing.</Notice>
      )}
      {pending && <Notice>Saved on this device. Your latest changes will sync when a connection is available.</Notice>}
      {/* Missing content is named under the title, with what to do about it; a readable post keeps reading again shut at the bottom. */}
      {source && data.status !== "ready" && <SourceRecovery record={record} onError={fail} />}
      {source && <SourceContent record={record} onError={fail} />}
      {record.kind === "feeding" && (
        <Card tone="hero">
          <Copy kind="heading">{careSummary("feeding", data, record.occurred_at)}</Copy>
          {progress === "running" && <Copy tone="muted">{runningFeedLabel(record, "Still feeding? Say when it ended.")}</Copy>}
          {breakdown && <Copy numeric>{[
            feed?.side !== "right" && `Left ${clockText(breakdown.left * 1000)}`,
            feed?.side !== "left" && `Right ${clockText(breakdown.right * 1000)}`,
          ].filter(Boolean).join(" · ")}</Copy>}
          {progress === "no_end" && <Copy tone="muted">No end time</Copy>}
          {(progress === "running" || progress === "no_end") && <FeedEnded record={record} timeZone={clock} strong={feedOverdue(record)} />}
        </Card>
      )}
      {record.kind === "spit_up" && <Card tone="hero"><Copy kind="heading">{spitUpLine(data)}</Copy></Card>}
      {record.kind === "sleep" && (
        <Card tone="hero">
          <Copy kind="heading">{data.end_at ? "Sleep recorded" : "Sleep in progress"}</Copy>
          <Copy numeric>Started {friendlyTime(record.occurred_at, undefined, clock)}</Copy>
          {data.end_at ? (
            <>
              <Copy numeric>Ended {friendlyTime(data.end_at, undefined, clock)}</Copy>
              <Copy numeric>
                {duration((new Date(data.end_at).getTime() - new Date(record.occurred_at).getTime()) / 60000)}
              </Copy>
            </>
          ) : (
            <Button
              title="Finish this sleep now"
              icon="checkmark"
              onPress={() => void finishSleep()}
            />
          )}
        </Card>
      )}
      {!!summary && <Card tone="hero"><Copy numeric kind="heading">{summary}</Copy></Card>}
      {record.kind === "diaper" && (
        <Card tone="hero">
          <Copy kind="heading">{careSummary("diaper", data, record.occurred_at)}</Copy>
        </Card>
      )}
      {/* Right under what was logged, for whoever opens it, as long as the entry says so. */}
      <EntryDoctorLine record={record} />
      {/* After the log, never in its way: a photo to show the doctor goes on from here or from Edit. A saved bottle too (#1242). */}
      {(record.kind === "diaper" || record.kind === "spit_up" || record.kind === "milestone" || bottlePhotos(record)) && !record.cache_partial && addsDiaperPhotos(b.state.bootstrap, record.space_id) && <Button secondary icon="camera-outline" title={photoCount(record, localFiles) ? "Add or remove photos" : "Add a photo"}
        onPress={() => router.push({ pathname: "/edit", params: { id: record.id, kind: record.kind } })} />}
      {record.kind === "contraction" && (() => {
        const now = new Date(),
          seconds = lasted(record),
          timing = isContractionTiming(record, now),
          // Only here, not in the timer's list: the spacing there is start to start, and this would read as it.
          rest = restBefore(ownContractions(b.records, record.child_id), record);
        return (
          <Card tone="hero">
            <Copy kind="heading">{data.end_at ? "Contraction" : contractionDetail(record, now)}</Copy>
            <Copy numeric>Started {friendlyTime(record.occurred_at, undefined, clock)}</Copy>
            {data.end_at ? (
              <>
                <Copy numeric>Ended {friendlyTime(data.end_at, undefined, clock)}</Copy>
                {seconds !== undefined && <Copy numeric>{secondsWords(seconds)}</Copy>}
              </>
            ) : timing ? (
              <Button
                title="Stop this contraction now"
                icon="checkmark"
                onPress={() => void stopContraction()}
              />
            ) : (
              <Copy kind="small" tone="muted">No end time was recorded for this contraction.</Copy>
            )}
            {rest !== undefined && <Copy numeric kind="small" tone="muted">{`Rest before this one: ${secondsWords(rest)}`}</Copy>}
          </Card>
        );
      })()}
      {!!record.body && !(record.kind === "source" && record.body === data.source_text && !data.summary) && (
        <Section
          title={
            record.kind === "source" ? "Your notes" : record.kind === "question" ? "Your question & notes" : "Notes"
          }
        >
          <Copy>{record.body}</Copy>
        </Section>
      )}
      {!!data.paste_origin && <Section title="Original words"><Copy>{data.paste_origin.text}</Copy></Section>}
      {record.kind === "routine" && (
        <>
          <Section title={data.routine_type === "checklist" ? "Your checklist" : "Your chosen routine"}>
            <Grouped separatorInset={52}>{(data.items ?? []).map((item) => (
              <View key={item.id} style={{ paddingHorizontal: 16 }}>
                <Choice
                  label={item.label}
                  selected={item.done}
                  onPress={async () => {
                    try {
                      const changeId = Crypto.randomUUID();
                      await b.commit(state => toggleChecklistItem(state, record, item.id, changeId));
                      void b.sync();
                      toast("Saved.");
                    } catch (e) { fail(messageFor(e)); }
                  }}
                />
              </View>
            ))}</Grouped>
          </Section>
          <Notice>
            {data.enabled && data.reminder_at
              ? data.routine_type === "checklist" && data.items?.length && data.items.every((item) => item.done)
                ? "Checklist complete. Reminders are paused."
                : `Reminder enabled for ${friendlyTime(data.reminder_at)}${data.repeat === "daily" ? " · daily" : data.repeat === "weekly" ? " · weekly" : ""}. Repeating reminders use ${data.timezone ?? "the chosen timezone"}.`
              : "Reminders are off. Edit this routine to choose a time and activate a reminder."}
          </Notice>
        </>
      )}
      {record.kind === "collection" && (
        <Section title="In this category">
          {(data.record_ids ?? []).map((id) => {
            const row = b.records.find((r) => r.id === id);
            return row ? (
              <RecordRow key={id} record={row} />
            ) : (
              <Row
                key={id}
                title="Saved post"
                icon="bookmark-outline"
                onPress={() => router.push({ pathname: "/record/[id]", params: { id } })}
              />
            );
          })}
        </Section>
      )}
      {((data.attachment_ids ?? []).length > 0 || localFiles.length > 0) && (
        <Section title="Photos & files">
          {localFiles.map((file) => (
            <Card key={file.id}>
              {file.mime_type.startsWith("image/") && (
                <PhotoPreview photo={{ key: file.id, file, caption: file.name }}>
                  <Image
                    source={{ uri: file.uri }}
                    accessibilityLabel={file.name}
                    cachePolicy="none"
                    contentFit="contain"
                    style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: 14 }}
                  />
                </PhotoPreview>
              )}
              <Copy kind="small">{file.name}</Copy>
              {/* A refused photo says why, and comes off here, so it can't hold up every later change to this entry (#988). */}
              {file.video_upload_id ? <>
                <VideoUploadStatus file={file} />
                <Button variant="ghost" title="Remove this video" onPress={() => Alert.alert("Remove this video?", undefined, [
                  { text: "Keep video", style: "cancel" },
                  { text: "Remove video", style: "destructive", onPress: () => void b.commit((state) => withoutWaitingPaper(state, record.id, file.id)).then(() => b.sync()).catch((e) => fail(messageFor(e))) },
                ])} />
              </> : stuck[file.id] ? <>
                <Notice error>{`Couldn’t save this photo. ${stuck[file.id]}`}</Notice>
                <Button variant="ghost" title="Remove this photo" onPress={() => void b.commit((state) => withoutWaitingPaper(state, record.id, file.id)).then(() => b.sync()).catch((e) => fail(messageFor(e)))} />
              </> : <Copy kind="small" tone="muted">
                Saved on this device. The original will upload when syncing resumes.
              </Copy>}
            </Card>
          ))}
          {(data.attachment_ids ?? []).map((attachmentId) => (
            <PrivateAttachment key={attachmentId} id={attachmentId} viewOnly={data.private_recovery} />
          ))}
        </Section>
      )}
      {record.kind === "journal" || record.kind === "question" ? <RelatedRows record={record} /> : !!(data.event_id || data.own_event_id) && <RecordVisit record={record} />}
      {!!loggedByName(record, b.state.bootstrap, b.owner) && <Copy kind="small" tone="muted">{`Logged by ${loggedByName(record, b.state.bootstrap, b.owner)}`}</Copy>}
      {(() => { const other = duplicateOf(record, b.records, b.owner), name = other && loggedByName(other, b.state.bootstrap, b.owner);
        return !!other && !!name && name !== loggedByName(record, b.state.bootstrap, b.owner) && <Notice>{duplicateHint(other, b.state.bootstrap, b.owner)}</Notice>; })()}
      {/* Above who can see it, so it's on screen after saving something short. */}
      {(record.kind === "journal" || record.kind === "question") && <Grouped><Row title="Your journal" detail="Your entries and doctor questions" icon="book-outline" onPress={() => openJournal(record.kind)} /></Grouped>}
      {record.kind === "growth" && !!record.child_id && <Grouped><Row title="Growth chart" detail="Your measurements on CDC’s WHO charts" icon="trending-up-outline"
        onPress={() => router.push({ pathname: "/growth", params: { child: record.child_id! } })} /></Grouped>}
      {source ? <SourceMore record={record} onError={fail} onTiming={(relevance) => void update({ ...data, relevance })} /> : data.private_recovery ? <PrivateRecovery id={record.id} /> : <ShareToggle record={record} />}
      {/* Said to the parents, who chose it in Edit. A caregiver reading it already knows. */}
      {data.caregivers === true && !isCaregiver(b.state.bootstrap) && familySpaces(b.state.bootstrap).some((space) => space.id === record.space_id) && <Copy kind="small" tone="muted">{record.kind === "milestone" ? "Caregivers can see its photos too." : "Caregivers can see this too."}</Copy>}
      {/* Related logs and guidance can arrive after the notes and photo controls are already on screen. */}
      {record.kind === "feeding" && <FeedSpitUps feed={record} baby={b} />}
      {record.kind === "spit_up" && <SpitUpRecordDetail record={record} baby={b} />}
      <View style={{ height: 20 }} />
    </Screen>
  );
}
