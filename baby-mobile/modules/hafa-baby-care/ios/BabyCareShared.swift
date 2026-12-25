import CryptoKit
import Foundation
import Security

// Compiled into the app module and copied into the HafaBabyCareWidget extension at prebuild, so both read the same names.
// Foundation and Security only: the store and queue tests compile this file on its own (plugins/__tests__).
enum BabyCareShared {
  static let appGroup = "group.com.shimizutechnology.hafababy"
  /// Everything the widgets and timers share lives under this folder of the App Group.
  static let directoryName = "care"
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
  /// Access nobody has confirmed for this long shows nothing but "Open Håfa Baby".
  static let accessLapse: TimeInterval = 24 * 60 * 60
  /// How long the widget offers Undo after a diaper (#938), and how long a feed Start, Switch or Stop tapped on the widget
  /// or the Lock Screen is held on this phone before it's sent, so its Undo takes it back before anyone else sees it (M4).
  static let undoShown: TimeInterval = 10
  /// How long a sent feed tap is remembered, so the app's older rows don't undo it on the Lock Screen before its sync,
  /// and a sent Start blocks a second one. A limit, not a guarantee: past it, a snapshot that still hasn't caught up no
  /// longer stops a second widget Start (the app's sync, every 15 seconds while it's open, normally catches up first).
  static let feedSentKept: TimeInterval = 5 * 60
  /// How long after a diaper an undo can still reach the API (care_widget.UNDO_WINDOW).
  static let undoReach: TimeInterval = 15 * 60
  /// How long the widget says "Too late to undo" after the API refused an undo.
  static let tooLateShown: TimeInterval = 60
  static let feedUndoTooLate = "Too late to undo. Fix it in Håfa Baby."
  /// A second widget tap of the same diaper type this soon after one is a double tap, not another diaper.
  static let diaperRepeatWindow: TimeInterval = 5
  /// How far ahead of this phone's clock a confirmation may be (the API's clock, or a phone set slightly behind).
  static let accessClockSkew: TimeInterval = 5 * 60

  /// With milliseconds, so a hold ends when the card's Undo does, not up to a second before it.
  static func preciseInstant(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
  }

  /// Reads the JS app's "…000Z", the API's "…123456+00:00" and whole seconds alike. Nil for anything else.
  static func instant(_ text: String) -> Date? {
    let plain = ISO8601DateFormatter()
    if let date = plain.date(from: text) { return date }
    guard let dot = text.firstIndex(of: ".") else { return nil }
    let digits = text[text.index(after: dot)...].prefix { $0.isNumber }
    guard !digits.isEmpty, let whole = plain.date(from: String(text[..<dot]) + String(text[digits.endIndex...])) else { return nil }
    return whole.addingTimeInterval(Double("0." + digits) ?? 0)
  }

  /// Whether the snapshot's access was confirmed within the last day at `date`. Missing, malformed or far-future
  /// confirmations fail closed.
  static func accessFresh(_ snapshot: BabyCareSnapshot?, at date: Date) -> Bool {
    guard let text = snapshot?.accessConfirmedAt, let confirmed = instant(text) else { return false }
    let age = date.timeIntervalSince(confirmed)
    return age >= -accessClockSkew && age <= accessLapse
  }

  /// This boot of the phone. A claim made in another boot has lapsed, whatever the clocks say.
  static func bootSession() -> String {
    var size = 0
    if sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0) == 0, size > 1 {
      var buffer = [CChar](repeating: 0, count: size)
      if sysctlbyname("kern.bootsessionuuid", &buffer, &size, nil, 0) == 0 { return String(cString: buffer) }
    }
    var boot = timeval(), length = MemoryLayout<timeval>.size
    sysctlbyname("kern.boottime", &boot, &length, nil, 0)
    return "boot-\(boot.tv_sec)"
  }

  /// The care token's credential ID, the middle of `hfbc_v1.<credential id>.<secret>`. Nil for anything else, which is
  /// refused before it can reach the Keychain or the state file.
  static func credential(of token: String) -> String? {
    let parts = token.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, parts[0] == "hfbc_v1", !parts[1].isEmpty, !parts[2].isEmpty else { return nil }
    return String(parts[1])
  }

  /// A non-secret fingerprint of one exact token. The API keeps the credential ID when it rotates the secret, so this,
  /// not the ID, says which token a session, a tap or a fetched snapshot belongs to.
  static func version(of token: String) -> String {
    SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
  }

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
  /// A file's protection couldn't be set or checked, so it wasn't written.
  case unprotected
  /// Not a care token (`hfbc_v1.<credential id>.<secret>`).
  case invalidToken
  /// The session's token is missing, isn't its own, or was refused: nothing can be sent until the app renews it.
  case reconnectRequired
  /// #938: diapers and feeds are a born baby's. The widget refuses them before birth, as the API does.
  case notBorn
}

/// What an intent shows if one of these reaches the system.
extension BabyCareError: LocalizedError {
  var errorDescription: String? {
    switch self {
    case .reconnectRequired, .keychain, .keychainGroupUnavailable: return "Open Håfa Baby to reconnect."
    case .wrongBinding, .invalidSnapshot, .invalidBaseURL, .appGroupUnavailable, .invalidToken: return "Open Håfa Baby."
    case .notBorn: return "Diapers and feeds start once the baby is born."
    case .unprotected: return "Håfa Baby couldn't save this. Open Håfa Baby."
    }
  }
}

/// When, for the claim lease: the wall clock for "as of" and record times, and this boot's monotonic clock for leases, so
/// a wall clock set back or forward never makes a claim last for ever or lapse early.
struct BabyCareInstant: Sendable {
  var date: Date
  var boot: String
  /// Seconds since boot, counting sleep, the same in every process.
  var uptime: TimeInterval

  static func now() -> BabyCareInstant {
    BabyCareInstant(date: Date(), boot: BabyCareShared.bootSession(), uptime: Double(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1_000_000_000)
  }
}

/// Who a session is: the account, the phone's installation, and a session ID that's new whenever either changes or the
/// phone signs out. Taps and snapshots carry it, so one session's work never goes out under another's token.
struct BabyCareIdentity: Codable, Hashable {
  var owner: String
  var installation: String
  var session: String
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
  var paused: Bool? = nil
}

/// While expecting: the due date (YYYY-MM-DD), and the week, day and days to go on the profile's calendar when it was made.
struct BabyCarePregnancy: Codable, Hashable {
  var dueDate: String
  var week: Int
  var day: Int
  var daysToGo: Int
}

/// The contraction session still going: how many, and when the last began. Times and a count only.
struct BabyCareContractions: Codable, Hashable {
  var count: Int
  var lastAt: String
}

/// A diaper this phone logged from the widget moments ago, for its Undo. `undone` once she took it back, so a snapshot
/// fetched before the API heard the undo doesn't count it again.
struct BabyCareRecentLog: Codable, Hashable {
  var recordId: String
  var type: String
  var at: String
  var undone: Bool
  /// The session and baby it was logged for: another account's or another baby's never shows, counts or undoes here.
  var identity: BabyCareIdentity
  var binding: BabyCareBinding
  /// When the API refused its undo (too late, or changed in the app). It counts again, and the widget says so briefly.
  var refusedAt: String?

  /// The same diaper as one in a snapshot: its type, at the same second.
  func matches(_ diaper: BabyCareDiaper) -> Bool {
    guard diaper.type == type, let mine = BabyCareShared.instant(at), let theirs = BabyCareShared.instant(diaper.at) else { return false }
    return abs(mine.timeIntervalSince(theirs)) < 1
  }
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
  /// When the app last had this phone's access confirmed by the API (a bootstrap that succeeded), or the extension by a
  /// fetch the token was accepted for. The widgets stop showing anything a day after it.
  var accessConfirmedAt: String?
  /// #938: "born", "expecting", "needs_birth" or "unknown". Only "born" shows care and logs. Nil (a snapshot from before
  /// stages) shows only "Open Håfa Baby" until the app publishes one that says.
  var stage: String?
  var pregnancy: BabyCarePregnancy?
  var contractions: BabyCareContractions?

  var isBorn: Bool { stage == "born" }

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
  var identity: BabyCareIdentity
  /// The credential ID of the token this session was configured with, and that exact token's fingerprint. Another token
  /// in the Keychain, even a newer secret for the same ID, is never used for its taps.
  var credential: String
  var tokenVersion: String
  var showChildName: Bool
}

/// `care-state-v1.json`: the snapshot, and what the extension needs to fetch a fresh one.
// The app's combined view of the two outboxes. No names or access timestamps.
struct BabyAppFeed: Codable, Hashable {
  var binding: BabyCareBinding
  var recordId: String
  var included: Set<String>
  var latest: String? = nil
  var pending: Bool = false
  var side: String?
  var paused: Bool
}

struct BabyCareState: Codable, Hashable {
  var snapshot: BabyCareSnapshot?
  var session: BabyCareSession?
  /// Feeds whose card here the API can end by push (BabyLiveActivityPush), until this phone ends it or the app stops listing it.
  var pushedCards: Set<String>?
  var requiresReconnect = false
  var lastError: String?
  /// The account and installation whose taps are queued, kept when a lost space takes the session but taps for another
  /// held space stay, so configuring that space again finds them. Sign-out and another account retire it.
  var queueIdentity: BabyCareIdentity?
  /// The last few diapers logged from the widget, for "Wet logged · Undo" and to keep an undone one uncounted.
  var recentLogs: [BabyCareRecentLog]?
  /// Feed taps from here the API took in the last `feedSentKept` (5 minutes, M4): IDs and the action only.
  var sentFeedTaps: [BabyCareSentFeedTap]?
  /// True while `snapshot` is the API's own answer to a fetch with the token, not the app's publish of its rows. Only the
  /// API's own answer says a Start it took from here has stopped just by leaving it out (#954): the app's rows can be
  /// older than its "as of" when its record fetch failed after its bootstrap worked.
  var snapshotFetched: Bool?
  // Starts in the app outbox must reach the server before this queue posts their taps.
  var localFeedIds: Set<String>?
  var appFeeds: [BabyAppFeed]?
  var unobserved: [BabyCareSentFeedTap]?
  /// Canceled uploads stay identifiable until URLSession delivers their final result, even after relaunch.
  var undoneFeedUploads: [BabyCarePendingTap]?
  var feedUndoRefusal: BabyCareFeedUndoRefusal?

  // A later action in the app replaces Switch Undo, just as a later Lock Screen tap does.
  // The switch itself stays queued and still counts towards the time on each side.
  func supersededSwitch(_ pending: BabyCarePendingTap) -> Bool {
    guard let tap = pending.feedAction, tap.action == "switch",
      let app = appFeeds?.first(where: { $0.binding == pending.binding && $0.recordId == tap.recordId }),
      let latest = app.latest else { return false }
    return app.included.contains(tap.actionId) && latest != tap.actionId
  }
}

struct BabyCareFeedUndoRefusal: Codable, Hashable {
  var tapId: String
  var at: Date

