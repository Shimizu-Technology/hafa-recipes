import Foundation
#if os(iOS)
import ActivityKit
import UIKit
#endif

// Lets the API update and end this phone's feed cards while it's locked (APNs): each card's ActivityKit push token goes
// to PUT /care/live-activities/{record}, with the care token the widget already uses. App only, never the extension.
// Foundation apart from the last part, so the tests compile it on macOS (plugins/__tests__/BabyLiveActivityPushTests.swift).

/// Which APNs takes this app's tokens. Decided by how the app was signed, not how it was built (a Release build run from
/// Xcode is still sandbox), so it's read from the signing profile in the app. Apple takes that file out of TestFlight
/// and App Store apps, which always use production.
enum BabyPushEnvironment: String {
  case production, sandbox

  static let current: Self = {
    #if targetEnvironment(simulator)
    return .sandbox
    #else
    return from(profile: Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision").flatMap { try? Data(contentsOf: $0) })
    #endif
  }()

  /// The profile is a signed envelope around a property list.
  static func from(profile: Data?) -> Self {
    guard let profile, let start = profile.range(of: Data("<?xml".utf8)),
      let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex),
      let plist = try? PropertyListSerialization.propertyList(from: Data(profile[start.lowerBound..<end.upperBound]), format: nil) as? [String: Any],
      let entitlements = plist["Entitlements"] as? [String: Any] else { return .production }
    return entitlements["aps-environment"] as? String == "development" ? .sandbox : .production
  }
}

