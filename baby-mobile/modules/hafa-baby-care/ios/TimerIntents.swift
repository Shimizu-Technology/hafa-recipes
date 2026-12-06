import AppIntents
import Foundation
import WidgetKit
#if !HAFA_BABY_CARE_EXTENSION
import UIKit
#endif

// Start, Switch, Stop and Undo for a breastfeed, from the medium widget and the feed Live Activity (design 2e, ticket M4).
// LiveActivityIntents run in the app's process, launched in the background without opening the app, so perform() is
// plain Swift: the store queues the tap (held for Undo, exactly once, in order, for this account), the activity and the
// widget redraw, and perform() returns. The send follows once the Undo has run out. The extension compiles these too,
// because its buttons name them, with HAFA_BABY_CARE_EXTENSION set; perform() never runs there.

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

/// "Undo" on the Live Activity and the medium widget for `BabyCareShared.undoShown` after a Start, Switch or Stop.
struct UndoFeedTapIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Undo the feed tap"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(title: "Tap")
  var tapId: String

  init() {}
  init(tapId: String) { self.tapId = tapId }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.undo(tapId)
    #endif
    return .result()
  }
}

#if !HAFA_BABY_CARE_EXTENSION
/// So the app's App Intents metadata includes these from this module, which is a static framework.
public struct HafaBabyCareIntents: AppIntentsPackage {}

/// What the intents do in the app's process. Each returns as soon as the tap is queued and drawn (#938: a tap redraws
/// at once); `afterHold` sends it once its Undo has run out.
enum BabyTimerTaps {
  static let reconnect = BabyCareError.reconnectRequired.errorDescription
  static let tooLate = "Too late to undo. Fix it in Håfa Baby."

  private static func reload() { WidgetCenter.shared.reloadAllTimelines() }

  private static func label(_ store: BabyCareStore) -> String {
    guard let snapshot = (try? store.state())?.snapshot, snapshot.showChildName else { return "" }
    return snapshot.childLabel
  }

  private static func until(_ now: Date) -> Date { now.addingTimeInterval(BabyCareShared.undoShown) }

  /// A running feed on the side to offer next, held for Undo. Nothing when one is running already (a double tap
  /// included), the baby isn't born, or the widget can't log (signed out, or its token refused: the widget says so).
  static func start(now: Date = Date()) async {
    let store = BabyCareStore.shared
    guard let started = (try? store.enqueueFeedStart(now: now)) ?? nil else { return reload() }
    let tap = started.tap
    let attributes = BabyTimerAttributes(recordId: started.recordId, kind: "feeding", spaceId: tap.spaceId, childId: tap.childId, generation: tap.generation)
    let fresh = BabyTimerRequests.startContent(side: started.side, at: now, childLabel: label(store))
    await BabyTimerActivities.start(attributes, fresh.undoable(tap.id, action: "start", until: until(now), before: fresh))
    reload()
    afterHold(started.recordId)
  }

  static func switchSide(_ recordId: String, now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    if current?.endedAt != nil { return }
    let side = current.map { other($0.side) } ?? runningSide(store, recordId).flatMap(other)
    guard let side else { return reload() }
    let tap: BabyCarePendingTap?
    do {
      tap = try store.enqueueFeedAction(recordId: recordId, action: "switch", side: side, now: now)
    } catch BabyCareError.notBorn {
      return reload()
    } catch {
      return await noteReconnect(recordId, current)
    }
    guard let tap else { return }
    if let current {
      await BabyTimerActivities.update(recordId, current.switched(at: now).undoable(tap.id, action: "switch", until: until(now), before: current))
    }
    reload()
    afterHold(recordId)
  }

  /// The activity shows the ended feed with Undo; it ends once the Undo has run out and the Stop has gone.
  static func stop(_ recordId: String, now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    if current?.endedAt != nil { return }
    let tap: BabyCarePendingTap?
    do {
      tap = try store.enqueueFeedAction(recordId: recordId, action: "finish", now: now)
    } catch BabyCareError.notBorn {
      return reload()
    } catch {
      return await noteReconnect(recordId, current)
    }
    guard let tap else { return }
    if let current {
      await BabyTimerActivities.update(recordId, current.ended(at: now).undoable(tap.id, action: "finish", until: until(now), before: current))
    }
    reload()
    afterHold(recordId)
  }

  /// Takes the tap back while it's still held: an undone Start ends its activity at once, an undone Switch or Stop puts
  /// the feed back as it was. Too late (it has gone to the API), the activity says to fix it in the app.
  static func undo(_ tapId: String, now: Date = Date()) async {
    let store = BabyCareStore.shared
    guard let taken = (try? store.undoFeedTap(id: tapId, now: now)) ?? nil, let tap = taken.first else {
      if let record = BabyTimerActivities.recordOffering(tapId), var current = BabyTimerActivities.state(for: record) {
        current.undo = nil
        current.note = tooLate
        await BabyTimerActivities.update(record, current)
      }
      return reload()
    }
    if let start = tap.feedStart {
      await BabyTimerActivities.end(start.recordId, immediately: true)
    } else if let action = tap.feedAction, let current = BabyTimerActivities.state(for: action.recordId), current.undo?.tapId == tapId {
      await BabyTimerActivities.update(action.recordId, current.restored())
    }
    reload()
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

  /// Once the hold is over: send, then settle the activity. Asks iOS for the few seconds this takes, since the app was
  /// launched in the background just for the tap. If iOS stops it early, the tap waits in the queue for the widget's
  /// timeline or the app, and the activity's Undo has gone stale on its own.
  private static func afterHold(_ recordId: String) {
    Task.detached {
      let background = await BackgroundTime.begin()
      try? await Task.sleep(nanoseconds: UInt64((BabyCareShared.undoShown + 0.5) * 1_000_000_000))
      await settle(recordId)
      await background.end()
    }
  }

  /// Send what's queued and fetch the snapshot, then: an Undo that's run out goes (a stopped feed's activity ends,
  /// showing the feed for a while), and a feed the server no longer has running (stopped on the other phone, or a tap it
  /// refused) with nothing from here still queued ends with what it showed.
  private static func settle(_ recordId: String) async {
    let store = BabyCareStore.shared
    let fetched = await BabyCareSyncClient.shared.refreshSnapshot()
    defer { reload() }
    guard var current = BabyTimerActivities.state(for: recordId) else { return }
    let now = Date()
    // A newer tap's Undo is still open: its own afterHold settles it.
    if current.undoOpen(at: now) { return }
    if current.endedAt != nil { return await BabyTimerActivities.end(recordId, final: current) }
    if current.undo != nil {
      current.undo = nil
      await BabyTimerActivities.update(recordId, current)
    }
    let queued = ((try? store.feedTaps()) ?? []).contains { $0.recordId == recordId && $0.queued }
    if fetched, let snapshot = (try? store.state())?.snapshot, !queued, !snapshot.running.contains(where: { $0.recordId == recordId }) {
      await BabyTimerActivities.end(recordId)
    }
  }
}

/// Background time from iOS for one tap's send. Ends itself if iOS calls time first.
@MainActor
private final class BackgroundTime {
  private var identifier = UIBackgroundTaskIdentifier.invalid

  static func begin() -> BackgroundTime {
    let time = BackgroundTime()
    // iOS calls this on the main thread.
    time.identifier = UIApplication.shared.beginBackgroundTask(withName: "Håfa Baby feed tap") { MainActor.assumeIsolated { time.end() } }
    return time
  }

  func end() {
    guard identifier != .invalid else { return }
    UIApplication.shared.endBackgroundTask(identifier)
    identifier = .invalid
  }
}
#endif
