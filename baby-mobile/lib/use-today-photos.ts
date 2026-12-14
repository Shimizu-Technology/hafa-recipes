import { useEffect } from "react";
import { router } from "expo-router";
import { useBaby } from "@/lib/context";
import { ApiError, type ProfileChange } from "./api";
import type { Child, DeviceState, Profile, TodayPhoto } from "./models";
import { canChangeToday, chosenFor, chosenPhotos, laborPhoto, todayRefusal, notShared, onlyParent, pendingShares, pendingGroups, pendingStatus, roomOnToday, sharedToday, todayFull, todayLimit, waitingFor, withLanded, type PendingToday } from "./today-photos";
import { isLaborRecordId, laborAttachmentIds } from "./labor-media";
import { pendingRecords } from "./outbox";
import { mergeChildToday, todayIds, withToday } from "./child-today";

type Baby = ReturnType<typeof useBaby>;

function visibleChoices(state: DeviceState, choices: TodayPhoto[]) {
  const hidden = laborAttachmentIds(pendingRecords(state), state.outbox);
  return choices.filter(({ id }) => !hidden.has(id));
}

/** Each account's writes of her list, one after another, so two never race and the later one builds on the earlier's answer. */
const queues = new WeakMap<object, Promise<unknown>>();
function serial<T>(b: Baby, run: () => Promise<T>) {
  const next = (queues.get(b.api) ?? Promise.resolve()).catch(() => undefined).then(run);
  queues.set(b.api, next);
  return next;
}
/** Each baby whose choices differ between `from` and `to`, with its ids in `to`'s order: none left is an empty list. */
export function changedBabies(from: readonly TodayPhoto[], to: readonly TodayPhoto[]) {
  const ids = (list: readonly TodayPhoto[], child: string) => list.filter((one) => one.child === child).map((one) => one.id);
  const changed: Record<string, string[]> = {};
  for (const child of new Set([...from, ...to].map((one) => one.child))) {
    if (JSON.stringify(ids(from, child)) !== JSON.stringify(ids(to, child))) changed[child] = ids(to, child);
  }
  return changed;
}
/** What a save's answer puts on this phone: her profile, from an API before shared Today, or the babies it changed. */
type Saved = { profile: Profile } | { children: Child[]; confirmed: Map<string, Set<string>>; removed: Map<string, Set<string>>; partial?: boolean; valid: (s: DeviceState, child: Child) => boolean };

function todayGrant(state: DeviceState, child: Child) {
  const boot = state.bootstrap, space = boot?.spaces?.find(one => one.id === child.space_id);
  if (!boot || !sharedToday(boot) || !canChangeToday(boot, child) || child.today_photos === undefined) return null;
  return JSON.stringify([boot.personal_space_id, boot.generation, child.space_id, child.generation,
    space?.generation, space?.access_version, space?.membership_key]);
}
const todayError = (e: unknown) => !(e instanceof ApiError && e.status === 422) ? e
  : new ApiError(todayRefusal(e.message), 422);
/**
 * Saves only the babies she changed. With Today shared, each one's photos added and taken off, which the API applies to
 * the list as it is now, so the other parent's change made meanwhile stays. Before that, each changed baby's list goes
 * into her profile (#1021), so her other phone's save for a different baby isn't sent back over. Null when nothing
 * changed, and nothing is sent. If what she adds no longer fits, the API keeps none of it (422) and she's told Today is
 * full, or that a Just me photo can't go on it: a failed save, so whatever was waiting to go on Today still waits.
 */
