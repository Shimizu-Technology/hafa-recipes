import Foundation

// Compiled with modules/hafa-baby-care/ios/BabyCareShared.swift, widget/ios/BabyCareGlance.swift and LogDiaperIntent.swift
// (with-baby-care-widget.test.mjs): what each widget timeline entry says, from the files the real store writes.

final class MemoryTokens: BabyCareTokenStore {
  var token: String?
  func read() -> String? { token }
  func write(_ token: String) throws { self.token = token }
  func delete() throws { token = nil }
}

func at(_ text: String) -> Date { BabyCareTimeline.instant(text)! }

final class Flag: @unchecked Sendable {
  private let lock = NSLock()
  private var value = false
  func set() { lock.lock(); value = true; lock.unlock() }
  var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
}
/// The small widget's two lines, as one.
func line(_ glance: BabyCareGlance) -> String { [BabyCareWords.feed(glance), BabyCareWords.next(glance)].compactMap { $0 }.joined(separator: " · ") }

/// Guam's Dec 6: 2026-12-05T14:00Z to 2026-12-06T14:00Z. The API writes its times as "+00:00" with microseconds.
func glanceSnapshot(asOf: String = "2026-12-06T03:12:00.123456+00:00", confirmed: String? = "2026-12-06T03:12:00.123456+00:00", showName: Bool = false, label: String = "",
                    running: String = "", lastFeed: String = #"{"record_id":"r1","at":"2026-12-06T01:02:00Z","method":"breast","side":"left"}"#,
                    stage: String? = "born", extra: String = "") -> Data {
  Data("""
  {"as_of":"\(asOf)","signed_in":true,"space_id":"space-a","child_id":"child-a","generation":1,
   "time_zone":"Pacific/Guam","today_start":"2026-12-05T14:00:00+00:00","next_midnight":"2026-12-06T14:00:00+00:00",
   "last_feed":\(lastFeed),"next_side":"right",
   "today":{"feeds":3,"total":3,"wet":2,"dirty":2,"diapers":[
     {"at":"2026-12-05T14:30:00.000Z","type":"both"},{"at":"2026-12-06T02:00:00.000000+00:00","type":"wet"},
     {"at":"2026-12-06T02:30:00Z","type":"dirty"}]},
   "running":[\(running)],"show_child_name":\(showName),"child_label":"\(label)"\(confirmed.map { #","access_confirmed_at":"\#($0)""# } ?? "")\(stage.map { #","stage":"\#($0)""# } ?? "")\(extra)}
  """.utf8)
}

func diaper(_ type: String, at time: String, id: String = UUID().uuidString.lowercased()) -> BabyCareJSON {
  .object(["id": .string(id), "kind": .string("diaper"), "occurred_at": .string(time), "data": .object(["type": .string(type)])])
}

extension BabyCareInstant {
  /// A moment known only by the wall clock (another boot): holds go by their wall-clock rule.
  static func wall(_ date: Date) -> BabyCareInstant { BabyCareInstant(date: date, boot: "wall-clock-only", uptime: 0) }
}

