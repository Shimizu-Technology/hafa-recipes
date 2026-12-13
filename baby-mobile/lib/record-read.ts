import { currentListRows, readAccessKey, readStillFits } from "./changes";
import type { BabyRecord, DeviceState } from "./models";
import { replaceRecord } from "./outbox";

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
    const row = await b.api.record(id);
    if (!active()) return true;
    let outcome = "retry" as "shown" | "hidden" | "retry";
    await b.commit((s) => {
      if (!active()) { outcome = "shown"; return s; }
      if (s.bootstrap?.generation !== generation || !readStillFits(s, start.bootstrap ?? {}, access, start.changes?.access)) return s;
      const [kept] = currentListRows(s, [row], arrivalVersion);
      if (!kept) {
        // Only a later feed answer says whether a removed arrival is back.
        if (arrivalVersion === s.laborArrivalVersion) outcome = "hidden";
        return s;
      }
      outcome = "shown";
      return { ...s, records: replaceRecord(s.records, kept) };
    }, lease);
    if (outcome !== "retry") return outcome === "shown";
  }
  throw new Error("This entry changed while opening. Try again.");
}