export const todayChangeSize = 100;
async function saveChanged(b: Baby, from: readonly TodayPhoto[], to: readonly TodayPhoto[], state: DeviceState, refresh?: string, includePending = false): Promise<Saved | null> {
  const changed = changedBabies(from, to), generation = state.bootstrap!.generation;
  if (refresh && sharedToday(state.bootstrap)) changed[refresh] = from.filter(one => one.child === refresh).map(one => one.id);
  if (!Object.keys(changed).length) return null;
  if (!sharedToday(state.bootstrap)) {
    const change: ProfileChange & { today_photos_by_child: Record<string, string[]> } = { today_photos_by_child: changed };
    try {
      return { profile: await b.api.profile(change, generation) };
    } catch (e) {
      throw todayError(e);
    }
  }
  const children: Child[] = [], batch = todayChangeSize, lease = b.api.lease();
  const confirmed = new Map<string, Set<string>>(), removed = new Map<string, Set<string>>();
  const grants = new Map(state.bootstrap!.children.map(one => [one.id, todayGrant(state, one)]));
  const valid = (s: DeviceState, child: Child) => {
    if (b.current?.() === false) return false;
    try { b.api.assertLease(lease); } catch { return false; }
    const known = s.bootstrap?.children.find(one => one.id === child.id);
    return !!known && !!grants.get(child.id) && grants.get(child.id) === todayGrant(s, known) &&
      known.space_id === child.space_id && known.generation === child.generation;
  };
  try {
    for (const [childId, ids] of Object.entries(changed)) {
      const child = state.bootstrap!.children.find((one) => one.id === childId), had = from.filter((one) => one.child === childId).map((one) => one.id),
        old = new Set(had), desired = new Set(ids),
        add = ids.filter((id) => !old.has(id)), remove = had.filter((id) => !desired.has(id));
      if (!child || (!refresh && !add.length && !remove.length)) continue;
      try {
        // Each run of new choices follows the previous kept photo. Send a
        // leading run tail first. Anchored runs can follow the preceding chunk.
        const slot = children.length, runs: { after?: string; before?: string; resume?: string; add: string[] }[] = [];
        // Only the landed photos of the paused part own its insertion point.
        // A manual addition to the same child still prepends normally.
        const automatic = new Set<string>();
        const anchors = new Map<string, string>();
        const tails = new Map<string, string[]>();
        const preferBefore = new Set<string>();
        if (child.today_more !== undefined && state.todayPending?.some(part => part.child === childId && (part.before || part.batch))) {
          for (const { one, now } of pendingGroups(state).ready) {
            if (one.child !== childId || now === "drop" || !("landed" in now)) continue;
            if (includePending && one.batch) for (const id of now.landed) automatic.add(id);
            if (!one.before || !old.has(one.before)) continue;
            for (const id of now.landed) {
              anchors.set(id, one.before);
              if (!one.after || !old.has(one.after)) preferBefore.add(id);
              if (one.batch && old.has(id) && desired.has(id) && id !== one.before) {
                const tail = tails.get(one.before) ?? [];
                if (tail.length < batch) tail.push(id);
                tails.set(one.before, tail);
              }
            }
          }
        }
        let after: string | undefined;
        for (const id of ids) {
          if (old.has(id)) {
            // A co-parent may remove the preceding photo before our request arrives.
            const previous = runs[runs.length - 1];
            if (previous && !previous.before) previous.before = id;
            after = id;
            continue;
          }
          const resume = anchors.get(id);
          const last = runs[runs.length - 1];
          if (!last || last.after !== after || last.resume !== resume) runs.push({ after, resume, add: [] });
          runs[runs.length - 1].add.push(id);
        }
        const requests: { add: string[]; remove: string[]; after?: string; before?: string; before_fallback?: string[] }[] = [];
        for (const run of runs) {
          const resumedBefore = run.resume && run.resume === run.before;
          if ((run.after || resumedBefore) && child.today_more !== undefined) {
            const fallback = run.before && tails.get(run.before);
            for (let i = 0; i < run.add.length; i += batch)
              requests.push({ add: run.add.slice(i, i + batch), remove: [], after: i ? run.add[i - 1] : resumedBefore && preferBefore.has(run.add[0]) ? undefined : run.after,
                before: run.before, ...(fallback ? { before_fallback: fallback } : {}) });
            continue;
          }
          for (let i = Math.ceil(run.add.length / batch) - 1; i >= 0; i--) {
            // Keep the chunks together if another parent prepends between replies.
            const before = child.today_more !== undefined && run.add[(i + 1) * batch];
            const rest = before ? run.add.slice((i + 1) * batch + 1, (i + 2) * batch) : [];
            requests.push({ add: run.add.slice(i * batch, (i + 1) * batch), remove: [],
              ...(before ? { before } : {}), ...(rest.length ? { before_fallback: rest } : {}) });
          }
        }
        for (let i = 0; i < remove.length; i += batch) {
          const request = requests[i / batch] ??= { add: [], remove: [] };
          request.remove = remove.slice(i, i + batch);
        }
        // Older servers treat even an empty change as a write. Reading
        // through bootstrap preserves temporarily trashed choices on restore.
        if (refresh) {
          if (!valid(b.latest(), child)) throw new ApiError("Access changed. Open Today again.", 403, true);
          const boot = await b.api.readBootstrap(), current = boot.children.find(one => one.id === childId);
          if (!current || !valid(b.latest(), current) || todayGrant({ ...state, bootstrap: boot }, current) !== grants.get(childId))
            throw new ApiError("Access changed. Open Today again.", 403, true);
          // A rollback hides everything after the first 12. Absence there
          // cannot confirm a removal, even if the retry would send no write.
          if (!Array.isArray(current.today_more))
            throw new ApiError("Today’s photos can’t be changed on this server version. Try again later.", 409, true);
          children[slot] = current;
          continue;
        }
        // Keep every acknowledgment even if a later reply for this child
        // no longer contains a photo removed by the other parent.
        const accepted = new Set<string>();
        confirmed.set(childId, accepted);
        const takenOff = new Set<string>();
        removed.set(childId, takenOff);
        for (const request of requests) {
          if (!valid(b.latest(), child)) throw new ApiError("Access changed. Open Today again.", 403, true);
          // Older servers may support only the first anchor, or neither hint.
          const once = request.add.filter(id => automatic.has(id));
          const payload = once.length ? { ...request, automatic: once } : request;
          const { before_fallback, ...single } = payload;
          const { before, ...plain } = single;
          const variants = [...(before_fallback ? [payload] : []), ...(before ? [single] : []), plain];
          for (const variant of variants) {
            try {
              children[slot] = await b.api.todayPhotos(child, variant, generation);
              break;
            } catch (error) {
              if (variant === plain || !(error instanceof ApiError) || error.status !== 422 || error.local) throw error;
              if (!valid(b.latest(), child)) throw new ApiError("Access changed. Open Today again.", 403, true);
            }
          }
          if (!valid(b.latest(), children[slot])) throw new ApiError("Access changed. Open Today again.", 403, true);
          for (const id of todayIds(children[slot])) accepted.add(id);
          for (const id of request.remove) takenOff.add(id);
        }
      } catch (e) {
        // Which baby was turned away, so a 403 (she isn't its parent now) lets that baby's waiting photos go.
        // A server refusal can precede the local role or membership update.
        if (e instanceof ApiError && [401, 403, 404, 409, 410].includes(e.status)) {
          // A membership refusal invalidates this space, not a successful
          // write in an independent space. Session loss invalidates both.
          for (let i = children.length - 1; i >= 0; i--) {
            if (e.status === 401 || children[i].space_id === child.space_id || !valid(b.latest(), children[i])) children.splice(i, 1);
          }
          unkept.delete(b.api);
        }
        throw Object.assign(todayError(e) as Error, { child: childId });
      }
    }
  } catch (e) {
    // The babies already saved are kept: sending them again would change nothing more.
    if (children.length) Object.assign(e as Error, { saved: { children, valid, confirmed, removed, partial: true } });
    throw e;
  }
  return { children, valid, confirmed, removed };
}
/** The babies' shared lists from a save's answer, over what this phone has unless it already has a newer one. */
export function withTodayOf(s: DeviceState, saved: readonly Child[]): DeviceState {
  if (!s.bootstrap || !saved.length) return s;
  return { ...s, bootstrap: { ...s.bootstrap, children: s.bootstrap.children.map((known) => {
    const one = saved.find((child) => child.id === known.id);
    return one ? withToday(known, mergeChildToday(known, one, sharedToday(s.bootstrap))) : known;
  }) } };
}
function install(s: DeviceState, saved: Saved): DeviceState {
  if ("profile" in saved) return { ...s, bootstrap: { ...s.bootstrap!, profile: saved.profile } };
  const children = saved.children.filter(one => saved.valid(s, one));
  const next = withTodayOf(s, children);
  if (!s.todayPending?.length) return next;
  // A manual save can acknowledge a photo from a deferred batch, too.
  // Persist acknowledgments with every reply. A later sync can bring
  // a co-parent's removal before the rest of this entry is retried.
  const lists = new Map(children.map(child => [child.id, saved.confirmed.get(child.id)]));
  return { ...next, todayPending: s.todayPending.map(one => {
    const list = lists.get(one.child);
    if (!list) return one;
    const status = pendingStatus(s, one);
    if (status === "drop" || !("landed" in status)) return one;
    const confirmed = status.landed.filter(id => list.has(id));
    return confirmed.length ? { ...one, confirmed: [...new Set([...(one.confirmed ?? []), ...confirmed])] } : one;
  }) };
}

