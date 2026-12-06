import AppIntents
import Foundation
import WidgetKit

enum BabyDiaperType: String, AppEnum {
  case wet, dirty, both

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Diaper"
  static let caseDisplayRepresentations: [BabyDiaperType: DisplayRepresentation] = [
    .wet: "Wet", .dirty: "Dirty", .both: "Wet and dirty",
  ]
}

/// The medium widget's Wet, Dirty and Both (design 2e). It runs in the widget extension: persist the tap first, then try to
/// send it and fetch a fresh snapshot. Offline, the tap waits in the queue and the widget counts it and says so.
struct LogDiaperIntent: AppIntent {
  static let title: LocalizedStringResource = "Log a diaper"
  static let description = IntentDescription("Logs a diaper for now.")
  static let isDiscoverable = false
  // Lock Screen and locked-phone taps should log without opening the app (design 2e; checked on devices in Q1).
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(title: "Diaper")
  var type: BabyDiaperType

  init() {}
  init(type: BabyDiaperType) { self.type = type }

  /// What `POST /api/v1/baby/care/records` takes for a diaper. The ID makes a resend after a crash change nothing.
  static func body(type: BabyDiaperType, id: String = UUID().uuidString.lowercased(), at: Date) -> BabyCareJSON {
    BabyCareStore.diaperBody(type: type.rawValue, id: id, at: at)
  }

  func perform() async throws -> some IntentResult {
    do {
      // A double tap logs one diaper: the store ignores a repeat of the same type within 5 seconds.
      guard try BabyCareStore.shared.enqueueDiaper(type: type.rawValue) != nil else {
        WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
        return .result()
      }
    } catch {
      // Signed out (the widget says "Open Håfa Baby"), or no usable token: the store has saved that the app is needed,
      // so the reload shows "Open Håfa Baby to reconnect". Nothing is queued that couldn't be sent.
      WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
      return .result()
    }
    WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
    await BabyCareSyncClient.shared.refreshSnapshot()
    WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
    return .result()
  }
}
