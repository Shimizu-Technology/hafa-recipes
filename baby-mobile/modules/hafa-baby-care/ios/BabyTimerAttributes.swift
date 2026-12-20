import Foundation
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

// The feed timer's Live Activity (design ticket M4). Compiled into the app module and copied into the
// HafaBabyCareWidget extension at prebuild, so the app starts what the extension draws. Foundation only apart from the
// ActivityKit conformance, so the timer tests compile it on macOS (plugins/__tests__/BabyTimerTests.swift).

/// Fixed for an activity's life: the record it follows, and the space, baby and generation it belongs to, so purging a
/// family or dropping a baby ends its timers. IDs only: no name, no notes (design section 3).
struct BabyTimerAttributes: Codable, Hashable {
  var recordId: String
  /// "feeding". M5 adds "sleep".
  var kind: String
  var spaceId: String
  var childId: String
  var generation: Int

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
    /// A Start, Switch or Stop tapped here moments ago, still held on this phone: "Feed stopped · Undo" until `until`.
    var undo: Undo? = nil
    // Nil on older cards. While paused both totals are closed and sideStartedAt is the pause instant.
    var paused: Bool? = nil
    /// True on content this phone wrote, whose empty `childLabel` means her setting is off. A push never carries a name or
    /// this, so its card takes the name from this phone instead (`named`).
    var labelled: Bool? = nil
    var isPaused: Bool { paused == true && endedAt == nil }
    var activityStaleDate: Date? {
      if let undo { return undo.until }
      guard endedAt == nil else { return nil }
      return isPaused ? sideStartedAt.addingTimeInterval(30 * 60) : staleAt
    }
    var activeStart: Date { sideStartedAt.addingTimeInterval(-leftSeconds - rightSeconds) }
    var activeSeconds: Double { leftSeconds + rightSeconds }

    /// This content as the card shows it. A push replaces the whole content and has no name, so one it wrote shows the name
    /// in this phone's own snapshot: there only while her setting is on, and only for that snapshot's baby.
    func named(for card: BabyTimerAttributes, from state: @autoclosure () -> BabyCareState?) -> ContentState {
      guard labelled != true, childLabel.isEmpty, let snapshot = state()?.snapshot, snapshot.showChildName,
        snapshot.binding == BabyCareBinding(spaceId: card.spaceId, childId: card.childId, generation: card.generation) else { return self }
      var next = self
      next.childLabel = snapshot.childLabel
      return next
    }

    /// What a held tap changed, so Undo puts it back exactly: the tap, and the moving fields from before it.
    struct Undo: Codable, Hashable {
      var tapId: String
      /// "start", "switch" or "finish".
      var action: String
      var until: Date
      var side: String
      var sideStartedAt: Date
      var leftSeconds: Double
      var rightSeconds: Double
      var paused: Bool?
      var staleAt: Date?
    }

    /// Seconds on each side at `date`, the current side's running time included.
    func seconds(at date: Date) -> (left: Double, right: Double) {
      let running = paused == true ? 0 : max(0, (endedAt ?? date).timeIntervalSince(sideStartedAt))
      return side == "left" ? (leftSeconds + running, rightSeconds) : (leftSeconds, rightSeconds + running)
    }

    func settingPaused(_ pause: Bool, at date: Date) -> ContentState {
      guard endedAt == nil, pause != isPaused else { return self }
      var next = self
      (next.leftSeconds, next.rightSeconds) = seconds(at: date)
      next.paused = pause ? true : nil
      next.sideStartedAt = date
      next.staleAt = next.activeStart.addingTimeInterval(BabyTimerRequests.stillFeedingAfter)
      next.note = nil
      next.undo = nil
      return next
    }

    /// After a Switch at `date`: the side that was running is added to its total, and the other side starts.
    func switched(at date: Date) -> ContentState {
      guard !isPaused, endedAt == nil else { return self }
      var next = self, (left, right) = seconds(at: date)
      next.leftSeconds = left
      next.rightSeconds = right
      next.side = side == "left" ? "right" : "left"
      next.sideStartedAt = date
      next.note = nil
      next.undo = nil
      return next
    }