// Remember the last visible photo when only part of a pick could upload.
function finishPending(s: DeviceState, reply: Saved | null, decided: (one: PendingToday, state: DeviceState) => boolean) {
  const anchors = new Map<string, string>();
  // A newer sync may already have removed the just-saved part. Use the
  // reply for placement only, while keeping the newer choices on screen.
  const placement = reply && "children" in reply && s.bootstrap ? { ...s, bootstrap: { ...s.bootstrap,
    children: s.bootstrap.children.map(child => reply.children.find(row => row.id === child.id) ?? child),
  } } : s;
  // A later part can finish first. Remember its first photo on earlier
  // pending parts, even if the preceding photo is removed by another parent.
  const earlier = new Map<string, PendingToday[]>();
  const todayPending = (s.todayPending ?? []).flatMap(one => {
    const key = JSON.stringify([one.child, one.batch]);
    if (!decided(one, s)) {
      const after = anchors.get(key);
      const waiting = after ? { ...one, after } : { ...one };
      if (after) {
        // Keep both sides of the insertion point. If the last photo of
        // the pick disappears, resume before the unrelated photos after it.
        const order = chosenFor(placement.bootstrap, one.child);
        const following = order[order.indexOf(after) + 1];
        if (following) waiting.before = following;
      }
      if (one.batch) {
        const parts = earlier.get(key) ?? [];
        parts.push(waiting);
        earlier.set(key, parts);
      }
      return [waiting];
    }
    if (one.batch && pendingShares(s, one)) {
      const now = pendingStatus(placement, one);
      const chosen = new Set(chosenFor(placement.bootstrap, one.child));
      if (now !== "drop" && "landed" in now) {
        const visible = now.landed.filter(id => chosen.has(id));
        if (visible.length) {
          for (const part of earlier.get(key) ?? []) {
            const order = [...chosen];
            if (!part.before || !chosen.has(part.before) || order.indexOf(visible[0]) < order.indexOf(part.before))
              part.before = visible[0];
          }
          earlier.delete(key);
          anchors.set(key, visible[visible.length - 1]);
        }
      }
    }
    return [];
  });
  return { ...s, todayPending };
}

