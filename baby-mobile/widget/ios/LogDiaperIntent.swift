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

  /// Queue it and return (#940): the widget redraws at once with the tap counted, and its timeline sends and fetches.
  /// Waiting on the network here was what made a tap feel stuck.
  func perform() async throws -> some IntentResult {
    // A double tap logs one diaper; before birth nothing is queued at all; without a usable token the store saves that
    // the app is needed, so the redraw says "Open Håfa Baby to reconnect".
    _ = try? BabyCareStore.shared.enqueueDiaper(type: type.rawValue)
    WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
    return .result()
  }
}

/// "Undo" beside "Wet logged" on the medium widget, for about ten seconds after the tap (#940).
struct UndoDiaperIntent: AppIntent {
  static let title: LocalizedStringResource = "Undo the diaper"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(title: "Diaper")
  var recordId: String

  init() {}
  init(recordId: String) { self.recordId = recordId }

  /// Out of the queue if it's still here, or an undo queued behind it; the count drops at once and the timeline sends.
  func perform() async throws -> some IntentResult {
    _ = try? BabyCareStore.shared.undoDiaper(recordId: recordId)
    WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
    return .result()
  }
}