@main
struct BabyCareGlanceTests {
  static func main() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Håfa care glance " + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    var count = 0
    func check(_ condition: @autoclosure () throws -> Bool, _ label: String) throws {
      guard try condition() else { print("FAILED: " + label); throw NSError(domain: label, code: count) }
      count += 1
    }
    func store(_ name: String, _ snapshot: Data = glanceSnapshot()) throws -> BabyCareStore {
      let root = folder.appendingPathComponent(name)
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let store = BabyCareStore(directory: root, tokens: MemoryTokens())
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot, owner: "leon", installation: "install-1")
      return store
    }
    func glance(_ store: BabyCareStore, at date: Date) throws -> BabyCareGlance? {
      guard case .glance(let glance) = BabyCareTimeline.content(at: date, state: try store.state(), pending: try store.pending()) else { return nil }
      return glance
    }
    let utc = TimeZone(identifier: "UTC")!, english = Locale(identifier: "en_US_POSIX")
    // The system puts a narrow no-break space before AM.
    func asOf(_ glance: BabyCareGlance) -> String? { BabyCareWords.asOf(glance, timeZone: utc, locale: english)?.replacingOccurrences(of: "\u{202F}", with: " ") }

    do {
      // Signed out, cleared, or never set up: only "Open Håfa Baby", whatever the files held before.
      try check(BabyCareTimeline.content(at: Date(), state: nil, pending: []) == .openApp, "no state opens the app")
      try check(BabyCareTimeline.content(at: Date(), state: BabyCareState(), pending: []) == .openApp, "no snapshot opens the app")
      let now = at("2026-12-06T03:20:30Z")
      try check(BabyCareTimeline.entryDates(from: now, state: nil) == [now] && BabyCareTimeline.entryDates(from: now, state: BabyCareState()) == [now],
                "signed out: one entry")
      let signedOut = try store("signed-out")
      try signedOut.enqueue(kind: .log, recordId: nil, body: diaper("wet", at: "2026-12-06T03:20:00Z"))
      try signedOut.clearSession()
      try check(BabyCareTimeline.content(at: at("2026-12-06T03:30:00Z"), state: try signedOut.state(), pending: try signedOut.pending()) == .openApp,
                "sign-out leaves only Open Håfa Baby")
      var notSignedIn = try store("not-signed-in").state()
      notSignedIn.snapshot?.signedIn = false
      try check(BabyCareTimeline.content(at: at("2026-12-06T03:30:00Z"), state: notSignedIn, pending: []) == .openApp, "signed_in false opens the app")
      // A revoked token (401) takes the snapshot with it.
      let revoked = try store("revoked")
      try revoked.requireReconnect(revoked: true, token: "hfbc_v1.one.secret")
      try check(BabyCareTimeline.content(at: at("2026-12-06T03:30:00Z"), state: try revoked.state(), pending: []) == .openApp, "401 opens the app")
      try check(BabyCareWords.openApp == "Open Håfa Baby", "the words")
    }

    do {
      // Access nobody has confirmed for a day shows only "Open Håfa Baby", not a day-old glance.
      let care = try store("lapse")
      try check(try glance(care, at: at("2026-12-07T03:12:00Z")) != nil, "just under a day still shows the glance")
      try check(BabyCareTimeline.content(at: at("2026-12-07T03:12:01Z"), state: try care.state(), pending: []) == .openApp, "over a day opens the app")
      // It's the confirmation that counts, not how new the snapshot is.
      let old = try store("lapse-confirmed", glanceSnapshot(asOf: "2026-12-07T03:00:00Z", confirmed: "2026-12-06T03:00:00Z"))
      try check(BabyCareTimeline.content(at: at("2026-12-07T03:00:01Z"), state: try old.state(), pending: []) == .openApp, "a fresh snapshot with day-old access opens the app")
      let garbled = try store("lapse-garbled", glanceSnapshot(confirmed: "not a time"))
      try check(BabyCareTimeline.content(at: at("2026-12-06T03:13:00Z"), state: try garbled.state(), pending: []) == .openApp, "an unreadable confirmation opens the app")
      let ahead = try store("lapse-ahead", glanceSnapshot(confirmed: "2026-12-06T03:15:00Z"))
      try check(try glance(ahead, at: at("2026-12-06T03:13:00Z")) != nil, "a confirmation a couple of minutes ahead (clock skew) still shows")
      let unsaid = try store("lapse-unsaid", glanceSnapshot(confirmed: nil))
      try check(BabyCareTimeline.content(at: at("2026-12-06T03:13:00Z"), state: try unsaid.state(), pending: []) == .openApp, "unconfirmed access opens the app")
      // An accepted fetch by the extension confirms it again.
      let fetched = try store("lapse-fetched")
      let session = try fetched.state().session!
      try fetched.publishFetched(glanceSnapshot(asOf: "2026-12-07T03:00:00Z", confirmed: nil), identity: session.identity, tokenVersion: session.tokenVersion)
      try check(try glance(fetched, at: at("2026-12-08T02:59:00Z")) != nil, "a day from the extension's fetch")
    }

    do {
      // Staleness: "as of" appears once the snapshot is over 30 minutes old, with the date once it's another day.
      let care = try store("stale")
      try check(try glance(care, at: at("2026-12-06T03:42:00Z"))?.staleSince == nil, "30 minutes is still fresh")
      let stale = try glance(care, at: at("2026-12-06T03:43:00Z"))!
      try check(stale.staleSince == at("2026-12-06T03:12:00.123456+00:00"), "31 minutes is stale")
      try check(asOf(stale) == "as of 3:12 AM", "as of the time")
      try check(asOf(try glance(care, at: at("2026-12-06T03:20:00Z"))!) == nil, "fresh says nothing")
      let tomorrow = try glance(care, at: at("2026-12-07T01:00:00Z"))!
      try check(asOf(tomorrow) == "as of Dec 6 at 3:12 AM", "as of another day names it")
    }

    do {
      // Today's counts in the profile's zone (Guam), and back to 0 at its midnight, however long since the last snapshot.
      let care = try store("midnight")
      let before = try glance(care, at: at("2026-12-06T13:59:59Z"))!
      try check(before.wet == 2 && before.dirty == 2, "a both counts once in each")
      try check(BabyCareWords.counts(before) == "2 wet / 2 dirty today", "counts line")
      try check(BabyCareWords.spokenCounts(before) == "2 wet and 2 dirty diapers today", "spoken counts")
      let after = try glance(care, at: at("2026-12-06T14:00:00Z"))!
      try check(after.wet == 0 && after.dirty == 0, "midnight in Guam resets them")
      try check(after.lastFeedAt == at("2026-12-06T01:02:00Z"), "the last feed doesn't reset")
      let dates = BabyCareTimeline.entryDates(from: at("2026-12-06T03:20:30Z"), state: try care.state())
      try check(dates.contains(at("2026-12-06T14:00:00Z")), "a midnight entry")
      try check(dates.contains(at("2026-12-07T14:00:00Z")), "and the one after, for a phone that doesn't reload")
      try check(dates.contains(at("2026-12-06T03:12:00.123456+00:00").addingTimeInterval(30 * 60 + 1)), "an entry where it goes stale")
      try check(dates.contains(at("2026-12-06T03:12:00.123456+00:00").addingTimeInterval(24 * 3600 + 1)), "an entry where access lapses")
      try check(dates.first == at("2026-12-06T03:20:30Z") && dates == dates.sorted() && Set(dates).count == dates.count, "starts now, in order")
      try check((1...60).allSatisfy { dates.contains(at("2026-12-06T03:20:00Z").addingTimeInterval(Double($0) * 60)) }, "every minute for an hour")
      try check(dates.last! <= at("2026-12-06T03:20:30Z").addingTimeInterval(2 * 86_400), "nothing past two days")
      // The phone in another zone changes nothing: the day is the profile's.
      let entries = dates.map { BabyCareTimeline.content(at: $0, state: try? care.state(), pending: []) }
      try check(entries.contains { if case .glance(let one) = $0 { return one.wet == 0 } else { return false } }, "an entry past midnight shows 0")
    }

    do {
      // A Wet tapped on the widget shows at once, offline too, and isn't counted again once a snapshot has it.
      let care = try store("pending")
      try care.enqueue(kind: .log, recordId: nil, body: diaper("wet", at: "2026-12-06T03:20:00Z"))
      try care.enqueue(kind: .log, recordId: nil, body: diaper("both", at: "2026-12-06T02:30:00Z"))
      let waiting = try glance(care, at: at("2026-12-06T03:21:00Z"))!
      try check(waiting.wet == 4 && waiting.dirty == 3, "queued taps count")
      try check(waiting.note == .waiting && BabyCareWords.note(waiting) == "Waiting to sync", "and say they're waiting")
      // The server has the wet now: its snapshot lists it as "+00:00" with microseconds, the same instant.
      let sent = String(data: glanceSnapshot(asOf: "2026-12-06T03:22:00Z"), encoding: .utf8)!
        .replacingOccurrences(of: #"{"at":"2026-12-06T02:30:00Z","type":"dirty"}"#,
                              with: #"{"at":"2026-12-06T02:30:00Z","type":"dirty"},{"at":"2026-12-06T03:20:00.000000+00:00","type":"wet"}"#)
      try care.publish(Data(sent.utf8), owner: "leon", installation: "install-1")
      let synced = try glance(care, at: at("2026-12-06T03:23:00Z"))!
      try check(synced.wet == 4 && synced.dirty == 3, "the same diaper isn't counted twice")
      let identity = try care.state().session!.identity
      func queued(_ id: String, _ body: BabyCareJSON, child: String = "child-a", identity: BabyCareIdentity) -> BabyCarePendingTap {
        BabyCarePendingTap(id: id, kind: .log, recordId: nil, body: body, createdAt: "", attempts: 0, spaceId: "space-a", childId: child,
                           generation: 1, identity: identity)
      }
      // A same-second diaper of another type is another diaper.
      try check(BabyCareTimeline.diaperCounts(at: at("2026-12-06T03:23:00Z"), snapshot: try care.state().snapshot!,
                                              pending: [queued("x", diaper("dirty", at: "2026-12-06T02:00:00Z"), identity: identity)]).dirty == 3, "another type counts")
      // Another baby's taps, or another session's (another account, or from before a sign-out), never count here.
      var stranger = identity
      stranger.owner = "bee"
      for (label, other) in [("baby", queued("y", diaper("wet", at: "2026-12-06T03:00:00Z"), child: "child-b", identity: identity)),
                             ("session", queued("z", diaper("wet", at: "2026-12-06T03:00:00Z"), identity: stranger))] {
        guard case .glance(let elsewhere) = BabyCareTimeline.content(at: at("2026-12-06T03:23:00Z"), state: try care.state(), pending: [other]) else {
          return try check(false, "glance")
        }
        try check(elsewhere.wet == 3 && elsewhere.note == nil, "another \(label)'s tap doesn't count or wait here")
      }
      try care.complete(try care.pending()[0].id)
      try care.complete(try care.pending()[0].id)
      try check(try glance(care, at: at("2026-12-06T03:23:00Z"))!.note == nil, "sent taps stop waiting")
    }

    do {
      // Wet, Dirty and Both queue the API's diaper body, with a client ID, and show at once.
      let care = try store("intent")
      let body = LogDiaperIntent.body(type: .both, id: "client-id", at: at("2026-12-06T03:20:00Z"))
      try check(body == .object(["id": .string("client-id"), "kind": .string("diaper"), "occurred_at": .string("2026-12-06T03:20:00Z"),
                                 "data": .object(["type": .string("both")])]), "the care records body")
      for type in [BabyDiaperType.wet, .dirty, .both] {
        try care.enqueue(kind: .log, recordId: nil, body: LogDiaperIntent.body(type: type, at: at("2026-12-06T03:20:00Z")))
      }
      let tapped = try glance(care, at: at("2026-12-06T03:20:30Z"))!
      try check(tapped.wet == 4 && tapped.dirty == 4 && tapped.note == .waiting, "three taps: wet +2, dirty +2")
      try check(Set(try care.pending().compactMap { tap -> String? in
        guard case .object(let body) = tap.body, case .string(let id)? = body["id"] else { return nil }
        return id
      }).count == 3, "each tap has its own client ID")
      try check(BabyCareTimeline.widgetKind == "HafaBabyCare", "the kind the intent reloads")
    }

    do {
      // A double tap logs one diaper; Wet then Dirty is two; the same type again after 5 seconds is another diaper.
      let care = try store("double-tap")
      let first = try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:00Z"))
      let again = try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:01Z"))
      try check(first != nil && again == nil && care.pending().count == 1, "a double tap queues one")
      try check(try glance(care, at: at("2026-12-06T03:20:02Z"))!.wet == 3, "and the widget shows that one")
      try check(try care.enqueueDiaper(type: "dirty", now: at("2026-12-06T03:20:02Z")) != nil, "Wet then Dirty is two diapers")
      try check(try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:06Z")) != nil, "the same type 6 seconds later is another")
      try check(try care.pending().count == 3, "three queued")
      // A repeat of a diaper the widget already has from the snapshot (sent, or logged in the app a moment ago) is one too.
      try check(try care.enqueueDiaper(type: "dirty", now: at("2026-12-06T02:30:03Z")) == nil, "a repeat of the snapshot's diaper")
      // Two processes tapping at once still log one: the check and the write are under one lock.
      let other = BabyCareStore(directory: folder.appendingPathComponent("double-tap"), tokens: care.tokens)
      let firstBoth = try other.enqueueDiaper(type: "both", now: at("2026-12-06T03:21:00Z"))
      let secondBoth = try care.enqueueDiaper(type: "both", now: at("2026-12-06T03:21:01Z"))
      try check(firstBoth != nil && secondBoth == nil, "across stores")
    }

    do {
      // Sent, but the snapshot fetch after it failed: the diaper still counts, and "as of" and the confirmation don't move.
      let care = try store("sent-fetch-failed")
      let before = try care.state().snapshot!
      try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:00Z"))
      let client = BabyCareSyncClient(store: care, transport: { request in
        if request.httpMethod == "GET" { throw URLError(.timedOut) }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
      })
      let refreshed = await client.refreshSnapshot()
      let after = try care.state().snapshot!
      try check(!refreshed && care.pending().isEmpty, "sent, not refreshed")
      try check(after.today.diapers.contains { $0.type == "wet" && at($0.at) == at("2026-12-06T03:20:00Z") } && after.today.wet == before.today.wet + 1,
                "folded into today's diapers")
      try check(after.asOf == before.asOf && after.accessConfirmedAt == before.accessConfirmedAt, "as of and the confirmation unchanged")
      try check(try glance(care, at: at("2026-12-06T03:21:00Z"))!.wet == 3, "the widget still counts it")
      // Folding twice, or the API's own copy arriving later, doesn't count it again.
      try care.publish(String(data: glanceSnapshot(asOf: "2026-12-06T03:22:00Z"), encoding: .utf8)!
        .replacingOccurrences(of: #"{"at":"2026-12-06T02:30:00Z","type":"dirty"}"#,
                              with: #"{"at":"2026-12-06T02:30:00Z","type":"dirty"},{"at":"2026-12-06T03:20:00.000000+00:00","type":"wet"}"#)
        .data(using: .utf8)!, owner: "leon", installation: "install-1")
      try check(try glance(care, at: at("2026-12-06T03:23:00Z"))!.wet == 3, "the API's copy replaces it")
    }

    do {
      // Status lines: the note and "as of" together, never one hiding the other; the inline line reads "as of" aloud.
      let care = try store("status")
      try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:00Z"))
      let stale = try glance(care, at: at("2026-12-06T04:00:00Z"))!
      try check(BabyCareWords.status(stale, timeZone: utc, locale: english)?.replacingOccurrences(of: "\u{202F}", with: " ")
                == "Waiting to sync · as of 3:12 AM", "both on the rectangular widget")
      let inline = BabyCareWords.inline(stale, timeZone: utc, locale: english)
      try check(inline.spoken.replacingOccurrences(of: "\u{202F}", with: " ") == "Last fed 2 hours 58 minutes ago, as of 3:12 AM", "VoiceOver hears as of")
      try check(inline.text.replacingOccurrences(of: "\u{202F}", with: " ") == "Fed 2h 58m ago · as of 3:12 AM", "and sees it")
      let fresh = try glance(care, at: at("2026-12-06T03:21:00Z"))!
      try check(BabyCareWords.inline(fresh).spoken == "Last fed 2 hours 19 minutes ago" && BabyCareWords.status(fresh) == "Waiting to sync", "fresh says no as of")
    }

    do {
      // Day boundaries across DST, in the profile's zone, whatever zone the phone is in.
      let phone = TimeZone.current.identifier
      func setPhone(_ zone: String) { setenv("TZ", zone, 1); tzset(); NSTimeZone.resetSystemTimeZone() }
      defer { setPhone(phone) }
      setPhone("Asia/Tokyo")
      try check(TimeZone.current.identifier == "Asia/Tokyo", "the phone is in Tokyo")
      func bounds(_ zone: String, _ moment: String) throws -> (Date, Date) {
        var snapshot = try store("dst-\(zone.replacingOccurrences(of: "/", with: "-"))-\(moment)").state().snapshot!
        snapshot.timeZone = zone
        return BabyCareTimeline.day(containing: at(moment), snapshot: snapshot)
      }
      // New York, spring forward (23 hours) and fall back (25 hours).
      let spring = try bounds("America/New_York", "2026-03-08T12:00:00Z")
      try check(spring == (at("2026-03-08T05:00:00Z"), at("2026-03-09T04:00:00Z")), "New York's 23-hour day")
      let fall = try bounds("America/New_York", "2026-11-01T12:00:00Z")
      try check(fall == (at("2026-11-01T04:00:00Z"), at("2026-11-02T05:00:00Z")), "New York's 25-hour day")
      // Havana skips midnight on 2026-03-08: the day starts at 01:00, and the next one at the next midnight, not 01:00.
      let havana = try bounds("America/Havana", "2026-03-08T12:00:00Z")
      try check(havana == (at("2026-03-08T05:00:00Z"), at("2026-03-09T04:00:00Z")), "Havana's day without a midnight: \(havana)")
      let eve = try bounds("America/Havana", "2026-03-07T12:00:00Z")
      try check(eve == (at("2026-03-07T05:00:00Z"), at("2026-03-08T05:00:00Z")), "the day before it: \(eve)")
      // Guam's day, with the phone in Tokyo.
      let guam = try bounds("Pacific/Guam", "2026-12-06T03:12:00Z")
      try check(guam == (at("2026-12-05T14:00:00Z"), at("2026-12-06T14:00:00Z")), "the profile's day, not the phone's")
      // Only a zone the phone can't read falls back to the phone's.
      let unknown = try bounds("Nowhere/Invalid", "2026-12-06T03:12:00Z")
      try check(unknown == (at("2026-12-05T15:00:00Z"), at("2026-12-06T15:00:00Z")), "an unreadable profile zone uses Tokyo's day")
      // A Havana diaper at 00:30 on Mar 9 is Mar 9's, not Mar 8's.
      var snapshot = try store("dst-count").state().snapshot!
      snapshot.timeZone = "America/Havana"
      snapshot.today.diapers = [BabyCareDiaper(at: "2026-03-09T04:30:00Z", type: "wet")]
      try check(BabyCareTimeline.diaperCounts(at: at("2026-03-08T20:00:00Z"), snapshot: snapshot, pending: []).wet == 0, "not counted on Mar 8")
    }

    do {
      // A tap with a token that isn't the session's own isn't swallowed: nothing is queued, and the widget says to reconnect.
      let care = try store("reconnect-tap")
      try care.tokens.write("hfbc_v1.stranger.secret")
      do { try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:00Z")); try check(false, "the tap is refused") }
      catch BabyCareError.reconnectRequired { count += 1 }
      let refused = try glance(care, at: at("2026-12-06T03:20:30Z"))!
      try check(try care.pending().isEmpty && refused.wet == 2, "nothing queued or counted")
      try check(BabyCareWords.note(refused) == "Open Håfa Baby to reconnect", "the widget says to reconnect")
      // The app renews the token: taps go in again, and the note goes.
      try care.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: glanceSnapshot(), owner: "leon", installation: "install-1")
      try check(try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:21:00Z")) != nil, "renewed: the tap goes in")
      try check(try glance(care, at: at("2026-12-06T03:21:30Z"))!.note == .waiting, "and waits to sync")
    }

    do {
      // #938, before birth: the week, day and days to go on the profile's calendar (turning over at its midnight), any
      // contraction session, and nothing of care.
      let pregnancy = #","pregnancy":{"due_date":"2026-12-10","week":39,"day":3,"days_to_go":4}"#
      let contractions = #","contractions":{"count":3,"last_at":"2026-12-06T03:10:00Z"}"#
      let care = try store("expecting", glanceSnapshot(stage: "expecting", extra: pregnancy + contractions))
      guard case .expecting(let now) = BabyCareTimeline.content(at: at("2026-12-06T03:12:00Z"), state: try care.state(), pending: []) else {
        return try check(false, "expecting")
      }
      try check(now.week == 39 && now.day == 3 && now.daysToGo == 4, "39w 3d, 4 days to go")
      try check(BabyCareWords.weekDay(now) == "Week 39 · Day 3" && BabyCareWords.daysToGo(now) == "4 days to go", "the small widget's lines")
      try check(BabyCareWords.expectingLine(now) == "39w 3d · 4 days to go", "the Lock Screen line")
      try check(BabyCareWords.contractions(now) == "Contractions · last 2m ago", "the contraction line")
      try check(BabyCareWords.spokenExpecting(now) == "Week 39, day 3. 4 days to go. 3 contractions this session, the last 2 minutes ago.", "spoken")
      // Guam's midnight is 14:00Z: the next day is 39w 4d with 3 to go, with no new snapshot.
      guard case .expecting(let tomorrow) = BabyCareTimeline.content(at: at("2026-12-06T14:00:00Z"), state: try care.state(), pending: []) else {
        return try check(false, "expecting tomorrow")
      }
      try check(tomorrow.week == 39 && tomorrow.day == 4 && tomorrow.daysToGo == 3, "turns over at the profile's midnight")
      try check(tomorrow.contractions == nil && BabyCareWords.contractions(tomorrow) == nil, "a session over two hours old isn't shown")
      let dates = BabyCareTimeline.entryDates(from: at("2026-12-06T03:12:30Z"), state: try care.state())
      try check(dates.contains(at("2026-12-06T05:10:01Z")), "an entry where the session lapses")
      for (due, expected) in [("2026-12-06", "Due today"), ("2026-12-07", "1 day to go"), ("2026-12-03", "3 days past due")] {
        let dated = try store("expecting-\(due)", glanceSnapshot(stage: "expecting", extra: #","pregnancy":{"due_date":"\#(due)","week":0,"day":0,"days_to_go":0}"#))
        guard case .expecting(let shown) = BabyCareTimeline.content(at: at("2026-12-06T03:12:00Z"), state: try dated.state(), pending: []) else {
          return try check(false, due)
        }
        try check(BabyCareWords.daysToGo(shown) == expected, expected)
      }
      // No care: a diaper tap is refused before birth, and nothing is queued.
      do { _ = try care.enqueueDiaper(type: "wet", now: at("2026-12-06T03:12:00Z")); try check(false, "refused before birth") }
      catch BabyCareError.notBorn { count += 1 }
      try check(try care.pending().isEmpty, "nothing queued for an unborn baby")
      // The other stages: a plain line asking for the date the app needs; a snapshot that doesn't say waits for the app.
      for (stage, message) in [("unknown", "Add a due date or birth date in Håfa Baby"), ("needs_birth", "Add the birth date in Håfa Baby")] {
        let other = try store("stage-\(stage)", glanceSnapshot(stage: stage))
        try check(BabyCareTimeline.content(at: at("2026-12-06T03:12:00Z"), state: try other.state(), pending: []) == .addDates(message), message)
        do { _ = try other.enqueueDiaper(type: "wet", now: at("2026-12-06T03:12:00Z")); try check(false, "refused \(stage)") }
        catch BabyCareError.notBorn { count += 1 }
      }
      let unsaid = try store("stage-unsaid", glanceSnapshot(stage: nil))
      try check(BabyCareTimeline.content(at: at("2026-12-06T03:12:00Z"), state: try unsaid.state(), pending: []) == .openApp, "no stage: open the app")
      do { _ = try unsaid.enqueueDiaper(type: "wet", now: at("2026-12-06T03:12:00Z")); try check(false, "refused without a stage") }
      catch BabyCareError.notBorn { count += 1 }
      // An API from before stages: its fetch keeps the stage the app published.
      let session = try care.state().session!
      try care.publishFetched(glanceSnapshot(asOf: "2026-12-06T03:20:00Z", stage: nil), identity: session.identity, tokenVersion: session.tokenVersion)
      try check(try care.state().snapshot?.stage == "expecting" && care.state().snapshot?.pregnancy?.week == 39, "an old API's fetch keeps the stage")
      // A contraction exactly two hours before the entry is still the session (contractions.ts `sessionGap`, inclusive).
      let edge = try store("expecting-two-hours", glanceSnapshot(stage: "expecting", extra: pregnancy + #","contractions":{"count":2,"last_at":"2026-12-06T01:12:00Z"}"#))
      guard case .expecting(let twoHours) = BabyCareTimeline.content(at: at("2026-12-06T03:12:00Z"), state: try edge.state(), pending: []),
        case .expecting(let past) = BabyCareTimeline.content(at: at("2026-12-06T03:12:01Z"), state: try edge.state(), pending: []) else {
        return try check(false, "expecting at two hours")
      }
      try check(BabyCareWords.contractions(twoHours) == "Contractions · last 2h ago" && past.contractions == nil, "two hours on the dot is still the session")
      // Stale (the old API's fetch above was as of 3:20): VoiceOver says "as of", as the rows it reads do.
      guard case .expecting(let stale) = BabyCareTimeline.content(at: at("2026-12-06T03:51:00Z"), state: try care.state(), pending: []) else {
        return try check(false, "expecting stale")
      }
      let staleSpoken = BabyCareWords.spokenExpecting(stale, timeZone: utc, locale: english).replacingOccurrences(of: "\u{202F}", with: " ")
      try check(staleSpoken.hasSuffix(" ago. As of 3:20 AM."), "stale VoiceOver says as of: \(staleSpoken)")
      // And the note: a refused token's "Open Håfa Baby to reconnect", before "as of".
      try care.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      guard case .expecting(let refusedExpecting) = BabyCareTimeline.content(at: at("2026-12-06T03:51:00Z"), state: try care.state(), pending: []) else {
        return try check(false, "expecting refused")
      }
      let refusedSpoken = BabyCareWords.spokenExpecting(refusedExpecting, timeZone: utc, locale: english).replacingOccurrences(of: "\u{202F}", with: " ")
      try check(refusedSpoken.hasSuffix(" ago. Open Håfa Baby to reconnect. As of 3:20 AM."), "VoiceOver says to reconnect: \(refusedSpoken)")
      try care.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: glanceSnapshot(asOf: "2026-12-06T03:20:00Z", stage: "expecting", extra: pregnancy + contractions),
                         owner: "leon", installation: "install-1")
      // 44 weeks 6 days with no birth date is still expecting; the profile's next midnight, the app needs the birth date.
      let late = try store("expecting-late", glanceSnapshot(stage: "expecting", extra: #","pregnancy":{"due_date":"2026-11-02","week":44,"day":6,"days_to_go":-34}"#))
      guard case .expecting(let last) = BabyCareTimeline.content(at: at("2026-12-06T13:59:59Z"), state: try late.state(), pending: []) else {
        return try check(false, "44w 6d")
      }
      try check(last.week == 44 && last.day == 6 && BabyCareTimeline.latestPregnancyDays == 314, "44w 6d is still expecting")
      try check(BabyCareTimeline.content(at: at("2026-12-06T14:00:00Z"), state: try late.state(), pending: []) == .addDates("Add the birth date in Håfa Baby"),
                "past it at the profile's midnight: add the birth date")
      // Havana skips midnight on 2026-03-08 (its day starts at 01:00, 23 hours before the next): still one day to go.
      let havana = String(data: glanceSnapshot(asOf: "2026-03-08T15:00:00Z", confirmed: "2026-03-08T15:00:00Z", stage: "expecting",
                                               extra: #","pregnancy":{"due_date":"2026-03-09","week":39,"day":6,"days_to_go":1}"#), encoding: .utf8)!
        .replacingOccurrences(of: "Pacific/Guam", with: "America/Havana")
      let skipped = try store("expecting-havana", Data(havana.utf8))
      guard case .expecting(let dst) = BabyCareTimeline.content(at: at("2026-03-08T16:00:00Z"), state: try skipped.state(), pending: []) else {
        return try check(false, "expecting in Havana")
      }
      try check(dst.daysToGo == 1 && dst.week == 39 && dst.day == 6, "a day that skips midnight is still a day (\(dst.week)w \(dst.day)d, \(dst.daysToGo))")
      // The birth date added: the next publish switches it to care.
      try care.publish(glanceSnapshot(asOf: "2026-12-06T03:25:00Z"), owner: "leon", installation: "install-1")
      guard case .glance = BabyCareTimeline.content(at: at("2026-12-06T03:26:00Z"), state: try care.state(), pending: []) else {
        return try check(false, "born now")
      }
      count += 1
    }

    do {
      // Undo (#938): "Wet logged · Undo" for ten seconds. Still queued: taken out. Already sent: an undo queued behind
      // it, and the count drops at once and stays down even if a snapshot still lists it.
      let care = try store("undo")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let tap = try care.enqueueDiaper(type: "wet", now: tapped), case .object(let body) = tap.body, case .string(let record)? = body["id"] else {
        return try check(false, "logged")
      }
      guard case .glance(let shown) = BabyCareTimeline.content(at: tapped.addingTimeInterval(3), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(shown.undo?.recordId == record && BabyCareWords.logged(shown.undo!) == "Wet logged" && shown.wet == 3, "Wet logged · Undo")
      guard case .glance(let later) = BabyCareTimeline.content(at: tapped.addingTimeInterval(10), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance later")
      }
      try check(later.undo == nil, "gone after ten seconds")
      try check(BabyCareTimeline.entryDates(from: tapped, state: try care.state()).contains(tapped.addingTimeInterval(10)), "an entry where it goes")
      try check(try care.undoDiaper(recordId: record, now: tapped.addingTimeInterval(4)) == .removed, "still queued: removed")
      try check(try care.pending().isEmpty, "nothing will be sent")
      guard case .glance(let undone) = BabyCareTimeline.content(at: tapped.addingTimeInterval(5), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance undone")
      }
      try check(undone.wet == 2 && undone.undo == nil, "the count drops and Undo goes")
      try check(try care.undoDiaper(recordId: record) == .nothing, "a second Undo does nothing")
      // Sent already (folded into the snapshot): an undo goes to the API.
      guard let sentTap = try care.enqueueDiaper(type: "dirty", now: tapped.addingTimeInterval(20)), case .object(let sentBody) = sentTap.body,
        case .string(let sent)? = sentBody["id"] else { return try check(false, "second log") }
      try care.complete(sentTap.id)
      try check(try care.state().snapshot!.today.dirty == 3, "folded in once sent")
      try check(try care.undoDiaper(recordId: sent, now: tapped.addingTimeInterval(24)) == .queued, "sent: an undo is queued")
      guard case .glance(let rightAway) = BabyCareTimeline.content(at: tapped.addingTimeInterval(25), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance right away")
      }
      try check(rightAway.dirty == 2, "the count drops at once")
      let queued = try care.pending()
      try check(queued.count == 1 && queued[0].kind == .undo && queued[0].path == "api/v1/baby/care/records/\(sent)/undo", "to the undo route")
      try check(BabyCareTimeline.needsFetch(try care.state(), pending: queued, now: .wall(tapped.addingTimeInterval(25))), "the timeline sends it")
      // A snapshot fetched before the API heard the undo still lists the diaper: it isn't counted.
      let stale = String(data: glanceSnapshot(asOf: "2026-12-06T03:20:30Z"), encoding: .utf8)!
        .replacingOccurrences(of: #"{"at":"2026-12-06T02:30:00Z","type":"dirty"}"#,
                              with: #"{"at":"2026-12-06T02:30:00Z","type":"dirty"},{"at":"2026-12-06T03:20:20.000000+00:00","type":"dirty"}"#)
      try care.publish(Data(stale.utf8), owner: "leon", installation: "install-1")
      guard case .glance(let afterSent) = BabyCareTimeline.content(at: tapped.addingTimeInterval(40), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance after sent")
      }
      try check(afterSent.dirty == 2, "an undone diaper isn't counted from an older snapshot")
      // In flight (held by a sender): an undo is queued behind it, never in front.
      guard let flying = try care.enqueueDiaper(type: "both", now: tapped.addingTimeInterval(60)), case .object(let flyingBody) = flying.body,
        case .string(let flyingId)? = flyingBody["id"] else { return try check(false, "third log") }
      guard case .tap(let claimed, _, _) = try care.claimNext(claim: "sender", now: .now()) else { return try check(false, "claimed") }
      try check(claimed.kind == .undo, "the earlier undo goes first, in order")
      try care.complete(claimed.id)
      guard case .tap(let held, _, _) = try care.claimNext(claim: "sender", now: .now()) else { return try check(false, "claimed log") }
      let counted = try glance(care, at: tapped.addingTimeInterval(62))!
      try check(held.id == flying.id && care.undoDiaper(recordId: flyingId, now: tapped.addingTimeInterval(63)) == .queued, "in flight: queued, not removed")
      try check(try care.pending().map(\.kind) == [.log, .undo], "behind the log")
      let dropped = try glance(care, at: tapped.addingTimeInterval(64))!
      try check(counted.wet == dropped.wet + 1 && counted.dirty == dropped.dirty + 1, "the count drops at once, with its log still queued")
    }

    do {
      // The API refused the undo (too late, or changed in the app): the diaper counts again, and the widget says so.
      let care = try store("undo-refused")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let tap = try care.enqueueDiaper(type: "wet", now: tapped), let record = tap.clientId else { return try check(false, "logged") }
      try care.complete(tap.id)
      try check(try care.undoDiaper(recordId: record, now: tapped.addingTimeInterval(3)) == .queued, "queued")
      try check(try glance(care, at: tapped.addingTimeInterval(4))!.wet == 2, "uncounted while it waits")
      // The sender drops a 409 (flushPending); at a fixed time here, so the widget's day and access stay this test's.
      let refusedAt = tapped.addingTimeInterval(6)
      try care.drop(try care.pending()[0].id, error: "Something changed in Håfa Baby. Open it to check.", now: refusedAt)
      try check(try care.pending().isEmpty && care.state().recentLogs!.first { $0.recordId == record }!.refusedAt.flatMap(BabyCareShared.instant) == refusedAt,
                "the undo is dropped, and when is kept")
      let back = try glance(care, at: refusedAt.addingTimeInterval(1))!
      try check(back.wet == 3 && back.undo == nil, "it counts again, and Undo doesn't come back")
      try check(BabyCareWords.note(back) == "Too late to undo. Fix it in the app.", "the widget says it was too late")
      try check(BabyCareTimeline.entryDates(from: refusedAt, state: try care.state()).contains(refusedAt.addingTimeInterval(60)), "an entry where the note goes")
      try check(try glance(care, at: refusedAt.addingTimeInterval(60))!.note == nil, "gone after a minute")
      try check(try care.undoDiaper(recordId: record, now: tapped.addingTimeInterval(5)) == .nothing, "refused once: not offered again")
    }

    do {
      // A family left (purge): its recent diapers go, even with the session showing another family's baby. Another
      // account's, and a generation still kept, stay.
      let care = try store("purge-logs")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let tap = try care.enqueueDiaper(type: "wet", now: tapped), let current = tap.clientId else { return try check(false, "logged") }
      var state = try care.state()
      let identity = state.session!.identity
      var stranger = identity
      stranger.owner = "bee"
      func log(_ id: String, _ space: String, generation: Int, _ who: BabyCareIdentity) -> BabyCareRecentLog {
        BabyCareRecentLog(recordId: id, type: "wet", at: "2026-12-06T03:19:00Z", undone: true, identity: who,
                          binding: BabyCareBinding(spaceId: space, childId: "child-old", generation: generation), refusedAt: nil)
      }
      state.recentLogs = (state.recentLogs ?? []) + [log("left", "space-old", generation: 1, identity), log("kept", "space-old", generation: 2, identity),
                                                     log("theirs", "space-old", generation: 1, stranger)]
      let encoder = JSONEncoder()
      encoder.keyEncodingStrategy = .convertToSnakeCase
      try encoder.encode(state).write(to: folder.appendingPathComponent("purge-logs").appendingPathComponent(BabyCareShared.stateFile))
      try care.purge(spaceId: "space-old", keepGeneration: 2, owner: "leon")
      try check(try care.state().recentLogs?.map(\.recordId) == [current, "kept", "theirs"], "the left family's go: \(try care.state().recentLogs?.map(\.recordId) ?? [])")
    }

    do {
      // Discarding a queued undo from Sync & recovery: the diaper stays on the API, so it counts again, with no note.
      let care = try store("discard-undo")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let tap = try care.enqueueDiaper(type: "wet", now: tapped), let record = tap.clientId else { return try check(false, "logged") }
      try care.complete(tap.id)
      try check(try care.undoDiaper(recordId: record, now: tapped.addingTimeInterval(3)) == .queued, "queued")
      try check(try glance(care, at: tapped.addingTimeInterval(4))!.wet == 2, "uncounted while it waits")
      try check(try care.discard([care.pending()[0].id], owner: "leon") == 1 && care.pending().isEmpty, "discarded")
      let log = try care.state().recentLogs!.first { $0.recordId == record }!
      let back = try glance(care, at: tapped.addingTimeInterval(20))!
      try check(!log.undone && log.refusedAt == nil && back.wet == 3 && back.note == nil, "it counts again, with no note")
    }

    do {
      // Sent, but the answer was lost (a timeout): the API may have saved it, so Undo keeps the log, which replays by its
      // ID, and queues the undo behind it. The count drops at once all the same.
      let care = try store("undo-lost-answer")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let tap = try care.enqueueDiaper(type: "wet", now: tapped), let record = tap.clientId else { return try check(false, "logged") }
      let client = BabyCareSyncClient(store: care, transport: { _ in throw URLError(.timedOut) })
      let flushed = await client.flushPending()
      try check(flushed.sent == 0 && care.pending().first?.attempts == 1, "the send failed, and the tap was tried")
      try check(try care.undoDiaper(recordId: record, now: tapped.addingTimeInterval(3)) == .queued, "tried once: an undo is queued")
      try check(try care.pending().map(\.kind) == [.log, .undo] && care.pending()[0].id == tap.id, "the log stays, the undo behind it")
      try check(try glance(care, at: tapped.addingTimeInterval(4))!.wet == 2, "the count drops at once")
      // Claimed by a sender that crashed before any answer (its lease lapsed, so nobody holds it): the same.
      let crashedStore = try store("undo-crashed-sender")
      guard let crashed = try crashedStore.enqueueDiaper(type: "dirty", now: tapped), let crashedId = crashed.clientId else { return try check(false, "second") }
      guard case .tap = try crashedStore.claimNext(claim: "crashed", now: BabyCareInstant(date: tapped, boot: "an earlier boot", uptime: 0)) else {
        return try check(false, "claimed")
      }
      try check(try crashedStore.pending()[0].claim == "crashed" && !crashedStore.pending()[0].held(at: .now()) && crashedStore.pending()[0].attempts == 0,
                "claimed, lapsed, never answered")
      try check(try crashedStore.undoDiaper(recordId: crashedId, now: tapped.addingTimeInterval(2)) == .queued, "a crashed sender's tap: an undo is queued")
      try check(try crashedStore.pending().map(\.kind) == [.log, .undo], "the log stays, the undo behind it")
    }

    do {
      // Undo, then the same type again at once: a new diaper, not a double tap. Either way she took the first back.
      let care = try store("undo-again")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let first = try care.enqueueDiaper(type: "wet", now: tapped), let firstId = first.clientId else { return try check(false, "logged") }
      _ = try care.undoDiaper(recordId: firstId, now: tapped.addingTimeInterval(1))
      guard let second = try care.enqueueDiaper(type: "wet", now: tapped.addingTimeInterval(2)), let secondId = second.clientId else {
        return try check(false, "a wet after an undone wet goes in")
      }
      try care.complete(second.id)
      try check(try care.undoDiaper(recordId: secondId, now: tapped.addingTimeInterval(3)) == .queued, "sent, then undone")
      try check(try care.enqueueDiaper(type: "wet", now: tapped.addingTimeInterval(4)) != nil, "and again after a sent one's undo")
      try check(try care.enqueueDiaper(type: "wet", now: tapped.addingTimeInterval(5)) == nil, "a real double tap is still one diaper")
    }

    do {
      // Undo reaches back 15 minutes, like the API (care_widget.UNDO_WINDOW): 14:59 yes, 15:00 no.
      let care = try store("undo-reach")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let old = try care.enqueueDiaper(type: "wet", now: tapped), let oldId = old.clientId,
        let young = try care.enqueueDiaper(type: "dirty", now: tapped.addingTimeInterval(1)), let youngId = young.clientId else { return try check(false, "logged") }
      try check(try care.undoDiaper(recordId: oldId, now: tapped.addingTimeInterval(900)) == .nothing, "15:00: too late")
      try check(try care.undoDiaper(recordId: youngId, now: tapped.addingTimeInterval(1 + 899)) == .removed, "14:59: taken back")
      // The token refused: nothing is undone or queued, and the widget says to reconnect.
      guard let refusedTap = try care.enqueueDiaper(type: "both", now: tapped.addingTimeInterval(10)), let refusedId = refusedTap.clientId else {
        return try check(false, "third")
      }
      try care.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      do { _ = try care.undoDiaper(recordId: refusedId, now: tapped.addingTimeInterval(12)); try check(false, "refused token: no undo") }
      catch BabyCareError.reconnectRequired { count += 1 }
      try check(try care.pending().count == 2 && !care.state().recentLogs!.first { $0.recordId == refusedId }!.undone, "nothing undone")
    }

    do {
      // The widget's recent diapers belong to the session and its baby, and survive a token renewal.
      let care = try store("undo-scope")
      let tapped = at("2026-12-06T03:20:00Z")
      guard let tap = try care.enqueueDiaper(type: "wet", now: tapped), let record = tap.clientId else { return try check(false, "logged") }
      try care.configure(token: "hfbc_v1.one.renewed", apiBaseURL: "https://api.example.test", snapshot: glanceSnapshot(), owner: "leon", installation: "install-1")
      try check(try glance(care, at: tapped.addingTimeInterval(2))!.undo?.recordId == record, "a renewal keeps Undo")
      // Another baby on the same account: not this one's to show or undo.
      let other = String(data: glanceSnapshot(), encoding: .utf8)!.replacingOccurrences(of: "child-a", with: "child-b")
      try care.configure(token: "hfbc_v1.one.renewed", apiBaseURL: "https://api.example.test", snapshot: Data(other.utf8), owner: "leon", installation: "install-1")
      try check(try glance(care, at: tapped.addingTimeInterval(3))!.undo == nil, "another baby's widget doesn't offer it")
      try check(try care.undoDiaper(recordId: record, now: tapped.addingTimeInterval(4)) == .nothing, "nor undo it")
      try check(try care.state().recentLogs?.isEmpty ?? true, "configuring another baby keeps none of the first one's")
      // Another account: gone.
      try care.configure(token: "hfbc_v1.bee.secret", apiBaseURL: "https://api.example.test", snapshot: glanceSnapshot(), owner: "bee", installation: "install-1")
      try check(try care.state().recentLogs == nil, "another account starts with none")
    }

    do {
      let care = try store("retry-diaper-undo")
      let start = at("2026-12-06T03:20:00Z"), failed = start.addingTimeInterval(3)
      guard let log = try care.enqueueDiaper(type: "wet", now: start), let record = log.clientId else { return try check(false, "logged") }
      try care.complete(log.id, now: start)
      try check(try care.undoDiaper(recordId: record, now: start.addingTimeInterval(2)) == .queued, "undo needs a send")
      let queued = try care.timelineInput()
      let firstRedraw = BabyCareTimeline.reloadDate(from: .wall(start.addingTimeInterval(2)), state: queued.state, pending: queued.pending)
      try check(firstRedraw == start.addingTimeInterval(32), "reserve a retry before a slow send finishes")
      let partial = BabyCareSyncClient(store: care, transport: { request in
        let get = request.httpMethod == "GET"
        return (get ? glanceSnapshot() : Data(), HTTPURLResponse(url: request.url!, statusCode: get ? 200 : 503, httpVersion: nil, headerFields: nil)!)
      }, now: { .wall(failed) })
      let refreshed = await partial.refresh()
      let input = try care.timelineInput(), redraw = failed.addingTimeInterval(4)
      try check(refreshed && input.pending.first?.kind == .undo, "the failed Undo stays queued after a successful GET")
      let retry = BabyCareTimeline.reloadDate(from: .wall(redraw), state: input.state, pending: input.pending)
      try check(retry == failed.addingTimeInterval(30), "request a timeline at cooldown expiry before the server stops accepting Undo")
      try check(!BabyCareTimeline.needsFetch(input.state, pending: input.pending, now: .wall(redraw)), "no immediate retry")
      try check(BabyCareTimeline.needsFetch(input.state, pending: input.pending, now: .wall(retry)), "retry when scheduled")
      let recovered = BabyCareSyncClient(store: care, transport: { request in
        guard request.url!.path.hasSuffix("/undo") else { throw URLError(.badURL) }
        return (Data(), HTTPURLResponse(url: request.url!, statusCode: 204, httpVersion: nil, headerFields: nil)!)
      }, now: { .wall(retry) })
      let result = await recovered.flushPending()
      try check(result.sent == 1 && result.remaining == 0, "the queued undo goes through on retry")
    }

    do {
      let retry = try store("failed-send-good-fetch")
      let tapped = Date()
      try retry.enqueueDiaper(type: "wet", now: tapped)
      let partial = BabyCareSyncClient(store: retry, transport: { request in
        let get = request.httpMethod == "GET"
        return (get ? glanceSnapshot() : Data(), HTTPURLResponse(url: request.url!, statusCode: get ? 200 : 503, httpVersion: nil, headerFields: nil)!)
      })
      let changed = await partial.refresh()
      let input = try retry.timelineInput(), now = Date()
      try check(changed && input.pending.first?.attempts == 1, "the GET succeeded but the POST still waits")
      try check(!BabyCareTimeline.needsFetch(input.state, pending: input.pending, now: .wall(now)), "a redraw cannot immediately retry a failed POST")
      try check(BabyCareTimeline.needsFetch(input.state, pending: input.pending, now: .wall(now.addingTimeInterval(60))), "a later timeline can retry")
    }

    do {
      // A scheduled refresh can take a short wait. Pending taps are drawn locally first.
      let fast = await BabyCareTimeline.settle(within: 1, { try? await Task.sleep(nanoseconds: 50_000_000); return true }, later: {})
      try check(fast, "a quick send is waited for")
      let redrawn = Flag()
      let started = Date()
      let slow = await BabyCareTimeline.settle(within: 0.3, { try? await Task.sleep(nanoseconds: 900_000_000); return true }, later: { redrawn.set() })
      let waited = Date().timeIntervalSince(started)
      try check(!slow && waited < 0.6, "a slow send isn't waited for (\(waited)s)")
      try await Task.sleep(nanoseconds: 900_000_000)
      try check(redrawn.isSet, "and redraws when it finishes")
      // A slow failure changed nothing: no reload, or WidgetKit's budget would go on reloading it. Through the real
      // refresh: the tap's send and the fetch both time out after the redraw.
      let failing = try store("slow-failure")
      try failing.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:00Z"))
      let input = try failing.timelineInput()
      let budget = BabyCareTimeline.redrawWait(pending: input.pending, now: at("2026-12-06T03:20:01Z"))
      try check(BabyCareTimeline.redrawWait(pending: input.pending, now: at("2026-12-06T03:20:15Z")) == 1, "a later retry gets time to send")
      try check(budget == 0 && BabyCareTimeline.redrawWait(pending: []) == 1, "the tap needs no network wait")
      let later = Flag()
      let waitedOnTap = await BabyCareTimeline.settle(within: budget, {
        try? await Task.sleep(nanoseconds: 200_000_000)
        return true
      }, later: { later.set() })
      try check(!waitedOnTap && !later.isSet, "redraw before network completion")
      guard case .glance(let immediate) = BabyCareTimeline.content(at: at("2026-12-06T03:20:01Z"), state: input.state, pending: input.pending)
        else { return try check(false, "local widget") }
      try check(immediate.undo?.type == "wet", "the local tap already offers Undo")
      try await Task.sleep(nanoseconds: 400_000_000)
      try check(later.isSet, "refresh again once the send succeeds")
      let client = BabyCareSyncClient(store: failing, transport: { _ in
        try await Task.sleep(nanoseconds: 300_000_000)
        throw URLError(.timedOut)
      })
      let reloaded = Flag()
      let waitedFor = await BabyCareTimeline.settle(within: 0.1, { await client.refresh() }, later: { reloaded.set() })
      try check(!waitedFor, "not waited for")
      try await Task.sleep(nanoseconds: 1_000_000_000)
      try check(!reloaded.isSet && failing.pending().count == 1, "a slow failure doesn't reload the timeline")
      // A slow send that went through does.
      let sending = BabyCareSyncClient(store: failing, transport: { request in
        try await Task.sleep(nanoseconds: 300_000_000)
        if request.httpMethod == "GET" { throw URLError(.timedOut) }
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
      })
      let sent = Flag()
      _ = await BabyCareTimeline.settle(within: 0.1, { await sending.refresh() }, later: { sent.set() })
      try await Task.sleep(nanoseconds: 1_000_000_000)
      try check(sent.isSet && failing.pending().isEmpty, "a slow send that went through redraws")
      // What a tap costs before the redraw: queueing it and working out the entry, on this Mac.
      let care = try store("timing")
      var times: [Double] = []
      for index in 0..<20 {
        let begin = Date()
        _ = try care.enqueueDiaper(type: ["wet", "dirty", "both"][index % 3], now: Date().addingTimeInterval(Double(index) * 6))
        _ = BabyCareTimeline.content(at: Date(), state: try care.state(), pending: try care.pending())
        times.append(Date().timeIntervalSince(begin) * 1000)
      }
      times.sort()
      print(String(format: "perform-to-entry: median %.1f ms, max %.1f ms over %d taps", times[times.count / 2], times.last!, times.count))
      try check(times[times.count / 2] < 100, "queueing and the entry take well under a second")
    }

    do {
      // A refused (403) token keeps the glance and says what to do.
      let care = try store("reconnect")
      try care.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      let glance = try glance(care, at: at("2026-12-06T03:20:00Z"))!
      try check(BabyCareWords.note(glance) == "Open Håfa Baby to reconnect", "403 says reconnect")
    }

    do {
      // The words: "Fed 2h 10m ago · Left next", and what VoiceOver reads.
      let care = try store("words", glanceSnapshot(lastFeed: #"{"record_id":"r1","at":"2026-12-06T01:02:00Z","method":"breast","side":"right"}"#))
      var glance = try glance(care, at: at("2026-12-06T03:12:30Z"))!
      glance.nextSide = "left"
      try check(line(glance) == "Fed 2h 10m ago · Left next", "the small widget's line")
      try check(BabyCareWords.spokenFeed(glance) == "Last fed 2 hours 10 minutes ago", "spoken feed")
      try check(BabyCareWords.spokenNext(glance) == "Left side next", "spoken side")
      try check(BabyCareWords.circular(glance) == ("L", "next", "Left side next"), "circular shows the next side")
      // The medium widget's side buttons and Switch, as VoiceOver reads them.
      try check(BabyCareWords.spokenStart(side: "left", next: true) == "Start a breastfeed on the left, the side to offer next", "spoken Left, next")
      try check(BabyCareWords.spokenStart(side: "right", next: false) == "Start a breastfeed on the right", "spoken Right")
      try check(BabyCareWords.otherSide("left") == "Right" && BabyCareWords.otherSide("right") == "Left" && BabyCareWords.otherSide(nil) == nil, "switch goes to the other side")
      let elapsed = [0, 59, 60, 3540, 3600, 7800, 86_400, 97_200].map { BabyCareWords.elapsed(from: Date(timeIntervalSince1970: 0), to: Date(timeIntervalSince1970: Double($0))) }
      try check(elapsed == ["just now", "just now", "1m", "59m", "1h", "2h 10m", "1d", "1d 3h"], "elapsed: \(elapsed)")
      try check(BabyCareWords.spokenElapsed(from: Date(timeIntervalSince1970: 0), to: Date(timeIntervalSince1970: 3660)) == "1 hour 1 minute ago", "singular")
      glance.lastFeedAt = at("2026-12-06T03:12:10Z")
      try check(BabyCareWords.feed(glance) == "Fed just now", "just now")
      glance.lastFeedAt = nil
      glance.nextSide = nil
      try check(line(glance) == "No feeds yet" && BabyCareWords.circular(glance).big == "–", "no feed yet")
      glance.lastFeedAt = at("2026-12-06T00:12:30Z")
      try check(BabyCareWords.circular(glance) == ("3h", "fed", "Last fed 3 hours ago"), "circular with no side shows the time")
    }

    do {
      // A running feed is "Feeding now", never "Fed 2m ago".
      let running = #"{"record_id":"f1","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#
      let care = try store("feeding", glanceSnapshot(running: running))
      let glance = try glance(care, at: at("2026-12-06T03:10:00Z"))!
      try check(line(glance) == "Feeding now · Left side", "feeding line")
      try check(BabyCareWords.spokenFeed(glance) == "Feeding now, left side", "feeding spoken")
      try check(BabyCareWords.circular(glance).big == "L" && BabyCareWords.circular(glance).small == "now", "circular feeding")
      var unknown = glance
      unknown.feedingSide = nil
      try check(BabyCareWords.circular(unknown) == ("Feed", "now", "Feeding now"), "a running feed with no side still shows as a feed")
    }

    do {
      // The name is off by default (grill-10 Q2), and only the first name when it's on.
      try check(try glance(try store("no-name", glanceSnapshot(label: "Mia")), at: at("2026-12-06T03:20:00Z"))!.childLabel == "", "off by default")
      try check(try glance(try store("name", glanceSnapshot(showName: true, label: "Mia Rose")), at: at("2026-12-06T03:20:00Z"))!.childLabel == "Mia",
                "first name when on")
    }

    do {
      // The extension fetches only when taps wait or the snapshot is old, so the app's own publish doesn't cost a fetch.
      let care = try store("fetch")
      try check(!BabyCareTimeline.needsFetch(try care.state(), pending: [], now: .wall(at("2026-12-06T03:20:00Z"))), "fresh: no fetch")
      try check(BabyCareTimeline.needsFetch(try care.state(), pending: [], now: .wall(at("2026-12-06T03:23:00Z"))), "over 10 minutes: fetch")
      try care.enqueue(kind: .log, recordId: nil, body: diaper("wet", at: "2026-12-06T03:20:00Z"))
      try check(BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: .wall(at("2026-12-06T03:13:00Z"))), "taps waiting: fetch")
      try check(!BabyCareTimeline.needsFetch(BabyCareState(), pending: [], now: .wall(Date())), "no session: no fetch")
      // Only this session's taps for this baby, and only while the token isn't refused.
      let session = try care.state().session!
      var stranger = session.identity
      stranger.owner = "bee"
      let foreign = BabyCarePendingTap(id: "f", kind: .log, recordId: nil, body: diaper("wet", at: "2026-12-06T03:20:00Z"), createdAt: "", attempts: 0,
                                       spaceId: "space-a", childId: "child-a", generation: 1, identity: stranger)
      let otherBaby = BabyCarePendingTap(id: "o", kind: .log, recordId: nil, body: diaper("wet", at: "2026-12-06T03:20:00Z"), createdAt: "", attempts: 0,
                                         spaceId: "space-a", childId: "child-b", generation: 1, identity: session.identity)
      try check(!BabyCareTimeline.needsFetch(try care.state(), pending: [foreign, otherBaby], now: .wall(at("2026-12-06T03:13:00Z"))), "foreign or other-baby taps don't fetch")
      let refused = try store("fetch-refused")
      try refused.enqueueDiaper(type: "wet", now: at("2026-12-06T03:20:00Z"))
      try refused.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      try check(!BabyCareTimeline.needsFetch(try refused.state(), pending: try refused.pending(), now: .wall(at("2026-12-06T03:21:00Z"))), "a refused token's taps don't fetch")
      try check(BabyCareTimeline.needsFetch(try refused.state(), pending: try refused.pending(), now: .wall(at("2026-12-06T03:40:00Z"))), "but an old snapshot still refreshes (reads work)")
      try refused.requireReconnect(revoked: true, token: "hfbc_v1.one.secret")
      try check(!BabyCareTimeline.needsFetch(try refused.state(), pending: try refused.pending(), now: .wall(at("2026-12-06T05:00:00Z"))), "revoked: nothing to fetch with")
    }

    do {
      // Undo is never where the finger was (#953): Wet and Dirty are the top row, so Undo goes under the words; Both is
      // bottom left, so Undo goes over them.
      for (type, top) in [("wet", false), ("dirty", false), ("both", true)] {
        let care = try store("undo-place-\(type)")
        let tapped = at("2026-12-06T03:20:00Z")
        _ = try care.enqueueDiaper(type: type, now: tapped)
        guard case .glance(let shown) = BabyCareTimeline.content(at: tapped.addingTimeInterval(1), state: try care.state(), pending: try care.pending()),
              let undo = shown.undo else {
          return try check(false, "\(type): Undo shown")
        }
        try check(undo.type == type && BabyCareWords.undoOnTop(undo) == top, "\(type): Undo \(top ? "top" : "bottom") half")
      }
    }

    do {
      // Every way the app, the API and the intents write a time.
      let base = at("2026-12-06T03:12:00Z")
      try check(at("2026-12-06T03:12:00.000Z") == base && at("2026-12-06T03:12:00+00:00") == base && at("2026-12-06T13:12:00+10:00") == base, "same instant")
      try check(abs(at("2026-12-06T03:12:00.123456+00:00").timeIntervalSince(base) - 0.123456) < 0.0001, "microseconds")
      try check(BabyCareTimeline.instant("yesterday") == nil && BabyCareTimeline.instant("2026-12-06T03:12:00.Z") == nil, "rubbish is nil")
    }

    print("care widget timeline cases passed: \(count)")
  }
}
