/**
 * Placement for app-wide overlays (toasts, the cook timer) near the tab bar.
 *
 * The Håfa tab bar reports its height (bar + home indicator) here; overlays
 * mounted at the root use it while a tab screen is showing.
 */
import { useSyncExternalStore } from 'react';
import { useCookTimerRunning } from '@/contexts/CookTimerRunning';

/** Space between a floating overlay and the chrome below it. */
export const OVERLAY_GAP = 12;
/** Height of the timer's button in its strip; the strip adds `OVERLAY_GAP` around it. */
export const DOCKED_TIMER_HEIGHT = 44;

let tabScreenBottomInset = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getInset = () => tabScreenBottomInset;

/** Record the tab bar's height including the home indicator. */
export function reportTabScreenBottomInset(bottom: number) {
  if (!(bottom > 0) || bottom === tabScreenBottomInset) return;
  tabScreenBottomInset = bottom;
  listeners.forEach((listener) => listener());
}

export function useTabScreenBottomInset(): number {
  return useSyncExternalStore(subscribe, getInset, getInset);
}

type DockPlace = 'tab' | 'window';
let screenDock: { owner: object; height: number; place: DockPlace } | null = null;
const getTabDock = () => (screenDock?.place === 'tab' ? screenDock.height : 0);
const getWindowDock = () => (screenDock?.place === 'window' ? screenDock.height : 0);

/**
 * Record what the focused screen keeps at its bottom (a pinned bar, its own Ask pill) so floating things sit above it;
 * 0 when it leaves. A tab measures from the tab bar ("tab"), any other screen from the window bottom ("window").
 */
export function reportScreenDock(owner: object, height: number, place: DockPlace = 'tab') {
  // A screen that is leaving never clears what the next one reported.
  if (!(height > 0) && screenDock && screenDock.owner !== owner) return;
  screenDock = height > 0 ? { owner, height, place } : null;
  listeners.forEach((listener) => listener());
}

/** Only what was measured from the same place counts, so nothing jumps while one screen gives way to the other. */
export function useScreenDockHeight(place: DockPlace = 'tab'): number {
  const get = place === 'tab' ? getTabDock : getWindowDock;
  return useSyncExternalStore(subscribe, get, get);
}

/** The tab bar is on screen whenever the root route is the tab group. */
export function isTabRoute(segments: readonly string[]): boolean {
  return segments[0] === '(tabs)';
}

/**
 * Distance from the window bottom for a floating overlay. Inside tabs it sits
 * just above the measured tab bar; elsewhere it keeps the screen's own clearance
 * (for example cook mode's step controls).
 */
export function overlayBottom({ inTabs, tabInset, windowInset, clearance, stacked = 0, dock = 0 }: {
  inTabs: boolean;
  tabInset: number;
  windowInset: number;
  clearance: number;
  stacked?: number;
  /** From `useScreenDockHeight`. */
  dock?: number;
}): number {
  if (inTabs && tabInset > 0) return tabInset + dock + OVERLAY_GAP + stacked;
  return Math.max(windowInset + clearance, dock && dock + OVERLAY_GAP) + stacked;
}

/** Height of the floating Ask Håfa pill (kept here so lists can clear it without importing UI). */
export const ASK_PILL_HEIGHT = 48;

/**
 * Bottom padding for a tab screen's scroll content. Tab screens end at the top of
 * the opaque tab bar, so only the screen's own spacing, a docked cook timer pill
 * and the floating Ask pill need room for the last row to scroll clear.
 */
export function scrollEndPadding(base: number, timerDocked = false, askPill = false): number {
  return base
    + (timerDocked ? DOCKED_TIMER_HEIGHT + OVERLAY_GAP : 0)
    + (askPill ? ASK_PILL_HEIGHT + OVERLAY_GAP : 0);
}

/** `scrollEndPadding` for a tab screen, with room for a running timer and, where shown, the Ask pill. */
export function useTabScrollEndPadding(base: number, { askPill = false }: { askPill?: boolean } = {}): number {
  return scrollEndPadding(base, useCookTimerRunning(), askPill);
}

/** Room a screen outside the tabs leaves after its last row for the cook timer pill at the bottom of the window. */
export function useTimerPillRoom(): number {
  return useCookTimerRunning() ? DOCKED_TIMER_HEIGHT + OVERLAY_GAP : 0;
}

export type CookTimerPlacement = 'hidden' | 'dock' | 'bottom';

/** Where the cook timer shows: in its own strip above the tab bar, or above whatever any other screen keeps at its bottom. */
export function cookTimerPlacement({ running, segments }: { running: boolean; segments: readonly string[] }): CookTimerPlacement {
  if (!running) return 'hidden';
  return isTabRoute(segments) ? 'dock' : 'bottom';
}

/** The strip sits flush on the bar below it; with no bar it runs to the window's edge, past the home indicator. */
export function cookTimerStrip({ inTabs, tabInset, windowInset, dock }: {
  inTabs: boolean; tabInset: number; windowInset: number; dock: number;
}): { bottom: number; paddingBottom: number } {
  const below = (inTabs ? tabInset : 0) + dock;
  // One point over the bar, whose own height is rounded: no line of the page shows between them.
  return { bottom: Math.max(below - 1, 0), paddingBottom: OVERLAY_GAP / 2 + (below > 0 ? 0 : windowInset) };
}
