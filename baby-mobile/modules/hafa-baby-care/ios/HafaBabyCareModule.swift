import ActivityKit
import ExpoModulesCore
import UIKit
import WidgetKit

public final class HafaBabyCareModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HafaBabyCare")
    // Cards already up when the app starts: their push tokens can change.
    OnCreate { Task { await BabyTimerPushTokens.watch() } }
    Function("areActivitiesEnabled") { () -> Bool in ActivityAuthorizationInfo().areActivitiesEnabled }
    Function("reloadWidgets") { WidgetCenter.shared.reloadAllTimelines() }
    AsyncFunction("beginLeaveBackgroundTask") { () async -> String? in await LeaveBackgroundTask.begin() }
    AsyncFunction("endLeaveBackgroundTask") { (id: String) async in await LeaveBackgroundTask.end(id) }

    Function("configureSession") { (token: String, apiBaseURL: String, snapshot: String, owner: String, installation: String) in
      try BabyCareStore.shared.configure(token: token, apiBaseURL: apiBaseURL, snapshot: Data(snapshot.utf8), owner: owner, installation: installation)
      Task { await BabyTimerBackgroundDelivery.shared.reconcile() }
      WidgetCenter.shared.reloadAllTimelines()
    }
    // False when the token is missing or for another account, installation or binding: the app issues one first.
    Function("publishSnapshot") { (snapshot: String, owner: String, installation: String) -> Bool in
      do { try BabyCareStore.shared.publish(Data(snapshot.utf8), owner: owner, installation: installation) } catch BabyCareError.wrongBinding { return false }
      WidgetCenter.shared.reloadAllTimelines()
      return true
    }
    Function("sessionState") { () throws -> [String: Any] in
      let (state, hasToken) = try BabyCareStore.shared.status()
      var result: [String: Any] = [
        "has_token": hasToken,
        "requires_reconnect": BabyCareStore.needsReconnect(state),
        "has_snapshot": state.snapshot != nil,
      ]
      if let identity = state.session?.identity {
        result["owner"] = identity.owner
        result["installation"] = identity.installation
      }
      if let binding = state.session?.binding ?? state.snapshot?.binding {
        result["space_id"] = binding.spaceId
        result["child_id"] = binding.childId
        result["generation"] = binding.generation
      }
      return result
    }
    // This account's taps only. A queue that can't be read throws, so the app never takes it for an empty one.
    Function("pendingTaps") { (owner: String) -> [[String: Any]] in
      try BabyCareStore.shared.pending(owner: owner).map { tap in
        var row: [String: Any] = [
          "id": tap.id, "kind": tap.kind.rawValue, "body": tap.body.foundation, "created_at": tap.createdAt,
          "attempts": tap.attempts, "space_id": tap.spaceId, "child_id": tap.childId, "generation": tap.generation,
        ]
        if let recordId = tap.recordId { row["record_id"] = recordId }
        if let lastError = tap.lastError { row["last_error"] = lastError }
        return row
      }
    }
    // Only the signed-in account's session sends from the app.
    AsyncFunction("flushPending") { (owner: String) async -> [String: Any] in
      if (try? BabyCareStore.shared.pending(owner: owner).contains { $0.backgroundScheduled == true }) == true {
        await BabyTimerBackgroundDelivery.shared.reconcile()
      }
      let result = await BabyCareSyncClient.shared.flushPending(owner: owner)
      if result.sent + result.dropped > 0 || result.reconnect { WidgetCenter.shared.reloadAllTimelines() }
      // A token the API revoked while sending (the family may be gone): the feed cards go too, not only the widget.
      if result.reconnect, BabyTimerPlan.revoked(try? BabyCareStore.shared.state()) { await BabyTimerActivities.endAll() }
      return ["sent": result.sent, "dropped": result.dropped, "reconnect": result.reconnect, "remaining": result.remaining]
    }
    Function("purgeSpace") { (spaceId: String, keepGeneration: Int?, owner: String) -> Int in
      let dropped = try BabyCareStore.shared.purge(spaceId: spaceId, keepGeneration: keepGeneration, owner: owner)
      Task { await BabyTimerBackgroundDelivery.shared.reconcile() }
      WidgetCenter.shared.reloadAllTimelines()
      // That family's feed timers go from the Lock Screen at once too.
      Task { await BabyTimerActivities.endWhere { $0.spaceId == spaceId && $0.generation != keepGeneration } }
      return dropped
    }
    // Another account's session, queue or taps go; `evicted` if anything did, and the token taken off the phone, which the
    // app revokes with itself (#936): the API won't let the account signed in now revoke another's.
    // Every step runs even if one fails: whatever of theirs was here, the widgets redraw and the cards end, and a token
    // already off the phone comes back to be revoked. `failed` says a step didn't, so the next adopt tries again.
    Function("evictForeign") { (owner: String) -> [String: Any] in
      let (evicted, token, failure) = try BabyCareStore.shared.evict(owner: owner)
      if evicted {
        Task { await BabyTimerBackgroundDelivery.shared.reconcile() }
        WidgetCenter.shared.reloadAllTimelines()
        // Another account's feed timers go from the Lock Screen at once too.
        Task { await BabyTimerActivities.endAll() }
      }
      var result: [String: Any] = ["evicted": evicted, "failed": failure != nil]
      if let token { result["token"] = token }
      return result
    }
    // The feeds this phone started that are running, from the app's rows after every change: activities start, update
    // or end to match. A feed with a tap from here the app's rows don't have yet (held for Undo, unsent, or sent moments
    // ago) keeps its activity as this phone drew it.
    // True when every card it asked for started; false asks the app to send the list again next time.
    AsyncFunction("reconcileFeedActivities") { (desired: String) async -> Bool in
      await BabyTimerActivities.reconcile(BabyTimerDesired.decode(Data(desired.utf8)))
    }
    // After a sync the API answered: a card whose push token it hasn't taken yet is sent again, as often as its wait allows.
    Function("registerFeedCards") { _ = Task { await BabyTimerPushTokens.watch() } }
    // The signed-in session's feed taps from the widget and Lock Screen: queued, or sent in the last few minutes. The
    // app's Done and Switch check them, so a feed stopped from the Lock Screen isn't finished twice.
    // A queue that can't be read throws, so the app never takes "couldn't check" for "no Stop".
    Function("feedChanges") { (owner: String, wait: Bool?) -> [[String: Any]] in
      try BabyCareStore.shared.feedChanges(owner: owner, wait: wait ?? true)
    }
    Function("feedTaps") { () -> [[String: Any]] in
      try BabyCareStore.shared.feedTaps().map { ["record_id": $0.recordId, "action": $0.action, "queued": $0.queued] }
    }
    Function("dropSession") { (owner: String) in
      let child = (try? BabyCareStore.shared.state())?.session.flatMap { $0.identity.owner == owner ? $0.binding.childId : nil }
      try BabyCareStore.shared.dropSession(owner: owner)
      Task { await BabyTimerBackgroundDelivery.shared.reconcile() }
      WidgetCenter.shared.reloadAllTimelines()
      // The removed baby's feed timer goes too.
      if let child { Task { await BabyTimerActivities.endWhere { $0.childId == child } } }
    }
    Function("discardTaps") { (ids: [String], owner: String) -> Int in
      let dropped = try BabyCareStore.shared.discard(ids, owner: owner)
      if dropped > 0 {
        Task { await BabyTimerBackgroundDelivery.shared.reconcile() }
        WidgetCenter.shared.reloadAllTimelines()
      }
      return dropped
    }
    // The token it took off the phone, which the app revokes with itself (#936), or nil when there was none.
    Function("clearSession") { () -> String? in
      // Sign-out and erase end every feed timer at once (design section 3). The store is cleared first, so a reconcile
      // resuming meanwhile finds no session and starts nothing; the cards end after, whether or not the clear succeeded.
      defer {
        Task { await BabyTimerBackgroundDelivery.shared.reconcile() }
        Task { await BabyTimerActivities.endAll() }
      }
      let token = try BabyCareStore.shared.clearSession()
      WidgetCenter.shared.reloadAllTimelines()
      return token
    }
  }
}