/// Keeps the API's list of this phone's cards right, quietly: a card works without pushes, so nothing here reaches her.
actor BabyLiveActivityRegistrar {
  static let shared = BabyLiveActivityRegistrar(store: .shared, client: .shared, environment: .current)

  private struct Card {
    /// The activity it's for. A card ended and started again (an Undo of Done) is another activity for the same record.
    var activity: String
    var binding: BabyCareBinding
    var token: String
    /// The push token the API last answered for, and the care token it was sent with: another baby's care token drops this
    /// phone's registrations, so a new one sends them again.
    var settled: (push: String, care: String)?
    /// The API has it, but the note that a push may end it didn't save: the next call writes it again.
    var unmarked = false
    /// Kept to take the registration back after sign-out has cleared the session. In memory only.
    var sender: (session: BabyCareSession, token: String)?
    var sending = false
    /// The card went while its request was out.
    var over = false
    var tries = 0
    var retry: Task<Void, Never>?
    /// Tried and refused for now (no signal, a 404 or a 503): nothing goes before then with this care token, however
    /// often the app syncs. A new push token or care token goes at once.
    var waiting: (until: Date, care: String)?
  }

  private var cards: [String: Card] = [:]
  /// Activities that have ended: a token or an end of one that lands late can't touch a newer card for its record. Only
  /// the last few are kept: those only race just after their card ends.
  private var finished: [String] = []
  private static let remembered = 64
  /// DELETEs still out, by record: a card started again sends its own token only once the old one's is taken back.
  private var forgetting: [String: Task<HTTPURLResponse?, Never>] = [:]
  private let store: BabyCareStore
  private let client: BabyCareSyncClient
  private let environment: BabyPushEnvironment
  private let delays: [TimeInterval]
  private let sleep: @Sendable (TimeInterval) async throws -> Void
  private let answerWithin: TimeInterval
  private let floor: TimeInterval
  private let now: @Sendable () -> Date

  /// After `delays`, only the next sync, tap or launch tries again, and at most once every `floor`. `answerWithin` caps how
  /// long a card waits on the API in `mayStart`, so the cards after it aren't held up.
  init(store: BabyCareStore, client: BabyCareSyncClient, environment: BabyPushEnvironment, delays: [TimeInterval] = [5, 20, 60, 180],
       sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) },
       answerWithin: TimeInterval = 4, floor: TimeInterval = 15 * 60, now: @escaping @Sendable () -> Date = { Date() }) {
    self.store = store
    self.client = client
    self.environment = environment
    self.delays = delays
    self.sleep = sleep
    self.answerWithin = answerWithin
    self.floor = floor
    self.now = now
  }

  private static func path(_ recordId: String) -> String { "api/v1/baby/care/live-activities/\(recordId)" }

  /// A card's first token, or the one ActivityKit changed it to.
  func took(_ token: Data, recordId: String, binding: BabyCareBinding, activity: String) async {
    // Its card has ended, and its watcher was called off on the way here: `ended` found nothing to take back.
    guard !Task.isCancelled, !finished.contains(activity) else { return }
    // Ended and started again (Done, then Undo): the old card's DELETE lands first, so it can't take this one back.
    if let gone = forgetting[recordId] {
      _ = await gone.value
      guard !Task.isCancelled, !finished.contains(activity) else { return }
    }
    let hex = token.map { String(format: "%02x", $0) }.joined()
    var card = cards[recordId] ?? Card(activity: activity, binding: binding, token: "")
    // The same token again: sent, or waiting for its next try, which sends it.
    if card.token == hex, card.binding == binding, card.activity == activity, !card.over { return await register(recordId) }
    card.retry?.cancel()
    card.retry = nil
    card.waiting = nil
    card.activity = activity
    card.binding = binding
    card.token = hex
    card.over = false
    card.tries = 0
    cards[recordId] = card
    await register(recordId)
  }

  /// A Lock Screen tap has gone. A card this launch hasn't followed yet (iOS woke the app for the tap) is taken with the
  /// token it already has, rather than left until its watcher gets to it.
  func tapSent(_ recordId: String, token: Data?, binding: BabyCareBinding?, activity: String?) async {
    if cards[recordId] == nil, let token, let binding, let activity { return await took(token, recordId: recordId, binding: binding, activity: activity) }
    await register(recordId)
  }

  func registerAll() async {
    for recordId in cards.keys.sorted() { await register(recordId) }
  }

  /// Sends the card's token unless the API has it. Waits while the feed's Start is still on this phone (the API would
  /// answer 404), or the session is another baby's: the next sync or sent tap asks again. A card that was refused for
  /// now waits for its next try, however often it's asked.
  func register(_ recordId: String) async {
    while let card = cards[recordId], !card.sending, !card.over {
      guard let (session, token) = try? store.currentSession(), session.binding == card.binding, startSent(recordId) else { return }
      if let settled = card.settled, settled == (card.token, session.tokenVersion) {
        if card.unmarked, (try? store.updatePushedCards { $0.insert(recordId) }) != nil { cards[recordId]?.unmarked = false }
        return
      }
      if let waiting = card.waiting {
        if waiting.care == session.tokenVersion, now() < waiting.until { return }
        // Its time has come but its try is still asleep (so was the phone), or another care token: asked again now. A
        // try that wakes after this is called off.
        card.retry?.cancel()
        cards[recordId]?.retry = nil
        // Another care token: with the early tries again.
        if waiting.care != session.tokenVersion { cards[recordId]?.tries = 0 }
        cards[recordId]?.waiting = nil
      }
      cards[recordId]?.sending = true
      cards[recordId]?.sender = (session, token)
      let body = try? JSONEncoder().encode(["push_token": card.token, "apns_environment": environment.rawValue])
      let answer = await send("PUT", recordId, body: body, session: session, token: token)
      cards[recordId]?.sending = false
      if cards[recordId]?.over == true { return await forget(recordId) }
      // Another card, push token or care token while that was out (Undo of Done, say): this answer isn't the new one's,
      // which goes at once.
      guard let current = cards[recordId], current.activity == card.activity, current.token == card.token else { continue }
      guard (try? store.currentSession())?.0.tokenVersion == session.tokenVersion else {
        // Another care token: with the early tries again.
        cards[recordId]?.tries = 0
        continue
      }
      switch answer?.statusCode ?? 0 {
      case 200..<300:
        cards[recordId]?.settled = (card.token, session.tokenVersion)
        cards[recordId]?.tries = 0
        cards[recordId]?.unmarked = (try? store.updatePushedCards { $0.insert(recordId) }) == nil
      // Never right for this token, or not with this care token: a new care token asks again.
      case 400, 401, 403, 422: cards[recordId]?.settled = (card.token, session.tokenVersion)
      case 503: return retryLater(recordId, care: session.tokenVersion, after: answer.flatMap(Self.retryAfter))
      default: return retryLater(recordId, care: session.tokenVersion, after: nil)
      }
      // Round again: the token may have changed while that was out.
    }
  }

  /// A 503's Retry-After, in seconds: the API isn't ready yet (its migration, say).
  private static func retryAfter(_ answer: HTTPURLResponse) -> TimeInterval? {
    answer.value(forHTTPHeaderField: "Retry-After").flatMap { TimeInterval($0.trimmingCharacters(in: .whitespaces)) }
  }

  /// The card left this phone: ended, swiped away, signed out, or its family gone. One try: a token APNs no longer knows
  /// is dropped by the API on its next push, and revoking the care token drops them all. `running`: she swiped it away
  /// mid-feed, so no push ended it, and the app may put it back from its rows without asking the API (which may be out
  /// of reach).
  func ended(_ recordId: String, activity: String, running: Bool = false) async {
    finish([activity])
    // An older card for the record, ending after its Undo of Done started this one: this one stays.
    if let card = cards[recordId], card.activity != activity { return }
    if running { try? store.updatePushedCards { $0.remove(recordId) } }
    guard let card = cards[recordId] else { return }
    cards[recordId]?.over = true
    card.retry?.cancel()
    if !card.sending { await forget(recordId) }
  }

  /// This phone is ending the card (its `activities`), so the app may start it again (an Undo of Done) without asking the
  /// API. Done here, before it goes: a registration still out would list it again. Its watcher takes the registration back.
  /// One an earlier launch registered (a Lock Screen Stop woke the app) has nothing here to take it back: it's taken back
  /// now, if the session is still the card's baby's. Returns that request, for the caller to hold its time until it lands.
  @discardableResult
  func endingHere(_ recordId: String, activities: [String], binding: BabyCareBinding? = nil) -> Task<Void, Never>? {
    finish(activities)
    let listed = (try? store.state())?.pushedCards?.contains(recordId) == true
    try? store.updatePushedCards { $0.remove(recordId) }
    cards[recordId]?.over = true
    cards[recordId]?.retry?.cancel()
    guard listed, cards[recordId]?.sender == nil, let binding, let (session, token) = try? store.currentSession(),
      session.binding == binding else { return nil }
    let request = taking(recordId, session: session, token: token)
    return Task { await self.taken(recordId, request) }
  }

  /// Sign-out, an erase or a revoked token: every card goes at once.
  func endingAll(_ activities: [String]) {
    finish(activities)
    try? store.updatePushedCards { $0.removeAll() }
    for recordId in cards.keys {
      cards[recordId]?.over = true
      cards[recordId]?.retry?.cancel()
    }
  }

  private func forget(_ recordId: String) async {
    guard let card = cards.removeValue(forKey: recordId), let sender = card.sender else { return }
    // A renewal replaced the care token it was registered with.
    let current = (try? store.currentSession()).flatMap { $0.0.binding == card.binding ? $0 : nil }
    let (session, token) = current ?? (sender.session, sender.token)
    await taken(recordId, taking(recordId, session: session, token: token))
  }

  /// The one try at taking a card's registration back. Kept until it lands, so a card started again waits for it.
  private func taking(_ recordId: String, session: BabyCareSession, token: String) -> Task<HTTPURLResponse?, Never> {
    let request = sending("DELETE", recordId, session: session, token: token)
    forgetting[recordId] = request
    return request
  }

  private func taken(_ recordId: String, _ request: Task<HTTPURLResponse?, Never>) async {
    _ = await request.value
    if forgetting[recordId] == request { forgetting[recordId] = nil }
  }

  private func finish(_ activities: [String]) {
    finished.append(contentsOf: activities.filter { !finished.contains($0) })
    if finished.count > Self.remembered { finished.removeFirst(finished.count - Self.remembered) }
  }

  #if HAFA_BABY_CARE_TESTS
  var finishedCount: Int { finished.count }
  #endif

  /// Out of the caller's task: the card ending cancels the task that follows its token, often while that task's request
  /// is out, and URLSession drops a cancelled task's requests. Each request still finishes, and the hold its caller took
  /// lasts until it has.
  private func send(_ method: String, _ recordId: String, body: Data? = nil, session: BabyCareSession, token: String) async -> HTTPURLResponse? {
    await sending(method, recordId, body: body, session: session, token: token).value
  }

  private func sending(_ method: String, _ recordId: String, body: Data? = nil, session: BabyCareSession, token: String) -> Task<HTTPURLResponse?, Never> {
    let client = client, path = Self.path(recordId)
    return Task { await client.send(method, path, body: body, session: session, token: token) }
  }

  /// Whether a card the app asks for may start. One the API could end by push, and that's gone now, may have ended while
  /// the app was closed, and the app's saved rows still say it's running until its first sync: the API is asked first,
  /// for at most `answerWithin`.
  func mayStart(_ recordId: String) async -> Bool {
    guard (try? store.state())?.pushedCards?.contains(recordId) == true else { return true }
    let client = client, answerWithin = answerWithin
    // Not cancelled when time's up: it may be sending her taps, and its snapshot is still wanted. Decided from the API's
    // own answer: the app may publish its older rows over it before this reads the store.
    return await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
      let answer = FirstAnswer(continuation)
      Task { answer.give(await client.refreshedSnapshot()?.running.contains { $0.recordId == recordId } == true) }
      Task {
        try? await Task.sleep(nanoseconds: UInt64(answerWithin * 1_000_000_000))
        answer.give(false)
      }
    }
  }

  private func startSent(_ recordId: String) -> Bool {
    guard let (state, pending) = try? store.timelineInput() else { return false }
    return state.localFeedIds?.contains(recordId) != true && !pending.contains { $0.feedStart?.recordId == recordId }
  }

  /// Each of `delays` has a try of its own. After them, the next sync or tap tries, but not within `floor`. A 503's
  /// Retry-After is never cut short.
  private func retryLater(_ recordId: String, care: String, after: TimeInterval?) {
    guard let card = cards[recordId], card.retry == nil else { return }
    let early = card.tries < delays.count
    let delay = max(early ? delays[card.tries] : floor, after ?? 0), sleep = sleep
    cards[recordId]?.waiting = (now().addingTimeInterval(delay), care)
    guard early else { return }
    cards[recordId]?.tries += 1
    cards[recordId]?.retry = Task { [weak self] in
      // Cancelled by a new token, which goes at once.
      guard (try? await sleep(delay)) != nil, !Task.isCancelled else { return }
      await self?.retry(recordId)
    }
  }

  private func retry(_ recordId: String) async {
    // Called off on its way onto the actor: a newer try may already be waiting.
    guard !Task.isCancelled else { return }
    cards[recordId]?.retry = nil
    cards[recordId]?.waiting = nil
    await register(recordId)
  }
}