    /// This card brought to the feed as the widget drew it, after another parent's Switch or Resume this phone's card
    /// hasn't had: the time so far stays on the card's side, and the drawn side runs from `date`. The next snapshot or the
    /// app's reconcile puts in the real totals.
    /// Only for a running drawn feed (a paused one has no Switch), so the card is resumed if it was paused here.
    func reconciled(side drawn: String?, at date: Date) -> ContentState {
      guard endedAt == nil else { return self }
      let next = settingPaused(false, at: date)
      guard let drawn, drawn != next.side else { return next }
      return next.switched(at: date)
    }

    /// After a Stop at `date`: the final content, which no longer counts.
    func ended(at date: Date) -> ContentState {
      var next = self, (left, right) = seconds(at: date)
      next.leftSeconds = left
      next.rightSeconds = right
      next.sideStartedAt = date
      next.endedAt = date
      next.note = nil
      next.undo = nil
      return next
    }

    /// This content offering Undo of `tapId` until `until`, which puts `before` back.
    func undoable(_ tapId: String, action: String, until: Date, before: ContentState) -> ContentState {
      var next = self
      next.undo = Undo(tapId: tapId, action: action, until: until, side: before.side, sideStartedAt: before.sideStartedAt,
                       leftSeconds: before.leftSeconds, rightSeconds: before.rightSeconds, paused: before.paused, staleAt: before.staleAt)
      return next
    }

    /// After Undo of a Switch or Stop: running again, on the side and with the totals from before the tap.
    func restored() -> ContentState {
      guard let undo else { return self }
      var next = self
      next.side = undo.side
      next.sideStartedAt = undo.sideStartedAt
      next.leftSeconds = undo.leftSeconds
      next.rightSeconds = undo.rightSeconds
      next.paused = undo.paused
      next.staleAt = undo.staleAt ?? staleAt
      next.endedAt = nil
      next.note = nil
      next.undo = nil
      return next
    }

    /// What an ended card keeps showing: the feed, without an Undo or a note. A "Waiting to sync" or "reconnect" note from
    /// before the end would be wrong once it has ended.
    func finished() -> ContentState {
      var next = self
      next.undo = nil
      next.note = nil
      return next
    }

    /// Running again after a Stop the API refused: as before the Stop if the card still has it, else the same side going on.
    func running() -> ContentState {
      if undo != nil { return restored() }
      var next = self
      next.endedAt = nil
      next.note = nil
      return next
    }

    /// Undo still offered at `date`.
    func undoOpen(at date: Date) -> Bool { undo.map { date < $0.until } ?? false }
  }
}

#if canImport(ActivityKit) && os(iOS)
extension BabyTimerAttributes: ActivityAttributes {}
#endif

/// The requests a Lock Screen or widget tap queues, in the API's own shapes (api/app/domains/baby/care_widget.py).
enum BabyTimerRequests {
  /// A late second delivery of "Switch to Left" must never switch back to Right.
  /// Older cards have no originating side, so they retain their original behavior.
  static func switchDestination(from displayed: String?, current: String?) -> String? {
    guard let current, displayed == nil || displayed == current else { return nil }
    return current == "left" ? "right" : current == "right" ? "left" : nil
  }

  /// Where a Switch on `recordId` goes, nil for nowhere. From the Live Activity's card when this phone has one; without
  /// one (the other parent started the feed, Live Activities are off, or the card was dismissed) from the feed as the
  /// widget drew it (`BabyCareStore.runningFeed`), so a Start or Switch from the widget the snapshot hasn't caught up
  /// with counts. Nothing while it's paused, its side is unknown, or the tap was for another side than it's on now.
  static func switchTarget(recordId: String, displayed: String?, card: BabyTimerAttributes.ContentState?,
                           drawn: (recordId: String, side: String?, paused: Bool)?) -> String? {
    let feed = card.map { (side: Optional($0.side), paused: $0.isPaused) } ?? drawn.flatMap { $0.recordId == recordId ? (side: $0.side, paused: $0.paused) : nil }
    guard let feed, !feed.paused else { return nil }
    return switchDestination(from: displayed, current: feed.side)
  }

