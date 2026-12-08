import { useEffect, useMemo, useState } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord, DeviceState } from "./models";
import { ownUploads } from "./family-access";
import { readAccessKey } from "./changes";
import { galleryItems, galleryKinds, mergeRows } from "./gallery";
import { allPages } from "./use-events";
import { useDeleted } from "./use-care-summary";

/**
 * What a read depended on: this baby, and each space's role and access version, including ones a /changes pass has seen.
 * When any of it moves (a parent takes a moment back from caregivers, #988), the rows read before stop counting in that
 * very render, so no tile mounts for an id that's no longer hers to open.
 */
const readKey = (state: Pick<DeviceState, "bootstrap" | "changes">, childId?: string) =>
  JSON.stringify([childId, readAccessKey(state.bootstrap), Object.entries(state.changes?.access ?? {}).sort()]);

/**
 * One baby's photos and papers (#990), as Photos & papers and Today's strip show them. The list is read from the API, which
 * leaves out what this account can't open, and every id is checked again in `galleryItems` before a tile asks for it.
 * The rows stay in memory, so nothing new is kept on the phone. With `unassigned`, entries on no baby count too.
 */
export function useGallery(childId?: string, unassigned = false) {
  const b = useBaby(), deleted = useDeleted(), bootstrap = b.state.bootstrap, key = readKey(b.state, childId),
    [found, setFound] = useState<{ key: string; rows: BabyRecord[] }>(), [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0),
    rows = found?.key === key ? found.rows : undefined;
  useEffect(() => {
    if (!childId) return;
    let active = true;
    const lease = b.api.lease();
    setFailed(false);
    void allPages((page) => b.api.records({ files: true, ...(unassigned ? {} : { child_id: childId }), kinds: galleryKinds, ...page })).then((rows) => {
      b.api.assertLease(lease);
      // A read that lands after what she may see moved is dropped, and the one started after the move is kept.
      if (active && b.current() && readKey(b.latest ? b.latest() : b.state, childId) === key) setFound({ key, rows });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [key, unassigned, b.api, b.owner, bootstrap?.generation, b.changeTick, attempt]);
  // With no signal, what's on this phone shows.
  const items = useMemo(() => galleryItems(mergeRows(rows ?? [], b.records, deleted), bootstrap, childId ?? "", ownUploads(b.state, rows), unassigned),
    [rows, b.records, b.state, deleted, bootstrap, childId, unassigned]);
  return { rows, failed, items, retry: () => setAttempt((n) => n + 1) };
}
