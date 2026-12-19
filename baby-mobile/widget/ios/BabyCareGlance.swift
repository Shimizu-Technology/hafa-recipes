import Foundation

// What each care widget entry says, worked out from the App Group files. Foundation only, so the timeline tests compile it
// with BabyCareShared.swift on macOS (plugins/__tests__/BabyCareGlanceTests.swift). The views only lay these strings out.

/// One timeline entry's content: the born baby's glance, the pregnancy for one expected (#938), a plain line asking for
/// the dates the app needs, or "Open Håfa Baby" when there's nothing this phone may show.
enum BabyCareContent: Equatable {
  case openApp
  case glance(BabyCareGlance)
  case expecting(BabyCareExpecting)
  case addDates(String)
}

/// Before birth: the week and day, the days to go, and a contraction session if one is going. No care, no care buttons.
struct BabyCareExpecting: Equatable {
  var date: Date
  var week: Int
  var day: Int
  var daysToGo: Int
  /// Contractions in the session still going, and when the last began. Nil between sessions.
  var contractions: Int?
  var lastContraction: Date?
  var staleSince: Date?
  var note: BabyCareGlance.Note?
  var childLabel: String
}

struct BabyCareGlance: Equatable {
  enum Note: Equatable {
    case waiting
    case reconnect
    /// The API refused an Undo: the diaper is still logged.
    case tooLate
  }

  var date: Date
  var lastFeedAt: Date?
  /// The side of a feed that's running now. Nil when none is.
  var feedingSide: String?
  var feeding: Bool
  var nextSide: String?
  var wet: Int
  var dirty: Int
  var asOf: Date
  /// Set once the snapshot is older than `staleAfter` at this entry's time.
  var staleSince: Date?
  var note: Note?
  /// Empty unless this phone's "Show baby's name" setting is on (grill-10 Q2).
  var childLabel: String
  /// A diaper logged from the widget in the last `BabyCareShared.undoShown` seconds: "Wet logged · Undo".
  var undo: BabyCareRecentLog? = nil
  /// The running feed's record, for the medium widget's Stop. Nil when no feed is running.
  var feedingRecordId: String? = nil
  var paused = false
  /// A feed Start, Switch or Stop tapped here moments ago and still held on this phone: "Feed stopped · Undo" (M4).
  var feedUndo: BabyCareFeedUndo? = nil
  /// The baby this glance is for, so the widget's Start names it and a widget left showing another baby starts nothing.
  var binding: BabyCareBinding? = nil
}

/// A feed tap the widget can still take back, because it hasn't left this phone.
struct BabyCareFeedUndo: Equatable {
  var tapId: String
  /// "start", "switch" or "finish".
  var action: String
  /// The side a Switch went to.
  var side: String?
  var at: Date
}

enum BabyCareTimeline {
  /// The care widget's WidgetKit kind. Here rather than on the widget, so an intent can reload it off the main actor.
  static let widgetKind = "HafaBabyCare"
  /// Older than this, every widget says "as of …" (design section 4, stale widget).
  static let staleAfter: TimeInterval = 30 * 60
  /// How often the timeline asks for a fresh snapshot, budget permitting.
  static let reloadAfter: TimeInterval = 15 * 60
  private static let retryAfter: TimeInterval = 30
  /// The extension fetches its own snapshot when the one on disk is older than this, or taps are waiting.
  static let fetchAfter: TimeInterval = 10 * 60

