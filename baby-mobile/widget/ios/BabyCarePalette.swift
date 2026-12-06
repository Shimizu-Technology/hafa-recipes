import SwiftUI
import UIKit

// Baby "Soft", Kami's Sand & Cocoa, from components/ui.tsx: sand behind, cocoa ink and the cocoa action, tile for the
// quieter buttons and deep clay for the side to offer. No colours of the widget's own.
enum BabyCarePalette {
  private static func colour(_ light: UInt32, _ dark: UInt32) -> Color {
    func make(_ hex: UInt32) -> UIColor {
      UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
    return Color(UIColor { $0.userInterfaceStyle == .dark ? make(dark) : make(light) })
  }

  /// `background`, and the dark tab bar's warm near-black.
  static let background = colour(0xF8F3EE, 0x1C1714)
  /// `background` for one scheme, as a fixed colour: a Live Activity's background tint doesn't follow a dynamic colour,
  /// while its ink does, so the Lock Screen (dark) needs the dark sand named outright.
  static func background(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0x1C1714 : 0xF8F3EE) }
  static let text = colour(0x5A4740, 0xF3E9E2)
  /// `text` for one scheme, as a fixed colour, for the Live Activity's system controls beside the card.
  static func text(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0xF3E9E2 : 0x5A4740) }
  static let muted = colour(0x725F56, 0xB5A39A)
  static let action = colour(0x5A4740, 0xEBD7CA)
  static let onAction = colour(0xF8F3EE, 0x2D2420)
  static let tile = colour(0xF3E9E1, 0x2A221F)
  static let accentText = colour(0x8E4F3D, 0xE0A894)
}

private extension Color {
  init(hex: UInt32) {
    self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
  }
}