function positionResumed(state: DeviceState, list: TodayPhoto[]) {
  if (!state.todayPending?.some(one => one.after || one.before || one.batch)) return list;
  const groups = new Map<string, { child: string; after?: string; before?: string; ids: Set<string> }>();
  for (const { one, now } of pendingGroups(state).ready) {
    if ((!one.after && !one.before) || now === "drop" || !("landed" in now)) continue;
    const key = JSON.stringify([one.child, one.after, one.before]);
    const group = groups.get(key) ?? { child: one.child, after: one.after, before: one.before, ids: new Set<string>() };
    for (const id of now.landed) group.ids.add(id);
    groups.set(key, group);
  }
  for (const { child, after, before, ids } of groups.values()) {
    // A previous request may have committed only a prefix of this pick.
    // Keep every confirmed photo in place and insert each missing run beside it.
    const chosen = new Set(chosenFor(state.bootstrap, child));
    const move = (photo: TodayPhoto) => photo.child === child && ids.has(photo.id) && !chosen.has(photo.id);
    const rest = list.filter(photo => !move(photo));
    const additions = new Map(list.filter(move).map(photo => [photo.id, photo]));
    let preceding = after;
    const run: TodayPhoto[] = [];
    function insert(following?: string) {
      if (!run.length) return;
      const index = rest.findIndex(photo => photo.child === child && photo.id === preceding);
      const next = rest.findIndex(photo => photo.child === child && photo.id === following);
      const slot = index >= 0 ? index + 1 : next >= 0 ? next : preceding ? rest.length : 0;
      rest.splice(slot, 0, ...run);
      run.length = 0;
    }
    for (const id of ids) {
      const addition = additions.get(id);
      if (addition) run.push(addition);
      else if (chosen.has(id)) {
        insert(id);
        preceding = id;
      }
    }
    insert(before);
    list = rest;
  }
  return list;
}

