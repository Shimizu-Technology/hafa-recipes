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

/// Lets a test rotate or retire the token while a read has its old value.
final class ObservedTokens: BabyCareTokenStore {
  let base: FileTokens
  var afterRead: (() -> Void)?
  init(_ base: FileTokens) { self.base = base }
  func read() -> String? {
    let token = base.read()
    let check = afterRead
    afterRead = nil
    check?()
    return token
  }
  func write(_ token: String) throws { try base.write(token) }
  func delete() throws { try base.delete() }
}

final class LockCallback: @unchecked Sendable {
  private let lock = NSLock()
  private var action: (@Sendable () -> Void)?
  private var grant: (@Sendable (BabyLockProtection.Release?) -> Void)?
  private var requests = 0
  let expiring = DispatchSemaphore(value: 0)
  let expired = DispatchSemaphore(value: 0)
  let released = DispatchSemaphore(value: 0)

  var count: Int { lock.withLock { requests } }
  func install(_ action: @escaping @Sendable () -> Void, grant: (@Sendable (BabyLockProtection.Release?) -> Void)? = nil) {
    lock.withLock {
      self.action = action
      self.grant = grant
      requests += 1
    }
  }
  func expire() { lock.withLock { action }?() }
  func grantActivity(_ release: @escaping BabyLockProtection.Release) { lock.withLock { grant }?(release) }
}

func lockIsFree(_ url: URL) -> Bool {
  let descriptor = open(url.path, O_RDWR)
  guard descriptor >= 0 else { return false }
  defer { close(descriptor) }
  return flock(descriptor, LOCK_EX | LOCK_NB) == 0
}

