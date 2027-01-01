import { describe, expect, it } from 'vitest';

import Colors, { fontFamily, layout, resolveFont, spacing, type ColorToken } from './Colors';

function opaque(color: string, background: string): string {
  if (!color.startsWith('rgba')) return color;
  const [r, g, b, a] = color.match(/[\d.]+/g)!.map(Number);
  const bg = background.slice(1).match(/../g)!.map(c => parseInt(c, 16));
  return '#' + [r, g, b].map((c, i) => Math.round(c * a + bg[i] * (1 - a)).toString(16).padStart(2, '0')).join('');
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(opaque(a, b)), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

type Token = ColorToken;
// Opaque foreground/background pairs rendered by FilterBottomSheet and Tabs.
// Labels are small text, so the icon-only 3:1 threshold is insufficient.
const pairs: [label: string, fg: Token, bg: Token, minimum: number][] = [
  ['error-filled control foregrounds', 'onError', 'error', 4.5],
  ['selected cook-time label and icon', 'onSuccess', 'success', 4.5],
  ['active tab label', 'tabLabelSelected', 'backgroundElevated', 4.5],
  ['active tab icon', 'tabIconSelected', 'backgroundElevated', 3],
  ['inactive tab label', 'tabIconDefault', 'backgroundElevated', 4.5],
  ['active tab label on chrome bar', 'tabLabelSelected', 'chromeBar', 4.5],
  ['active tab icon on chrome bar', 'tabIconSelected', 'chromeBar', 3],
  ['inactive tab label on chrome bar', 'tabIconDefault', 'chromeBar', 4.5],
  // Coffee & Cinnamon pairs.
  ['body text on page', 'text', 'background', 4.5],
  ['secondary text on page', 'textSecondary', 'background', 4.5],
  ['secondary text on sheet', 'textSecondary', 'backgroundElevated', 4.5],
  ['accent text on page', 'actionText', 'background', 4.5],
  ['accent on accentSoft', 'accent', 'accentSoft', 4.5],
  ['selected chip label on ink', 'onInk', 'ink', 4.5],
  ['header title on header band', 'text', 'headerBand', 4.5],
  ['header secondary text on header band', 'textSecondary', 'headerBand', 4.5],
  ['meta chip label on chip background', 'chipForeground', 'chipBackground', 4.5],
  ['category tag label on tag background', 'tagForeground', 'tagBackground', 4.5],
  ['grocery section title on section band', 'text', 'sectionBand', 4.5],
  ['grocery section secondary text on section band', 'textSecondary', 'sectionBand', 4.5],
  ['pantry banner text on successSoft', 'success', 'successSoft', 4.5],
  ['no-photo glyph on its tile', 'placeholderInk', 'placeholder', 4.5],
  ['error text on page', 'error', 'background', 4.5],
  ['destructive text on card', 'destructive', 'card', 4.5],
  ['warning text on page', 'warning', 'background', 4.5],
  ['Ask sparkle on its white pill', 'actionText', 'backgroundElevated', 3],
];

describe.each(['light', 'dark'] as const)('%s control contrast', (scheme) => {
  it.each(pairs)('%s meets its contrast threshold', (_, fg, bg, minimum) => {
    expect(contrast(Colors[scheme][fg], Colors[scheme][bg])).toBeGreaterThanOrEqual(minimum);
  });

  it('keeps theme-specific primary-action text legible', () => {
    expect(contrast(Colors[scheme].onTint, Colors[scheme].tint)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('Coffee & Cinnamon tokens', () => {
  it('uses creamy oat-milk and deep espresso surfaces, never pure black or iOS grey', () => {
    expect(Colors.light).toMatchObject({
      background: '#F6F0EA',
      headerBand: '#EBE0D5',
      sectionBand: '#F1E6DC',
      backgroundElevated: '#FFFFFF',
      card: '#FFFFFF',
      text: '#281D18',
    });
    expect(Colors.dark).toMatchObject({
      background: '#14100E',
      headerBand: '#1F1815',
      sectionBand: '#2B221D',
      backgroundElevated: '#221B17',
      text: '#F5EDE7',
    });
    for (const scheme of [Colors.light, Colors.dark]) {
      expect(scheme.background).not.toBe('#000000');
      expect(scheme.backgroundSecondary).not.toBe('#F2F2F7');
    }
  });

  it('pairs coffee-bean primary fills with cinnamon accents in light and caramel with cinnamon in dark', () => {
    expect(Colors.light.tint).toBe('#5B3827');
    expect(Colors.light.onTint).toBe('#FFFBF7');
    expect(Colors.light.accent).toBe('#8E3F18');
    expect(Colors.dark.tint).toBe('#CA855C');
    expect(Colors.dark.onTint).toBe('#1D110B');
    expect(Colors.dark.accent).toBe('#EDA376');
  });

  it('marks the selected tab in coffee-bean brown in light and cinnamon in dark', () => {
    expect(Colors.light.tabIconSelected).toBe('#5B3827');
    expect(Colors.dark.tabIconSelected).toBe('#EDA376');
  });
});

describe('resolveFont', () => {
  it.each([
    [undefined, undefined, fontFamily.regular],
    ['System', '600', fontFamily.semibold],
    [undefined, 'bold', fontFamily.bold],
    [undefined, '500', fontFamily.medium],
    [fontFamily.regular, '600', fontFamily.semibold],
    [fontFamily.display, '600', fontFamily.bold],
  ])('maps family %s at weight %s to one Figtree face', (family, weight, face) => {
    expect(resolveFont({ fontFamily: family, fontWeight: weight })).toEqual({ fontFamily: face, fontWeight: 'normal' });
  });

  it('sets italic Figtree text in the italic face', () => {
    expect(resolveFont({ fontStyle: 'italic' })).toEqual({ fontFamily: fontFamily.italic, fontWeight: 'normal', fontStyle: 'normal' });
    expect(resolveFont({ fontFamily: fontFamily.medium, fontStyle: 'italic' })?.fontFamily).toBe('Figtree_400Regular_Italic');
    expect(resolveFont({ fontFamily: 'Menlo', fontStyle: 'italic' })).toBeNull();
  });

  it('keeps a named Figtree face without a weight, and passes other families through', () => {
    expect(resolveFont({ fontFamily: fontFamily.semibold })).toBeNull();
    expect(resolveFont({ fontFamily: 'Menlo', fontWeight: '600' })).toBeNull();
    expect(resolveFont({ fontFamily: fontFamily.recipeTitle, fontWeight: '600' })).toEqual({ fontFamily: 'Fraunces_500Medium', fontWeight: 'normal' });
  });
});

describe('layout', () => {
  it('keeps the gap under a large-title header on the spacing scale (UI-08)', () => {
    expect(layout.underHeader).toBe(spacing.md);
  });
});

describe('iOS search field', () => {
  const parts = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  it('ends up as the filter buttons’ brown in the dark, under the gray iOS lays over it', () => {
    const gray = [118, 118, 128];
    const shown = parts(Colors.dark.searchFieldUnderGray).map((part, at) => part * 0.76 + gray[at] * 0.24);
    parts(Colors.dark.surface2).forEach((part, at) => expect(Math.abs(shown[at] - part)).toBeLessThan(1));
  });
});