/** The API saved her change but this phone couldn't keep it: Today has changed, and this phone catches up. */
export class SavedNotKept extends Error {
  constructor() { super("Today changed, but this phone couldn’t save that yet. It catches up the next time Håfa opens."); }
}
/** Per account: what the API answered to a save this phone couldn't keep, and the profile it was to replace. */
type HeldSave = { saved: Saved; over: Profile; pending?: Map<PendingToday, PendingToday | undefined> };
const unkept = new WeakMap<object, HeldSave>();
/** Keeps a save's answer on this phone. If the API took the save but this phone can't keep it, that's held for `reconcile`. */
async function keep(b: Baby, result: Saved | null, over: Profile, change: (s: DeviceState) => DeviceState) {
  let accessChanged = false, before = b.latest();
  try {
    await b.commit((s) => {
      before = s;
      // Access can change while another vault write is ahead of this one.
      // Never settle a pending choice using a reply we can no longer install.
      if (result && "children" in result && result.children.some(child => !result.valid(s, child))) {
        // Install independent replies, but leave the interrupted selection
        // pending and report the change only after the write commits.
        accessChanged = true;
        return install(s, { ...result, partial: true });
      }
      return change(result ? install(s, result) : s);
    });
  } catch (e) {
    if (!result || (e instanceof ApiError && e.local)) throw e;
    // Retain just the pending decisions made against this reply. Recomputing
    // after a refresh loses the position of a photo removed in the meantime.
    const pending = new Map<PendingToday, PendingToday | undefined>();
    if ("children" in result && !result.partial && !accessChanged && before.todayPending?.length) {
      const next = change(install(before, result));
      const byRecord = new Map(next.todayPending?.map(one => [one.record, one]));
      for (const one of before.todayPending) {
        const replacement = byRecord.get(one.record);
        if (replacement !== one) pending.set(one, replacement);
      }
    }
    unkept.set(b.api, { saved: result, over, pending });
    // The server acknowledged the requests even if the vault write failed.
    throw Object.assign(new SavedNotKept(), { saved: result });
  }
  if (accessChanged) throw new ApiError("Access changed. Open Today again.", 403, true);
}
/**
 * Before her list is read for a write: a save the API took but this phone couldn't keep is kept now, unless a read since
 * has already brought her profile in, so a stale list is never sent back. If it still can't be kept, nothing is sent.
 */
async function reconcile(b: Baby) {
  const held = unkept.get(b.api);
  if (!held) return;
  await b.commit((s) => unkeptOver(s, held));
  unkept.delete(b.api);
}
/**
 * `s` with a save the API took but this phone couldn't keep. Her profile only over the very profile the save was to
 * replace, not one that reads the same: a read since installs a new one, even when her other phone has put back what this
 * save took off. A shared list carries its own order, so it's kept unless this phone has a newer one.
 */
function unkeptOver(s: DeviceState, held: HeldSave): DeviceState {
  if ("children" in held.saved) {
    const saved = held.saved, next = install(s, saved);
    if (!held.pending?.size || !next.todayPending) return next;
    const valid = new Set(saved.children.filter(child => saved.valid(s, child)).map(child => child.id));
    // A new request for the same record must not inherit an old decision.
    return { ...next, todayPending: next.todayPending.flatMap((one, index) => {
      const original = s.todayPending![index];
      return valid.has(one.child) && held.pending!.has(original) ? held.pending!.get(original) ?? [] : one;
    }) };
  }
  return s.bootstrap?.profile === held.over ? { ...s, bootstrap: { ...s.bootstrap!, profile: held.saved.profile } } : s;
}

/**
 * Changes Today's photos: each baby's shared list, or before shared Today her own. `change` gets the list this phone holds
 * the moment it's sent, never one a screen read earlier, so a choice that landed meanwhile isn't written over. Every write
 * of Today's photos goes through here.
 */
