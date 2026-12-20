import { useEffect, useMemo, useState } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord, DeviceState } from "./models";
import { ownUploads } from "./family-access";
import { readAccessKey, removedFrom } from "./changes";
import { bottleHeld, galleryItems, galleryKinds, galleryReadRevisions, mergeRows, takesUnassigned } from "./gallery";
import { spaceOf } from "./spaces";
import { allPages } from "./use-events";
import { useDeleted } from "./use-care-summary";

/**
 * What a read depended on: this baby, and each space's role and access version, including ones a /changes pass has seen.
 * When any of it moves (a parent takes a moment back from caregivers, #988), the rows read before stop counting in that
 * very render, so no tile mounts for an id that's no longer hers to open.
 */
const readKey = (state: Pick<DeviceState, "bootstrap" | "changes">, childId?: string) =>
  JSON.stringify([childId, readAccessKey(state.bootstrap), Object.entries(state.changes?.access ?? {}).sort()]);

type State = Pick<DeviceState, "bootstrap" | "changes" | "removed" | "records">;
/** What /changes had said was removed when a read started: only a removal after it can make one of its rows stale. */
const removedAt = (state: Pick<DeviceState, "removed">) => new Set(state.removed ?? []);

/**
 * A read's rows, less any the API has since said left their space (a partner moving a shared entry to Just me says so
 * without a new access version). A row removed before the read started and read again is back, so it stays.
 */
export function stillThere(rows: readonly BabyRecord[], seen: ReadonlySet<string>, state: State) {
  const personal = state.bootstrap?.personal_space_id;
  return rows.filter((row) => {
    const space = spaceOf(row, personal);
    return !removedFrom(state, space, row.id) || !!space && seen.has(`${space}:${row.id}`);
  });
}

/**
 * This phone's own copies that can be trusted for what she may see: none from a space whose access moved past what the
 * last /changes pass applied, or that's being sent again, since a copy from before could still list a photo taken back.
 */
export function settledRecords(state: State) {
  const personal = state.bootstrap?.personal_space_id, resync = new Set(state.changes?.resync ?? []),
    behind = new Set((state.bootstrap?.spaces ?? []).filter((space) => resync.has(space.id)
      || (state.changes?.access?.[space.id] ?? space.access_version) < space.access_version).map((space) => space.id));
  return behind.size ? state.records.filter((row) => !behind.has(spaceOf(row, personal) ?? "")) : state.records;
}

/**
 * One baby's photos and papers (#990), as Photos & papers and Today's strip show them. The list is read from the API, which
 * leaves out what this account can't open, and every id is checked again in `galleryItems` before a tile asks for it.
 * The rows stay in memory, so nothing new is kept on the phone. Every screen reads it the same way, so Photos & papers, the
 * Today chooser and the strip always list the same photos (`takesUnassigned`).
 */
export function useGallery(childId?: string, verifyCover = false) {
  const b = useBaby(), deleted = useDeleted(), bootstrap = b.state.bootstrap, unassigned = takesUnassigned(bootstrap), key = readKey(b.state, childId),
    [found, setFound] = useState<{ key: string; rows: BabyRecord[]; seen: ReadonlySet<string>; revisions: ReturnType<typeof galleryReadRevisions>; coverIds: ReadonlySet<string> }>(),
    [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0),
    state = { ...b.state, records: b.records },
    rows = useMemo(() => found?.key === key ? stillThere(found.rows, found.seen, state) : undefined, [found, key, b.state.removed, bootstrap]);
  // Refresh older gallery results after a detail edit, including saves without a /changes pass.
  // Newly created entries are independent of that read and can still land immediately.
  const stale = useMemo(() => {
    const read = new Map(rows?.map((row) => [row.id, row.revision]));
    if (!rows || !childId) return "";
    return b.state.records.filter((row) => galleryKinds.includes(row.kind) && row.data.attachment_ids?.length
      && (row.child_id === childId || (unassigned && !row.child_id))
      && !(row.revision === 1 && b.state.todayPending?.some((choice) => choice.record === row.id))
      && row.revision > (read.get(row.id) ?? found?.revisions.get(row.id)?.revision ?? -1))
      .map((row) => `${row.id}:${row.revision}`).join(",");
  }, [rows, found, childId, unassigned, b.state.records, b.state.todayPending]);
  useEffect(() => { if (stale) setAttempt((n) => n + 1); }, [stale]);
  useEffect(() => {
    if (!childId) return;
    let active = true;
    const lease = b.api.lease(), seen = removedAt(b.latest ? b.latest() : b.state);
    const revisions = galleryReadRevisions(settledRecords(b.state), childId, unassigned);
    const coverIds = new Set<string>();
    setFailed(false);
    void allPages((page) => {
      const read = b.api.records({ files: true, child_id: childId, ...(unassigned ? { include_general: true } : {}),
        ...(verifyCover ? { cover: true } : {}), kinds: galleryKinds, ...page });
      if (!verifyCover) return read;
      return read.then((answer) => {
        for (const id of answer.cover_attachment_ids ?? []) coverIds.add(id);
        return answer;
      });
    }).then((rows) => {
      b.api.assertLease(lease);
      // A read that lands after what she may see moved is dropped, and the one started after the move is kept.
      if (active && b.current() && readKey(b.latest ? b.latest() : b.state, childId) === key) setFound({ key, rows, seen, revisions, coverIds });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [key, unassigned, verifyCover, b.api, b.owner, bootstrap?.generation, b.changeTick, attempt]);
  // With no signal, what's on this phone shows. When `rows` is present, it is an authoritative `files=true` result so
  // equal-revision synced cached copies never overwrite stripped attachments while pending edits still show.
  const items = useMemo(() => {
    const pending = new Set<string>(), uploads = new Map<string, Set<string>>();
    for (const change of b.state.outbox) {
      if (change.left_space || (change.type === "save" && change.gone)) continue;
      if (change.type === "save") {
        pending.add(change.record.id);
        const files = uploads.get(change.record.id) ?? new Set<string>();
        for (const file of change.files ?? []) files.add(file.uploaded_id ?? b.state.fileUploads?.[file.id] ?? file.id);
        uploads.set(change.record.id, files);
      }
      else if (change.type === "event_split") { pending.add(change.series.id); pending.add(change.event.id); }
    }
    // A freshly created Today moment can finish while the chooser is still open.
    for (const choice of b.state.todayPending ?? []) {
      const saved = b.state.records.find((row) => row.id === choice.record);
      if (saved?.revision === 1 && !pending.has(saved.id) && !found?.revisions.has(saved.id)) {
        uploads.set(saved.id, new Set(saved.data.attachment_ids ?? []));
      }
    }
    return galleryItems(
      mergeRows(rows ?? [], settledRecords(state), deleted, {
        readRevisions: rows ? found?.revisions : undefined,
        pending, uploads,
        cached: b.state.records,
      }),
      bootstrap,
      childId ?? "",
      ownUploads(b.state, rows),
      unassigned,
    );
  }, [rows, found, b.records, b.state, deleted, bootstrap, childId, unassigned]);
  const coverItems = useMemo(() => {
    if (!verifyCover) return items;
    if (!rows || !found?.coverIds.size) return [];
    // A bottle on any child can gain a photo locally while the server read is in flight.
    const onLocalFeed = bottleHeld(settledRecords(state));
    return items.filter((item) => found.coverIds.has(item.id) && !onLocalFeed.has(item.id));
  }, [verifyCover, items, rows, found, b.records, bootstrap, b.state.changes]);
  return { rows, failed, items, coverItems, retry: () => setAttempt((n) => n + 1) };
}