  static func content(at date: Date, state: BabyCareState?, pending: [BabyCarePendingTap]) -> BabyCareContent {
    // Access nobody has confirmed within a day (or a confirmation that's missing or unreadable) shows only "Open Håfa Baby".
    guard let state, let snapshot = state.snapshot, snapshot.signedIn, let asOf = instant(snapshot.asOf),
      BabyCareShared.accessFresh(snapshot, at: date) else { return .openApp }
    // Only this session's taps and recent logs for this baby: another account's, or one from before a sign-out, never
    // shows here.
    let mine = pending.filter { $0.identity == state.session?.identity && $0.binding == snapshot.binding }
    let logs = BabyCareStore.logs(state, state.session)
    let tooLate = logs.contains { log in
      log.refusedAt.flatMap(instant).map { date.timeIntervalSince($0) >= 0 && date.timeIntervalSince($0) < BabyCareShared.tooLateShown } == true
    }
    let note: BabyCareGlance.Note? = state.requiresReconnect ? .reconnect : tooLate ? .tooLate : mine.isEmpty ? nil : .waiting
    let staleSince = date.timeIntervalSince(asOf) > staleAfter ? asOf : nil, label = snapshot.showChildName ? snapshot.childLabel : ""
    // #938: the widget follows the stage. A snapshot that doesn't say (from before stages) waits for the app.
    switch snapshot.stage {
    case "born": break
    case "expecting":
      return expecting(at: date, snapshot: snapshot, staleSince: staleSince, note: note, label: label)
    case "needs_birth": return .addDates("Add the birth date in Håfa Baby")
    case "unknown": return .addDates("Add a due date or birth date in Håfa Baby")
    default: return .openApp
    }
    let sent = state.session.map { BabyCareStore.displayTaps(state, $0, now: date) } ?? []
    let feed = runningFeed(snapshot: snapshot, pending: mine, sent: sent, fetched: state.snapshotFetched == true, appFeeds: state.appFeeds ?? [])
    let (wet, dirty) = diaperCounts(at: date, snapshot: snapshot, pending: mine, undone: logs.filter(\.undone))
    var undo = logs.last { log in
      !log.undone && log.refusedAt == nil
        && instant(log.at).map { date.timeIntervalSince($0) >= 0 && date.timeIntervalSince($0) < BabyCareShared.undoShown } == true
    }
    var feedUndo = Self.feedUndo(at: date, pending: mine)
    // One Undo at a time: the newer tap's.
    if let diaper = undo.flatMap({ instant($0.at) }), let feed = feedUndo {
      if diaper > feed.at { feedUndo = nil } else { undo = nil }
    }
    return .glance(BabyCareGlance(
      date: date,
      lastFeedAt: snapshot.lastFeed.flatMap { instant($0.at) },
      feedingSide: feed?.side,
      feeding: feed != nil,
      nextSide: snapshot.nextSide,
      wet: wet,
      dirty: dirty,
      asOf: asOf,
      staleSince: staleSince,
      note: note,
      childLabel: label,
      undo: undo,
      feedingRecordId: feed?.recordId,
      paused: feed?.paused == true,
      feedUndo: feedUndo,
      binding: snapshot.binding
    ))
  }

  /// Past 44 weeks 6 days with no birth date, the app needs the birth date (care_glance.py `LATEST_PREGNANCY_DAYS`).
  static let latestPregnancyDays = 44 * 7 + 6

  /// The pregnancy on the profile's calendar at `date`, so the week, day and days to go turn over at its midnight.
  static func expecting(at date: Date, snapshot: BabyCareSnapshot, staleSince: Date?, note: BabyCareGlance.Note?, label: String) -> BabyCareContent {
    guard let pregnancy = snapshot.pregnancy, let due = calendarDate(pregnancy.dueDate) else {
      return .addDates("Add a due date or birth date in Håfa Baby")
    }
    let today = calendar(for: snapshot).dateComponents([.year, .month, .day], from: date)
    let daysToGo = days(from: today, to: due) ?? pregnancy.daysToGo
    let days = 280 - daysToGo
    if days > latestPregnancyDays { return .addDates("Add the birth date in Håfa Baby") }
    let done = max(0, days)
    let last = snapshot.contractions.flatMap { instant($0.lastAt) }
    let going = last.map { date.timeIntervalSince($0) <= contractionSession } ?? false
    return .expecting(BabyCareExpecting(date: date, week: done / 7, day: done % 7, daysToGo: daysToGo,
                                        contractions: going ? snapshot.contractions?.count : nil, lastContraction: going ? last : nil,
                                        staleSince: staleSince, note: note, childLabel: label))
  }

