import { useEffect, useRef } from "react";
import { Alert, AppState, Platform } from "react-native";
import * as Crypto from "expo-crypto";
import { useShareIntentContext } from "expo-share-intent";
import { useBaby } from "@/lib/context";
import { preserveFile, removeLocal } from "@/lib/files";
import { addMutation } from "@/lib/outbox";
import { lockedStorage, type LocalFile, type Mutation, type Profile } from "@/lib/models";
import { stockShareScope } from "../lib/stock-share-scope";
import { captureBelongs, captureDestination, captureGeneration, captureStale, shareDestination, shareOwner } from "../lib/share-scope";
import { holdsSpace } from "../lib/family-access";
import { noFamilyAccessMessage, notSentMessage } from "../lib/outbox";
import { familySpaces, generationOf } from "../lib/spaces";
import { ApiError } from "../lib/api";
import { useShareSession } from "@/lib/use-share-session";
import { claimSettled, onSharesChanged, sharesChanged, type ClaimOutcome } from "../lib/share-session-state";
import { acknowledgeShare, blockShare, returnClaim, nativeSharingAvailable, pendingShare } from "@/modules/hafa-baby-share/src";

import { sharedSourceTitle } from "../lib/source-title";
export { sharedSourceTitle } from "../lib/source-title";

/** Ordinary captures go straight into the encrypted durable outbox. Native
 * originals remain until the exact capture, including every file, is committed. */
