import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  StyleSheet: { create: (s: unknown) => s, flatten: (s: any) => Object.assign({}, ...[s].flat(Infinity).filter(Boolean)), hairlineWidth: 0.5 },
  Text: 'DefaultText',
  TextInput: 'DefaultTextInput',
  View: 'DefaultView',
  useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));
vi.mock('./useColorScheme', () => ({ useColorScheme: () => 'light' }));
vi.mock('./Animated', () => ({ ScalePressable: 'ScalePressable' }));

import { Chip } from './Themed';

const flat = (style: unknown): Record<string, unknown> => Object.assign({}, ...[style].flat(Infinity).filter(Boolean));

describe('Themed Chip alignment', () => {
  it('centers the label vertically without flexWrap top-aligning the line', async () => {
    const r = createRoot();
    try {
      await act(async () => r.render(<Chip label="Guam" selected={false} onPress={vi.fn()} />));
      const box = r.container.queryAll(n => n.type === 'DefaultView')[0];
      const style = flat(box.props.style);
      expect(style.minHeight).toBe(44);
      expect(style.alignItems).toBe('center');
      expect(style.justifyContent).toBe('center');
      expect(style.flexWrap).toBeUndefined();
    } finally {
      await act(async () => r.unmount());
    }
  });
});
