import Foundation
#if os(iOS)
import AppIntents
import WidgetKit

// Start, Switch, Stop and Undo for a breastfeed, from the medium widget and the feed Live Activity (design 2e, ticket M4).
// LiveActivityIntents run in the app's process without opening the app. The store queues the tap, the activity and widget
// redraw, and the system delivers the queued upload. The extension compiles these too because its buttons name them.

struct StartFeedIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Start a feed"
  static let description = IntentDescription("Starts a breastfeed on the side chosen, or the side to offer next.")
  static let isDiscoverable = false
  // Locked-phone taps should work without opening the app (design 2e; checked on devices in Q1).
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  /// The baby the widget drew the button for. A widget still showing another baby starts nothing.
  @Parameter(title: "Space") var spaceId: String?
  @Parameter(title: "Baby") var childId: String?
  @Parameter(title: "Generation") var generation: Int?
  /// "left" or "right" from the medium widget's side buttons. Nil (an older widget's Start feed): the side to offer next.
  @Parameter(title: "Side") var side: String?

  init() {}
  init(binding: BabyCareBinding?, side: String? = nil) {
    spaceId = binding?.spaceId
    childId = binding?.childId
    generation = binding?.generation
    self.side = side
  }

  var binding: BabyCareBinding? {
    guard let spaceId, let childId, let generation else { return nil }
    return BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation)
  }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.start(expected: binding, side: side)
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

  @Parameter(title: "Current side") var fromSide: String?
  /// The baby the medium widget drew the button for, so a Switch left showing after the widget moved to another baby
  /// queues nothing. Nil from the Lock Screen (its activity names the baby) and from a Switch archived before these.
  @Parameter(title: "Space") var spaceId: String?
  @Parameter(title: "Baby") var childId: String?
  @Parameter(title: "Generation") var generation: Int?
  /// True from the medium widget, whose Switch is drawn from the shared store rather than this phone's card. Nil from
  /// the Lock Screen and from a Switch archived before this: the card decides, as before.
  @Parameter(title: "From widget") var fromWidget: Bool?

  init() {}
  init(recordId: String, from side: String, binding: BabyCareBinding? = nil, widget: Bool = false) {
    self.recordId = recordId
    fromSide = side
    spaceId = binding?.spaceId
    childId = binding?.childId
    generation = binding?.generation
    fromWidget = widget ? true : nil
  }

  var binding: BabyCareBinding? {
    guard let spaceId, let childId, let generation else { return nil }
    return BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation)
  }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.switchSide(recordId, from: fromSide, expected: binding, widget: fromWidget == true)
    #endif
    return .result()
  }
}