  /// Over 2 hours from one contraction's start to the next, a new session (contractions.ts `sessionGap`).
  static let contractionSession: TimeInterval = 2 * 60 * 60

  /// "2026-12-10" as a calendar date: no time, no zone.
  static func calendarDate(_ text: String) -> DateComponents? {
    let parts = text.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return nil }
    return DateComponents(year: parts[0], month: parts[1], day: parts[2])
  }

  /// Days from one calendar date to another, counted on the dates themselves. Never the instants their days start at:
  /// where midnight is skipped (Havana's DST starts at 00:00), that day starts at 01:00, 23 hours before the next.
  static func days(from start: DateComponents, to end: DateComponents) -> Int? {
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC")!
    guard let from = utc.date(from: DateComponents(year: start.year, month: start.month, day: start.day)),
      let to = utc.date(from: DateComponents(year: end.year, month: end.month, day: end.day)) else { return nil }
    return utc.dateComponents([.day], from: from, to: to).day
  }

  /// The newest feed tap still held for Undo at `date`, that no sender has touched.
  static func feedUndo(at date: Date, pending: [BabyCarePendingTap]) -> BabyCareFeedUndo? {
    pending.filter { $0.heldForUndo(at: date) && $0.claim == nil && $0.attempts == 0 }.compactMap { tap -> BabyCareFeedUndo? in
      guard let feed = tap.feedTap, let at = instant(tap.createdAt) else { return nil }
      return BabyCareFeedUndo(tapId: tap.id, action: feed.action, side: tap.feedAction?.side, at: at)
    }.last
  }

  /// The running feed as this phone knows it now: the snapshot's, one started here and not yet sent, or one the API took
  /// from here before the snapshot caught up (`sent`), with any Switch queued here applied, and none once its Stop is
  /// queued or sent. So a Start, Switch or Stop shows at once, offline too, and a Start that went keeps showing Stop.
  static func runningFeed(snapshot: BabyCareSnapshot, pending: [BabyCarePendingTap], sent: [BabyCareSentFeedTap] = [],
                          fetched: Bool = false, appFeeds: [BabyAppFeed] = []) -> (recordId: String, side: String?, paused: Bool)? {
    let projections = appFeeds.filter { $0.binding == snapshot.binding }
    let actions = pending.compactMap(\.feedAction)
    let stopped = Set(projections.filter { $0.side == nil }.map(\.recordId) + actions.filter { $0.action == "finish" }.map(\.recordId) + sent.filter { $0.action == "finish" }.map(\.recordId))
    let known = snapshot.running.first { $0.kind == "feeding" && !stopped.contains($0.recordId) }.map { ($0.recordId, $0.currentSide) }
    let started = pending.compactMap(\.feedStart).last { !stopped.contains($0.recordId) }.map { ($0.recordId, Optional($0.side)) }
    let accepted = BabyCareStore.acceptedStarts(sent, snapshot: snapshot, fetched: fetched).last { !stopped.contains($0) }.map { ($0, String?.none) }
    let app = projections.first { $0.side != nil && !stopped.contains($0.recordId) }
    guard let (record, side) = app.map({ ($0.recordId, $0.side) }) ?? known ?? started ?? accepted else { return nil }
    let running = snapshot.running.first { $0.recordId == record }
    var paused = app?.paused ?? (running?.paused == true), current = side
    for tap in sent where tap.recordId == record && app?.included.contains(tap.actionId) != true {
      if tap.action == "pause" || tap.action == "resume" { paused = tap.action == "pause" }
      if tap.action == "switch" && !paused { current = tap.side }
    }
    for tap in actions where tap.recordId == record && app?.included.contains(tap.actionId) != true {
      if tap.action == "pause" || tap.action == "resume" { paused = tap.action == "pause" }
      if tap.action == "switch" && !paused { current = tap.side }
    }
    return (record, current, paused)
  }


  /// Wet and dirty for the profile's day that holds `date`. A both counts once in each. Taps still queued count until a
  /// snapshot has them, so a Wet tapped offline shows at once and isn't counted twice once it's sent.
  static func diaperCounts(at date: Date, snapshot: BabyCareSnapshot, pending: [BabyCarePendingTap],
                           undone: [BabyCareRecentLog] = []) -> (wet: Int, dirty: Int) {
    let (start, end) = day(containing: date, snapshot: snapshot)
    // One she took back with Undo isn't counted: not from a snapshot fetched before the API heard the undo, and not
    // while its log is still queued behind a sender that had it in flight.
    var diapers = snapshot.today.diapers.filter { diaper in !undone.contains { $0.matches(diaper) } }
      .compactMap { diaper in instant(diaper.at).map { ($0, diaper.type ?? "") } }
    for tap in pending where !undone.contains(where: { $0.recordId == tap.clientId }) {
      guard let diaper = tap.diaper, let type = diaper.type, let when = instant(diaper.at) else { continue }
      if !diapers.contains(where: { $0.1 == type && abs($0.0.timeIntervalSince(when)) < 1 }) { diapers.append((when, type)) }
    }
    let today = diapers.filter { $0.0 >= start && $0.0 < end }.map(\.1)
    return (today.filter { $0 == "wet" || $0 == "both" }.count, today.filter { $0 == "dirty" || $0 == "both" }.count)
  }

  static func calendar(for snapshot: BabyCareSnapshot) -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: snapshot.timeZone) ?? .current
    return calendar
  }

  /// "Today" in the profile time zone, the same as careGlance, whatever zone the phone is in.
  static func day(containing date: Date, snapshot: BabyCareSnapshot) -> (Date, Date) {
    let calendar = calendar(for: snapshot), start = calendar.startOfDay(for: date)
    // Where midnight itself is skipped (Havana's DST starts at 00:00), a day after the start lands at 01:00, so the end
    // is that day's start rather than the start plus a day.
    let next = calendar.date(byAdding: .day, value: 1, to: start) ?? start.addingTimeInterval(86_400)
    return (start, calendar.startOfDay(for: next))
  }

  /// Every minute for the first hour so "2h 10m" stays true, then every 5 minutes to 6 hours and every 15 to a day. Also the
  /// moments the content changes: stale, access lapsed, and each profile midnight (where the counts go back to 0).
  static func entryDates(from now: Date, state: BabyCareState?, pending: [BabyCarePendingTap] = []) -> [Date] {
    // Signed out or never set up: "Open Håfa Baby" doesn't change until the app writes a snapshot and reloads.
    guard state?.snapshot != nil else { return [now] }
    let minute = floor(now.timeIntervalSince1970 / 60) * 60
    var dates: Set<Date> = [now]
    for step in 1...60 { dates.insert(Date(timeIntervalSince1970: minute + Double(step) * 60)) }
    for step in stride(from: 65, through: 360, by: 5) { dates.insert(Date(timeIntervalSince1970: minute + Double(step) * 60)) }
    for step in stride(from: 375, through: 1440, by: 15) { dates.insert(Date(timeIntervalSince1970: minute + Double(step) * 60)) }
    if let state, let snapshot = state.snapshot, let asOf = instant(snapshot.asOf) {
      dates.insert(asOf.addingTimeInterval(staleAfter + 1))
      if let confirmed = snapshot.accessConfirmedAt.flatMap(instant) { dates.insert(confirmed.addingTimeInterval(BabyCareShared.accessLapse + 1)) }
      if let midnight = instant(snapshot.nextMidnight) { dates.insert(midnight) }
      // Undo goes when its time is up; a contraction session's line when it lapses.
      for log in state.recentLogs ?? [] {
        if let at = instant(log.at) { dates.insert(at.addingTimeInterval(BabyCareShared.undoShown)) }
        if let refused = log.refusedAt.flatMap(instant) { dates.insert(refused.addingTimeInterval(BabyCareShared.tooLateShown)) }
      }
      // A held feed tap's Undo goes when its hold does.
      for tap in pending { if let until = tap.holdUntil.flatMap(instant) { dates.insert(until) } }
      if let last = snapshot.contractions.flatMap({ instant($0.lastAt) }) { dates.insert(last.addingTimeInterval(contractionSession + 1)) }
      let (_, end) = day(containing: now, snapshot: snapshot)
      dates.insert(end)
      dates.insert(day(containing: end, snapshot: snapshot).1)
    }
    let last = now.addingTimeInterval(2 * BabyCareShared.accessLapse)
    return dates.filter { $0 >= now && $0 <= last }.sorted()
  }

  /// When WidgetKit asks for the next timeline: after `reloadAfter`, or a second after the first of this session's feed
  /// taps held for Undo is let go, so that tap goes then even if iOS suspended the app before it could send it (#954).
  /// The hold's end is counted on the phone's own clock (`holdRemaining`) from now, so a clock moved meanwhile doesn't
  /// put the reload off for 15 minutes.
  static func reloadDate(from now: BabyCareInstant, state: BabyCareState?, pending: [BabyCarePendingTap]) -> Date {
    let later = now.date.addingTimeInterval(reloadAfter)
    guard let state, let session = state.session, !state.requiresReconnect else { return later }
    let queue = pending.filter { $0.identity == session.identity && $0.binding == session.binding }
    guard let head = queue.first else { return later }
    let left = queue.compactMap { $0.holdRemaining(at: now) }.min()
    let next = left.map { min(later, now.date.addingTimeInterval($0 + 1)) } ?? later
    // The server accepts diaper Undo for only 15 minutes. Request an early timeline
    // even when the first send is still in flight, or another tap precedes the Undo.
    // Back off on repeated failures so a long outage doesn't exhaust WidgetKit's budget.
    guard head.lastFailedAt != nil || queue.contains(where: { $0.kind == .undo }) else { return next }
    let delay = min(reloadAfter, retryAfter * pow(2, Double(min(5, max(0, head.attempts - 1)))))
    let retry = head.lastFailedAt?.addingTimeInterval(delay) ?? now.date.addingTimeInterval(delay)
    // An elapsed deadline means this timeline already started the send. Reserve
    // another chance in case the extension is suspended before the result arrives.
    let remaining = retry.timeIntervalSince(now.date)
    return min(next, remaining > 0 && remaining <= delay ? retry : now.date.addingTimeInterval(delay))
  }

  /// Only this session's taps for its baby count, and only while its token hasn't been refused: a refused or foreign tap
  /// can't be sent, so it mustn't spend the refresh budget on every reload. A revoked token (no snapshot, reconnect) has
  /// nothing to fetch with until the app renews it.
  static func needsFetch(_ state: BabyCareState?, pending: [BabyCarePendingTap], now clock: BabyCareInstant) -> Bool {
    let now = clock.date
    guard let state, let session = state.session else { return false }
    if state.requiresReconnect && state.snapshot == nil { return false }
    // Waiting taps are a reason to fetch only when the first can go now: one held for its Undo holds the rest behind it,
    // so a fetch would send nothing and reload the timeline for nothing (M4). On the phone's own clock, as the sender's.
    if !state.requiresReconnect, let head = pending.first(where: { $0.identity == session.identity && $0.binding == session.binding }),
      !head.heldForUndo(at: clock) {
      if let feed = head.feedAction, state.localFeedIds?.contains(feed.recordId) == true { return false }
      // A failed POST followed by a successful GET redraws us with the same queue.
      // Suppress that immediate retry, even for an old snapshot. App sync is independent.
      if let failed = head.lastFailedAt, abs(now.timeIntervalSince(failed)) < retryAfter { return false }
      return true
    }
    guard let asOf = state.snapshot.flatMap({ instant($0.asOf) }) else { return true }
    return now.timeIntervalSince(asOf) > fetchAfter
  }

  static func instant(_ text: String) -> Date? { BabyCareShared.instant(text) }

  /// A local change already has everything needed to draw the new state and Undo.
  /// Give older retries a chance to send before WidgetKit suspends the extension.
  static func redrawWait(pending: [BabyCarePendingTap], now: Date = Date()) -> TimeInterval {
    guard let latest = pending.last, let created = instant(latest.createdAt) else { return 1 }
    return abs(now.timeIntervalSince(created)) <= BabyCareShared.undoShown ? 0 : 1
  }

  /// Runs `work` and waits for it at most `limit`. A slower one carries on, and `later` runs when it finishes, only if it
  /// says something changed (the widget redraws then): a slow failure doesn't reload the timeline. True if it finished
  /// in time.
  static func settle(within limit: TimeInterval, _ work: @escaping @Sendable () async -> Bool,
                     later: @escaping @Sendable () -> Void) async -> Bool {
    if limit <= 0 {
      Task { if await work() { later() } }
      return false
    }
    final class Once: @unchecked Sendable {
      private let lock = NSLock()
      private var done = false
      func claim() -> Bool { lock.lock(); defer { lock.unlock() }; if done { return false }; done = true; return true }
    }
    let once = Once()
    return await withCheckedContinuation { continuation in
      Task {
        let changed = await work()
        if once.claim() { continuation.resume(returning: true) } else if changed { later() }
      }
      Task {
        try? await Task.sleep(nanoseconds: UInt64(limit * 1_000_000_000))
        if once.claim() { continuation.resume(returning: false) }
      }
    }
  }
}

