import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createRoot } from 'test-renderer';

vi.mock('@expo/vector-icons/Ionicons', () => ({ default: 'Ionicons' }));

import Icon from '@/components/Icon';

async function icon(node: React.ReactElement) {
  const renderer = createRoot();
  await act(async () => renderer.render(node));
  return renderer.container.queryAll((n) => n.type === 'Ionicons')[0].props;
}

it('keeps a decorative icon out of VoiceOver', async () => {
  expect(await icon(<Icon name="heart" size={20} />)).toMatchObject({
    accessible: false, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants', name: 'heart', size: 20,
  });
});

it('reads an icon that has its own label', async () => {
  expect(await icon(<Icon name="heart" accessibilityLabel="Saved" />)).toMatchObject({
    accessible: true, accessibilityElementsHidden: false, importantForAccessibility: 'auto', accessibilityLabel: 'Saved',
  });
});