  func visible(at date: Date) -> Bool {
    let age = date.timeIntervalSince(at)
    return age >= 0 && age < BabyCareShared.tooLateShown
  }
}

/// A feed Start, Switch or Stop from here the API has: until the app's rows have it too, the Lock Screen keeps it.
struct BabyCareSentFeedTap: Codable, Hashable {
  var recordId: String
  var actionId: String
  var action: String
  var sentAt: String
  var identity: BabyCareIdentity
  /// The baby it was for, so a purge takes only that family's and a Start is checked against that baby's.
  var binding: BabyCareBinding
  var actionAt: String? = nil
  var side: String? = nil
}

/// One entry of `care-pending-v1.json`. The body carries the client ID the API is idempotent by, so sending it again
/// after a crash changes nothing on the server.
struct BabyCarePendingTap: Codable, Hashable, Identifiable {
  enum Kind: String, Codable {
    case log
    case feedAction = "feed_action"
    case sessionAction = "session_action"
    /// The widget's Undo of a diaper the API already has.
    case undo
  }

  var id: String
  var kind: Kind
  var recordId: String?
  var body: BabyCareJSON
  var createdAt: String
  var attempts: Int
  /// Local only. Avoid starting the same failed send on the snapshot's immediate redraw.
  var lastFailedAt: Date? = nil
  var lastError: String?
  var spaceId: String
  var childId: String
  var generation: Int
  var identity: BabyCareIdentity
  /// Set while one sender has it in flight. A lapsed claim is a sender that crashed, and anyone may send it again.
  var claim: String?
  var claimBoot: String?
  var claimUptime: Double?
  /// A system upload reserved this tap. It excludes other senders but remains cancellable during the Undo hold.
  var backgroundScheduled: Bool? = nil
  var uploadTaskId: Int? = nil
  /// A feed tap from the widget or the Lock Screen isn't sent before this, so its Undo can still take it back (M4).
  var holdUntil: String? = nil
  /// The same end on the phone's own clock, which setting the time doesn't move: the boot it was made in, and the uptime
  /// it ends at (#954). Nil from a build before it.
  var holdBoot: String? = nil
  var holdUptime: Double? = nil
  /// A Switch or Stop's: the side the Live Activity showed when it was tapped, so an Undo can put the card back without
  /// trusting a snapshot that may be older than an earlier Switch (#954). Kept true when an earlier tap is undone (it
  /// takes the undone tap's). Nil without a card, or from a build before it.
  var sideBefore: String? = nil

  var binding: BabyCareBinding { BabyCareBinding(spaceId: spaceId, childId: childId, generation: generation) }

  /// Still held for Undo at `date`, by the wall clock, which the widget's timeline is drawn on. A hold further off than
  /// `undoShown` (the clock was set back) has lapsed, so a tap is never stuck behind a wrong clock.
  func heldForUndo(at date: Date) -> Bool {
    guard let until = holdUntil.flatMap(BabyCareShared.instant) else { return false }
    let left = until.timeIntervalSince(date)
    return left > 0 && left <= BabyCareShared.undoShown
  }

  /// Seconds the hold has left at `now`, nil once it's over: by uptime in the boot the hold was made in, so it lasts
  /// exactly `undoShown` whatever the clock is set to meanwhile. Another boot, or a tap from before, goes by the wall
  /// clock. Everything that waits on a hold (sending, Undo, the Live Activity's settle, the widget's reload) asks this.
  func holdRemaining(at now: BabyCareInstant) -> TimeInterval? {
    let left: TimeInterval
    if holdUntil != nil, let holdBoot, let holdUptime, holdBoot == now.boot { left = holdUptime - now.uptime }
    else if let until = holdUntil.flatMap(BabyCareShared.instant) { left = until.timeIntervalSince(now.date) }
    else { return nil }
    return left > 0 && left <= BabyCareShared.undoShown ? left : nil
  }

  /// Still held at `now`, for sending and for Undo (`holdRemaining`).
  func heldForUndo(at now: BabyCareInstant) -> Bool { holdRemaining(at: now) != nil }

  /// Give an Undo received at the end of the visible window time to cancel the scheduled upload.
  func backgroundStart(at now: BabyCareInstant) -> Date? {
    holdRemaining(at: now).map { now.date.addingTimeInterval($0 + 0.5) }
  }

  static func canCancelUpload(state: URLSessionTask.State, bytesSent: Int64, earliestBeginDate: Date?, now: Date = Date()) -> Bool {
    guard state == .running, bytesSent == 0, let earliestBeginDate else { return false }
    return earliestBeginDate.timeIntervalSince(now) > 0.25
  }

  /// A queued log's client ID, the record ID the API saves it under. Nil for any other tap.
  var clientId: String? {
    guard kind == .log, case .object(let body) = body, case .string(let id)? = body["id"] else { return nil }
    return id
  }

  /// A queued feed start (M4): the record it creates, its side, when, and its start action's ID. Nil for any other tap.
  var feedStart: (recordId: String, side: String, at: String, actionId: String)? {
    guard kind == .log, case .object(let body) = body, body["kind"] == .string("feeding"), case .string(let id)? = body["id"],
      case .string(let at)? = body["occurred_at"], case .object(let data)? = body["data"], case .string(let side)? = data["side"],
      case .array(let actions)? = data["actions"], case .object(let start)? = actions.first, case .string(let actionId)? = start["id"] else { return nil }
    return (id, side, at, actionId)
  }

  /// A queued Switch or Stop on a feed: its record, "switch" or "finish", the side a switch goes to, when, and its ID.
  var feedAction: (recordId: String, action: String, side: String?, at: String, actionId: String)? {
    guard kind == .feedAction, let recordId, case .object(let body) = body, case .string(let action)? = body["action"],
      case .string(let at)? = body["at"], case .string(let actionId)? = body["action_id"] else { return nil }
    if case .string(let side)? = body["side"] { return (recordId, action, side, at, actionId) }
    return (recordId, action, nil, at, actionId)
  }

  /// Any feed tap, as the Lock Screen plan reads it (BabyTimerPlan.held).
  var feedTap: BabyTimerTap? {
    if let start = feedStart { return BabyTimerTap(recordId: start.recordId, actionId: start.actionId, action: "start", queued: true) }
    if let action = feedAction { return BabyTimerTap(recordId: action.recordId, actionId: action.actionId, action: action.action, queued: true) }
    return nil
  }

  /// A queued diaper log's time and type. Nil for any other tap.
  var diaper: BabyCareDiaper? {
    guard kind == .log, case .object(let body) = body, body["kind"] == .string("diaper"), case .string(let at)? = body["occurred_at"],
      case .object(let data)? = body["data"], case .string(let type)? = data["type"] else { return nil }
    return BabyCareDiaper(at: at, type: type)
  }

  /// Held by a sender still inside its lease: the same boot, and less than a lease of uptime since the claim. A claim
  /// newer than `now` (another sender took it while this one waited) is held too.
  func held(at now: BabyCareInstant) -> Bool {
    guard claim != nil, let claimBoot, let claimUptime, claimBoot == now.boot else { return false }
    return now.uptime - claimUptime < BabyCareShared.claimLease
  }

