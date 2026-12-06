import AppIntents
import Foundation
import WidgetKit

// Start, Switch and Stop for a breastfeed, from the medium widget and the feed Live Activity (design 2e, ticket M4).
// LiveActivityIntents run in the app's process, launched in the background without opening the app, so perform() is
// plain Swift: the store queues the tap first (exactly once, in order, for this account), the activity changes at once,
// and the send follows. The extension compiles these too, because its buttons name them, with
// HAFA_BABY_CARE_EXTENSION set; perform() never runs there.

struct StartFeedIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Start a feed"
  static let description = IntentDescription("Starts a breastfeed on the side to offer next.")
  static let isDiscoverable = false
  // Locked-phone taps should work without opening the app (design 2e; checked on devices in Q1).
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  init() {}

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.start()
    #endif
    return .result()
  }
}

struct SwitchFeedSideIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Switch sides"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(title: "Feed")
  var recordId: String

  init() {}
  init(recordId: String) { self.recordId = recordId }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.switchSide(recordId)
    #endif
    return .result()
  }
}

struct StopFeedIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Stop the feed"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(title: "Feed")
  var recordId: String

  init() {}
  init(recordId: String) { self.recordId = recordId }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.stop(recordId)
    #endif
    return .result()
  }
}

#if !HAFA_BABY_CARE_EXTENSION
/// So the app's App Intents metadata includes these from this module, which is a static framework.
public struct HafaBabyCareIntents: AppIntentsPackage {}

/// What the three intents do in the app's process.
enum BabyTimerTaps {
  static let reconnect = BabyCareError.reconnectRequired.errorDescription

  private static func reload() { WidgetCenter.shared.reloadAllTimelines() }

  private static func label(_ store: BabyCareStore) -> String {
    guard let snapshot = (try? store.state())?.snapshot, snapshot.showChildName else { return "" }
    return snapshot.childLabel
  }

  /// A running feed on the side to offer next. Nothing when one is running already (a double tap included) or the
  /// widget can't log (signed out, or its token refused: the widget says so).
  static func start(now: Date = Date()) async {
    let store = BabyCareStore.shared
    guard let started = (try? store.enqueueFeedStart(now: now)) ?? nil else { return reload() }
    await BabyTimerActivities.start(started.recordId, BabyTimerRequests.startContent(side: started.side, at: now, childLabel: label(store)))
    await settle(started.recordId)
  }

  static func switchSide(_ recordId: String, now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    let side = current?.side == "left" ? "right" : current?.side == "right" ? "left" : runningSide(store, recordId).flatMap(other)
    guard let side else { return await settle(recordId) }
    do {
      guard try store.enqueueFeedAction(recordId: recordId, action: "switch", side: side, now: now) != nil else { return }
    } catch {
      return await noteReconnect(recordId, current)
    }
    if let current { await BabyTimerActivities.update(recordId, current.switched(at: now)) }
    await settle(recordId)
  }

  static func stop(_ recordId: String, now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    do {
      guard try store.enqueueFeedAction(recordId: recordId, action: "finish", now: now) != nil else { return }
    } catch {
      return await noteReconnect(recordId, current)
    }
    await BabyTimerActivities.end(recordId, final: current?.ended(at: now), at: now)
    await settle(recordId)
  }

  private static func other(_ side: String) -> String? { side == "left" ? "right" : side == "right" ? "left" : nil }

  private static func runningSide(_ store: BabyCareStore, _ recordId: String) -> String? {
    (try? store.state())?.snapshot?.running.first { $0.recordId == recordId }?.currentSide
  }

  /// The tap couldn't be queued (no usable token): the activity says to open the app, rather than seeming to take it.
  private static func noteReconnect(_ recordId: String, _ current: BabyTimerAttributes.ContentState?) async {
    if var current {
      current.note = reconnect
      await BabyTimerActivities.update(recordId, current)
    }
    reload()
  }

  /// Send what's queued and fetch the snapshot. A feed the server no longer has running (stopped on the other phone,
  /// or a tap it refused) and that isn't still starting here ends its activity with what it showed.
  private static func settle(_ recordId: String) async {
    reload()
    let store = BabyCareStore.shared
    guard await BabyCareSyncClient.shared.refreshSnapshot(), let snapshot = (try? store.state())?.snapshot else { return reload() }
    let starting = (try? store.queuedFeedStarts()) ?? []
    if !snapshot.running.contains(where: { $0.recordId == recordId }) && !starting.contains(recordId) {
      await BabyTimerActivities.end(recordId)
    }
    reload()
  }
}
#endif
