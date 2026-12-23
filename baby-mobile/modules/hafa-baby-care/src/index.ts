import { requireOptionalNativeModule } from "expo-modules-core";

/** What the App Group holds for the token, as the native store reports it. */
export interface CareSessionState {
  /** Only when the Keychain token is the one this session was configured with. */
  has_token: boolean;
  requires_reconnect: boolean;
  has_snapshot: boolean;
  space_id?: string;
  child_id?: string;
  generation?: number;
  /** The account and installation the session was configured for. */
  owner?: string;
  installation?: string;
}
/** A widget or Live Activity tap the extension queued and hasn't had confirmed. The JS outbox never sends these. */
export interface PendingCareTap {
  id: string;
  kind: "log" | "feed_action" | "session_action" | "undo";
  record_id?: string;
  body: Record<string, unknown>;
  created_at: string;
  attempts: number;
  last_error?: string;
  space_id: string;
  child_id: string;
  generation: number;
}
export interface CareFlushResult { sent: number; dropped: number; reconnect: boolean; remaining: number }

// iOS only. Android, web and builds made before the widget target get nothing, and every call is a safe no-op.
const bridge = requireOptionalNativeModule<{
  areActivitiesEnabled(): boolean;
  beginLeaveBackgroundTask?(): Promise<string | null>;
  endLeaveBackgroundTask?(id: string): Promise<void>;
  reloadWidgets(): void;
  configureSession(token: string, apiBaseURL: string, snapshot: string, owner: string, installation: string): void;
  publishSnapshot(snapshot: string, owner: string, installation: string): boolean;
  sessionState(): CareSessionState;
  pendingTaps(owner: string): PendingCareTap[];
  flushPending(owner: string): Promise<CareFlushResult>;
  reconcileFeedActivities(desired: string): Promise<boolean>;
  registerFeedCards?(): void;
  feedChanges?(owner: string, wait?: boolean): FeedChange[];
  feedTaps(): { record_id: string; action: string; queued: boolean }[];
  evictForeign(owner: string): { evicted: boolean; token?: string; failed?: boolean };
  purgeSpace(spaceId: string, keepGeneration: number | null, owner: string): number;
  dropSession(owner: string): void;
  discardTaps(ids: string[], owner: string): number;
  clearSession(): string | null;
}>("HafaBabyCare");
export const nativeCareAvailable = !!bridge;
export async function beginLeaveBackgroundTask(): Promise<string | null> {
  try { return await bridge?.beginLeaveBackgroundTask?.() ?? null; } catch { return null; }
}
export async function endLeaveBackgroundTask(id: string | null): Promise<void> {
  try { if (id) await bridge?.endLeaveBackgroundTask?.(id); } catch { /* iOS expires the assertion too. */ }
}
/** Whether this phone lets the app show Live Activities. False wherever the module is missing. */
export function liveActivitiesEnabled(): boolean {
  try { return bridge?.areActivitiesEnabled() ?? false; } catch { return false; }
}
/** Asks WidgetKit to redraw the care widgets. */
export function reloadCareWidgets(): void {
  try { bridge?.reloadWidgets(); } catch { /* A missed redraw catches up on the widget's own timeline. */ }
}
/**
 * The token, where to send, and the first snapshot, written together, for this account on this installation. Another
 * account or installation starts a new session, and the old one's taps never go with this token. Throws if refused.
 */
export function configureCareSession(token: string, apiBaseURL: string, snapshot: object, owner: string, installation: string): void {
  bridge?.configureSession(token, apiBaseURL, JSON.stringify(snapshot), owner, installation);
}
/** False when there's no token for this account, installation, and the snapshot's space, child and generation. */
export function publishCareSnapshot(snapshot: object, owner: string, installation: string): boolean {
  return bridge?.publishSnapshot(JSON.stringify(snapshot), owner, installation) ?? false;
}
export function careSessionState(): CareSessionState | null {
  try { return bridge?.sessionState() ?? null; } catch { return null; }
}
/**
 * This account's queued widget taps. Null when the native queue couldn't be read: that's "couldn't check", never "none".
 * Builds without the native module have no queue, so they get an empty list.
 */