@MainActor
private enum LeaveBackgroundTask {
  private static var active: [String: UIBackgroundTaskIdentifier] = [:]

  static func begin() -> String? {
    let id = UUID().uuidString
    let task = UIApplication.shared.beginBackgroundTask(withName: "Håfa Baby leave sync") {
      MainActor.assumeIsolated { end(id) }
    }
    guard task != .invalid else { return nil }
    active[id] = task
    return id
  }

  static func end(_ id: String) {
    if let task = active.removeValue(forKey: id) { UIApplication.shared.endBackgroundTask(task) }
  }
}

public final class BabyTimerBackgroundSubscriber: ExpoAppDelegateSubscriber {
  @MainActor
  @objc
  public func application(_ application: UIApplication,
                          didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    let protection = BabyLockProtection.shared
    protection.installAppProvider { granted, expired in
      // UIKit documents that begin/end may be called off main. Expiration itself arrives on main.
      let id = application.beginBackgroundTask(withName: "Håfa Baby App Group transactions") { expired() }
      if id == .invalid { granted(nil) }
      else { granted { application.endBackgroundTask(id) } }
    }
    protection.setForeground(application.applicationState == .active)
    return true
  }

  @MainActor
  @objc
  public func applicationWillResignActive(_ application: UIApplication) {
    BabyLockProtection.shared.setForeground(false)
  }

  @MainActor
  @objc
  public func applicationDidBecomeActive(_ application: UIApplication) {
    BabyLockProtection.shared.setForeground(true)
  }

  @MainActor
  @objc
  public func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                          completionHandler: @escaping () -> Void) {
    guard identifier == BabyTimerBackgroundDelivery.identifier else { return completionHandler() }
    BabyTimerBackgroundDelivery.shared.reconnect(completionHandler)
  }
}