export function ShareCapture() {
  useShareSession();
  const b = useBaby(), stock = useShareIntentContext();
  const account = useRef(b);
  account.current = b;
  useEffect(() => {
    let alive = true, running = false, again = false;
    const drain = async () => {
      if (running) { again = true; return; }
      running = true;
      again = false;
      let retry = false, claimed: string | undefined;
      const acknowledge = (token: string) => {
        const accepted = acknowledgeShare(token);
        if (!accepted) retry = true;
        return accepted;
      };
      const settle = (outcome: ClaimOutcome) => { if (claimed) claimSettled(claimed, outcome); claimed = undefined; };
      try {
        while (alive) {
          const baby = account.current, bootstrap = baby.state.bootstrap;
          if (!baby.ready || !baby.owner || !bootstrap || bootstrap.active === false || !baby.current()) return;
          const owner = baby.owner, generation = bootstrap.generation;
          const current = () => alive && baby.current() && account.current.owner === owner &&
            account.current.state.bootstrap?.generation === generation;
          const native = Platform.OS === "ios" && nativeSharingAvailable ? await pendingShare() : null;
          if (!current()) return;
          if (Platform.OS === "ios" && nativeSharingAvailable && !native) return;
          claimed = native?.claimed ? native.token : undefined;
          if (native?.blocked && shareOwner(native.scope) === owner) {
            settle("blocked");
            sharesChanged();
            continue;
          }
          if (native && captureStale(native.scope, owner, bootstrap)) {
            if (native.claimed) {
              if (!(await returnClaim(native.token, owner))) { retry = true; return; }
              settle("failed");
              sharesChanged();
              Alert.alert("Your share is still on this phone", "Your personal space changed while adding it. Check your waiting shares and what you saved. Shares can be added within 30 days.");
              continue;
            }
            if (!acknowledge(native.token)) return;
            settle("gone");
            continue;
          }
          // Any capture of this account's, whatever its destination was then. Its tag says where it goes now.
          if (native && !captureBelongs(native.scope, owner, bootstrap)) return;
          if (!native && !stock.hasShareIntent) return;
          if (!native && !stockShareScope.allow(stock.shareIntent, owner, generation)) return;
          if (native?.status && !native.claimed) {
            // Persist progress discovery before retiring the native receipt.
            if (native.import_id || native.status === "deferred") {
              await baby.commit(state => {
                if (!current() || state.bootstrap?.generation !== generation) throw Error("Account changed");
                const place = captureDestination(native.scope, state.bootstrap);
                const jobGeneration = captureGeneration(native.scope) ?? generationOf(state.bootstrap, place.space_id) ?? generation;
                if (place.left_space && !holdsSpace(state.bootstrap, place.left_space, jobGeneration)) return state;
                const job = { id: native.import_id || native.capture_id, record_id: native.record_id,
                  status: native.status === "deferred" ? "deferred" : "queued",
                  ...(place.space_id ? { space_id: place.space_id, generation: jobGeneration } : {}) };
                return state.imports.some(existing => existing.id === job.id) ? state
                  : { ...state, imports: [job, ...state.imports] };
              });
            }
            if (!acknowledge(native.token)) return;
            void baby.refresh();
            void baby.sync();
            continue;
          }
          const shared = native ?? stock.shareIntent;
          const text = shared.text || undefined;
          const url = native ? native.url : stock.shareIntent.webUrl || stock.shareIntent.meta?.url ||
            text?.match(/https?:\/\/[^\s]+/)?.[0];
          const id = native?.record_id ?? Crypto.randomUUID();
          const saveId = `share-save:${id}`;
          if (baby.state.outbox.some(m => m.id === saveId) || baby.state.records.some(r => r.id === id)) {
            if (native) { if (!acknowledge(native.token)) return; settle("saved"); continue; }
            stock.resetShareIntent(); return;
          }
          const copied: LocalFile[] = [];
          let committed = false, copiesRetained = false;
          try {
            // Refuse the whole handoff if any attachment cannot be preserved.
            // No supported subset may silently acknowledge discarded originals.
            for (const file of shared.files ?? []) {
              copied.push(await preserveFile(owner, { uri: file.path,
                name: file.fileName ?? undefined, mimeType: file.mimeType }));
              if (!current()) return;
            }
            if (!url && !text?.trim() && !copied.length) {
              // Nothing in it to keep, and left here it would hold up every share behind it.
              if (native && acknowledge(native.token)) { settle("gone"); continue; }
              return;
            }
            const occurred_at = native?.occurred_at ?? new Date().toISOString();
            const profile = bootstrap.profile as Profile & { auto_process_shares?: boolean };
            const save: Mutation = { id: saveId, generation, type: "save", files: copied,
              ...(native?.collection_id ? { file_into: native.collection_id } : {}),
              record: { id, kind: "source", title: sharedSourceTitle(text),
                body: "", child_id: null, occurred_at,
                data: { url, source_text: text, status: "saved", topics: [] } } };
            const automatic: Mutation & { automatic: true } = { id, generation, type: "import",
              record_id: id, files: [], automatic: true, automatic_epoch: native?.automatic_epoch ?? profile.auto_process_epoch ?? 0 };
            let leftFamily = false;
            await baby.commit(state => {
              if (!current() || state.bootstrap?.generation !== generation) throw Error("Account changed");
              // Retries after an interrupted acknowledgement reuse prior durable
              // file copies and creation bytes rather than replacing the save.
              if (state.outbox.some(m => m.id === save.id) || state.records.some(r => r.id === id)) return state;
              // Read here, from this write's own state: bootstrap can list the family after this drain began, and a capture made before it must not go there.
              // A share from the stock sheet goes where her new entries start (#989): Just me keeps it hers, marked so
              // Create family and moves leave it there.
              const stockTo = native ? undefined : shareDestination(state.bootstrap),
                place = native ? captureDestination(native.scope, state.bootstrap) : stockTo ? { space_id: stockTo } : {},
                justMe = !!stockTo && stockTo === state.bootstrap?.personal_space_id && familySpaces(state.bootstrap)[0]?.role === "parent";
              const captureGen = native ? captureGeneration(native.scope) : undefined;
              if (place.left_space && !holdsSpace(state.bootstrap, place.left_space, captureGen)) {
                leftFamily = true;
                return state;
              }
              copiesRetained = true;
              // Held for a family she's still in without a parent's access. Only she moves it.
              const held = place.left_space && (familySpaces(state.bootstrap).some((space) => space.id === place.left_space) ? noFamilyAccessMessage : notSentMessage);
              let next = addMutation(state, { ...save, ...(justMe ? { record: { ...save.record, data: { ...save.record.data, just_me: true } } } : {}), ...place, ...(held ? { error: held } : {}) });
              if (place.left_space) return next;
              // A share added from the waiting card was never covered by permission for AI, whatever's on now.
              if (!native?.claimed && profile.ai_consent && profile.auto_process_shares &&
                (automatic.automatic_epoch ?? 0) === (profile.auto_process_epoch ?? 0)) next = addMutation(next, automatic);
              return next;
            });
            const after = baby.latest ? baby.latest() : account.current.state;
            const persisted = after.outbox.some(m => m.id === save.id) || after.records.some(r => r.id === id);
            if (leftFamily || !persisted) {
              let acknowledged = false;
              if (native?.claimed) await returnClaim(native.token, owner).catch(() => undefined);
              else if (native) acknowledged = acknowledge(native.token);
              settle("failed");
              if (alive) Alert.alert("Share not saved",
                leftFamily ? "You’re no longer in this family, so this share wasn’t saved."
                  : "This share couldn’t be saved because your family access changed.");
              if (native && !native.claimed && acknowledged) continue;
              return;
            }
            committed = true;
            // In the outbox, durably: only now is it true to say it's been added.
            settle("saved");
            if (!current()) return;
            void baby.sync();
            if (native) { if (!acknowledge(native.token)) return; }
            else { stock.resetShareIntent(); return; }
          } catch (failure) {
            // Trying again can never work for these, and every share behind this one would wait. Today's card says what happened.
            const code = (failure as { code?: string }).code;
            if (!native || !current() || (code !== "file_too_large" && code !== "unsupported_file" && code !== "unclean_video")) throw failure;
            if (!(await blockShare(native.token, code))) throw failure;
            settle("blocked");
            sharesChanged();
            continue;
          } finally {
            // On failure the native namespace still owns the originals. Existing
            // outbox saves own prior copies when replaying an interrupted ack.
            if (!committed || !copiesRetained) await Promise.allSettled(copied.map(file => removeLocal(owner, file.uri)));
          }
        }
      } catch (failure) {
        // The first bootstrap ending a lease mid-write isn't a failure to tell her about: it goes again as soon as this one's done.
        if (failure instanceof ApiError && failure.local) { retry = true; return; }
        // The phone locked, or she left while a video was being prepared: it goes again by itself when she's back.
        const code = (failure as { code?: string }).code;
        if ((AppState.currentState !== "active" || again) && (lockedStorage(failure) || code === "ERR_VIDEO_INTERRUPTED")) {
          // A look asked for before she left would only meet the same lock: coming back starts one.
          if (AppState.currentState !== "active") again = false;
          return;
        }
        settle("failed");
        if (alive) Alert.alert("Your share is still on this phone", code === "ERR_VIDEO_DISK_FULL"
          ? "Your phone is almost out of space. Free up some room, then open the app again."
          : "Håfa Baby couldn’t finish saving it. Open the app again to try again.");
      } finally {
        running = false;
        if ((retry || again) && alive) setTimeout(() => void drain(), retry ? 500 : 0);
      }
    };
    void drain();
    const app = AppState.addEventListener("change", state => { if (state === "active") void drain(); });
    const stop = onSharesChanged(() => void drain());
    return () => { alive = false; app.remove(); stop(); };
  }, [b.ready, b.owner, b.state.bootstrap?.generation, stock.hasShareIntent, b.state.bootstrap?.active]);
  return null;
}
