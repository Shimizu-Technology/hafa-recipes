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

  /// Past `staleAt`, the system marks it stale and the views ask "Still feeding?". An ended one isn't stale.
  private static func content(_ state: BabyTimerAttributes.ContentState) -> ActivityContent<BabyTimerAttributes.ContentState> {
    ActivityContent(state: state, staleDate: state.endedAt == nil ? state.staleAt : nil)
  }

  /// Starts one for `recordId`, or updates the one there. False when Live Activities are off or the system refused.
  @discardableResult
  static func start(_ recordId: String, _ state: BabyTimerAttributes.ContentState) async -> Bool {
    if let existing = activity(for: recordId) {
      await existing.update(content(state))
      return true
    }
    guard enabled else { return false }
    do {
      _ = try Activity.request(attributes: BabyTimerAttributes(recordId: recordId, kind: "feeding"), content: content(state), pushType: nil)
      return true
    } catch {
      return false
    }
  }

  static func update(_ recordId: String, _ state: BabyTimerAttributes.ContentState) async {
    await activity(for: recordId)?.update(content(state))
  }

  /// The current content, as the views draw it, for a tap to build on.
  static func state(for recordId: String) -> BabyTimerAttributes.ContentState? { activity(for: recordId)?.content.state }

  /// Ends it with its last content, so the Lock Screen shows the finished feed for a while. Sign-out ends at once.
  static func end(_ recordId: String, final: BabyTimerAttributes.ContentState? = nil, at date: Date = Date(), immediately: Bool = false) async {
    guard let activity = activity(for: recordId) else { return }
    let last = final ?? activity.content.state.ended(at: date)
    await activity.end(content(last), dismissalPolicy: immediately ? .immediate : .default)
  }

  /// Sign-out, an erase, or another account on this phone: every activity goes at once.
  static func endAll() async {
    for activity in Activity<BabyTimerAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
  }

  /// The app's view of which feeds this phone started are running, applied: see BabyTimerPlan.
  static func reconcile(desired: [String: BabyTimerAttributes.ContentState], keep: Set<String>) async {
    let current = Dictionary(live().map { ($0.attributes.recordId, $0.content.state) }, uniquingKeysWith: { first, _ in first })
    for step in BabyTimerPlan.plan(current: current, desired: desired, keep: keep) {
      switch step {
      case .start(let record, let state): await start(record, state)
      case .update(let record, let state): await update(record, state)
      case .end(let record): await end(record)
      }
    }
  }
}