  /// A Switch tap's destination, and the card it applies to (nil with no card here). The Lock Screen's tap goes by
  /// `switchTarget`. The medium widget's goes by the feed as the widget drew it, even with a card here: another parent's
  /// Switch reaches the widget's snapshot but not this phone's card, so the card is first brought to the drawn side.
  /// The displayed-side check still applies, so a late second delivery of the same tap does nothing.
  static func switchPlan(recordId: String, displayed: String?, card: BabyTimerAttributes.ContentState?,
                         drawn: (recordId: String, side: String?, paused: Bool)?, widget: Bool = false,
                         at date: Date) -> (side: String, card: BabyTimerAttributes.ContentState?)? {
    if widget {
      // Only ever the drawn feed: a card left up for a feed the widget no longer draws (stopped or replaced elsewhere)
      // must not be switched.
      guard let side = switchTarget(recordId: recordId, displayed: displayed, card: nil, drawn: drawn) else { return nil }
      return (side, card?.reconciled(side: drawn?.side, at: date))
    }
    return switchTarget(recordId: recordId, displayed: displayed, card: card, drawn: drawn).map { ($0, card) }
  }

  /// The app's "Still feeding?" threshold (`runningLimit` in lib/feed-reducer.ts).
  static let stillFeedingAfter: TimeInterval = 60 * 60
  /// A second tap of the same kind on the same feed this soon is a double tap, not another one.
  static let repeatWindow: TimeInterval = BabyCareShared.diaperRepeatWindow
  /// How long a feed ended from the Lock Screen stays there (design 3, stage 2: 15 minutes after the end).
  static let endedShown: TimeInterval = 15 * 60

  private static func iso(_ date: Date) -> String {
    // A quick pause and resume in one second must sort by time, not random UUID.
    date.timeIntervalSince1970.rounded() == date.timeIntervalSince1970
      ? ISO8601DateFormatter().string(from: date) : BabyCareShared.preciseInstant(date)
  }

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

  /// When a feed that's no longer running ended, if the snapshot says: its last feed, by record, from its start and
  /// length. Nil when the snapshot's last feed is another one or has no length.
  static func endedAt(of recordId: String, in snapshot: BabyCareSnapshot) -> Date? {
    guard let last = snapshot.lastFeed, last.recordId == recordId, let minutes = last.durationMinutes,
      let start = BabyCareShared.instant(last.at) else { return nil }
    return start.addingTimeInterval(minutes * 60)
  }

  /// The content a new activity starts with.
  static func startContent(side: String, at: Date, childLabel: String = "") -> BabyTimerAttributes.ContentState {
    .init(side: side, startedAt: at, sideStartedAt: at, leftSeconds: 0, rightSeconds: 0,
          staleAt: at.addingTimeInterval(stillFeedingAfter), childLabel: childLabel, endedAt: nil, note: nil, labelled: true)
  }
}

/// One of the app's running feeds (lib/care-widget.ts `feedActivities`): where it belongs, what it shows, and the IDs of
/// the actions the app knows, so a tap from here the app hasn't heard of yet is never undone by its older rows.
struct BabyTimerWanted: Equatable {
  var attributes: BabyTimerAttributes
  var state: BabyTimerAttributes.ContentState
  var actionIds: Set<String>
}

