import { createContext, useContext, forwardRef } from 'react';
/**
 * Themed components with clean, minimal styling
 */

import { 
  Text as DefaultText, 
  View as DefaultView, 
  TextInput as DefaultTextInput,
  type AccessibilityRole,
  StyleSheet,
  ActivityIndicator,
  useWindowDimensions,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import Ionicons from '@/components/Icon';

import Colors, { spacing, radius, fontSize, fontFamily, shadows, typography, lineHeightForSize, resolveFont, type ColorToken } from '@/constants/Colors';
import { largestScale, limitFromBase, PINNED_TEXT_SCALE } from '@/lib/largeText';
import { useColorScheme } from './useColorScheme';
import { ScalePressable } from './Animated';



type ThemeProps = {
  lightColor?: string;
  darkColor?: string;
};

export type TextProps = ThemeProps & DefaultText['props'] & {
  /** The width a heading has: it stops growing where its longest word would break. */
  fitWidth?: number;
};
export type ViewProps = ThemeProps & DefaultView['props'];

// Hook to get theme colors
export function useThemeColor(
  props: { light?: string; dark?: string },
  colorName: ColorToken
) {
  const theme = useColorScheme() ?? 'light';
  const colorFromProps = props[theme];

  if (colorFromProps) {
    return colorFromProps;
  } else {
    return Colors[theme][colorName];
  }
}

// Hook to get all theme colors
export function useColors() {
  const theme = useColorScheme() ?? 'light';
  return Colors[theme];
}

export const TextScaleContext = createContext(1);

const TextMetricsContext = createContext<{ fontSize: number; lineHeight: number } | null>(null);

// Nested text keeps its parent's metrics, including recipe text-size overrides.
/**
 * iOS draws a paragraph into the box it measured, and leaves out the last line if that box came out a hair short, which
 * rounding does on a long page ("6 English cucumbers, thinly slic"). A line this much lower gives every box that hair back.
 */
const LINE_SLACK = 0.01;

/** Recreate native text for Dynamic Type so Fabric refreshes its measured bounds. */
function MeasuredText(props: DefaultText['props']) {
  const { fontScale } = useWindowDimensions();
  return <DefaultText key={fontScale} {...props} />;
}

export function Text(props: TextProps) {
  const {
    style,
    lightColor,
    darkColor,
    fitWidth,
    maxFontSizeMultiplier,
    ...otherProps
  } = props;
  const color = useThemeColor({ light: lightColor, dark: darkColor }, 'text');

  const inherited = useContext(TextMetricsContext);
  const scale = useContext(TextScaleContext);
  const resolved = StyleSheet.flatten(style);
  // Nested spans inherit their parent's face; only a span that names its own family or weight is resolved.
  const face = !inherited || resolved?.fontFamily || resolved?.fontWeight ? resolveFont(resolved ?? {}) : null;
  const size = resolved?.fontSize !== undefined
    ? Math.round(resolved.fontSize * scale)
    : inherited?.fontSize ?? Math.round(typography.body.fontSize * scale);
  const leading = (resolved?.lineHeight !== undefined ? Math.round(resolved.lineHeight * scale) : undefined) ?? (resolved?.fontSize !== undefined
    ? lineHeightForSize(size)
    : inherited?.lineHeight ?? lineHeightForSize(size));
  const defaults = inherited
    ? { fontSize: size, lineHeight: leading, ...((lightColor || darkColor) ? { color } : {}) }
    : { color, fontFamily: fontFamily.regular, ...typography.body, fontSize: size, lineHeight: leading };
  // Nested spans follow the text around them.
  const limit = maxFontSizeMultiplier !== undefined ? limitFromBase(maxFontSizeMultiplier, scale) : inherited ? undefined
    : largestScale(resolved?.fontSize ?? typography.body.fontSize, scale, fitWidth && typeof props.children === 'string' ? { text: props.children, width: fitWidth } : undefined);
  return (
    <TextMetricsContext.Provider value={{ fontSize: size, lineHeight: leading }}>
      <MeasuredText maxFontSizeMultiplier={limit} style={[defaults, style, { fontSize: size, lineHeight: leading - LINE_SLACK }, face]} {...otherProps} />
    </TextMetricsContext.Provider>
  );
}

/** App preference scales the base metrics; native text applies Dynamic Type once. */
export type TextInput = DefaultTextInput;
export const TextInput = forwardRef<DefaultTextInput, DefaultTextInput['props']>(function TextInput({ style, maxFontSizeMultiplier, ...props }, ref) {
  const scale = useContext(TextScaleContext);
  const resolved = StyleSheet.flatten(style);
  const face = resolveFont(resolved ?? {});
  const { fontScale } = useWindowDimensions();
  // A limit is written against the base size, as Text's is. The box is measured with the same one the letters use.
  const limit = maxFontSizeMultiplier == null ? maxFontSizeMultiplier : limitFromBase(maxFontSizeMultiplier, scale);
  const points = (value: unknown) => typeof value === 'number' ? value : 0;
  const size = Math.round((resolved?.fontSize ?? typography.body.fontSize) * scale);
  const padding = points(resolved?.paddingTop ?? resolved?.paddingVertical ?? resolved?.padding)
    + points(resolved?.paddingBottom ?? resolved?.paddingVertical ?? resolved?.padding);
  const minHeight = Math.max(points(resolved?.minHeight), points(resolved?.height),
    Math.ceil((resolved?.lineHeight ? resolved.lineHeight * scale : lineHeightForSize(size)) * Math.min(fontScale, limit || fontScale) + padding));
  return <DefaultTextInput ref={ref} {...props} maxFontSizeMultiplier={limit} style={[style, face, { fontSize: size, minHeight,
    ...(typeof resolved?.height === 'number' ? { height: undefined } : {}),
    ...(resolved?.lineHeight !== undefined ? { lineHeight: Math.round(resolved.lineHeight * scale) } : {}),
  }]} />;
});

// Basic View component
export function View(props: ViewProps) {
  const { style, lightColor, darkColor, ...otherProps } = props;
  const backgroundColor = useThemeColor({ light: lightColor, dark: darkColor }, 'background');

  return <DefaultView style={[{ backgroundColor }, style]} {...otherProps} />;
}

// Card component with warm, tactile surface styling
interface CardProps extends ViewProps {
  children: React.ReactNode;
  noPadding?: boolean;
  elevated?: boolean; // Use stronger shadow
}

export function Card({ children, style, noPadding, elevated, ...props }: CardProps) {
  const colors = useColors();
  const shadowStyle = elevated ? shadows.medium : {};
  
  return (
    <DefaultView
      style={[
        {
          backgroundColor: colors.card,
          borderRadius: radius.lg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.hairline,
          padding: noPadding ? 0 : spacing.lg,
          shadowColor: colors.shadowColor,
          ...shadowStyle,
        },
        style,
      ]}
      {...props}
    >
      {children}
    </DefaultView>
  );
}

// Input component
interface InputProps {
  accessibilityLabel?: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  multiline?: boolean;
  numberOfLines?: number;
  editable?: boolean;
  keyboardType?: 'default' | 'url' | 'email-address' | 'numeric' | 'number-pad';
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  autoCorrect?: boolean;
  secureTextEntry?: boolean;
  maxLength?: number;
  style?: StyleProp<TextStyle>;
  showClearButton?: boolean;
  autoFocus?: boolean;
  onSubmitEditing?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  returnKeyType?: 'done' | 'go' | 'next' | 'search' | 'send';
  textContentType?: 'emailAddress' | 'password' | 'newPassword' | 'oneTimeCode' | 'none';
  /** Focus target for keyboard "next" chaining between fields. */
  inputRef?: React.Ref<DefaultTextInput>;
}

export function Input({
  accessibilityLabel,
  value,
  onChangeText,
  placeholder,
  multiline,
  numberOfLines,
  editable = true,
  keyboardType = 'default',
  autoCapitalize = 'sentences',
  autoCorrect = true,
  secureTextEntry = false,
  maxLength,
  style,
  showClearButton = true,
  autoFocus,
  onSubmitEditing,
  onFocus,
  onBlur,
  returnKeyType,
  textContentType,
  inputRef,
}: InputProps) {
  const colors = useColors();
  const showClear = showClearButton && value.length > 0 && editable && !multiline;

  return (
    <DefaultView style={{ position: 'relative' }}>
      <TextInput
        ref={inputRef}
        textContentType={textContentType}
        accessibilityLabel={accessibilityLabel}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        multiline={multiline}
        numberOfLines={numberOfLines}
        editable={editable}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        secureTextEntry={secureTextEntry}
        maxLength={maxLength}
        autoFocus={autoFocus}
        onSubmitEditing={onSubmitEditing}
        onFocus={onFocus}
        onBlur={onBlur}
        returnKeyType={returnKeyType}
        style={[
          {
            backgroundColor: colors.backgroundElevated,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            borderRadius: radius.md,
            padding: spacing.md,
            paddingRight: showClear ? 56 : spacing.md,
            ...typography.body,
            // On one line, iOS puts the extra line height above the letters, so they sat low in the box.
            lineHeight: multiline ? typography.body.lineHeight : undefined,
            color: colors.text,
            fontFamily: fontFamily.regular,
            minHeight: multiline ? 100 : 44,
            textAlignVertical: multiline ? 'top' : 'center',
          },
          style,
        ]}
      />
      {showClear && (
        <IconButton
          icon="close-circle"
          accessibilityLabel={`Clear ${accessibilityLabel || placeholder || 'text'}`}
          onPress={() => onChangeText('')}
          disabled={!editable}
          style={{ position: 'absolute', right: spacing.xs, top: 0, bottom: 0 }}
        />
      )}
    </DefaultView>
  );
}

// Button component
export { PINNED_TEXT_SCALE };
/** For the controls over a list, so at the largest text the list itself still starts on the first screen. */
export const LIST_HEADER_TEXT_SCALE = 2;

interface ButtonProps {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  variant?: 'primary' | 'secondary' | 'ghost' | 'outline';
  size?: 'sm' | 'md' | 'lg';
  /** Always on screen, outside the scroll. */
  pinned?: boolean;
  /** For a list, where the words on the button don't say which row. */
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

export function Button({
  title,
  onPress,
  disabled,
  loading,
  variant = 'primary',
  size = 'md',
  pinned,
  accessibilityLabel,
  style,
}: ButtonProps) {
  const colors = useColors();

  const getBackgroundColor = () => {
    if (disabled) return colors.border;
    switch (variant) {
      case 'primary':
        return colors.tint;
      case 'secondary':
      case 'outline':
        return colors.backgroundElevated;
      case 'ghost':
        return 'transparent';
      default:
        return colors.tint;
    }
  };

  const getTextColor = () => {
    if (disabled) return colors.textMuted;
    switch (variant) {
      case 'primary':
        return colors.onTint;
      case 'secondary':
      case 'outline':
        return colors.text;
      case 'ghost':
        return colors.actionText;
      default:
        return colors.onTint;
    }
  };

  const getPadding = () => {
    switch (size) {
      case 'sm':
        return { paddingVertical: spacing.sm, paddingHorizontal: spacing.md };
      case 'lg':
        return { paddingVertical: 14, paddingHorizontal: spacing.xl };
      default:
        return { paddingVertical: 14, paddingHorizontal: spacing.lg };
    }
  };

  return (
    <ScalePressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: Boolean(disabled || loading), busy: Boolean(loading) }}
      // Off reads from its own quiet colors; dimming them by half left its words at 1.9:1.
      disabledOpacity={disabled ? 0.8 : undefined}
      style={[
        {
          minHeight: size === 'sm' ? 44 : 50,
          minWidth: 44,
          backgroundColor: getBackgroundColor(),
          // Calm buttons are rounded rectangles; secondary ones are white sheets with a hairline.
          borderRadius: radius.md,
          ...((variant === 'secondary' || variant === 'outline') && !disabled ? { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border } : null),
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: spacing.sm,
        },
        getPadding(),
        style,
      ]}
    >
      {loading && <ActivityIndicator color={getTextColor()} size="small" />}
      <Text
        {...(pinned ? { numberOfLines: 2, maxFontSizeMultiplier: PINNED_TEXT_SCALE } : null)}
        style={{
          color: getTextColor(),
          flexShrink: 1,
          textAlign: 'center',
          ...typography.headline,
          fontFamily: fontFamily.semibold,
        }}
      >
        {title}
      </Text>
    </ScalePressable>
  );
}