/// A server that logs every request it gets, across processes, and answers with `status`. It's idempotent by the body's
/// `id` as the API is, so the effects are the distinct IDs it has logged.
func fakeServer(_ root: URL, status: Int = 200, delay: useconds_t = 0, strictFeeds: Bool = false) -> BabyCareSyncClient.Transport {
  let log = root.appendingPathComponent("server-log").path
  return { request in
    if delay > 0 { usleep(delay) }
    let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    let path = request.url?.path ?? ""
    // As the API: a feed tap (FeedTapInput, by action_id) for a record it hasn't created is refused.
    var answer = status
    if strictFeeds, path.hasSuffix("/feed-action") {
      let record = path.split(separator: "/").dropLast().last.map(String.init) ?? ""
      if !serverLog(root).contains(where: { $0.hasPrefix("POST /api/v1/baby/care/records \(record) ") }) { answer = 409 }
    }
    let line = "\(request.httpMethod ?? "") \(path) \(body?["id"] as? String ?? body?["action_id"] as? String ?? "-") \(request.value(forHTTPHeaderField: "Authorization") ?? "")\n"
    let descriptor = open(log, O_CREAT | O_WRONLY | O_APPEND, S_IRUSR | S_IWUSR)
    _ = line.withCString { write(descriptor, $0, strlen($0)) }
    close(descriptor)
    let response = HTTPURLResponse(url: request.url!, statusCode: answer, httpVersion: nil, headerFields: nil)!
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

let owner = "leon", installation = "install-1"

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
      let delay: useconds_t = args[1] == "flush" ? 2000 : args[1] == "flush-slow" ? 1_500_000 : 0
      let client = BabyCareSyncClient(store: store, transport: fakeServer(root, delay: delay, strictFeeds: args[1] == "flush-slow"))
      switch args[1] {
      case "enqueue":
        for _ in 0..<Int(args[3])! { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()) }
      case "crash-after-claim":
        await client.setHooks(afterClaim: { _ in exit(0) }, afterSend: nil)
        _ = await client.flushPending()
      case "crash-after-send":
        await client.setHooks(afterClaim: nil, afterSend: { _ in exit(0) })
        _ = await client.flushPending()
      case "flush", "flush-slow":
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
    let lock = folder.appendingPathComponent("test.lock")
    for refuseImmediately in [true, false] {
      let unavailable = BabyLockProtection { grant, expire in
        if refuseImmediately { expire() }
        else { DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(20)) { grant(nil) } }
      }
      try check(try BabyAppGroupLock.withLock(lock, protection: unavailable) { !lockIsFree(lock) },
                "denied or late protection still executes the transaction")
    }
    do {
      let lock = folder.appendingPathComponent("expiry-order.lock")
      let callback = LockCallback()
      let protection = BabyLockProtection { grant, expire in
        callback.install(expire)
        grant {
          precondition(lockIsFree(lock), "assertion released before unlock")
          callback.released.signal()
        }
      }
      protection.setForeground(true)
      try await MainActor.run {
        try BabyAppGroupLock.withLock(lock, protection: protection) {
          precondition(callback.count == 0, "foreground lock asks for no assertion")
          protection.setForeground(false)
          precondition(callback.count == 1, "transition protects the in-flight holder")
          protection.enter()
          protection.leave()
          precondition(callback.count == 1, "concurrent transactions share one assertion")
          DispatchQueue.global().async {
            callback.expiring.signal()
            callback.expire()
            callback.expired.signal()
          }
          precondition(callback.expiring.wait(timeout: .now() + .seconds(2)) == .success)
          precondition(callback.expired.wait(timeout: .now() + .milliseconds(15)) == .timedOut,
                       "expiry returned while the descriptor was locked")
        }
      }
      try check(callback.expired.wait(timeout: .now() + .seconds(2)) == .success && lockIsFree(lock),
                "expiry finishes after unlock")
      try check(callback.released.wait(timeout: .now() + .seconds(2)) == .success, "expiry releases the assertion")
      do {
        try BabyAppGroupLock.withLock(lock, protection: protection) { () throws -> Void in
          try check(callback.count == 2, "the next transaction reacquires after expiry")
          throw POSIXError(.EIO)
        }
      } catch let error as POSIXError {
        try check(error.code == .EIO && lockIsFree(lock), "the pool preserves genuine errors")
      }
      try check(callback.released.wait(timeout: .now() + .seconds(2)) == .success, "the replacement ends after unlock")
    }
    do {
      let callback = LockCallback()
      let protection = BabyLockProtection { grant, expire in
        callback.install(expire)
        grant(nil)
      }
      for count in 1...2 {
        try BabyAppGroupLock.withLock(lock, protection: protection) {
          try check(callback.count == count, "each new transaction can ask once after an explicit refusal")
        }
      }
      protection.setForeground(true)
      try BabyAppGroupLock.withLock(lock, protection: protection) {
        try check(callback.count == 2, "the foreground transaction has no assertion cost")
        protection.setForeground(false)
        try check(callback.count == 3, "an immediate background transition asks again despite the previous refusal")
      }
    }
    do {
      let callback = LockCallback()
      let protection = BabyLockProtection { grant, expire in
        callback.install(expire)
        grant { callback.released.signal() }
      }
      // The old holder outlives expiry's grace period, so the idle linger never starts.
      try BabyAppGroupLock.withLock(lock, protection: protection) {
        callback.expire()
        try check(!lockIsFree(lock), "expiry doesn't force-unlock a durable transaction")
        try check(callback.released.wait(timeout: .now()) == .success, "the detached grant is released")
        protection.enter()
        try check(callback.count == 2, "a new holder requests protection while the expired holder is still active")
        protection.leave()
      }
    }
    do {
      let callback = LockCallback()
      let protection = BabyLockProtection { grant, expire in callback.install(expire, grant: grant) }
      protection.enter()
      callback.expire()
      callback.grantActivity { callback.released.signal() }
      protection.leave()
      try check(callback.released.wait(timeout: .now()) == .success, "a late grant to an expired ticket is returned")
      callback.expire()
      try check(callback.released.wait(timeout: .now()) == .timedOut, "the ticket cannot release that grant again")
    }
    do {
      for suppliesGrant in [false, true] {
        let callback = LockCallback()
        let protection = BabyLockProtection { grant, expire in
          callback.install(expire)
          if suppliesGrant { grant { callback.released.signal() } }
          expire()
        }
        for _ in 0..<5 {
          try check(try BabyAppGroupLock.withLock(lock, protection: protection) { !lockIsFree(lock) },
                    "inline expiry still permits durable work")
        }
        try check(callback.count == 1, "inline expiry is rate limited without recursion")
        if suppliesGrant {
          try check(callback.released.wait(timeout: .now()) == .success
                    && callback.released.wait(timeout: .now()) == .timedOut, "inline expiry returns the grant once")
        }
        protection.setForeground(true)
        try BabyAppGroupLock.withLock(lock, protection: protection) {
          try check(callback.count == 1, "opening the app doesn't request an assertion")
          protection.setForeground(false)
          try check(callback.count == 2, "opening and immediately locking the app resets the expiry cooldown")
        }
      }
    }
    do {
      let callback = LockCallback()
      let protection = BabyLockProtection { grant, expire in
        callback.install(expire)
        grant {}
      }
      try BabyAppGroupLock.withLock(lock, protection: protection) {}
      callback.expire()
      protection.setForeground(true)
      protection.setForeground(false)
      try BabyAppGroupLock.withLock(lock, protection: protection) {}
      callback.expire()
      try BabyAppGroupLock.withLock(lock, protection: protection) {
        try check(callback.count == 3, "an expiry after opening the app doesn't count as a repeat of the old expiry")
      }
    }
    do {
      let descriptor = open(lock.path, O_RDWR)
      guard descriptor >= 0, flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { fatalError("test lock unavailable") }
      do {
        try BabyAppGroupLock.withLock(lock, wait: false) { () -> Void in fatalError("display read took a busy lock") }
      } catch let error as POSIXError {
        try check(error.code == .EWOULDBLOCK, "a display-only read can defer on contention")
      }
      let ready = DispatchSemaphore(value: 0), acquired = DispatchSemaphore(value: 0)
      DispatchQueue.global().async {
        ready.signal()
        try! BabyAppGroupLock.withLock(lock) { acquired.signal() }
      }
      try check(ready.wait(timeout: .now() + .seconds(2)) == .success, "durable writer began")
      try check(acquired.wait(timeout: .now() + .milliseconds(300)) == .timedOut, "durable writer waits past the old cutoff")
      close(descriptor)
      try check(acquired.wait(timeout: .now() + .seconds(2)) == .success, "durable writer acquires after contention clears")
    }

    do {
      let root = folder.appendingPathComponent("token-race")
      let backing = FileTokens(root), observing = ObservedTokens(backing)
      let store = BabyCareStore(directory: root, tokens: observing)
      let writer = BabyCareStore(directory: root, tokens: backing)
      let first = "hfbc_v1.fixture.first", second = "hfbc_v1.fixture.second"
      let snapshot = Data("""
        {"as_of":"2026-01-01T00:00:00Z","signed_in":true,"space_id":"fixture-space","child_id":"fixture-child",
         "generation":1,"time_zone":"UTC","today_start":"2026-01-01T00:00:00Z","next_midnight":"2026-01-02T00:00:00Z",
         "today":{"feeds":0,"total":0,"wet":0,"dirty":0,"diapers":[]},"running":[],"show_child_name":false,"child_label":""}
        """.utf8)
      try writer.configure(token: first, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
      let lock = root.appendingPathComponent(BabyCareShared.lockFile)
      observing.afterRead = {
        precondition(lockIsFree(lock), "Keychain read must run outside flock")
        try! writer.configure(token: second, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
      }
      try check(try store.currentSession()?.1 == second, "a rotation between token read and flock returns the new pair")

      struct FailingStateWrite: BabyCareFileProtector {
        func protect(_ url: URL) throws {
          if url.lastPathComponent.hasPrefix(".\(BabyCareShared.stateFile).") { throw BabyCareError.unprotected }
          try BabyCareStandardProtector().protect(url)
        }
      }
      try writer.configure(token: first, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
      let interrupted = BabyCareStore(directory: root, tokens: backing, protector: FailingStateWrite())
      let before = try writer.state()
      observing.afterRead = {
        do {
          try interrupted.configure(token: second, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
          fatalError("fixture failed to interrupt state publication")
        } catch BabyCareError.unprotected {} catch { fatalError("unexpected configure error: \(error)") }
      }
      try store.requireReconnect(revoked: true, token: first)
      let after = try writer.state()
      try check(backing.read() == second && after == before, "a refused token cannot revoke an interrupted rotation")
      try check(try store.currentSession() == nil, "the mismatched pair is never used")
      try writer.configure(token: second, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
      try check(try store.currentSession()?.1 == second, "confirmed configuration can repair the interrupted pairing")

      let encoder = JSONEncoder()
      encoder.keyEncodingStrategy = .convertToSnakeCase
      for hasSnapshot in [true, false] {
        for fetched in [false, true] {
          try writer.configure(token: second, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
          try writer.requireReconnect(revoked: false, token: second)
          var refused = try writer.state()
          let session = refused.session!
          if !hasSnapshot {
            refused.snapshot = nil
            try encoder.encode(refused).write(to: root.appendingPathComponent(BabyCareShared.stateFile), options: .atomic)
          }
          observing.afterRead = {
            precondition(lockIsFree(lock), "the initial Keychain read must run outside flock")
            try! writer.requireReconnect(revoked: true, token: second)
          }
          do {
            if fetched { try store.publishFetched(snapshot, identity: session.identity, tokenVersion: session.tokenVersion) }
            else { try store.publish(snapshot, owner: "fixture-owner", installation: "fixture-installation") }
            fatalError("stale publication restored the revoked snapshot")
          } catch BabyCareError.wrongBinding {}
          try check(backing.read() == nil, "the 401 revoked the credential while its old read was in progress")
          try check(try writer.state().snapshot == nil, "neither snapshot writer can restore revoked data")
        }
      }

      var fresh = try writer.decodeSnapshot(snapshot)
      fresh.asOf = "2026-01-01T00:01:00Z"
      let refresh = try encoder.encode(fresh)
      for fetched in [false, true] {
        try writer.configure(token: second, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
        let session = try writer.state().session!
        var drawn: BabyCareSnapshot?
        observing.afterRead = {
          do {
            try interrupted.dropSession(owner: "fixture-owner")
            fatalError("fixture failed to interrupt session retirement")
          } catch BabyCareError.unprotected {} catch { fatalError("unexpected drop error: \(error)") }
          observing.afterRead = {
            // WidgetKit may request a timeline while a writer waits for Keychain.
            if lockIsFree(lock) { drawn = try! writer.timelineInput().state.snapshot }
          }
        }
        do {
          if fetched { try store.publishFetched(refresh, identity: session.identity, tokenVersion: session.tokenVersion) }
          else { try store.publish(refresh, owner: "fixture-owner", installation: "fixture-installation") }
          fatalError("stale publication used the credential deleted by a partial session drop")
        } catch BabyCareError.wrongBinding {}
        try check(backing.read() == nil, "partial session retirement deleted the credential, leaving the compared state unchanged")
        try check(drawn?.asOf != fresh.asOf, "the timeline cannot draw a new snapshot written with a deleted token")
      }

      try writer.configure(token: second, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
      observing.afterRead = { _ = try! writer.clearSession() }
      let (state, authorized) = try store.status()
      try check(state.session == nil && !authorized, "a read overtaken by sign-out drops the old token")
      observing.afterRead = { precondition(lockIsFree(lock), "routine unconfigured eviction probes outside flock") }
      try check(try !store.evictForeign(owner: "fixture-owner"), "unconfigured eviction leaves an empty account alone")

      let denied = BabyLockProtection { _, expire in expire() }
      let unprotected = BabyCareStore(directory: root, tokens: backing, protection: denied)
      try unprotected.configure(token: first, apiBaseURL: "https://example.test", snapshot: snapshot, owner: "fixture-owner", installation: "fixture-installation")
      let tap = try unprotected.enqueue(kind: .log, recordId: nil, body: .object([:]))
      try check(try unprotected.timelineInput().pending.map(\.id) == [tap.id], "refusal preserves the new tap and widget timeline")
      if case .tap(let claimed, _, _) = try unprotected.claimNext(claim: "fixture-claim", now: .now()) {
        try check(claimed.id == tap.id, "refusal preserves delivery's claim")
      } else { fatalError("delivery did not claim the saved tap") }
      try unprotected.complete(tap.id)
      try check(try unprotected.pending().isEmpty, "refusal preserves the delivery completion")
      try check(try unprotected.clearSession() == first, "refusal preserves sign-out and exact revocation")
      try Data("invalid state".utf8).write(to: root.appendingPathComponent(BabyCareShared.stateFile))
      for read in [{ _ = try unprotected.status() }, { _ = try unprotected.feedChanges(owner: "fixture-owner") }] {
        do { try read(); fatalError("unreadable care state was reported as empty") }
        catch is DecodingError { count += 1 }
      }
    }

    func fixture(_ name: String, configured: Bool = true) throws -> (URL, BabyCareStore) {
      let root = folder.appendingPathComponent(name)
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let store = BabyCareStore(directory: root, tokens: FileTokens(root))
      if configured { try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation) }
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
    let later: @Sendable () -> BabyCareInstant = {
      var instant = BabyCareInstant.now()
      instant.uptime += BabyCareShared.claimLease + 1
      return instant
    }

    do {
      // Only what the design allows reaches the file the Lock Screen reads.
      let (root, store) = try fixture("privacy", configured: false)
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test",
                          snapshot: snapshotJSON(label: "Mia Rose", extra: #","notes":"fussy","child_name":"Mia Rose""#), owner: owner, installation: installation)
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
      try store.publish(snapshotJSON(showName: true, label: "Mia Rose"), owner: owner, installation: installation)
      try check(try store.state().snapshot?.childLabel == "Mia" && store.state().session?.showChildName == true,
                "the first name only, once the setting is on")
      let mode = (try FileManager.default.attributesOfItem(atPath: root.appendingPathComponent(BabyCareShared.stateFile).path)[.posixPermissions] as? NSNumber)?.intValue
      try check(mode == 0o600, "the file is readable by this app only")
    }

    do {
      // One snapshot for the app and the extension, and never one for another binding than the token's.
      let (root, store) = try fixture("binding")
      let extensionStore = BabyCareStore(directory: root, tokens: FileTokens(root))
      try store.publish(snapshotJSON(generation: 1).replacing(Data("\"next_side\":\"right\"".utf8), with: Data("\"next_side\":\"left\"".utf8)), owner: owner, installation: installation)
      try check(try extensionStore.state().snapshot?.nextSide == "left", "the extension reads what the app published")
      for (label, data) in [("space", snapshotJSON(space: "space-b")), ("child", snapshotJSON(child: "child-b")), ("generation", snapshotJSON(generation: 2))] {
        do { try extensionStore.publish(data, owner: owner, installation: installation); try check(false, "another \(label) is refused") }
        catch BabyCareError.wrongBinding { count += 1 }
      }
      do { try store.publish(Data("{\"space_id\":\"space-a\"}".utf8), owner: owner, installation: installation); try check(false, "a malformed snapshot is refused") }
      catch BabyCareError.invalidSnapshot { count += 1 }
      do { try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "http://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation); try check(false, "plain HTTP is refused") }
      catch BabyCareError.invalidBaseURL { count += 1 }
      // These host tests are a release build: plain HTTP goes nowhere, not even to a machine on this network.
      try check(!BabyCareStore.developmentBuild, "the host tests build as a release build")
      do { try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "http://192.168.1.20:8000", snapshot: snapshotJSON(), owner: owner, installation: installation); try check(false, "a release build refused local HTTP") }
      catch BabyCareError.invalidBaseURL { count += 1 }
      try check(BabyCareSyncClient.request("http://192.168.1.20:8000", "api/v1/baby/care/snapshot", method: "GET", token: "t") == nil,
                "a release build sends nothing to a plain HTTP base an older build stored")
      try check(BabyCareSyncClient.request("http://192.168.1.20:8000", "api/v1/baby/care/snapshot", method: "GET", token: "t", development: true) != nil,
                "a development build sends to its Mac")
      // The dictation module's host rule: HTTPS anywhere, HTTP only from a development build and only to this Mac or its network.
      let development = ["http://localhost:8000", "http://127.0.0.1:8000", "http://192.168.1.20:8000", "http://10.0.0.5", "http://172.16.0.9", "http://mac.local"]
      for good in ["https://api.example.test"] + development {
        try check(BabyCareStore.allowedBaseURL(URL(string: good)!, development: true), "a development build takes \(good)")
      }
      for local in development { try check(!BabyCareStore.allowedBaseURL(URL(string: local)!, development: false), "a release build refuses \(local)") }
      try check(BabyCareStore.allowedBaseURL(URL(string: "https://api.example.test")!, development: false), "a release build takes HTTPS")
      for bad in ["http://api.example.test", "ftp://api.example.test", "https://user:pass@api.example.test", "https://user@api.example.test", "http://8.8.8.8",
                  "http://10.1.2.3.evil.com", "http://192.168.1.20.evil.com", "http://10.1.2", "http://10.1.2.3.4", "http://10.1.2.256",
                  "http://10.1.2.-3", "http://10..2.3", "http://10.1.2.3.", "http://.local", "http://172.32.0.1", "http://192.169.0.1",
                  "http://010.0.0.1", "http://10.01.2.3", "http://192.168.001.20", "http://mac..local", "http://a..b.local"] {
        try check(!BabyCareStore.allowedBaseURL(URL(string: bad)!, development: true), "\(bad) is refused even in development")
      }
      try check(!BabyCareStore.isLocalDevelopmentHost(".local") && !BabyCareStore.isLocalDevelopmentHost("+10.1.2.3"), "a bare .local or a signed number")
      try check(!BabyCareStore.isLocalDevelopmentHost("mac..local") && !BabyCareStore.isLocalDevelopmentHost("010.0.0.1"), "a doubled dot or a leading zero")
      try check(BabyCareStore.isLocalDevelopmentHost("10.0.0.5") && BabyCareStore.isLocalDevelopmentHost("192.168.0.10"), "a plain zero octet")
      // A value that isn't a care token never reaches the Keychain or the state file.
      let before = try String(contentsOf: root.appendingPathComponent(BabyCareShared.stateFile), encoding: .utf8)
      for bad in ["t", "hfbc_v1.only-two", "hfbc_v1..secret", "hfbc_v1.id.", "other_v1.id.secret", "hfbc_v1.a.b.c"] {
        do { try store.configure(token: bad, apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation); try check(false, "\(bad) refused") }
        catch BabyCareError.invalidToken { count += 1 }
      }
      try check(try FileTokens(root).read() == "hfbc_v1.one.secret" && String(contentsOf: root.appendingPathComponent(BabyCareShared.stateFile), encoding: .utf8) == before,
                "nothing changed by a refused token")
      try check(!before.contains("secret") && before.contains("\"credential\":\"one\""), "the state file holds the credential ID, never the secret")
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
      try check(serverLog(root) == ["POST /api/v1/baby/care/records/feed-1/feed-action a1 Bearer hfbc_v1.one.secret"], "to its care route with the token")
    }

    do {
      // An older build stored plain HTTP: nothing is sent, the app is told to reconnect, and configuring again sends the queued tap.
      let (root, store) = try fixture("stored-http")
      let tap = try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      let file = root.appendingPathComponent(BabyCareShared.stateFile)
      let base = try store.state().session!.apiBaseUrl
      try check(!BabyCareStore.needsReconnect(try store.state()), "HTTPS needs nothing")
      let stored = try String(contentsOf: file, encoding: .utf8).replacingOccurrences(of: "\\/", with: "/")
      try stored.replacingOccurrences(of: base, with: "http://192.168.1.20:8000").write(to: file, atomically: true, encoding: .utf8)
      let old = try store.state()
      try check(old.session?.apiBaseUrl == "http://192.168.1.20:8000" && !old.requiresReconnect, "the older build's session")
      try check(BabyCareStore.needsReconnect(old), "a release build needs a new session")
      try check(!BabyCareStore.needsReconnect(old, development: true), "a development build doesn't")
      let blocked = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(blocked.sent == 0 && blocked.reconnect && serverLog(root).isEmpty, "nothing goes over plain HTTP")
      try check(try store.pending().map(\.id) == [tap.id], "the tap waits")
      try store.configure(token: "hfbc_v1.two.secret", apiBaseURL: base, snapshot: snapshotJSON(), owner: owner, installation: installation)
      try check(!BabyCareStore.needsReconnect(try store.state()), "reconnected")
      let sent = await BabyCareSyncClient(store: store, transport: fakeServer(root), now: later).flushPending()
      try check(sent.sent == 1 && (try store.pending()).isEmpty, "and the tap is sent")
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
      // A 401 (revoked, or expired while the phone was offline) takes the token and the snapshot, but keeps the taps:
      // once the app renews for the same baby they go, in order, with the new token.
      let (root, store) = try fixture("revoked")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("kept-1"))
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("kept-2"))
      let result = await BabyCareSyncClient(store: store, transport: fakeServer(root, status: 401)).flushPending()
      let state = try store.state()
      try check(result.reconnect && state.requiresReconnect && state.snapshot == nil, "reconnect, and no snapshot left")
      try check(store.tokens.read() == nil && (try store.pending()).map(\.id).count == 2, "no token, and both taps kept")
      try check(serverLog(root).count == 1, "nothing more sent after the 401")
      try store.configure(token: "hfbc_v1.one.renewed", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      _ = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(Array(serverLog(root).dropFirst()) == ["POST /api/v1/baby/care/records kept-1 Bearer hfbc_v1.one.renewed",
                                                       "POST /api/v1/baby/care/records kept-2 Bearer hfbc_v1.one.renewed"], "renewed: both sent with the new token")
      try check(try store.pending().isEmpty, "and removed")
      // A 403 is a role without the scope: the token isn't revoked, and nothing is sent again until the app renews.
      let (root2, store2) = try fixture("forbidden")
      try store2.enqueue(kind: .log, recordId: nil, body: diaperBody("refused"))
      _ = await BabyCareSyncClient(store: store2, transport: fakeServer(root2, status: 403)).flushPending()
      try check(store2.tokens.read() != nil && (try store2.state().snapshot) != nil && store2.state().requiresReconnect, "403 keeps the token")
      let again = await BabyCareSyncClient(store: store2, transport: fakeServer(root2)).flushPending()
      try check(again.sent == 0 && again.reconnect && serverLog(root2).count == 1, "the refused tap isn't sent again")
      let refreshed = await BabyCareSyncClient(store: store2, transport: { request in
        (snapshotJSON(), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      }).refreshSnapshot()
      try check(refreshed && store2.state().requiresReconnect, "a snapshot read with the same token doesn't lift the refusal")
      try store2.configure(token: "hfbc_v1.one.renewed", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      let drained = await BabyCareSyncClient(store: store2, transport: fakeServer(root2)).flushPending()
      try check(drained.sent == 1, "a new token sends it")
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
      try store.configure(token: "hfbc_v1.two.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-b"), owner: owner, installation: installation)
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.purge(spaceId: "space-a", keepGeneration: nil, owner: "someone-else") == 0, "another account's purge touches none of these")
      try check(try store.purge(spaceId: "space-a", keepGeneration: nil, owner: owner) == 1, "space A's tap dropped")
      try check(try store.pending().map(\.spaceId) == ["space-b"] && store.tokens.read() != nil && (try store.state().snapshot) != nil,
                "space B's tap, token and snapshot stay")
      try store.configure(token: "hfbc_v1.three.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-b", generation: 2), owner: owner, installation: installation)
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.purge(spaceId: "space-b", keepGeneration: 2, owner: owner) == 1, "the old generation's tap dropped")
      try check(try store.pending().map(\.generation) == [2] && store.tokens.read() != nil, "the live generation's tap and token stay")
      let identity = try store.state().session!.identity
      try store.purge(spaceId: "space-b", keepGeneration: nil, owner: owner)
      try check((try store.pending()).isEmpty && store.tokens.read() == nil && (try store.state()) == BabyCareState(queueIdentity: identity),
                "everything for space B gone; only who the queue belongs to stays")
      _ = root
    }

    do {
      // Space A's tap waits while the widget shows space B. B is lost and A is still held: A's tap keeps its queue
      // identity, so configuring A again sends it rather than dropping it as another session's.
      let (root, store) = try fixture("purge-keeps-queue")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("space-a-tap"))
      try store.configure(token: "hfbc_v1.two.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-b"), owner: owner, installation: installation)
      try store.purge(spaceId: "space-b", keepGeneration: nil, owner: owner)
      try check(try store.pending().map(\.id).count == 1 && store.state().session == nil, "A's tap stays, B's session goes")
      try store.configure(token: "hfbc_v1.three.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-a"), owner: owner, installation: installation)
      try check(try store.pending().count == 1, "configuring A again keeps it")
      _ = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(sentIDs(root) == ["space-a-tap"], "and sends it")
      // Another account configuring is still a new queue: A's tap doesn't go with their token.
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("leon-tap"))
      try store.purge(spaceId: "space-a", keepGeneration: 1, owner: owner)
      try store.configure(token: "hfbc_v1.bee.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(space: "space-a"), owner: "bee", installation: installation)
      try check(try store.pending().isEmpty, "another account retires the queue")
    }

    do {
      // A baby removed from a space that's still here: the widget's token and snapshot go, other babies' taps stay.
      let (_, store) = try fixture("drop-session")
      try store.configure(token: "hfbc_v1.two.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(child: "child-b"), owner: owner, installation: installation)
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try store.dropSession(owner: "someone-else")
      try check(try store.state().session != nil, "only the session's own account drops it")
      try store.dropSession(owner: owner)
      let dropped = try store.state()
      try check(dropped.session == nil && dropped.snapshot == nil && store.tokens.read() == nil && dropped.queueIdentity != nil, "snapshot and token gone")
      try check(try store.pending().count == 1, "the queue stays")
    }

    do {
      // Each account sees and discards only its own taps: after a sign-in as someone else, the previous account's never
      // show or count.
      let (root, store) = try fixture("scoped")
      let leonTap = try store.enqueue(kind: .log, recordId: nil, body: diaperBody("leon"))
      let file = root.appendingPathComponent(BabyCareShared.pendingFile)
      try check(try store.pending(owner: owner).map(\.id) == [leonTap.id] && store.pending(owner: "bee").isEmpty, "only Leon's taps for Leon")
      try check(try store.discard([leonTap.id], owner: "bee") == 0 && store.pending().count == 1, "Bee can't discard Leon's tap")
      // A queue that can't be read is an error, never an empty list.
      try FileManager.default.removeItem(at: root)
      try "not a folder".write(to: root, atomically: true, encoding: .utf8)
      var unreadable = false
      do { _ = try store.pending(owner: owner) } catch { unreadable = true }
      try check(unreadable, "an unreadable queue throws")
      try FileManager.default.removeItem(at: root)
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      _ = file
    }

    do {
      // A newer secret for the same credential ID in the Keychain (the state write after it failed) isn't this session's
      // token: nothing is sent with it, and the queue stays until configuration completes.
      let (root, store) = try fixture("token-version")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("waits"))
      try FileTokens(root).write("hfbc_v1.one.rotated")
      try check(try store.currentSession() == nil, "a rotated secret isn't the session's token")
      let blocked = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(blocked.sent == 0 && blocked.reconnect && serverLog(root).isEmpty && store.pending().count == 1, "nothing sent, queue intact")
      try store.configure(token: "hfbc_v1.one.rotated", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      _ = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(serverLog(root) == ["POST /api/v1/baby/care/records waits Bearer hfbc_v1.one.rotated"], "configured: it goes")
      // A snapshot fetched with the old secret, landing after the renewal, is refused.
      let stale = BabyCareSyncClient(store: store, transport: { request in
        try BabyCareStore(directory: root, tokens: FileTokens(root)).configure(token: "hfbc_v1.one.rotated-again", apiBaseURL: "https://api.example.test",
                                                                               snapshot: snapshotJSON(), owner: owner, installation: installation)
        return (snapshotJSON().replacing(Data("\"next_side\":\"right\"".utf8), with: Data("\"next_side\":\"left\"".utf8)),
                HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      })
      let written = await stale.refreshSnapshot()
      try check(!written && store.state().snapshot?.nextSide == "right", "an answer under the old secret doesn't overwrite the newer snapshot")
      try check(try store.state().session?.tokenVersion == BabyCareShared.version(of: "hfbc_v1.one.rotated-again"), "the session follows the newest token")
    }

    do {
      // Discarding from Sync & recovery takes only the taps named.
      let (_, store) = try fixture("discard")
      let first = try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      let second = try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.discard([first.id, "unknown"], owner: owner) == 1 && store.pending().map(\.id) == [second.id], "one discarded, one kept")
    }

    do {
      // A signs out and B signs in while A's sender is paused just after its claim: A's tap goes with A's token, read
      // with the claim, and never with B's.
      let (root, store) = try fixture("identity-paused")
      let tap = try store.enqueue(kind: .log, recordId: nil, body: diaperBody("a-tap"))
      let client = BabyCareSyncClient(store: store, transport: fakeServer(root))
      await client.setHooks(afterClaim: { _ in
        let other = BabyCareStore(directory: root, tokens: FileTokens(root))
        _ = try? other.clearSession()
        try? other.configure(token: "hfbc_v1.bee.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: "bee", installation: installation)
      }, afterSend: nil)
      _ = await client.flushPending()
      try check(!serverLog(root).contains { $0.contains("hfbc_v1.bee.secret") }, "B's token never carries A's tap")
      try check(serverLog(root) == ["POST /api/v1/baby/care/records a-tap Bearer hfbc_v1.one.secret"], "it went with A's own token")
      try check(!(try store.pending()).contains { $0.id == tap.id }, "and isn't left for B")
    }

    do {
      // B signs in over A's session without a sign-out in between (a crash mid sign-out): A's taps are dropped, not sent.
      let (root, store) = try fixture("identity-replaced")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("a-tap"))
      try store.configure(token: "hfbc_v1.bee.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: "bee", installation: installation)
      let beeTap = try store.enqueue(kind: .log, recordId: nil, body: diaperBody("b-tap"))
      _ = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(serverLog(root) == ["POST /api/v1/baby/care/records b-tap Bearer hfbc_v1.bee.secret"], "only B's own tap, with B's token")
      try check((try store.pending()).isEmpty && beeTap.identity.owner == "bee", "A's tap dropped")
      // Another installation is another session too, and a renewal for the same account and installation isn't.
      let session = try store.state().session!.identity.session
      try store.configure(token: "hfbc_v1.bee2.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: "bee", installation: installation)
      try check(try store.state().session!.identity.session == session, "a renewal keeps the session")
      try store.configure(token: "hfbc_v1.bee3.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: "bee", installation: "install-2")
      try check(try store.state().session!.identity.session != session, "another installation starts a new one")
      // A token in the Keychain that isn't this session's is never used.
      let renewed = try store.enqueue(kind: .log, recordId: nil, body: diaperBody("c-tap"))
      try FileTokens(root).write("hfbc_v1.stranger.secret")
      let stranger = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending()
      try check(stranger.reconnect && stranger.sent == 0 && (try store.pending()).map(\.id) == [renewed.id], "a stranger token sends nothing")
      // The app's publish must be this account's and installation's.
      do { try store.publish(snapshotJSON(), owner: "leon", installation: "install-2"); try check(false, "another owner's publish is refused") }
      catch BabyCareError.wrongBinding { count += 1 }
    }

    do {
      // A slow feed start in one sender and a switch behind it: the second sender sends nothing while the start is out,
      // and both reach the server in order.
      // The API's own shapes: a running breastfeed (CareRecordCreate) and a switch on it (FeedTapInput, by action_id). The
      // fake refuses the switch until it has the feed, as the API would.
      let (root, store) = try fixture("fifo")
      let feed = "5f0d3a5e-7c43-4b9b-a7a5-2d3f8f0c1a11", switchID = "9c1e6f2a-4b8d-4a7e-9f0b-6d2c3e1a5b22"
      let start = try store.enqueue(kind: .log, recordId: nil, body: .object([
        "id": .string(feed), "kind": .string("feeding"), "occurred_at": .string("2026-12-06T03:00:00Z"),
        "data": .object(["method": .string("breast"), "side": .string("left"), "state": .string("running"),
                         "actions": .array([.object(["id": .string("1d4b7c2e-3a5f-4e6d-8b9a-0c1d2e3f4a55"), "action": .string("start"),
                                                     "at": .string("2026-12-06T03:00:00Z"), "side": .string("left")])])]),
      ]))
      try store.enqueue(kind: .feedAction, recordId: feed, body: .object(["action_id": .string(switchID), "action": .string("switch"),
                                                                           "at": .string("2026-12-06T03:13:00Z"), "side": .string("right")]))
      let slow = try run("flush-slow", root)
      var waited = 0
      while (try store.pending().first { $0.id == start.id }?.claim) == nil && waited < 500 { usleep(10_000); waited += 1 }
      let second = await BabyCareSyncClient(store: store, transport: fakeServer(root, strictFeeds: true)).flushPending()
      try check(second.sent == 0 && serverLog(root).isEmpty, "the switch waits behind the start in flight")
      slow.waitUntilExit()
      try check(sentIDs(root) == [feed, switchID], "both applied, start first (got \(sentIDs(root)))")
      try check((try store.pending()).isEmpty, "nothing left")
    }

    do {
      // The lease runs on this boot's clock: moving the wall clock a day either way changes nothing; uptime or a reboot does.
      let (root, store) = try fixture("lease")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("leased"))
      let claimed = BabyCareInstant(date: Date(), boot: "boot-1", uptime: 100)
      guard case .tap = try store.claimNext(claim: "crashed", now: claimed) else { return try check(false, "claimed") }
      func flush(_ instant: BabyCareInstant) async -> Int {
        await BabyCareSyncClient(store: store, transport: fakeServer(root), now: { instant }).flushPending().sent
      }
      // A sender whose clock was read before another took the claim still sees it as held.
      let stale = await flush(BabyCareInstant(date: claimed.date, boot: "boot-1", uptime: 90))
      try check(stale == 0, "a claim newer than the sender's clock is held")
      let ahead = await flush(BabyCareInstant(date: claimed.date.addingTimeInterval(86_400), boot: "boot-1", uptime: 110))
      try check(ahead == 0, "a wall clock a day ahead doesn't lapse it")
      let held = await flush(BabyCareInstant(date: claimed.date.addingTimeInterval(-86_400), boot: "boot-1", uptime: 159))
      try check(held == 0, "still held 59 s of uptime later")
      let lapsed = await flush(BabyCareInstant(date: claimed.date.addingTimeInterval(-86_400), boot: "boot-1", uptime: 161))
      try check(lapsed == 1, "lapsed after the lease, a wall clock set back or not")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("rebooted"))
      guard case .tap = try store.claimNext(claim: "crashed", now: claimed) else { return try check(false, "claimed again") }
      let rebooted = await flush(BabyCareInstant(date: claimed.date, boot: "boot-2", uptime: 5))
      try check(rebooted == 1, "a reboot lapses it")
      try check(!BabyCareShared.bootSession().isEmpty, "this machine has a boot session")
    }

    do {
      // Protection is set and checked on an empty temporary file before anything is written, and a failure replaces nothing.
      final class Recording: BabyCareFileProtector {
        var seen: [(Int, Int)] = []
        let fail: Bool
        init(fail: Bool) { self.fail = fail }
        func protect(_ url: URL) throws {
          let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
          seen.append(((attributes[.posixPermissions] as? NSNumber)?.intValue ?? -1, (attributes[.size] as? NSNumber)?.intValue ?? -1))
          if fail { throw BabyCareError.unprotected }
          try BabyCareStandardProtector().protect(url)
        }
      }
      let (root, _) = try fixture("protect", configured: false)
      let recording = Recording(fail: false)
      let store = BabyCareStore(directory: root, tokens: FileTokens(root), protector: recording)
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("kept"))
      try check(!recording.seen.isEmpty && recording.seen.allSatisfy { $0 == (0o600, 0) }, "each file is 0600 and empty when protected: \(recording.seen)")
      let stateURL = root.appendingPathComponent(BabyCareShared.stateFile), pendingURL = root.appendingPathComponent(BabyCareShared.pendingFile)
      let (stateBefore, pendingBefore) = (try Data(contentsOf: stateURL), try Data(contentsOf: pendingURL))
      let failing = BabyCareStore(directory: root, tokens: FileTokens(root), protector: Recording(fail: true))
      do { try failing.publish(snapshotJSON(showName: true, label: "Mia"), owner: owner, installation: installation); try check(false, "an unprotected publish fails") }
      catch BabyCareError.unprotected { count += 1 }
      do { try failing.enqueue(kind: .log, recordId: nil, body: diaperBody("lost")); try check(false, "an unprotected tap fails") }
      catch BabyCareError.unprotected { count += 1 }
      try check(try Data(contentsOf: stateURL) == stateBefore && Data(contentsOf: pendingURL) == pendingBefore, "the old files are untouched")
      try check(try FileManager.default.contentsOfDirectory(atPath: root.path).allSatisfy { !$0.hasSuffix(".tmp") }, "no temporary file left behind")
    }

    do {
      // She turned the name off while the extension's fetch, asked with the name, was out: the answer lands without it.
      let (root, store) = try fixture("name-opt-out", configured: false)
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(showName: true, label: "Mia Rose"), owner: owner, installation: installation)
      let client = BabyCareSyncClient(store: store, transport: { request in
        let app = BabyCareStore(directory: root, tokens: FileTokens(root))
        try app.publish(snapshotJSON(showName: false), owner: owner, installation: installation)
        let asked = request.url?.query ?? ""
        return (snapshotJSON(showName: asked.contains("show_child_name=true"), label: "Mia Rose"),
                HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      })
      let written = await client.refreshSnapshot()
      try check(written, "the fetch is written")
      let saved = try store.state().snapshot!
      try check(saved.childLabel == "" && !saved.showChildName && store.state().session?.showChildName == false, "the opt-out wins")
      try check(saved.accessConfirmedAt == saved.asOf, "an accepted fetch confirms access")
      // A fetch whose session changed while it was out is refused.
      let swapped = BabyCareSyncClient(store: store, transport: { request in
        try BabyCareStore(directory: root, tokens: FileTokens(root)).configure(token: "hfbc_v1.bee.secret", apiBaseURL: "https://api.example.test",
                                                                               snapshot: snapshotJSON(), owner: "bee", installation: installation)
        return (snapshotJSON(), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
      })
      let swappedWritten = await swapped.refreshSnapshot()
      try check(!swappedWritten, "another session's answer isn't written")
    }

    do {
      // No tap is queued for a session that can't send it: after a 401, after a 403, or with a token that isn't its own.
      // Each is "Open Håfa Baby to reconnect.", saved for the widget to show, never a tap that silently goes nowhere.
      let (root, store) = try fixture("enqueue-refused")
      try store.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      do { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "no tap after a 403") }
      catch BabyCareError.reconnectRequired { count += 1 }
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try check(try store.pending().count == 1 && !store.state().requiresReconnect, "a renewed session queues again")
      try FileTokens(root).write("hfbc_v1.stranger.secret")
      try check(try store.currentSession() == nil, "a stranger token isn't this session's")
      do { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "no tap with a stranger token") }
      catch BabyCareError.reconnectRequired { count += 1 }
      let marked = try store.state()
      try check(marked.requiresReconnect && marked.lastError == "Open Håfa Baby to reconnect." && marked.snapshot != nil,
                "a stranger token is saved as needing the app, and the glance stays")
      try check(BabyCareError.reconnectRequired.localizedDescription == "Open Håfa Baby to reconnect.", "what an intent would show")
      try FileTokens(root).delete()
      try store.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      try FileTokens(root).delete()
      do { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "no tap without a token") }
      catch BabyCareError.reconnectRequired { count += 1 }
      try check(try store.state().requiresReconnect, "a missing token is saved as needing the app")
      try FileTokens(root).write("hfbc_v1.one.secret")
      try store.requireReconnect(revoked: true, token: "hfbc_v1.one.secret")
      do { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "no tap after a 401") }
      catch BabyCareError.reconnectRequired { count += 1 }
      try check(try store.pending().count == 1, "and the one queued before the 401 waits for the renewal")
      // Signed out is just "Open Håfa Baby", and writes nothing.
      try store.clearSession()
      do { try store.enqueue(kind: .log, recordId: nil, body: diaperBody()); try check(false, "no tap signed out") }
      catch BabyCareError.wrongBinding { count += 1 }
      try check(try store.state() == BabyCareState(), "nothing written while signed out")
    }

    do {
      // A stale sender's answer, for a tap of a session that's gone, never sets the new session's error.
      let (_, store) = try fixture("stale-error")
      let old = try store.enqueue(kind: .log, recordId: nil, body: diaperBody("old"))
      guard case .tap = try store.claimNext(claim: "old-sender", now: .now()) else { return try check(false, "claimed") }
      try store.configure(token: "hfbc_v1.bee.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: "bee", installation: installation)
      try store.release(old.id, claim: "old-sender", error: "Waiting to sync")
      try store.drop(old.id, error: "Something changed in Håfa Baby. Open it to check.")
      try store.drop("unknown", error: "Something changed in Håfa Baby. Open it to check.")
      try check(try store.state().lastError == nil, "B's error untouched by A's stale answers")
      // A tap of another identity still in the file (a writer that raced the switch) doesn't set it either.
      let (root2, store2) = try fixture("stale-error-file")
      let foreign = try store2.enqueue(kind: .log, recordId: nil, body: diaperBody("foreign"))
      let file = root2.appendingPathComponent(BabyCareShared.pendingFile)
      let text = try String(contentsOf: file, encoding: .utf8).replacingOccurrences(of: "\"owner\":\"leon\"", with: "\"owner\":\"someone-else\"")
      try text.write(to: file, atomically: true, encoding: .utf8)
      try store2.drop(foreign.id, error: "Something changed in Håfa Baby. Open it to check.")
      try check(try store2.state().lastError == nil && store2.pending().isEmpty, "another identity's drop doesn't set this session's error")
      // Its own tap's answer still lands.
      let mine = try store.enqueue(kind: .log, recordId: nil, body: diaperBody("mine"))
      guard case .tap = try store.claimNext(claim: "b-sender", now: .now()) else { return try check(false, "claimed B") }
      try store.release(mine.id, claim: "b-sender", error: "Waiting to sync")
      try check(try store.state().lastError == "Waiting to sync", "B's own tap sets it")
    }

    do {
      // In order, a refused first tap doesn't hold the next one back: 422 drops it, and the second goes.
      let (root, store) = try fixture("fifo-refused")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("refused"))
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("accepted"))
      let log = root.appendingPathComponent("order")
      let result = await BabyCareSyncClient(store: store, transport: { request in
        let id = (request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })?["id"] as? String ?? "-"
        let previous = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
        try (previous + id + "\n").write(to: log, atomically: true, encoding: .utf8)
        return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: id == "refused" ? 422 : 200, httpVersion: nil, headerFields: nil)!)
      }).flushPending()
      try check(result == BabyCareFlushResult(sent: 1, dropped: 1, reconnect: false, remaining: 0), "one dropped, one sent")
      try check(try String(contentsOf: log, encoding: .utf8) == "refused\naccepted\n", "in order")
    }

    do {
      // Access is fresh for a day after its confirmation, and anything missing or malformed fails closed.
      let (_, store) = try fixture("access")
      var snapshot = try store.state().snapshot!
      let base = BabyCareShared.instant("2026-12-06T03:12:00Z")!
      try check(!BabyCareShared.accessFresh(nil, at: base), "no snapshot")
      snapshot.accessConfirmedAt = nil
      try check(!BabyCareShared.accessFresh(snapshot, at: base), "no confirmation")
      for bad in ["", "yesterday", "2026-12-06", "2026-12-06T03:12:00.Z", "2026-13-06T03:12:00Z"] {
        snapshot.accessConfirmedAt = bad
        try check(!BabyCareShared.accessFresh(snapshot, at: base), "malformed \(bad)")
      }
      snapshot.accessConfirmedAt = "2026-12-06T03:12:00.123456+00:00"
      try check(BabyCareShared.accessFresh(snapshot, at: base.addingTimeInterval(BabyCareShared.accessLapse)), "a day later")
      try check(!BabyCareShared.accessFresh(snapshot, at: base.addingTimeInterval(BabyCareShared.accessLapse + 1)), "a day and a second later")
      try check(BabyCareShared.accessFresh(snapshot, at: base.addingTimeInterval(-60)), "a minute of clock skew")
      try check(!BabyCareShared.accessFresh(snapshot, at: base.addingTimeInterval(-86_400)), "a day in the future")
      try check(BabyCareShared.accessLapse == 86_400, "24 hours")
    }

    do {
      // signInAgain as Bee without a sign-out: Bee's flush sends none of Leon's taps (owner checked under the claim lock),
      // and evicting the foreign state takes Leon's session, token and taps, while Leon signing back in keeps them.
      let (root, store) = try fixture("sign-in-again")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("leon-1"))
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody("leon-2"))
      let bees = await BabyCareSyncClient(store: store, transport: fakeServer(root)).flushPending(owner: "bee")
      try check(bees.sent == 0 && serverLog(root).isEmpty, "Bee's flush sends nothing of Leon's")
      if case .idle = try store.claimNext(claim: "bee", now: .now(), owner: "bee") { count += 1 } else { try check(false, "Bee claims nothing") }
      try check(try store.evictForeign(owner: owner) == false && store.pending().count == 2 && store.state().session != nil && store.tokens.read() != nil,
                "Leon signing back in keeps everything")
      let kept = try store.evict(owner: owner)
      try check(!kept.evicted && kept.token == nil && kept.failure == nil, "nor does the app get Leon's token back to revoke")
      // #936: the token taken comes back, so the app revokes it with itself (Bee can't revoke Leon's by installation).
      let evicted = try store.evict(owner: "bee")
      try check(evicted.evicted && evicted.token == "hfbc_v1.one.secret", "Leon's state is foreign to Bee, and his token comes back")
      try check(try store.pending().isEmpty && store.state() == BabyCareState() && store.tokens.read() == nil, "session, snapshot, token and taps gone")
      try check(try store.evictForeign(owner: "bee") == false, "nothing left to evict")
      // The extension (no owner) still sends for whichever session is configured.
      let (root2, store2) = try fixture("extension-flush")
      try store2.enqueue(kind: .log, recordId: nil, body: diaperBody("ext"))
      let ext = await BabyCareSyncClient(store: store2, transport: fakeServer(root2)).flushPending()
      try check(ext.sent == 1, "the extension's own flush sends")
      // A queue of only another account's taps (Leon signed out of the session, taps left): evicted for Bee.
      let (_, store3) = try fixture("foreign-taps")
      try store3.enqueue(kind: .log, recordId: nil, body: diaperBody("orphan"))
      try store3.purge(spaceId: "space-a", keepGeneration: 2, owner: owner)
      try check(try store3.state().queueIdentity?.owner == owner, "Leon's queue identity kept")
      let orphaned = try store3.evict(owner: "bee")
      try check(orphaned.evicted && orphaned.token == nil && orphaned.failure == nil && (try store3.pending()).isEmpty,
                "a foreign queue identity goes too, with no token left to revoke")
    }

    do {
      // #954 review: evicting another account runs every step, as sign-out does, and hands back a token it deleted.
      final class StuckTokens: BabyCareTokenStore {
        var token: String? = "hfbc_v1.one.secret"
        func read() -> String? { token }
        func write(_ token: String) throws { self.token = token }
        func delete() throws { throw BabyCareError.keychainGroupUnavailable }
      }
      // The Keychain delete fails: Leon's snapshot and taps still go, the token isn't handed back (it's still here, and
      // the next adopt tries again), and the failure is reported.
      let (stuckRoot, _) = try fixture("evict-keychain-fails", configured: false)
      let stuckTokens = StuckTokens(), stuck = BabyCareStore(directory: stuckRoot, tokens: stuckTokens)
      try stuck.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      try stuck.enqueue(kind: .log, recordId: nil, body: diaperBody("leon-stuck"))
      let failed = try stuck.evict(owner: "bee")
      try check(failed.evicted && failed.token == nil && failed.failure != nil, "evicted, no token back, failure reported")
      try check(try stuck.state() == BabyCareState() && stuck.pending().isEmpty, "Leon's snapshot and taps gone anyway")
      do { _ = try stuck.evictForeign(owner: "bee"); try check(false, "evictForeign throws the failure") } catch { count += 1 }
      // The queue write fails after the token went: the token still comes back, so the app revokes it.
      final class FailingQueue: BabyCareFileProtector {
        var fail = false
        func protect(_ url: URL) throws {
          if fail && url.lastPathComponent.contains(BabyCareShared.pendingFile) { throw POSIXError(.ENOSPC) }
          try BabyCareStandardProtector().protect(url)
        }
      }
      let (queueRoot, _) = try fixture("evict-queue-fails", configured: false)
      let disk = FailingQueue(), queueStore = BabyCareStore(directory: queueRoot, tokens: FileTokens(queueRoot), protector: disk)
      try queueStore.configure(token: "hfbc_v1.one.secret", apiBaseURL: "https://api.example.test", snapshot: snapshotJSON(), owner: owner, installation: installation)
      try queueStore.enqueue(kind: .log, recordId: nil, body: diaperBody("leon-queued"))
      try queueStore.enqueue(kind: .log, recordId: nil, body: diaperBody("bee-queued"))
      // One of them is Bee's (a sign-in as Bee that queued a tap), so the queue is written without Leon's, not removed.
      let queueURL = queueRoot.appendingPathComponent(BabyCareShared.pendingFile)
      let queueText = try String(contentsOf: queueURL, encoding: .utf8)
      guard let mine = queueText.range(of: #""owner":"leon""#, options: .backwards) else { return try check(false, "queue owner") }
      try queueText.replacingCharacters(in: mine, with: #""owner":"bee""#).write(to: queueURL, atomically: true, encoding: .utf8)
      disk.fail = true
      let partial = try queueStore.evict(owner: "bee")
      try check(partial.evicted && partial.token == "hfbc_v1.one.secret" && partial.failure != nil, "the deleted token comes back with the failure")
      try check(queueStore.tokens.read() == nil && (try queueStore.state()) == BabyCareState(), "Leon's token and snapshot gone")
    }

    do {
      // Counting what sign-out would lose: a queue file that's there but unreadable throws, never "none". Sending still
      // treats it as empty, so one bad file can't stop every later tap.
      let (root, store) = try fixture("unreadable-queue")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      try "{not json".write(to: root.appendingPathComponent(BabyCareShared.pendingFile), atomically: true, encoding: .utf8)
      var undecodable = false
      do { _ = try store.pending(owner: owner) } catch { undecodable = true }
      try check(undecodable, "an undecodable queue throws")
      try check(try store.pending().isEmpty, "the sender reads it as empty")
      try FileManager.default.removeItem(at: root.appendingPathComponent(BabyCareShared.pendingFile))
      try check(try store.pending(owner: owner).isEmpty, "no file is none")
    }

    do {
      // The app's publish keeps a refusal's message until a new token clears it; status reads both under one lock.
      let (root, store) = try fixture("refusal-message")
      try store.requireReconnect(revoked: false, token: "hfbc_v1.one.secret")
      try store.publish(snapshotJSON(), owner: owner, installation: installation)
      try check(try store.state().requiresReconnect && store.state().lastError == "Open Håfa Baby to reconnect.", "the message stays")
      try check(try store.status().1 == true && store.status().0.requiresReconnect, "status: refused, token its own")
      try FileTokens(root).write("hfbc_v1.stranger.secret")
      try check(try store.status().1 == false, "status: a stranger token isn't its own")
    }

    do {
      // Sign-out clears the token, the snapshot and the queue, and a tap after it is refused rather than kept.
      let (root, store) = try fixture("sign-out")
      try store.enqueue(kind: .log, recordId: nil, body: diaperBody())
      // #936: the token it took comes back, so the app revokes that exact one; a second clear has none.
      try check(try store.clearSession() == "hfbc_v1.one.secret" && store.clearSession() == nil, "the cleared token comes back once")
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