/// The app's list, as JSON: `{feeds: [{record_id, space_id, child_id, generation, side, started_at, side_started_at,
/// left_seconds, right_seconds, stale_at, child_label, action_ids}], known: [record_id]}`. `known` is every feed the
/// app has rows for, running or not. An entry that doesn't read is left out, which ends its activity rather than showing
/// something wrong.
struct BabyTimerDesired {
  var feeds: [String: BabyTimerWanted] = [:]
  var known: Set<String> = []
  var local: Set<String> = []
  var owner: String?
  var projections: [BabyAppFeed] = []
  var observed: Set<String> = []
  static func decode(_ data: Data) -> Self {
    guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let rows = root["feeds"] as? [[String: Any]] else {
      return Self()
    }
    var feeds: [String: BabyTimerWanted] = [:]
    for row in rows {
      guard let record = row["record_id"] as? String, !record.isEmpty, let space = row["space_id"] as? String, let child = row["child_id"] as? String,
        let generation = row["generation"] as? Int, let side = row["side"] as? String, side == "left" || side == "right",
        let started = (row["started_at"] as? String).flatMap(BabyCareShared.instant),
        let sideStarted = (row["side_started_at"] as? String).flatMap(BabyCareShared.instant),
        let stale = (row["stale_at"] as? String).flatMap(BabyCareShared.instant),
        let left = row["left_seconds"] as? Double, let right = row["right_seconds"] as? Double else { continue }
      feeds[record] = BabyTimerWanted(
        attributes: BabyTimerAttributes(recordId: record, kind: "feeding", spaceId: space, childId: child, generation: generation),
        state: .init(side: side, startedAt: started, sideStartedAt: sideStarted, leftSeconds: left, rightSeconds: right,
                     staleAt: stale, childLabel: row["child_label"] as? String ?? "", endedAt: nil, note: nil, paused: row["paused"] as? Bool == true ? true : nil, labelled: true),
        actionIds: Set(row["action_ids"] as? [String] ?? []))
    }
    let known = Set((root["known"] as? [String] ?? []) + feeds.keys)
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    let projections = (root["projections"] as? [[String: Any]] ?? []).compactMap { row -> BabyAppFeed? in
      try? decoder.decode(BabyAppFeed.self, from: JSONSerialization.data(withJSONObject: row))
    }
    return Self(feeds: feeds, known: known, local: Set(root["local"] as? [String] ?? []), owner: root["owner"] as? String,
                projections: projections, observed: Set(root["observed"] as? [String] ?? []))
  }
}

/// A feed tap this phone made, for working out which activities are still this phone's to draw: queued (held for Undo
/// or waiting to send), or sent moments ago and maybe not in the app's rows yet.
struct BabyTimerTap: Equatable {
  var recordId: String
  var actionId: String
  /// "start", "switch" or "finish".
  var action: String
  var queued: Bool
  var undoHeld = false
}

/// What reconciling this phone's activities with what the app says is running does, worked out without ActivityKit so
/// it can be tested. The controller (BabyTimerActivities, app only) applies it.
enum BabyTimerPlan: Equatable {
  /// A card may start only for the session's own baby, read when it starts, and never once the token is revoked: a
  /// sign-out, a sign-in as someone else, or a 401 (which keeps the session but takes the token and snapshot) while a
  /// reconcile waited mustn't leave a card behind.
  static func startable(_ attributes: BabyTimerAttributes, state: BabyCareState?) -> Bool {
    guard let state, !revoked(state) else { return false }
    return state.session?.binding == BabyCareBinding(spaceId: attributes.spaceId, childId: attributes.childId, generation: attributes.generation)
  }

  /// The API revoked the token (a 401: the family may be gone), so the cards go. A 403 or a network failure isn't this.
  static func revoked(_ state: BabyCareState?) -> Bool { state.map { $0.requiresReconnect && $0.snapshot == nil } ?? false }

  /// What a stopped card does once its hold is over.
  enum AfterStop: Equatable {
    /// The Stop went (or nothing says the feed still runs): the card ends.
    case end
    /// The Stop is still queued (offline): the card stays stopped, saying it's waiting.
    case wait
    /// The API refused the Stop and a fresh snapshot still shows the feed running: the card runs again.
    case restore
  }

