import { calendarReadOutdated, currentListRows, readAccessKey, readStillFits } from "./changes";
import type { BabyRecord, DeviceState } from "./models";
import { replaceRecord } from "./outbox";

// The feed need not move during overlapping reads. A commit during a request
// invalidates its snapshot regardless of which request started first.
const listCommits = new WeakMap<BabyRecord, number>();
const detailCommits = new WeakMap<BabyRecord, number>();
const calendars = new WeakMap<object, { list: number; detail: number; through: number; untimed: number }>();
export function startCalendarRead(api: object) {
  const clock = calendars.get(api) ?? { list: 0, detail: 0, through: 0, untimed: 0 };
  calendars.set(api, clock);
  const { list, detail, untimed } = clock;
  return {
    newerList: () => clock.list !== list,
    newerDetail: () => clock.detail !== detail,
    // Both timestamps come from the API clock. A later creation cannot
    // have been deleted in a snapshot that predates it.
    predatesCreation: (created: string) => clock.untimed === untimed && clock.through > 0 && Date.parse(created) > clock.through,
    keepList: (through?: number, seen: readonly BabyRecord[] = []) => {
      clock.list++;
      for (const row of seen) listCommits.set(row, clock.list);
      if (through && Number.isFinite(through)) clock.through = Math.max(clock.through, through);
      else clock.untimed++;
    },
    readDuring: (row: BabyRecord) => (detailCommits.get(row) ?? 0) > detail || (listCommits.get(row) ?? 0) > list,
    keepDetail: (row: BabyRecord) => { detailCommits.set(row, ++clock.detail); },
  };
}

/** Overlapping reads cannot establish absence. A strictly newer revision
 * of the same live Birth event can still advance its cached copy. */
export function newerBirthRevision(row: BabyRecord, prior: BabyRecord | undefined) {
  return prior?.kind === "event" && prior.data.birth_record === true &&
    row.kind === "event" && row.data.birth_record === true && !row.cache_partial &&
    row.id === prior.id && row.space_id === prior.space_id && row.generation === prior.generation && row.revision > prior.revision;
}

export class RecordReadInterrupted extends Error {}

type Reader = {
  api: { record: (id: string) => Promise<BabyRecord>; lease: () => number };
  latest: () => DeviceState;
  commit: (change: (s: DeviceState) => DeviceState, lease?: number) => Promise<void>;
};

/**
 * Reads one entry for a detail screen (#1114). The answer can land after the ordered feed: a feed removal, reset or
 * confirmed delete of a labor arrival, or a change in what she may see. Such an answer is read again once, from the
 * top. A newer copy already here is kept. Resolves `false` when the answer can't be shown: the feed hasn't
 * returned a removed arrival yet. Rejects if it keeps changing, so the screen can offer Try again instead of
 * loading forever.
 */
export async function readRecord(b: Reader, id: string, active: () => boolean = () => true) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const start = b.latest(), lease = b.api.lease(), generation = start.bootstrap?.generation,
      access = readAccessKey(start.bootstrap), arrivalVersion = start.laborArrivalVersion;
    const calendar = startCalendarRead(b.api);
    const row = await b.api.record(id);
    if (!active()) return true;
    let savedBirth: BabyRecord | undefined;
    let outcome = "retry" as "shown" | "hidden" | "retry";
    await b.commit((s) => {
      if (!active()) { outcome = "shown"; return s; }
      if (s.bootstrap?.generation !== generation || !readStillFits(s, start.bootstrap ?? {}, access, start.changes?.access)) return s;
      const birth = row.kind === "event" && row.data.birth_record === true;
      const cached = s.records.find(item => item.id === id);
      const advances = birth && newerBirthRevision(row, cached);
      if (birth && calendar.newerList() && !advances &&
          (cached || row.cache_partial || !calendar.predatesCreation(row.created_at))) {
        // A paged list may miss an event created on a page already read.
        // Remember the disagreement before retrying, even across relaunch.
        if (!cached && row.child_id && !s.birthLookupPending?.includes(row.child_id))
          return { ...s, birthLookupPending: [...(s.birthLookupPending ?? []), row.child_id] };
        return s;
      }
      // An unrelated removal advances the shared counter. Keep this read
      // only if the target itself is unchanged and its removal history is intact.
      const unrelated = start.removed !== s.removed && start.laborRestoreVersion === s.laborRestoreVersion &&
        !calendarReadOutdated(start, s) &&
        start.records.find(item => item.id === id) === cached;
      const [kept] = currentListRows(s, [row], advances || unrelated ? s.laborArrivalVersion : arrivalVersion);
      if (!kept) {
        // Only a later feed answer says whether a removed arrival is back.
        if (arrivalVersion === s.laborArrivalVersion) outcome = "hidden";
        return s;
      }
      if (birth && kept === row) savedBirth = row;
      outcome = "shown";
      return { ...s, records: replaceRecord(s.records, kept) };
    }, lease);
    if (savedBirth) calendar.keepDetail(savedBirth);
    if (outcome !== "retry") return outcome === "shown";
  }
  throw new RecordReadInterrupted("This entry changed while opening. Try again.");
}
