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
/** Height of the timer pill docked above the tab bar. */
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

let recipeWithoutPhoto: object | null = null;
const getRecipeWithoutPhoto = () => recipeWithoutPhoto !== null;

/** Record that the recipe on screen has no photo at its top; false when it leaves. */
export function reportRecipeWithoutPhoto(owner: object, bare: boolean) {
  if (!bare && recipeWithoutPhoto !== owner) return;
  recipeWithoutPhoto = bare ? owner : null;
  listeners.forEach((listener) => listener());
}

export function useRecipeWithoutPhoto(): boolean {
  return useSyncExternalStore(subscribe, getRecipeWithoutPhoto, getRecipeWithoutPhoto);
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

export type CookTimerPlacement = 'hidden' | 'dock' | 'top' | 'bottom';

/**
 * Where the cook timer pill shows: above the tab bar, or at the bottom of any other screen, so it never covers a title.
 * A recipe opens on its photo and keeps its own buttons at the bottom, so there the pill goes under the header. Without
 * a photo the title is right there, so it goes above those buttons instead.
 */
export function cookTimerPlacement({ running, segments, withoutPhoto = false }: {
  running: boolean;
  segments: readonly string[];
  /** From `useRecipeWithoutPhoto`. */
  withoutPhoto?: boolean;
}): CookTimerPlacement {
  if (!running) return 'hidden';
  if (isTabRoute(segments)) return 'dock';
  return segments[0] === 'recipe' && !withoutPhoto ? 'top' : 'bottom';
}
