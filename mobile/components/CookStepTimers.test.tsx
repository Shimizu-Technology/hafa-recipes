import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const screen = vi.hoisted(() => ({ width: 320, fontScale: 1 }));
vi.mock('react-native', () => ({ View: 'View', TouchableOpacity: 'TouchableOpacity', StyleSheet: { create: (styles: unknown) => styles }, useWindowDimensions: () => screen }));
vi.mock('@/components/Icon', () => ({ default: () => null }));
vi.mock('@/components/CookTimerAccessory', () => ({ formatTime: (seconds: number) => `${seconds}s` }));
vi.mock('@/components/Themed', async () => ({ Text: 'Text', PINNED_TEXT_SCALE: 1.6, TextScaleContext: (await import('react')).createContext(1), useColors: () => ({}) }));
import { TextScaleContext } from '@/components/Themed';
import type { CookTimer } from '@/lib/cookModeTimers';
import { CookStepTimers } from './CookStepTimers';

const timer = (total: number, remaining = total) => ({ total, remaining, isPaused: false } as CookTimer);
const flat = (node: any): any[] => [node, ...(node.children ?? []).flatMap(flat)];
const styleOf = (node: any) => Object.assign({}, ...[node.props?.style].flat(4).filter(Boolean));
const nothing = () => undefined;
async function show(times: { seconds: number; display: string }[], ...frames: (CookTimer | undefined)[][]) {
  const root = createRoot(), shown = [];
  for (const timers of frames) {
    await act(async () => root.render(<TextScaleContext.Provider value={1}><CookStepTimers times={times} timers={timers} statusOf={() => 'Clock running · No alert scheduled'}
      onStart={nothing} onOther={nothing} onPause={nothing} onRestart={nothing} onStop={nothing} /></TextScaleContext.Provider>));
    const nodes = flat(root.container).map((node) => ({ type: node.type, props: { ...node.props } }));
    shown.push({ nodes, labels: nodes.map((node) => node.props?.accessibilityLabel).filter(Boolean),
      // What each row and status line keeps for itself, apart from buttons and the clock.
      heights: nodes.filter((node) => styleOf(node).minHeight > 0 && (styleOf(node).justifyContent === 'center' || styleOf(node).fontSize === 15) && node.type !== 'TouchableOpacity').map((node) => Math.round(styleOf(node).minHeight)) });
  }
  await act(async () => root.unmount());
  return shown;
}
beforeEach(() => { screen.width = 320; screen.fontScale = 1; });
const one = [{ seconds: 5400, display: '1½ hours' }], two = [{ seconds: 300, display: '5–10 min' }, { seconds: 300, display: '5–15 min' }];

it.each([[390, 1, [60, 20]], [320, 1, [60, 40]], [390, 1.2, [112, 48]], [320, 1.6, [113, 64]], [320, 3.57, [138, 64]]])(
  'keeps the same room before, during and after a timer (%s wide, text × %s)', async (width, fontScale, heights) => {
    Object.assign(screen, { width, fontScale });
    for (const frame of await show(one, [undefined], [timer(5400)], [timer(5400, 0)], [undefined])) expect(frame.heights).toEqual(heights);
    const other = fontScale < 1.15 ? heights : [];
    for (const frame of await show(two, [], [timer(300)], [])) expect(frame.heights).toEqual([...heights, ...heights, ...other]);
    for (const frame of await show(two, [timer(300), undefined, timer(60)], [])) expect(frame.heights).toEqual([...heights, ...heights, ...heights]);
  });

it('keeps the same room in a step with no time', async () => {
  for (const frame of await show([], [undefined], [timer(300)], [undefined])) expect(frame.heights).toEqual([60, 40]);
});

it('leaves no gap in large text in a step with no time, and keeps its height once it has held a timer', async () => {
  screen.fontScale = 1.6;
  const [before, during, after] = await show([], [undefined], [timer(300)], [undefined]);
  expect(before.heights).toEqual([]);
  expect(during.heights).toEqual([113, 64]);
  expect(after.heights).toEqual([113, 64]);
});

it('names each timer when a step has several, and only then', async () => {
  const [several] = await show(two, [timer(300), timer(300, 0), timer(3600)]);
  expect(several.labels).toEqual(['5–10 min timer, 300s left', 'Pause 5–10 min timer', 'Restart 5–10 min timer', 'Stop 5–10 min timer', '5–15 min timer done', 'Restart 5–15 min timer', 'Put 5–15 min timer away',
    '1 hour timer, 3600s left', 'Pause 1 hour timer', 'Restart 1 hour timer', 'Stop 1 hour timer']);
  const [single] = await show(one, [timer(5400)]);
  expect(single.labels).toEqual(['Timer, 5400s left', 'Pause timer', 'Restart timer', 'Stop timer']);
});

it('hides the empty status line from VoiceOver, and never draws the bar past its ends', async () => {
  const [empty, over] = await show(one, [undefined], [timer(5400, 6000)]);
  expect(empty.nodes.filter((node) => node.props?.accessibilityElementsHidden)).toHaveLength(1);
  expect(over.nodes.filter((node) => node.props?.accessibilityElementsHidden)).toHaveLength(0);
  expect(over.nodes.some((node) => styleOf(node).width === '0%')).toBe(true);
});
