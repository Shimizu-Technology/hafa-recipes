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
  }

  private var cards: [String: Card] = [:]
  private let store: BabyCareStore
  private let client: BabyCareSyncClient
  private let environment: BabyPushEnvironment
  private let delays: [TimeInterval]
  private let sleep: @Sendable (TimeInterval) async throws -> Void
  private let answerWithin: TimeInterval

  /// After `delays`, only the next reconcile, tap or launch tries again. `answerWithin` caps how long a card waits on the API
  /// in `mayStart`, so the cards after it aren't held up.
  init(store: BabyCareStore, client: BabyCareSyncClient, environment: BabyPushEnvironment, delays: [TimeInterval] = [5, 20, 60, 180],
       sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) },
       answerWithin: TimeInterval = 4) {
    self.store = store
    self.client = client
    self.environment = environment
    self.delays = delays
    self.sleep = sleep
    self.answerWithin = answerWithin
  }

  private static func path(_ recordId: String) -> String { "api/v1/baby/care/live-activities/\(recordId)" }

  /// A card's first token, or the one ActivityKit changed it to.
  func took(_ token: Data, recordId: String, binding: BabyCareBinding) async {
    // Its card has ended, and its watcher was called off on the way here: `ended` found nothing to take back.
    guard !Task.isCancelled else { return }
    let hex = token.map { String(format: "%02x", $0) }.joined()
    var card = cards[recordId] ?? Card(binding: binding, token: "")
    // The same token again, already waiting to be tried again: that try sends it.
    if card.token == hex, card.binding == binding, !card.over, card.retry != nil { return }
    card.retry?.cancel()
    card.retry = nil
    card.binding = binding
    card.token = hex
    card.over = false
    card.tries = 0
    cards[recordId] = card
    await register(recordId)
  }

  /// A Lock Screen tap has gone. A card this launch hasn't followed yet (iOS woke the app for the tap) is taken with the
  /// token it already has, rather than left until its watcher gets to it.
  func tapSent(_ recordId: String, token: Data?, binding: BabyCareBinding?) async {
    if cards[recordId] == nil, let token, let binding { return await took(token, recordId: recordId, binding: binding) }
    await register(recordId)
  }

  func registerAll() async {
    for recordId in cards.keys.sorted() { await register(recordId) }
  }

  /// Sends the card's token unless the API has it. Waits while the feed's Start is still on this phone (the API would
  /// answer 404), or the session is another baby's: the next reconcile or sent tap asks again.
  func register(_ recordId: String) async {
    while let card = cards[recordId], !card.sending, !card.over {
      guard let (session, token) = try? store.currentSession(), session.binding == card.binding, startSent(recordId) else { return }
      if let settled = card.settled, settled == (card.token, session.tokenVersion) {
        if card.unmarked, (try? store.updatePushedCards { $0.insert(recordId) }) != nil { cards[recordId]?.unmarked = false }
        return
      }
      cards[recordId]?.sending = true
      cards[recordId]?.sender = (session, token)
      let body = try? JSONEncoder().encode(["push_token": card.token, "apns_environment": environment.rawValue])
      let status = await send("PUT", recordId, body: body, session: session, token: token) ?? 0
      cards[recordId]?.sending = false
      if cards[recordId]?.over == true { return await forget(recordId) }
      switch status {
      case 200..<300:
        cards[recordId]?.settled = (card.token, session.tokenVersion)
        cards[recordId]?.tries = 0
        cards[recordId]?.unmarked = (try? store.updatePushedCards { $0.insert(recordId) }) == nil
      // Never right for this token, or not with this care token: a new care token asks again.
      case 400, 401, 403, 422: cards[recordId]?.settled = (card.token, session.tokenVersion)
      default: return retryLater(recordId)
      }
      // Round again: the token may have changed while that was out.
    }
  }

  /// Whether a card here still waits to reach the API (or its note to save). The app's reconcile isn't done until it has,
  /// so the next sync calls it again even with nothing new to draw, and that sends it again.
  func pending() -> Bool {
    guard let (session, _) = try? store.currentSession() else { return false }
    return cards.values.contains { card in
      guard !card.over, card.binding == session.binding else { return false }
      guard let settled = card.settled, settled == (card.token, session.tokenVersion) else { return true }
      return card.unmarked
    }
  }

  /// The card left this phone: ended, swiped away, signed out, or its family gone. One try: a token APNs no longer knows
  /// is dropped by the API on its next push, and revoking the care token drops them all. `running`: she swiped it away
  /// mid-feed, so no push ended it, and the app may put it back from its rows without asking the API (which may be out
  /// of reach).
  func ended(_ recordId: String, running: Bool = false) async {
    if running { try? store.updatePushedCards { $0.remove(recordId) } }
    guard let card = cards[recordId] else { return }
    cards[recordId]?.over = true
    card.retry?.cancel()
    if !card.sending { await forget(recordId) }
  }

  /// This phone is ending the card, so the app may start it again (an Undo of Done) without asking the API. Done here,
  /// before it goes: a registration still out would list it again. Its watcher takes the registration back.
  func endingHere(_ recordId: String) {
    try? store.updatePushedCards { $0.remove(recordId) }
    cards[recordId]?.over = true
    cards[recordId]?.retry?.cancel()
  }

  /// Sign-out, an erase or a revoked token: every card goes at once.
  func endingAll() {
    try? store.updatePushedCards { $0.removeAll() }
    for recordId in cards.keys { endingHere(recordId) }
  }

  private func forget(_ recordId: String) async {
    guard let card = cards.removeValue(forKey: recordId), let sender = card.sender else { return }
    // A renewal replaced the care token it was registered with.
    let current = (try? store.currentSession()).flatMap { $0.0.binding == card.binding ? $0 : nil }
    let (session, token) = current ?? (sender.session, sender.token)
    _ = await send("DELETE", recordId, session: session, token: token)
  }

  /// Out of the caller's task: the card ending cancels the task that follows its token, often while that task's request
  /// is out, and URLSession drops a cancelled task's requests. Each request still finishes, and the hold its caller took
  /// lasts until it has.
  private func send(_ method: String, _ recordId: String, body: Data? = nil, session: BabyCareSession, token: String) async -> Int? {
    let client = client, path = Self.path(recordId)
    return await Task { await client.send(method, path, body: body, session: session, token: token) }.value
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

  private func retryLater(_ recordId: String) {
    guard let card = cards[recordId], card.retry == nil, card.tries < delays.count else { return }
    let delay = delays[card.tries], sleep = sleep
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
    await register(recordId)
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
  private static var watched: Set<String> = []

  /// Every card not followed yet, then anything the API hasn't taken. Returns at once.
  static func watch() {
    for activity in Activity<BabyTimerAttributes>.activities
      where (activity.activityState == .active || activity.activityState == .stale) && watched.insert(activity.id).inserted { follow(activity) }
    Task { await holdingTime { await BabyLiveActivityRegistrar.shared.registerAll() } }
  }

  /// After a Lock Screen tap has gone, while iOS still lets the app run: the feed's Start is on the API by now. The
  /// caller's background time ends when this returns, so the card's token goes now, not when its new watcher gets to it.
  static func tapSent(_ recordId: String) async {
    watch()
    let activity = BabyTimerActivities.activity(for: recordId)
    await BabyLiveActivityRegistrar.shared.tapSent(recordId, token: activity?.pushToken, binding: activity.map(binding))
  }

  private static func binding(_ activity: Activity<BabyTimerAttributes>) -> BabyCareBinding {
    BabyCareBinding(spaceId: activity.attributes.spaceId, childId: activity.attributes.childId, generation: activity.attributes.generation)
  }

  private static func follow(_ activity: Activity<BabyTimerAttributes>) {
    let recordId = activity.attributes.recordId, binding = binding(activity)
    let tokens = Task {
      // A card from before this launch may not announce the token it already has.
      if let token = activity.pushToken { await take(token, recordId, binding) }
      for await token in activity.pushTokenUpdates { await take(token, recordId, binding) }
    }
    Task {
      var dismissed = false
      for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
        dismissed = state == .dismissed
        break
      }
      // A push or this phone ending it leaves an end time; swiping it away mid-feed doesn't.
      let running = dismissed && activity.content.state.endedAt == nil
      tokens.cancel()
      watched.remove(activity.id)
      guard BabyTimerActivities.activity(for: recordId) == nil else { return }
      await holdingTime { await BabyLiveActivityRegistrar.shared.ended(recordId, running: running) }
    }
  }

  private static func take(_ token: Data, _ recordId: String, _ binding: BabyCareBinding) async {
    guard !Task.isCancelled else { return }
    await holdingTime { await BabyLiveActivityRegistrar.shared.took(token, recordId: recordId, binding: binding) }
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