export function changeTodayPhotos(b: Baby, change: (list: TodayPhoto[], state: DeviceState) => TodayPhoto[] | null, decided?: (one: PendingToday, s: DeviceState) => boolean, refresh?: string) {
  return serial(b, async () => {
    // `change` answers null to write nothing, say because what she asked for no longer fits.
    await reconcile(b);
    let state = b.latest();
    if (refresh && sharedToday(state.bootstrap)) {
      // A missing reply can mean either a committed change or no change.
      // Read the authoritative list before calculating the new selection.
      const before = chosenPhotos(state.bootstrap);
      const read = await saveChanged(b, before, before, state, refresh);
      if (!read || !("children" in read) || !read.children.length) throw new ApiError(onlyParent, 403);
      await keep(b, read, state.bootstrap!.profile, s => s);
      state = b.latest();
    }
    const now = chosenPhotos(state.bootstrap), next = change(visibleChoices(state, now), state);
    if (!next) return false;
    const result = await saved(b, saveChanged(b, now, decided ? positionResumed(state, next) : next, state, undefined, !!decided), state);
    // What this save decided leaves the waiting list with it, so a failed save keeps them waiting.
    await keep(b, result, state.bootstrap!.profile, (s) => decided ? finishPending(s, result, decided) : s);
    return true;
  });
}

/** Manual retries need the same acknowledgments as pending uploads. Only
 * return ids from the selected child while its original access still holds. */
export function confirmedToday(b: Baby, error: unknown, childId: string, direction: "confirmed" | "removed" = "confirmed") {
  const reply = (error as { saved?: Saved } | null)?.saved;
  if (!reply || !("children" in reply)) return [];
  const child = reply.children.find(one => one.id === childId);
  return child && reply.valid(b.latest(), child) ? [...(reply[direction].get(childId) ?? [])] : [];
}

/** A save's answer, and if it failed after some babies were saved, those are kept on this phone before it's thrown. */
async function saved(b: Baby, save: Promise<Saved | null>, state: DeviceState) {
  try {
    return await save;
  } catch (e) {
    const some = (e as { saved?: Saved }).saved;
    if (some) await keep(b, some, state.bootstrap!.profile, (s) => s).catch(() => undefined);
    throw e;
  }
}

/**
 * One baby's photos as Today shows them: those she chose, then those on their way, by id once they've landed. A save the
 * API took but this phone couldn't keep counts, as `reconcile` would keep it, so a photo she took off doesn't come back.
 * `pending` is any she asked for that's on its way or has landed.
 */
export function useTodayPhotos(childId: string) {
  const b = useBaby(), landed: string[] = [], held = unkept.get(b.api);
  const state = held ? unkeptOver(b.state, held) : b.state;
  const { ready, deferred } = pendingGroups(state);
  for (const { one, now } of ready) {
    if (one.child !== childId) continue;
    // One the next settle lets go (kept Just me since, or she's no longer its parent) isn't shown as on its way.
    if (now !== "drop" && "landed" in now && pendingShares(state, one)) landed.push(...now.landed);
  }
  const bootstrap = state.bootstrap,
    hidden = laborAttachmentIds(pendingRecords(state), state.outbox),
    waiting = waitingFor(state, childId).filter((file) => !hidden.has(file.id) && !(file.uploaded_id && hidden.has(file.uploaded_id))),
    heldPending = !!held && ("children" in held.saved
      ? held.saved.children.some((one) => {
        const known = b.state.bootstrap?.children.find((child) => child.id === one.id);
        return one.id === childId && !!known && "children" in held.saved && held.saved.valid(state, one) && mergeChildToday(known, one, sharedToday(state.bootstrap)) !== known;
      })
      : b.state.bootstrap?.profile === held.over);
  // Leave an already shared tail in the server's order. Only the missing
  // part belongs in front until positionResumed places it next to the tail.
  const existing = new Set(chosenFor(bootstrap, childId));
  const ids = [...new Set(landed.filter(id => !existing.has(id))), ...existing].filter(id => !hidden.has(id));
  const chosen = landed.length && ready.some(({ one }) => one.child === childId && (one.after || one.before))
    ? positionResumed(state, ids.map(id => ({ id, child: childId }))).map(photo => photo.id)
    : ids;
  return { deferred, chosen, waiting, pending: waiting.length > 0 || landed.length > 0, unkept: heldPending };
}

/**
 * Puts a saved entry's photos on Today. They may still be uploading, so the entry is kept on this phone and its photos
 * join her choices once its save has gone (`useSettleTodayPhotos`). With Today full she's told, and nothing changes.
 */
