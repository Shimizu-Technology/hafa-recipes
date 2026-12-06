import Foundation
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

// The feed timer's Live Activity (design ticket M4). Compiled into the app module and copied into the
// HafaBabyCareWidget extension at prebuild, so the app starts what the extension draws. Foundation only apart from the
// ActivityKit conformance, so the timer tests compile it on macOS (plugins/__tests__/BabyTimerTests.swift).

/// Fixed for an activity's life: the record it follows. No name, no notes (design section 3).
struct BabyTimerAttributes: Codable, Hashable {
  var recordId: String
  /// "feeding". M5 adds "sleep".
  var kind: String

  /// Everything that moves. Small, well under the 4 KB limit: two sides' totals, never the whole action list.
  struct ContentState: Codable, Hashable {
    /// The side she's on now: "left" or "right".
    var side: String
    var startedAt: Date
    /// When the current side began; the time on the other side is in the totals.
    var sideStartedAt: Date
    var leftSeconds: Double
    var rightSeconds: Double
    /// The start plus the app's "Still feeding?" threshold: past it, the activity asks instead of counting.
    var staleAt: Date
    /// Empty unless this phone's "Show baby's name" setting is on.
    var childLabel: String
    /// Set on the final content when the feed has ended.
    var endedAt: Date?
    /// "Open Håfa Baby to reconnect" when a tap couldn't be queued. Nil otherwise.
    var note: String?

    /// Seconds on each side at `date`, the current side's running time included.
    func seconds(at date: Date) -> (left: Double, right: Double) {
      let running = max(0, (endedAt ?? date).timeIntervalSince(sideStartedAt))
      return side == "left" ? (leftSeconds + running, rightSeconds) : (leftSeconds, rightSeconds + running)
    }

    /// After a Switch at `date`: the side that was running is added to its total, and the other side starts.
    func switched(at date: Date) -> ContentState {
      var next = self, (left, right) = seconds(at: date)
      next.leftSeconds = left
      next.rightSeconds = right
      next.side = side == "left" ? "right" : "left"
      next.sideStartedAt = date
      next.note = nil
      return next
    }

    /// After a Stop at `date`: the final content, which no longer counts.
    func ended(at date: Date) -> ContentState {
      var next = self, (left, right) = seconds(at: date)
      next.leftSeconds = left
      next.rightSeconds = right
      next.sideStartedAt = date
      next.endedAt = date
      next.note = nil
      return next
    }
  }
}

#if canImport(ActivityKit) && os(iOS)
extension BabyTimerAttributes: ActivityAttributes {}
#endif

/// The requests a Lock Screen or widget tap queues, in the API's own shapes (api/app/domains/baby/care_widget.py).
enum BabyTimerRequests {
  /// The app's "Still feeding?" threshold (`runningLimit` in lib/feed-reducer.ts).
  static let stillFeedingAfter: TimeInterval = 60 * 60
  /// A second tap of the same kind on the same feed this soon is a double tap, not another one.
  static let repeatWindow: TimeInterval = BabyCareShared.diaperRepeatWindow

  private static func iso(_ date: Date) -> String { ISO8601DateFormatter().string(from: date) }

  /// `CareRecordCreate` with a `FeedStart`: a running breastfeed on `side`, with its one start action.
  static func feedStart(recordId: String, actionId: String = UUID().uuidString.lowercased(), side: String, at: Date) -> BabyCareJSON {
    .object([
      "id": .string(recordId),
      "kind": .string("feeding"),
      "occurred_at": .string(iso(at)),
      "data": .object([
        "method": .string("breast"),
        "side": .string(side),
        "state": .string("running"),
        "actions": .array([.object(["id": .string(actionId), "action": .string("start"), "at": .string(iso(at)), "side": .string(side)])]),
      ]),
    ])
  }

  /// `FeedTapInput`: a Switch names the side it switches to; a finish names none. The ID goes as `action_id`.
  static func feedAction(_ action: String, side: String? = nil, actionId: String = UUID().uuidString.lowercased(), at: Date) -> BabyCareJSON {
    var body: [String: BabyCareJSON] = ["action_id": .string(actionId), "action": .string(action), "at": .string(iso(at))]
    if action == "switch", let side { body["side"] = .string(side) }
    return .object(body)
  }

  /// The content a new activity starts with.
  static func startContent(side: String, at: Date, childLabel: String = "") -> BabyTimerAttributes.ContentState {
    .init(side: side, startedAt: at, sideStartedAt: at, leftSeconds: 0, rightSeconds: 0,
          staleAt: at.addingTimeInterval(stillFeedingAfter), childLabel: childLabel, endedAt: nil, note: nil)
  }
}

/// The app's list of feeds this phone started that are running (lib/running-feed.ts `feedActivityState`), as JSON:
/// `[{record_id, side, started_at, side_started_at, left_seconds, right_seconds, stale_at, child_label}]`. An entry that
/// doesn't read is left out, which ends its activity rather than showing something wrong.
enum BabyTimerDesired {
  static func decode(_ data: Data) -> [String: BabyTimerAttributes.ContentState] {
    guard let rows = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else { return [:] }
    var desired: [String: BabyTimerAttributes.ContentState] = [:]
    for row in rows {
      guard let record = row["record_id"] as? String, !record.isEmpty, let side = row["side"] as? String, side == "left" || side == "right",
        let started = (row["started_at"] as? String).flatMap(BabyCareShared.instant),
        let sideStarted = (row["side_started_at"] as? String).flatMap(BabyCareShared.instant),
        let stale = (row["stale_at"] as? String).flatMap(BabyCareShared.instant),
        let left = row["left_seconds"] as? Double, let right = row["right_seconds"] as? Double else { continue }
      desired[record] = .init(side: side, startedAt: started, sideStartedAt: sideStarted, leftSeconds: left, rightSeconds: right,
                              staleAt: stale, childLabel: row["child_label"] as? String ?? "", endedAt: nil, note: nil)
    }
    return desired
  }
}

/// What reconciling this phone's activities with what the app says is running does, worked out without ActivityKit so
/// it can be tested. The controller (BabyTimerActivities, app only) applies it.
enum BabyTimerPlan: Equatable {
  case start(String, BabyTimerAttributes.ContentState)
  case update(String, BabyTimerAttributes.ContentState)
  case end(String)

  /// `current`: this phone's activities by record. `desired`: the feeds this phone started that are running now.
  /// `keep`: records whose start is still queued here, so the app doesn't know them yet; their activity stays.
  /// Another parent's feed never gets an activity here (stage 1): only `desired` starts one.
  static func plan(current: [String: BabyTimerAttributes.ContentState], desired: [String: BabyTimerAttributes.ContentState],
                   keep: Set<String>) -> [BabyTimerPlan] {
    var steps: [BabyTimerPlan] = []
    for record in current.keys.sorted() {
      guard let want = desired[record] else {
        if !keep.contains(record) { steps.append(.end(record)) }
        continue
      }
      // The note a tap left stays until the content itself changes.
      var compared = want
      compared.note = current[record]?.note
      if current[record] != compared { steps.append(.update(record, want)) }
    }
    for record in desired.keys.sorted() where current[record] == nil { steps.append(.start(record, desired[record]!)) }
    return steps
  }
}
