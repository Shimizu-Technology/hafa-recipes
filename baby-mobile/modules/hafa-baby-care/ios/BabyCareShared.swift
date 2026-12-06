import Foundation
import Security

// Compiled into the app module and copied into the HafaBabyCareWidget extension at prebuild, so both read the same names.
// Foundation and Security only: the store and queue tests compile this file on its own (plugins/__tests__).
enum BabyCareShared {
  static let appGroup = "group.com.shimizutechnology.hafababy"
  /// Everything the widgets and timers share lives under this folder of the App Group.
  static let directoryName = "care"
  static let placeholderKind = "HafaBabyCarePlaceholder"
  static let keychainGroupInfoKey = "BabyCareKeychainGroup"
  static let stateFile = "care-state-v1.json"
  static let pendingFile = "care-pending-v1.json"
  static let lockFile = "care.lock"
  static let keychainService = "com.shimizutechnology.hafababy.care"
  static let keychainAccount = "care-token"
  /// How long a sender holds a tap it has claimed. Longer than a request can take, so only a crashed sender's claim lapses.
  static let claimLease: TimeInterval = 60
  static let maxRunning = 3
  static let maxSegments = 10

  /// The narrow care Keychain group, with the team prefix already expanded from Info.plist.
  static func keychainGroup(in bundle: Bundle = .main) -> String? {
    guard let value = bundle.object(forInfoDictionaryKey: keychainGroupInfoKey) as? String,
      !value.isEmpty, !value.contains("$(") else { return nil }
    return value
  }
}

enum BabyCareError: Error, Equatable {
  case appGroupUnavailable
  case keychainGroupUnavailable
  case keychain(OSStatus)
  case invalidSnapshot
  case invalidBaseURL
  /// No token is configured, or the snapshot or tap is for another space, child or generation than the token's.
  case wrongBinding
}

/// A queued tap's request body, kept as the JSON it was written as.
enum BabyCareJSON: Codable, Hashable {
  case string(String), number(Double), bool(Bool), object([String: BabyCareJSON]), array([BabyCareJSON]), null

  init(from decoder: Decoder) throws {
    let value = try decoder.singleValueContainer()
    if value.decodeNil() { self = .null }
    else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
    else if let number = try? value.decode(Double.self) { self = .number(number) }
    else if let string = try? value.decode(String.self) { self = .string(string) }
    else if let array = try? value.decode([BabyCareJSON].self) { self = .array(array) }
    else { self = .object(try value.decode([String: BabyCareJSON].self)) }
  }

  func encode(to encoder: Encoder) throws {
    var value = encoder.singleValueContainer()
    switch self {
    case .string(let string): try value.encode(string)
    case .number(let number): try value.encode(number)
    case .bool(let bool): try value.encode(bool)
    case .object(let object): try value.encode(object)
    case .array(let array): try value.encode(array)
    case .null: try value.encodeNil()
    }
  }

  /// What the module hands to JavaScript.
  var foundation: Any {
    switch self {
    case .string(let string): return string
    case .number(let number): return number
    case .bool(let bool): return bool
    case .object(let object): return object.mapValues { $0.foundation }
    case .array(let array): return array.map { $0.foundation }
    case .null: return NSNull()
    }
  }
}

/// The one space, child and generation a care token is bound to (design 2b).
struct BabyCareBinding: Codable, Hashable {
  var spaceId: String
  var childId: String
  var generation: Int
}

// The snapshot (design 2c). Decoding keeps only these fields, so whatever else a caller sends (a note, a color, a name)
// never reaches the file the Lock Screen reads.
struct BabyCareLastFeed: Codable, Hashable {
  var recordId: String?
  var at: String
  var method: String?
  var side: String?
  var durationMinutes: Double?
}

struct BabyCareDiaper: Codable, Hashable {
  var at: String
  var type: String?
}

struct BabyCareToday: Codable, Hashable {
  var feeds: Int
  var total: Int
  var wet: Int
  var dirty: Int
  var diapers: [BabyCareDiaper]
}

