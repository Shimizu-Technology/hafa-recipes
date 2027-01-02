import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import type { useBaby } from "../lib/context";
import { useTodayCare } from "../lib/today-care";
import { careSummary, friendlyTime } from "../lib/care-format";
import { spitUpWindow, feedsBeforeSpitUp, spitUpCall, spitUpFeedId, spitUpSizes, spitUpTypes, linkedToFeed } from "../lib/spit-up";
import { doctorLine } from "../lib/doctor-line";
import { spitUpDistinction, spitUpIntake } from "../lib/medical-wording";
import type { BabyRecord, RecordData } from "../lib/models";
import { spitUpRoute } from "../lib/trackers";
import { SpitUpLine } from "./doctor-line";
import { Button, Card, Chips, Choice, Copy, Grouped, Notice, Row, useShowOnPage } from "./ui";

type Entry = Pick<BabyRecord, "id" | "child_id" | "occurred_at" | "data">;
type BabyContext = Pick<ReturnType<typeof useBaby>, "records" | "state" | "online" | "unreachable">;

export type SpitUpHistory = ReturnType<typeof useTodayCare>;
export type SpitUpRead = SpitUpHistory["finishRead"];

export function SpitUpFeedHistory({ entry, children }: { entry: Entry; children: (care: SpitUpHistory) => ReactNode }) {
  const window = spitUpWindow(entry.occurred_at, 7 * 24);
  const care = useTodayCare({ kinds: ["feeding"], child: entry.child_id, skip: !entry.child_id || !window, ...window, pages: 3, limit: 300, poll: false });
  return children(care);
}

export function SpitUpHistoryError({ care, retry, offline }: { care: Pick<SpitUpHistory, "error" | "loading" | "refresh">; retry: string; offline: boolean }) {
  if (!care.error || offline) return null;
  return <View style={{ gap: 8 }}>
    <Notice error>{care.error}</Notice>
    <Button secondary title={retry} busy={care.loading} onPress={() => void care.refresh({ keepError: true })} />
  </View>;
}

export function SpitUpFields({ entry, existing, autoFeed, change, feeds, baby, when, missing = 0 }: {
  /** The date and time, after what every entry needs. */
  when: ReactNode;
  /** How many times Save found no amount: each brings the choices into view. */
  missing?: number; entry: Entry; existing?: boolean; autoFeed: RefObject<string | null>; change: (data: RecordData) => void; feeds: BabyRecord[]; baby: BabyContext;
}) {
  const [choosing, choose] = useState(false);
  const zone = baby.state.bootstrap?.profile.timezone;
  const direct = baby.records.find(row => row.id === entry.data.feed_id);
  const options = feedsBeforeSpitUp(direct && !feeds.some(row => row.id === direct.id) ? [...feeds, direct] : feeds, entry);
  const id = spitUpFeedId(entry, options, existing);
  useLayoutEffect(() => { autoFeed.current = id; }, [autoFeed, id]);
  const feed = options.find(row => row.id === id);
  const label = (row: BabyRecord) => `${careSummary("feeding", row.data, row.occurred_at)} · ${friendlyTime(row.occurred_at, undefined, zone)}`;
  const amount = useRef<View>(null), show = useShowOnPage();
  useEffect(() => { if (missing) show(amount.current); }, [missing]);
  return <>
    {/* First, since nothing saves without it: on a small phone it was under Save. */}
    <View ref={amount} collapsable={false} style={{ gap: 8 }}>
      <Copy kind="label">How much did it look like?</Copy>
      <Chips label="How much did it look like?" value={entry.data.size ?? ""} options={[...spitUpSizes]} onChange={size => change({ size: size as RecordData["size"] })} />
    </View>
    <Chips label="What happened?" value={entry.data.type ?? "spit_up"} options={[...spitUpTypes]} onChange={type => change({ type: type as RecordData["type"] })} />
    <Copy kind="small" tone="muted">{spitUpDistinction} (AAP)</Copy>
    {when}
    <Grouped>
      <Row title="After which feed?" detail={feed ? label(feed) : id ? "Linked feed" : "None"}
        numericDetail detailLines={1} expanded={choosing} onPress={() => choose(!choosing)} />
      {choosing && <>
        <View style={{ paddingHorizontal: 16 }}>
          <Choice radio label="None" selected={!id} onPress={() => { change({ feed_id: null }); choose(false); }} />
        </View>
        {options.map(row => <View key={row.id} style={{ paddingHorizontal: 16 }}>
          <Choice radio label={label(row)} selected={id === row.id} onPress={() => { change({ feed_id: row.id }); choose(false); }} />
        </View>)}
      </>}
    </Grouped>
    <Copy kind="small" tone="muted">{spitUpIntake}</Copy>
    <Choice label="Green or yellow" selected={!!entry.data.bile} onPress={() => change({ bile: !entry.data.bile })} />
    <Choice label="Blood" selected={!!entry.data.blood} onPress={() => change({ blood: !entry.data.blood })} />
  </>;
}

