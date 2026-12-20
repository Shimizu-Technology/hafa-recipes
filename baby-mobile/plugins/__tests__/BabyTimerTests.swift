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

func snapshot(running: String = "", nextSide: String = "right", showName: Bool = false, label: String = "", stage: String = "born") -> Data {
  Data("""
  {"as_of":"2026-12-06T03:12:00Z","access_confirmed_at":"2026-12-06T03:12:00Z","signed_in":true,"space_id":"space-a",
   "child_id":"child-a","generation":1,"time_zone":"Pacific/Guam","today_start":"2026-12-05T14:00:00Z","next_midnight":"2026-12-06T14:00:00Z",
   "last_feed":null,"next_side":"\(nextSide)","today":{"feeds":0,"total":0,"wet":0,"dirty":0,"diapers":[]},
   "running":[\(running)],"show_child_name":\(showName),"child_label":"\(label)","stage":"\(stage)"}
  """.utf8)
}

/// As the API: a feed tap for a record it hasn't created is refused; everything is logged in order.
final class FakeAPI: @unchecked Sendable {
  var log: [String] = []
  private let lock = NSLock()
  var transport: BabyCareSyncClient.Transport {
    { [self] request in
      let status = answer(request)
      return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
  }
  func recorded() -> [String] { lock.withLock { log } }
  private func answer(_ request: URLRequest) -> Int {
    lock.withLock {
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
      return status
    }
  }
}

/// A clock a test moves by hand, for the hold and the sender's claim lease.
extension BabyCareInstant {
  /// A moment known only by the wall clock (another boot): holds go by their wall-clock rule.
  static func wall(_ date: Date) -> BabyCareInstant { BabyCareInstant(date: date, boot: "wall-clock-only", uptime: 0) }
}

final class TestClock: @unchecked Sendable {
  var date: Date
  init(_ date: Date) { self.date = date }
  var instant: BabyCareInstant { BabyCareInstant(date: date, boot: "test-boot", uptime: date.timeIntervalSince1970) }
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
      // These cases set the date by hand, so their holds go by the wall clock: made in a boot no sender is in. The
      // phone's own clock has its own case (#954).
      let store = BabyCareStore(directory: root, tokens: Tokens(), clock: { BabyCareInstant(date: Date(), boot: "another-boot", uptime: 0) })
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: data, owner: "leon", installation: "install-1")
      return store
    }
    let uuid = try NSRegularExpression(pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    func isUUID(_ text: String) -> Bool { uuid.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }
    let utc = TimeZone(identifier: "UTC")!, english = Locale(identifier: "en_US_POSIX")

    if CommandLine.arguments.contains("--juniper-intent") {
      let start = at("2026-12-06T03:00:00Z"), api = FakeAPI()
      let care = try store("juniper-intent", snapshot(showName: true, label: "Juniper"))
      let record = try care.enqueueFeedStart(now: start)!.recordId
      let clock = TestClock(start.addingTimeInterval(60))
      let client = BabyCareSyncClient(store: care, transport: api.transport, now: { BabyCareInstant.wall(clock.date) })
      _ = await client.flushPending()
      let binding = try care.state().session!.binding
      for action in ["pause", "resume"] {
        _ = try care.enqueueFeedAction(recordId: record, action: action, expected: binding, now: clock.date)!
        _ = await BabyTimerIntentDelivery.send(held: false, client: client, wait: { _ in throw CancellationError() })
        try check(api.recorded().last == "\(action) \(record) -" && care.pending().isEmpty, "Juniper's \(action) reaches API before return")
      }
      let stop = try care.enqueueFeedAction(recordId: record, action: "finish", expected: binding, now: clock.date)!
      // The existing Stop hold still allows Undo and still keeps the POST off the wire.
      _ = await BabyTimerIntentDelivery.send(held: true, client: client, wait: { delay in
        precondition(delay == .seconds(10.5))
        precondition(api.recorded().last == "resume \(record) -")
        precondition((try? care.pending().first?.id) == stop.id)
        clock.date = clock.date.addingTimeInterval(10.5)
      })
      try check(api.recorded().last == "finish \(record) -" && care.pending().isEmpty, "Juniper's Stop sends as soon as its hold ends")
      let scheduled = try store("juniper-background", snapshot(showName: true, label: "Juniper"))
      let held = try scheduled.enqueueFeedStart(now: start)!
      let queuedPause = try scheduled.enqueueFeedAction(recordId: held.recordId, action: "pause", expected: binding,
                                                       now: start.addingTimeInterval(1))!
      let tapped = BabyCareInstant.wall(start)
      guard case .tap(let reserved, _, _) = try scheduled.claimNext(claim: "upload", now: tapped, background: true)
      else { throw NSError(domain: "Juniper's Start is scheduled while still held", code: 1) }
      try check(scheduled.attachUpload(3, tap: reserved.id, claim: "upload") && scheduled.pending().first?.uploadTaskId == 3,
                "Juniper's upload can be found after the app is relaunched")
      try check(reserved.id == held.tap.id && reserved.backgroundStart(at: tapped) == start.addingTimeInterval(10.5),
                "Juniper's upload can't begin until after the full Undo window")
      guard case .idle = try scheduled.claimNext(claim: "foreground", now: BabyCareInstant.wall(start.addingTimeInterval(11)))
      else { throw NSError(domain: "No sender can overtake Juniper's scheduled Start", code: 1) }
      var cancelled: String?
      let undone = try scheduled.undoFeedTap(id: held.tap.id, now: BabyCareInstant.wall(start.addingTimeInterval(9.9))) { tap in
        cancelled = tap.claim
        return true
      }
      try check(cancelled == "upload" && Set(undone?.map(\.id) ?? []) == [held.tap.id, queuedPause.id] && scheduled.pending().isEmpty,
                "Juniper can undo the scheduled Start and its dependent Pause at the end of the window")
      _ = try scheduled.resolveUndoneUpload(held.tap.id, claim: "upload", succeeded: false)
      try check(scheduled.feedTaps().isEmpty && scheduled.state().undoneFeedUploads?.isEmpty == true,
                "a canceled upload clears the Undo receipt without acknowledging the tap")

      let jumped = try store("juniper-background-clock")
      let jumpStop = try jumped.enqueueFeedAction(recordId: "r1", action: "finish", now: start)!
      let beforeJump = BabyCareInstant(date: start, boot: "another-boot", uptime: 0)
      guard case .tap = try jumped.claimNext(claim: "jump", now: beforeJump, background: true)
      else { throw NSError(domain: "Stop scheduled before the clock jumps", code: 1) }
      let afterJump = BabyCareInstant(date: start.addingTimeInterval(60), boot: beforeJump.boot, uptime: 1)
      let jumpedUndo = try jumped.undoFeedTap(id: jumpStop.id, now: afterJump) { _ in true }
      try check(jumpedUndo == nil && jumped.pending().first?.id == jumpStop.id,
                "Undo refuses a scheduled Stop when the wall clock jumps past the hold but uptime hasn't")

      let uploading = try store("juniper-background-bytes")
      let uploadAt = at("2026-12-06T03:13:00Z")
      let uploadStop = try uploading.enqueueFeedAction(recordId: "r1", action: "finish", now: uploadAt)!
      guard case .tap = try uploading.claimNext(claim: "bytes", now: .wall(uploadAt), background: true)
      else { throw NSError(domain: "Stop scheduled with a task", code: 1) }
      let late = uploadAt.addingTimeInterval(9.9), earliest = uploadAt.addingTimeInterval(10.5)
      let sentBytes = try uploading.undoFeedTap(id: uploadStop.id, now: .wall(late)) { _ in
        BabyCarePendingTap.canCancelUpload(state: .running, bytesSent: 1, earliestBeginDate: earliest, now: late)
      }
      try check(sentBytes == nil && uploading.pending().first?.id == uploadStop.id, "Undo refuses a Stop already uploading")
      let refusal = try uploading.state()
      guard case .glance(let refused) = BabyCareTimeline.content(at: late, state: refusal, pending: try uploading.pending())
      else { throw NSError(domain: "widget has a refusal to show", code: 1) }
      try check(refused.feedUndo == nil && BabyCareWords.note(refused) == BabyCareShared.feedUndoTooLate,
                "the widget drops the refused Undo button and directs the parent to Håfa Baby")
      try check(BabyCarePendingTap.canCancelUpload(state: .running, bytesSent: 0, earliestBeginDate: earliest, now: late),
                "a scheduled upload with zero bytes sent can still be canceled near the end of the window")
      for (state, date) in [(URLSessionTask.State.completed, earliest), (.running, nil), (.running, late.addingTimeInterval(0.25))] {
        try check(!BabyCarePendingTap.canCancelUpload(state: state, bytesSent: 0, earliestBeginDate: date, now: late),
                  "Undo needs a running task with a known start more than a quarter second away")
      }

      let cleanup = try store("juniper-upload-cleanup")
      let cleanupRoot = folder.appendingPathComponent("juniper-upload-cleanup")
      let cleanupStop = try cleanup.enqueueFeedAction(recordId: "r1", action: "finish", now: start)!
      let claim = UUID().uuidString
      guard case .tap = try cleanup.claimNext(claim: claim, now: .wall(start), background: true)
      else { throw NSError(domain: "Stop scheduled for file protection", code: 1) }
      let body = Data("{}".utf8)
      let file = try cleanup.writeUploadBody(body, tap: cleanupStop.id, claim: claim)
      let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
      try check(file.path == cleanupRoot.appendingPathComponent("care-feed-\(claim).json").path &&
        (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600 && Data(contentsOf: file) == body,
        "the upload body lives in the protected care directory and is 0600")
      let orphan = cleanupRoot.appendingPathComponent("care-feed-orphan.json")
      try body.write(to: orphan)
      try cleanup.sweepUploadBodies()
      try check(FileManager.default.fileExists(atPath: file.path) && !FileManager.default.fileExists(atPath: orphan.path),
                "reconcile keeps active bodies and sweeps orphaned files")
      let stateFile = cleanupRoot.appendingPathComponent(BabyCareShared.stateFile)
      let savedState = try Data(contentsOf: stateFile)
      try Data("broken".utf8).write(to: stateFile)
      do {
        _ = try cleanup.activeUploads()
        try check(false, "unreadable state must throw to the task-cancel path")
      } catch is DecodingError {}
      try cleanup.sweepUploadBodies()
      try check(!FileManager.default.fileExists(atPath: file.path), "unreadable state gives no upload body authority")
      try savedState.write(to: stateFile)
      let pendingFile = cleanupRoot.appendingPathComponent(BabyCareShared.pendingFile)
      let savedPending = try Data(contentsOf: pendingFile)
      try Data("broken".utf8).write(to: pendingFile)
      do {
        _ = try cleanup.activeUploads()
        try check(false, "unreadable pending taps must throw to the task-cancel path")
      } catch is DecodingError {}
      try savedPending.write(to: pendingFile)
      _ = try cleanup.writeUploadBody(body, tap: cleanupStop.id, claim: claim)
      _ = try cleanup.clearSession()
      try check(!FileManager.default.fileExists(atPath: file.path), "sign-out sweeps bodies even after the queue is gone")
      try cleanup.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot(),
                            owner: "leon", installation: "install-1")
      let evictedStop = try cleanup.enqueueFeedAction(recordId: "r1", action: "finish", now: start)!
      guard case .tap = try cleanup.claimNext(claim: claim, now: .wall(start), background: true)
      else { throw NSError(domain: "Stop scheduled before eviction", code: 1) }
      _ = try cleanup.writeUploadBody(body, tap: evictedStop.id, claim: claim)
      try check(try cleanup.evictForeign(owner: "another-owner") && !FileManager.default.fileExists(atPath: file.path),
                "eviction also sweeps the old account's bodies")

      let ordered = try store("juniper-background-order", snapshot(showName: true, label: "Juniper"))
      let feeding = try ordered.enqueueFeedStart(now: start)!
      try ordered.complete(feeding.tap.id)
      let queuedAt = start.addingTimeInterval(30)
      let pause = try ordered.enqueueFeedAction(recordId: feeding.recordId, action: "pause", expected: binding, now: queuedAt)!
      let resume = try ordered.enqueueFeedAction(recordId: feeding.recordId, action: "resume", expected: binding,
                                                now: queuedAt.addingTimeInterval(1))!
      let immediate = BabyCareInstant.wall(queuedAt)
      guard case .tap(let first, _, _) = try ordered.claimNext(claim: "pause", now: immediate, background: true),
        first.id == pause.id else { throw NSError(domain: "Juniper's Pause is first", code: 1) }
      try check(first.backgroundStart(at: immediate) == nil && resume.backgroundStart(at: immediate) == nil,
                "Juniper's Pause and Resume carry no Undo delay")
      guard case .idle = try ordered.claimNext(claim: "resume", now: immediate, background: true)
      else { throw NSError(domain: "Juniper's Resume waits for the Pause POST", code: 1) }
      try ordered.complete(pause.id)
      try ordered.complete(pause.id)
      guard case .tap(let second, _, _) = try ordered.claimNext(claim: "resume", now: immediate, background: true)
      else { throw NSError(domain: "Juniper's Resume is next after Pause lands", code: 1) }
      try check(second.id == resume.id && ordered.feedTaps().filter { $0.action == "pause" }.count == 1,
                "Juniper's Pause is recorded once and unblocks Resume")
      let slow = try store("juniper-slow-post", snapshot(showName: true, label: "Juniper"))
      _ = try slow.enqueueFeedStart(now: start)!
      let slowPost = BabyCareSyncClient(store: slow, transport: { request in
        if request.httpMethod == "POST" { try await Task.sleep(for: .seconds(5)) }
        return try await api.transport(request)
      }, now: { BabyCareInstant.wall(clock.date) })
      _ = await BabyTimerIntentDelivery.send(held: false, client: slowPost)
      try check(slow.pending().isEmpty, "Juniper's fallback allows the slow POST to finish before fetching a snapshot")
      print("Juniper intent cases passed")
      return
    }

    do {
      let start = at("2026-12-06T03:00:00Z")
      func minute(_ n: Double) -> Date { start.addingTimeInterval(n * 60) }
      let initial = BabyTimerRequests.startContent(side: "left", at: start, childLabel: "Juniper")
      let paused = initial.settingPaused(true, at: minute(3))
      try check(paused.seconds(at: minute(10)) == (180, 0) && paused.isPaused, "frozen while paused")
      try check(paused.switched(at: minute(5)) == paused && paused.settingPaused(true, at: minute(6)) == paused, "ignore stale switch and repeat pause")
      try check(paused.activityStaleDate == minute(33) && initial.activityStaleDate == minute(60), "Juniper's paused card goes stale 30 minutes after pause")
      try check(BabyTimerWords.frozen(paused.activeSeconds) == "3:00" && BabyTimerWords.headline(paused, stale: false) == "Juniper · Paused · Left side", "paused heading and clock")
      try check(BabyTimerWords.spoken(paused, stale: true, at: minute(33)).contains("Open Håfa Baby to resume or finish"), "Juniper's stale pause directs her to the controls")
      let stopped = paused.ended(at: minute(10)).undoable("end", action: "finish", until: minute(11), before: paused)
      try check(stopped.endedAt == minute(10) && stopped.activeSeconds == 180 && stopped.restored() == paused, "stop and undo while paused")
      let resumed = paused.settingPaused(false, at: minute(10))
      try check(resumed.activeStart == minute(7) && resumed.staleAt == minute(67), "both clocks exclude the break")
      let done = resumed.switched(at: minute(12)).ended(at: minute(16))
      try check(done.seconds(at: minute(40)) == (300, 240) && done.activeSeconds == 540, "nine active minutes")
      let care = try store("pauses")
      let record = try care.enqueueFeedStart(now: start)!.recordId
      let later = minute(3).addingTimeInterval(0.25)
      let first = try care.enqueueFeedAction(recordId: record, action: "pause", now: minute(3))!
      try check(first.holdUntil == nil && first.feedAction?.side == nil, "pause is reversible immediately and names no side")
      try check(try care.enqueueFeedAction(recordId: record, action: "pause", now: later) == nil, "duplicate pause")
      let second = try care.enqueueFeedAction(recordId: record, action: "resume", now: later)!
      try check(at(second.feedAction!.at) == later, "subsecond resume")
      try check(try care.enqueueFeedAction(recordId: record, action: "pause", now: later.addingTimeInterval(1)) != nil, "quick second pause")
      let queued = try care.pending(), snap = try care.state().snapshot!
      try check(BabyCareTimeline.runningFeed(snapshot: snap, pending: queued)?.paused == true, "widget sees queued pause offline")
      try check(BabyCareTimeline.runningFeed(snapshot: snap, pending: Array(queued.dropLast()))?.paused == false, "widget sees queued resume")
      let ids = Set(queued.compactMap { $0.feedAction?.actionId })
      let projection = BabyAppFeed(binding: snap.binding, recordId: record, included: ids, side: "left", paused: false)
      try check(BabyCareTimeline.runningFeed(snapshot: snap, pending: queued, appFeeds: [projection])?.paused == false, "app Resume wins over included native Pause")
      try check(BabyTimerPlan.held(taps: queued.compactMap(\.feedTap), feeds: [:], known: [record], included: ids) == [record], "preserve Start Undo")
      try check(BabyTimerPlan.held(taps: queued.dropFirst().compactMap(\.feedTap), feeds: [:], known: [record], included: ids).isEmpty, "integrated pauses permit activity updates")
      try care.localStarts([], owner: "leon", projections: [projection])
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "right", now: minute(12)) != nil, "switch after app Resume")
      try check(BabyTimerWords.frozen(4500) == "1:15:00", "long pause clock")

    }

    do {
      // The attributes: IDs only, Codable, and the content small (the whole activity must stay under 4 KB).
      let attributes = BabyTimerAttributes(recordId: "feed-1", kind: "feeding", spaceId: "space-a", childId: "child-a", generation: 1)
      let encoded = try JSONEncoder().encode(attributes)
      try check(try JSONDecoder().decode(BabyTimerAttributes.self, from: encoded) == attributes, "attributes round-trip")
      try check(String(data: encoded, encoding: .utf8)!.contains("feed-1") && !String(data: encoded, encoding: .utf8)!.contains("Mia"), "no name in the attributes")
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
      // Undo puts back exactly what the tap changed, and is offered until its time is up.
      let stop = at("2026-12-06T03:14:00Z"), offered = ended.undoable("tap-1", action: "finish", until: stop.addingTimeInterval(10), before: state)
      try check(offered.undoOpen(at: stop.addingTimeInterval(9.9)) && !offered.undoOpen(at: stop.addingTimeInterval(10)), "Undo for 10 seconds")
      try check(offered.restored() == state, "an undone Stop is the running feed from before it")
      let moved = state.switched(at: at("2026-12-06T03:10:00Z")).undoable("tap-2", action: "switch", until: Date(), before: state)
      try check(moved.restored() == state && moved.side == "left", "an undone Switch is back on the side it was on, with its totals")
      try check(try JSONEncoder().encode(offered).count + encoded.count < 1024, "with an Undo, still well under 4 KB")
      try check(state.restored() == state, "restoring with no Undo changes nothing")
      // An ended card drops a note it had while the Stop waited ("Waiting to sync"), and any Undo.
      var waiting = offered
      waiting.note = "Waiting to sync"
      try check(BabyTimerWords.spoken(waiting, stale: false, at: stop).contains("Waiting to sync"), "an ended timer speaks its pending status")
      let last = waiting.finished()
      try check(last.note == nil && last.undo == nil && last.endedAt == offered.endedAt && last.leftSeconds == offered.leftSeconds, "the final card has no note or Undo")
    }

    do {
      // The requests, in the API's own shapes: CareRecordCreate with FeedStart, and FeedTapInput with action_id.
      let start = BabyTimerRequests.feedStart(recordId: "11111111-2222-4333-8444-555555555555", actionId: "a", side: "left", at: at("2026-12-06T03:00:00Z"))
      try check(start == .object(["id": .string("11111111-2222-4333-8444-555555555555"), "kind": .string("feeding"), "occurred_at": .string("2026-12-06T03:00:00Z"),
                                  "data": .object(["method": .string("breast"), "side": .string("left"), "state": .string("running"),
                                                   "actions": .array([.object(["id": .string("a"), "action": .string("start"), "at": .string("2026-12-06T03:00:00Z"),
                                                                               "side": .string("left")])])])]), "a running breastfeed with one start on its side")
      try check(BabyTimerRequests.switchDestination(from: "right", current: "right") == "left", "switch to the displayed destination")
      try check(BabyTimerRequests.switchDestination(from: "right", current: "left") == nil, "a delayed repeat never switches back")
      try check(BabyTimerRequests.switchDestination(from: nil, current: "left") == "right", "older card with no displayed side")
      try check(BabyTimerRequests.switchDestination(from: "right", current: nil) == nil, "no running side")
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
      try check(try care.feedTaps().map(\.recordId) == [started.recordId] && care.feedTaps()[0].action == "start", "its start is known as queued")
      // Stopped here: a new Start is a new feed.
      try check(try care.enqueueFeedAction(recordId: started.recordId, action: "finish", now: at("2026-12-06T03:40:00Z")) != nil, "stopped")
      try check(try care.enqueueFeedStart(now: at("2026-12-06T03:41:00Z")) != nil, "a new feed after the Stop")
      // A feed already running on the snapshot (either phone's) isn't started again.
      let running = try store("start-running", snapshot(running: #"{"record_id":"r9","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":false}"#))
      try check(try running.enqueueFeedStart(now: at("2026-12-06T03:20:00Z")) == nil, "no second feed while one runs")
      // No side suggested yet: left.
      let first = try store("start-first", snapshot(nextSide: "left"))
      try check(try first.enqueueFeedStart(now: at("2026-12-06T03:20:00Z"))?.side == "left", "left when the snapshot says so")
      // The medium widget's Left and Right name the side: it wins over the side to offer next, and its request says so.
      let chosen = try store("start-chosen", snapshot(nextSide: "left"))
      guard let right = try chosen.enqueueFeedStart(side: "right", now: at("2026-12-06T03:20:00Z")) else { return try check(false, "started on the right") }
      try check(right.side == "right", "the side she tapped")
      try check(String(data: try JSONEncoder().encode(right.tap.body), encoding: .utf8)!.contains(#""side":"right""#), "sent as the right side")
      // An older widget's Start feed has no side, and anything but left or right is the side to offer next.
      try check(try store("start-odd", snapshot(nextSide: "left")).enqueueFeedStart(side: "both", now: at("2026-12-06T03:20:00Z"))?.side == "left", "only left or right")
      // #938: before birth, or with a snapshot that doesn't say, nothing feed-related queues: not Start, Switch or Stop.
      for stage in ["expecting", "needs_birth", "unknown", "nil"] {
        let unborn = try store("unborn-\(stage)", stage == "nil" ? Data(String(data: snapshot(), encoding: .utf8)!.replacingOccurrences(of: #","stage":"born""#, with: "").utf8)
                                                                : snapshot(stage: stage))
        for attempt in 0..<3 {
          do {
            switch attempt {
            case 0: _ = try unborn.enqueueFeedStart(now: Date())
            case 1: _ = try unborn.enqueueFeedAction(recordId: "r1", action: "switch", side: "left", now: Date())
            default: _ = try unborn.enqueueFeedAction(recordId: "r1", action: "finish", now: Date())
            }
            try check(false, "refused before birth: \(stage) \(attempt)")
          } catch BabyCareError.notBorn { count += 1 }
        }
        try check(try unborn.pending().isEmpty, "nothing queued for \(stage)")
      }
    }

    do {
      let running = #"{"record_id":"f","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#
      let clock = TestClock(at("2026-12-06T03:13:00Z"))
      let api = FakeAPI()
      api.log = ["start f"]
      let care = try store("offline-after-post", snapshot(running: running))
      let sender = BabyCareSyncClient(store: care, transport: api.transport, now: { clock.instant })
      _ = try care.enqueueFeedAction(recordId: "f", action: "pause", now: clock.date)
      let posted = await sender.flushPending()
      try check(posted.sent == 1, "pause accepted before losing connectivity")
      clock.date.addTimeInterval(420)
      guard case .glance(let frozen) = BabyCareTimeline.content(at: clock.date, state: try care.state(), pending: []) else {
        return try check(false, "paused glance")
      }
      try check(frozen.paused && frozen.feedingRecordId == "f", "seven-minute break survives failed snapshot GET")

      let offline = try store("resume-over-app", snapshot(running: running))
      let session = try offline.state().session!
      let paused = BabyAppFeed(binding: session.binding, recordId: "f", included: [], pending: true, side: "left", paused: true)
      try offline.localStarts([], owner: "leon", projections: [paused])
      _ = try offline.enqueueFeedAction(recordId: "f", action: "resume", now: clock.date)
      let resumed = await BabyCareSyncClient(store: offline, transport: api.transport, now: { clock.instant }).flushPending()
      try check(resumed.sent == 1, "native Resume posted before app Pause")
      let fresh = String(decoding: snapshot(running: running), as: UTF8.self).replacingOccurrences(of: "03:12:00", with: "03:21:00")
      try offline.publishFetched(Data(fresh.utf8), identity: session.identity, tokenVersion: session.tokenVersion)
      clock.date.addTimeInterval(65)
      guard case .glance(let active) = BabyCareTimeline.content(at: clock.date, state: try offline.state(), pending: []) else {
        return try check(false, "resumed glance")
      }
      try check(!active.paused && active.feeding, "sent Resume wins over unsynced app Pause")
      try check(try offline.enqueueFeedAction(recordId: "f", action: "switch", side: "right", now: clock.date) != nil, "Switch after accepted Resume")
      try check(try offline.enqueueFeedAction(recordId: "f", action: "pause", now: clock.date.addingTimeInterval(12)) != nil, "Pause after accepted Resume")
      var taps = try offline.feedTaps()
      let included = Set(taps.map(\.actionId))
      try check(BabyTimerPlan.held(taps: taps, feeds: [:], known: ["f"], included: included).isEmpty, "offline Switch past Undo permits app Resume")
      taps[0].undoHeld = true
      try check(BabyTimerPlan.held(taps: taps, feeds: [:], known: ["f"], included: included) == ["f"], "preserve Switch Undo while open")
      let back = BabyAppFeed(binding: session.binding, recordId: "f", included: included, pending: true, side: "left", paused: false)
      try offline.localStarts([], owner: "leon", projections: [back])
      try check(try offline.enqueueFeedAction(recordId: "f", action: "switch", side: "right", now: clock.date.addingTimeInterval(30)) != nil,
                "old queued Switch does not block switching again after app switched back")
    }

    do {
      let care = try store("local-start")
      try care.localStarts(["app-feed"], owner: "leon")
      let pause = try care.enqueueFeedAction(recordId: "app-feed", action: "pause")!
      try check(try care.feedChanges(owner: "leon").first?["action"] as? String == "pause" && care.feedChanges(owner: "other").isEmpty, "only current owner sees queued pause")
      try care.localStarts([], owner: "other")
      let api = FakeAPI()
      let client = BabyCareSyncClient(store: care, transport: api.transport)
      let held = await client.flushPending()
      try check(held.remaining == 1 && api.log.isEmpty && care.pending().first?.id == pause.id, "wait for the app's Start")
      api.log = ["start app-feed"]
      try care.localStarts([], owner: "leon")
      let sent = await client.flushPending()
      try check(sent.sent == 1 && api.log.last == "pause app-feed -", "pause follows accepted app start")
      try check(try care.feedChanges(owner: "leon").first?["at"] as? String == pause.feedAction?.at, "sent pause keeps the original time until sync")
      let later = Date().addingTimeInterval(420)
      try check(try care.feedChanges(owner: "leon", now: later).count == 1, "unread pause survives a seven-minute break")
      try care.localStarts([], owner: "leon", observed: [pause.feedAction!.actionId])
      try check(try care.feedChanges(owner: "leon", now: later).isEmpty, "app has the exact pause")

    }

    do {
      // Switch and Stop: a double tap within 5 seconds is one; anything after a queued Stop is nothing.
      let care = try store("actions")
      let record = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "right", now: at("2026-12-06T03:06:00Z")) != nil, "switch")
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "left", now: at("2026-12-06T03:06:03Z")) == nil, "a double-tapped Switch is one")
      try check(try care.enqueueFeedAction(recordId: record, action: "switch", side: "right", now: at("2026-12-06T03:06:06Z")) == nil, "a delayed tap on the same side changes nothing")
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
      func attributes(_ record: String) -> BabyTimerAttributes {
        BabyTimerAttributes(recordId: record, kind: "feeding", spaceId: "space-a", childId: "child-a", generation: 1)
      }
      func want(_ record: String, _ state: BabyTimerAttributes.ContentState, _ actions: Set<String> = ["s1"]) -> [String: BabyTimerWanted] {
        [record: BabyTimerWanted(attributes: attributes(record), state: state, actionIds: actions)]
      }
      try check(BabyTimerPlan.plan(current: [:], feeds: want("a", s), keep: []) == [.start(attributes("a"), s)], "start a missing one")
      try check(BabyTimerPlan.plan(current: ["a": s], feeds: want("a", s), keep: []).isEmpty, "nothing for an unchanged one")
      try check(BabyTimerPlan.plan(current: ["a": s], feeds: want("a", moved), keep: []) == [.update("a", moved)], "update a switched one")
      try check(BabyTimerPlan.plan(current: ["a": s], feeds: [:], keep: []) == [.end("a")], "end one no longer running")
      try check(BabyTimerPlan.plan(current: ["a": s], feeds: [:], keep: ["a"]).isEmpty, "keep one still this phone's")
      try check(BabyTimerPlan.plan(current: ["a": moved], feeds: want("a", s), keep: ["a"]).isEmpty, "and don't put back what a tap here changed")
      try check(BabyTimerPlan.plan(current: [:], feeds: want("a", s), keep: ["a"]).isEmpty, "nor start one an Undo here just ended")
      try check(BabyTimerPlan.plan(current: ["a": noted], feeds: want("a", s), keep: []).isEmpty, "a tap's note stays while nothing else changed")
      try check(BabyTimerPlan.plan(current: ["a": noted], feeds: want("a", moved), keep: []) == [.update("a", moved)], "and goes when it does")
      try check(BabyTimerPlan.plan(current: ["b": s], feeds: want("a", s), keep: []) == [.end("b"), .start(attributes("a"), s)], "end and start in one pass")

      let undoStore = try store("undo-reconciled-switch")
      let now = Date().addingTimeInterval(-1)
      let first = try undoStore.enqueueFeedAction(recordId: "a", action: "switch", side: "right", sideBefore: "left", now: now)!
      let firstId = first.feedAction!.actionId
      let seen = BabyAppFeed(binding: first.binding, recordId: "a", included: [firstId], latest: firstId, side: "right", paused: false)
      try undoStore.localStarts([], owner: "leon", projections: [seen])
      try check(try undoStore.undoFeedTap(id: first.id, now: .wall(now.addingTimeInterval(1))) != nil, "Undo after reconciliation")
      try check(try undoStore.state().appFeeds?.first?.side == "left", "widget returns to Left")
      do {
        try undoStore.localStarts([], owner: "leon", projections: [seen])
        try check(false, "a late projection cannot restore an undone Switch")
      } catch BabyCareError.invalidSnapshot {}
      try check(try undoStore.enqueueFeedAction(recordId: "a", action: "switch", side: "right", now: now.addingTimeInterval(2)) != nil,
                "Switch to Right again immediately after Undo")

      // Switch is still within Undo when the app makes a later decision offline.
      for action in ["pause", "finish"] {
        let care = try store("switch-then-" + action)
        let now = Date().addingTimeInterval(-1)
        let queued = try care.enqueueFeedAction(recordId: "a", action: "switch", side: "right", now: now)!
        let id = queued.feedAction!.actionId
        var app = BabyAppFeed(binding: queued.binding, recordId: "a", included: [id], latest: id, side: "right", paused: false)
        try care.localStarts([], owner: "leon", projections: [app])
        try check(try care.feedTaps().first?.undoHeld == true, "reading the switch alone keeps Undo")
        app.latest = action
        app.paused = action == "pause"
        if !app.paused { app.side = nil }
        try care.localStarts([], owner: "leon", projections: [app])
        let paused = moved.settingPaused(true, at: moved.sideStartedAt.addingTimeInterval(2))
        let feeds = app.paused ? want("a", paused, [id, action]) : [:]
        let keep = BabyTimerPlan.held(taps: try care.feedTaps(), feeds: feeds, known: ["a"], included: [id])
        let plan = BabyTimerPlan.plan(current: ["a": moved], feeds: feeds, keep: keep)
        try check(plan == (app.paused ? [.update("a", paused)] : [.end("a")]), "app decision replaces Switch Undo on card")
        try check(try care.undoFeedTap(id: queued.id, now: .wall(now.addingTimeInterval(1))) == nil && care.pending().count == 1, "old Undo cannot erase the switch")
        app.latest = id
        app.paused = false
        app.side = "right"
        try care.localStarts([], owner: "leon", projections: [app])
        let restored = want("a", moved, [id])
        let afterUndo = BabyTimerPlan.held(taps: try care.feedTaps(), feeds: restored, known: ["a"], included: [id])
        let redraw = BabyTimerPlan.plan(current: action == "pause" ? ["a": paused] : [:], feeds: restored, keep: afterUndo)
        try check(redraw == (action == "pause" ? [.update("a", moved)] : [.start(attributes("a"), moved)]),
                  "Undo in the app immediately restores the switched card")
        try check(try care.undoFeedTap(id: queued.id, now: .wall(now.addingTimeInterval(1))) == nil && care.pending().first?.feedAction?.actionId == id,
                  "the superseded Switch stays queued without another Undo offer")
      }

      // Which activities are still this phone's to draw.
      func tap(_ record: String, _ action: String, _ id: String, queued: Bool) -> BabyTimerTap {
        BabyTimerTap(recordId: record, actionId: id, action: action, queued: queued)
      }
      try check(BabyTimerPlan.held(taps: [tap("a", "finish", "f1", queued: true)], feeds: want("a", s), known: ["a"]) == ["a"],
                "a Stop held for Undo keeps the activity, whatever the rows say")
      try check(BabyTimerPlan.held(taps: [tap("a", "start", "s9", queued: false)], feeds: [:], known: []) == ["a"],
                "a sent Start the rows don't know yet keeps it")
      try check(BabyTimerPlan.held(taps: [tap("a", "start", "s9", queued: false)], feeds: [:], known: ["a"]).isEmpty,
                "but once the rows know the feed and it isn't running (stopped in the app), it goes")
      try check(BabyTimerPlan.held(taps: [tap("a", "switch", "w1", queued: false)], feeds: want("a", s, ["s1"]), known: ["a"]) == ["a"],
                "a sent Switch the running feed doesn't list keeps it")
      try check(BabyTimerPlan.held(taps: [tap("a", "switch", "w1", queued: false)], feeds: want("a", moved, ["s1", "w1"]), known: ["a"]).isEmpty,
                "and the rows take over once they have it")
      try check(BabyTimerPlan.held(taps: [tap("a", "finish", "f1", queued: false)], feeds: [:], known: ["a"]).isEmpty,
                "a sent Stop for a feed the rows don't list as running is what they show")

      // The app's list, as JSON; an entry that doesn't read is left out.
      let json = Data("""
      {"feeds":[{"record_id":"a","space_id":"space-a","child_id":"child-a","generation":1,"side":"right","started_at":"2026-12-06T03:00:00.000Z",
        "side_started_at":"2026-12-06T03:06:00.000Z","left_seconds":360,"right_seconds":0,"stale_at":"2026-12-06T04:00:00.000Z","child_label":"",
        "action_ids":["s1","w1"]},
       {"record_id":"b","space_id":"space-a","child_id":"child-a","generation":1,"side":"both","started_at":"2026-12-06T03:00:00.000Z",
        "side_started_at":"2026-12-06T03:00:00.000Z","left_seconds":0,"right_seconds":0,"stale_at":"2026-12-06T04:00:00.000Z","child_label":""},
       {"record_id":"c","space_id":"space-a","child_id":"child-a","generation":1,"side":"left","started_at":"not a time",
        "side_started_at":"2026-12-06T03:00:00.000Z","left_seconds":0,"right_seconds":0,"stale_at":"2026-12-06T04:00:00.000Z","child_label":""}],
       "known":["z"]}
      """.utf8)
      let desired = BabyTimerDesired.decode(json)
      try check(Array(desired.feeds.keys) == ["a"] && desired.feeds["a"]?.state == moved && desired.feeds["a"]?.actionIds == ["s1", "w1"]
                && desired.feeds["a"]?.attributes == attributes("a"), "one good entry, the same as a switch on the phone")
      try check(desired.known == ["a", "z"], "known: the listed feeds and the running ones")
      try check(BabyTimerDesired.decode(Data("nonsense".utf8)).feeds.isEmpty && BabyTimerDesired.decode(Data("[]".utf8)).feeds.isEmpty, "nonsense is nothing")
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
      // While its Undo is open: "Feed stopped", and the Undo says what it takes back.
      let fresh = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:00:00Z"))
      let stopped = fresh.ended(at: at("2026-12-06T03:14:00Z")).undoable("t", action: "finish", until: Date(), before: fresh)
      try check(BabyTimerWords.headline(stopped, stale: false, undoOpen: true) == "Feed stopped" && BabyTimerWords.headline(stopped, stale: false) == "Feed ended",
                "stopped while Undo is open, ended after")
      try check(BabyTimerWords.spoken(stopped, stale: false, undoOpen: true, at: Date()) == "Feed stopped, 14 minutes. Left 14 minutes, right 0 minutes.", "spoken stopped")
      try check(BabyTimerWords.undoLine(stopped.undo!) == nil && BabyTimerWords.spokenUndo(stopped.undo!) == "Undo stopping the feed",
                "Undo a Stop: the headline says it, so the row is just Undo")
      let switchedUndo = fresh.switched(at: Date()).undoable("t", action: "switch", until: Date(), before: fresh).undo!
      try check(BabyTimerWords.undoLine(switchedUndo) == "Switched to Right" && BabyTimerWords.spokenUndo(switchedUndo) == "Undo the switch, back to left", "Undo a Switch")
      // Undo never on the half that was just tapped: Switch is the left half, Stop the right.
      try check(BabyTimerWords.undoOnRight(switchedUndo) && !BabyTimerWords.undoOnRight(stopped.undo!), "a Switch's Undo on the right, a Stop's on the left")
      let startUndo = fresh.undoable("t", action: "start", until: Date(), before: fresh).undo!
      try check(BabyTimerWords.undoLine(startUndo) == "Feed started" && BabyTimerWords.spokenUndo(startUndo) == "Undo starting the feed", "Undo a Start")
      try check(!BabyTimerWords.undoOnRight(startUndo), "a Start's Undo on the left")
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

    do {
      // Held for Undo: a Start, Switch or Stop from here waits on this phone for 10 seconds, and no sender takes it.
      let clock = TestClock(at("2026-12-07T03:00:00Z"))
      let care = try store("hold")
      guard let started = try care.enqueueFeedStart(now: clock.date) else { return try check(false, "started") }
      try check(started.tap.holdUntil == "2026-12-07T03:00:10.000Z", "held for 10 seconds")
      // To the millisecond: a tap at .750 is held until .750, as long as the card offers Undo, not a second less.
      let precise = try store("hold-precise")
      guard let late = try precise.enqueueFeedAction(recordId: "r1", action: "finish", now: at("2026-12-07T03:00:00Z").addingTimeInterval(0.75)) else {
        return try check(false, "late")
      }
      try check(late.holdUntil == "2026-12-07T03:00:10.750Z" && late.heldForUndo(at: at("2026-12-07T03:00:10Z").addingTimeInterval(0.7)),
                "held to .750, still held at .700")
      let api = FakeAPI(), sender = BabyCareSyncClient(store: care, transport: api.transport, now: { clock.instant })
      clock.date = at("2026-12-07T03:00:09Z")
      let whileHeld = await sender.flushPending(owner: "leon")
      try check(whileHeld.sent == 0 && api.log.isEmpty, "nothing sent while held")
      // A diaper tapped meanwhile waits behind it, so nothing overtakes the start.
      try care.enqueueDiaper(type: "wet", now: clock.date)
      let behind = await sender.flushPending(owner: "leon")
      try check(behind.sent == 0, "nor what's queued after it")
      clock.date = at("2026-12-07T03:00:10Z")
      let over = await sender.flushPending(owner: "leon")
      try check(over.sent == 2 && api.log == ["start \(started.recordId)"], "sent once the hold is over, in order")
      // Remembered as sent, so the app's older rows don't undo it on the Lock Screen.
      try check(try care.feedTaps(now: clock.date) == [BabyTimerTap(recordId: started.recordId, actionId: started.tap.feedStart!.actionId, action: "start", queued: false)],
                "a sent start is remembered")
      try check(try care.feedTaps(now: clock.date.addingTimeInterval(BabyCareShared.feedSentKept)).isEmpty, "for 5 minutes")
      // A clock set back an hour doesn't hold a tap for an hour.
      let back = try store("hold-clock")
      guard let tap = try back.enqueueFeedAction(recordId: "r1", action: "finish", now: at("2026-12-07T04:00:00Z")) else { return try check(false, "tap") }
      try check(tap.heldForUndo(at: at("2026-12-07T04:00:05Z")) && !tap.heldForUndo(at: at("2026-12-07T03:00:00Z")), "a hold further off than 10 s has lapsed")
    }

    do {
      // #954: the hold is on the phone's own clock, so setting the time while it runs neither ends it early nor stretches it.
      let wallClock = TestClock(at("2026-12-07T03:00:00Z")), phone = TestClock(at("2026-12-07T03:00:00Z"))
      let root = folder.appendingPathComponent("hold-uptime")
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let care = BabyCareStore(directory: root, tokens: Tokens(), clock: { phone.instant })
      try care.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "leon", installation: "install-1")
      guard let stop = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: wallClock.date) else { return try check(false, "stop") }
      try check(stop.holdBoot == "test-boot" && stop.holdUptime == phone.instant.uptime + 10, "the hold's end on the phone's clock")
      // 3 seconds on, the time is set an hour forward: by the wall clock the hold is over, but it has 7 seconds left.
      let forward = BabyCareInstant(date: at("2026-12-07T04:00:03Z"), boot: "test-boot", uptime: phone.instant.uptime + 3)
      try check(stop.heldForUndo(at: forward) && !stop.heldForUndo(at: forward.date), "held by uptime, though the wall clock says it's over")
      let api = FakeAPI(), sender = BabyCareSyncClient(store: care, transport: api.transport, now: { forward })
      api.log = ["start r1"]
      let whileHeld = await sender.flushPending(owner: "leon")
      try check(whileHeld.sent == 0 && api.log == ["start r1"], "not sent while held")
      try check(try care.undoFeedTap(id: stop.id, now: forward)?.map(\.id) == [stop.id], "and its Undo still works")
      // Set back 5 seconds instead: by the wall clock it has 15 seconds left; by uptime it's over at 10.
      guard let again = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: wallClock.date) else { return try check(false, "again") }
      let after = BabyCareInstant(date: at("2026-12-07T03:00:05Z").addingTimeInterval(0.5), boot: "test-boot", uptime: phone.instant.uptime + 10.5)
      try check(!again.heldForUndo(at: after) && (try care.undoFeedTap(id: again.id, now: after)) == nil, "over by uptime")
      let released = BabyCareSyncClient(store: care, transport: api.transport, now: { after })
      let sent = await released.flushPending(owner: "leon")
      try check(sent.sent == 1, "and sent")
      // After a restart (another boot) the wall clock decides, still never more than 10 seconds off.
      try check(again.heldForUndo(at: BabyCareInstant(date: wallClock.date.addingTimeInterval(5), boot: "next-boot", uptime: 1)), "another boot: the wall clock")
    }

    do {
      // #954 review: the Live Activity's settle and the widget's timeline wait on a hold by the phone's own clock too.
      let wallClock = at("2026-12-06T03:13:00Z"), phone = TestClock(at("2026-12-07T03:00:00Z"))
      let root = folder.appendingPathComponent("hold-uptime-readers")
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let care = BabyCareStore(directory: root, tokens: Tokens(), clock: { phone.instant })
      try care.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "leon", installation: "install-1")
      guard let stop = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: wallClock) else { return try check(false, "stop") }
      let running = BabyTimerRequests.startContent(side: "left", at: wallClock.addingTimeInterval(-600))
      let card = running.ended(at: wallClock).undoable(stop.id, action: "finish", until: wallClock.addingTimeInterval(10), before: running)
      let at = { (seconds: Double, date: Date) in BabyCareInstant(date: date, boot: "test-boot", uptime: phone.instant.uptime + seconds) }
      // The clock set back 30 seconds, 10.5 seconds after the Stop: the hold is over (its card's own time says it isn't).
      let back = at(10.5, wallClock.addingTimeInterval(-30))
      try check(card.undoOpen(at: back.date) && card.undoHeld(in: try care.pending(), at: back) == false, "settle: the Undo is over by the phone's clock")
      try check(BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: back), "and the widget fetches, sending the Stop")
      // Sent: its tap is gone from the queue, so the Undo is over whatever the card's time says.
      try check(card.undoHeld(in: [], at: at(3, wallClock.addingTimeInterval(3))) == false, "settle: a sent tap holds no Undo")
      try check(card.undoHeld(in: nil, at: back) == nil, "an unreadable queue decides nothing")
      // The clock set forward an hour, 1 second after the Stop: still held for 9 seconds.
      let forward = at(1, wallClock.addingTimeInterval(3600))
      try check(card.undoHeld(in: try care.pending(), at: forward) == true, "settle: still held by the phone's clock")
      // (20 seconds forward, so the snapshot itself isn't old enough to fetch.)
      try check(!BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: at(1, wallClock.addingTimeInterval(20))),
                "no wasted fetch while held")
      try check(BabyCareTimeline.reloadDate(from: forward, state: try care.state(), pending: try care.pending()) == forward.date.addingTimeInterval(10),
                "the next timeline 10 seconds on, not 15 minutes")
    }

    do {
      // #954: the API took the Stop and the write that remembers it fails (a full disk): the Stop stays queued, to be
      // sent again (the API takes it as the same one), rather than gone with the app's older rows redrawing the card.
      final class FullDisk: BabyCareFileProtector {
        var full = false
        func protect(_ url: URL) throws {
          if full && url.lastPathComponent.contains(BabyCareShared.stateFile) { throw POSIXError(.ENOSPC) }
          try BabyCareStandardProtector().protect(url)
        }
      }
      let root = folder.appendingPathComponent("acknowledge")
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let disk = FullDisk(), care = BabyCareStore(directory: root, tokens: Tokens(), protector: disk)
      try care.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "leon", installation: "install-1")
      // Inside the snapshot's day, so the diaper counts.
      let now = at("2026-12-06T03:13:00Z")
      guard let stop = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: now) else { return try check(false, "stop") }
      try care.enqueueDiaper(type: "wet", now: now)
      disk.full = true
      for tap in try care.pending() {
        do { try care.complete(tap.id, now: now.addingTimeInterval(20)); try check(false, "the write fails") } catch { count += 1 }
      }
      try check(try care.pending().count == 2 && care.pending().first?.id == stop.id, "both stay queued")
      disk.full = false
      // Sent again, and completed twice (a lapsed claim): remembered once, counted once.
      for tap in try care.pending() { try care.complete(tap.id, now: now.addingTimeInterval(21.25)); try care.complete(tap.id, now: now.addingTimeInterval(21.25)) }
      try check(try care.pending().isEmpty && care.state().sentFeedTaps?.map(\.recordId) == ["r1"], "the Stop remembered once")
      try check(try care.state().sentFeedTaps?.first?.sentAt == "2026-12-06T03:13:21.250Z", "when, to the millisecond, as a snapshot's as of")
      try check(try care.state().snapshot?.today.wet == 1, "the diaper counted once")
    }

    do {
      // #954: Switch, then Stop, then the Switch undone from the widget while the card offers the Stop's Undo, then the
      // Stop undone: the card is the feed as the taps left make it, on the side from before the Switch.
      let care = try store("undo-rebuild", snapshot(running: #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#))
      let start = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:00:00Z"))
      let switchAt = at("2026-12-06T03:06:00Z"), stopAt = at("2026-12-06T03:10:00Z"), until = { (date: Date) in date.addingTimeInterval(10) }
      guard let switchTap = try care.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", now: switchAt) else { return try check(false, "switch") }
      let switched = start.switched(at: switchAt).undoable(switchTap.id, action: "switch", until: until(switchAt), before: start)
      guard let stopTap = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: stopAt) else { return try check(false, "stop") }
      let stopped = switched.ended(at: stopAt).undoable(stopTap.id, action: "finish", until: until(stopAt), before: switched)
      try check(stopped.side == "right" && stopped.seconds(at: stopAt) == (360, 240), "stopped on the right: 6 min left, 4 right")
      // The Switch undone (the Stop's Undo is what the card offers).
      let queued = try care.pending()
      // Inside each tap's own 10-second hold (the store refuses an Undo after it).
      try check(try care.undoFeedTap(id: switchTap.id, now: .wall(switchAt.addingTimeInterval(5)))?.first?.id == switchTap.id, "the Switch taken back")
      let unswitched = stopped.undoing(switchTap.id, applied: queued)
      try check(unswitched.side == "left" && unswitched.endedAt == stopAt && unswitched.seconds(at: stopAt) == (600, 0),
                "still stopped, all 10 minutes on the left")
      try check(unswitched.undo?.tapId == stopTap.id && unswitched.undo?.side == "left", "still offering the Stop's Undo, which now puts back the left side")
      // Then the Stop undone: running again on the left, 10 minutes in.
      let left = try care.pending()
      try check(try care.undoFeedTap(id: stopTap.id, now: .wall(stopAt.addingTimeInterval(2)))?.first?.id == stopTap.id, "the Stop taken back")
      let running = unswitched.undoing(stopTap.id, applied: left)
      try check(running.side == "left" && running.endedAt == nil && running.undo == nil, "running on the left, not the right")
      try check(running.seconds(at: at("2026-12-06T03:12:00Z")) == (720, 0), "12 minutes on the left two minutes later")
      // The newest tap undone on its own comes out as its Undo would put it back.
      try check(stopped.undoing(stopTap.id, applied: queued).seconds(at: at("2026-12-06T03:12:00Z")) == stopped.restored().seconds(at: at("2026-12-06T03:12:00Z"))
                && stopped.undoing(stopTap.id, applied: queued).side == "right", "the Stop alone: as its Undo")
      try check(stopped.undoing("gone", applied: queued) == stopped, "a tap the card never showed changes nothing")
    }

    do {
      // #954 review: the card is put back from the sides the taps were made on, never from the snapshot, which can be
      // older than a Switch (sent without a fetch after it, or made in the app). The snapshot here still says "left".
      let running = #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#
      let startAt = at("2026-12-06T03:00:00Z"), oneAt = at("2026-12-06T03:06:00Z"), twoAt = at("2026-12-06T03:08:00Z")
      let later = at("2026-12-06T03:09:00Z"), start = BabyTimerRequests.startContent(side: "left", at: startAt)
      func hold(_ date: Date) -> BabyCareInstant { .wall(date.addingTimeInterval(5)) }

      // Switch #1 to the right, Switch #2 back to the left 2 minutes later (#1 still queued), then #1 undone, then #2.
      let care = try store("undo-sides", snapshot(running: running))
      guard let one = try care.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", sideBefore: "left", now: oneAt),
        let two = try care.enqueueFeedAction(recordId: "r1", action: "switch", side: "left", sideBefore: "right", now: twoAt) else { return try check(false, "switches") }
      let afterOne = start.switched(at: oneAt).undoable(one.id, action: "switch", until: oneAt.addingTimeInterval(10), before: start)
      let card = afterOne.switched(at: twoAt).undoable(two.id, action: "switch", until: twoAt.addingTimeInterval(10), before: afterOne)
      try check(card.side == "left" && card.seconds(at: later) == (420, 120), "the card before: left, 7 min left, 2 right")
      let queued = try care.pending()
      try check(try care.undoFeedTap(id: one.id, now: hold(oneAt))?.first?.id == one.id, "#1 taken back")
      try check(try care.pending().first?.sideBefore == "left", "#2 now follows what came before #1: tapped from the left")
      let unswitched = card.undoing(one.id, applied: queued)
      try check(unswitched.side == "left" && unswitched.seconds(at: later) == (540, 0), "#1 undone: left, all 9 minutes, as the API has it")
      try check(unswitched.undo?.tapId == two.id && unswitched.undo?.side == "left", "still offering #2's Undo, from the left")
      let left = try care.pending()
      try check(try care.undoFeedTap(id: two.id, now: hold(twoAt))?.first?.id == two.id, "#2 taken back")
      let neither = unswitched.undoing(two.id, applied: left)
      try check(neither.side == "left" && neither.undo == nil && neither.seconds(at: later) == (540, 0), "#2 undone too: still left, 9 minutes")
      // Then a Stop on top (its Undo is what the card offers) and #2 undone under it: #2 now changes nothing (she was on
      // the left once #1 went), so she stopped on the left, all 9 minutes there. Only #2's recorded side says so: the
      // card's Undo is the Stop's, and #2 itself points to the left.
      let withStop = try store("undo-sides-stop", snapshot(running: running))
      guard let sOne = try withStop.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", sideBefore: "left", now: oneAt),
        let sTwo = try withStop.enqueueFeedAction(recordId: "r1", action: "switch", side: "left", sideBefore: "right", now: twoAt),
        let sStop = try withStop.enqueueFeedAction(recordId: "r1", action: "finish", sideBefore: "left", now: later) else { return try check(false, "with stop") }
      let sStopped = card.ended(at: later).undoable(sStop.id, action: "finish", until: later.addingTimeInterval(10), before: card)
      let sQueued = try withStop.pending()
      _ = try withStop.undoFeedTap(id: sOne.id, now: hold(oneAt))
      let sFirst = sStopped.undoing(sOne.id, applied: sQueued)
      let sLeft = try withStop.pending()
      _ = try withStop.undoFeedTap(id: sTwo.id, now: hold(twoAt))
      let sBoth = sFirst.undoing(sTwo.id, applied: sLeft)
      try check(sBoth.side == "left" && sBoth.endedAt == later && sBoth.seconds(at: later) == (540, 0) && sBoth.undo?.tapId == sStop.id,
                "#2 undone under the Stop: stopped on the left, 9 minutes, the Stop's Undo still offered")
      // #2 undone first instead: back on the right, where #1 put her.
      let afterTwo = card.undoing(two.id, applied: queued)
      try check(afterTwo.side == "right" && afterTwo.seconds(at: later) == (360, 180), "#2 alone undone: right since #1")

      // The same Switches from an older build, with no sides recorded: #1 undone goes by the first Switch, and #2 then by
      // the Undo the card holds for it, not the first Switch again.
      let older = try store("undo-sides-older", snapshot(running: running))
      guard let oldOne = try older.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", now: oneAt),
        let oldTwo = try older.enqueueFeedAction(recordId: "r1", action: "switch", side: "left", now: twoAt) else { return try check(false, "old switches") }
      let oldAfterOne = start.switched(at: oneAt).undoable(oldOne.id, action: "switch", until: oneAt.addingTimeInterval(10), before: start)
      let oldCard = oldAfterOne.switched(at: twoAt).undoable(oldTwo.id, action: "switch", until: twoAt.addingTimeInterval(10), before: oldAfterOne)
      let oldQueued = try older.pending()
      _ = try older.undoFeedTap(id: oldOne.id, now: hold(oneAt))
      let oldUnswitched = oldCard.undoing(oldOne.id, applied: oldQueued)
      let oldLeft = try older.pending()
      let oldNeither = oldUnswitched.undoing(oldTwo.id, applied: oldLeft)
      try check(oldUnswitched.side == "left" && oldNeither.side == "left" && oldNeither.seconds(at: later) == (540, 0),
                "no sides recorded: left after each Undo, not flipped to the right")

      // She switched to the right in the app at 3:04; the snapshot still says left. The card, from her rows, is right.
      let inApp = BabyTimerAttributes.ContentState(side: "right", startedAt: startAt, sideStartedAt: at("2026-12-06T03:04:00Z"), leftSeconds: 240,
                                                   rightSeconds: 0, staleAt: startAt.addingTimeInterval(3600), childLabel: "", endedAt: nil, note: nil)
      // Stop, then Undo: running on the right again.
      let stale = try store("undo-sides-stale-stop", snapshot(running: running))
      guard let stop = try stale.enqueueFeedAction(recordId: "r1", action: "finish", sideBefore: inApp.side, now: oneAt) else { return try check(false, "stop") }
      let stopped = inApp.ended(at: oneAt).undoable(stop.id, action: "finish", until: oneAt.addingTimeInterval(10), before: inApp)
      let stopQueued = try stale.pending()
      _ = try stale.undoFeedTap(id: stop.id, now: hold(oneAt))
      let resumed = stopped.undoing(stop.id, applied: stopQueued)
      try check(resumed.side == "right" && resumed.endedAt == nil && resumed.seconds(at: later) == (240, 300), "Stop undone: right, as the card was")
      try check(resumed.sideStartedAt == inApp.sideStartedAt && resumed.leftSeconds == 240, "exactly as before the Stop, from the card's own Undo")
      // Switch to the left, then Undo: back on the right.
      let staleSwitch = try store("undo-sides-stale-switch", snapshot(running: running))
      guard let toLeft = try staleSwitch.enqueueFeedAction(recordId: "r1", action: "switch", side: "left", sideBefore: inApp.side, now: oneAt) else {
        return try check(false, "switch")
      }
      let switchedLeft = inApp.switched(at: oneAt).undoable(toLeft.id, action: "switch", until: oneAt.addingTimeInterval(10), before: inApp)
      let switchQueued = try staleSwitch.pending()
      _ = try staleSwitch.undoFeedTap(id: toLeft.id, now: hold(oneAt))
      let back = switchedLeft.undoing(toLeft.id, applied: switchQueued)
      try check(back.side == "right" && back.seconds(at: later) == (240, 300), "Switch undone: right again, not left")
      // And with a newer tap queued after it (so the card's Undo isn't for it): still from the side it was tapped on.
      guard let thenStop = try staleSwitch.enqueueFeedAction(recordId: "r1", action: "switch", side: "left", sideBefore: inApp.side, now: oneAt),
        let stopAfter = try staleSwitch.enqueueFeedAction(recordId: "r1", action: "finish", sideBefore: "left", now: twoAt) else { return try check(false, "pair") }
      let leftCard = inApp.switched(at: oneAt).undoable(thenStop.id, action: "switch", until: oneAt.addingTimeInterval(10), before: inApp)
      let endedCard = leftCard.ended(at: twoAt).undoable(stopAfter.id, action: "finish", until: twoAt.addingTimeInterval(10), before: leftCard)
      let pairQueued = try staleSwitch.pending()
      let unswitchedStop = endedCard.undoing(thenStop.id, applied: pairQueued)
      try check(unswitchedStop.side == "right" && unswitchedStop.endedAt == twoAt && unswitchedStop.seconds(at: twoAt) == (240, 240),
                "the Switch under a Stop undone: stopped on the right")
    }

    do {
      // Undo: a held tap is taken out, so the API never hears of it.
      let clock = TestClock(at("2026-12-07T05:00:00Z"))
      let care = try store("undo", snapshot(running: #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-07T04:50:00Z","current_side":"left","mine":true}"#))
      guard let stop = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date) else { return try check(false, "stop") }
      try check(try care.undoFeedTap(id: stop.id, now: .wall(clock.date.addingTimeInterval(9.9)))?.map(\.id) == [stop.id], "Undo takes the Stop back")
      try check(try care.pending().isEmpty, "nothing left to send")
      try check(try care.undoFeedTap(id: stop.id, now: .wall(clock.date)) == nil, "a second Undo is nothing")
      // Stopped again after the Undo: a new Stop, not a double tap of the old one.
      guard let again = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date.addingTimeInterval(11)) else { return try check(false, "again") }
      try check(try care.undoFeedTap(id: again.id, now: .wall(clock.date.addingTimeInterval(21))) == nil, "too late once the hold is over")
      try check(try care.pending().count == 1, "and the Stop stays")
      // Undo of a Start takes the Switch and Stop tapped after it too, and the API hears nothing.
      let fresh = try store("undo-start")
      guard let started = try fresh.enqueueFeedStart(now: clock.date) else { return try check(false, "started") }
      try fresh.enqueueFeedAction(recordId: started.recordId, action: "switch", side: "left", now: clock.date.addingTimeInterval(2))
      try fresh.enqueueDiaper(type: "wet", now: clock.date.addingTimeInterval(3))
      try check(try fresh.undoFeedTap(id: started.tap.id, now: .wall(clock.date.addingTimeInterval(4)))?.count == 2, "the start and its switch")
      try check(try fresh.pending().compactMap(\.diaper).count == 1 && fresh.pending().count == 1, "the diaper stays")
      // One a sender has touched can't be called back: accepted by the API, or in flight with a sender right now.
      let touched = try store("undo-touched")
      guard let held = try touched.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", now: clock.date) else { return try check(false, "held") }
      let api = FakeAPI(), late = TestClock(clock.date.addingTimeInterval(10))
      api.log = ["start r1"]
      let accepted = await BabyCareSyncClient(store: touched, transport: api.transport, now: { late.instant }).flushPending(owner: "leon")
      try check(accepted.sent == 1 && accepted.dropped == 0, "the API accepted it")
      try check((try touched.undoFeedTap(id: held.id, now: .wall(clock.date.addingTimeInterval(5)))) == nil, "accepted: no Undo")
      let flying = try store("undo-in-flight")
      guard let inFlight = try flying.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", now: clock.date) else { return try check(false, "in flight") }
      guard case .tap = try flying.claimNext(claim: "sender", now: late.instant, owner: "leon") else { return try check(false, "claimed") }
      try check((try flying.undoFeedTap(id: inFlight.id, now: .wall(clock.date.addingTimeInterval(5)))) == nil && flying.pending().count == 1,
                "claimed by a sender (clock moved back inside the hold): no Undo, the tap stays")
      // Tried once and not sent (offline): with the phone's clock moved back inside the hold, it still can't be undone,
      // because the API may have it.
      let tried = try store("undo-tried")
      guard let offline = try tried.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date) else { return try check(false, "offline") }
      _ = await BabyCareSyncClient(store: tried, transport: { _ in throw URLError(.timedOut) }, now: { late.instant }).flushPending(owner: "leon")
      try check(try tried.pending().first?.attempts == 1 && (try tried.undoFeedTap(id: offline.id, now: .wall(clock.date.addingTimeInterval(5)))) == nil,
                "a tap a sender tried has no Undo")
      // Undo is this session's: another account's tap isn't touched.
      let other = try store("undo-other")
      guard let mine = try other.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date) else { return try check(false, "mine") }
      try other.configure(token: "hfbc_v1.two.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "bee", installation: "install-1")
      try check(try other.undoFeedTap(id: mine.id, now: .wall(clock.date)) == nil, "not another account's")
    }

    do {
      // The medium widget: "Feed stopped · Undo" while the tap is held, the newest Undo only, and an entry where it goes.
      let clock = at("2026-12-06T04:00:00Z")
      let care = try store("widget-undo", snapshot(running: #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-06T03:50:00Z","current_side":"left","mine":true}"#))
      guard let stop = try care.enqueueFeedAction(recordId: "r1", action: "finish", now: clock) else { return try check(false, "stop") }
      guard case .glance(let held) = BabyCareTimeline.content(at: clock.addingTimeInterval(1), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(held.feedUndo == BabyCareFeedUndo(tapId: stop.id, action: "finish", side: nil, at: clock) && !held.feeding, "Feed stopped, with Undo")
      try check(BabyCareWords.fed(held.feedUndo!) == "Feed stopped" && BabyCareWords.spokenUndo(held.feedUndo!) == "Undo stopping the feed", "its words")
      guard case .tap = try care.claimNext(claim: "scheduled-stop", now: .wall(clock), background: true),
        case .glance(let scheduled) = BabyCareTimeline.content(at: clock.addingTimeInterval(1), state: try care.state(), pending: try care.pending())
      else { return try check(false, "scheduled widget Stop") }
      try check(scheduled.feedUndo == held.feedUndo && !scheduled.feeding, "the medium widget keeps Undo after scheduling the Stop upload")
      guard case .glance(let over) = BabyCareTimeline.content(at: clock.addingTimeInterval(10), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(over.feedUndo == nil && !over.feeding, "no Undo once the hold is over; still stopped")
      try check(BabyCareTimeline.entryDates(from: clock.addingTimeInterval(1), state: try care.state(), pending: try care.pending()).contains(clock.addingTimeInterval(10)),
                "an entry where the Undo goes")
      // A diaper tapped after it: its Undo shows, not the feed's.
      try care.enqueueDiaper(type: "wet", now: clock.addingTimeInterval(2))
      guard case .glance(let both) = BabyCareTimeline.content(at: clock.addingTimeInterval(3), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(both.undo != nil && both.feedUndo == nil, "one Undo, the newer tap's")
      // Undone: the feed is running again on the widget.
      _ = try care.undoFeedTap(id: stop.id, now: .wall(clock.addingTimeInterval(4))) { _ in true }
      guard case .glance(let undone) = BabyCareTimeline.content(at: clock.addingTimeInterval(5), state: try care.state(), pending: try care.pending()) else {
        return try check(false, "glance")
      }
      try check(undone.feeding && undone.feedingRecordId == "r1", "running again after Undo")
      let relaunched = BabyCareStore(directory: folder.appendingPathComponent("widget-undo"), tokens: Tokens())
      let confirmedAt = clock.addingTimeInterval(5)
      try check(try relaunched.resolveUndoneUpload(stop.id, claim: "wrong-claim", succeeded: true, now: confirmedAt) == nil,
                "only the original upload's completion can reconcile the Undo")
      let accepted = try relaunched.resolveUndoneUpload(stop.id, claim: "scheduled-stop", succeeded: true, now: confirmedAt)
      try check(accepted?.id == stop.id && relaunched.pending().map(\.kind) == [.log] && relaunched.runningFeed(now: confirmedAt) == nil,
                "a late successful POST survives relaunch and ends the feed without requeueing the Stop")
      guard case .glance(let reconciled) = BabyCareTimeline.content(at: confirmedAt, state: try relaunched.state(),
                                                                   pending: try relaunched.pending())
      else { return try check(false, "reconciled widget") }
      try check(!reconciled.feeding && BabyCareWords.note(reconciled) == BabyCareShared.feedUndoTooLate,
                "the widget matches the accepted Stop")
      try check(try relaunched.resolveUndoneUpload(stop.id, claim: "scheduled-stop", succeeded: true, now: confirmedAt) == nil,
                "a duplicate completion doesn't settle the same Undo twice")
      let switched = BabyCareFeedUndo(tapId: "t", action: "switch", side: "right", at: clock)
      try check(BabyCareWords.fed(switched) == "Switched to Right" && BabyCareWords.fed(BabyCareFeedUndo(tapId: "t", action: "start", side: nil, at: clock)) == "Feed started",
                "switch and start words")
    }

    do {
      // Purging the family takes the remembered feed taps too.
      let clock = TestClock(at("2026-12-07T07:00:00Z"))
      let care = try store("purge")
      guard try care.enqueueFeedStart(now: clock.date.addingTimeInterval(-20)) != nil else { return try check(false, "started") }
      _ = await BabyCareSyncClient(store: care, transport: FakeAPI().transport, now: { clock.instant }).flushPending(owner: "leon")
      try check(try care.state().sentFeedTaps?.count == 1, "remembered")
      try care.purge(spaceId: "space-b", keepGeneration: nil, owner: "leon")
      try check(try care.state().sentFeedTaps?.count == 1, "another family's purge keeps them")
      try care.purge(spaceId: "space-a", keepGeneration: 2, owner: "leon")
      try check(try care.state().sentFeedTaps == nil, "purged with their own family")
    }

    do {
      // Twins, with the widget set up for one: a Lock Screen tap on the other's card queues nothing (its Stop would go
      // with this baby's token, be refused and dropped, while the card showed it stopped).
      let care = try store("other-baby")
      let other = BabyCareBinding(spaceId: "space-a", childId: "child-b", generation: 1)
      for action in ["switch", "finish"] {
        do { _ = try care.enqueueFeedAction(recordId: "r-b", action: action, side: action == "switch" ? "left" : nil, expected: other, now: Date())
             try check(false, "another baby's \(action) refused") }
        catch BabyCareError.wrongBinding { count += 1 }
      }
      try check(BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 2) != BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 1),
                "a generation is part of it")
      do { _ = try care.enqueueFeedAction(recordId: "r-a", action: "finish", expected: BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 2), now: Date())
           try check(false, "another generation's refused") }
      catch BabyCareError.wrongBinding { count += 1 }
      try check(try care.pending().isEmpty, "nothing queued for another baby")
      try check(try care.enqueueFeedAction(recordId: "r-a", action: "finish", expected: BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 1),
                                          now: Date()) != nil, "its own baby's goes")
    }

    do {
      // What the API already has from here: no Switch or second Stop behind a sent Stop, no second Start while a sent one
      // runs, and a renewal keeps them.
      let clock = TestClock(at("2026-12-06T03:20:00Z"))
      let care = try store("sent-guards", snapshot(running: #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#))
      try care.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date.addingTimeInterval(-20))
      let api = FakeAPI()
      api.log = ["start r1"]
      _ = await BabyCareSyncClient(store: care, transport: api.transport, now: { clock.instant }).flushPending(owner: "leon")
      try check(try care.pending().isEmpty, "the Stop went")
      try check(try care.enqueueFeedAction(recordId: "r1", action: "switch", side: "right", now: clock.date) == nil, "no Switch behind a sent Stop")
      try check(try care.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date.addingTimeInterval(30)) == nil, "nor a second Stop")
      // A Start that went, with the snapshot on disk from before it reached the API: still running, so no second feed.
      let fresh = try store("sent-start", snapshot())
      guard let started = try fresh.enqueueFeedStart(now: clock.date.addingTimeInterval(-20)) else { return try check(false, "started") }
      _ = await BabyCareSyncClient(store: fresh, transport: FakeAPI().transport, now: { clock.instant }).flushPending(owner: "leon")
      try check(try fresh.enqueueFeedStart(now: clock.date.addingTimeInterval(30)) == nil, "no second Start while the sent one runs")
      // A renewal for the same person and baby carries them; one for another baby doesn't.
      try fresh.configure(token: "hfbc_v1.one.secret2", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "leon", installation: "install-1")
      try check(try fresh.state().sentFeedTaps?.map(\.recordId) == [started.recordId], "kept across a renewal")
      try check(try fresh.enqueueFeedStart(now: clock.date.addingTimeInterval(31)) == nil, "and still guards the Start")
      // #954: the app's publish with a fresh "as of" that leaves it out (its record fetch failed after its bootstrap
      // worked) isn't a sign it stopped: no second feed, and the widget still shows it.
      let newer = String(data: snapshot(), encoding: .utf8)!.replacingOccurrences(of: "2026-12-06T03:12:00Z", with: "2026-12-06T03:25:00Z")
      try fresh.publish(Data(newer.utf8), owner: "leon", installation: "install-1")
      try check(try fresh.enqueueFeedStart(now: clock.date.addingTimeInterval(60)) == nil, "the app's newer rows without it: still no second Start")
      guard case .glance(let still) = BabyCareTimeline.content(at: clock.date.addingTimeInterval(61), state: try fresh.state(), pending: []) else { return try check(false, "glance") }
      try check(still.feedingRecordId == started.recordId, "and the widget still shows it running")
      // The API's own snapshot, newer than the send, not listing it: stopped elsewhere, so a new Start goes.
      let fetched = BabyCareSyncClient(store: fresh, transport: { request in
        (Data(newer.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      }, now: { clock.instant })
      let wrote = await fetched.refreshSnapshot()
      try check(wrote && fresh.state().snapshotFetched == true, "the API's own snapshot")
      try check(try fresh.enqueueFeedStart(now: clock.date.addingTimeInterval(62)) != nil, "a Start after the API's newer snapshot shows it stopped")
      // So does the app's snapshot naming it as the last feed (stopped in the app).
      let named = try store("sent-start-named", snapshot())
      guard let feed = try named.enqueueFeedStart(now: clock.date.addingTimeInterval(-20)) else { return try check(false, "named started") }
      _ = await BabyCareSyncClient(store: named, transport: FakeAPI().transport, now: { clock.instant }).flushPending(owner: "leon")
      try named.publish(Data(newer.replacingOccurrences(of: #""last_feed":null"#,
        with: #""last_feed":{"record_id":"\#(feed.recordId)","at":"2026-12-06T03:19:40Z","method":"breast","side":"right","duration_minutes":1}"#).utf8),
        owner: "leon", installation: "install-1")
      try check(try named.enqueueFeedStart(now: clock.date.addingTimeInterval(60)) != nil, "the app's rows naming it as the last feed: a new Start goes")
      let otherBaby = String(data: snapshot(), encoding: .utf8)!.replacingOccurrences(of: "child-a", with: "child-b")
      try fresh.configure(token: "hfbc_v1.one.secret3", apiBaseURL: "https://api.example.test", snapshot: Data(otherBaby.utf8), owner: "leon", installation: "install-1")
      try check((try fresh.state().sentFeedTaps ?? []).isEmpty, "not carried to another baby")
    }

    do {
      // During the hold the widget has no reason to fetch: the held head sends nothing, so a fetch would only reload.
      let care = try store("needs-fetch")
      let now = at("2026-12-06T03:13:00Z")
      try check(!BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: .wall(now)), "a fresh snapshot and nothing waiting: no fetch")
      try care.enqueueFeedAction(recordId: "r1", action: "finish", now: now)
      try check(!BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: .wall(now.addingTimeInterval(5))), "the head held for Undo: no fetch")
      try check(BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: .wall(now.addingTimeInterval(10))), "once the hold is over, it fetches")
      guard case .tap = try care.claimNext(claim: "scheduled-stop", now: .wall(now), background: true)
      else { return try check(false, "Stop scheduled") }
      try check(!BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: .wall(now.addingTimeInterval(10))),
                "a fresh snapshot doesn't need a fetch while the scheduled head still owns its claim")
      let expiredClaim = BabyCareInstant(date: now.addingTimeInterval(60), boot: "wall-clock-only", uptime: 60)
      try check(BabyCareTimeline.needsFetch(try care.state(), pending: try care.pending(), now: expiredClaim),
                "a lapsed claim can be recovered by a fetch")
      let diaper = try store("needs-fetch-diaper")
      try diaper.enqueueDiaper(type: "wet", now: now)
      try check(BabyCareTimeline.needsFetch(try diaper.state(), pending: try diaper.pending(), now: .wall(now)), "an unheld tap fetches at once")
      // #954: the next timeline is asked for a second after the hold ends, so the tap goes then without the app.
      let reload = BabyCareTimeline.reloadAfter
      try check(BabyCareTimeline.reloadDate(from: .wall(now.addingTimeInterval(2)), state: try care.state(), pending: try care.pending())
                == now.addingTimeInterval(11), "a second after the hold")
      try check(BabyCareTimeline.reloadDate(from: .wall(now.addingTimeInterval(10)), state: try care.state(), pending: try care.pending())
                == now.addingTimeInterval(10 + reload), "once it's over, the usual wait")
      try check(BabyCareTimeline.reloadDate(from: .wall(now), state: try diaper.state(), pending: try diaper.pending()) == now.addingTimeInterval(reload),
                "nothing held: the usual wait")
      try care.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      try check(BabyCareTimeline.reloadDate(from: .wall(now.addingTimeInterval(2)), state: try care.state(), pending: try care.pending())
                == now.addingTimeInterval(2 + reload), "a refused token can't send it: the usual wait")
    }

    do {
      // Sync & recovery: discarding a held Start takes its Switch and Stop, as its Undo does, and leaves the rest.
      let care = try store("discard")
      guard let started = try care.enqueueFeedStart(now: Date()) else { return try check(false, "started") }
      try care.enqueueFeedAction(recordId: started.recordId, action: "switch", side: "left", now: Date().addingTimeInterval(6))
      try care.enqueueDiaper(type: "dirty", now: Date().addingTimeInterval(7))
      try check(try care.discard([started.tap.id], owner: "leon") == 2, "the Start and its Switch")
      try check(try care.pending().compactMap(\.diaper).count == 1 && care.pending().count == 1, "the diaper stays")
    }

    do {
      // care.lock is protected like the data, once per store, and a failure is tried again rather than failing the tap.
      final class Recording: BabyCareFileProtector {
        var seen: [String] = []
        var failLock = true
        func protect(_ url: URL) throws {
          seen.append(url.lastPathComponent)
          if failLock && url.lastPathComponent == BabyCareShared.lockFile { failLock = false; throw BabyCareError.unprotected }
          try BabyCareStandardProtector().protect(url)
        }
      }
      let root = folder.appendingPathComponent("lock-protect")
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let recording = Recording()
      let care = BabyCareStore(directory: root, tokens: Tokens(), protector: recording)
      try care.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshot(), owner: "leon", installation: "install-1")
      _ = try care.state()
      _ = try care.pending()
      try check(recording.seen.filter { $0 == BabyCareShared.lockFile }.count == 2, "a failed protection is tried again on the next lock: \(recording.seen)")
      _ = try care.state()
      try check(recording.seen.filter { $0 == BabyCareShared.lockFile }.count == 2, "and then not again")
      let attributes = try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent(BabyCareShared.lockFile).path)
      try check((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600, "the lock is 0600 (its class C is only checkable on a phone)")
    }

    do {
      // A feed that ended on the other phone ends at its real end when the snapshot has it as the last feed.
      let last = Data(String(data: snapshot(), encoding: .utf8)!.replacingOccurrences(of: #""last_feed":null"#,
        with: #""last_feed":{"record_id":"r1","at":"2026-12-06T03:00:00Z","method":"breast","side":"left","duration_minutes":14}"#).utf8)
      let care = try store("ended-at", last)
      guard let shown = try care.state().snapshot else { return try check(false, "snapshot") }
      try check(BabyTimerRequests.endedAt(of: "r1", in: shown) == at("2026-12-06T03:14:00Z"), "start plus its length")
      try check(BabyTimerRequests.endedAt(of: "r2", in: shown) == nil, "nothing for another feed")
      try check(BabyTimerWords.spokenLength(14 * 60) == "Feed length, 14 minutes" && BabyTimerWords.spokenLength(60) == "Feed length, 1 minute",
                "VoiceOver's ended length")
    }

    do {
      // A Stop the API took counts as stopped even while the snapshot (its fetch failed) still lists the feed running.
      let clock = TestClock(at("2026-12-06T03:20:00Z"))
      let care = try store("sent-stop-start", snapshot(running: #"{"record_id":"r1","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#))
      try check(try care.enqueueFeedStart(now: clock.date) == nil, "running on the snapshot: no Start")
      try care.enqueueFeedAction(recordId: "r1", action: "finish", now: clock.date.addingTimeInterval(-20))
      let api = FakeAPI()
      api.log = ["start r1"]
      _ = await BabyCareSyncClient(store: care, transport: api.transport, now: { clock.instant }).flushPending(owner: "leon")
      try check(try care.enqueueFeedStart(now: clock.date.addingTimeInterval(5)) != nil, "its Stop went: a new Start goes")
      // And the widget shows it stopped, not running.
      guard case .glance(let shown) = BabyCareTimeline.content(at: at("2026-12-06T03:20:01Z"), state: try care.state(), pending: []) else { return try check(false, "glance") }
      try check(shown.feedingRecordId != "r1", "the widget doesn't show the stopped feed running")
    }

    do {
      // The widget's Start names the baby it drew: a widget still showing another baby starts nothing.
      let care = try store("start-binding")
      do { _ = try care.enqueueFeedStart(expected: BabyCareBinding(spaceId: "space-a", childId: "child-b", generation: 1), now: Date())
           try check(false, "another baby's Start refused") }
      catch BabyCareError.wrongBinding { count += 1 }
      try check(try care.pending().isEmpty, "nothing queued")
      try check(try care.enqueueFeedStart(expected: BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 1), now: Date()) != nil, "its own baby's goes")
      guard case .glance(let shown) = BabyCareTimeline.content(at: at("2026-12-06T03:13:00Z"), state: try care.state(), pending: []) else { return try check(false, "glance") }
      try check(shown.binding == BabyCareBinding(spaceId: "space-a", childId: "child-a", generation: 1), "the glance carries the baby it drew")
    }

    do {
      // A Start the API took, with the snapshot fetch after it failed: the widget keeps showing that feed (with Stop).
      let clock = TestClock(at("2026-12-06T03:20:00Z"))
      let care = try store("accepted-start")
      guard let started = try care.enqueueFeedStart(now: clock.date.addingTimeInterval(-20)) else { return try check(false, "started") }
      _ = await BabyCareSyncClient(store: care, transport: FakeAPI().transport, now: { clock.instant }).flushPending(owner: "leon")
      try check(try care.pending().isEmpty, "sent")
      guard case .glance(let shown) = BabyCareTimeline.content(at: at("2026-12-06T03:20:01Z"), state: try care.state(), pending: []) else { return try check(false, "glance") }
      try check(shown.feeding && shown.feedingRecordId == started.recordId, "still running on the widget until a snapshot says otherwise")
    }

    do {
      // The reconcile's own rules.
      let attributes = BabyTimerAttributes(recordId: "a", kind: "feeding", spaceId: "space-a", childId: "child-a", generation: 1)
      let care = try store("plan-rules")
      try check(BabyTimerPlan.startable(attributes, state: try care.state()), "the session's own baby can start")
      try care.clearSession()
      try check(!BabyTimerPlan.startable(attributes, state: try care.state()) && !BabyTimerPlan.startable(attributes, state: nil),
                "signed out (the store cleared meanwhile): no start")
      let other = try store("plan-rules-other", Data(String(data: snapshot(), encoding: .utf8)!.replacingOccurrences(of: "child-a", with: "child-b").utf8))
      try check(!BabyTimerPlan.startable(attributes, state: try other.state()), "another baby's session: no start")
      // A 401 keeps the session but takes the token and snapshot: no start for it either. A 403 (reconnect) isn't revoked.
      let gone = try store("plan-start-revoked"), refusedOnly = try store("plan-start-403")
      try gone.requireReconnect(revoked: true, token: "hfbc_v1.one.secret")
      try refusedOnly.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      try check(try gone.state().session != nil && !BabyTimerPlan.startable(attributes, state: try gone.state()), "revoked: no start, though the session stays")
      try check(BabyTimerPlan.startable(attributes, state: try refusedOnly.state()), "a 403 alone doesn't block a start")
      // Revoked is a 401 (token and snapshot gone), not a 403 or a network failure.
      let refused = try store("plan-revoked"), forbidden = try store("plan-forbidden")
      try check(!BabyTimerPlan.revoked(try refused.state()) && !BabyTimerPlan.revoked(nil), "a working session isn't revoked")
      try refused.requireReconnect(revoked: true, token: "hfbc_v1.one.secret")
      try forbidden.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      try check(BabyTimerPlan.revoked(try refused.state()) && !BabyTimerPlan.revoked(try forbidden.state()), "401 revokes; 403 asks to reconnect")
      // A Stop still queued is pending; one sent isn't.
      let queuedStop = BabyTimerTap(recordId: "a", actionId: "f", action: "finish", queued: true)
      try check(BabyTimerPlan.stopPending([queuedStop], recordId: "a") && !BabyTimerPlan.stopPending([BabyTimerTap(recordId: "a", actionId: "f", action: "finish", queued: false)], recordId: "a")
                && !BabyTimerPlan.stopPending([queuedStop], recordId: "b"), "a queued Stop is pending")
      // A waiting tap that holds back a change leaves the reconcile unfinished; nothing held back, it's finished.
      let s = BabyTimerRequests.startContent(side: "left", at: at("2026-12-06T03:00:00Z")), moved = s.switched(at: at("2026-12-06T03:06:00Z"))
      let wanted = ["a": BabyTimerWanted(attributes: attributes, state: s, actionIds: ["s1"])]
      try check(BabyTimerPlan.blocked(current: ["a": moved], feeds: [:], keep: ["a"]), "the app ended it, a tap here holds it: unfinished")
      try check(!BabyTimerPlan.blocked(current: ["a": s], feeds: wanted, keep: ["a"]) && !BabyTimerPlan.blocked(current: ["a": moved], feeds: [:], keep: []),
                "nothing held back: finished")
      // The name goes from a kept card at once, without touching its side, totals or Undo.
      var named = moved.undoable("t", action: "switch", until: Date(), before: s)
      named.childLabel = "Mia"
      let steps = BabyTimerPlan.plan(current: ["a": named], feeds: wanted, keep: ["a"])
      var unnamed = named
      unnamed.childLabel = ""
      try check(steps == [.update("a", unnamed)], "only the name changes on a kept card")
      try check(BabyTimerPlan.plan(current: ["a": unnamed], feeds: wanted, keep: ["a"]).isEmpty, "and nothing once it matches")
      // After a Stop's hold: wait while it's queued, end once it went, run again if the API refused it and a fresh
      // snapshot still shows the feed, and decide nothing on an unreadable queue.
      let running = try store("after-stop", snapshot(running: #"{"record_id":"a","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":true}"#))
      let shown = try running.state().snapshot, stopped = try store("after-stop-gone").state().snapshot
      let sentStop = BabyTimerTap(recordId: "a", actionId: "f", action: "finish", queued: false)
      try check(BabyTimerPlan.afterStop(nil, recordId: "a", fetched: true, snapshot: shown) == nil, "unreadable queue: nothing decided")
      try check(BabyTimerPlan.afterStop([queuedStop], recordId: "a", fetched: false, snapshot: shown) == .wait, "queued: wait")
      try check(BabyTimerPlan.afterStop([sentStop], recordId: "a", fetched: true, snapshot: shown) == .end, "accepted: end, even if the snapshot still lists it")
      try check(BabyTimerPlan.afterStop([sentStop], recordId: "a", fetched: false, snapshot: shown) == .end, "accepted, snapshot fetch failed: end")
      try check(BabyTimerPlan.afterStop([], recordId: "a", fetched: true, snapshot: shown) == .restore, "refused and still running on a fresh snapshot: run again")
      try check(BabyTimerPlan.afterStop([], recordId: "a", fetched: false, snapshot: shown) == .end
                && BabyTimerPlan.afterStop([], recordId: "a", fetched: true, snapshot: stopped) == .end, "refused but not shown running, or no fresh snapshot: end")
      let stoppedCard = moved.ended(at: at("2026-12-06T03:10:00Z")).undoable("t", action: "finish", until: Date(), before: moved)
      try check(stoppedCard.running() == moved, "running again is the card from before the Stop")
      var bare = moved.ended(at: at("2026-12-06T03:10:00Z"))
      bare.note = "Waiting to sync"
      try check(bare.running().endedAt == nil && bare.running().note == nil && bare.running().side == moved.side, "and without its Undo, the same side going on")
      try check(BabyTimerWords.islandHeading(s, stale: true, undoOpen: false) == "Still feeding?" && BabyTimerWords.islandHeading(s, stale: false, undoOpen: false) == "Left side",
                "the expanded Island says Still feeding? when overdue")
    }

    do {
      // The medium widget's Switch with no Live Activity on this phone goes from the feed as the widget drew it
      // (BabyCareStore.runningFeed), not from the snapshot alone.
      let t0 = at("2026-12-06T03:20:00Z")
      let care = try store("switch-no-card")
      guard let started = try care.enqueueFeedStart(side: "left", now: t0) else { return try check(false, "widget Start") }
      guard let drawn = try care.runningFeed(now: t0.addingTimeInterval(1)) else { return try check(false, "drawn after Start") }
      try check(drawn.recordId == started.recordId && drawn.side == "left" && !drawn.paused, "a pending Start is the running feed")
      try check(BabyTimerRequests.switchTarget(recordId: started.recordId, displayed: "left", card: nil, drawn: drawn) == "right",
                "Switch on a Start the snapshot hasn't caught up with")
      try check(try care.enqueueFeedAction(recordId: started.recordId, action: "switch", side: "right", now: t0.addingTimeInterval(2)) != nil, "first Switch queued")
      let again = try care.runningFeed(now: t0.addingTimeInterval(10))
      try check(again?.side == "right", "the queued Switch is drawn")
      try check(BabyTimerRequests.switchTarget(recordId: started.recordId, displayed: "right", card: nil, drawn: again) == "left", "a second Switch before a refresh")
      try check(try care.enqueueFeedAction(recordId: started.recordId, action: "switch", side: "left", now: t0.addingTimeInterval(10)) != nil, "second Switch queued")
      try check(BabyTimerRequests.switchTarget(recordId: "another", displayed: "left", card: nil, drawn: try care.runningFeed(now: t0.addingTimeInterval(11))) == nil,
                "a Switch for a feed the widget no longer draws does nothing")

      // The other parent's feed: on the snapshot only, with no card here.
      let other = try store("switch-other-parent", snapshot(running: #"{"record_id":"r9","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":false}"#))
      let theirs = try other.runningFeed(now: t0)
      try check(theirs?.recordId == "r9" && theirs?.side == "left", "the other parent's feed is drawn")
      try check(BabyTimerRequests.switchTarget(recordId: "r9", displayed: "left", card: nil, drawn: theirs) == "right", "Switch on the other parent's feed")
      try check(BabyTimerRequests.switchTarget(recordId: "r9", displayed: "right", card: nil, drawn: theirs) == nil, "a tap for the other side does nothing")
      // A card, when there is one, still decides.
      let card = BabyTimerRequests.startContent(side: "right", at: t0)
      try check(BabyTimerRequests.switchTarget(recordId: "r9", displayed: "right", card: card, drawn: theirs) == "left", "the card's side wins")

      // The other parent switched to Right: the widget's snapshot says so, this phone's card still says Left. The
      // widget's Switch (from Right) goes to Left and brings the card with it; the Lock Screen's still goes by its card.
      let moved = try store("switch-widget-card-behind", snapshot(running: #"{"record_id":"r9","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"right","mine":true}"#))
      let leftCard = BabyTimerRequests.startContent(side: "left", at: t0.addingTimeInterval(-600))
      let drawnRight = try moved.runningFeed(now: t0)
      try check(drawnRight?.side == "right", "the widget draws the other parent's Right")
      try check(BabyTimerRequests.switchPlan(recordId: "r9", displayed: "right", card: leftCard, drawn: drawnRight, at: t0) == nil,
                "a Lock Screen tap still goes by its card")
      guard let plan = BabyTimerRequests.switchPlan(recordId: "r9", displayed: "right", card: leftCard, drawn: drawnRight, widget: true, at: t0) else {
        return try check(false, "the widget's Switch from Right has a target")
      }
      try check(plan.side == "left" && plan.card?.side == "right", "it switches to Left, from the card brought to Right")
      guard let switchTap = try moved.enqueueFeedAction(recordId: "r9", action: "switch", side: plan.side, sideBefore: plan.card?.side, now: t0) else {
        return try check(false, "the widget's Switch is queued")
      }
      try check(switchTap.feedAction?.side == "left", "the queued Switch goes to Left")
      let after = plan.card!.switched(at: t0).undoable(switchTap.id, action: "switch", until: t0.addingTimeInterval(5), before: plan.card!)
      try check(after.side == "left" && after.sideStartedAt == t0, "the card ends up on Left")
      try check(after.restored().side == "right", "and its Undo puts back the Right the other parent left it on")
      // A late second delivery of the same widget tap (from Right) does nothing, card or no card.
      let drawnLeft = try moved.runningFeed(now: t0.addingTimeInterval(1))
      try check(drawnLeft?.side == "left", "the queued Switch is drawn")
      try check(BabyTimerRequests.switchPlan(recordId: "r9", displayed: "right", card: after, drawn: drawnLeft, widget: true, at: t0.addingTimeInterval(1)) == nil,
                "a duplicate widget Switch does nothing")
      try check(BabyTimerRequests.switchPlan(recordId: "r9", displayed: "right", card: nil, drawn: drawnLeft, widget: true, at: t0.addingTimeInterval(1)) == nil,
                "nor with no card here")
      // The feed was stopped (or replaced) elsewhere and the widget no longer draws it, but this phone's card is still up:
      // a late widget tap must not fall back to the card.
      try check(BabyTimerRequests.switchPlan(recordId: "r9", displayed: "left", card: leftCard, drawn: nil, widget: true, at: t0) == nil,
                "a widget Switch for a feed no longer drawn does nothing, even with a card")
      try check(BabyTimerRequests.switchPlan(recordId: "r9", displayed: "left", card: leftCard, drawn: (recordId: "r10", side: "left", paused: false), widget: true, at: t0) == nil,
                "nor when the widget draws another feed")
      try check(BabyTimerRequests.switchPlan(recordId: "r9", displayed: "left", card: leftCard, drawn: (recordId: "r9", side: "left", paused: true), widget: true, at: t0) == nil,
                "nor when the drawn feed is paused")
      // Move-then-switch keeps the time so far on the card's side and doesn't restart the feed.
      try check(plan.card!.leftSeconds == 600 && plan.card!.rightSeconds == 0 && plan.card!.startedAt == leftCard.startedAt,
                "the card's 10 minutes stay on Left when it's brought to Right")
      // The card was paused here but the drawn feed runs (resumed elsewhere): the card is resumed, then switched.
      let pausedCard = leftCard.settingPaused(true, at: t0.addingTimeInterval(-300))
      guard let resumed = BabyTimerRequests.switchPlan(recordId: "r9", displayed: "left", card: pausedCard, drawn: (recordId: "r9", side: "left", paused: false), widget: true, at: t0) else {
        return try check(false, "the widget's Switch on a card paused here but running elsewhere")
      }
      try check(resumed.side == "right" && resumed.card?.isPaused == false && resumed.card?.side == "left", "the card is resumed on Left before the Switch")
      try check(resumed.card!.leftSeconds == 300, "with only the 5 minutes before the pause counted")
      let resumedAfter = resumed.card!.switched(at: t0).undoable("tap-r", action: "switch", until: t0.addingTimeInterval(5), before: resumed.card!)
      try check(resumedAfter.restored().side == "left" && resumedAfter.restored().isPaused == false, "its Undo puts back the running Left")
      // A widget tap matching the card leaves the card as it is before switching it.
      let sameSide = BabyTimerRequests.switchPlan(recordId: "r9", displayed: "left", card: leftCard, drawn: (recordId: "r9", side: "left", paused: false), widget: true, at: t0)
      try check(sameSide?.side == "right" && sameSide?.card == leftCard, "a card already on the drawn side is unchanged")

      // Paused by the other parent (only the snapshot says so): no Switch, from the widget or the store.
      let paused = try store("switch-paused", snapshot(running: #"{"record_id":"r9","kind":"feeding","started_at":"2026-12-06T03:00:00Z","current_side":"left","mine":false,"paused":true}"#))
      let still = try paused.runningFeed(now: t0)
      try check(still?.paused == true, "the snapshot's pause is drawn")
      try check(BabyTimerRequests.switchTarget(recordId: "r9", displayed: "left", card: nil, drawn: still) == nil, "no Switch target on a paused feed")
      try check(try paused.enqueueFeedAction(recordId: "r9", action: "switch", side: "right", now: t0) == nil, "no Switch queued on the other parent's paused feed")
      try check(BabyTimerRequests.switchTarget(recordId: "r9", displayed: "left", card: card.settingPaused(true, at: t0), drawn: theirs) == nil,
                "nor on a paused card")
      // Resumed here: the Switch goes again.
      _ = try paused.enqueueFeedAction(recordId: "r9", action: "resume", now: t0.addingTimeInterval(1))
      try check(try paused.enqueueFeedAction(recordId: "r9", action: "switch", side: "right", now: t0.addingTimeInterval(2)) != nil, "Switch after a Resume here")

      // An explicit side with no side to offer next yet.
      let noNext = Data(String(data: snapshot(), encoding: .utf8)!.replacingOccurrences(of: #""next_side":"right""#, with: #""next_side":null"#).utf8)
      try check(try store("start-side-no-next", noNext).enqueueFeedStart(side: "right", now: t0)?.side == "right", "explicit side without a next side")
      try check(try store("start-no-side-no-next", noNext).enqueueFeedStart(now: t0)?.side == "left", "and left without either")
      // An explicit side while the other parent's feed runs starts nothing.
      try check(try other.enqueueFeedStart(side: "right", now: t0) == nil, "explicit side refused while another feed runs")
      try check(try other.pending().isEmpty, "nothing queued for it")
    }

    print("feed timer cases passed: \(count)")
  }
}
