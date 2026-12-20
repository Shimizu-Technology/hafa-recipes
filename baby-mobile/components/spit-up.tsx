import { useLayoutEffect, useState, type RefObject } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { useTodayCare } from "../lib/today-care";
import { careSummary, friendlyTime } from "../lib/care-format";
import { spitUpWindow, feedsBeforeSpitUp, spitUpCall, spitUpFeedId, spitUpSizes, spitUpTypes, linkedToFeed } from "../lib/spit-up";
import { spitUpCallLine, spitUpCallTitle, spitUpDistinction, spitUpEmergency, spitUpFeedWarning, spitUpIntake, spitUpSource, vomitingSource } from "../lib/medical-wording";
import type { BabyRecord, RecordData } from "@/lib/models";
import { spitUpRoute } from "../lib/trackers";
import { MedicalSource } from "./medical-source";
import { Button, Card, Chips, Choice, Copy, Grouped, Row } from "./ui";

type Entry = Pick<BabyRecord, "id" | "child_id" | "occurred_at" | "data">;

export function SpitUpFields({ entry, existing, autoFeed, change }: {
  entry: Entry; existing?: boolean; autoFeed: RefObject<string | null>; change: (data: RecordData) => void;
}) {
  const [choosing, choose] = useState(false);
  const b = useBaby(), zone = b.state.bootstrap?.profile.timezone;
  const window = spitUpWindow(entry.occurred_at, 7 * 24);
  const care = useTodayCare({ kinds: ["feeding"], child: entry.child_id, skip: !entry.child_id || !window, ...window, pages: 3, limit: 300, poll: false });
  const direct = b.records.find(row => row.id === entry.data.feed_id);
  const options = feedsBeforeSpitUp(direct && !care.all.some(row => row.id === direct.id) ? [...care.all, direct] : care.all, entry);
  const id = spitUpFeedId(entry, options, existing);
  useLayoutEffect(() => { autoFeed.current = id; }, [autoFeed, id]);
  const feed = options.find(row => row.id === id);
  const label = (row: BabyRecord) => `${careSummary("feeding", row.data, row.occurred_at)} · ${friendlyTime(row.occurred_at, undefined, zone)}`;
  return <>
    <Chips label="What happened?" value={entry.data.type ?? "spit_up"} options={[...spitUpTypes]} onChange={type => change({ type: type as RecordData["type"] })} />
    <Copy kind="small" tone="muted">{spitUpDistinction} (AAP)</Copy>
    <Copy kind="label">How much did it look like?</Copy>
    <Chips label="How much did it look like?" value={entry.data.size ?? ""} options={[...spitUpSizes]} onChange={size => change({ size: size as RecordData["size"] })} />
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

export function SpitUpGuidance({ entry, read }: {
  entry: Entry; read?: RefObject<(() => Promise<BabyRecord[]>) | null>;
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
  return <>
    {!call && <Button variant="ghost" title={show ? "Hide when to call" : "When to call"} onPress={() => setShow(!show)} />}
    {(call || show) && <View accessibilityRole={call ? "alert" : undefined}><Card tone="soft">
      <Copy kind="label">{spitUpCallTitle}</Copy>
      <Copy kind="small">{spitUpCallLine}</Copy>
      <Copy kind="small">{spitUpFeedWarning}</Copy>
      <Copy kind="small">{spitUpEmergency}</Copy>
      <MedicalSource source="AAP HealthyChildren · Spit-up" url={spitUpSource} />
      <MedicalSource source="AAP HealthyChildren · Vomiting" url={vomitingSource} />
    </Card></View>}
  </>;
}

export function SpitUpRecordDetail({ record }: { record: BabyRecord }) {
  const b = useBaby(), id = record.data.feed_id;
  const feed = id && b.records.find(row => row.id === id);
  return <>
    {!!id && record.child_id && (!feed || linkedToFeed(record, feed, b.state.bootstrap?.personal_space_id)) && <Grouped>
      <Row title="Linked feed" detail={feed ? friendlyTime(feed.occurred_at, undefined, b.state.bootstrap?.profile.timezone) : undefined}
        onPress={() => router.push({ pathname: "/record/[id]", params: { id } })} />
    </Grouped>}
    <SpitUpGuidance entry={record} />
  </>;
}

export function FeedSpitUps({ feed }: { feed: BabyRecord }) {
  const b = useBaby();
  const child = b.state.bootstrap?.children.find(row => row.id === feed.child_id);
  return child?.birth_date ? <FeedSpitUpList feed={feed} childId={child.id} /> : null;
}

function FeedSpitUpList({ feed, childId }: { feed: BabyRecord; childId: string }) {
  const b = useBaby(), personalSpace = b.state.bootstrap?.personal_space_id;
  const matches = (row: BabyRecord) => linkedToFeed(row, feed, personalSpace);
  const care = useTodayCare({ kinds: ["spit_up"], child: childId, occurred_from: feed.occurred_at, accepts: matches, pages: 50 });
  const rows = care.all.filter(matches);
  return <Grouped>
    <Row title="Spit up after this" icon="water-outline" onPress={() => router.push(spitUpRoute(childId, undefined, feed.id))} />
    {rows.map(row => <Row key={row.id}
      title={`${row.data.type === "vomit" ? "Vomited" : "Spit up"} ${row.data.size === "most" ? "most of the feed" : row.data.size === "half" ? "about half" : "a little"}`}
      detail={friendlyTime(row.occurred_at, undefined, b.state.bootstrap?.profile.timezone)}
      onPress={() => router.push({ pathname: "/record/[id]", params: { id: row.id } })} />)}
  </Grouped>;
}