export function useShowOnToday() {
  const b = useBaby();
  return async (record: string, child: string) => {
    const state = b.latest();
    if (isLaborRecordId(state, record)) return laborPhoto;
    if (!canChangeToday(state.bootstrap, state.bootstrap?.children.find((one) => one.id === child))) return onlyParent;
    if (!pendingShares(state, { record, child })) return notShared;
    if (!roomOnToday(state, child)) return todayFull;
    await b.commit((s) => ({ ...s, todayPending: [...(s.todayPending ?? []).filter((one) => one.record !== record), { record, child }] }));
  };
}

/** Per account: a settle under way, and whether something changed while it ran, so it runs once more after. */
const settles = new WeakMap<object, { running: boolean; again: boolean }>();
function settle(b: Baby) {
  const mine = settles.get(b.api) ?? { running: false, again: false };
  settles.set(b.api, mine);
  if (mine.running) { mine.again = true; return; }
  mine.running = true;
  void serial(b, async () => {
    // Built on a bootstrap read since the app opened and since it was last offline, so another phone's choices are in it.
    if (!b.bootstrapFresh()) return;
    await reconcile(b);
    const state = b.latest(), done: string[] = [], ready: { child: string; ids: string[] }[] = [];
    // A multi-entry pick is one ordered addition. Earlier parts can land while
    // later ones still upload, and each separate addition would prepend itself.
    const groups = new Map<string, string[]>();
    for (const { one, now } of pendingGroups(state).ready) {
      // One kept Just me since she asked can't go on a shared Today, and the API would turn the rest away with it.
      if (now === "drop") { done.push(one.record); continue; }
      if (!("landed" in now)) continue;
      done.push(one.record);
      if (!pendingShares(state, one)) continue;
      const key = one.batch && JSON.stringify([one.child, one.batch]);
      const ids = key ? groups.get(key) : undefined;
      if (ids) ids.push(...now.landed);
      else {
        const photos = [...now.landed];
        if (key) groups.set(key, photos);
        ready.push({ child: one.child, ids: photos });
      }
    }
    if (!done.length) return;
    const now = chosenPhotos(state.bootstrap);
    let result: Saved | null;
    try {
      result = await saved(b, saveChanged(b, now, positionResumed(state, withLanded(visibleChoices(state, now), ready, sharedToday(state.bootstrap), todayLimit(state.bootstrap))), state, undefined, true), state);
    } catch (e) {
      // Turned away because she isn't that baby's parent (made a caregiver since this phone last read): sending it again
      // never goes through, so that baby's waiting photos are let go. Any other failure keeps them waiting.
      const child = (e as { child?: string }).child;
      if (e instanceof ApiError && e.status === 403 && !e.local && child) {
        await b.commit((s) => ({ ...s, todayPending: (s.todayPending ?? []).filter((one) => !(one.child === child && done.includes(one.record))) }));
      }
      throw e;
    }
    await keep(b, result, state.bootstrap!.profile, (s) => (finishPending(s, result, one => done.includes(one.record))));
  // A failure keeps them waiting: the next sync, refresh or reconnect tries again.
  }).catch(() => undefined).finally(() => {
    mine.running = false;
    if (mine.again) { mine.again = false; settle(b); }
  });
}
/**
 * Once an entry she asked for has saved, its photos go into the list in one write, and it's done. One whose entry
 * has gone, left her family or been refused for good is let go. It waits for a fresh bootstrap, and runs again after
 * each sync, so a failure is retried.
 */
export function useSettleTodayPhotos() {
  const b = useBaby(), state = b.state;
  useEffect(() => {
    // Not while a sync runs: it sets `syncing` before its bootstrap lands, and a settle then would build on the old one.
    if (!b.syncing && state.todayPending?.length && state.bootstrap) settle(b);
  }, [state.todayPending, state.outbox, state.records, state.bootstrap, b.online, b.syncing, b.changeTick, b.api]);
}

/**
 * Add photos: her photo library opens, several at a time, then a line and Save, kept as one moment for this baby. With
 * `today` they go on Today too, so no more are offered than fit. Saving comes back to where she started.
 */
export function useAddPhotos() {
  const b = useBaby();
  return (childId: string, today: boolean, toast: (message: string) => void) => {
    if (today && !roomOnToday(b.latest(), childId)) return toast(todayFull);
    router.push({ pathname: "/edit", params: { kind: "journal", moment: "1", photo: "many", child: childId, ...(today ? { today: "1" } : {}) } });
  };
}