struct BabyCareSegment: Codable, Hashable {
  var side: String
  var startedAt: String
  var endedAt: String?
}

struct BabyCareRunning: Codable, Hashable {
  var recordId: String
  var kind: String
  var startedAt: String
  var segments: [BabyCareSegment]?
  var currentSide: String?
  var mine: Bool
}

struct BabyCareSnapshot: Codable, Hashable {
  var asOf: String
  var signedIn: Bool
  var spaceId: String
  var childId: String
  var generation: Int
  var timeZone: String
  var todayStart: String
  var nextMidnight: String
  var lastFeed: BabyCareLastFeed?
  var nextSide: String?
  var today: BabyCareToday
  var running: [BabyCareRunning]
  var showChildName: Bool
  var childLabel: String

  var binding: BabyCareBinding { BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation) }

  /// Only what the design lets the Lock Screen show: diaper types and no other detail, up to 3 timers with their last
  /// 10 segments, and the baby's first name only when this phone's setting is on.
  func sanitized() -> BabyCareSnapshot {
    var copy = self
    copy.today.diapers = today.diapers.map { BabyCareDiaper(at: $0.at, type: ["wet", "dirty", "both"].contains($0.type ?? "") ? $0.type : nil) }
    copy.running = Array(running.prefix(BabyCareShared.maxRunning)).map { entry in
      var entry = entry
      entry.segments = entry.segments.map { Array($0.suffix(BabyCareShared.maxSegments)) }
      return entry
    }
    copy.childLabel = showChildName ? (childLabel.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? "") : ""
    return copy
  }
}

struct BabyCareSession: Codable, Hashable {
  var apiBaseUrl: String
  var binding: BabyCareBinding
  var showChildName: Bool
}

/// `care-state-v1.json`: the snapshot, and what the extension needs to fetch a fresh one.
struct BabyCareState: Codable, Hashable {
  var snapshot: BabyCareSnapshot?
  var session: BabyCareSession?
  var requiresReconnect = false
  var lastError: String?
}

/// One entry of `care-pending-v1.json`. The body carries the client ID the API is idempotent by, so sending it again
/// after a crash changes nothing on the server.
struct BabyCarePendingTap: Codable, Hashable, Identifiable {
  enum Kind: String, Codable {
    case log
    case feedAction = "feed_action"
    case sessionAction = "session_action"
  }

  var id: String
  var kind: Kind
  var recordId: String?
  var body: BabyCareJSON
  var createdAt: String
  var attempts: Int
  var lastError: String?
  var spaceId: String
  var childId: String
  var generation: Int
  /// Set while one sender has it in flight. A lapsed claim is a sender that crashed, and anyone may send it again.
  var claim: String?
  var claimedUntil: Double?

  var binding: BabyCareBinding { BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation) }

  var path: String {
    let records = "api/v1/baby/care/records"
    switch kind {
    case .log: return records
    case .feedAction: return "\(records)/\(recordId ?? "")/feed-action"
    case .sessionAction: return "\(records)/\(recordId ?? "")/session-action"
    }
  }
}

protocol BabyCareTokenStore: AnyObject {
  func read() -> String?
  func write(_ token: String) throws
  func delete() throws
}

/// The care token, in the narrow care group, readable after first unlock so Lock Screen intents can send (grill-10 Q1).
final class BabyCareKeychain: BabyCareTokenStore {
  static let shared = BabyCareKeychain()

  private func query() throws -> [CFString: Any] {
    // Without the expanded group the item would land in the app's own group, where the extension can't read it.
    guard let group = BabyCareShared.keychainGroup() else { throw BabyCareError.keychainGroupUnavailable }
    return [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: BabyCareShared.keychainService,
      kSecAttrAccount: BabyCareShared.keychainAccount,
      kSecAttrAccessGroup: group,
    ]
  }

