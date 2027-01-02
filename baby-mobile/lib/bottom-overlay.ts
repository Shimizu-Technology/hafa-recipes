/**
 * Placement for app-wide overlays (toasts) near the tab bar.
 *
 * The JS tab bar reports its measured height (bar + home indicator) here; overlays
 * mounted at the root use it while a tab screen is showing.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";

/** Space between a floating overlay and the chrome below it. */
export const OVERLAY_GAP = 12;

let tabBarHeight = 0;
/** Docked footers (the Ask composer, selection bars) on focused screens, by owner. */
const dockedFooters = new Map<object, number>();
let dockedFooterHeight = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const notify = () => listeners.forEach((listener) => listener());
const getInset = () => tabBarHeight;

/** Record the tab bar's height from the window bottom (bar + home indicator). */
export function reportTabBarHeight(height: number) {
  if (!(height > 0) || height === tabBarHeight) return;
  tabBarHeight = height;
  notify();
}

export function useTabBarHeight(): number {
  return useSyncExternalStore(subscribe, getInset, getInset);
}

/**
 * Record a focused screen's docked footer height, measured up from the bottom of that screen,
 * so toasts clear it. Pass 0 (or unmount) when it hides, blurs, or rides the keyboard.
 */
export function reportDockedFooter(owner: object, height: number) {
  if (height > 0) dockedFooters.set(owner, height);
  else dockedFooters.delete(owner);
  const next = Math.max(0, ...dockedFooters.values());
  if (next === dockedFooterHeight) return;
  dockedFooterHeight = next;
  notify();
}

/** Height of the tallest docked footer on a focused screen, or 0. */
export const getDockedFooterHeight = () => dockedFooterHeight;

export function useDockedFooterHeight(): number {
  return useSyncExternalStore(subscribe, getDockedFooterHeight, getDockedFooterHeight);
}

/** Focused screens whose toasts sit at the bottom edge, by owner. */
const lowOverlays = new Set<object>();
let lowOverlay = false;

/**
 * Record whether a focused screen wants toasts at the bottom edge rather than above it, because what it shows above the
 * fold matters more than its last rows (the contraction timer's numbers). Pass false (or unmount) when it blurs.
 */
export function reportLowOverlay(owner: object, low: boolean) {
  if (low) lowOverlays.add(owner);
  else lowOverlays.delete(owner);
  const next = lowOverlays.size > 0;
  if (next === lowOverlay) return;
  lowOverlay = next;
  notify();
}

const getLowOverlay = () => lowOverlay;

export function useLowOverlay(): boolean {
  return useSyncExternalStore(subscribe, getLowOverlay, getLowOverlay);
}

/** Sheets over the page, by owner. A toast is drawn on the page, so under one nobody can see it. */
const sheets = new Set<object>();

/** Whether a sheet covers where toasts are drawn. Read as a toast is asked for, which can be in the tap that closes it. */
export const isUnderSheet = () => sheets.size > 0;

export function useUnderSheet(): boolean {
  return useSyncExternalStore(subscribe, isUnderSheet, isUnderSheet);
}

/** For a sheet's own screen: while it's up, and until the keyboard and then the sheet have gone, what its save says waits (`useClosingToast`). */
export function useCoversToasts() {
  const owner = useRef({}).current;
  useEffect(() => {
    sheets.add(owner);
    notify();
    return () => { sheets.delete(owner); notify(); };
  }, []);
}

/** The tab bar is on screen whenever the root route is the tab group. */
export function isTabRoute(segments: readonly string[]): boolean {
  return segments[0] === "(tabs)";
}

/**
 * Distance from the window bottom: just above the tab bar in tabs, else the screen's own
 * clearance, and always above a docked footer such as the Ask composer. Tab screens end at
 * the top of the bar, so their footer stacks on it; elsewhere it is measured from the window.
 */
export function overlayBottom({ inTabs, tabInset, windowInset, clearance, footer = 0 }: {
  inTabs: boolean; tabInset: number; windowInset: number; clearance: number; footer?: number;
}): number {
  if (inTabs && tabInset > 0) return tabInset + Math.max(0, footer) + OVERLAY_GAP;
  const base = windowInset + clearance;
  return footer > 0 ? Math.max(base, footer + OVERLAY_GAP) : base;
}
