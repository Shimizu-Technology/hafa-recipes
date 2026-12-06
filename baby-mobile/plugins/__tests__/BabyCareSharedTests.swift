import Foundation
import Darwin

// Compiled with modules/hafa-baby-care/ios/BabyCareShared.swift and -D HAFA_BABY_CARE_TESTS (with-baby-care-widget.test.mjs).
// Child processes stand in for the app and the extension, and exit mid-flush the way a killed process would.

/// The token, in a file, so child processes share it as the app and the extension share the Keychain item.
final class FileTokens: BabyCareTokenStore {
  let url: URL
  init(_ root: URL) { url = root.appendingPathComponent("token") }
  func read() -> String? { try? String(contentsOf: url, encoding: .utf8) }
  func write(_ token: String) throws { try token.write(to: url, atomically: true, encoding: .utf8) }
  func delete() throws { if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) } }
}

/// A server that logs every request it gets, across processes, and answers with `status`. It's idempotent by the body's
/// `id` as the API is, so the effects are the distinct IDs it has logged.
func fakeServer(_ root: URL, status: Int = 200, delay: useconds_t = 0) -> BabyCareSyncClient.Transport {
  let log = root.appendingPathComponent("server-log").path
  return { request in
    if delay > 0 { usleep(delay) }
    let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    let line = "\(request.httpMethod ?? "") \(request.url?.path ?? "") \(body?["id"] as? String ?? "-") \(request.value(forHTTPHeaderField: "Authorization") ?? "")\n"
    let descriptor = open(log, O_CREAT | O_WRONLY | O_APPEND, S_IRUSR | S_IWUSR)
    _ = line.withCString { write(descriptor, $0, strlen($0)) }
    close(descriptor)
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    return (Data("{}".utf8), response)
  }
}