/// The words, in one place, so the views, VoiceOver and the tests agree. Plain and short: these get read at 3 a.m.
enum BabyCareWords {
  static let openApp = "Open Håfa Baby"

  /// "just now", "5m", "2h 10m", "1d 3h".
  static func elapsed(from start: Date, to end: Date) -> String {
    let minutes = max(0, Int(end.timeIntervalSince(start) / 60))
    if minutes < 1 { return "just now" }
    if minutes < 60 { return "\(minutes)m" }
    let hours = minutes / 60
    if hours < 24 { return minutes % 60 == 0 ? "\(hours)h" : "\(hours)h \(minutes % 60)m" }
    return hours % 24 == 0 ? "\(hours / 24)d" : "\(hours / 24)d \(hours % 24)h"
  }

  static func spokenElapsed(from start: Date, to end: Date) -> String {
    let minutes = max(0, Int(end.timeIntervalSince(start) / 60))
    func unit(_ count: Int, _ word: String) -> String { "\(count) \(word)\(count == 1 ? "" : "s")" }
    if minutes < 1 { return "just now" }
    if minutes < 60 { return unit(minutes, "minute") + " ago" }
    let hours = minutes / 60
    if hours < 24 { return (minutes % 60 == 0 ? unit(hours, "hour") : unit(hours, "hour") + " " + unit(minutes % 60, "minute")) + " ago" }
    return (hours % 24 == 0 ? unit(hours / 24, "day") : unit(hours / 24, "day") + " " + unit(hours % 24, "hour")) + " ago"
  }

