import UIKit

// Recipes "Coffee & Cinnamon", from constants/Colors.ts. The extension can't reach the app's bundle, so the plugin
// copies in the fonts and the mark.
enum RecipeShareTheme {
  private static let colour = HafaShareTheme.colour
  static let value = HafaShareTheme(
    brandName: "Håfa Recipes",
    mark: UIImage(named: "HafaMark.png"),
    card: colour(0xFFFFFF, 0x221B17, (1, 1)),
    surface: colour(0xF6F0EA, 0x2F2621, (1, 1)),
    ink: colour(0x281D18, 0xF5EDE7, (1, 1)),
    secondary: colour(0x68554B, 0xB8A59B, (1, 1)),
    hairline: colour(0xDFCFC2, 0x3D302A, (1, 1)),
    accent: colour(0x5B3827, 0xCA855C, (1, 1)),
    onAccent: colour(0xFFFBF7, 0x1D110B, (1, 1)),
    accentText: colour(0x8E3F18, 0xEDA376, (1, 1)),
    accentSoft: colour(0xF5E2D2, 0x38251B, (1, 1)),
    problem: colour(0xB6322B, 0xFF7B70, (1, 1)),
    problemSoft: colour(0xB6322B, 0xFF7B70, (0.10, 0.14)),
    regular: "Figtree-Regular", strong: "Figtree-SemiBold", display: "Fraunces-Medium"
  )
}
