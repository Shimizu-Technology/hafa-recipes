import SwiftUI
import WidgetKit

/// The widget runs outside React Native, so it cannot consume `Colors.ts`.
/// These values mirror the app's Coffee & Cinnamon tokens: a white sheet (dark: #221B17),
/// dark-roast coffee controls, spiced-cinnamon accents and warm 1pt hairlines.
/// Tinted and clear home screens fall back to system roles so the glyphs stay readable.
struct HafaWidgetPalette {
  let colorScheme: ColorScheme
  let contrast: ColorSchemeContrast
  let renderingMode: WidgetRenderingMode

  private var isDark: Bool { colorScheme == .dark }
  private var isHighContrast: Bool { contrast == .increased }
  private var isFullColor: Bool { renderingMode == .fullColor }

  /// Colors.backgroundElevated: #FFFFFF / #221B17.
  var background: Color {
    guard isFullColor else { return .clear }
    return isDark ? Color(hex: 0x221B17) : Color(hex: 0xFFFFFF)
  }

  /// Colors.text: #281D18 / #F5EDE7.
  var text: Color {
    guard isFullColor else { return .primary }
    return isDark ? Color(hex: 0xF5EDE7) : Color(hex: 0x281D18)
  }

  /// Colors.textSecondary: #68554B / #B8A59B, darker or lighter for
  /// Increase Contrast.
  var secondaryText: Color {
    guard isFullColor else { return .secondary }
    if isDark { return isHighContrast ? Color(hex: 0xD9CBC3) : Color(hex: 0xB8A59B) }
    return isHighContrast ? Color(hex: 0x4A3A32) : Color(hex: 0x68554B)
  }

  /// Colors.actionText: checkmarks and links. #873B16 / #EDA376.
  var accent: Color {
    guard isFullColor else { return .primary }
    if isDark { return isHighContrast ? Color(hex: 0xF8C4A3) : Color(hex: 0xEDA376) }
    return isHighContrast ? Color(hex: 0x6B2D0F) : Color(hex: 0x873B16)
  }

  /// Colors.tint behind the add button. #5B3827 / #CA855C with onTint (#FFFBF7 / #1D110B).
  /// In tinted modes a filled accent would erase its glyph, so the button
  /// becomes a soft neutral circle with a primary foreground.
  var prominentControlBackground: Color {
    guard isFullColor else { return Color.primary.opacity(isHighContrast ? 0.24 : 0.14) }
    return isDark ? Color(hex: 0xCA855C) : Color(hex: 0x5B3827)
  }

  var prominentControlForeground: Color {
    guard isFullColor else { return .primary }
    return isDark ? Color(hex: 0x1D110B) : Color(hex: 0xFFFBF7)
  }

  /// Colors.hairline: #ECE0D6 / #302621.
  var hairline: Color {
    guard isFullColor else { return Color.primary.opacity(isHighContrast ? 0.30 : 0.12) }
    if isHighContrast { return isDark ? Color(hex: 0x54433A) : Color(hex: 0xC9B4A3) }
    return isDark ? Color(hex: 0x302621) : Color(hex: 0xECE0D6)
  }

  /// Colors.warning for a connection problem: #8B5306 / #ECB556.
  var warning: Color {
    guard isFullColor else { return .primary }
    return isDark ? Color(hex: 0xECB556) : Color(hex: 0x8B5306)
  }
}

private extension Color {
  init(hex: UInt32) {
    self.init(
      red: Double((hex >> 16) & 0xFF) / 255,
      green: Double((hex >> 8) & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255
    )
  }
}

/// Figtree, the app's UI face, bundled with the extension. Each size scales
/// with Dynamic Type relative to a system style.
enum HafaWidgetFont {
  static func medium(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
    .custom("Figtree-Medium", size: size, relativeTo: style)
  }

  static func semibold(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
    .custom("Figtree-SemiBold", size: size, relativeTo: style)
  }

  static func bold(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
    .custom("Figtree-Bold", size: size, relativeTo: style)
  }
}