  /// `taps` nil is a queue that couldn't be read: nothing is decided, and the card stays as it is.
  static func afterStop(_ taps: [BabyTimerTap]?, recordId: String, fetched: Bool, snapshot: BabyCareSnapshot?) -> AfterStop? {
    guard let taps else { return nil }
    if stopPending(taps, recordId: recordId) { return .wait }
    if taps.contains(where: { $0.recordId == recordId && $0.action == "finish" && !$0.queued }) { return .end }
    if fetched, snapshot?.running.contains(where: { $0.recordId == recordId }) == true { return .restore }
    return .end
  }

  /// A Stop for the record is still queued here: it hasn't reached the API yet.
  static func stopPending(_ taps: [BabyTimerTap], recordId: String) -> Bool {
    taps.contains { $0.recordId == recordId && $0.action == "finish" && $0.queued }
  }

  /// Whether a tap still waiting here held back a change the app asked for. Then the reconcile isn't finished, and the
  /// app sends the list again later instead of taking it as applied.
  static func blocked(current: [String: BabyTimerAttributes.ContentState], feeds: [String: BabyTimerWanted], keep: Set<String>) -> Bool {
    plan(current: current, feeds: feeds, keep: []).contains { step in
      switch step {
      case .start(let attributes, _): return keep.contains(attributes.recordId)
      case .update(let record, _), .end(let record): return keep.contains(record)
      }
    }
  }

  case start(BabyTimerAttributes, BabyTimerAttributes.ContentState)
  case update(String, BabyTimerAttributes.ContentState)
  case end(String)

  /// Activities the app mustn't touch yet, because a tap from here is newer than its rows: one still queued here (held
  /// for Undo, or offline), or one sent that the app's rows don't have (a start for a feed it doesn't know, or an
  /// action its running feed doesn't list). A sent Stop for a feed the app no longer lists is what the app shows, so
  /// that one isn't held.
  static func held(taps: [BabyTimerTap], feeds: [String: BabyTimerWanted], known: Set<String>, included: Set<String> = []) -> Set<String> {
    Set(taps.filter { tap in
      // An integrated Switch must only hold the card while Undo is still available.
      if included.contains(tap.actionId) && ["switch", "pause", "resume"].contains(tap.action) { return tap.undoHeld }
      if tap.queued { return true }
      if let feed = feeds[tap.recordId] { return !feed.actionIds.contains(tap.actionId) }
      return tap.action == "start" && !known.contains(tap.recordId)
    }.map(\.recordId))
  }

  /// `current`: this phone's activities by record. `feeds`: the feeds this phone started that are running now.
  /// `keep`: records `held` says are still this phone's to draw; their activity stays as it is, except the baby's name,
  /// which follows the setting at once (turning it off must take the name off the Lock Screen even while a tap waits).
  /// Another parent's feed never gets an activity here (stage 1): only `feeds` starts one.
  static func plan(current: [String: BabyTimerAttributes.ContentState], feeds: [String: BabyTimerWanted],
                   keep: Set<String>) -> [BabyTimerPlan] {
    var steps: [BabyTimerPlan] = []
    for record in current.keys.sorted() where keep.contains(record) {
      guard var shown = current[record], let label = feeds[record]?.state.childLabel,
        shown.childLabel != label || shown.labelled != true else { continue }
      shown.childLabel = label
      shown.labelled = true
      steps.append(.update(record, shown))
    }
    for record in current.keys.sorted() where !keep.contains(record) {
      guard let want = feeds[record]?.state else {
        steps.append(.end(record))
        continue
      }
      // The note a tap left stays until the content itself changes.
      var compared = want
      compared.note = current[record]?.note
      if current[record] != compared { steps.append(.update(record, want)) }
    }
    for record in feeds.keys.sorted() where current[record] == nil && !keep.contains(record) {
      steps.append(.start(feeds[record]!.attributes, feeds[record]!.state))
    }
    return steps
  }
}
