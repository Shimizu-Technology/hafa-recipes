import Foundation

// Compiled with modules/hafa-baby-care/ios/BabyCareShared.swift, BabyTimerAttributes.swift and BabyLiveActivityPush.swift,
// and widget/ios/BabyTimerWords.swift (with-baby-care-widget.test.mjs): what a push from the API does to the card, and when
// this phone's push token is registered and taken back. The first argument is the folder of payloads the API's tests check.

final class Tokens: BabyCareTokenStore {
  var token: String?
  func read() -> String? { token }
  func write(_ token: String) throws { self.token = token }
  func delete() throws { token = nil }
}

func at(_ text: String) -> Date { BabyCareShared.instant(text)! }

func snapshot(child: String = "child-a", running: Bool = false, showName: Bool = false) -> Data {
  let feed = #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#
  return Data("""
  {"as_of":"2026-12-06T03:12:00Z","access_confirmed_at":"2026-12-06T03:12:00Z","signed_in":true,"space_id":"space-a",
   "child_id":"\(child)","generation":1,"time_zone":"Pacific/Guam","today_start":"2026-12-05T14:00:00Z","next_midnight":"2026-12-06T14:00:00Z",
   "last_feed":null,"next_side":"left","today":{"feeds":0,"total":0,"wet":0,"dirty":0,"diapers":[]},
   "running":[\(running ? feed : "")],"show_child_name":\(showName),"child_label":"\(showName ? "Juniper" : "")","stage":"born"}
  """.utf8)
}

/// Answers what the test says to, and keeps what was asked. Like URLSession, a cancelled task's request never leaves the
/// phone, and one cancelled while it's out fails.
final class FakeAPI: @unchecked Sendable {
  private let lock = NSLock()
  private var log: [String] = [], statuses: [Int] = []
  var snapshotBody = snapshot()
  var snapshotDelay: UInt64 = 0
  /// Sent with every answer to a card's request (a 503's Retry-After).
  var headers: [String: String]?
  /// Runs while a request is out.
  var during: (@Sendable (String) async -> Void)?
  func answer(_ next: [Int]) { lock.withLock { statuses = next } }
  func take() -> [String] { lock.withLock { defer { log = [] }; return log } }
  var transport: BabyCareSyncClient.Transport {
    { [self] request in
      let method = request.httpMethod ?? "?", path = request.url!.path
      guard !Task.isCancelled else { throw URLError(.cancelled) }
      if path.hasSuffix("/snapshot") {
        if snapshotDelay > 0 { try await Task.sleep(nanoseconds: snapshotDelay) }
        return (snapshotBody, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      }
      let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] } ?? [:]
      let bearer = request.value(forHTTPHeaderField: "Authorization")!.split(separator: ".").last!
      let line = [method, path, body["push_token"], body["apns_environment"], String(bearer)].compactMap { $0 }.joined(separator: " ")
      let status = lock.withLock { () -> Int in
        if path.contains("live-activities") { log.append(line) }
        return statuses.isEmpty ? 204 : statuses.removeFirst()
      }
      await during?(method)
      guard !Task.isCancelled else { throw URLError(.cancelled) }
      guard status > 0 else { throw URLError(.notConnectedToInternet) }
      return (Data(), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: lock.withLock { headers })!)
    }
  }
}

/// A task's handle, for a request to cancel the task that sent it.
final class Sender: @unchecked Sendable {
  private let lock = NSLock()
  private var task: Task<Void, Never>?
  func start(_ work: @escaping @Sendable () async -> Void) -> Task<Void, Never> {
    let started = Task { await work() }
    lock.withLock { task = started }
    return started
  }
  func cancel() async {
    while true {
      if let task = lock.withLock({ task }) { return task.cancel() }
      await Task.yield()
    }
  }
}

/// The registrar's clock, moved on by the test.
final class Clock: @unchecked Sendable {
  private let lock = NSLock()
  private var time = Date(timeIntervalSinceReferenceDate: 819_514_800)
  func advance(_ seconds: TimeInterval) { lock.withLock { time.addTimeInterval(seconds) } }
  var now: @Sendable () -> Date { { [self] in lock.withLock { time } } }
}

/// What happened, in order, across tasks.
final class Lines: @unchecked Sendable {
  private let lock = NSLock()
  private var lines: [String] = []
  func add(_ line: String) { lock.withLock { lines.append(line) } }
  var all: [String] { lock.withLock { lines } }
}

