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
  kind: "log" | "feed_action" | "session_action";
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
  reloadWidgets(): void;
  configureSession(token: string, apiBaseURL: string, snapshot: string, owner: string, installation: string): void;
  publishSnapshot(snapshot: string, owner: string, installation: string): boolean;
  sessionState(): CareSessionState;
  pendingTaps(): PendingCareTap[];
  flushPending(): Promise<CareFlushResult>;
  purgeSpace(spaceId: string, keepGeneration: number | null): number;
  discardTaps(ids: string[]): number;
  clearSession(): void;
}>("HafaBabyCare");
export const nativeCareAvailable = !!bridge;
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
export function pendingCareTaps(): PendingCareTap[] {
  try { return bridge?.pendingTaps() ?? []; } catch { return []; }
}
/** Sends what the extension queued, each tap once across the app and the extension. */
export async function flushCareTaps(): Promise<CareFlushResult | null> {
  return bridge ? bridge.flushPending() : null;
}
/** A space this phone lost, or its old generations: their taps, and the token and snapshot if they were for it. */
export function purgeCareSpace(spaceId: string, keepGeneration?: number): number {
  return bridge?.purgeSpace(spaceId, keepGeneration ?? null) ?? 0;
}
/** Taps she chose to discard in Sync & recovery, or ones for a baby that's gone. */
export function discardCareTaps(ids: string[]): number {
  return bridge?.discardTaps(ids) ?? 0;
}
/** Sign-out: the token, the snapshot and every queued tap. */
export function clearCareSession(): void {
  bridge?.clearSession();
}