/// Waits for `task` at most `seconds`; the task itself carries on. A Lock Screen tap's DELETE gets a moment to land, not the
/// whole request timeout: the intent, the widget's reload and the next settlement wait on it.
func waitBriefly(for task: Task<Void, Never>, seconds: TimeInterval) async {
  _ = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
    let answer = FirstAnswer(continuation)
    Task { await task.value; answer.give(true) }
    Task {
      try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
      answer.give(false)
    }
  }
}

/// Resumes once, with whichever answer comes first.
private final class FirstAnswer: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Bool, Never>?

  init(_ continuation: CheckedContinuation<Bool, Never>) { self.continuation = continuation }

  func give(_ value: Bool) {
    lock.lock()
    let waiting = continuation
    continuation = nil
    lock.unlock()
    waiting?.resume(returning: value)
  }
}

#if os(iOS)
/// Follows each card's token and its end, for the cards already up when the app starts as well as new ones.
@BabyTimerActor
enum BabyTimerPushTokens {
  /// Each followed card's token task, by activity.
  private static var following: [String: Task<Void, Never>] = [:]

  /// Every card not followed yet, then anything the API hasn't taken (each card's own wait permitting). Returns at once.
  static func watch() {
    for activity in Activity<BabyTimerAttributes>.activities
      where (activity.activityState == .active || activity.activityState == .stale) && following[activity.id] == nil { follow(activity) }
    Task { await holdingTime { await BabyLiveActivityRegistrar.shared.registerAll() } }
  }