final class Waits: @unchecked Sendable {
  private let lock = NSLock()
  private var asked: [TimeInterval] = []
  func add(_ seconds: TimeInterval) { lock.withLock { asked.append(seconds) } }
  var all: [TimeInterval] { lock.withLock { asked } }
}

@main
struct BabyLiveActivityPushTests {
  static func main() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Håfa push " + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    var count = 0
    func check(_ condition: @autoclosure () throws -> Bool, _ label: String) throws {
      guard try condition() else { print("FAILED: " + label); throw NSError(domain: label, code: count) }
      count += 1
    }
    func configure(_ store: BabyCareStore, _ data: Data = snapshot(), secret: String = "one") throws {
      try store.configure(token: "hfbc_v1.id.\(secret)", apiBaseURL: "https://api.example.test", snapshot: data, owner: "leon", installation: "install-1")
    }
    func store(_ name: String, _ data: Data = snapshot()) throws -> BabyCareStore {
      let root = folder.appendingPathComponent(name)
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let store = BabyCareStore(directory: root, tokens: Tokens())
      try configure(store, data)
      return store
    }
    let card = BabyTimerAttributes(recordId: "r1", kind: "feeding", spaceId: "space-a", childId: "child-a", generation: 1)
    let binding = BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 1)
    let path = "/api/v1/baby/care/live-activities/r1"
    typealias Content = BabyTimerAttributes.ContentState

    // The API's own payloads, read as ActivityKit reads them: a plain JSONDecoder, whose dates are seconds since 2001.
    struct Push: Decodable {
      struct Aps: Decodable {
        var event: String, state: Content, staleDate: Double?
        enum CodingKeys: String, CodingKey { case event, state = "content-state", staleDate = "stale-date" }
      }
      var aps: Aps
    }
    func push(_ name: String) throws -> Push.Aps {
      let url = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent(name + ".json")
      return try JSONDecoder().decode(Push.self, from: Data(contentsOf: url)).aps
    }
    let start = Date(timeIntervalSinceReferenceDate: 819_514_800)
    func minute(_ n: Double) -> Date { start.addingTimeInterval(n * 60) }
    do {
      let running = try push("running"), switched = try push("switched"), paused = try push("paused"), ended = try push("ended")
      try check([running, switched, paused].allSatisfy { $0.event == "update" } && ended.event == "end", "events")
      let fresh = BabyTimerRequests.startContent(side: "left", at: start)
      func asPushed(_ content: Content) -> Content { var next = content; next.labelled = nil; return next }
      // Each is the card this phone draws itself for the same taps, so a push and the app never disagree.
      try check(running.state == asPushed(fresh), "running is a fresh start")
      try check(switched.state == asPushed(fresh.switched(at: minute(5))), "switched at 5 minutes")
      try check(paused.state == asPushed(fresh.switched(at: minute(5)).settingPaused(true, at: minute(8))), "paused at 8 minutes")
      try check(paused.state.isPaused && paused.state.seconds(at: minute(30)) == (300, 180), "a paused card's time stands still")
      try check(running.state.seconds(at: minute(4)) == (240, 0) && switched.state.seconds(at: minute(9)) == (300, 240), "running totals")
      try check(ended.state.endedAt == minute(12) && ended.state.seconds(at: minute(60)) == (300, 300), "ended, and no longer counting")
      try check(BabyTimerWords.headline(ended.state, stale: false) == "Feed ended" && BabyTimerWords.sides(ended.state, at: minute(12)) == "Left 5m · Right 5m", "ended words")
      try check(running.staleDate == running.state.staleAt.timeIntervalSince1970 && paused.staleDate == nil, "asks Still feeding? at the same time")
      try check([running, switched, paused, ended].allSatisfy { $0.state.undo == nil && $0.state.note == nil && $0.state.childLabel.isEmpty }, "no Undo, note or name")

      // The name comes back from this phone, only while her setting is on, and only for the card's own baby.
      let on = try store("name-on", snapshot(showName: true)).state(), off = try store("name-off").state()
      try check(BabyTimerWords.headline(paused.state.named(for: card, from: on), stale: false) == "Juniper · Paused · Right side", "the name after a push")
      try check(BabyTimerWords.spoken(ended.state.named(for: card, from: on), stale: false, at: minute(12)).hasPrefix("Juniper, Feed ended"), "and spoken")
      try check(paused.state.named(for: card, from: off).childLabel.isEmpty && paused.state.named(for: card, from: nil).childLabel.isEmpty, "no name with the setting off or signed out")
      var twin = card
      twin.childId = "child-b"
      try check(paused.state.named(for: twin, from: on).childLabel.isEmpty, "never on another baby's card")
      // Turned off a moment ago: the content this phone wrote wins over a snapshot not yet published without the name.
      try check(fresh.named(for: card, from: on).childLabel.isEmpty, "turning the name off takes it off at once")
      // A tap on a pushed card keeps the name; a card a tap holds still takes the app's word on the setting.
      try check(paused.state.settingPaused(false, at: minute(9)).named(for: card, from: on).childLabel == "Juniper", "kept after Resume")
      let wanted = ["r1": BabyTimerWanted(attributes: card, state: fresh, actionIds: [])]
      guard case .update(_, let held)? = BabyTimerPlan.plan(current: ["r1": paused.state], feeds: wanted, keep: ["r1"]).first else { return try check(false, "a held pushed card is redrawn") }
      try check(held.named(for: card, from: on).childLabel.isEmpty && held.isPaused && held.side == "right", "only its name changes")
      let listed = BabyTimerDesired.decode(Data(#"{"feeds":[{"record_id":"r1","space_id":"space-a","child_id":"child-a","generation":1,"side":"left","started_at":"2026-12-06T03:00:00Z","side_started_at":"2026-12-06T03:00:00Z","left_seconds":0,"right_seconds":0,"stale_at":"2026-12-06T04:00:00Z","child_label":""}]}"#.utf8))
      try check(listed.feeds["r1"]?.state.named(for: card, from: on).childLabel == "", "the app's own list says the name is off")
    }

    // Which APNs: the signing profile says; TestFlight and the App Store have none.
    func profile(_ environment: String?) -> Data {
      let entitlement = environment.map { "<key>aps-environment</key><string>\($0)</string>" } ?? ""
      return Data([0x30, 0x82, 0xFF]) + Data("<?xml version=\"1.0\" encoding=\"UTF-8\"?><plist version=\"1.0\"><dict><key>Entitlements</key><dict>\(entitlement)</dict></dict></plist>".utf8) + Data([0xFE, 0x00])
    }
    try check(BabyPushEnvironment.from(profile: profile("development")) == .sandbox, "a development profile is sandbox")
    try check(BabyPushEnvironment.from(profile: profile("production")) == .production, "an ad hoc profile is production")
    try check(BabyPushEnvironment.from(profile: nil) == .production && BabyPushEnvironment.from(profile: Data("?".utf8)) == .production, "no profile is production")

    let first = Data([0x0A, 0xFF]), second = Data([0x0B, 0x01])
    func registrar(_ store: BabyCareStore, _ api: FakeAPI, delays: [TimeInterval] = [], waits: Waits = Waits(), answerWithin: TimeInterval = 4,
                   sleep: (@Sendable (TimeInterval) async throws -> Void)? = nil, client: BabyCareSyncClient? = nil,
                   clock: Clock = Clock()) -> BabyLiveActivityRegistrar {
      BabyLiveActivityRegistrar(store: store, client: client ?? BabyCareSyncClient(store: store, transport: api.transport), environment: .production,
                                delays: delays, sleep: sleep ?? { waits.add($0) }, answerWithin: answerWithin, now: clock.now)
    }
    /// Until `done`, for work the registrar does in tasks of its own (its early tries), at most two seconds.
    func until(_ done: () throws -> Bool) async throws {
      for _ in 0..<200 where !(try done()) { try await Task.sleep(nanoseconds: 10_000_000) }
    }
    do {
      let care = try store("register"), api = FakeAPI(), cards = registrar(care, api)
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0aff production one"], "the token goes as hex, with the care token and the APNs it came from")
      try check(try care.state().pushedCards == ["r1"], "and the card is known to end by push")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      await cards.registerAll()
      try check(api.take().isEmpty, "once")
      await cards.took(second, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0b01 production one"], "again when ActivityKit changes it")
      try configure(care, secret: "two")
      await cards.registerAll()
      try check(api.take() == ["PUT \(path) 0b01 production two"], "and with a new care token")
      await cards.ended("r1", activity: "a1")
      await cards.ended("r1", activity: "a1")
      try check(api.take() == ["DELETE \(path) two"], "taken back once when the card goes")
    }
    do {
      // Started from the widget: held for Undo, so the API has no such feed yet.
      let care = try store("start-held"), api = FakeAPI(), cards = registrar(care, api)
      let started = try care.enqueueFeedStart(side: "left")!
      await cards.took(first, recordId: started.recordId, binding: binding, activity: "a1")
      try check(api.take().isEmpty, "nothing while its Start is held here")
      try care.complete(started.tap.id)
      await cards.register(started.recordId)
      try check(api.take().count == 1, "goes once the Start has")
      // Started in the app: its Start is in the app's own queue.
      try care.localStarts(["r1"], owner: "leon")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a2")
      try check(api.take().isEmpty, "nothing while its Start is in the app's queue")
      try care.localStarts([], owner: "leon")
      await cards.registerAll()
      try check(api.take() == ["PUT \(path) 0aff production one"], "goes after the app's sync")
    }
    do {
      // Not saved yet, not ready, refused, offline: tried again later, quietly, and not for ever.
      let care = try store("retry"), api = FakeAPI(), waits = Waits(), cards = registrar(care, api, delays: [5, 20, 60], waits: waits)
      api.answer([404, 503, 0, 204])
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      for _ in 0..<200 where try care.state().pushedCards == nil { try await Task.sleep(nanoseconds: 10_000_000) }
      try check(api.take().count == 4 && waits.all == [5, 20, 60], "a 404, a 503 and no signal are each tried again")
      try check(try care.state().requiresReconnect == false, "and never ask her to reconnect")
      let bad = registrar(care, api, delays: [5])
      api.answer([422])
      await bad.took(second, recordId: "r1", binding: binding, activity: "a1")
      await bad.registerAll()
      try check(api.take().count == 1, "a token the API won't take isn't sent again")
    }
    do {
      // Out of early tries (no route yet, say): each sync the API answers asks again, but not within 15 minutes, however
      // often the app syncs.
      let care = try store("cooldown"), api = FakeAPI(), clock = Clock(), stuck = registrar(care, api, delays: [], clock: clock)
      api.answer([500, 404, 503])
      await stuck.took(second, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take().count == 1, "out of tries")
      for _ in 0..<5 { await stuck.registerAll() }
      await stuck.register("r1")
      await stuck.tapSent("r1", token: second, binding: binding, activity: "a1")
      clock.advance(14 * 60)
      await stuck.registerAll()
      try check(api.take().isEmpty, "syncs and taps within 15 minutes send nothing")
      clock.advance(60)
      await stuck.registerAll()
      await stuck.registerAll()
      try check(api.take().count == 1, "the first after them sends it again, once")
      clock.advance(15 * 60)
      await stuck.registerAll()
      try check(api.take().count == 1 && (try care.state().pushedCards) == nil, "and again each 15 minutes")
      // A new care token, or a new push token, goes at once.
      try configure(care, secret: "two")
      await stuck.registerAll()
      try check(api.take() == ["PUT \(path) 0b01 production two"], "a new care token goes at once")
      api.answer([503])
      await stuck.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0aff production two"], "so does a new push token")
      clock.advance(15 * 60)
      await stuck.registerAll()
      try check(api.take().count == 1 && (try care.state().pushedCards) == ["r1"], "and once the API takes it, it's done")
      await stuck.registerAll()
      try check(api.take().isEmpty, "with nothing more sent")
    }
    do {
      // Its token came after the app's last list, and every early try failed: a later sync the API answered still sends it.
      let care = try store("late-token"), api = FakeAPI(), waits = Waits(), clock = Clock()
      let cards = registrar(care, api, delays: [5, 20], waits: waits, clock: clock)
      api.answer([0, 0, 0])
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try await until { waits.all.count == 2 }
      try await Task.sleep(nanoseconds: 50_000_000)
      try check(api.take().count == 3 && waits.all == [5, 20], "the early tries all fail")
      await cards.registerAll()
      try check(api.take().isEmpty, "a sync just after waits")
      clock.advance(15 * 60)
      await cards.registerAll()
      try check(api.take() == ["PUT \(path) 0aff production one"] && (try care.state().pushedCards) == ["r1"], "one after the wait registers it")
    }
    do {
      // The API is deployed but not ready (its migration): a 503 says when to come back, and that's never cut short.
      let care = try store("retry-after"), api = FakeAPI(), waits = Waits(), clock = Clock()
      let cards = registrar(care, api, delays: [5], waits: waits, clock: clock)
      api.headers = ["Retry-After": "300"]
      api.answer([503, 503])
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try await until { !waits.all.isEmpty }
      try await Task.sleep(nanoseconds: 50_000_000)
      try check(api.take().count == 2 && waits.all == [300], "its early try waits for the Retry-After")
      api.headers = ["Retry-After": "1200"]
      api.answer([503])
      clock.advance(15 * 60)
      await cards.registerAll()
      try check(api.take().count == 1, "then a later sync")
      clock.advance(15 * 60)
      await cards.registerAll()
      try check(api.take().isEmpty, "waits the Retry-After when it's longer than 15 minutes")
      clock.advance(5 * 60)
      await cards.registerAll()
      try check(api.take().count == 1, "and goes after it")
    }
    do {
      // A care token the API refuses won't do for this card: only a new one asks again.
      let care = try store("refused"), api = FakeAPI(), cards = registrar(care, api)
      api.answer([401])
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      await cards.registerAll()
      try check(api.take().count == 1, "a 401 isn't sent again with the same care token")
      try configure(care, secret: "two")
      api.answer([403])
      await cards.registerAll()
      try check(api.take() == ["PUT \(path) 0aff production two"], "a new care token asks again")
      await cards.registerAll()
      try check(api.take().isEmpty, "and a 403 waits for the next one too")
    }
    do {
      // Waiting to try again when ActivityKit hands over a token.
      let care = try store("retry-token"), api = FakeAPI(), called = Waits(), clock = Clock()
      let cards = registrar(care, api, delays: [5], sleep: { seconds in
        do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { called.add(seconds); throw error }
      }, clock: clock)
      api.answer([503])
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take().count == 1, "tried once, and waiting")
      // Within its wait, a sync leaves it to that try.
      clock.advance(2)
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      await cards.registerAll()
      try check(api.take().isEmpty, "the same token again, or a sync, is left to that try")
      await cards.took(second, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0b01 production one"], "a new one goes at once")
      for _ in 0..<200 where called.all.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
      try check(called.all == [5], "and the old token's try is called off")
    }
    do {
      // The phone slept through the wait: the try's sleep stood still with it, but the clock has passed its time.
      let care = try store("frozen-sleep"), api = FakeAPI(), called = Waits(), clock = Clock()
      let cards = registrar(care, api, delays: [5], sleep: { seconds in
        do { try await Task.sleep(nanoseconds: 30_000_000_000) } catch { called.add(seconds); throw error }
      }, clock: clock)
      api.answer([503, 503])
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take().count == 1, "tried once, and its try asleep")
      clock.advance(20 * 60)
      await cards.registerAll()
      try check(api.take().count == 1, "a sync after its time asks again, though its try is still asleep")
      try await until { !called.all.isEmpty }
      try check(called.all == [5], "and that try is called off")
      // Out of early tries: the 15 minutes still hold.
      await cards.registerAll()
      clock.advance(14 * 60)
      await cards.registerAll()
      try check(api.take().isEmpty, "then nothing within 15 minutes")
      clock.advance(60)
      await cards.registerAll()
      try check(api.take() == ["PUT \(path) 0aff production one"] && (try care.state().pushedCards) == ["r1"], "and it registers after them")
    }
    do {
      // Done, then Undo of Done, while the old card's PUT is out: the old answer, even a 503 that says to wait, isn't
      // the new card's, which goes at once.
      let care = try store("superseded"), api = FakeAPI(), waits = Waits(), once = Lines()
      let cards = registrar(care, api, delays: [5], sleep: { seconds in waits.add(seconds); try await Task.sleep(nanoseconds: 30_000_000_000) })
      api.headers = ["Retry-After": "300"]
      api.answer([503, 204])
      api.during = { method in
        guard method == "PUT", once.all.isEmpty else { return }
        once.add("undo")
        await cards.endingHere("r1", activities: ["a1"])
        await cards.took(second, recordId: "r1", binding: binding, activity: "a2")
      }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0aff production one", "PUT \(path) 0b01 production one"] && waits.all.isEmpty, "a 503 for the old card doesn't hold up the new one")
      try check(try care.state().pushedCards == ["r1"], "which is listed once the API has it")
    }
    do {
      // The same with a 204 for the old card: it isn't listed for it, so a new one the API never got isn't either.
      let care = try store("superseded-ok"), api = FakeAPI(), once = Lines(), cards = registrar(care, api)
      api.answer([204, 0])
      api.during = { method in
        guard method == "PUT", once.all.isEmpty else { return }
        once.add("undo")
        await cards.endingHere("r1", activities: ["a1"])
        await cards.took(second, recordId: "r1", binding: binding, activity: "a2")
      }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take().count == 2 && (try care.state().pushedCards) == nil, "the old card's 204 doesn't list the new one")
    }
    do {
      // A new care token while the PUT is out: the old one's 503 doesn't make the new one wait.
      let care = try store("superseded-care"), api = FakeAPI(), waits = Waits(), once = Lines()
      let cards = registrar(care, api, delays: [5], sleep: { seconds in waits.add(seconds); try await Task.sleep(nanoseconds: 30_000_000_000) })
      api.headers = ["Retry-After": "300"]
      api.answer([503, 204])
      api.during = { method in
        guard method == "PUT", once.all.isEmpty else { return }
        once.add("renewed")
        try? care.configure(token: "hfbc_v1.id.two", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "leon", installation: "install-1")
      }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0aff production one", "PUT \(path) 0aff production two"] && waits.all.isEmpty, "the new care token goes at once")
    }
    do {
      // iOS woke the app for a Lock Screen tap: the card's watcher hasn't taken its token yet, and the tap's background
      // time ends when the tap's work does.
      let care = try store("tap-wake"), api = FakeAPI(), cards = registrar(care, api)
      await cards.tapSent("r1", token: first, binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0aff production one"], "the tap sends the card's token itself")
      await cards.tapSent("r1", token: first, binding: binding, activity: "a1")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take().isEmpty, "once, when the watcher catches up too")
      await cards.tapSent("r2", token: nil, binding: nil, activity: nil)
      try check(api.take().isEmpty, "a card with no token yet waits for it")
    }
    do {
      // The card ends while its registration is out: it mustn't stay on the API's list.
      let care = try store("end-race"), api = FakeAPI(), cards = registrar(care, api)
      api.during = { method in if method == "PUT" { await cards.ended("r1", activity: "a1") } }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take() == ["PUT \(path) 0aff production one", "DELETE \(path) one"], "taken back after it lands")
      // As on the phone: the card's end cancels the task that follows its token, while that task's request is out.
      let sender = Sender()
      api.during = { method in
        guard method == "PUT" else { return }
        await sender.cancel()
        await cards.ended("r1", activity: "a2")
      }
      await sender.start { await cards.took(second, recordId: "r1", binding: binding, activity: "a2") }.value
      try check(api.take() == ["PUT \(path) 0b01 production one", "DELETE \(path) one"], "taken back even when the task that sent it was cancelled")
      try check(try care.state().pushedCards == nil, "and never listed as ending by push")
      api.during = nil
      // The card ends before its watcher gets its token onto the registrar: `ended` finds nothing, so nothing may go.
      let late = Task {
        while !Task.isCancelled { await Task.yield() }
        await cards.took(first, recordId: "r1", binding: binding, activity: "a3")
      }
      late.cancel()
      await cards.ended("r1", activity: "a3")
      await late.value
      await cards.registerAll()
      try check(api.take().isEmpty && (try care.state().pushedCards) == nil, "a watcher called off before its token lands sends nothing")
      // Sign-out and erase clear the session first, then end the cards.
      await cards.took(first, recordId: "r1", binding: binding, activity: "a4")
      _ = api.take()
      try care.clearSession()
      await cards.ended("r1", activity: "a4")
      try check(api.take() == ["DELETE \(path) one"], "taken back after sign-out too")
      // The widget moved to another baby: this card's baby isn't the session's.
      try configure(care, snapshot(child: "child-b"), secret: "three")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a5")
      try check(api.take().isEmpty, "never registered with another baby's token")
      await cards.ended("r1", activity: "a5")
      try check(api.take().isEmpty, "and nothing to take back")
    }
    do {
      // The other parent stopped the feed while this phone was locked and the push ended its card. The app opens on its
      // saved rows, which still say it's running.
      let care = try store("no-comeback"), api = FakeAPI(), cards = registrar(care, api)
      let fresh = await cards.mayStart("r1")
      try check(fresh, "a feed with no card yet starts one, with no request")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      let gone = await cards.mayStart("r1")
      try check(!gone, "a card that ended by push doesn't come back from old rows")
      api.snapshotBody = snapshot(running: true)
      let reopened = await cards.mayStart("r1")
      try check(reopened, "but does when the API says the feed is running")
      // A renewal of the same session keeps the list; another baby's session starts without it.
      api.snapshotBody = snapshot()
      try configure(care, secret: "two")
      try check(try care.state().pushedCards == ["r1"], "a renewal keeps which cards a push can end")
      let renewed = await cards.mayStart("r1")
      try check(!renewed, "so old rows still can't bring one back after it")
      try configure(care, snapshot(child: "child-b"), secret: "three")
      try check(try care.state().pushedCards == nil, "another baby's session starts with none")
    }
    do {
      // The API is slow to answer: the cards after this one wait a few seconds at most.
      let care = try store("slow-api"), api = FakeAPI(), cards = registrar(care, api, answerWithin: 0.2)
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      api.snapshotBody = snapshot(running: true)
      api.snapshotDelay = 10_000_000_000
      let began = Date()
      let slow = await cards.mayStart("r1")
      try check(!slow && Date().timeIntervalSince(began) < 3, "no answer in time holds the card back, briefly")
    }
    do {
      // The API took the token, but the note that a push may end the card didn't save (the store refused a write).
      let care = try store("unmarked"), api = FakeAPI(), cards = registrar(care, api)
      let root = folder.appendingPathComponent("unmarked")
      api.during = { _ in try? FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: root.path) }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.path)
      api.during = nil
      try check(try care.state().pushedCards == nil, "a note that didn't save")
      await cards.registerAll()
      try check(api.take() == ["PUT \(path) 0aff production one"] && (try care.state().pushedCards) == ["r1"], "the next call saves it, with no second request")
    }
    do {
      // This phone ends the card (Done) while its registration is out: an Undo of Done may start it again offline.
      let care = try store("ending-here"), api = FakeAPI(), cards = registrar(care, api)
      api.during = { method in if method == "PUT" { await cards.endingHere("r1", activities: ["a1"]) } }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      try check(try care.state().pushedCards == nil, "a registration landing after this phone ended the card doesn't list it")
      try check(api.take() == ["PUT \(path) 0aff production one", "DELETE \(path) one"], "and it's taken back")
      let undone = await cards.mayStart("r1")
      try check(undone, "so the card can come back with no answer from the API")
      // The same for sign-out.
      api.during = { method in if method == "PUT" { await cards.endingAll(["a2"]) } }
      await cards.took(first, recordId: "r1", binding: binding, activity: "a2")
      try check(try care.state().pushedCards == nil, "sign-out while a registration is out leaves none listed")
      api.during = nil
      // A push ending the card keeps it listed.
      await cards.took(second, recordId: "r1", binding: binding, activity: "a3")
      await cards.ended("r1", activity: "a3")
      try check(try care.state().pushedCards == ["r1"], "one a push ended stays listed")
    }
    do {
      // The API says the feed has stopped, but the app publishes its older rows (still running) just after.
      let care = try store("stale-rows"), api = FakeAPI()
      let client = BabyCareSyncClient(store: care, transport: api.transport), cards = registrar(care, api, client: client)
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      await client.setAfterFetch { try? care.publish(snapshot(running: true), owner: "leon", installation: "install-1") }
      let stale = await cards.mayStart("r1")
      try check(try care.state().snapshot?.running.isEmpty == false, "the app's rows landed over the API's answer")
      try check(!stale, "the API's own answer decides, not the rows published after it")
    }
    do {
      // She swiped a running card away, maybe with no signal: it isn't one a push ended.
      let care = try store("swiped"), api = FakeAPI(), cards = registrar(care, api)
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      await cards.ended("r1", activity: "a1", running: true)
      try check(api.take() == ["PUT \(path) 0aff production one", "DELETE \(path) one"], "taken back")
      try check(try care.state().pushedCards == nil, "and no longer listed as ending by push")
      let back = await cards.mayStart("r1")
      try check(back, "so the app can put it back from its rows without asking")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a2")
      await cards.ended("r1", activity: "a2")
      try check(try care.state().pushedCards == ["r1"], "while one a push ended stays listed")
    }
    do {
      // Done, then Undo of Done: this phone ends the card and starts another for the same feed. The old card's token
      // and its end, landing late, leave the new card alone.
      let care = try store("undo-done"), api = FakeAPI(), cards = registrar(care, api)
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      _ = api.take()
      await cards.endingHere("r1", activities: ["a1"])
      await cards.took(second, recordId: "r1", binding: binding, activity: "a1")
      try check(api.take().isEmpty && (try care.state().pushedCards) == nil, "a token the ended card is handed late sends nothing, and doesn't list it")
      await cards.took(second, recordId: "r1", binding: binding, activity: "a2")
      try check(api.take() == ["PUT \(path) 0b01 production one"], "the new card registers")
      await cards.ended("r1", activity: "a1")
      try check(api.take().isEmpty && (try care.state().pushedCards) == ["r1"], "the old card's end doesn't take the new one back")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      await cards.registerAll()
      try check(api.take().isEmpty, "nor does a late token of the old one replace it")
      await cards.ended("r1", activity: "a2")
      try check(api.take() == ["DELETE \(path) one"], "the new card's own end does")
    }
    do {
      // The same, with the old card's DELETE still out when the new card's token comes: it goes after, so the API keeps it.
      let care = try store("undo-forget"), api = FakeAPI(), cards = registrar(care, api), order = Lines()
      await cards.took(first, recordId: "r1", binding: binding, activity: "a1")
      _ = api.take()
      let undo = Sender()
      api.during = { method in
        if method == "DELETE" {
          _ = undo.start { await cards.took(second, recordId: "r1", binding: binding, activity: "a2") }
          try? await Task.sleep(nanoseconds: 100_000_000)
          order.add("DELETE answered")
        } else { order.add("PUT sent") }
      }
      await cards.ended("r1", activity: "a1")
      try await until { order.all.count == 2 }
      try check(order.all == ["DELETE answered", "PUT sent"], "the new card's PUT waits for the old card's DELETE")
      try check(api.take() == ["DELETE \(path) one", "PUT \(path) 0b01 production one"], "and both go")
      api.during = nil
    }
    do {
      // A Lock Screen Stop woke the app: an earlier launch registered the card, and this one has nothing to take back.
      let care = try store("cold-stop"), api = FakeAPI(), order = Lines()
      await registrar(care, api).took(first, recordId: "r1", binding: binding, activity: "a1")
      _ = api.take()
      let cold = registrar(care, api)
      await cold.endingHere("r1", activities: ["a1"], binding: binding)?.value
      try check(api.take() == ["DELETE \(path) one"] && (try care.state().pushedCards) == nil, "the Stop takes it back itself")
      await cold.endingHere("r1", activities: ["a1"], binding: binding)?.value
      await cold.ended("r1", activity: "a1")
      try check(api.take().isEmpty, "once")
      // Undo of Done before that DELETE lands: the new card's PUT waits for it.
      await registrar(care, api).took(first, recordId: "r1", binding: binding, activity: "a2")
      _ = api.take()
      let woken = registrar(care, api), undo = Sender()
      api.during = { method in
        if method == "DELETE" {
          _ = undo.start { await woken.took(second, recordId: "r1", binding: binding, activity: "a3") }
          try? await Task.sleep(nanoseconds: 100_000_000)
          order.add("DELETE answered")
        } else { order.add("PUT sent") }
      }
      await woken.endingHere("r1", activities: ["a2"], binding: binding)?.value
      try await until { order.all.count == 2 }
      try check(order.all == ["DELETE answered", "PUT sent"], "an Undo just after waits for it")
      api.during = nil
      _ = api.take()
      // Another baby's card: the session's care token isn't for it.
      var twin = binding
      twin.childId = "child-b"
      await registrar(care, api).took(first, recordId: "r1", binding: binding, activity: "a4")
      _ = api.take()
      await registrar(care, api).endingHere("r1", activities: ["a4"], binding: twin)?.value
      try check(api.take().isEmpty && (try care.state().pushedCards) == nil, "nothing goes for another baby's card")
    }
    do {
      // Every card ever ended isn't kept: only the last few, which are the ones that can still race.
      let care = try store("finished-bound"), api = FakeAPI(), cards = registrar(care, api)
      for n in 0..<100 { await cards.ended("old-\(n)", activity: "old-\(n)") }
      await cards.endingHere("r1", activities: ["a1"])
      await cards.endingAll(["a2"])
      let kept = await cards.finishedCount
      try check(kept == 64, "at most 64 ended cards are remembered")
      await cards.took(first, recordId: "r1", binding: binding, activity: "a2")
      try check(api.take().isEmpty, "and a late token of the latest still sends nothing")
    }
    do {
      // A Lock Screen Stop's DELETE that hangs: the tap waits a moment, not the whole request timeout.
      let hung = Task<Void, Never> { try? await Task.sleep(nanoseconds: 30_000_000_000) }
      let began = Date()
      await waitBriefly(for: hung, seconds: 0.2)
      try check(Date().timeIntervalSince(began) < 2 && !hung.isCancelled, "a hung DELETE is waited on briefly, and left to finish")
      hung.cancel()
      let quick = Task<Void, Never> {}
      let started = Date()
      await waitBriefly(for: quick, seconds: 10)
      try check(Date().timeIntervalSince(started) < 2, "one that lands is waited on no longer")
    }

    print("live activity push cases passed: \(count)")
  }
}