  func write(_ token: String) throws {
    let base = try query()
    let attributes: [CFString: Any] = [
      kSecValueData: Data(token.utf8),
      kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    let updated = SecItemUpdate(base as CFDictionary, attributes as CFDictionary)
    if updated == errSecSuccess { return }
    if updated != errSecItemNotFound { throw BabyCareError.keychain(updated) }
    let added = SecItemAdd(base.merging(attributes) { $1 } as CFDictionary, nil)
    guard added == errSecSuccess else { throw BabyCareError.keychain(added) }
  }

  func read() -> String? {
    guard var request = try? query() else { return nil }
    request[kSecReturnData] = true
    request[kSecMatchLimit] = kSecMatchLimitOne
    var result: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func delete() throws {
    guard let request = try? query() else { return }
    let status = SecItemDelete(request as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw BabyCareError.keychain(status) }
  }
}

/// The App Group files, read and written by the app and the extension under one `flock`.
final class BabyCareStore: @unchecked Sendable {
  static let shared = BabyCareStore(directory: nil, tokens: BabyCareKeychain.shared)

  let tokens: BabyCareTokenStore
  private let fixedDirectory: URL?
  private let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.keyEncodingStrategy = .convertToSnakeCase
    encoder.outputFormatting = [.sortedKeys]
    return encoder
  }()
  private let decoder: JSONDecoder = {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return decoder
  }()

  /// `directory` is for tests. Nil is the App Group's `care/` folder.
  init(directory: URL?, tokens: BabyCareTokenStore) {
    fixedDirectory = directory
    self.tokens = tokens
  }

  private func directory() throws -> URL {
    let url: URL
    if let fixedDirectory { url = fixedDirectory }
    else {
      guard let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BabyCareShared.appGroup) else {
        throw BabyCareError.appGroupUnavailable
      }
      url = group.appendingPathComponent(BabyCareShared.directoryName, isDirectory: true)
    }
    if !FileManager.default.fileExists(atPath: url.path) {
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [
        .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
      ])
    }
    return url
  }

  private func withFileLock<T>(_ operation: () throws -> T) throws -> T {
    let descriptor = open(try directory().appendingPathComponent(BabyCareShared.lockFile).path, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else { throw POSIXError(.EIO) }
    defer { close(descriptor) }
    guard flock(descriptor, LOCK_EX) == 0 else { throw POSIXError(.EIO) }
    defer { flock(descriptor, LOCK_UN) }
    return try operation()
  }

  private func read<T: Decodable>(_ type: T.Type, _ name: String, empty: T) throws -> T {
    let url = try directory().appendingPathComponent(name)
    guard FileManager.default.fileExists(atPath: url.path) else { return empty }
    // A file this build can't read is treated as empty, never as a reason to stop every later tap.
    return (try? decoder.decode(type, from: Data(contentsOf: url))) ?? empty
  }

  private func write<T: Encodable>(_ value: T, _ name: String) throws {
    let url = try directory().appendingPathComponent(name)
    try encoder.encode(value).write(to: url, options: [.atomic])
    // Readable after first unlock so the Lock Screen can draw it (grill-10 Q1); it holds no notes, colors or names.
    try? FileManager.default.setAttributes([
      .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
      .posixPermissions: NSNumber(value: S_IRUSR | S_IWUSR),
    ], ofItemAtPath: url.path)
  }

  private func remove(_ name: String) throws {
    let url = try directory().appendingPathComponent(name)
    if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
  }

  private func readState() throws -> BabyCareState { try read(BabyCareState.self, BabyCareShared.stateFile, empty: BabyCareState()) }
  private func readPending() throws -> [BabyCarePendingTap] { try read([BabyCarePendingTap].self, BabyCareShared.pendingFile, empty: []) }
  private func writePending(_ pending: [BabyCarePendingTap]) throws {
    if pending.isEmpty { try remove(BabyCareShared.pendingFile) } else { try write(pending, BabyCareShared.pendingFile) }
  }

  func state() throws -> BabyCareState { try withFileLock { try readState() } }
  func pending() throws -> [BabyCarePendingTap] { try withFileLock { try readPending() } }

  func decodeSnapshot(_ data: Data) throws -> BabyCareSnapshot {
    guard let snapshot = try? decoder.decode(BabyCareSnapshot.self, from: data),
      !snapshot.spaceId.isEmpty, !snapshot.childId.isEmpty else { throw BabyCareError.invalidSnapshot }
    return snapshot.sanitized()
  }

  /// The app, after issuing or renewing the token: the token, where to send, and the first snapshot, together.
  func configure(token: String, apiBaseURL: String, snapshot data: Data) throws {
    guard let url = URL(string: apiBaseURL), let scheme = url.scheme?.lowercased(), let host = url.host, url.user == nil,
      scheme == "https" || (scheme == "http" && Self.isLocalDevelopmentHost(host)) else {
      throw BabyCareError.invalidBaseURL
    }
    let snapshot = try decodeSnapshot(data)
    try withFileLock {
      try tokens.write(token)
      try write(BabyCareState(snapshot: snapshot, session: BabyCareSession(apiBaseUrl: apiBaseURL, binding: snapshot.binding,
                                                                            showChildName: snapshot.showChildName)), BabyCareShared.stateFile)
    }
  }

  /// A development build's API on this Mac or its network. Anything else must be HTTPS.
  static func isLocalDevelopmentHost(_ host: String) -> Bool {
    let host = host.lowercased()
    if ["localhost", "127.0.0.1", "::1"].contains(host) || host.hasSuffix(".local") { return true }
    let parts = host.split(separator: ".").compactMap { Int($0) }
    guard parts.count == 4 else { return false }
    return parts[0] == 10 || (parts[0] == 192 && parts[1] == 168) || (parts[0] == 172 && (16...31).contains(parts[1]))
  }

  /// A snapshot from the app's sync or the extension's own fetch. One for another binding than the token's is refused.
  func publish(_ data: Data) throws {
    let snapshot = try decodeSnapshot(data)
    try withFileLock {
      var state = try readState()
      guard var session = state.session, session.binding == snapshot.binding, tokens.read() != nil else { throw BabyCareError.wrongBinding }
      session.showChildName = snapshot.showChildName
      state.session = session
      state.snapshot = snapshot
      state.lastError = nil
      try write(state, BabyCareShared.stateFile)
    }
  }

  /// Persist first (design 2d): an intent's tap is on disk before anything is sent.
  @discardableResult
  func enqueue(kind: BabyCarePendingTap.Kind, recordId: String?, body: BabyCareJSON, now: Date = Date()) throws -> BabyCarePendingTap {
    try withFileLock {
      guard let binding = try readState().session?.binding else { throw BabyCareError.wrongBinding }
      let tap = BabyCarePendingTap(id: UUID().uuidString.lowercased(), kind: kind, recordId: recordId, body: body,
                                   createdAt: ISO8601DateFormatter().string(from: now), attempts: 0, lastError: nil,
                                   spaceId: binding.spaceId, childId: binding.childId, generation: binding.generation,
                                   claim: nil, claimedUntil: nil)
      try writePending(try readPending() + [tap])
      return tap
    }
  }

  /// The oldest tap for the token's binding that nobody holds, now held by `claim` for one lease.
  func claimNext(claim: String, now: Date) throws -> (BabyCarePendingTap, BabyCareSession)? {
    try withFileLock {
      guard let session = try readState().session else { return nil }
      var pending = try readPending()
      guard let index = pending.firstIndex(where: {
        $0.binding == session.binding && ($0.claimedUntil ?? 0) <= now.timeIntervalSince1970
      }) else { return nil }
      pending[index].claim = claim
      pending[index].claimedUntil = now.addingTimeInterval(BabyCareShared.claimLease).timeIntervalSince1970
      try writePending(pending)
      return (pending[index], session)
    }
  }

  /// The API has it. Removed whoever holds it now: a resend after a lapsed claim carries the same client ID.
  func complete(_ id: String) throws {
    try withFileLock { try writePending(try readPending().filter { $0.id != id }) }
  }

  /// Not sent this time. It stays, unheld, for the next intent, timeline refresh or app foreground.
  func release(_ id: String, claim: String, error: String?) throws {
    try withFileLock {
      try writePending(try readPending().map { tap in
        guard tap.id == id, tap.claim == claim else { return tap }
        var tap = tap
        tap.claim = nil
        tap.claimedUntil = nil
        tap.attempts += 1
        tap.lastError = error
        return tap
      })
      if let error {
        var state = try readState()
        state.lastError = error
        try write(state, BabyCareShared.stateFile)
      }
    }
  }

  /// The API refused it for good (gone, conflicting or invalid). Sending it again would only be refused again.
  func drop(_ id: String, error: String) throws {
    try withFileLock {
      try writePending(try readPending().filter { $0.id != id })
      var state = try readState()
      state.lastError = error
      try write(state, BabyCareShared.stateFile)
    }
  }

  /// The token was refused. A revoked one (401) also takes the snapshot, so a left family stops showing without the app.
  /// Taps stay for the app's Sync & recovery list, and for its decision at sign-out.
  func requireReconnect(revoked: Bool, token: String) throws {
    try withFileLock {
      // A newer token configured while this request was out isn't the one that was refused.
      guard tokens.read() == token else { return }
      var state = try readState()
      state.requiresReconnect = true
      state.lastError = "Open Håfa Baby to reconnect."
      if revoked {
        try tokens.delete()
        state.snapshot = nil
      }
      try write(state, BabyCareShared.stateFile)
    }
  }

  /// A space this phone has lost, or a generation of it that's over (#908, #920): its taps, and the token and snapshot
  /// if they were for it. `keepGeneration` keeps that generation's taps. Returns how many taps were dropped.
  @discardableResult
  func purge(spaceId: String, keepGeneration: Int?) throws -> Int {
    try withFileLock {
      let pending = try readPending()
      let kept = pending.filter { $0.spaceId != spaceId || $0.generation == keepGeneration }
      try writePending(kept)
      let state = try readState()
      if let binding = state.session?.binding ?? state.snapshot?.binding, binding.spaceId == spaceId, binding.generation != keepGeneration {
        try tokens.delete()
        try remove(BabyCareShared.stateFile)
      }
      return pending.count - kept.count
    }
  }

  /// Taps the app chose to discard. Returns how many went.
  @discardableResult
  func discard(_ ids: [String]) throws -> Int {
    try withFileLock {
      let pending = try readPending(), kept = pending.filter { !ids.contains($0.id) }
      try writePending(kept)
      return pending.count - kept.count
    }
  }

  /// Sign-out: the token, the snapshot and every queued tap, in one critical section, after the app's unsent-entries decision.
  func clearSession() throws {
    try withFileLock {
      var firstError: Error?
      for step in [{ try self.tokens.delete() }, { try self.remove(BabyCareShared.stateFile) }, { try self.remove(BabyCareShared.pendingFile) }] {
        do { try step() } catch { if firstError == nil { firstError = error } }
      }
      if let firstError { throw firstError }
    }
  }
}

