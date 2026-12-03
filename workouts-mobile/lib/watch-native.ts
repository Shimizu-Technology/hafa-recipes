import { Platform } from "react-native";
import type { EventSubscription } from "expo-modules-core";
export interface WatchBridge {
  reservePlans?(owner: string, generation: number): Promise<{ epoch: number; sequence: number }>;
  setPlans(json: string, owner: string, generation: number, epoch: number, sequence: number):
    Promise<{ cached: boolean; transportAccepted: boolean }>;
  clearPlans(): Promise<void>;
  purgeResults(owner: string, account?: string): Promise<void>;
  pendingResults(): Promise<string[]>;
  markImported(id: string): Promise<void>;
  beginClassSave(): Promise<string | null>;
  endClassSave(id: string): Promise<void>;
  addListener(event: "onClassSaveExpired", listener: (event: { id: string }) => void): EventSubscription;
  addListener(event: "onResults", listener: () => void): EventSubscription;
}
export async function nativeWatchBridge(): Promise<WatchBridge | null> {
  if (Platform.OS !== "ios") return null;
  try {
    const { requireOptionalNativeModule } = await import("expo-modules-core");
    return requireOptionalNativeModule<WatchBridge>("HafaWatch");
  } catch { return null; }
}

/** Sign-out keeps unimported results for the same application account's return. */
let plansEpoch = 0, suspended = false;
export const watchPlansEpoch = () => plansEpoch;
export const watchSyncSuspended = () => suspended;
/** Stays suspended until resumed, so a data refresh during a pending sign-out cannot republish plans. */
export async function clearWatchPlans() { plansEpoch++; suspended = true; await (await nativeWatchBridge())?.clearPlans(); }

// Cleanup invalidates in-flight passes. A failed sign-out, a finished local erase or a newly mounted account resumes.
let resyncToken = 0;
const resyncListeners = new Set<() => void>();
export const watchResyncToken = () => resyncToken;
export function subscribeWatchResync(listener: () => void) {
  resyncListeners.add(listener);
  return () => { resyncListeners.delete(listener); };
}
export function resumeWatchSync() { suspended = false; resyncToken++; resyncListeners.forEach(listener => listener()); }