// Chip/Badge component
interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  size?: 'sm' | 'md';
  accessibilityLabel?: string;
  accessibilityRole?: Extract<AccessibilityRole, 'button' | 'radio' | 'checkbox'>;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}

export function Chip({ label, selected, onPress, size = 'md', accessibilityLabel, accessibilityRole = selected === undefined ? 'button' : 'checkbox', icon }: ChipProps) {
  const colors = useColors();

  const content = (
    <DefaultView
      style={[
        {
          backgroundColor: selected ? colors.ink : 'transparent',
          // Same border width and label weight in both states, so selecting a chip never nudges its neighbours (UI-07).
          borderWidth: 1,
          borderColor: selected ? colors.ink : colors.border,
          minHeight: onPress ? 44 : undefined,
          minWidth: onPress ? 44 : undefined,
          maxWidth: '100%',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing.xs,
          borderRadius: radius.sm + 2,
          paddingVertical: size === 'sm' ? spacing.xs : spacing.sm,
          paddingHorizontal: size === 'sm' ? spacing.sm : spacing.md,
        },
      ]}
    >
      {icon && <Ionicons name={icon} size={16} color={selected ? colors.onInk : colors.textMuted} />}
      <Text
        style={{
          flexShrink: 1,
          color: selected ? colors.onInk : colors.text,
          fontSize: size === 'sm' ? fontSize.xs : fontSize.sm,
          fontWeight: '500',
          lineHeight: size === 'sm' ? 13 : 18,
          textAlign: 'center',
          includeFontPadding: false,
          fontFamily: fontFamily.regular,
        }}
      >
        {label}
      </Text>
    </DefaultView>
  );

  if (onPress) {
    return (
      <ScalePressable
        onPress={onPress}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel || label}
        accessibilityState={{ ...(selected === undefined ? {} : { selected }), ...(accessibilityRole === 'checkbox' || accessibilityRole === 'radio' ? { checked: Boolean(selected) } : {}) }}
      >
        {content}
      </ScalePressable>
    );
  }

  return content;
}