struct BabyCareFlushResult: Equatable {
  var sent = 0
  var dropped = 0
  var reconnect = false
  var remaining = 0
}

/// Sends queued taps and fetches snapshots with the care token. Persist, send, then remove only after a confirmed answer.
actor BabyCareSyncClient {
  typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)

  static let shared = BabyCareSyncClient(store: .shared, transport: BabyCareSyncClient.urlSession)

  private static let session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 15
    configuration.timeoutIntervalForResource = 20
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    return URLSession(configuration: configuration)
  }()
  static let urlSession: Transport = { request in try await session.data(for: request) }

  private let store: BabyCareStore
  private let transport: Transport
  private let now: @Sendable () -> Date
  #if HAFA_BABY_CARE_TESTS
  // A test exits the process here, as a sender killed between persisting and removing.
  var afterClaim: (@Sendable (BabyCarePendingTap) -> Void)?
  var afterSend: (@Sendable (BabyCarePendingTap) -> Void)?
  func setHooks(afterClaim: (@Sendable (BabyCarePendingTap) -> Void)?, afterSend: (@Sendable (BabyCarePendingTap) -> Void)?) {
    self.afterClaim = afterClaim
    self.afterSend = afterSend
  }
  #endif

  init(store: BabyCareStore, transport: @escaping Transport, now: @escaping @Sendable () -> Date = { Date() }) {
    self.store = store
    self.transport = transport
    self.now = now
  }

  private func request(_ base: String, _ path: String, method: String, token: String, body: Data? = nil,
                       query: [URLQueryItem] = []) -> URLRequest? {
    guard var url = URL(string: base) else { return nil }
    for component in path.split(separator: "/") { url.appendPathComponent(String(component)) }
    if !query.isEmpty {
      guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
      components.queryItems = query
      guard let withQuery = components.url else { return nil }
      url = withQuery
    }
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.httpBody = body
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
    return request
  }

  /// Every unheld tap for the token's binding, oldest first, until one can't be sent. Each has one sender at a time,
  /// across the app and the extension, because each send starts with a claim made under the file lock.
  func flushPending() async -> BabyCareFlushResult {
    var result = BabyCareFlushResult()
    let claim = UUID().uuidString
    let encoder = JSONEncoder()
    for _ in 0..<50 {
      guard let (tap, session) = (try? store.claimNext(claim: claim, now: now())) ?? nil else { break }
      #if HAFA_BABY_CARE_TESTS
      afterClaim?(tap)
      #endif
      guard let token = store.tokens.read(),
        let request = request(session.apiBaseUrl, tap.path, method: "POST", token: token, body: try? encoder.encode(tap.body)) else {
        try? store.release(tap.id, claim: claim, error: "Open Håfa Baby to reconnect.")
        result.reconnect = true
        break
      }
      let status: Int
      do {
        let (_, response) = try await transport(request)
        status = (response as? HTTPURLResponse)?.statusCode ?? 0
      } catch {
        try? store.release(tap.id, claim: claim, error: "Waiting to sync")
        break
      }
      #if HAFA_BABY_CARE_TESTS
      afterSend?(tap)
      #endif
      switch status {
      case 200..<300:
        try? store.complete(tap.id)
        result.sent += 1
      case 401, 403:
        try? store.release(tap.id, claim: claim, error: "Open Håfa Baby to reconnect.")
        try? store.requireReconnect(revoked: status == 401, token: token)
        result.reconnect = true
      case 400, 404, 409, 410, 422:
        // A feed that already finished, a record that's gone: nothing new is logged (design 2f).
        try? store.drop(tap.id, error: "Something changed in Håfa Baby. Open it to check.")
        result.dropped += 1
        continue
      default:
        try? store.release(tap.id, claim: claim, error: "Waiting to sync")
      }
      if !(200..<300).contains(status) { break }
    }
    result.remaining = (try? store.pending().count) ?? 0
    return result
  }

  /// The extension's own fetch, for its timeline. Taps go first, so the answer includes them.
  @discardableResult
  func refreshSnapshot() async -> Bool {
    _ = await flushPending()
    guard let session = (try? store.state())?.session, let token = store.tokens.read(),
      let request = request(session.apiBaseUrl, "api/v1/baby/care/snapshot", method: "GET", token: token,
                            query: [URLQueryItem(name: "show_child_name", value: session.showChildName ? "true" : "false")])
    else { return false }
    do {
      let (data, response) = try await transport(request)
      switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
      case 200..<300:
        try store.publish(data)
        return true
      case 401: try? store.requireReconnect(revoked: true, token: token)
      case 403: try? store.requireReconnect(revoked: false, token: token)
      default: break
      }
    } catch {}
    return false
  }
}
