import Foundation

// What each care widget entry says, worked out from the App Group files. Foundation only, so the timeline tests compile it
// with BabyCareShared.swift on macOS (plugins/__tests__/BabyCareGlanceTests.swift). The views only lay these strings out.

/// One timeline entry's content: the glance, or "Open Håfa Baby" when there's nothing this phone may show.
enum BabyCareContent: Equatable {
  case openApp
  case glance(BabyCareGlance)
}

struct BabyCareGlance: Equatable {
  enum Note: Equatable {
    case waiting
    case reconnect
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
  /// The running feed's record, for the medium widget's Stop. Nil when no feed is running.
  var feedingRecordId: String? = nil
}

enum BabyCareTimeline {
  /// The care widget's WidgetKit kind. Here rather than on the widget, so an intent can reload it off the main actor.
  static let widgetKind = "HafaBabyCare"
  /// Older than this, every widget says "as of …" (design section 4, stale widget).
  static let staleAfter: TimeInterval = 30 * 60
  /// How often the timeline asks for a fresh snapshot, budget permitting.
  static let reloadAfter: TimeInterval = 15 * 60
  /// The extension fetches its own snapshot when the one on disk is older than this, or taps are waiting.
  static let fetchAfter: TimeInterval = 10 * 60

  static func content(at date: Date, state: BabyCareState?, pending: [BabyCarePendingTap]) -> BabyCareContent {
    // Access nobody has confirmed within a day (or a confirmation that's missing or unreadable) shows only "Open Håfa Baby".
    guard let state, let snapshot = state.snapshot, snapshot.signedIn, let asOf = instant(snapshot.asOf),
      BabyCareShared.accessFresh(snapshot, at: date) else { return .openApp }
    // Only this session's taps for this baby: another account's, or one from before a sign-out, never shows here.
    let mine = pending.filter { $0.identity == state.session?.identity && $0.binding == snapshot.binding }
    let feed = runningFeed(snapshot: snapshot, pending: mine)
    let (wet, dirty) = diaperCounts(at: date, snapshot: snapshot, pending: mine)
    return .glance(BabyCareGlance(
      date: date,
      lastFeedAt: snapshot.lastFeed.flatMap { instant($0.at) },
      feedingSide: feed?.side,
      feeding: feed != nil,
      nextSide: snapshot.nextSide,
      wet: wet,
      dirty: dirty,
      asOf: asOf,
      staleSince: date.timeIntervalSince(asOf) > staleAfter ? asOf : nil,
      note: state.requiresReconnect ? .reconnect : mine.isEmpty ? nil : .waiting,
      childLabel: snapshot.showChildName ? snapshot.childLabel : "",
      feedingRecordId: feed?.recordId
    ))
  }

  /// The running feed as this phone knows it now: the snapshot's, or one started here and not yet sent, with any Switch
  /// queued here applied, and none once its Stop is queued. So a Start, Switch or Stop shows at once, offline too.
  static func runningFeed(snapshot: BabyCareSnapshot, pending: [BabyCarePendingTap]) -> (recordId: String, side: String?)? {
    let actions = pending.compactMap(\.feedAction), stopped = Set(actions.filter { $0.action == "finish" }.map(\.recordId))
    let known = snapshot.running.first { $0.kind == "feeding" && !stopped.contains($0.recordId) }.map { ($0.recordId, $0.currentSide) }
    let started = pending.compactMap(\.feedStart).last { !stopped.contains($0.recordId) }.map { ($0.recordId, Optional($0.side)) }
    guard let (record, side) = known ?? started else { return nil }
    return (record, actions.last { $0.recordId == record && $0.action == "switch" }?.side ?? side)
  }


  /// Wet and dirty for the profile's day that holds `date`. A both counts once in each. Taps still queued count until a
  /// snapshot has them, so a Wet tapped offline shows at once and isn't counted twice once it's sent.
  static func diaperCounts(at date: Date, snapshot: BabyCareSnapshot, pending: [BabyCarePendingTap]) -> (wet: Int, dirty: Int) {
    let (start, end) = day(containing: date, snapshot: snapshot)
    var diapers = snapshot.today.diapers.compactMap { diaper in instant(diaper.at).map { ($0, diaper.type ?? "") } }
    for tap in pending {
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
  static func entryDates(from now: Date, state: BabyCareState?) -> [Date] {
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
      let (_, end) = day(containing: now, snapshot: snapshot)
      dates.insert(end)
      dates.insert(day(containing: end, snapshot: snapshot).1)
    }
    let last = now.addingTimeInterval(2 * BabyCareShared.accessLapse)
    return dates.filter { $0 >= now && $0 <= last }.sorted()
  }

  /// Only this session's taps for its baby count, and only while its token hasn't been refused: a refused or foreign tap
  /// can't be sent, so it mustn't spend the refresh budget on every reload. A revoked token (no snapshot, reconnect) has
  /// nothing to fetch with until the app renews it.
  static func needsFetch(_ state: BabyCareState?, pending: [BabyCarePendingTap], now: Date) -> Bool {
    guard let state, let session = state.session else { return false }
    if state.requiresReconnect && state.snapshot == nil { return false }
    if !state.requiresReconnect && pending.contains(where: { $0.identity == session.identity && $0.binding == session.binding }) { return true }
    guard let asOf = state.snapshot.flatMap({ instant($0.asOf) }) else { return true }
    return now.timeIntervalSince(asOf) > fetchAfter
  }

  static func instant(_ text: String) -> Date? { BabyCareShared.instant(text) }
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

  /// "Fed 2h 10m ago", "Fed just now", "Feeding now", "No feeds yet".
  static func feed(_ glance: BabyCareGlance) -> String {
    if glance.feeding { return "Feeding now" }
    guard let at = glance.lastFeedAt else { return "No feeds yet" }
    let elapsed = elapsed(from: at, to: glance.date)
    return elapsed == "just now" ? "Fed just now" : "Fed \(elapsed) ago"
  }

  static func spokenFeed(_ glance: BabyCareGlance) -> String {
    if glance.feeding { return side(glance.feedingSide).map { "Feeding now, \($0.lowercased()) side" } ?? "Feeding now" }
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
    guard let since = glance.staleSince else { return nil }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.setLocalizedDateFormatFromTemplate(calendar.isDate(since, inSameDayAs: glance.date) ? "jmm" : "MMMdjmm")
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

  static func note(_ glance: BabyCareGlance) -> String? {
    switch glance.note {
    case .reconnect: return "Open Håfa Baby to reconnect"
    case .waiting: return "Waiting to sync"
    case nil: return nil
    }
  }

  /// The circular Lock Screen widget: the next side, big. With no side to suggest, the time since the last feed.
  static func circular(_ glance: BabyCareGlance) -> (big: String, small: String, spoken: String) {
    if glance.feeding {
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