  static func side(_ side: String?) -> String? {
    switch side {
    case "left": return "Left"
    case "right": return "Right"
    default: return nil
    }
  }

  /// The side a Switch goes to.
  static func otherSide(_ side: String?) -> String? { side == "left" ? "Right" : side == "right" ? "Left" : nil }

  /// The medium widget's Left and Right: "Start a breastfeed on the left", and on the side to offer next, it says so.
  static func spokenStart(side value: String, next: Bool) -> String {
    let words = "Start a breastfeed on the \(side(value)?.lowercased() ?? value)"
    return next ? "\(words), the side to offer next" : words
  }

  /// "Fed 2h 10m ago", "Fed just now", "Feeding now", "No feeds yet".
  static func feed(_ glance: BabyCareGlance) -> String {
    if glance.feeding { return glance.paused ? "Feed paused" : "Feeding now" }
    guard let at = glance.lastFeedAt else { return "No feeds yet" }
    let elapsed = elapsed(from: at, to: glance.date)
    return elapsed == "just now" ? "Fed just now" : "Fed \(elapsed) ago"
  }

  static func spokenFeed(_ glance: BabyCareGlance) -> String {
    if glance.feeding { return side(glance.feedingSide).map { "\(feed(glance)), \($0.lowercased()) side" } ?? feed(glance) }
    guard let at = glance.lastFeedAt else { return "No feeds yet" }
    let elapsed = spokenElapsed(from: at, to: glance.date)
    return elapsed == "just now" ? "Fed just now" : "Last fed \(elapsed)"
  }