export function SpitUpGuidance({ entry, read, said }: {
  entry: Entry; read?: RefObject<SpitUpRead | null>; said?: boolean;
}) {
  // Backdated events can complete a 24-hour cluster with entries before or after the time being logged.
  const window = spitUpWindow(entry.occurred_at, 24, 24);
  const care = useTodayCare({ kinds: ["spit_up"], child: entry.child_id, skip: !entry.child_id || !window || (!read && entry.data.type !== "vomit"), ...window, pages: 2, limit: 200, poll: false });
  useLayoutEffect(() => {
    if (!read) return;
    read.current = care.finishRead;
    return () => { read.current = null; };
  }, [read, care.finishRead]);
  const [show, setShow] = useState(false);
  const call = spitUpCall(entry, care.all);
  // Said at the top of the entry's own page (`EntryDoctorLine`), from the same rows.
  if (said) return null;
  return <>
    {!call && <Button variant="ghost" title={show ? "Hide when to call" : "When to call"} onPress={() => setShow(!show)} />}
    {(call || show) && <Card tone="soft"><SpitUpLine whole line={call} childId={call ? entry.child_id : undefined} /></Card>}
  </>;
}

export function SpitUpRecordDetail({ record, baby }: { record: BabyRecord; baby: BabyContext }) {
  const id = record.data.feed_id;
  const feed = id && baby.records.find(row => row.id === id);
  return <>
    {!!id && record.child_id && (!feed || linkedToFeed(record, feed, baby.state.bootstrap?.personal_space_id)) && <Grouped>
      <Row title="Linked feed" detail={feed ? friendlyTime(feed.occurred_at, undefined, baby.state.bootstrap?.profile.timezone) : undefined}
        onPress={() => router.push({ pathname: "/record/[id]", params: { id } })} />
    </Grouped>}
    <SpitUpGuidance entry={record} said={!!doctorLine(record, baby.state.bootstrap, baby.records)} />
  </>;
}

export function FeedSpitUps({ feed, baby }: { feed: BabyRecord; baby: BabyContext }) {
  const child = baby.state.bootstrap?.children.find(row => row.id === feed.child_id);
  return child?.birth_date ? <FeedSpitUpList feed={feed} childId={child.id} baby={baby} /> : null;
}

function FeedSpitUpList({ feed, childId, baby }: { feed: BabyRecord; childId: string; baby: BabyContext }) {
  const personalSpace = baby.state.bootstrap?.personal_space_id;
  const matches = (row: BabyRecord) => linkedToFeed(row, feed, personalSpace);
  const care = useTodayCare({ kinds: ["spit_up"], child: childId, occurred_from: feed.occurred_at, accepts: matches, pages: 50 });
  const rows = care.all.filter(matches);
  return <>
    <Grouped>
      <Row title="Spit up after this" icon="water-outline" onPress={() => router.push(spitUpRoute(childId, undefined, feed.id))} />
      {rows.map(row => <Row key={row.id}
        title={`${row.data.type === "vomit" ? "Vomited" : "Spit up"} ${row.data.size === "most" ? "most of the feed" : row.data.size === "half" ? "about half" : "a little"}`}
        detail={friendlyTime(row.occurred_at, undefined, baby.state.bootstrap?.profile.timezone)}
        onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id } })} />)}
    </Grouped>
    <SpitUpHistoryError care={care} retry="Try loading spit-ups again" offline={baby.online === false || baby.unreachable} />
  </>;
}
