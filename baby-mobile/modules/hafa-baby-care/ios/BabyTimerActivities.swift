import ActivityKit
import Foundation

/// The app's side of the feed Live Activity. ActivityKit starts activities only in the app's process, so this lives in
/// the module and never in the extension: it starts one for a feed this phone started, updates it from syncs and Lock
/// Screen taps, and ends it when the feed ends here or on another phone (seen at the next sync).
enum BabyTimerActivities {
  /// False when she's turned Live Activities off for Håfa Baby. Nothing starts then; the feed itself is unaffected.
  static var enabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

  private static func live() -> [Activity<BabyTimerAttributes>] {
    Activity<BabyTimerAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
  }

  static func activity(for recordId: String) -> Activity<BabyTimerAttributes>? {
    live().first { $0.attributes.recordId == recordId }
  }

  /// The system marks it stale when its Undo runs out, and past `staleAt` while running, where the views ask "Still
  /// feeding?". An ended one with no Undo isn't stale.
  private static func content(_ state: BabyTimerAttributes.ContentState) -> ActivityContent<BabyTimerAttributes.ContentState> {
    ActivityContent(state: state, staleDate: state.undo?.until ?? (state.endedAt == nil ? state.staleAt : nil))
  }

  /// Starts one, or updates the one there. False when Live Activities are off or the system refused.
  @discardableResult
  static func start(_ attributes: BabyTimerAttributes, _ state: BabyTimerAttributes.ContentState) async -> Bool {
    if let existing = activity(for: attributes.recordId) {
      await existing.update(content(state))
      return true
    }
    guard enabled else { return false }
    do {
      _ = try Activity.request(attributes: attributes, content: content(state), pushType: nil)
      return true
    } catch {
      return false
    }
  }

  static func update(_ recordId: String, _ state: BabyTimerAttributes.ContentState) async {
    await activity(for: recordId)?.update(content(state))
  }

  /// The record whose activity offers Undo of `tapId`.
  static func recordOffering(_ tapId: String) -> String? {
    live().first { $0.content.state.undo?.tapId == tapId }?.attributes.recordId
  }

  /// The current content, as the views draw it, for a tap to build on.
  static func state(for recordId: String) -> BabyTimerAttributes.ContentState? { activity(for: recordId)?.content.state }

  /// Ends it with its last content, so the Lock Screen shows the finished feed for `endedShown`. An Undo of a Start, a
  /// purge or sign-out ends at once.
  static func end(_ recordId: String, final: BabyTimerAttributes.ContentState? = nil, at date: Date = Date(), immediately: Bool = false) async {
    guard let activity = activity(for: recordId) else { return }
    var last = final ?? (activity.content.state.endedAt == nil ? activity.content.state.ended(at: date) : activity.content.state)
    last.undo = nil
    let policy: ActivityUIDismissalPolicy = immediately ? .immediate : .after((last.endedAt ?? date).addingTimeInterval(BabyTimerRequests.endedShown))
    await activity.end(ActivityContent(state: last, staleDate: nil), dismissalPolicy: policy)
  }

  /// Sign-out, an erase, or another account on this phone: every activity goes at once.
  static func endAll() async {
    for activity in Activity<BabyTimerAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
  }

  /// A lost family (or an older generation of it) or a removed baby: its timers go at once.
  static func endWhere(_ matches: (BabyTimerAttributes) -> Bool) async {
    for activity in Activity<BabyTimerAttributes>.activities where matches(activity.attributes) {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  /// The app's view of which feeds this phone started are running, applied: see BabyTimerPlan. Records with a tap from
  /// here the app's rows don't have yet stay as this phone drew them.
  static func reconcile(_ desired: (feeds: [String: BabyTimerWanted], known: Set<String>), taps: [BabyTimerTap]) async {
    let current = Dictionary(live().map { ($0.attributes.recordId, $0.content.state) }, uniquingKeysWith: { first, _ in first })
    let keep = BabyTimerPlan.held(taps: taps, feeds: desired.feeds, known: desired.known)
    for step in BabyTimerPlan.plan(current: current, feeds: desired.feeds, keep: keep) {
      switch step {
      case .start(let attributes, let state): await start(attributes, state)
      case .update(let record, let state): await update(record, state)
      case .end(let record): await end(record)
      }
    }
  }
}
