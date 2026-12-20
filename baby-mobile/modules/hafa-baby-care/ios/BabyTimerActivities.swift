import ActivityKit
import WidgetKit
import Foundation

/// One actor for every feed-activity change in the app's process: the app's reconcile and the Lock Screen intents (which
/// iOS may run at the same time) take turns between awaits. An actor can run other work at each await, so anything that
/// depends on the session (a start) reads it again after waiting.
@globalActor actor BabyTimerActor {
  static let shared = BabyTimerActor()
}

/// The app's side of the feed Live Activity. ActivityKit starts activities only in the app's process, so this lives in
/// the module and never in the extension: it starts one for a feed this phone started, updates it from syncs and Lock
/// Screen taps, and ends it when the feed ends here or on another phone (seen at the next sync).
@BabyTimerActor
enum BabyTimerActivities {
  /// False when she's turned Live Activities off for Håfa Baby. Nothing starts then; the feed itself is unaffected.
  static var enabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

  private static func live() -> [Activity<BabyTimerAttributes>] {
    Activity<BabyTimerAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
  }

  /// Every live activity for the record: normally one, but a race outside this process (or an older build) could leave two.
  private static func all(for recordId: String) -> [Activity<BabyTimerAttributes>] {
    live().filter { $0.attributes.recordId == recordId }
  }

  static func activity(for recordId: String) -> Activity<BabyTimerAttributes>? { all(for: recordId).first }

  /// The space, baby and generation a record's activity is for: a Lock Screen tap is checked against the care binding.
  static func binding(for recordId: String) -> BabyCareBinding? {
    activity(for: recordId).map { BabyCareBinding(spaceId: $0.attributes.spaceId, childId: $0.attributes.childId, generation: $0.attributes.generation) }
  }

  /// The record whose activity offers Undo of `tapId`.
  static func recordOffering(_ tapId: String) -> String? {
    live().first { $0.content.state.undo?.tapId == tapId }?.attributes.recordId
  }

  /// Use the Undo deadline or the running or paused feed's refresh deadline.
  private static func content(_ state: BabyTimerAttributes.ContentState) -> ActivityContent<BabyTimerAttributes.ContentState> {
    ActivityContent(state: state, staleDate: state.activityStaleDate)
  }

  /// Starts one, or updates the one there. False when Live Activities are off or the system refused.
  @discardableResult
  static func start(_ attributes: BabyTimerAttributes, _ state: BabyTimerAttributes.ContentState) async -> Bool {
    if activity(for: attributes.recordId) != nil {
      await update(attributes.recordId, state)
      return true
    }
    guard enabled else { return false }
    do {
      try request(attributes, state)
      BabyTimerPushTokens.watch()
      return true
    } catch {
      return false
    }
  }

  /// With a push token, so the API can update the card while the phone is locked. The card matters more than its pushes:
  /// if the system won't give it a token, it starts without one, as before.
  private static func request(_ attributes: BabyTimerAttributes, _ state: BabyTimerAttributes.ContentState) throws {
    do { _ = try Activity.request(attributes: attributes, content: content(state), pushType: .token) }
    catch { _ = try Activity.request(attributes: attributes, content: content(state), pushType: nil) }
  }

  static func update(_ recordId: String, _ state: BabyTimerAttributes.ContentState) async {
    for activity in all(for: recordId) { await activity.update(content(state)) }
  }

  /// The current content, as the views draw it, for a tap to build on.
  static func state(for recordId: String) -> BabyTimerAttributes.ContentState? { activity(for: recordId)?.content.state }

  /// Ends every activity for the record with its last content, so the Lock Screen shows the finished feed for
  /// `endedShown`. `endedAt` is when the feed ended, if known (on the other phone, say); otherwise `date`. An Undo of a
  /// Start, a purge, sign-out, or a baby no longer born ends at once.
  static func end(_ recordId: String, final: BabyTimerAttributes.ContentState? = nil, at date: Date = Date(), immediately: Bool = false) async {
    // Ended here, so the app may start it again (an Undo of Done) without asking the API. Its token stops being followed
    // first, so one handed over before the end lands can't register it again.
    let ending = all(for: recordId)
    let card = ending.first.map { BabyCareBinding(spaceId: $0.attributes.spaceId, childId: $0.attributes.childId, generation: $0.attributes.generation) }
    let taking = await BabyLiveActivityRegistrar.shared.endingHere(recordId, activities: BabyTimerPushTokens.stop(ending), binding: card)
    for activity in ending {
      let last = (final ?? (activity.content.state.endedAt == nil ? activity.content.state.ended(at: date) : activity.content.state)).finished()
      let policy: ActivityUIDismissalPolicy = immediately ? .immediate : .after((last.endedAt ?? date).addingTimeInterval(BabyTimerRequests.endedShown))
      await activity.end(ActivityContent(state: last, staleDate: nil), dismissalPolicy: policy)
    }
    // A registration an earlier launch made, taken back now: a Lock Screen tap's time lasts until it lands, or briefly.
    if let taking { await waitBriefly(for: taking, seconds: 3) }
  }