  /// "Left next", or the running feed's side.
  static func next(_ glance: BabyCareGlance) -> String? {
    if glance.feeding { return side(glance.feedingSide).map { "\($0) side" } }
    return side(glance.nextSide).map { "\($0) next" }
  }

  static func spokenNext(_ glance: BabyCareGlance) -> String? {
    if glance.feeding { return nil }
    return side(glance.nextSide).map { "\($0) side next" }
  }

  static func counts(_ glance: BabyCareGlance) -> String { "\(glance.wet) wet / \(glance.dirty) dirty today" }

  static func spokenCounts(_ glance: BabyCareGlance) -> String {
    "\(glance.wet) wet and \(glance.dirty) dirty \(glance.wet + glance.dirty == 1 ? "diaper" : "diapers") today"
  }

  /// "as of 3:12 PM", with the date once it's another day. Nil while the snapshot is fresh.
  static func asOf(_ glance: BabyCareGlance, timeZone: TimeZone = .current, locale: Locale = .current) -> String? {
    asOf(glance.staleSince, at: glance.date, timeZone: timeZone, locale: locale)
  }

  static func asOf(_ staleSince: Date?, at date: Date, timeZone: TimeZone = .current, locale: Locale = .current) -> String? {
    guard let since = staleSince else { return nil }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.setLocalizedDateFormatFromTemplate(calendar.isDate(since, inSameDayAs: date) ? "jmm" : "MMMdjmm")
    return "as of \(formatter.string(from: since))"
  }

