/**
 * Coffee & Cinnamon: velvety dark-roast coffee brown primary actions paired with warm
 * spiced-cinnamon accents on creamy oat-milk surfaces, with a steamed-latte header band,
 * cinnamon-sugar meta chips, mocha category tags and tinted grocery section strips.
 * Dark mode pairs deep espresso grounds with warm caramel fills and bright cinnamon accents.
 */

export const brand = {
  cream: '#F6F0EA', bone: '#FFFFFF', parchment: '#EBE0D5', ink: '#281D18', charcoal: '#221B17',
  clay: '#8E3F18', clayLight: '#F5E2D2',
  reef: '#5B3827', reefMid: '#5B3827', reefBright: '#8E3F18', reefHighlight: '#EDA376',
  reefLight: '#E9DDD2', herb: '#2F643E', banana: '#ECB556',
  border: '#DFCFC2',
} as const;

const Colors = {
  light: {
    dark: false,
    text: '#281D18', secondaryLabel: '#68554B', textSecondary: '#68554B', textMuted: '#68554B',
    tertiaryLabel: 'rgba(40,29,24,0.34)', background: '#F6F0EA', groupedBackground: '#F6F0EA',
    backgroundSecondary: '#FFFFFF', backgroundElevated: '#FFFFFF', surface2: '#E9DDD2',
    /** Steamed-latte header band for primary tab and navigation headers. */
    headerBand: '#EBE0D5',
    /** Warm mocha section strip for grouped grocery headers. */
    sectionBand: '#F1E6DC',
    tint: '#5B3827', onTint: '#FFFBF7', actionText: '#873B16', accent: '#8E3F18',
    accentSoft: '#F5E2D2', accentTint: '#F5E2D2', border: '#DFCFC2', borderLight: '#ECE0D6',
    /** Tinted meta chips (cook time, servings). */
    chipBackground: '#F5E2D2', chipForeground: '#8E3F18', chipBorder: '#E6C7AE',
    /** Mocha category tags. */
    tagBackground: '#EFE0D3', tagForeground: '#6D3E24',
    tabIconDefault: '#68554B', tabIconSelected: '#5B3827', tabLabelSelected: '#5B3827',
    card: '#FFFFFF', cardBackground: '#FFFFFF', cardBorder: 'transparent',
    success: '#2F643E', successSoft: '#E0ECE3', onSuccess: '#FFFBF7', warning: '#8B5306', destructive: '#B6322B', error: '#B6322B', onError: '#FFFBF7', shadowColor: '#281D18',
    chromeBar: '#FFFDFB', chromeHairline: '#ECE0D6', chromeIndicator: 'rgba(91,56,39,0.08)', 
    /** The chosen half of a switch: its fill, the label on it and its edge. */
    chromeSegment: '#FFFFFF', onChromeSegment: '#281D18', chromeSegmentBorder: '#DFCFC2',
    /** 1pt rules between rows and around sheets. */
    hairline: '#ECE0D6',
    /** What iOS's search field is given: iOS lays 24% of a cool gray over it in the dark, 12% in the light. */
    searchFieldUnderGray: '#E9DDD2',
    /** A filled active object (selected chip, user chat bubble) and the text on it. */
    ink: '#5B3827', onInk: '#FFFBF7',
    /** Solid circle behind header buttons over a photo. */
    photoButton: 'rgba(255,255,255,0.94)',
    /** The no-photo tile and the glyph on it. */
    placeholder: '#EFE0D3', placeholderInk: '#68554B',
    /** Text over a darkened photo. */
    onPhoto: '#FFFFFF',
  },
  dark: {
    dark: true,
    text: '#F5EDE7', secondaryLabel: '#B8A59B', textSecondary: '#B8A59B', textMuted: '#B8A59B',
    tertiaryLabel: 'rgba(245,237,231,0.34)', background: '#14100E', groupedBackground: '#14100E',
    backgroundSecondary: '#221B17', backgroundElevated: '#221B17', surface2: '#2F2621',
    headerBand: '#1F1815',
    sectionBand: '#2B221D',
    tint: '#CA855C', onTint: '#1D110B', actionText: '#EDA376', accent: '#EDA376',
    accentSoft: '#38251B', accentTint: '#38251B', border: '#3D302A', borderLight: '#302621',
    chipBackground: '#38251B', chipForeground: '#EDA376', chipBorder: '#543828',
    tagBackground: '#30221B', tagForeground: '#DFAD8D',
    tabIconDefault: '#B8A59B', tabIconSelected: '#EDA376', tabLabelSelected: '#EDA376',
    card: '#221B17', cardBackground: '#221B17', cardBorder: 'transparent',
    success: '#78C990', successSoft: '#1B2A1F', onSuccess: '#14100E', warning: '#ECB556', destructive: '#FF7B70', error: '#FF7B70', onError: '#14100E', shadowColor: '#000000',
    chromeBar: '#1B1613', chromeHairline: '#302621', chromeIndicator: 'rgba(237,163,118,0.10)', 
    chromeSegment: '#CA855C', onChromeSegment: '#1D110B', chromeSegmentBorder: '#CA855C',
    hairline: '#302621',
    // Under that gray this shows as surface2.
    searchFieldUnderGray: '#190D03',
    ink: '#CA855C', onInk: '#1D110B',
    photoButton: 'rgba(34,27,23,0.92)',
    placeholder: '#2B221D', placeholderInk: '#B8A59B',
    onPhoto: '#FFFFFF',
  },
};

