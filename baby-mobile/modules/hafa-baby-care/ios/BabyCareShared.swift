import Foundation

// Compiled into the app module and copied into the HafaBabyCareWidget extension at prebuild, so both read the same names.
enum BabyCareShared {
  static let appGroup = "group.com.shimizutechnology.hafababy"
  /// Everything the widgets and timers share lives under this folder of the App Group.
  static let directoryName = "care"
  static let placeholderKind = "HafaBabyCarePlaceholder"
  static let keychainGroupInfoKey = "BabyCareKeychainGroup"

  /// The narrow care Keychain group, with the team prefix already expanded from Info.plist.
  static func keychainGroup(in bundle: Bundle = .main) -> String? {
    guard let value = bundle.object(forInfoDictionaryKey: keychainGroupInfoKey) as? String,
      !value.isEmpty, !value.contains("$(") else { return nil }
    return value
  }
}