/// Send the state the button promised, never a toggle against a newer card.
struct SetFeedPausedIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Pause or resume a feed"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(title: "Feed") var recordId: String
  @Parameter(title: "Pause") var pause: Bool
  @Parameter(title: "Space") var spaceId: String
  @Parameter(title: "Baby") var childId: String
  @Parameter(title: "Generation") var generation: Int

  init() {}
  init(recordId: String, pause: Bool, binding: BabyCareBinding) {
    self.recordId = recordId
    self.pause = pause
    spaceId = binding.spaceId
    childId = binding.childId
    generation = binding.generation
  }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.setPaused(recordId, pause: pause,
      expected: BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation))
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
  /// As on `SwitchFeedSideIntent`: the medium widget's baby. Nil from the Lock Screen and from a Stop archived before these.
  @Parameter(title: "Space") var spaceId: String?
  @Parameter(title: "Baby") var childId: String?
  @Parameter(title: "Generation") var generation: Int?

  init() {}
  init(recordId: String, binding: BabyCareBinding? = nil) {
    self.recordId = recordId
    spaceId = binding?.spaceId
    childId = binding?.childId
    generation = binding?.generation
  }

  var binding: BabyCareBinding? {
    guard let spaceId, let childId, let generation else { return nil }
    return BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation)
  }

  func perform() async throws -> some IntentResult {
    #if !HAFA_BABY_CARE_EXTENSION
    await BabyTimerTaps.stop(recordId, expected: binding)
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

/// What the intents do in the app's process, on the timer actor so a tap and the app's reconcile take turns.
/// WidgetKit can show the new controls as soon as perform returns.
@BabyTimerActor
enum BabyTimerTaps {
  static let reconnect = BabyCareError.reconnectRequired.errorDescription
  static let otherBaby = "Finish this feed in Håfa Baby."
  static let waiting = "Waiting to sync"

  private static func reload() { WidgetCenter.shared.reloadAllTimelines() }

  private static func label(_ store: BabyCareStore) -> String {
    guard let snapshot = (try? store.state())?.snapshot, snapshot.showChildName else { return "" }
    return snapshot.childLabel
  }

  private static func until(_ now: Date) -> Date { now.addingTimeInterval(BabyCareShared.undoShown) }

  /// A running feed on `side` (left or right), or else the side to offer next, held for Undo. Nothing when one is running already (a double tap
  /// included), the baby isn't born, or the widget can't log (signed out, or its token refused: the widget says so).
  static func start(expected: BabyCareBinding? = nil, side: String? = nil, now: Date = Date()) async {
    let store = BabyCareStore.shared
    guard let started = (try? store.enqueueFeedStart(expected: expected, side: side, now: now)) ?? nil else { return reload() }
    let tap = started.tap
    let attributes = BabyTimerAttributes(recordId: started.recordId, kind: "feeding", spaceId: tap.spaceId, childId: tap.childId, generation: tap.generation)
    let fresh = BabyTimerRequests.startContent(side: started.side, at: now, childLabel: label(store))
    await BabyTimerActivities.start(attributes, fresh.undoable(tap.id, action: "start", until: until(now), before: fresh))
    reload()
    await BabyTimerBackgroundDelivery.shared.schedule()
  }

  /// `expected` is the baby the medium widget drew the Switch for; the Lock Screen's activity names its own. `widget`:
  /// the tap came from the medium widget (`BabyTimerRequests.switchPlan`).
  static func switchSide(_ recordId: String, from displayed: String?, expected: BabyCareBinding? = nil, widget: Bool = false,
                         now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    if current?.endedAt != nil { return }
    guard let binding = feedBinding(recordId, expected) else { return reload() }
    // The feed as the widget drew it, with its Start, Switch and Pause taps from here: with no card on this phone, and
    // for the widget's own Switch, which may be drawn from a newer side than the card's.
    let drawn = current == nil || widget ? (try? store.runningFeed(now: now)) ?? nil : nil
    guard let plan = BabyTimerRequests.switchPlan(recordId: recordId, displayed: displayed, card: current, drawn: drawn,
                                                  widget: widget, at: now) else { return reload() }
    let tap: BabyCarePendingTap?
    do {
      tap = try store.enqueueFeedAction(recordId: recordId, action: "switch", side: plan.side, sideBefore: plan.card?.side,
                                        expected: binding, now: now)
    } catch BabyCareError.notBorn {
      return reload()
    } catch BabyCareError.wrongBinding {
      return await noteOtherBaby(recordId, current)
    } catch {
      return await noteReconnect(recordId, current)
    }
    guard let tap else { return }
    if let before = plan.card {
      await BabyTimerActivities.update(recordId, before.switched(at: now).undoable(tap.id, action: "switch", until: until(now), before: before))
    }
    reload()
    await BabyTimerBackgroundDelivery.shared.schedule()
  }

  static func setPaused(_ recordId: String, pause: Bool, expected: BabyCareBinding, now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    if let live = BabyTimerActivities.binding(for: recordId), live != expected { return reload() }
    if let current, current.endedAt != nil || current.isPaused == pause { return reload() }
    do {
      guard try store.enqueueFeedAction(recordId: recordId, action: pause ? "pause" : "resume",
        sideBefore: current?.side, expected: expected, now: now) != nil else { return reload() }
    } catch BabyCareError.notBorn {
      return reload()
    } catch BabyCareError.wrongBinding {
      return await noteOtherBaby(recordId, current)
    } catch {
      return await noteReconnect(recordId, current)
    }
    if let current {
      await BabyTimerActivities.update(recordId, current.settingPaused(pause, at: now))
    }
    reload()
    // Resume and Stop must be available immediately, even during a short break.
    await BabyTimerBackgroundDelivery.shared.schedule()
  }

  /// The activity shows the ended feed with Undo; it ends once the Undo has run out and the Stop has gone.
  static func stop(_ recordId: String, expected: BabyCareBinding? = nil, now: Date = Date()) async {
    let store = BabyCareStore.shared, current = BabyTimerActivities.state(for: recordId)
    if current?.endedAt != nil { return }
    guard let binding = feedBinding(recordId, expected) else { return reload() }
    let tap: BabyCarePendingTap?
    do {
      tap = try store.enqueueFeedAction(recordId: recordId, action: "finish", sideBefore: current?.side,
                                        expected: binding, now: now)
    } catch BabyCareError.notBorn {
      return reload()
    } catch BabyCareError.wrongBinding {
      return await noteOtherBaby(recordId, current)
    } catch {
      return await noteReconnect(recordId, current)
    }
    guard let tap else { return }
    if let current {
      await BabyTimerActivities.update(recordId, current.ended(at: now).undoable(tap.id, action: "finish", until: until(now), before: current))
    }
    reload()
    await BabyTimerBackgroundDelivery.shared.schedule()
  }

  /// Takes the tap back while it's still held: an undone Start ends its activity at once, an undone Switch or Stop puts
  /// the feed back as the taps left make it. Too late (it has gone to the API), the activity says to fix it in the app.
  static func undo(_ tapId: String) async {
    let store = BabyCareStore.shared
    // The queue as the card was drawn from, before the Undo takes this tap out of it.
    let queued = (try? store.pending()) ?? []
    guard let taken = await BabyTimerBackgroundDelivery.shared.cancel(tapId), let tap = taken.first else {
      if let record = BabyTimerActivities.recordOffering(tapId), var current = BabyTimerActivities.state(for: record) {
        current.undo = nil
        current.note = BabyCareShared.feedUndoTooLate
        await BabyTimerActivities.update(record, current)
      }
      return reload()
    }
    if let start = tap.feedStart {
      await BabyTimerActivities.end(start.recordId, immediately: true)
    } else if let action = tap.feedAction, let current = BabyTimerActivities.state(for: action.recordId) {
      // Worked out again from the taps left, so an older tap's Undo (from the widget) doesn't leave its change on the
      // card for the next Undo to bring back (#954).
      let applied = queued.filter { $0.identity == tap.identity && $0.feedAction?.recordId == action.recordId }
      await BabyTimerActivities.update(action.recordId, current.undoing(tapId, applied: applied))
      // A completion can land while ActivityKit is updating the restored card.
      if action.action == "finish", (try? store.feedTaps().contains { $0.actionId == action.actionId && !$0.queued }) == true {
        await settle(action.recordId, fetched: false)
      }
    }
    reload()
    await BabyTimerBackgroundDelivery.shared.schedule()
  }

  /// The baby a Switch or Stop is for: the feed's activity's, else the one the widget drew the button for. `.some(nil)`
  /// when neither names one (an older widget's tap); nil, so nothing is queued, when the two disagree.
  private static func feedBinding(_ recordId: String, _ expected: BabyCareBinding?) -> BabyCareBinding?? {
    let live = BabyTimerActivities.binding(for: recordId)
    if let live, let expected, live != expected { return nil }
    return .some(live ?? expected)
  }

  /// The tap couldn't be queued (no usable token): the activity says to open the app, rather than seeming to take it.
  private static func noteReconnect(_ recordId: String, _ current: BabyTimerAttributes.ContentState?) async {
    if var current {
      current.note = reconnect
      await BabyTimerActivities.update(recordId, current)
    }
    reload()
  }

  /// The card is for a baby the widget isn't set up for (the app moved the widget to another baby): nothing is queued,
  /// and the card says to finish it in the app rather than seeming to stop it.
  private static func noteOtherBaby(_ recordId: String, _ current: BabyTimerAttributes.ContentState?) async {
    if var current {
      current.note = otherBaby
      await BabyTimerActivities.update(recordId, current)
    }
    reload()
  }

  /// A token the API revoked ends every card (the family may be gone);
  /// one refused says to reconnect. An Undo that's run out goes (a stopped feed's activity ends, showing the feed for a
  /// while). A feed the server no longer has running (stopped on the other phone, or a tap it refused) with nothing from
  /// here still queued ends, at its real end when the snapshot knows it, and at once for a baby no longer born.
  static func settle(_ recordId: String, fetched: Bool) async {
    let store = BabyCareStore.shared
    defer { reload() }
    let state = try? store.state()
    if BabyTimerPlan.revoked(state) { return await BabyTimerActivities.endAll() }
    guard var current = BabyTimerActivities.state(for: recordId) else { return }
    let clock = BabyCareInstant.now(), now = clock.date
    if let state, let session = state.session, BabyTimerActivities.binding(for: recordId) == session.binding,
      let stop = BabyCareStore.sent(state, session, now: now).last(where: { $0.recordId == recordId && $0.action == "finish" }) {
      // A successful Stop can arrive after Undo restored the running card.
      return await BabyTimerActivities.end(recordId, at: stop.actionAt.flatMap(BabyCareShared.instant) ?? now)
    }
    // A newer tap's Undo is still open: its own intent settles it. Asked of the queue on the phone's own clock (#954),
    // so a clock set back can't leave a sent Stop's card stuck on its Undo; the card's own time only if it can't be read.
    if current.undoHeld(in: try? store.pending(), at: clock) ?? current.undoOpen(at: now) { return }
    let read = try? store.feedTaps()
    if current.endedAt != nil {
      // Still queued (offline): the card stays stopped, saying so, and the app's reconcile ends it once the Stop goes.
      // Refused by the API while the fresh snapshot still shows the feed running: the card runs again. A queue that
      // couldn't be read decides nothing. Otherwise it ends.
      switch BabyTimerPlan.afterStop(read, recordId: recordId, fetched: fetched, snapshot: state?.snapshot) {
      case nil: return
      case .end?: return await BabyTimerActivities.end(recordId, final: current)
      case .restore?: return await BabyTimerActivities.update(recordId, current.running())
      case .wait?:
        current.undo = nil
        current.note = waiting
        return await BabyTimerActivities.update(recordId, current)
      }
    }
    let note = state?.requiresReconnect == true ? reconnect : current.note
    if current.undo != nil || current.note != note {
      current.undo = nil
      current.note = note
      await BabyTimerActivities.update(recordId, current)
    }
    // A queue that couldn't be read counts as queued: a Start still waiting to go mustn't have its card ended.
    let queued = read.map { $0.contains { $0.recordId == recordId && $0.queued } } ?? true
    if fetched, let snapshot = state?.snapshot, !queued, !snapshot.running.contains(where: { $0.recordId == recordId }) {
      // Its watcher takes the registration back.
      return await BabyTimerActivities.end(recordId, at: BabyTimerRequests.endedAt(of: recordId, in: snapshot) ?? now, immediately: !snapshot.isBorn)
    }
    await BabyTimerPushTokens.tapSent(recordId)
  }
}
#endif
#endif

#if !HAFA_BABY_CARE_EXTENSION
enum BabyTimerIntentDelivery {
  // Used only outside perform() when an upload couldn't be scheduled. The POST gets its own budget.
  static func send(held: Bool, client: BabyCareSyncClient = .shared,
                   wait: @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) async -> Bool {
    do {
      if held { try await wait(.seconds(BabyCareShared.undoShown + 0.5)) }
      try Task.checkCancellation()
    } catch { return false }
    guard await within(.seconds(8), work: {
      _ = await client.flushPending()
      return !Task.isCancelled
    }) else { return false }
    return await refresh(client: client)
  }

  static func refresh(client: BabyCareSyncClient = .shared) async -> Bool {
    await within(.seconds(2)) { await client.fetchSnapshot() }
  }

  private static func within(_ limit: Duration, work: @escaping @Sendable () async -> Bool) async -> Bool {
    await withTaskGroup(of: Bool.self) { tasks in
      tasks.addTask(operation: work)
      tasks.addTask {
        try? await Task.sleep(for: limit)
        return false
      }
      let fetched = await tasks.next() ?? false
      tasks.cancelAll()
      return fetched
    }
  }
}
#endif