  /// The inline Lock Screen line and what VoiceOver reads for it, both with "as of" once it's stale.
  static func inline(_ glance: BabyCareGlance, timeZone: TimeZone = .current, locale: Locale = .current) -> (text: String, spoken: String) {
    guard let asOf = asOf(glance, timeZone: timeZone, locale: locale) else { return (feed(glance), spokenFeed(glance)) }
    return ("\(feed(glance)) · \(asOf)", "\(spokenFeed(glance)), \(asOf)")
  }

  /// The note and "as of", joined, for every view that has room for one status line.
  static func status(_ glance: BabyCareGlance, timeZone: TimeZone = .current, locale: Locale = .current) -> String? {
    let lines = [note(glance), asOf(glance, timeZone: timeZone, locale: locale)].compactMap { $0 }
    return lines.isEmpty ? nil : lines.joined(separator: " · ")
  }

  static func note(_ glance: BabyCareGlance) -> String? { note(glance.note) }

  static func note(_ value: BabyCareGlance.Note?) -> String? {
    switch value {
    case .reconnect: return "Open Håfa Baby to reconnect"
    case .waiting: return "Waiting to sync"
    case .tooLate: return "Too late to undo. Fix it in the app."
    case nil: return nil
    }
  }

  // MARK: Before birth (#938)

  /// "Week 39 · Day 3".
  static func weekDay(_ expecting: BabyCareExpecting) -> String { "Week \(expecting.week) · Day \(expecting.day)" }
  /// "39w 3d", for the Lock Screen.
  static func weeksShort(_ expecting: BabyCareExpecting) -> String { "\(expecting.week)w \(expecting.day)d" }

  /// "4 days to go", "1 day to go", "Due today", "3 days past due".
  static func daysToGo(_ expecting: BabyCareExpecting) -> String {
    let left = expecting.daysToGo
    if left == 0 { return "Due today" }
    return left > 0 ? "\(left) day\(left == 1 ? "" : "s") to go" : "\(-left) day\(left == -1 ? "" : "s") past due"
  }

