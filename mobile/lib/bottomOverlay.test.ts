import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/contexts/CookTimerRunning', () => ({ useCookTimerRunning: () => false }));

import {
  DOCKED_TIMER_HEIGHT,
  OVERLAY_GAP,
  cookTimerPlacement,
  cookTimerStrip,
  isTabRoute,
  overlayBottom,
  reportScreenDock,
  reportTabScreenBottomInset,
  scrollEndPadding,
  useScreenDockHeight,
  useTabScreenBottomInset,
} from './bottomOverlay';

describe('bottom overlay placement', () => {
  it('treats only the tab group as showing the native tab bar', () => {
    expect(isTabRoute(['(tabs)', 'recipes'])).toBe(true);
    expect(isTabRoute(['recipe', '[id]'])).toBe(false);
    expect(isTabRoute([])).toBe(false);
  });

  it('clears a bar the tab screen pins above the tab bar', () => {
    const base = { inTabs: true, tabInset: 83, windowInset: 34, clearance: 16 };
    expect(overlayBottom({ ...base, dock: 66 })).toBe(overlayBottom(base) + 66);
    // The next screen's own clearance already covers a low bar.
    expect(overlayBottom({ ...base, inTabs: false, clearance: 80, dock: 66 })).toBe(overlayBottom({ ...base, inTabs: false, clearance: 80 }));
  });

  it('floats above the reported tab bar inside tabs', () => {
    // 56pt Håfa bar + 34pt home indicator.
    expect(overlayBottom({ inTabs: true, tabInset: 90, windowInset: 34, clearance: 80 })).toBe(90 + OVERLAY_GAP);
    // A docked timer pill stacks under the toast.
    expect(overlayBottom({ inTabs: true, tabInset: 83, windowInset: 34, clearance: 80, stacked: 52 })).toBe(83 + OVERLAY_GAP + 52);
  });

  it('keeps the screen clearance outside tabs and before any tab inset is known', () => {
    expect(overlayBottom({ inTabs: false, tabInset: 83, windowInset: 34, clearance: 80 })).toBe(114);
    expect(overlayBottom({ inTabs: true, tabInset: 0, windowInset: 34, clearance: 80 })).toBe(114);
  });

  it("floats above a screen's own pinned bar, and forgets it when that screen leaves", async () => {
    expect(overlayBottom({ inTabs: false, tabInset: 83, windowInset: 34, clearance: 80, dock: 158 })).toBe(158 + OVERLAY_GAP);
    expect(overlayBottom({ inTabs: false, tabInset: 83, windowInset: 34, clearance: 80, dock: 20 })).toBe(114);
    let seen = -1, tab = -1;
    const Probe = () => { seen = useScreenDockHeight('window'); tab = useScreenDockHeight(); return null; };
    const root = createRoot(), first = {}, second = {};
    try {
      await act(async () => root.render(React.createElement(Probe)));
      await act(async () => reportScreenDock(first, 158, 'window'));
      expect(seen).toBe(158);
      // A tab coming back doesn't lift its own things by it.
      expect(tab).toBe(0);
      await act(async () => { reportScreenDock(second, 94, 'window'); reportScreenDock(first, 0); });
      expect(seen).toBe(94);
      await act(async () => reportScreenDock(second, 0));
      expect(seen).toBe(0);
    } finally { await act(async () => root.unmount()); }
  });

  it('puts the cook timer in a strip of its own, never over the page', () => {
    expect(cookTimerPlacement({ running: false, segments: ['(tabs)'] })).toBe('hidden');
    expect(cookTimerPlacement({ running: true, segments: ['(tabs)', 'grocery'] })).toBe('dock');
    for (const screen of ['pantry', 'settings', 'recipe', 'collection']) expect(cookTimerPlacement({ running: true, segments: [screen] })).toBe('bottom');
    // Flush on the tab bar, on a recipe's own buttons, or past the home indicator.
    expect(cookTimerStrip({ inTabs: true, tabInset: 90, windowInset: 34, dock: 0 })).toEqual({ bottom: 90, paddingBottom: 6 });
    expect(cookTimerStrip({ inTabs: false, tabInset: 90, windowInset: 34, dock: 94 })).toEqual({ bottom: 94, paddingBottom: 6 });
    expect(cookTimerStrip({ inTabs: false, tabInset: 90, windowInset: 34, dock: 0 })).toEqual({ bottom: 0, paddingBottom: 40 });
  });

  it('pads tab lists only for their own spacing and a docked timer', () => {
    expect(scrollEndPadding(32)).toBe(32);
    expect(scrollEndPadding(32, true)).toBe(32 + DOCKED_TIMER_HEIGHT + OVERLAY_GAP);
  });

  it('ignores empty insets from tab screens that are not on screen', async () => {
    let seen = -1, tab = -1;
    function Probe() { seen = useTabScreenBottomInset(); return null; }
    const root = createRoot();
    try {
      reportTabScreenBottomInset(83);
      reportTabScreenBottomInset(0);
      await act(async () => root.render(React.createElement(Probe)));
      expect(seen).toBe(83);
    } finally { await act(async () => root.unmount()); }
  });
});
