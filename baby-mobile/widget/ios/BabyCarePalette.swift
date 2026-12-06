import SwiftUI
import UIKit

// Baby "Soft", Kami's Sand & Cocoa, from components/ui.tsx: sand behind, cocoa ink and the cocoa action, tile for the
// quieter buttons and deep clay for the side to offer. No colours of the widget's own.
enum BabyCarePalette {
  /// One colour's light and dark values.
  private struct Pair {
    let light: UInt32
    let dark: UInt32
    func fixed(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? dark : light) }
    var dynamic: Color {
      func make(_ hex: UInt32) -> UIColor {
        UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
      }
      return Color(UIColor { $0.userInterfaceStyle == .dark ? make(dark) : make(light) })
    }
  }

  /// `background`, and the dark tab bar's warm near-black.
  private static let backgroundPair = Pair(light: 0xF8F3EE, dark: 0x1C1714)
  private static let textPair = Pair(light: 0x5A4740, dark: 0xF3E9E2)
  private static let mutedPair = Pair(light: 0x725F56, dark: 0xB5A39A)
  private static let actionPair = Pair(light: 0x5A4740, dark: 0xEBD7CA)
  private static let onActionPair = Pair(light: 0xF8F3EE, dark: 0x2D2420)
  private static let tilePair = Pair(light: 0xF3E9E1, dark: 0x2A221F)
  private static let accentTextPair = Pair(light: 0x8E4F3D, dark: 0xE0A894)

  static let background = backgroundPair.dynamic
  static let text = textPair.dynamic
  static let muted = mutedPair.dynamic
  static let action = actionPair.dynamic
  static let onAction = onActionPair.dynamic
  static let tile = tilePair.dynamic
  static let accentText = accentTextPair.dynamic

  /// Every colour of one scheme, fixed. The Live Activity draws its card and its ink from one of these: on the Lock
  /// Screen the background tint and the dynamic ink can resolve to different schemes, which left light ink on a light
  /// card. The Dynamic Island is always black, so it always takes the dark set.
  struct Ink {
    let background, text, muted, action, onAction, tile, accentText: Color
  }

  static func ink(_ scheme: ColorScheme) -> Ink {
    Ink(background: backgroundPair.fixed(scheme), text: textPair.fixed(scheme), muted: mutedPair.fixed(scheme),
        action: actionPair.fixed(scheme), onAction: onActionPair.fixed(scheme), tile: tilePair.fixed(scheme),
        accentText: accentTextPair.fixed(scheme))
  }
}

private extension Color {
  init(hex: UInt32) {
    self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
  }
}