func serverLog(_ root: URL) -> [String] {
  ((try? String(contentsOf: root.appendingPathComponent("server-log"), encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
}
func sentIDs(_ root: URL) -> [String] { serverLog(root).compactMap { $0.split(separator: " ").dropFirst(2).first.map(String.init) } }

func snapshotJSON(space: String = "space-a", child: String = "child-a", generation: Int = 1, showName: Bool = false,
                  label: String = "", extra: String = "") -> Data {
  Data("""
  {"as_of":"2026-12-06T03:12:00Z","signed_in":true,"space_id":"\(space)","child_id":"\(child)","generation":\(generation),
   "time_zone":"Pacific/Guam","today_start":"2026-12-05T14:00:00Z","next_midnight":"2026-12-06T14:00:00Z",
   "last_feed":{"record_id":"r1","at":"2026-12-06T01:00:00Z","method":"breast","side":"left","duration_minutes":12,"note":"sleepy"},
   "next_side":"right",
   "today":{"feeds":3,"total":2,"wet":2,"dirty":1,"diapers":[{"at":"2026-12-06T00:00:00Z","type":"both","color":"yellow"},{"at":"2026-12-06T02:00:00Z","type":"wet"}]},
   "running":[\((0..<4).map { index in
     "{\"record_id\":\"run\(index)\",\"kind\":\"feeding\",\"started_at\":\"2026-12-06T03:00:00Z\",\"current_side\":\"left\",\"mine\":true,\"by\":\"Kami\",\"segments\":[\((0..<12).map { "{\"side\":\"left\",\"started_at\":\"2026-12-06T03:\(String(format: "%02d", $0)):00Z\"}" }.joined(separator: ","))]}"
   }.joined(separator: ","))],
   "show_child_name":\(showName),"child_label":"\(label)"\(extra)}
  """.utf8)
}

func diaperBody(_ id: String = UUID().uuidString.lowercased()) -> BabyCareJSON {
  .object(["id": .string(id), "kind": .string("diaper"), "occurred_at": .string("2026-12-06T03:12:00Z"), "data": .object(["type": .string("wet")])])
}

@main
struct BabyCareSharedTests {
  static func main() async throws {
    let args = CommandLine.arguments
    if args.count > 2 {
      // A child process: the app or the extension, on the same App Group folder.
      let root = URL(fileURLWithPath: args[2]), store = BabyCareStore(directory: root, tokens: FileTokens(root))
      let client = BabyCareSyncClient(store: store, transport: fakeServer(root, delay: args[1] == "flush" ? 2000 : 0))
      switch args[1] {
      case "enqueue":
        for _ in 0..<Int(args[3])! { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()) }
      case "crash-after-claim":
        await client.setHooks(afterClaim: { _ in exit(0) }, afterSend: nil)
        _ = await client.flushPending()
      case "crash-after-send":
        await client.setHooks(afterClaim: nil, afterSend: { _ in exit(0) })
        _ = await client.flushPending()
      case "flush":
        _ = await client.flushPending()
      default: exit(3)
      }
      return
    }

    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Håfa care tests " + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    var count = 0
    func check(_ condition: @autoclosure () throws -> Bool, _ label: String) throws {
      guard try condition() else { print("FAILED: " + label); throw NSError(domain: label, code: count) }
      count += 1
    }
    func fixture(_ name: String, configured: Bool = true) throws -> (URL, BabyCareStore) {
      let root = folder.appendingPathComponent(name)
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let store = BabyCareStore(directory: root, tokens: FileTokens(root))
      if configured { try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON()) }
      return (root, store)
    }
    func run(_ mode: String, _ root: URL, _ extra: [String] = []) throws -> Process {
      let child = Process()
      child.executableURL = URL(fileURLWithPath: args[0])
      child.arguments = [mode, root.path] + extra
      try child.run()
      return child
    }
    func runAndWait(_ mode: String, _ root: URL, _ extra: [String] = []) throws {
      let child = try run(mode, root, extra)
      child.waitUntilExit()
      try check(child.terminationStatus == 0, "\(mode) exited cleanly")
    }
    let later: @Sendable () -> Date = { Date().addingTimeInterval(BabyCareShared.claimLease + 1) }

    do {
      // Only what the design allows reaches the file the Lock Screen reads.
      let (root, store) = try fixture("privacy", configured: false)
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test",
                          snapshot: snapshotJSON(label: "Mia Rose", extra: #","notes":"fussy","child_name":"Mia Rose""#))
      let text = try String(contentsOf: root.appendingPathComponent(BabyCareShared.stateFile), encoding: .utf8)
      for word in ["fussy", "sleepy", "yellow", "Kami", "Mia", "\"child_name\"", "notes", "color"] {
        try check(!text.contains(word), "the snapshot file holds no \(word)")
      }
      let saved = try store.state().snapshot!
      try check(saved.childLabel == "" && !saved.showChildName, "no name while the setting is off")
      try check(saved.running.count == 3 && saved.running.allSatisfy { $0.segments?.count == 10 }, "3 timers with their last 10 segments")
      try check(saved.running[0].segments?.last?.startedAt == "2026-12-06T03:11:00Z", "the newest segments are the ones kept")
      try check(saved.today.diapers.map(\.type) == ["both", "wet"] && saved.today.wet == 2, "diaper types and counts")
      try check(saved.lastFeed?.durationMinutes == 12 && saved.nextSide == "right", "last feed and next side")
      try store.publish(snapshotJSON(showName: true, label: "Mia Rose"))
      try check(try store.state().snapshot?.childLabel == "Mia" && store.state().session?.showChildName == true,
                "the first name only, once the setting is on")
      let mode = (try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent(BabyCareShared.stateFile).path)[.posixPermissions] as? NSNumber)?.intValue
      try check(mode == 0o600, "the file is readable by this app only")
    }

    do {
      // One snapshot for the app and the extension, and never one for another binding than the token's.
      let (root, store) = try fixture("binding")
      let extensionStore = BabyCareStore(directory: root, tokens: FileTokens(root))
      try store.publish(snapshotJSON(generation: 1).replacing(Data("\"next_side\":\"right\"".utf8), with: Data("\"next_side\":\"left\"".utf8)))
      try check(try extensionStore.state().snapshot?.nextSide == "left", "the extension reads what the app published")
      for (label, data) in [("space", snapshotJSON(space: "space-b")), ("child", snapshotJSON(child: "child-b")), ("generation", snapshotJSON(generation: 2))] {
        do { try extensionStore.publish(data); try check(false, "another \(label) is refused") }
        catch BabyCareError.wrongBinding { count += 1 }
      }
      do { try store.publish(Data("{\"space_id\":\"space-a\"}".utf8)); try check(false, "a malformed snapshot is refused") }
      catch BabyCareError.invalidSnapshot { count += 1 }
      do { try store.configure(token: "t", apiBaseURL: "http://api.example.test", snapshot: snapshotJSON()); try check(false, "plain HTTP is refused") }
      catch BabyCareError.invalidBaseURL { count += 1 }
      try store.configure(token: "t", apiBaseURL: "http://192.168.1.20:8000", snapshot: snapshotJSON())
      let (_, unconfigured) = try fixture("binding-none", configured: false)
      do { try unconfigured.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "no tap without a token") }
      catch BabyCareError.wrongBinding { count += 1 }
    }

    do {
      // A tap is on disk before it's sent, and is sent once it's flushed.
      let (root, store) = try fixture("send")
      let tap = try store.enqueue(kind: .feedAction, recordId: "feed-1", body: .object(["action_id": .string("a1"), "action": .string("finish"), "at": .string("2026-12-06T03:12:00Z")]))
      try check(try BabyCareStore(directory: root, tokens: FileTokens(root)).pending().map(\.id) == [tap.id], "another process sees the queued tap")
      let result = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(result == BabyCareFlushResult(sent: 1, dropped: 0, reconnect: false, remaining: 0), "sent and removed")
      try check(serverLog(root) == ["POST /api/v1/baby/care/records/feed-1/feed-action - Bearer hfbc_v1.one.secret"], "to its care route with the token")
    }

    do {
      // Crash after the claim is persisted, before the request: nothing reached the server, and it goes once the claim lapses.
      let (root, store) = try fixture("crash-claim")
      try runAndWait("enqueue", root, ["1"])
      let child = try run("crash-after-claim", root)
      child.waitUntilExit()
      try check(sentIDs(root).isEmpty && (try store.pending().first?.claim) != nil, "held by the crashed sender, unsent")
      let now = BabyCareSyncClient(store: store, transport: fakeServer(root))
      let early = await now.flushPending()
      try check(early.sent == 0, "a live claim isn't sent by anyone else")
      let afterLease = BabyCareSyncClient(store: store, transport: fakeServer(root), now: later)
      let lapsed = await afterLease.flushPending()
      try check(lapsed.sent == 1, "sent once the claim lapses")
      try check(sentIDs(root).count == 1 && (try store.pending()).isEmpty, "exactly one request, and the queue is empty")
    }

    do {
      // Crash after the server took it, before the remove: it's sent again with the same client ID, so one effect.
      let (root, store) = try fixture("crash-send")
      try runAndWait("enqueue", root, ["1"])
      let id: String
      if case .object(let body) = try store.pending()[0].body, case .string(let value) = body["id"]! { id = value } else { id = "" }
      let child = try run("crash-after-send", root)
      child.waitUntilExit()
      try check(sentIDs(root) == [id] && (try store.pending()).count == 1, "the server has it and the queue still does")
      let afterLease = BabyCareSyncClient(store: store, transport: fakeServer(root), now: later)
      _ = await afterLease.flushPending()
      try check(sentIDs(root) == [id, id] && Set(sentIDs(root)).count == 1, "resent with the same ID: one effect on the server")
      try check((try store.pending()).isEmpty, "removed after the confirmed answer")
      _ = await afterLease.flushPending()
      try check(sentIDs(root).count == 2, "and never sent a third time")
    }

    do {
      // The app and the extension flushing at once: each tap has one sender.
      let (root, store) = try fixture("concurrent")
      try runAndWait("enqueue", root, ["40"])
      let senders = try (0..<4).map { _ in try run("flush", root) }
      _ = await BabyCareSyncClient(store: store, transport: fakeServer(root, delay: 2000)).flushPending()
      for sender in senders { sender.waitUntilExit() }
      let ids = sentIDs(root)
      try check(ids.count == 40 && Set(ids).count == 40, "40 taps, 40 requests, no duplicates (got \(ids.count))")
      try check((try store.pending()).isEmpty, "nothing left")
    }

    do {
      // Offline or a server error keeps the tap, unheld; a permanent refusal drops it.
      let (root, store) = try fixture("failures")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      let offline = BabyCareSyncClient(store: store, transport: { _ in throw URLError(.notConnectedToInternet) })
      let waiting = await offline.flushPending()
      try check(waiting == BabyCareFlushResult(sent: 0, dropped: 0, reconnect: false, remaining: 1), "kept offline")
      let kept = try store.pending()[0]
      try check(kept.claim == nil && kept.attempts == 1 && kept.lastError == "Waiting to sync", "unheld, with its attempt counted")
      _ = await BabyCareSyncClient(store: store, transport: fakeServer(root, status: 503)).flushPending()
      try check(try store.pending()[0].attempts == 2, "a 503 keeps it too")
      let refused = await BabyCareSyncClient(store: store, transport: fakeServer(root, status: 409)).flushPending()
      try check(refused.dropped == 1 && (try store.pending()).isEmpty, "a 409 drops it")
    }

    do {
      // A revoked token takes the token and the snapshot at once; the taps wait for the app.
      let (root, store) = try fixture("revoked")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      let result = await BabyCareSyncClient(store: store, transport: fakeServer(root, status: 401)).flushPending()
      let state = try store.state()
      try check(result.reconnect && state.requiresReconnect && state.snapshot == nil, "reconnect, and no snapshot left")
      try check(store.tokens.read() == nil && (try store.pending()).count == 1, "no token, and the tap kept")
      // A 403 is a role without the scope: the token isn't revoked.
      let (root2, store2) = try fixture("forbidden")
      try store2.enqueue(kind: .log, recordId: nil, body: diaperBody())
      _ = await BabyCareSyncClient(store: store2, transport: fakeServer(root2, status: 403)).flushPending()
      try check(store2.tokens.read() != nil && (try store2.state().snapshot) != nil && store2.state().requiresReconnect, "403 keeps the token")
      // A token renewed while the refused request was out is left alone.
      let (root3, store3) = try fixture("renewed")
      try store3.enqueue(kind: .log, recordId: nil, body: diaperBody())
      let client = BabyCareSyncClient(store: store3, transport: fakeServer(root3, status: 401))
      await client.setHooks(afterClaim: nil, afterSend: { _ in try? FileTokens(root3).write("hfbc_v1.one.renewed") })
      _ = await client.flushPending()
      try check(store3.tokens.read() == "hfbc_v1.one.renewed" && (try store3.state().snapshot) != nil, "the new token survives the old one's 401")
    }

    do {
      // Losing a family or a generation (#908, #920): its taps go, and the token and snapshot if they were for it.
      let (root, store) = try fixture("purge")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try store.configure(token: "hfbc_v1.two.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-b"))
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.purge(spaceId: "space-a", keepGeneration: nil) == 1, "space A's tap dropped")
      try check(try store.pending().map(\.spaceId) == ["space-b"] && store.tokens.read() != nil && (try store.state().snapshot) != nil,
                "space B's tap, token and snapshot stay")
      try store.configure(token: "hfbc_v1.three.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-b", generation: 2))
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.purge(spaceId: "space-b", keepGeneration: 2) == 1, "the old generation's tap dropped")
      try check(try store.pending().map(\.generation) == [2] && store.tokens.read() != nil, "the live generation's tap and token stay")
      try store.purge(spaceId: "space-b", keepGeneration: nil)
      try check((try store.pending()).isEmpty && store.tokens.read() == nil && (try store.state()) == BabyCareState(), "everything for space B gone")
      try check(!FileManager.default.fileExists(atPath: root.appendingPathComponent(BabyCareShared.stateFile).path), "the state file is removed")
    }

    do {
      // Discarding from Sync & recovery takes only the taps named.
      let (_, store) = try fixture("discard")
      let first = try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      let second = try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.discard([first.id, "unknown"]) == 1 && store.pending().map(\.id) == [second.id], "one discarded, one kept")
    }

    do {
      // Sign-out clears the token, the snapshot and the queue, and a tap after it is refused rather than kept.
      let (root, store) = try fixture("sign-out")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try store.clearSession()
      try check(store.tokens.read() == nil && (try store.pending()).isEmpty && (try store.state()) == BabyCareState(), "all three gone")
      for file in [BabyCareShared.stateFile, BabyCareShared.pendingFile] {
        try check(!FileManager.default.fileExists(atPath: root.appendingPathComponent(file).path), "\(file) removed")
      }
      do { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "a tap after sign-out is refused") }
      catch BabyCareError.wrongBinding { count += 1 }
    }

    print("native care store cases passed: \(count)")
  }
}