  /// This phone is ending these cards: their tokens stop being followed now, so one ActivityKit hands over before the
  /// end lands can't register them again. Their ids, for the registrar.
  static func stop(_ activities: [Activity<BabyTimerAttributes>]) -> [String] {
    for activity in activities { following[activity.id]?.cancel() }
    return activities.map(\.id)
  }

  /// After a Lock Screen tap has gone, while iOS still lets the app run: the feed's Start is on the API by now. The
  /// caller's background time ends when this returns, so the card's token goes now, not when its new watcher gets to it.
  static func tapSent(_ recordId: String) async {
    watch()
    let activity = BabyTimerActivities.activity(for: recordId)
    await BabyLiveActivityRegistrar.shared.tapSent(recordId, token: activity?.pushToken, binding: activity.map(binding), activity: activity?.id)
  }

  private static func binding(_ activity: Activity<BabyTimerAttributes>) -> BabyCareBinding {
    BabyCareBinding(spaceId: activity.attributes.spaceId, childId: activity.attributes.childId, generation: activity.attributes.generation)
  }

  private static func follow(_ activity: Activity<BabyTimerAttributes>) {
    let recordId = activity.attributes.recordId, binding = binding(activity), id = activity.id
    let tokens = Task {
      // A card from before this launch may not announce the token it already has.
      if let token = activity.pushToken { await take(token, recordId, binding, id) }
      for await token in activity.pushTokenUpdates { await take(token, recordId, binding, id) }
    }
    following[id] = tokens
    Task {
      var dismissed = false
      for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
        dismissed = state == .dismissed
        break
      }
      // A push or this phone ending it leaves an end time; swiping it away mid-feed doesn't.
      let running = dismissed && activity.content.state.endedAt == nil
      tokens.cancel()
      following[id] = nil
      guard BabyTimerActivities.activity(for: recordId) == nil else { return }
      await holdingTime { await BabyLiveActivityRegistrar.shared.ended(recordId, activity: id, running: running) }
    }
  }

  private static func take(_ token: Data, _ recordId: String, _ binding: BabyCareBinding, _ activity: String) async {
    guard !Task.isCancelled else { return }
    await holdingTime { await BabyLiveActivityRegistrar.shared.took(token, recordId: recordId, binding: binding, activity: activity) }
  }

  /// She often starts a feed and locks the phone: iOS is asked to let a short request finish.
  private static func holdingTime(_ work: @Sendable () async -> Void) async {
    let hold = await BackgroundHold()
    await work()
    await hold.end()
  }
}

@MainActor
private final class BackgroundHold {
  private var identifier = UIBackgroundTaskIdentifier.invalid

  init() {
    // iOS calls this on the main thread.
    identifier = UIApplication.shared.beginBackgroundTask(withName: "Håfa Baby card") { MainActor.assumeIsolated { self.end() } }
  }

  func end() {
    guard identifier != .invalid else { return }
    UIApplication.shared.endBackgroundTask(identifier)
    identifier = .invalid
  }
}
#endif