// Labelled icon control: a 44pt target even when the glyph is smaller.
export function IconButton({ icon, accessibilityLabel, onPress, disabled, style, color, size = 22 }: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  accessibilityLabel: string;
  onPress: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  color?: string;
  size?: number;
}) {
  const colors = useColors();
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      disabledOpacity={0.7}
      style={[{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }, style]}
    >
      <Ionicons name={icon} size={size} color={color || colors.textMuted} />
    </ScalePressable>
  );
}

// Section Header
interface SectionHeaderProps {
  title: string;
  subtitle?: string;
}

export function SectionHeader({ title, subtitle }: SectionHeaderProps) {
  const colors = useColors();

  return (
    <DefaultView style={{ marginBottom: spacing.md }}>
      <Text
        style={{
          fontSize: 20,
          lineHeight: 25,
          fontFamily: fontFamily.bold,
          color: colors.text,
          marginBottom: subtitle ? spacing.xs : 0,
        }}
      >
        {title}
      </Text>
      {subtitle && (
        <Text
            style={{
            ...typography.footnote,
            color: colors.textSecondary,
          }}
        >
          {subtitle}
        </Text>
      )}
    </DefaultView>
  );
}

// Divider
export function Divider() {
  const colors = useColors();

  return (
    <DefaultView
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: colors.hairline,
        marginVertical: spacing.md,
      }}
    />
  );
}
