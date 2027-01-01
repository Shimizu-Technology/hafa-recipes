import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', () => ({ Modal: 'Modal', ScrollView: 'ScrollView', View: 'View', StyleSheet: { create: (styles: any) => styles, hairlineWidth: 0.5 } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@/components/TapOutside', () => ({ TapOutside: 'TapOutside' }));
vi.mock('@/components/Themed', () => ({ Chip: 'Chip', IconButton: 'IconButton', Text: 'Text', useColors: () => ({}) }));
import { UnitPicker, UNITS } from './UnitPicker';

it('shows every unit at once with the one in use marked, and a tap chooses and closes', async () => {
  const onChoose = vi.fn(), onClose = vi.fn(), root = createRoot({ textComponentTypes: ['Text'] });
  const show = (value: string) => act(async () => root.render(<UnitPicker visible value={value} onChoose={onChoose} onClose={onClose} />));
  const chips = () => root.container.queryAll(node => node.type === 'Chip'), marked = () => chips().filter(chip => chip.props.selected).map(chip => chip.props.label);
  await show('tbsp ');
  expect(chips().map(chip => chip.props.label)).toEqual([...UNITS, 'No unit']);
  expect(marked()).toEqual(['tbsp']);
  // One typed by hand isn't any of them.
  await show('glug'); expect(marked()).toEqual([]);
  await show(''); expect(marked()).toEqual(['No unit']);
  await act(async () => chips().find(chip => chip.props.label === 'cup')!.props.onPress());
  await act(async () => chips().find(chip => chip.props.label === 'No unit')!.props.onPress());
  expect(onChoose.mock.calls).toEqual([['cup'], ['']]);
  expect(onClose).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});