  /// Sign-out, an erase, another account on this phone, or a token the API revoked: every activity goes at once.
  static func endAll() async {
    await BabyLiveActivityRegistrar.shared.endingAll(BabyTimerPushTokens.stop(Activity<BabyTimerAttributes>.activities))
    for activity in Activity<BabyTimerAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
  }

  /// A lost family (or an older generation of it) or a removed baby: its timers go at once.
  static func endWhere(_ matches: @Sendable (BabyTimerAttributes) -> Bool) async {
    let ending = Activity<BabyTimerAttributes>.activities.filter { matches($0.attributes) }
    // As `end` does, for each of its records.
    for recordId in Set(ending.map(\.attributes.recordId)) {
      await BabyLiveActivityRegistrar.shared.endingHere(recordId, activities: BabyTimerPushTokens.stop(ending.filter { $0.attributes.recordId == recordId }))
    }
    for activity in ending { await activity.end(nil, dismissalPolicy: .immediate) }
  }

  /// The app's view of which feeds this phone started are running, applied: see BabyTimerPlan. Records with a tap from
  /// here the app's rows don't have yet stay as this phone drew it. The taps are read here, on the actor, with the
  /// activities: read before it, an intent landing in between would have its Undo card overwritten or its new card ended.
  /// A queue that can't be read changes nothing (it isn't an empty one). A revoked token ends every card. Each start
  /// checks the session again, since the actor lets a sign-out run while this one waits. False when the work isn't all
  /// done (a start refused or skipped, or a waiting tap held a change back), so the app sends the list again.
  @discardableResult
  static func reconcile(_ desired: BabyTimerDesired, store: BabyCareStore = .shared) async -> Bool {
    defer { BabyTimerPushTokens.watch() }
    if let owner = desired.owner {
      do {
        if try store.localStarts(desired.local, owner: owner, projections: desired.projections, observed: desired.observed) {
          WidgetCenter.shared.reloadAllTimelines()
        }
      } catch { return false }
    }
    guard let taps = try? store.feedTaps() else { return false }
    if BabyTimerPlan.revoked(try? store.state()) {
      await endAll()
      // Done only if the app asked for no cards: otherwise its list wasn't applied, and it's sent again later.
      return desired.feeds.isEmpty
    }
    let current = Dictionary(live().map { ($0.attributes.recordId, $0.content.state) }, uniquingKeysWith: { first, _ in first })
    let included = Set(desired.projections.flatMap(\.included))
    let keep = BabyTimerPlan.held(taps: taps, feeds: desired.feeds, known: desired.known, included: included)
    try? store.updatePushedCards { $0.formIntersection(Set(current.keys).union(desired.feeds.keys)) }
    var done = !BabyTimerPlan.blocked(current: current, feeds: desired.feeds, keep: keep)
    for step in BabyTimerPlan.plan(current: current, feeds: desired.feeds, keep: keep) {
      switch step {
      case .start(let attributes, let state):
        guard await BabyLiveActivityRegistrar.shared.mayStart(attributes.recordId),
          // A Lock Screen tap may have landed while that waited (a Stop, say): the card stays as the tap left it.
          let latest = try? store.feedTaps(),
          !BabyTimerPlan.held(taps: latest, feeds: desired.feeds, known: desired.known, included: included).contains(attributes.recordId),
          BabyTimerPlan.startable(attributes, state: try? store.state()), await start(attributes, state) else {
          done = false
          continue
        }
      case .update(let record, let state): await update(record, state)
      case .end(let record): await end(record)
      }
    }
    return done
  }
}