  var path: String {
    let records = "api/v1/baby/care/records"
    switch kind {
    case .log: return records
    case .feedAction: return "\(records)/\(recordId ?? "")/feed-action"
    case .sessionAction: return "\(records)/\(recordId ?? "")/session-action"
    case .undo: return "\(records)/\(recordId ?? "")/undo"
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

/// Sets and checks a care file's protection. Tests swap in one that fails, to show a failure writes nothing.
protocol BabyCareFileProtector {
  func protect(_ url: URL) throws
}

/// 0600, and readable after first unlock so the Lock Screen can draw it (grill-10 Q1). Both are checked, not assumed.
struct BabyCareStandardProtector: BabyCareFileProtector {
  func protect(_ url: URL) throws {
    try FileManager.default.setAttributes([
      .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
      .posixPermissions: NSNumber(value: S_IRUSR | S_IWUSR),
    ], ofItemAtPath: url.path)
    let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
    guard (attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600 else { throw BabyCareError.unprotected }
    #if os(iOS) && !targetEnvironment(simulator)
    // The simulator and macOS don't keep data protection classes, so only a phone can check this one.
    guard attributes[.protectionKey] as? FileProtectionType == .completeUntilFirstUserAuthentication else { throw BabyCareError.unprotected }
    #endif
  }
}

/// The App Group files, read and written by the app and the extension under one `flock`.
final class BabyCareStore: @unchecked Sendable {
  static let shared = BabyCareStore(directory: nil, tokens: BabyCareKeychain.shared)
  private static let sharedDirectory = FileManager.default
    .containerURL(forSecurityApplicationGroupIdentifier: BabyCareShared.appGroup)?
    .appendingPathComponent(BabyCareShared.directoryName, isDirectory: true)

  let tokens: BabyCareTokenStore
  private let fixedDirectory: URL?
  private let protector: BabyCareFileProtector
  private let protection: BabyLockProtection
  /// When a hold for Undo starts, on the phone's own clock (`BabyCarePendingTap.holdUptime`).
  private let clock: @Sendable () -> BabyCareInstant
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

  /// Tests can supply a directory, protector, clock and activity provider. Nil uses the App Group's `care/` folder.
  init(directory: URL?, tokens: BabyCareTokenStore, protector: BabyCareFileProtector = BabyCareStandardProtector(),
       clock: @escaping @Sendable () -> BabyCareInstant = { .now() },
       protection: BabyLockProtection = .shared) {
    fixedDirectory = directory
    self.tokens = tokens
    self.protector = protector
    self.clock = clock
    self.protection = protection
  }

  private func directory() throws -> URL {
    let url: URL
    if let fixedDirectory { url = fixedDirectory }
    else {
      guard let shared = Self.sharedDirectory else { throw BabyCareError.appGroupUnavailable }
      url = shared
    }
    if !FileManager.default.fileExists(atPath: url.path) {
      try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [
        .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
      ])
    }
    return url
  }

  /// Set once this store has protected `care.lock`. Written only while holding the lock.
  private var lockProtected = false

  /// The lock file is opened by every read and write, Lock Screen intents included, so it needs the same protection as
  /// the data (readable after first unlock). A raw `open(O_CREAT)` takes the app's default, Complete, which a locked
  /// phone refuses about 10 seconds after locking. So the first lock taken by each store protects it in place (no new
  /// inode, so other processes' locks still hold), which also moves one made by an older build. A failure is tried
  /// again next time rather than failing the tap. The simulator doesn't keep protection classes, so only a phone shows it.
  private func withFileLock<T>(credential: Bool = false, wait: Bool = true, _ operation: () throws -> T) throws -> T {
    let url = try directory().appendingPathComponent(BabyCareShared.lockFile)
    return try BabyAppGroupLock.withLock(url, protection: protection, credential: credential, wait: wait) {
      if !lockProtected { lockProtected = (try? protector.protect(url)) != nil }
      return try operation()
    }
  }

  private func read<T: Decodable>(_ type: T.Type, _ name: String, empty: T) throws -> T {
    let url = try directory().appendingPathComponent(name)
    guard FileManager.default.fileExists(atPath: url.path) else { return empty }
    // A file this build can't read is treated as empty, never as a reason to stop every later tap.
    return (try? decoder.decode(type, from: Data(contentsOf: url))) ?? empty
  }

  /// An empty 0600 file, protected and checked, then filled, then renamed over the old one. Nothing is ever readable
  /// unprotected, and a protection that can't be set leaves the old file as it was.
  private func write<T: Encodable>(_ value: T, _ name: String) throws {
    try writeProtected(encoder.encode(value), name)
  }

  private func writeProtected(_ data: Data, _ name: String) throws {
    let folder = try directory(), url = folder.appendingPathComponent(name)
    let temporary = folder.appendingPathComponent(".\(name).\(UUID().uuidString).tmp")
    let descriptor = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else { throw POSIXError(.EIO) }
    close(descriptor)
    do {
      try protector.protect(temporary)
      let handle = try FileHandle(forWritingTo: temporary)
      defer { try? handle.close() }
      try handle.write(contentsOf: data)
      try handle.synchronize()
      guard rename(temporary.path, url.path) == 0 else { throw POSIXError(.EIO) }
    } catch {
      try? FileManager.default.removeItem(at: temporary)
      throw error
    }
  }

  private func remove(_ name: String) throws {
    let url = try directory().appendingPathComponent(name)
    if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
  }

  private func readState() throws -> BabyCareState { try read(BabyCareState.self, BabyCareShared.stateFile, empty: BabyCareState()) }
  private func readStrictly<T: Decodable>(_ type: T.Type, _ name: String, empty: T) throws -> T {
    let url = try directory().appendingPathComponent(name)
    let data: Data
    do { data = try Data(contentsOf: url) }
    catch let error as CocoaError where error.code == .fileReadNoSuchFile { return empty }
    return try decoder.decode(type, from: data)
  }

  private func readStateStrictly() throws -> BabyCareState {
    try readStrictly(BabyCareState.self, BabyCareShared.stateFile, empty: BabyCareState())
  }
  private func readPending() throws -> [BabyCarePendingTap] { try read([BabyCarePendingTap].self, BabyCareShared.pendingFile, empty: []) }
  /// Sign-out and the app's feed projection must distinguish an unreadable queue from an empty one.
  private func readPendingStrictly() throws -> [BabyCarePendingTap] {
    try readStrictly([BabyCarePendingTap].self, BabyCareShared.pendingFile, empty: [])
  }
  private func writePending(_ pending: [BabyCarePendingTap]) throws {
    if pending.isEmpty { try remove(BabyCareShared.pendingFile) } else { try write(pending, BabyCareShared.pendingFile) }
  }

  /// Only claims still authorized by the current session can keep a background upload alive.
  private func readActiveUploads() throws -> [BabyCarePendingTap] {
    let state = try readStateStrictly(), pending = try readPendingStrictly()
    guard let session = state.session, !state.requiresReconnect else { return [] }
    return pending.filter { $0.backgroundScheduled == true && $0.claim != nil && $0.identity == session.identity && $0.binding == session.binding }
  }

  func activeUploads() throws -> [BabyCarePendingTap] {
    try withFileLock { try readActiveUploads() }
  }

  private static func uploadBodyName(_ claim: String) -> String { "care-feed-\(claim).json" }

  func writeUploadBody(_ body: Data, tap id: String, claim: String) throws -> URL {
    try withFileLock {
      guard UUID(uuidString: claim) != nil,
        try readActiveUploads().contains(where: { $0.id == id && $0.claim == claim }) else { throw BabyCareError.wrongBinding }
      let name = Self.uploadBodyName(claim)
      try writeProtected(body, name)
      return try directory().appendingPathComponent(name)
    }
  }

  private func removeUploadBodies(keeping claims: [BabyCarePendingTap]) throws {
    let names = Set(claims.compactMap(\.claim).map(Self.uploadBodyName))
    let folder = try directory()
    // Builds before this one wrote to the App Group root.
    let folders = fixedDirectory == nil ? [folder, folder.deletingLastPathComponent()] : [folder]
    var firstError: Error?
    for folder in folders {
      do {
        let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        for file in files where file.lastPathComponent.hasPrefix("care-feed-") &&
          file.pathExtension == "json" && !names.contains(file.lastPathComponent) {
          do { try FileManager.default.removeItem(at: file) } catch { if firstError == nil { firstError = error } }
        }
      } catch { if firstError == nil { firstError = error } }
    }
    if let firstError { throw firstError }
  }

  func sweepUploadBodies() throws {
    try withFileLock { try removeUploadBodies(keeping: (try? readActiveUploads()) ?? []) }
  }
  /// The state file is atomically replaced. Read its session before asking securityd, then
  /// recheck the identity and token version under the lock before using the result. A rotation,
  /// eviction or sign-out that won the race cannot turn a stale read into a reconnect or a send.
  private func withSessionToken<T>(credential: Bool = false, strict: Bool = false, _ operation: (BabyCareState, String?) throws -> T) throws -> T {
    while true {
      let before = try strict ? readStateStrictly() : readState()
      let observed = before.session
      let token = observed == nil ? nil : tokens.read()
      let version = token.map(BabyCareShared.version)
      // The outer optional distinguishes a lost race from an operation that legitimately returns nil.
      let result: T? = try withFileLock(credential: credential) {
        let state = try strict ? readStateStrictly() : readState()
        guard state.session?.identity == observed?.identity, state.session?.tokenVersion == observed?.tokenVersion,
          state.requiresReconnect == before.requiresReconnect,
          (state.snapshot == nil) == (before.snapshot == nil) else { return nil }
        return .some(try operation(state, version == state.session?.tokenVersion ? token : nil))
      }
      if let result { return result }
    }
  }

  @discardableResult
  func localStarts(_ ids: Set<String>, owner: String, projections: [BabyAppFeed] = [], observed: Set<String> = []) throws -> Bool {
    try withFileLock {
      var state = try readState()
      guard let session = state.session, session.identity.owner == owner else { return false }
      let before = state
      let feeds = projections.filter { $0.binding == session.binding }
      state.appFeeds = feeds.isEmpty ? nil : feeds
      // Undo can land between the app reading feedChanges and returning its combined view.
      let included = Set(feeds.flatMap(\.included)).subtracting(observed)
      if !included.isEmpty {
        var pending = try readPendingStrictly()
        let waiting = pending.compactMap { $0.feedAction?.actionId }
        let accepted = (state.unobserved ?? []).map(\.actionId)
        guard included.isSubset(of: Set(waiting + accepted)) else { throw BabyCareError.invalidSnapshot }
        // Retire the offer on the queued Switch itself. Undoing the app's later Pause
        // or Done must restore the running card, never the previous Undo window.
        var changed = false
        for i in pending.indices where pending[i].identity == session.identity && pending[i].holdUntil != nil && state.supersededSwitch(pending[i]) {
          pending[i].holdUntil = nil
          pending[i].holdBoot = nil
          pending[i].holdUptime = nil
          changed = true
        }
        if changed { try writePending(pending) }
      }
      state.localFeedIds = ids.isEmpty ? nil : ids
      state.unobserved?.removeAll { observed.contains($0.actionId) }
      if before != state { try write(state, BabyCareShared.stateFile) }
      return before.appFeeds != state.appFeeds
    }
  }

  func state() throws -> BabyCareState { try withFileLock { try readState() } }

  func updatePushedCards(_ change: (inout Set<String>) -> Void) throws {
    try withFileLock {
      var state = try readState(), cards = state.pushedCards ?? []
      change(&cards)
      guard cards != state.pushedCards ?? [] else { return }
      state.pushedCards = cards.isEmpty ? nil : cards
      try write(state, BabyCareShared.stateFile)
    }
  }

  /// The widget must draw a snapshot and its local actions from the same instant.
  func timelineInput() throws -> (state: BabyCareState, pending: [BabyCarePendingTap]) {
    try withFileLock { (try readState(), try readPending()) }
  }
  /// The state and whether its own token is here, for the app's session check.
  func status() throws -> (BabyCareState, Bool) {
    try withSessionToken(strict: true) { ($0, $1 != nil) }
  }

  /// Sign-in as someone else without a sign-out (`signInAgain`): any session, queue or tap that isn't `owner`'s goes, so
  /// the new account can never send, see or keep using them. `owner`'s own state is untouched. True if anything went.
  @discardableResult
  func evictForeign(owner: String) throws -> Bool {
    let result = try evict(owner: owner)
    if let failure = result.failure { throw failure }
    return result.evicted
  }

  /// `evictForeign`, with the token it took off the phone, so the app can revoke that exact token with itself (#936).
  /// Each step runs whatever the others do, as sign-out's does: a Keychain delete that fails still takes the snapshot and
  /// taps, and a queue write that fails still hands back the token already deleted. `evicted` says another account's
  /// data was here (the widgets and cards go), `token` is set only once it's off the phone, and `failure` is the first
  /// step that failed, so the next adopt tries again.
  func evict(owner: String) throws -> (evicted: Bool, token: String?, failure: Error?) {
    while true {
      let observed = try readState()
      let ownerHint = (observed.session?.identity ?? observed.queueIdentity)?.owner
      // Only probe the Keychain outside the lock on the ordinary unconfigured pass.
      let orphan = ownerHint == nil && (observed.snapshot != nil || tokens.read() != nil)
      let foreign = ownerHint.map { $0 != owner } ?? orphan
      let result: (Bool, String?, Error?)? = try withFileLock(credential: foreign) {
        let state = try readState()
        guard state.session?.identity == observed.session?.identity, state.session?.tokenVersion == observed.session?.tokenVersion,
          state.queueIdentity == observed.queueIdentity, (state.snapshot == nil) == (observed.snapshot == nil) else { return nil }
        var evicted = false, token: String?, failure: Error?
        func step(_ work: () throws -> Void) {
          do { try work() } catch { if failure == nil { failure = error } }
        }
        if foreign {
          evicted = true
          // A real eviction reads and deletes the exact current credential as one transaction.
          let held = tokens.read()
          step {
            try tokens.delete()
            token = held
          }
          step { try remove(BabyCareShared.stateFile) }
        }
        step {
          let pending = try readPending(), mine = pending.filter { $0.identity.owner == owner }
          guard mine.count != pending.count else { return }
          evicted = true
          try writePending(mine)
        }
        step { try removeUploadBodies(keeping: ((try? readActiveUploads()) ?? []).filter { $0.identity.owner == owner }) }
        return (evicted, token, failure)
      }
      if let result { return result }
    }
  }

  func currentSession() throws -> (BabyCareSession, String)? {
    try withSessionToken { state, token in
      guard let session = state.session, let token else { return nil }
      return (session, token)
    }
  }
  func pending(strict: Bool = false) throws -> [BabyCarePendingTap] {
    try withFileLock { try strict ? readPendingStrictly() : readPending() }
  }

  func decodeSnapshot(_ data: Data) throws -> BabyCareSnapshot {
    guard let snapshot = try? decoder.decode(BabyCareSnapshot.self, from: data),
      !snapshot.spaceId.isEmpty, !snapshot.childId.isEmpty else { throw BabyCareError.invalidSnapshot }
    return snapshot.sanitized()
  }

  /// The app, after issuing or renewing the token: the token, where to send, and the first snapshot, together. A renewal
  /// for the same account and installation keeps the session, so its queued taps still go. Any other change starts a new
  /// session, and the old one's taps and snapshot are gone before the new token is written.
  func configure(token: String, apiBaseURL: String, snapshot data: Data, owner: String, installation: String) throws {
    guard let url = URL(string: apiBaseURL), Self.allowedBaseURL(url) else { throw BabyCareError.invalidBaseURL }
    guard !owner.isEmpty, !installation.isEmpty else { throw BabyCareError.wrongBinding }
    guard let credential = BabyCareShared.credential(of: token) else { throw BabyCareError.invalidToken }
    let snapshot = try decodeSnapshot(data)
    let tokenVersion = BabyCareShared.version(of: token)
    try withFileLock(credential: true) {
      let current = try readState()
      let held = current.session?.identity ?? current.queueIdentity
      let identity = held.flatMap { $0.owner == owner && $0.installation == installation ? $0 : nil }
        ?? BabyCareIdentity(owner: owner, installation: installation, session: UUID().uuidString.lowercased())
      if held != identity {
        try writePending(try readPending().filter { $0.identity == identity })
        try remove(BabyCareShared.stateFile)
      }
      try tokens.write(token)
      // A renewal for the same baby keeps which cards the API can end by push, so the app's old rows can't bring one back.
      let pushedCards = held == identity && current.session?.binding == snapshot.binding ? current.pushedCards : nil
      // A renewal keeps the widget's recent diapers for this baby, so an Undo, or one already undone, survives it.
      let recentLogs = held == identity ? current.recentLogs?.filter { $0.identity == identity && $0.binding == snapshot.binding } : nil
      // And the feed taps the API took, so a renewal doesn't let the app's older rows undo them on the Lock Screen.
      let sentFeedTaps = held == identity ? current.sentFeedTaps?.filter { $0.identity == identity && $0.binding == snapshot.binding } : nil
      let sameBinding = held == identity && current.session?.binding == snapshot.binding
      try write(BabyCareState(snapshot: snapshot, session: BabyCareSession(apiBaseUrl: apiBaseURL, binding: snapshot.binding, identity: identity,
                                                                            credential: credential, tokenVersion: tokenVersion,
                                                                            showChildName: snapshot.showChildName),
                              pushedCards: pushedCards,
                              recentLogs: recentLogs, sentFeedTaps: sentFeedTaps,
                              localFeedIds: sameBinding ? current.localFeedIds : nil,
                              appFeeds: sameBinding ? current.appFeeds : nil,
                              unobserved: held == identity ? current.unobserved?.filter { $0.binding == snapshot.binding } : nil,
                              undoneFeedUploads: sameBinding ? current.undoneFeedUploads : nil,
                              feedUndoRefusal: sameBinding ? current.feedUndoRefusal : nil), BabyCareShared.stateFile)
    }
  }

  #if DEBUG
  static let developmentBuild = true
  #else
  static let developmentBuild = false
  #endif

  /// HTTPS. Plain HTTP only from a development build, and only to this Mac or a machine on its local network. The same
  /// rule as the dictation module's (`DictationUploader.allowed`).
  static func allowedBaseURL(_ url: URL, development: Bool = developmentBuild) -> Bool {
    guard let scheme = url.scheme?.lowercased(), let host = url.host, url.user == nil, url.password == nil else { return false }
    return scheme == "https" || (development && scheme == "http" && isLocalDevelopmentHost(host))
  }

  /// Whether the app must issue a new token: the API refused this one, or an older build stored a base nothing is sent to
  /// now. Configuring again for the same account and installation keeps the queued taps.
  static func needsReconnect(_ state: BabyCareState, development: Bool = developmentBuild) -> Bool {
    if state.requiresReconnect { return true }
    guard let base = state.session?.apiBaseUrl else { return false }
    return !(URL(string: base).map { allowedBaseURL($0, development: development) } ?? false)
  }

  /// localhost, `name.local`, or a private IPv4 address written as exactly four numbers from 0 to 255, none with a leading zero.
  static func isLocalDevelopmentHost(_ host: String) -> Bool {
    let host = host.lowercased()
    if ["localhost", "127.0.0.1", "::1"].contains(host) { return true }
    if host.hasSuffix(".local") {
      let name = host.dropLast(".local".count)
      return !name.isEmpty && !name.hasPrefix(".") && !name.hasSuffix(".") && !name.contains("..")
    }
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.count == 4 else { return false }
    var octets: [Int] = []
    for label in labels {
      // "010" is refused: some resolvers read a leading zero as octal, so it may not be the machine it looks like.
      guard (1...3).contains(label.count), label.allSatisfy({ ("0"..."9").contains($0) }), label == "0" || !label.hasPrefix("0"),
            let value = UInt8(label) else { return false }
      octets.append(Int(value))
    }
    return octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) || (octets[0] == 172 && (16...31).contains(octets[1]))
  }

  /// The app's snapshot after a sync that confirmed access. Refused unless it's for this session's account, installation
  /// and binding. The app owns the name setting, so this is where it changes.
  /// Both snapshot writers recheck the exact credential under the assertion because a failed retirement can leave the
  /// state file unchanged after deleting it.
  func publish(_ data: Data, owner: String, installation: String) throws {
    let snapshot = try decodeSnapshot(data)
    try withSessionToken(credential: true) { loaded, token in
      guard token != nil, let held = loaded.session, held.identity.owner == owner, held.identity.installation == installation,
        held.binding == snapshot.binding, tokens.read() == token else { throw BabyCareError.wrongBinding }
      var state = loaded, session = held
      session.showChildName = snapshot.showChildName
      state.session = session
      state.snapshot = snapshot
      state.snapshotFetched = nil
      // A refusal's message stays until a new token clears the refusal.
      if !state.requiresReconnect { state.lastError = nil }
      try write(state, BabyCareShared.stateFile)
    }
  }

  /// The extension's own fetch. Refused if the session or its token changed while the request was out. It can't turn
  /// the name on: an answer asked for with the name, landing after she turned it off, is written without it.
  @discardableResult
  func publishFetched(_ data: Data, identity: BabyCareIdentity, tokenVersion: String) throws -> BabyCareSnapshot {
    var snapshot = try decodeSnapshot(data)
    return try withSessionToken(credential: true) { loaded, token in
      guard token != nil, let session = loaded.session, session.identity == identity, session.tokenVersion == tokenVersion,
        session.binding == snapshot.binding, tokens.read() == token else { throw BabyCareError.wrongBinding }
      var state = loaded
      snapshot.showChildName = snapshot.showChildName && session.showChildName
      snapshot = snapshot.sanitized()
      // The API accepted the token for this answer, which confirms access as of now.
      snapshot.accessConfirmedAt = snapshot.asOf
      // An API from before stages says nothing about one: the stage the app last published stays.
      if snapshot.stage == nil, let held = state.snapshot, held.binding == snapshot.binding {
        snapshot.stage = held.stage
        snapshot.pregnancy = held.pregnancy
        snapshot.contractions = held.contractions
      }
      state.snapshot = snapshot
      state.snapshotFetched = true
      // Once the API has the native taps, its newer snapshot can also reflect
      // another phone's Stop. Keep only work still waiting on this phone.
      let waiting = Set(try readPendingStrictly().compactMap { $0.feedAction?.actionId })
      state.appFeeds?.removeAll { !$0.pending && $0.included.isDisjoint(with: waiting) }
      // A refused token (a 403 on a tap) still reads; only the app's new token clears the refusal, so the refused tap
      // isn't sent again on every refresh.
      if !state.requiresReconnect { state.lastError = nil }
      try write(state, BabyCareShared.stateFile)
      return snapshot
    }
  }

  /// Only a session whose own token is here and hasn't been refused can queue: a tap after a 401 or 403 would only wait
  /// for ever. Signed out (no session) is `wrongBinding`. A session without a usable token is marked as needing the app,
  /// so the widget says "Open Håfa Baby to reconnect." rather than looking as if the tap went in. The caller holds the lock.
  private func sendableSession(_ loaded: BabyCareState, token: String?) throws -> BabyCareSession {
    var state = loaded
    guard let session = state.session else { throw BabyCareError.wrongBinding }
    if token != nil && !state.requiresReconnect { return session }
    if !state.requiresReconnect || state.lastError == nil {
      state.requiresReconnect = true
      state.lastError = BabyCareError.reconnectRequired.errorDescription
      try write(state, BabyCareShared.stateFile)
    }
    throw BabyCareError.reconnectRequired
  }

  /// Persist first (design 2d): an intent's tap is on disk before anything is sent.
  @discardableResult
  func enqueue(kind: BabyCarePendingTap.Kind, recordId: String?, body: BabyCareJSON, now: Date = Date()) throws -> BabyCarePendingTap {
    try withSessionToken { state, token in
      let session = try sendableSession(state, token: token)
      return try append(kind: kind, recordId: recordId, body: body, now: now, session: session)
    }
  }

  /// The API's diaper body for a widget tap: a client ID, now, and the type.
  static func diaperBody(type: String, id: String = UUID().uuidString.lowercased(), at: Date) -> BabyCareJSON {
    .object([
      "id": .string(id),
      "kind": .string("diaper"),
      "occurred_at": .string(ISO8601DateFormatter().string(from: at)),
      "data": .object(["type": .string(type)]),
    ])
  }

  /// Start from the widget or the Lock Screen: a running breastfeed on the side she tapped (else the one to offer next), queued as the API's
  /// `FeedStart` and held for Undo. Nil, and nothing queued, when a feed is already running for this baby (on the
  /// snapshot, or started here and not stopped), which also makes a double-tapped Start one feed. Only for a born baby,
  /// as the API (#938). Returns the tap, the new record and its side.
  @discardableResult
  func enqueueFeedStart(expected: BabyCareBinding? = nil, side requested: String? = nil, now: Date = Date()) throws -> (tap: BabyCarePendingTap, recordId: String, side: String)? {
    try withSessionToken { state, token in
      let session = try sendableSession(state, token: token)
      // The widget names the baby it drew. If the app has moved the widget to another baby since, nothing is started for
      // that other baby from a button she pressed for this one.
      if let expected, expected != session.binding { throw BabyCareError.wrongBinding }
      guard let snapshot = state.snapshot, snapshot.binding == session.binding, snapshot.isBorn else { throw BabyCareError.notBorn }
      let mine = try readPending().filter { $0.identity == session.identity && $0.binding == session.binding }
      // A Stop still queued here, or one the API took moments ago: that feed has stopped, whatever an older snapshot says.
      let sent = Self.sent(state, session, now: now), finished = Set(sent.filter { $0.action == "finish" }.map(\.recordId))
      let stopped = Set(mine.compactMap(\.feedAction).filter { $0.action == "finish" }.map(\.recordId)).union(finished)
      if state.appFeeds?.contains(where: { $0.binding == session.binding && $0.side != nil && !stopped.contains($0.recordId) }) == true { return nil }
      if mine.contains(where: { $0.feedStart.map { !stopped.contains($0.recordId) } == true }) { return nil }
      if snapshot.running.contains(where: { $0.kind == "feeding" && !stopped.contains($0.recordId) }) { return nil }
      // A Start that went in the last 5 minutes, and that no snapshot since has shown stopped: that feed is still
      // running, even if the snapshot on disk is from before it reached the API. A Stop sent for it ends it.
      if Self.acceptedStarts(sent, snapshot: snapshot, fetched: state.snapshotFetched == true).contains(where: { !stopped.contains($0) }) { return nil }
      // The side she tapped wins; anything else (an older widget's Start feed) is the side to offer next.
      let side = requested == "left" || requested == "right" ? requested! : snapshot.nextSide ?? "left"
      let recordId = UUID().uuidString.lowercased()
      let tap = try append(kind: .log, recordId: nil, body: BabyTimerRequests.feedStart(recordId: recordId, side: side, at: now), now: now,
                           session: session, hold: true)
      return (tap, recordId, side)
    }
  }

  /// Switch or Stop on a running feed, as the API's `FeedTapInput`, held for Undo. Nil for a double tap: the same action
  /// on the same feed queued within `BabyTimerRequests.repeatWindow`, or anything after its Stop is already queued.
  /// Only for a born baby (#938). `sideBefore` is the side the feed's card shows as she taps (`BabyCarePendingTap`).
  @discardableResult
  func enqueueFeedAction(recordId: String, action: String, side: String? = nil, sideBefore: String? = nil, expected: BabyCareBinding? = nil,
                         now: Date = Date()) throws -> BabyCarePendingTap? {
    try withSessionToken { state, token in
      let session = try sendableSession(state, token: token)
      // A Lock Screen tap names the baby its activity is for. The token can only act for its own baby: another baby's
      // feed would be refused with a 404 and dropped, while the card showed it stopped.
      if let expected, expected != session.binding { throw BabyCareError.wrongBinding }
      guard let snapshot = state.snapshot, snapshot.binding == session.binding, snapshot.isBorn else { throw BabyCareError.notBorn }
      let queued = try readPending().filter { $0.identity == session.identity && $0.binding == session.binding }
        .compactMap(\.feedAction).filter { $0.recordId == recordId }
      if queued.contains(where: { $0.action == "finish" }) { return nil }
      // Already stopped from here, and the API has it: a Switch or a second Stop would only be refused.
      if Self.sent(state, session, now: now).contains(where: { $0.recordId == recordId && $0.action == "finish" }) { return nil }
      // ActivityKit may still show the old side after the repeat window. The queue
      // already holds the requested change, even across processes.
      let app = state.appFeeds?.first { $0.binding == session.binding && $0.recordId == recordId }
      let accepted = Self.displayTaps(state, session, now: now).filter { $0.recordId == recordId }
      let newer = queued.filter { app?.included.contains($0.actionId) != true }
      let latestSide = newer.last { $0.action == "switch" }?.side ?? accepted.last { $0.action == "switch" }?.side ?? app?.side
      if action == "switch", let side, latestSide == side { return nil }
      // A pause and resume name the desired state. A fast pause, resume, pause
      // is intentional, even when all three arrive within the repeat window.
      let transition = action == "pause" || action == "resume"
      if let app, app.side == nil { return nil }
      let lastTransition = newer.last { $0.action == "pause" || $0.action == "resume" }?.action
        ?? accepted.last { $0.action == "pause" || $0.action == "resume" }?.action
        ?? app.map { $0.paused ? "pause" : "resume" }
      if transition && lastTransition == action { return nil }
      // No Switch on a paused feed, the other parent's pause on the snapshot included (as `runningFeed` layers it).
      let pausedNow = lastTransition.map { $0 == "pause" } ?? (snapshot.running.first { $0.recordId == recordId }?.paused == true)
      if action == "switch" && pausedNow { return nil }
      let repeated = !transition && newer.contains { tap in
        tap.action == action && BabyCareShared.instant(tap.at).map { abs($0.timeIntervalSince(now)) < BabyTimerRequests.repeatWindow } == true
      }
      if repeated { return nil }
      return try append(kind: .feedAction, recordId: recordId, body: BabyTimerRequests.feedAction(action, side: side, at: now), now: now,
                        session: session, hold: !transition, sideBefore: sideBefore)
    }
  }

  /// Take a feed Start, Switch or Stop out of the queue while its Undo is still safe. Undoing a Start also takes the
  /// actions queued after it. A scheduled upload must still be inside the wall-clock hold used by URLSession.
  /// Returns what was taken out, the tap first.
  func undoFeedTap(id: String, now clock: @autoclosure () -> BabyCareInstant = .now(),
                   cancelUpload: (BabyCarePendingTap) -> Bool = { _ in false }) throws -> [BabyCarePendingTap]? {
    try withFileLock {
      var state = try readState()
      guard let session = state.session else { return nil }
      let pending = try readPendingStrictly()
      let now = clock()
      func tooLate() throws -> [BabyCarePendingTap]? {
        state.feedUndoRefusal = BabyCareFeedUndoRefusal(tapId: id, at: now.date)
        try write(state, BabyCareShared.stateFile)
        return nil
      }
      guard let tap = pending.first(where: { $0.id == id && $0.identity == session.identity && $0.binding == session.binding }),
        tap.feedTap != nil, tap.heldForUndo(at: now) else { return try tooLate() }
      let record = tap.feedStart?.recordId
      let taken = pending.filter { $0.id == id ||
        (record != nil && $0.identity == tap.identity && $0.binding == tap.binding && $0.feedAction?.recordId == record) }
      if taken.contains(where: { ($0.claim != nil && $0.backgroundScheduled != true) || $0.attempts > 0 }) { return try tooLate() }
      let before = state
      if let scheduled = taken.first(where: { $0.backgroundScheduled == true }) {
        guard scheduled.heldForUndo(at: now.date), cancelUpload(scheduled) else { return try tooLate() }
        state.undoneFeedUploads = (state.undoneFeedUploads ?? []) + [scheduled]
      }
      var kept = pending.filter { candidate in !taken.contains { $0.id == candidate.id } }
      // The feed's next Switch or Stop now follows what came before this one: the side before it is this tap's (#954).
      if let action = tap.feedAction, let position = pending.firstIndex(where: { $0.id == id }),
        let next = pending[(position + 1)...].first(where: { $0.identity == tap.identity && $0.feedAction?.recordId == action.recordId }),
        let index = kept.firstIndex(where: { $0.id == next.id }) {
        kept[index].sideBefore = tap.sideBefore
      }
      // Restore the side used by the widget and tap guard under the same lock as Undo.
      // Write this first: if the queue write fails, replay still applies the queued switch.
      if let action = tap.feedAction, action.action == "switch", var feeds = state.appFeeds,
        let index = feeds.firstIndex(where: { $0.binding == tap.binding && $0.recordId == action.recordId && $0.included.contains(action.actionId) }) {
        feeds[index].included.remove(action.actionId)
        feeds[index].latest = nil
        feeds[index].side = tap.sideBefore ?? (action.side == "left" ? "right" : "left")
        state.appFeeds = feeds
      }
      if state != before { try write(state, BabyCareShared.stateFile) }
      try writePending(kept)
      return taken
    }
  }

  /// Starts from here the API took in the last `feedSentKept` (5 minutes) that nothing has shown stopped: still running.
  /// Stopped takes a positive sign (#954): a Stop for it sent from here, the snapshot naming it as the last feed, or the
  /// API's own snapshot (`fetched`), newer than the send, not listing it. The app's publish leaving it out isn't one: its
  /// rows can be older than its "as of". After 5 minutes a sent Start no longer counts here, whatever the snapshot says.
  static func acceptedStarts(_ sent: [BabyCareSentFeedTap], snapshot: BabyCareSnapshot, fetched: Bool) -> [String] {
    let finished = Set(sent.filter { $0.action == "finish" }.map(\.recordId)), asOf = BabyCareShared.instant(snapshot.asOf) ?? .distantPast
    return sent.filter { tap in
      guard tap.action == "start", !finished.contains(tap.recordId) else { return false }
      if snapshot.running.contains(where: { $0.recordId == tap.recordId }) { return true }
      if snapshot.lastFeed?.recordId == tap.recordId { return false }
      return !fetched || BabyCareShared.instant(tap.sentAt).map { asOf <= $0 } ?? true
    }.map(\.recordId)
  }

  /// The session's feed taps the API took within `feedSentKept`, for its baby. The caller holds the lock, or has read
  /// the state under it.
  static func sent(_ state: BabyCareState, _ session: BabyCareSession, now: Date) -> [BabyCareSentFeedTap] {
    (state.sentFeedTaps ?? []).filter { tap in
      tap.identity == session.identity && tap.binding == session.binding
        && BabyCareShared.instant(tap.sentAt).map { now.timeIntervalSince($0) < BabyCareShared.feedSentKept } == true
    }
  }

  /// Both the widget and the tap guard must see actions accepted after their base view.
  /// A fetched snapshot can supersede an old receipt, but cannot contain an unsent app edit.
  static func displayTaps(_ state: BabyCareState, _ session: BabyCareSession, now: Date) -> [BabyCareSentFeedTap] {
    let asOf = state.snapshot.flatMap { BabyCareShared.instant($0.asOf) } ?? .distantPast
    let unread = (state.unobserved ?? []).filter { $0.identity == session.identity && $0.binding == session.binding }
    let ids = Set(unread.map(\.actionId))
    let recent = sent(state, session, now: now).filter { !ids.contains($0.actionId) }
    return (recent + unread).filter { tap in
      if tap.action == "start" || tap.action == "finish" { return true }
      let app = state.appFeeds?.first { $0.binding == session.binding && $0.recordId == tap.recordId }
      if let app { return !app.included.contains(tap.actionId) && ids.contains(tap.actionId) }
      return (BabyCareShared.instant(tap.sentAt) ?? .distantPast) >= asOf
    }
  }

  /// The running feed as this phone knows it now: the app's own view of it, the snapshot's, one started here and not yet
  /// sent, or one the API took from here before the snapshot caught up (`sent`), with any Pause, Resume or Switch sent or
  /// queued here applied, and none once its Stop is queued or sent. So a Start, Switch or Stop shows at once, offline too,
  /// and a Start that went keeps showing Stop. The widget draws this (`BabyCareTimeline.content`), and a Switch with no
  /// Live Activity on this phone goes from it (`runningFeed(now:)`).
  static func runningFeed(snapshot: BabyCareSnapshot, pending: [BabyCarePendingTap], sent: [BabyCareSentFeedTap] = [],
                          fetched: Bool = false, appFeeds: [BabyAppFeed] = []) -> (recordId: String, side: String?, paused: Bool)? {
    let projections = appFeeds.filter { $0.binding == snapshot.binding }
    let actions = pending.compactMap(\.feedAction)
    let stopped = Set(projections.filter { $0.side == nil }.map(\.recordId) + actions.filter { $0.action == "finish" }.map(\.recordId) + sent.filter { $0.action == "finish" }.map(\.recordId))
    let known = snapshot.running.first { $0.kind == "feeding" && !stopped.contains($0.recordId) }.map { ($0.recordId, $0.currentSide) }
    let started = pending.compactMap(\.feedStart).last { !stopped.contains($0.recordId) }.map { ($0.recordId, Optional($0.side)) }
    let accepted = acceptedStarts(sent, snapshot: snapshot, fetched: fetched).last { !stopped.contains($0) }.map { ($0, String?.none) }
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

  /// `runningFeed` for this session's baby, from the files as they are now: what the medium widget drew its Switch from.
  /// Nil signed out, or with a snapshot for another baby.
  func runningFeed(now: Date = Date()) throws -> (recordId: String, side: String?, paused: Bool)? {
    try withFileLock {
      let state = try readState()
      guard let session = state.session, let snapshot = state.snapshot, snapshot.binding == session.binding else { return nil }
      let mine = try readPending().filter { $0.identity == session.identity && $0.binding == session.binding }
      return Self.runningFeed(snapshot: snapshot, pending: mine, sent: Self.displayTaps(state, session, now: now),
                              fetched: state.snapshotFetched == true, appFeeds: state.appFeeds ?? [])
    }
  }

  /// Running changes the app might not have read yet. Queued and sent are read under
  /// one lock so a POST completing during foregrounding cannot hide its tap.
  func feedChanges(owner: String, now: Date = Date(), wait: Bool = true) throws -> [[String: Any]] {
    try withFileLock(wait: wait) {
      let state = try readStateStrictly()
      guard let session = state.session, session.identity.owner == owner, state.snapshot != nil else { return [] }
      let binding = session.binding
      var rows = [[String: Any]]()
      func add(_ record: String, _ id: String, _ action: String, _ at: String?, _ side: String?) {
        guard let at, ["switch", "pause", "resume"].contains(action) else { return }
        var row: [String: Any] = ["record_id": record, "id": id, "action": action, "at": at,
          "space_id": binding.spaceId, "child_id": binding.childId, "generation": binding.generation]
        if let side { row["side"] = side }
        rows.append(row)
      }
      for tap in state.unobserved ?? [] where tap.identity == session.identity && tap.binding == binding {
        add(tap.recordId, tap.actionId, tap.action, tap.actionAt, tap.side)
      }
      for tap in try readPendingStrictly() where tap.identity == session.identity && tap.binding == binding {
        if let f = tap.feedAction { add(f.recordId, f.actionId, f.action, f.at, f.side) }
      }
      return rows
    }
  }

  /// This session's feed taps: queued, and sent within `feedSentKept`, for BabyTimerPlan.held.
  func feedTaps(now: Date = Date()) throws -> [BabyTimerTap] {
    try withFileLock {
      let state = try readState()
      guard let session = state.session else { return [] }
      let instant = BabyCareInstant.now()
      let queued = try readPending().filter { $0.identity == session.identity }.compactMap { pending -> BabyTimerTap? in
        guard var tap = pending.feedTap else { return nil }
        tap.undoHeld = pending.heldForUndo(at: instant)
        return tap
      }
      let sent = (state.sentFeedTaps ?? []).filter { tap in
        tap.identity == session.identity && BabyCareShared.instant(tap.sentAt).map { now.timeIntervalSince($0) < BabyCareShared.feedSentKept } == true
      }.map { BabyTimerTap(recordId: $0.recordId, actionId: $0.actionId, action: $0.action, queued: false) }
      return queued + sent
    }
  }

  /// A Wet, Dirty or Both tap. Within `diaperRepeatWindow` of a diaper of the same type, queued or already on the widget,
  /// it's a double tap: nothing is queued, nil comes back, and the widget keeps showing the first. Checked under the lock,
  /// so two taps racing in two processes still log one.
  @discardableResult
  func enqueueDiaper(type: String, now: Date = Date()) throws -> BabyCarePendingTap? {
    try withSessionToken { loaded, token in
      let session = try sendableSession(loaded, token: token)
      var state = loaded
      // #938: never for a baby not born yet (or a snapshot that doesn't say), whatever an old timeline still draws.
      guard let snapshot = state.snapshot, snapshot.binding == session.binding, snapshot.isBorn else { throw BabyCareError.notBorn }
      // One she took back doesn't make the next tap of its type a double tap.
      let undone = Self.logs(state, session).filter(\.undone)
      let pending = try readPending()
      let queued = pending.filter { tap in
        tap.identity == session.identity && tap.binding == session.binding && !undone.contains { $0.recordId == tap.clientId }
      }.compactMap(\.diaper)
      let shown = snapshot.today.diapers.filter { diaper in !undone.contains { $0.matches(diaper) } }
      let repeated = (queued + shown).contains { diaper in
        diaper.type == type && BabyCareShared.instant(diaper.at).map { abs($0.timeIntervalSince(now)) < BabyCareShared.diaperRepeatWindow } == true
      }
      if repeated { return nil }
      let recordId = UUID().uuidString.lowercased()
      let tap = try append(kind: .log, recordId: nil, body: Self.diaperBody(type: type, id: recordId, at: now), now: now, session: session)
      let log = BabyCareRecentLog(recordId: recordId, type: type, at: tap.diaper!.at, undone: false, identity: session.identity, binding: session.binding)
      state.recentLogs = Self.recent((state.recentLogs ?? []) + [log], pending: pending, now: now)
      try write(state, BabyCareShared.stateFile)
      return tap
    }
  }

  /// Recent logs kept as long as an undo can still reach the API, five at most, and an undone one while its undo still
  /// waits to be sent, so it stays uncounted until the API has it.
  private static func recent(_ logs: [BabyCareRecentLog], pending: [BabyCarePendingTap], now: Date) -> [BabyCareRecentLog] {
    let waiting = logs.filter { log in log.undone && pending.contains { $0.kind == .undo && $0.recordId == log.recordId } }
    let young = logs.filter { log in
      !waiting.contains(log) && BabyCareShared.instant(log.at).map { now.timeIntervalSince($0) < BabyCareShared.undoReach } == true
    }
    return waiting + Array(young.suffix(5))
  }

  /// The session's recent logs for its own baby.
  static func logs(_ state: BabyCareState, _ session: BabyCareSession?) -> [BabyCareRecentLog] {
    guard let session else { return [] }
    return (state.recentLogs ?? []).filter { $0.identity == session.identity && $0.binding == session.binding }
  }

  enum Undo: Equatable {
    /// Still on this phone: taken out of the queue, nothing sent.
    case removed
    /// The API has it (or may): an undo is queued after it, in order.
    case queued
    /// Not one of the widget's recent logs, already undone, refused, or too old (`undoReach`) to take back.
    case nothing
  }

  /// The widget's Undo for a diaper it logged moments ago. Under the lock: a tap no sender ever claimed is just removed.
  /// One in flight, already sent, ever tried (its answer may have been lost after the API saved it) or claimed by a
  /// sender that crashed gets an undo queued behind it (FIFO, so it never overtakes the log): the log replays by its ID,
  /// then the undo deletes it. The count drops at
  /// once either way (BabyCareTimeline leaves undone logs out).
  func undoDiaper(recordId: String, now: Date = Date()) throws -> Undo {
    try withSessionToken { loaded, token in
      // A refused or missing token can't send the undo, any more than a tap: the widget says to reconnect.
      let session = try sendableSession(loaded, token: token)
      var state = loaded
      guard var logs = state.recentLogs,
        let index = logs.firstIndex(where: { $0.recordId == recordId && $0.identity == session.identity && $0.binding == session.binding }),
        !logs[index].undone, logs[index].refusedAt == nil,
        BabyCareShared.instant(logs[index].at).map({ now.timeIntervalSince($0) < BabyCareShared.undoReach }) == true else { return .nothing }
      var pending = try readPending()
      var result = Undo.queued
      if let queued = pending.firstIndex(where: { $0.identity == session.identity && $0.clientId == recordId }),
        pending[queued].attempts == 0, pending[queued].claim == nil {
        pending.remove(at: queued)
        try writePending(pending)
        result = .removed
      } else {
        _ = try append(kind: .undo, recordId: recordId, body: .object([:]), now: now, session: session)
      }
      // Marked undone: the widget leaves it out of the count from now on, whichever snapshot still lists it.
      logs[index].undone = true
      state.recentLogs = logs
      try write(state, BabyCareShared.stateFile)
      return result
    }
  }

  /// Persist first (design 2d). The caller holds the lock and has checked the session with `sendableSession`. `hold`
  /// keeps it from every sender for `undoShown`.
  private func append(kind: BabyCarePendingTap.Kind, recordId: String?, body: BabyCareJSON, now: Date, session: BabyCareSession,
                      hold: Bool = false, sideBefore: String? = nil) throws -> BabyCarePendingTap {
    let binding = session.binding, iso = ISO8601DateFormatter(), held = hold ? clock() : nil
    let tap = BabyCarePendingTap(id: UUID().uuidString.lowercased(), kind: kind, recordId: recordId, body: body,
                                 createdAt: iso.string(from: now), attempts: 0, lastError: nil,
                                 spaceId: binding.spaceId, childId: binding.childId, generation: binding.generation,
                                 identity: session.identity, claim: nil, claimBoot: nil, claimUptime: nil,
                                 holdUntil: hold ? BabyCareShared.preciseInstant(now.addingTimeInterval(BabyCareShared.undoShown)) : nil,
                                 holdBoot: held?.boot, holdUptime: held.map { $0.uptime + BabyCareShared.undoShown }, sideBefore: sideBefore)
    try writePending(try readPending() + [tap])
    return tap
  }

  enum Claim {
    /// Held by `claim` for one lease, with the session it's for and the token to send it with, read together.
    case tap(BabyCarePendingTap, BabyCareSession, String)
    /// Nothing to send now: the queue is empty, or its oldest tap is with another sender.
    case idle
    /// Taps wait, but there's no token for this session.
    case noToken
  }

  /// The oldest tap for this session's binding, in order: while it's in flight with another sender, nothing after it
  /// goes, so a switch never overtakes the start it follows. A tap from another session is dropped, never sent.
  /// `owner`, from the app: only that account's session sends, checked under the lock. Nil is the extension, which sends
  /// for whichever session is configured.
  func claimNext(claim: String, now clock: @autoclosure () -> BabyCareInstant, owner: String? = nil,
                 background: Bool = false) throws -> Claim {
    // An empty queue has no file. A sender can observe it before any token read.
    let file = try directory().appendingPathComponent(BabyCareShared.pendingFile)
    if access(file.path, F_OK) != 0, errno == ENOENT { return .idle }
    return try withSessionToken { state, token in
      // Read under the lock, so no claim made while this sender waited for it is newer than its clock.
      let now = clock()
      var pending = try readPending()
      guard let session = state.session, owner == nil || session.identity.owner == owner else { return .idle }
      let mine = pending.filter { $0.identity == session.identity }
      if mine.count != pending.count {
        pending = mine
        try writePending(pending)
      }
      guard let index = pending.firstIndex(where: { $0.binding == session.binding }) else { return .idle }
      // Refused (401 or 403): nothing goes until the app configures a new token, which clears this.
      guard !state.requiresReconnect, let token else { return .noToken }
      // Held by another sender, or for its Undo: nothing after it goes either, so order is kept.
      if let feed = pending[index].feedAction, state.localFeedIds?.contains(feed.recordId) == true { return .idle }
      guard !pending[index].held(at: now) else { return .idle }
      if background {
        // Leave other widget taps to their existing senders. Never let a newer feed tap overtake the head.
        guard pending[index].feedTap != nil else { return .idle }
      } else if pending[index].heldForUndo(at: now) { return .idle }
      pending[index].backgroundScheduled = background ? true : nil
      pending[index].uploadTaskId = nil
      pending[index].claim = claim
      pending[index].claimBoot = now.boot
      pending[index].claimUptime = now.uptime
      try writePending(pending)
      return .tap(pending[index], session, token)
    }
  }

  func attachUpload(_ taskId: Int, tap id: String, claim: String) throws -> Bool {
    try withFileLock {
      var pending = try readPendingStrictly()
      let state = try readState()
      guard let index = pending.firstIndex(where: {
        $0.id == id && $0.claim == claim && $0.backgroundScheduled == true &&
        $0.binding == state.session?.binding && $0.identity == state.session?.identity
      }) else { return false }
      pending[index].uploadTaskId = taskId
      try writePending(pending)
      return true
    }
  }

  /// The API has it. Removed whoever holds it now: a resend after a lapsed claim carries the same client ID. What it
  /// changes on the widget is written first and the tap removed after (#954): if that write fails (a full disk), the tap
  /// stays to be sent again, which the API takes as the same one, rather than being gone with nothing saying it went.
  func complete(_ id: String, now: Date = Date()) throws {
    try withFileLock {
      let pending = try readPending()
      if let tap = pending.first(where: { $0.id == id }) { try acknowledge(tap, now: now) }
      try writePending(pending.filter { $0.id != id })
    }
  }

  /// Consume the result of a canceled upload. A late success is a receipt, and must never requeue the undone tap.
  func resolveUndoneUpload(_ id: String, claim: String, succeeded: Bool, now: Date = Date()) throws -> BabyCarePendingTap? {
    try withFileLock {
      var state = try readState()
      guard let tap = state.undoneFeedUploads?.first(where: {
        $0.id == id && $0.claim == claim && $0.identity == state.session?.identity && $0.binding == state.session?.binding
      }) else { return nil }
      state.undoneFeedUploads?.removeAll { $0.id == id && $0.claim == claim }
      // A failed queue write during Undo leaves the tap in the ordinary completion path.
      let pending = try readPendingStrictly()
      let removed = !pending.contains { $0.id == id }
      if removed, succeeded, let feed = tap.feedTap {
        Self.acknowledgeFeed(tap, feed: feed, state: &state, now: now)
        state.feedUndoRefusal = BabyCareFeedUndoRefusal(tapId: id, at: now)
      }
      try write(state, BabyCareShared.stateFile)
      return removed ? tap : nil
    }
  }

  private static func acknowledgeFeed(_ tap: BabyCarePendingTap, feed: BabyTimerTap, state: inout BabyCareState, now: Date) {
    // Use the same precision as the snapshot's "as of", so a send and a snapshot within one second compare correctly.
    let sent = BabyCareSentFeedTap(recordId: feed.recordId, actionId: feed.actionId, action: feed.action,
                                   sentAt: BabyCareShared.preciseInstant(now), identity: tap.identity, binding: tap.binding,
                                   actionAt: tap.feedAction?.at, side: tap.feedAction?.side)
    // The five-minute duplicate guard can expire before the app reads a long pause.
    if sent.actionAt != nil && ["switch", "pause", "resume"].contains(sent.action) {
      state.unobserved = (state.unobserved ?? []).filter { $0.actionId != sent.actionId } + [sent]
    }
    state.sentFeedTaps = Array(((state.sentFeedTaps ?? []).filter { $0.actionId != feed.actionId } + [sent]).filter { kept in
      kept.identity == tap.identity && BabyCareShared.instant(kept.sentAt).map { now.timeIntervalSince($0) < BabyCareShared.feedSentKept } == true
    }.suffix(20))
  }

  /// What a tap the API has changes on the widget, written before it leaves the queue. The caller holds the lock.
  private func acknowledge(_ tap: BabyCarePendingTap, now: Date) throws {
    // A feed tap is remembered for a while, so the Lock Screen doesn't go back to the app's older rows before its sync.
    // Once, however often it's completed.
    if let feed = tap.feedTap {
      var state = try readState()
      guard state.session?.identity == tap.identity else { return }
      Self.acknowledgeFeed(tap, feed: feed, state: &state, now: now)
      try write(state, BabyCareShared.stateFile)
      return
    }
    // A diaper the API has keeps counting on the widget even if the snapshot fetch after it fails. Its "as of" and the
    // access confirmation stay as they were: only the API's own answer moves those.
    guard let diaper = tap.diaper, let at = BabyCareShared.instant(diaper.at) else { return }
    var state = try readState()
    guard state.session?.identity == tap.identity, var snapshot = state.snapshot, snapshot.binding == tap.binding,
      !snapshot.today.diapers.contains(where: { $0.type == diaper.type && BabyCareShared.instant($0.at).map { abs($0.timeIntervalSince(at)) < 1 } == true })
    else { return }
    snapshot.today.diapers.insert(diaper, at: 0)
    if let start = BabyCareShared.instant(snapshot.todayStart), let end = BabyCareShared.instant(snapshot.nextMidnight), at >= start, at < end {
      snapshot.today.total += 1
      if diaper.type == "wet" || diaper.type == "both" { snapshot.today.wet += 1 }
      if diaper.type == "dirty" || diaper.type == "both" { snapshot.today.dirty += 1 }
    }
    state.snapshot = snapshot
    try write(state, BabyCareShared.stateFile)
  }

  /// Not sent this time. It stays, unheld, for the next intent, timeline refresh or app foreground.
  func release(_ id: String, claim: String, error: String?, at now: Date = Date(), attempted: Bool = true) throws {
    try withFileLock {
      var released: BabyCarePendingTap?
      try writePending(try readPending().map { tap in
        guard tap.id == id, tap.claim == claim else { return tap }
        var tap = tap
        tap.claim = nil
        tap.claimBoot = nil
        tap.claimUptime = nil
        tap.backgroundScheduled = nil
        tap.uploadTaskId = nil
        if attempted {
          tap.attempts += 1
          tap.lastFailedAt = now
          tap.lastError = error
        }
        released = tap
        return tap
      })
      if let error, let released { try noteError(error, for: released) }
    }
  }

  /// The session's last error, only from one of its own taps: a stale sender's answer never lands on a newer session.
  private func noteError(_ error: String, for tap: BabyCarePendingTap) throws {
    var state = try readState()
    guard let session = state.session, session.identity == tap.identity else { return }
    state.lastError = error
    try write(state, BabyCareShared.stateFile)
  }

  /// The API refused it for good (gone, conflicting or invalid). Sending it again would only be refused again.
  func drop(_ id: String, error: String, now: Date = Date()) throws {
    try withFileLock {
      let pending = try readPending()
      guard let dropped = pending.first(where: { $0.id == id }) else { return }
      try writePending(pending.filter { $0.id != id })
      try noteError(error, for: dropped)
      // An undo refused (too late, or changed in the app): the diaper is still there, so it counts again and the widget
      // says it was too late, rather than hiding a real diaper for good.
      guard dropped.kind == .undo else { return }
      var state = try readState()
      guard let index = state.recentLogs?.firstIndex(where: { $0.recordId == dropped.recordId && $0.identity == dropped.identity }) else { return }
      state.recentLogs?[index].undone = false
      state.recentLogs?[index].refusedAt = ISO8601DateFormatter().string(from: now)
      try write(state, BabyCareShared.stateFile)
    }
  }

  /// The token was refused. A 401 (revoked, or expired while the phone was offline: the API can't tell them apart) also
  /// takes the token and the snapshot, so a left family stops showing without the app. The taps stay: the app renews and
  /// sends them for the same binding, or drops them once it confirms the family is gone (`purge`) or she signs out.
  func requireReconnect(revoked: Bool, token: String) throws {
    try withSessionToken(credential: revoked) { state, held in
      if held == token { try markRefused(state, token: token, revoked: revoked) }
    }
  }

  /// A tap the API refused with 401 or 403: its claim released and the refusal saved in one locked step, so no other
  /// sender can claim and resend it in between.
  func refuse(_ id: String, claim: String, revoked: Bool, token: String) throws {
    try withSessionToken(credential: revoked) { state, held in
      try writePending(try readPending().map { tap in
        guard tap.id == id, tap.claim == claim else { return tap }
        var tap = tap
        tap.claim = nil
        tap.claimBoot = nil
        tap.claimUptime = nil
        tap.backgroundScheduled = nil
        tap.uploadTaskId = nil
        tap.attempts += 1
        tap.lastError = BabyCareError.reconnectRequired.errorDescription
        return tap
      })
      if held == token { try markRefused(state, token: token, revoked: revoked) }
    }
  }

  private func markRefused(_ loaded: BabyCareState, token: String, revoked: Bool) throws {
    var state = loaded
    state.requiresReconnect = true
    state.lastError = BabyCareError.reconnectRequired.errorDescription
    if revoked {
      // A configure can write a new token before its state write fails. Leave the old
      // snapshot intact until the app repairs the pair with a confirmed renewal.
      guard tokens.read() == token else { return }
      try tokens.delete()
      state.snapshot = nil
      state.snapshotFetched = nil
    }
    try write(state, BabyCareShared.stateFile)
  }

  /// The token and snapshot go, but the queue and who it belongs to stay. For a baby removed from a space that's still
  /// here, and for a lost space whose session it was.
  private func retireSession(_ state: BabyCareState) throws {
    try tokens.delete()
    let identity = state.session?.identity ?? state.queueIdentity
    if identity == nil { try remove(BabyCareShared.stateFile) }
    else { try write(BabyCareState(queueIdentity: identity), BabyCareShared.stateFile) }
  }

  /// A baby removed from a space she's still in: the widget stops showing it and its token goes, and the other babies'
  /// taps stay with their queue. Only for `owner`'s session.
  func dropSession(owner: String) throws {
    try withFileLock(credential: true) {
      let state = try readState()
      guard state.session?.identity.owner == owner else { return }
      try retireSession(state)
    }
  }

  /// A space `owner` has lost, or a generation of it that's over (#908, #920): their taps for it, and the token and
  /// snapshot if they were for it. `keepGeneration` keeps that generation's taps. Taps for spaces still held keep their
  /// queue identity, so configuring one of those again sends them. Returns how many taps were dropped.
  @discardableResult
  func purge(spaceId: String, keepGeneration: Int?, owner: String) throws -> Int {
    try withFileLock(credential: true) {
      let pending = try readPending()
      let kept = pending.filter { $0.identity.owner != owner || $0.spaceId != spaceId || $0.generation == keepGeneration }
      try writePending(kept)
      var state = try readState()
      let mine = (state.session?.identity ?? state.queueIdentity)?.owner == owner
      if mine, let binding = state.session?.binding ?? state.snapshot?.binding, binding.spaceId == spaceId, binding.generation != keepGeneration {
        try retireSession(state)
      } else {
        var changed = false
        if let logs = state.recentLogs {
          // The widget's recent diapers for that family go too, whichever baby the session shows now.
          let recent = logs.filter { $0.identity.owner != owner || $0.binding.spaceId != spaceId || $0.binding.generation == keepGeneration }
          if recent.count != logs.count {
            state.recentLogs = recent.isEmpty ? nil : recent
            changed = true
          }
        }
        // The feed taps remembered for the Lock Screen need nothing here: they're only ever the session's own baby's (a
        // renewal for another baby drops them), so a purge of that family retires the whole state above.
        if changed { try write(state, BabyCareShared.stateFile) }
      }
      return pending.count - kept.count
    }
  }

  /// `owner`'s queued taps, and nobody else's: after a sign-in as someone else, the previous account's taps never show or
  /// count. Throws when the queue can't be read, so a caller never takes "couldn't check" for "none".
  func pending(owner: String) throws -> [BabyCarePendingTap] {
    try withFileLock { try readPendingStrictly().filter { $0.identity.owner == owner } }
  }

  /// Taps `owner` chose to discard. Returns how many went.
  @discardableResult
  func discard(_ ids: [String], owner: String) throws -> Int {
    try withFileLock {
      let pending = try readPending()
      // A discarded feed Start takes the Switch and Stop queued after it, as its Undo does: they'd only be refused.
      let started = Set(pending.filter { ids.contains($0.id) && $0.identity.owner == owner }.compactMap(\.feedStart?.recordId))
      let kept = pending.filter { tap in
        tap.identity.owner != owner || !(ids.contains(tap.id) || tap.feedAction.map { started.contains($0.recordId) } == true)
      }
      try writePending(kept)
      // A discarded undo: the diaper stays on the API, so it counts again. No "too late" note: she chose this.
      let undos = pending.filter { tap in tap.kind == .undo && !kept.contains { $0.id == tap.id } }
      var state = try readState(), changed = false
      for undo in undos {
        guard let index = state.recentLogs?.firstIndex(where: { $0.recordId == undo.recordId && $0.identity == undo.identity }) else { continue }
        state.recentLogs?[index].undone = false
        changed = true
      }
      if changed { try write(state, BabyCareShared.stateFile) }
      return pending.count - kept.count
    }
  }

  /// Sign-out: the token, the snapshot and every queued tap, in one critical section, after the app's unsent-entries decision.
  /// Returns the token it took, so the app revokes that exact one with itself (#936), or nil when there was none.
  @discardableResult
  func clearSession() throws -> String? {
    try withFileLock(credential: true) {
      let token = tokens.read()
      var firstError: Error?
      for step in [{ try self.tokens.delete() }, { try self.remove(BabyCareShared.stateFile) },
                   { try self.remove(BabyCareShared.pendingFile) }, { try self.removeUploadBodies(keeping: []) }] {
        do { try step() } catch { if firstError == nil { firstError = error } }
      }
      if let firstError { throw firstError }
      return token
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
  private let now: @Sendable () -> BabyCareInstant
  #if HAFA_BABY_CARE_TESTS
  // A test exits the process here, as a sender killed between persisting and removing.
  var afterClaim: (@Sendable (BabyCarePendingTap) -> Void)?
  var afterSend: (@Sendable (BabyCarePendingTap) -> Void)?
  func setHooks(afterClaim: (@Sendable (BabyCarePendingTap) -> Void)?, afterSend: (@Sendable (BabyCarePendingTap) -> Void)?) {
    self.afterClaim = afterClaim
    self.afterSend = afterSend
  }
  // Runs once a fetched snapshot is written: a test publishes the app's older rows over it here.
  var afterFetch: (@Sendable () -> Void)?
  func setAfterFetch(_ hook: (@Sendable () -> Void)?) { afterFetch = hook }
  #endif

  init(store: BabyCareStore, transport: @escaping Transport, now: @escaping @Sendable () -> BabyCareInstant = { .now() }) {
    self.store = store
    self.transport = transport
    self.now = now
  }

  /// None to a base `configure` wouldn't take now, so a session an older build stored can't send the token over plain HTTP.
  static func request(_ base: String, _ path: String, method: String, token: String, body: Data? = nil,
                       query: [URLQueryItem] = [], development: Bool = BabyCareStore.developmentBuild) -> URLRequest? {
    guard var url = URL(string: base), BabyCareStore.allowedBaseURL(url, development: development) else { return nil }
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
    request.setValue("1", forHTTPHeaderField: "X-Baby-Feed-Pause")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
    return request
  }

  /// One request that isn't a queued tap, about this phone's own card: its answer, or nil with none.
  func send(_ method: String, _ path: String, body: Data? = nil, session: BabyCareSession, token: String) async -> HTTPURLResponse? {
    guard let request = Self.request(session.apiBaseUrl, path, method: method, token: token, body: body),
      let (_, response) = try? await transport(request) else { return nil }
    return response as? HTTPURLResponse
  }

  /// The session's taps, oldest first, until one can't be sent. Each has one sender at a time, across the app and the
  /// extension, because each send starts with a claim made under the file lock, which also hands over the token to use.
  func flushPending(owner: String? = nil) async -> BabyCareFlushResult {
    var result = BabyCareFlushResult()
    let claim = UUID().uuidString
    let encoder = JSONEncoder()
    for _ in 0..<50 {
      if Task.isCancelled { break }
      let next = (try? store.claimNext(claim: claim, now: now(), owner: owner)) ?? .idle
      guard case .tap(let tap, let session, let token) = next else {
        if case .noToken = next { result.reconnect = true }
        break
      }
      #if HAFA_BABY_CARE_TESTS
      afterClaim?(tap)
      #endif
      guard let request = Self.request(session.apiBaseUrl, tap.path, method: "POST", token: token, body: try? encoder.encode(tap.body)) else {
        try? store.release(tap.id, claim: claim, error: "Open Håfa Baby to reconnect.", at: now().date)
        result.reconnect = true
        break
      }
      let status: Int
      do {
        let (_, response) = try await transport(request)
        status = (response as? HTTPURLResponse)?.statusCode ?? 0
      } catch {
        try? store.release(tap.id, claim: claim, error: "Waiting to sync", at: now().date)
        break
      }
      #if HAFA_BABY_CARE_TESTS
      afterSend?(tap)
      #endif
      switch status {
      case 200..<300:
        try? store.complete(tap.id, now: now().date)
        result.sent += 1
      case 401, 403:
        try? store.refuse(tap.id, claim: claim, revoked: status == 401, token: token)
        result.reconnect = true
      case 400, 404, 409, 410, 422:
        // A feed that already finished, a record that's gone: nothing new is logged (design 2f).
        try? store.drop(tap.id, error: "Something changed in Håfa Baby. Open it to check.")
        result.dropped += 1
        continue
      default:
        try? store.release(tap.id, claim: claim, error: "Waiting to sync", at: now().date)
      }
      if !(200..<300).contains(status) { break }
    }
    result.remaining = (try? store.pending().count) ?? 0
    return result
  }

  /// The extension's own fetch, for its timeline. Taps go first, so the answer includes them. True if a snapshot was written.
  @discardableResult
  func refreshSnapshot() async -> Bool { await refreshedSnapshot() != nil }

  /// The same, with the snapshot it wrote: the API's answer, even if the app has published over it since.
  func refreshedSnapshot() async -> BabyCareSnapshot? {
    _ = await flushPending()
    return await fetchedSnapshot()
  }

  /// The timeline's refresh. True when the widget has something new to draw: a tap sent or dropped, the token refused or
  /// taken, or a snapshot written. A send or fetch that only failed changes nothing, so it mustn't reload the timeline,
  /// or a slow failure would reload it again and again until WidgetKit's budget is gone.
  func refresh() async -> Bool {
    let access = { (try? self.store.state()).map { [$0.requiresReconnect, $0.snapshot == nil] } }
    let before = access()
    let flushed = await flushPending()
    let written = await fetchSnapshot()
    return written || flushed.sent > 0 || flushed.dropped > 0 || access() != before
  }

  func fetchSnapshot() async -> Bool { await fetchedSnapshot() != nil }

  private func fetchedSnapshot() async -> BabyCareSnapshot? {
    guard let (session, token) = try? store.currentSession(),
      let request = Self.request(session.apiBaseUrl, "api/v1/baby/care/snapshot", method: "GET", token: token,
                            query: [URLQueryItem(name: "show_child_name", value: session.showChildName ? "true" : "false")])
    else { return nil }
    do {
      let (data, response) = try await transport(request)
      switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
      case 200..<300:
        let written = try store.publishFetched(data, identity: session.identity, tokenVersion: session.tokenVersion)
        #if HAFA_BABY_CARE_TESTS
        afterFetch?()
        #endif
        return written
      case 401: try? store.requireReconnect(revoked: true, token: token)
      case 403: try? store.requireReconnect(revoked: false, token: token)
      default: break
      }
    } catch {}
    return nil
  }
}

extension BabyTimerAttributes.ContentState {
  /// The card after Undo of the Switch or Stop `tapId` (#954). `applied` is the feed's Switch and Stop taps queued here,
  /// in order, read before the Undo took `tapId` out: the card shows all of them. The feed before them is worked out from
  /// the card, the side each was tapped on (`BabyCarePendingTap.sideBefore`), and their times, then the ones left are put
  /// back, so undoing an older tap (from the widget, while the card offers a newer one's Undo) can't leave its change for
  /// the next Undo to bring back. Nothing here trusts the snapshot, which can be older than a Switch. A Switch goes to the
  /// side it names, and is nothing if the feed is on that side already: that's what the API does with it. The card keeps
  /// offering the Undo it had for another tap, which now puts back the feed as it was before that tap.
  func undoing(_ tapId: String, applied: [BabyCarePendingTap]) -> Self {
    let taps = applied.compactMap { tap -> (id: String, action: String, side: String?, sideBefore: String?, at: Date)? in
      guard let feed = tap.feedAction, let at = BabyCareShared.instant(feed.at) else { return nil }
      return (tap.id, feed.action, feed.side, tap.sideBefore, at)
    }
    guard let first = taps.first, taps.contains(where: { $0.id == tapId }) else { return undo?.tapId == tapId ? restored() : self }
    // The only tap, and the card's Undo is for it: that Undo holds the feed from just before it, exactly.
    if taps.last?.id == tapId, undo?.tapId == tapId { return restored() }
    func apply(_ state: Self, _ tap: (id: String, action: String, side: String?, sideBefore: String?, at: Date)) -> Self {
      if tap.action == "finish" { return state.ended(at: tap.at) }
      if tap.action == "pause" || tap.action == "resume" { return state.settingPaused(tap.action == "pause", at: tap.at) }
      return tap.side == state.side ? state : state.switched(at: tap.at)
    }
    // Before the first tap: with no Switch among them, the side the card shows; else the side the first was tapped on,
    // or the card's Undo for it, or the one the first Switch left. With this card's time on each side less what the
    // taps' own stretch adds, both measured to the last tap.
    let offeredFirst = undo.flatMap { $0.tapId == first.id ? $0.side : nil }
    let firstSwitch = taps.first { $0.action == "switch" }?.side
    var before = self
    before.side = firstSwitch == nil ? side : first.sideBefore ?? offeredFirst ?? (firstSwitch == "left" ? "right" : "left")
    before.paused = first.action == "resume" ? true : nil
    before.sideStartedAt = first.at
    before.leftSeconds = 0
    before.rightSeconds = 0
    before.endedAt = nil
    before.note = nil
    before.undo = nil
    let last = taps.map(\.at).max()!, shown = seconds(at: last), stretch = taps.reduce(before, apply).seconds(at: last)
    before.leftSeconds = max(0, shown.left - stretch.left)
    before.rightSeconds = max(0, shown.right - stretch.right)
    let offered = undo?.tapId == tapId ? nil : undo
    var next = before
    for tap in taps where tap.id != tapId {
      let prior = next
      next = apply(next, tap)
      if let offered, offered.tapId == tap.id { next = next.undoable(tap.id, action: offered.action, until: offered.until, before: prior) }
    }
    return next
  }

  /// Whether the Undo this card offers still holds its tap at `now` (#954): asked of the queue, on the phone's own clock,
  /// not of the card's `until`, which is wall-clock time. Its tap gone from the queue (sent, or taken back) is no Undo.
  /// Nil when the queue couldn't be read.
  func undoHeld(in pending: [BabyCarePendingTap]?, at now: BabyCareInstant) -> Bool? {
    guard let undo else { return false }
    guard let pending else { return nil }
    return pending.first { $0.id == undo.tapId }?.heldForUndo(at: now) ?? false
  }
}
