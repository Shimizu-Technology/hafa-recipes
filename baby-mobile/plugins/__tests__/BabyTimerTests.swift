import Foundation

// Compiled with modules/hafa-baby-care/ios/BabyCareShared.swift and BabyTimerAttributes.swift, and widget/ios/
// BabyTimerWords.swift and BabyCareGlance.swift (with-baby-care-widget.test.mjs): the feed Live Activity's attributes,
// the requests its Start, Switch and Stop queue, the double-tap rule, and reconciling activities with the app.

final class Tokens: BabyCareTokenStore {
  var token: String?
  func read() -> String? { token }
  func write(_ token: String) throws { self.token = token }
  func delete() throws { token = nil }
}

func at(_ text: String) -> Date { BabyCareShared.instant(text)! }

func snapshot(running: String = "", nextSide: String = "right", showName: Bool = false, label: String = "") -> Data {
  Data("""
  {"as_of":"2026-12-06T03:12:00Z","access_confirmed_at":"2026-12-06T03:12:00Z","signed_in":true,"space_id":"space-a",
   "child_id":"child-a","generation":1,"time_zone":"Pacific/Guam","today_start":"2026-12-05T14:00:00Z","next_midnight":"2026-12-06T14:00:00Z",
   "last_feed":null,"next_side":"\(nextSide)","today":{"feeds":0,"total":0,"wet":0,"dirty":0,"diapers":[]},
   "running":[\(running)],"show_child_name":\(showName),"child_label":"\(label)"}
  """.utf8)
}