export function pendingCareTaps(owner: string): PendingCareTap[] | null {
  if (!bridge) return [];
  try { return bridge.pendingTaps(owner); } catch { return null; }
}
/**
 * A feed timer this phone started and a born baby's (lib/care-widget.ts `feedActivities`): where it belongs, the
 * running fields its Live Activity shows, and the IDs of the actions the app's rows have.
 */
export interface FeedActivity {
  record_id: string;
  space_id: string;
  child_id: string;
  generation: number;
  side: "left" | "right";
  started_at: string;
  paused?: boolean;
  side_started_at: string;
  left_seconds: number;
  right_seconds: number;
  stale_at: string;
  child_label: string;
  action_ids: string[];
}
/** The running feeds, and every recent feed the app has rows for, so a Lock Screen tap the rows don't have yet stays. */
export interface FeedActivities {
  feeds: FeedActivity[];
  known: string[];
  local?: string[];
  owner?: string;
}
/**
 * Starts, updates or ends this phone's feed Live Activities to match. False when a card it asked for couldn't start
 * (Live Activities off, or the app not in front), so the caller sends the list again next time. True without the module.
 */
export async function reconcileFeedActivities(desired: FeedActivities): Promise<boolean> {
  return bridge ? bridge.reconcileFeedActivities(JSON.stringify(desired)) : true;
}
/**
 * After a confirmed sync: any feed card whose push token the API hasn't taken is tried again natively, at most as often
 * as that card's wait allows. A no-op without the module, or on a build from before it.
 */
export function registerFeedCards(): void {
  try { bridge?.registerFeedCards?.(); } catch { /* Tried again at the next sync. */ }
}
/**
 * A Stop from the widget or Lock Screen for this feed that's queued here or the API took moments ago, which the app's
 * rows may not have yet. The app's Done and Switch check it, so the feed isn't finished twice. False without the module
 * (no widget, so no Stop from it); null when the queue couldn't be read, which isn't the same as no Stop.
 */
export function feedStoppedOutsideApp(recordId: string): boolean | null {
  if (!bridge) return false;
  try { return bridge.feedTaps().some((tap) => tap.record_id === recordId && tap.action === "finish"); } catch { return null; }
}
/** Sends what the extension queued, each tap once across the app and the extension. */
export async function flushCareTaps(owner: string): Promise<CareFlushResult | null> {
  return bridge ? bridge.flushPending(owner) : null;
}
/**
 * Another account's widget session, snapshot, token or taps (a sign-in as someone else without a sign-out) are cleared,
 * so this account never sends or sees them. `evicted` if any was here, and the token taken off the phone, if one was,
 * so the app can revoke it with itself (#936). Every step runs even if one fails: `failed` says one did, and the token
 * still comes back if it's off the phone. Throws only if the store couldn't be opened at all.
 */
export function evictForeignCare(owner: string): { evicted: boolean; token: string | null; failed: boolean } {
  const result = bridge?.evictForeign(owner);
  return { evicted: result?.evicted ?? false, token: result?.token ?? null, failed: result?.failed ?? false };
}
/** A space this account lost, or its old generations: their taps, and the token and snapshot if they were for it. */
export function purgeCareSpace(spaceId: string, keepGeneration: number | undefined, owner: string): number {
  return bridge?.purgeSpace(spaceId, keepGeneration ?? null, owner) ?? 0;
}
/** The widget's baby was removed: its snapshot and token go, and other babies' taps stay queued. */
export function dropCareSession(owner: string): void {
  bridge?.dropSession(owner);
}
/** Taps she chose to discard in Sync & recovery, or ones for a baby that's gone. Throws if the queue can't be written. */
export function discardCareTaps(ids: string[], owner: string): number {
  return bridge?.discardTaps(ids, owner) ?? 0;
}
/**
 * Sign-out: the token, the snapshot and every queued tap. Returns the token it took off the phone, so the app can revoke
 * that exact one (#936), or null when there was none. Throws if the store couldn't be cleared.
 */
export function clearCareSession(): string | null {
  return bridge?.clearSession() ?? null;
}

export interface FeedChange {
  record_id: string; space_id: string; child_id: string; generation: number;
  id: string; at: string; action: "switch" | "pause" | "resume"; side?: "left" | "right";
}
export function feedChanges(owner: string, wait = true): FeedChange[] | null {
  if (!bridge) return [];
  try { return bridge.feedChanges?.(owner, wait) ?? null; } catch { return null; }
}
