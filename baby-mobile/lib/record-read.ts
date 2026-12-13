import { calendarReadOutdated, currentListRows, readAccessKey, readStillFits } from "./changes";
import type { BabyRecord, DeviceState } from "./models";
import { replaceRecord } from "./outbox";

// The ordered feed need not move between two calendar snapshots. Order successful
// reads by when they started, including a Birth record opened from another screen.
const calendars = new WeakMap<object, { started: number; list: number; detail: number }>();
export function startCalendarRead(api: object) {
  const clock = calendars.get(api) ?? { started: 0, list: 0, detail: 0 };
  calendars.set(api, clock);
  const order = ++clock.started;
  return {
    newerList: () => clock.list > order,
    newerDetail: () => clock.detail > order,
    keepList: () => { clock.list = Math.max(clock.list, order); },
    keepDetail: () => { clock.detail = Math.max(clock.detail, order); },
  };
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
    let savedBirth = false;
    let outcome = "retry" as "shown" | "hidden" | "retry";
    await b.commit((s) => {
      if (!active()) { outcome = "shown"; return s; }
      if (s.bootstrap?.generation !== generation || !readStillFits(s, start.bootstrap ?? {}, access, start.changes?.access)) return s;
      const birth = row.kind === "event" && row.data.birth_record === true;
      if (birth && calendar.newerList()) return s;
      // An unrelated removal advances the shared counter. Keep this read
      // only if the target itself is unchanged and its removal history is intact.
      const unrelated = start.removed !== s.removed && !calendarReadOutdated(start, s) &&
        start.records.find(item => item.id === id) === s.records.find(item => item.id === id);
      const [kept] = currentListRows(s, [row], unrelated ? s.laborArrivalVersion : arrivalVersion);
      if (!kept) {
        // Only a later feed answer says whether a removed arrival is back.
        if (arrivalVersion === s.laborArrivalVersion) outcome = "hidden";
        return s;
      }
      savedBirth = birth;
      outcome = "shown";
      return { ...s, records: replaceRecord(s.records, kept) };
    }, lease);
    if (savedBirth) calendar.keepDetail();
    if (outcome !== "retry") return outcome === "shown";
  }
  throw new RecordReadInterrupted("This entry changed while opening. Try again.");
}
