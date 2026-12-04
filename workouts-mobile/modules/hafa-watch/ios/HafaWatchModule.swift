import ExpoModulesCore
import UIKit
@preconcurrency import WatchConnectivity

final class PhoneWatchLink: NSObject, WCSessionDelegate, @unchecked Sendable {
  static let shared = PhoneWatchLink()
  let inbox = WatchInbox(directory: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("hafa-watch/inbox"))
  // All inbox operations use this queue, including JS calls.
  let queue = DispatchQueue(label: "hafa-watch.inbox")
  private let changes = WatchChanges()
  func observe(_ callback: (() -> Void)?) { changes.observe(callback) }
  private var plansURL: URL { inbox.directory.deletingLastPathComponent().appendingPathComponent("outgoing-plans.json") }
  private lazy var publications = WatchPublicationFence(cache: WatchPlanCache(url: plansURL))
  func clearPlans() throws {
    try queue.sync {
      try publications.clear { json in _ = try pushPlans(json) }
    }
  }
  func reservePlans(owner: String, generation: Int) throws -> [String: Int] {
    try queue.sync {
      let previous = publications.context
      let lease = try publications.reserve(owner: owner, generation: generation)
      if publications.context != previous { _ = try? pushPlans(publications.context) }
      return ["epoch": lease.epoch, "sequence": lease.sequence]
    }
  }
  func setPlans(_ json: String, lease: WatchPublicationFence.Lease) throws -> [String: Bool] {
    try queue.sync {
      guard try publications.commit(lease, json: json) else { return ["cached": false, "transportAccepted": false] }
      return ["cached": true, "transportAccepted": (try? pushPlans(publications.context)) ?? false]
    }
  }
  @discardableResult private func pushPlans(_ json: String) throws -> Bool {
    guard WCSession.isSupported() else { return false }
    let session = WCSession.default
    guard session.activationState == .activated, session.isPaired, session.isWatchAppInstalled else { return false }
    func stable(_ raw: String) -> NSDictionary? {
      guard var object = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] else { return nil }
      object.removeValue(forKey: "generated_at")
      return object as NSDictionary
    }
    if let prior = session.applicationContext["plans"] as? String,
       let before = stable(prior), let after = stable(json), before == after { return true }
    try session.updateApplicationContext(["plans": json])
    return true
  }
  func activate() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }
  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    queue.async { try? self.pushPlans(self.publications.context) }
  }
  func sessionWatchStateDidChange(_ session: WCSession) { queue.async { try? self.pushPlans(self.publications.context) } }
  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { session.activate() }
  func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
    guard let json = userInfo["result"] as? String else { return }
    queue.async {
      do {
        let id = try self.inbox.receive(json)
        // Ack only after the atomic durable write. No RN, token or network dependency.
        session.transferUserInfo(["ack": id])
        self.changes.notify()
      } catch { /* Leave the watch outbox intact for a later delivery. */ }
    }
  }
}

public class HafaWatchSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    PhoneWatchLink.shared.activate()
    return true
  }
}

public final class HafaWatchModule: Module {
  // Accessed only on the main queue. UIKit expiry ends the assertion even if JS is suspended.
  private var classSaves: [String: UIBackgroundTaskIdentifier] = [:]
  @MainActor private func endClassSave(_ id: String) {
    guard let task = classSaves.removeValue(forKey: id) else { return }
    UIApplication.shared.endBackgroundTask(task)
  }
  public func definition() -> ModuleDefinition {
    Name("HafaWatch")
    Events("onResults", "onClassSaveExpired")
    AsyncFunction("beginClassSave") { () -> String? in
      MainActor.assumeIsolated {
        guard UIApplication.shared.applicationState == .active else { return nil }
        let id = UUID().uuidString
        let task = UIApplication.shared.beginBackgroundTask(withName: "Save workout class") { [weak self] in
          MainActor.assumeIsolated {
            self?.endClassSave(id)
            self?.sendEvent("onClassSaveExpired", ["id": id])
          }
        }
        guard task != .invalid else { return nil }
        self.classSaves[id] = task
        return id
      }
    }.runOnQueue(.main)
    AsyncFunction("endClassSave") { (id: String) in
      MainActor.assumeIsolated { self.endClassSave(id) }
    }.runOnQueue(.main)
    OnStartObserving { PhoneWatchLink.shared.observe { [weak self] in self?.sendEvent("onResults", [:]) } }
    OnStopObserving { PhoneWatchLink.shared.observe(nil) }
    AsyncFunction("reservePlans") { (owner: String, generation: Int) in
      try PhoneWatchLink.shared.reservePlans(owner: owner, generation: generation)
    }
    AsyncFunction("setPlans") { (json: String, owner: String, generation: Int, epoch: Int, sequence: Int) in
      try PhoneWatchLink.shared.setPlans(json, lease: .init(owner: owner, generation: generation, epoch: epoch, sequence: sequence))
    }
    AsyncFunction("clearPlans") { try PhoneWatchLink.shared.clearPlans() }
    AsyncFunction("purgeResults") { (owner: String, account: String?) in
      try PhoneWatchLink.shared.queue.sync { try PhoneWatchLink.shared.inbox.purge(owner: owner, account: account) }
    }
    AsyncFunction("pendingResults") { () -> [String] in
      try PhoneWatchLink.shared.queue.sync { try PhoneWatchLink.shared.inbox.pending() }
    }
    AsyncFunction("markImported") { (id: String) in
      try PhoneWatchLink.shared.queue.sync { try PhoneWatchLink.shared.inbox.markImported(id) }
    }
  }
}
