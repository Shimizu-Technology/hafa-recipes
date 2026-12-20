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

  /// After `delays`, only the next reconcile, tap or launch tries again.
  init(store: BabyCareStore, client: BabyCareSyncClient, environment: BabyPushEnvironment, delays: [TimeInterval] = [5, 20, 60, 180],
       sleep: @escaping @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }) {
    self.store = store
    self.client = client
    self.environment = environment
    self.delays = delays
    self.sleep = sleep
  }

  private static func path(_ recordId: String) -> String { "api/v1/baby/care/live-activities/\(recordId)" }

  /// A card's first token, or the one ActivityKit changed it to.
  func took(_ token: Data, recordId: String, binding: BabyCareBinding) async {
    var card = cards[recordId] ?? Card(binding: binding, token: "")
    card.binding = binding
    card.token = token.map { String(format: "%02x", $0) }.joined()
    card.over = false
    card.tries = 0
    cards[recordId] = card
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
      if let settled = card.settled, settled == (card.token, session.tokenVersion) { return }
      cards[recordId]?.sending = true
      cards[recordId]?.sender = (session, token)
      let body = try? JSONEncoder().encode(["push_token": card.token, "apns_environment": environment.rawValue])
      let status = await client.send("PUT", Self.path(recordId), body: body, session: session, token: token) ?? 0
      cards[recordId]?.sending = false
      if cards[recordId]?.over == true { return await forget(recordId) }
      switch status {
      case 200..<300:
        cards[recordId]?.settled = (card.token, session.tokenVersion)
        cards[recordId]?.tries = 0
        try? store.updatePushedCards { $0.insert(recordId) }
      case 400, 422: cards[recordId]?.settled = (card.token, session.tokenVersion) // Never right for this token.
      default: return retryLater(recordId)
      }
      // Round again: the token may have changed while that was out.
    }
  }

  /// The card left this phone: ended, swiped away, signed out, or its family gone. One try: a token APNs no longer knows
  /// is dropped by the API on its next push, and revoking the care token drops them all.
  func ended(_ recordId: String) async {
    guard let card = cards[recordId] else { return }
    cards[recordId]?.over = true
    card.retry?.cancel()
    if !card.sending { await forget(recordId) }
  }

  private func forget(_ recordId: String) async {
    guard let card = cards.removeValue(forKey: recordId), let sender = card.sender else { return }
    // A renewal replaced the care token it was registered with.
    let current = (try? store.currentSession()).flatMap { $0.0.binding == card.binding ? $0 : nil }
    let (session, token) = current ?? (sender.session, sender.token)
    _ = await client.send("DELETE", Self.path(recordId), session: session, token: token)
  }

  /// Whether a card the app asks for may start. One the API could end by push, and that's gone now, may have ended while
  /// the app was closed, and the app's saved rows still say it's running until its first sync: the API is asked first.
  func mayStart(_ recordId: String) async -> Bool {
    guard (try? store.state())?.pushedCards?.contains(recordId) == true else { return true }
    guard await client.refreshSnapshot(), let snapshot = (try? store.state())?.snapshot else { return false }
    return snapshot.running.contains { $0.recordId == recordId }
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
      guard (try? await sleep(delay)) != nil else { return }
      await self?.retry(recordId)
    }
  }

  private func retry(_ recordId: String) async {
    cards[recordId]?.retry = nil
    await register(recordId)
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

  /// After a Lock Screen tap has gone, while iOS still lets the app run: the feed's Start is on the API by now.
  static func tapSent(_ recordId: String) async {
    watch()
    await BabyLiveActivityRegistrar.shared.register(recordId)
  }

  private static func follow(_ activity: Activity<BabyTimerAttributes>) {
    let card = activity.attributes, recordId = card.recordId
    let binding = BabyCareBinding(spaceId: card.spaceId, childId: card.childId, generation: card.generation)
    let tokens = Task {
      // A card from before this launch may not announce the token it already has.
      if let token = activity.pushToken { await take(token, recordId, binding) }
      for await token in activity.pushTokenUpdates { await take(token, recordId, binding) }
    }
    Task {
      for await state in activity.activityStateUpdates where state == .ended || state == .dismissed { break }
      tokens.cancel()
      watched.remove(activity.id)
      guard BabyTimerActivities.activity(for: recordId) == nil else { return }
      await holdingTime { await BabyLiveActivityRegistrar.shared.ended(recordId) }
    }
  }

  private static func take(_ token: Data, _ recordId: String, _ binding: BabyCareBinding) async {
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