export default Colors;

export type ThemeColors = typeof Colors.light;
/** Colour tokens only (excludes the `dark` flag). */
export type ColorToken = { [K in keyof ThemeColors]: ThemeColors[K] extends string ? K : never }[keyof ThemeColors];

/**
 * Page margin and grid gap on Calm's 8pt rhythm (matching the 16pt native tab large title inset).
 * `underHeader` is the gap between a large-title header and the first thing under it, the same on
 * every screen so nothing sits on the band's edge (UI-08).
 */
export const layout = { margin: 16, gridGap: 16, section: 32, underHeader: 16 } as const;

// Spacing scale (for consistent spacing)
export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 40,
};

// Border radius scale
export const radius = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
  full: 9999,
};

// Font sizes
export const fontSize = {
  xs: 11,
  sm: 13,
  md: 15,
  lg: 17,
  xl: 20,
  xxl: 28,
  xxxl: 32,
};

// Font weights
export const fontWeight = {
  normal: '400' as const,
  medium: '500' as const,
  semibold: '600' as const,
  bold: '700' as const,
};

// Figtree for all UI. Fraunces 500 appears once per screen: the recipe title on detail and in Cook mode.
// Each weight is its own family; the shared Text resolves `fontWeight` to the matching face.
export const fontFamily = {
  regular: 'Figtree_400Regular', medium: 'Figtree_500Medium', semibold: 'Figtree_600SemiBold', bold: 'Figtree_700Bold',
  display: 'Figtree_700Bold', displaySemibold: 'Figtree_700Bold',
  /** Emphasis in notes and chat answers; one italic weight keeps the bundle small. */
  italic: 'Figtree_400Regular_Italic',
  recipeTitle: 'Fraunces_500Medium',
};

const FIGTREE_BY_WEIGHT = { 400: fontFamily.regular, 500: fontFamily.medium, 600: fontFamily.semibold, 700: fontFamily.bold } as const;

/**
 * The Figtree face for a style's family and weight. Custom faces carry one weight each, so the weight
 * moves into the family name and `fontWeight` resets. Other families (Fraunces, monospace) pass through.
 */
export function resolveFont(style: { fontFamily?: string; fontWeight?: unknown; fontStyle?: unknown } | undefined): { fontFamily: string; fontWeight: 'normal'; fontStyle?: 'normal' } | null {
  const family = style?.fontFamily;
  // Custom faces have no synthesized italic on iOS, so italic Figtree text uses the italic face.
  if (style?.fontStyle === 'italic' && (!family || family === 'System' || family.startsWith('Figtree_'))) {
    return { fontFamily: fontFamily.italic, fontWeight: 'normal', fontStyle: 'normal' };
  }
  if (family && family !== 'System' && !family.startsWith('Figtree_')) {
    return family.startsWith('Fraunces_') && style?.fontWeight !== undefined ? { fontFamily: family, fontWeight: 'normal' } : null;
  }
  const raw = style?.fontWeight;
  if (raw === undefined) return family?.startsWith('Figtree_') ? null : { fontFamily: fontFamily.regular, fontWeight: 'normal' };
  // A named Figtree face is a floor: `display` with weight 600 stays bold, `regular` with 600 becomes semibold.
  const named = (Object.entries(FIGTREE_BY_WEIGHT).find(([, face]) => face === family)?.[0]) ?? 400;
  const weight = Math.max(Number(named), raw === 'bold' ? 700 : raw === 'normal' ? 400 : Number(raw) || 400);
  const face = weight >= 700 ? FIGTREE_BY_WEIGHT[700] : weight >= 600 ? FIGTREE_BY_WEIGHT[600] : weight >= 500 ? FIGTREE_BY_WEIGHT[500] : FIGTREE_BY_WEIGHT[400];
  return { fontFamily: face, fontWeight: 'normal' };
}

export const typography = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontFamily: fontFamily.display },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: '700' },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: '600' },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 22 }, callout: { fontSize: 16, lineHeight: 21 },
  subhead: { fontSize: 15, lineHeight: 20 }, footnote: { fontSize: 13, lineHeight: 18 },
  caption: { fontSize: 12, lineHeight: 16 }, caption2: { fontSize: 11, lineHeight: 13 },
  cardTitle: { fontSize: 15, lineHeight: 20, fontFamily: fontFamily.semibold },
} as const;

/** Supply leading for older screens that only specify a point size. */
export function lineHeightForSize(size: number): number {
  const leading: Record<number, number> = { 11: 13, 12: 16, 13: 18, 15: 20, 16: 21, 17: 22, 20: 25, 22: 28, 28: 34, 32: 38, 34: 41 };
  return leading[size] ?? Math.ceil(size * 1.3);
}

// Shadow presets for cards and elevated surfaces
export const shadows = {
  card: { shadowOpacity: 0, elevation: 0 },
  medium: {
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 8,
  },
  strong: {
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.18,
    shadowRadius: 34,
    elevation: 14,
  },
};