/// As the API: a feed tap for a record it hasn't created is refused; everything is logged in order.
final class FakeAPI: @unchecked Sendable {
  var log: [String] = []
  private let lock = NSLock()
  var transport: BabyCareSyncClient.Transport {
    { [self] request in
      lock.lock(); defer { lock.unlock() }
      let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
      let path = request.url?.path ?? ""
      var status = 201
      if path.hasSuffix("/feed-action") {
        let record = path.split(separator: "/").dropLast().last.map(String.init) ?? ""
        if !log.contains(where: { $0.hasPrefix("start \(record)") }) { status = 409 }
        log.append("\(body["action"] as? String ?? "?") \(record) \(body["side"] as? String ?? "-")")
      } else if body["kind"] as? String == "feeding" {
        log.append("start \(body["id"] as? String ?? "?")")
      }
      return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
  }
}

@main
struct BabyTimerTests {
  static func main() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Håfa timer " + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    var count = 0
    func check(_ condition: @autoclosure () throws -> Bool, _ label: String) throws {
      guard try condition() else { print("FAILED: " + label); throw NSError(domain: label, code: count) }
      count += 1
    }
    func store(_ name: String, _ data: Data = snapshot()) throws -> BabyCareStore {
      let root = folder.appendingPathComponent(name)
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let store = BabyCareStore(directory: root, tokens: Tokens())
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: data, owner: "leon", installation: "install-1")
      return store
    }
    let uuid = try NSRegularExpression(pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    func isUUID(_ text: String) -> Bool { uuid.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }
    let utc = TimeZone(identifier: "UTC")!, english = Locale(identifier: "en_US_POSIX")

    do {
      // The attributes: the record only, Codable, and the content small (the whole activity must stay under 4 KB).
      let attributes = BabyTimerAttributes(recordId: "feed-1", kind: "feeding")
      let encoded = try JSONEncoder().encode(attributes)
      try check(try JSONDecoder().decode(BabyTimerAttributes.self, from: encoded) == attributes, "attributes round-trip")
      try check(String(data: encoded, encoding: .utf8)!.contains("feed-1") && !String(data: encoded, encoding: .utf8)!.contains("child"), "no child in the attributes")
      var state = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:00:00Z"), childLabel: "")
      try check(state.staleAt == at("2026-12-06T04:00:00Z"), "stale an hour after the start, as the app's Still feeding?")
      try check(try JSONDecoder().decode(BabyTimerAttributes.ContentState.self, from: JSONEncoder().encode(state)) == state, "content round-trips")
      try check(try JSONEncoder().encode(state).count + encoded.count < 1024, "well under 4 KB")
      // Switch at 6 minutes, Stop at 14: the totals follow.
      state = state.switched(at: at("2026-12-06T03:06:00Z"))
      try check(state.side == "right" && state.leftSeconds == 360 && state.rightSeconds == 0 && state.sideStartedAt == at("2026-12-06T03:06:00Z"), "switched")
      try check(state.seconds(at: at("2026-12-06T03:10:00Z")) == (360, 240), "the running side counts")
      let ended = state.ended(at: at("2026-12-06T03:14:00Z"))
      try check(ended.endedAt == at("2026-12-06T03:14:00Z") && ended.leftSeconds == 360 && ended.rightSeconds == 480, "ended with both totals")
      try check(ended.seconds(at: at("2026-12-06T05:00:00Z")) == (360, 480), "an ended feed stops counting")
    }

    do {
      // The requests, in the API's own shapes: CareRecordCreate with FeedStart, and FeedTapInput with action_id.
      let start = BabyTimerRequests.feedStart(recordId: "11111111-2222-4333-8444-555555555555", actionId: "a", side: "left", at: at("2026-12-06T03:00:00Z"))
      try check(start == .object(["id": .string("11111111-2222-4333-8444-555555555555"), "kind": .string("feeding"), "occurred_at": .string("2026-12-06T03:00:00Z"),
                                  "data": .object(["method": .string("breast"), "side": .string("left"), "state": .string("running"),
                                                   "actions": .array([.object(["id": .string("a"), "action": .string("start"), "at": .string("2026-12-06T03:00:00Z"),
                                                                               "side": .string("left")])])])]), "a running breastfeed with one start on its side")
      let switched = BabyTimerRequests.feedAction("switch", side: "right", actionId: "b", at: at("2026-12-06T03:06:00Z"))
      try check(switched == .object(["action_id": .string("b"), "action": .string("switch"), "at": .string("2026-12-06T03:06:00Z"), "side": .string("right")]),
                "a switch names its side, by action_id")
      let finished = BabyTimerRequests.feedAction("finish", side: "left", actionId: "c", at: at("2026-12-06T03:14:00Z"))
      try check(finished == .object(["action_id": .string("c"), "action": .string("finish"), "at": .string("2026-12-06T03:14:00Z")]), "a finish names no side")
      guard case .object(let made) = BabyTimerRequests.feedAction("finish", at: Date()), case .string(let id)? = made["action_id"] else { return try check(false, "id") }
      try check(isUUID(id), "a fresh UUID action_id")
    }

    do {
      // Start from the widget: the side to offer next, queued as a FeedStart. A double tap, or a feed already running, is one feed.
      let care = try store("start")
      guard let started = try care.enqueueFeedStart(now: at("2026-12-06T03:20:00Z")) else { return try check(false, "started") }
      try check(started.side == "right" && isUUID(started.recordId) && started.tap.feedStart?.recordId == started.recordId, "next side, new record")
      try check(try care.enqueueFeedStart(now: at("2026-12-06T03:20:01Z")) == nil, "a double-tapped Start is one feed")
      try check(try care.enqueueFeedStart(now: at("2026-12-06T03:30:00Z")) == nil, "and a later Start while it runs adds none")
      try check(try care.queuedFeedStarts() == [started.recordId], "its start is known as queued")
      // Stopped here: a new Start is a new feed.
      try check(try care.enqueueFeedAction(recordId: started.recordId, action: "finish", now: at("2026-12-06T03:40:00Z")) != nil, "stopped")
      try check(try care.queuedFeedStarts().isEmpty, "a stopped start isn't kept")
      try check(try care.enqueueFeedStart(now: at("2026-12-06T03:41:00Z")) != nil, "a new feed after the Stop")
      // A feed already running on the snapshot (either phone's) isn't started again.
      let running = try store("start-running", snapshot(running: #"{"record_id":"r9","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":false}"#))
      try check(try running.enqueueFeedStart(now: at("2026-12-06T03:20:00Z")) == nil, "no second feed while one runs")
      // No side suggested yet: left.
      let first = try store("start-first", snapshot(nextSide: "left"))
      try check(try first.enqueueFeedStart(now: at("2026-12-06T03:20:00Z"))?.side == "left", "left when the snapshot says so")
    }

    do {
      // Switch and Stop: a double tap within 5 seconds is one; anything after a queued Stop is nothing.
      let care = try store("actions")
      let record = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "right", now: at("2026-12-06T03:06:00Z")) != nil, "switch")
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "left", now: at("2026-12-06T03:06:03Z")) == nil, "a double-tapped Switch is one")
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "left", now: at("2026-12-06T03:06:06Z")) != nil, "a switch 6 seconds later is another")
      try check(try care.enqueueFeedAction(recordId: record, action: "finish", now: at("2026-12-06T03:14:00Z")) != nil, "stop")
      try check(try care.enqueueFeedAction(recordId: record, action: "finish", now: at("2026-12-06T03:14:10Z")) == nil, "a second Stop is nothing")
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "right", now: at("2026-12-06T03:14:20Z")) == nil, "nor a Switch after it")
      try check(try care.pending().compactMap(\.feedAction).map(\.action) == ["switch", "switch", "finish"], "three queued, in order")
      // A refused token queues nothing and says so (reconnect-aware).
      try care.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      do { _ = try care.enqueueFeedAction(recordId: "other", action: "finish", now: Date()); try check(false, "refused") }
      catch BabyCareError.reconnectRequired { count += 1 }
      do { _ = try care.enqueueFeedStart(now: Date()); try check(false, "refused start") }
      catch BabyCareError.reconnectRequired { count += 1 }
    }

    do {
      // Airplane mode: Start, Switch and Stop queue, and once back online each reaches the API once, in order.
      let care = try store("offline-order")
      guard let started = try care.enqueueFeedStart(now: at("2026-12-06T03:00:00Z")) else { return try check(false, "started") }
      try care.enqueueFeedAction(recordId: started.recordId, action: "switch", side: "left", now: at("2026-12-06T03:06:00Z"))
      try care.enqueueFeedAction(recordId: started.recordId, action: "finish", now: at("2026-12-06T03:14:00Z"))
      let offline = await BabyCareSyncClient(store: care, transport: { _ in throw URLError(.notConnectedToInternet) }).flushPending(owner: "leon")
      try check(offline.sent == 0 && care.pending().count == 3, "offline: all three wait")
      let api = FakeAPI()
      let online = await BabyCareSyncClient(store: care, transport: api.transport).flushPending(owner: "leon")
      try check(online.sent == 3 && online.dropped == 0, "online: three sent")
      try check(api.log == ["start \(started.recordId)", "switch \(started.recordId) left", "finish \(started.recordId) -"], "start, switch, finish, once each")
      try check(try care.pending().isEmpty, "nothing left")
      // Another account's flush on this phone sends none of them.
      let other = try store("offline-owner")
      try other.enqueueFeedStart(now: Date())
      let bees = await BabyCareSyncClient(store: other, transport: api.transport).flushPending(owner: "bee")
      try check(bees.sent == 0, "owner-scoped")
    }

    do {
      // Reconciling: start what this phone started and has no activity, update what changed, end what stopped running,
      // and keep a feed whose start is still queued here.
      let s = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:00:00Z"))
      let moved = s.switched(at: at("2026-12-06T03:06:00Z"))
      var noted = s
      noted.note = "Open Håfa Baby to reconnect"
      try check(BabyTimerPlan.plan(current: [:], desired: ["a": s], keep: []) == [.start("a", s)], "start a missing one")
      try check(BabyTimerPlan.plan(current: ["a": s], desired: ["a": s], keep: []).isEmpty, "nothing for an unchanged one")
      try check(BabyTimerPlan.plan(current: ["a": s], desired: ["a": moved], keep: []) == [.update("a", moved)], "update a switched one")
      try check(BabyTimerPlan.plan(current: ["a": s], desired: [:], keep: []) == [.end("a")], "end one no longer running")
      try check(BabyTimerPlan.plan(current: ["a": s], desired: [:], keep: ["a"]).isEmpty, "keep one still starting here")
      try check(BabyTimerPlan.plan(current: ["a": noted], desired: ["a": s], keep: []).isEmpty, "a tap's note stays while nothing else changed")
      try check(BabyTimerPlan.plan(current: ["a": noted], desired: ["a": moved], keep: []) == [.update("a", moved)], "and goes when it does")
      try check(BabyTimerPlan.plan(current: ["b": s], desired: ["a": s], keep: []) == [.end("b"), .start("a", s)], "end and start in one pass")
      // The app's list, as JSON; an entry that doesn't read is left out.
      let json = Data("""
      [{"record_id":"a","side":"right","started_at":"2026-12-06T03:00:00.000Z","side_started_at":"2026-12-06T03:06:00.000Z",
        "left_seconds":360,"right_seconds":0,"stale_at":"2026-12-06T04:00:00.000Z","child_label":""},
       {"record_id":"b","side":"both","started_at":"2026-12-06T03:00:00.000Z","side_started_at":"2026-12-06T03:00:00.000Z",
        "left_seconds":0,"right_seconds":0,"stale_at":"2026-12-06T04:00:00.000Z","child_label":""},
       {"record_id":"c","side":"left","started_at":"not a time","side_started_at":"2026-12-06T03:00:00.000Z",
        "left_seconds":0,"right_seconds":0,"stale_at":"2026-12-06T04:00:00.000Z","child_label":""}]
      """.utf8)
      let desired = BabyTimerDesired.decode(json)
      try check(Array(desired.keys) == ["a"] && desired["a"] == moved, "one good entry, the same as a switch on the phone")
      try check(BabyTimerDesired.decode(Data("nonsense".utf8)).isEmpty, "nonsense is nothing")
    }

    do {
      // The words, and what VoiceOver reads. No name unless the setting is on.
      var state = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:04:00Z"))
      try check(BabyTimerWords.headline(state, stale: false) == "Feeding · Left side", "feeding headline")
      try check(BabyTimerWords.headline(state, stale: true) == "Still feeding?", "stale headline")
      try check(BabyTimerWords.switchTitle(state) == "Switch to Right", "switch title")
      let spoken = BabyTimerWords.spoken(state, stale: false, at: at("2026-12-06T03:10:00Z"), timeZone: utc, locale: english).replacingOccurrences(of: "\u{202F}", with: " ")
      try check(spoken == "Feeding, left side, started 3:04 AM.", "spoken: \(spoken)")
      try check(BabyTimerWords.spoken(state, stale: true, at: Date(), timeZone: utc, locale: english).replacingOccurrences(of: "\u{202F}", with: " ")
                == "Still feeding? Started 3:04 AM. Open Håfa Baby to finish it.", "spoken stale")
      state.childLabel = "Mia"
      try check(BabyTimerWords.headline(state, stale: false) == "Mia · Feeding · Left side", "the name, with the setting on")
      let ended = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:00:00Z")).switched(at: at("2026-12-06T03:06:00Z")).ended(at: at("2026-12-06T03:14:00Z"))
      try check(BabyTimerWords.headline(ended, stale: true) == "Feed ended" && BabyTimerWords.sides(ended, at: Date()) == "Left 6m · Right 8m", "ended")
      try check(BabyTimerWords.spoken(ended, stale: false, at: Date()) == "Feed ended, 14 minutes. Left 6 minutes, right 8 minutes.", "spoken ended")
      try check([59, 60, 3600, 3900].map { BabyTimerWords.length(Double($0)) } == ["0m", "1m", "1h", "1h 5m"], "lengths")
    }

    do {
      // The widget shows a Start, Switch or Stop at once, offline too: a queued start is running, a queued switch
      // moves the side, a queued stop ends it.
      let care = try store("glance")
      guard let started = try care.enqueueFeedStart(now: at("2026-12-06T03:20:00Z")) else { return try check(false, "started") }
      guard case .glance(let feeding) = BabyCareTimeline.content(at: at("2026-12-06T03:21:00Z"), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(feeding.feeding && feeding.feedingSide == "right" && feeding.feedingRecordId == started.recordId, "a queued start shows as running")
      try care.enqueueFeedAction(recordId: started.recordId, action: "switch", side: "left", now: at("2026-12-06T03:26:00Z"))
      guard case .glance(let switched) = BabyCareTimeline.content(at: at("2026-12-06T03:27:00Z"), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(switched.feedingSide == "left", "a queued switch moves the side")
      try care.enqueueFeedAction(recordId: started.recordId, action: "finish", now: at("2026-12-06T03:30:00Z"))
      guard case .glance(let stopped) = BabyCareTimeline.content(at: at("2026-12-06T03:31:00Z"), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(!stopped.feeding && stopped.feedingRecordId == nil, "a queued stop ends it")
    }

    print("feed timer cases passed: \(count)")
  }
}