  /// "Contractions · last 2m ago" while a session is going. Nil between sessions.
  static func contractions(_ expecting: BabyCareExpecting) -> String? {
    guard let last = expecting.lastContraction else { return nil }
    let ago = elapsed(from: last, to: expecting.date)
    return "Contractions · last \(ago == "just now" ? "just now" : "\(ago) ago")"
  }

  /// What VoiceOver reads for the pregnancy: the status line too (the note, such as "Open Håfa Baby to reconnect", and
  /// "as of" once it's stale), since every expecting view reads only this label.
  static func spokenExpecting(_ expecting: BabyCareExpecting, timeZone: TimeZone = .current, locale: Locale = .current) -> String {
    let name = expecting.childLabel.isEmpty ? "" : "\(expecting.childLabel). "
    var words = "\(name)Week \(expecting.week), day \(expecting.day). \(daysToGo(expecting))."
    if let count = expecting.contractions, let last = expecting.lastContraction {
      words += " \(count) contraction\(count == 1 ? "" : "s") this session, the last \(spokenElapsed(from: last, to: expecting.date))."
    }
    if let note = note(expecting.note) { words += " \(note)\(note.hasSuffix(".") ? "" : ".")" }
    if let asOf = asOf(expecting.staleSince, at: expecting.date, timeZone: timeZone, locale: locale) { words += " \(asOf.prefix(1).uppercased())\(asOf.dropFirst())." }
    return words
  }

  /// "39w 3d · 4 days to go": the rectangular and inline Lock Screen lines.
  static func expectingLine(_ expecting: BabyCareExpecting) -> String { "\(weeksShort(expecting)) · \(daysToGo(expecting))" }

  // MARK: Undo

  /// "Wet logged", "Dirty logged", "Wet and dirty logged".
  static func logged(_ log: BabyCareRecentLog) -> String {
    log.type == "both" ? "Wet and dirty logged" : log.type == "dirty" ? "Dirty logged" : "Wet logged"
  }

  static func spokenUndo(_ log: BabyCareRecentLog) -> String {
    log.type == "both" ? "Undo the wet and dirty diaper" : log.type == "dirty" ? "Undo the dirty diaper" : "Undo the wet diaper"
  }

  /// Whether the medium widget's diaper Undo goes in the top half: Both is bottom left, Wet and Dirty are the top row.
  static func undoOnTop(_ log: BabyCareRecentLog) -> Bool { log.type == "both" }

  /// "Feed started", "Switched to Left", "Feed stopped".
  static func fed(_ undo: BabyCareFeedUndo) -> String {
    switch undo.action {
    case "start": return "Feed started"
    case "switch": return side(undo.side).map { "Switched to \($0)" } ?? "Switched sides"
    default: return "Feed stopped"
    }
  }

  static func spokenUndo(_ undo: BabyCareFeedUndo) -> String {
    switch undo.action {
    case "start": return "Undo starting the feed"
    case "switch": return "Undo the switch"
    default: return "Undo stopping the feed"
    }
  }

  /// The circular Lock Screen widget: the next side, big. With no side to suggest, the time since the last feed.
  static func circular(_ glance: BabyCareGlance) -> (big: String, small: String, spoken: String) {
    if glance.feeding {
      if glance.paused { return ("Ⅱ", "paused", spokenFeed(glance)) }
      // A running feed whose side isn't known still reads as a feed, never as the next side to offer.
      guard let side = side(glance.feedingSide) else { return ("Feed", "now", spokenFeed(glance)) }
      return (String(side.prefix(1)), "now", spokenFeed(glance))
    }
    if let side = side(glance.nextSide) { return (String(side.prefix(1)), "next", "\(side) side next") }
    guard let at = glance.lastFeedAt else { return ("–", "feed", "No feeds yet") }
    let minutes = max(0, Int(glance.date.timeIntervalSince(at) / 60))
    let big = minutes < 60 ? "\(minutes)m" : minutes < 1440 ? "\(minutes / 60)h" : "\(minutes / 1440)d"
    return (big, "fed", spokenFeed(glance))
  }
}
