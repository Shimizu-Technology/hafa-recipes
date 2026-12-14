import ExpoModulesCore
import Foundation

public final class HafaBabyShareModule: Module {
  private let group = "group.com.shimizutechnology.hafababy"
  private let photos = BabyPhotoSelection()
  private let storageLock = NSLock()
  private var storage: BabyShareStore?

  private func store() throws -> BabyShareStore {
    storageLock.lock(); defer { storageLock.unlock() }
    if let storage { return storage }
    guard let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
      let defaults = UserDefaults(suiteName: group) else { throw BabyShareStore.Failure.unavailable }
    let value = BabyShareStore(container: root, defaults: defaults)
    storage = value; return value
  }

  private func safely<T>(_ work: () throws -> T) throws -> T {
    do { return try work() }
    catch { throw NSError(domain: "HafaBabyShare", code: 1,
      userInfo: [NSLocalizedDescriptionKey: "Your shared source needs another attempt."]) }
  }

  public func definition() -> ModuleDefinition {
    Name("HafaBabyShare")
    AsyncFunction("pickPhotos") { (token: String, promise: Promise) in
      if !self.photos.open(from: self.appContext?.utilities?.currentViewController(), token: token,
                           finish: { promise.resolve($0) }) {
        promise.reject("ERR_PHOTOS_BUSY", "Please reopen Photos.")
      }
    }.runOnQueue(DispatchQueue.main)
    AsyncFunction("preparePhoto") { (token: String, index: Int, promise: Promise) in
      self.photos.export(token, index: index) { promise.resolve($0) }
    }.runOnQueue(DispatchQueue.main)
    AsyncFunction("closePhotos") { (token: String) in
      self.photos.close(token)
    }.runOnQueue(DispatchQueue.main)
    AsyncFunction("noteSignedIn") { () throws in try self.safely { try self.store().noteSignedIn() } }
    AsyncFunction("pending") { () throws -> [String: Any]? in try self.safely { try self.snapshot() } }
    Function("acknowledge") { (token: String) throws -> Bool in try self.safely { try self.store().acknowledge(token) } }
    Function("clear") { (keepWaiting: Bool?, recoveringOwner: String?) throws in
      DispatchQueue.main.async { self.photos.reset() }
      try self.safely { _ = try BabyShareSession.disable(storage: self.store(), preserveUnassigned: keepWaiting ?? false, recoveringOwner: recoveringOwner) }
    }
    AsyncFunction("suspendSession") { () async throws in
      await MainActor.run { self.photos.reset() }
      try await BabyShareSession.clear(storage: self.store(), lapse: true)
    }
    AsyncFunction("clearSession") { (preserveUnassigned: Bool?) async throws in
      await MainActor.run { self.photos.reset() }
      try await BabyShareSession.clear(storage: self.store(), preserveUnassigned: preserveUnassigned ?? false)
    }
    AsyncFunction("sessionOwner") { () throws -> String? in
      try self.store().locked { try BabyShareSession.read()?["scope"] as? String }
    }
    AsyncFunction("removalShareCount") { () throws -> Int in try self.safely { try self.store().removalCount() } }
    AsyncFunction("waitingShareCount") { () throws -> Int in try self.safely { try self.store().unassignedCount() } }
    AsyncFunction("waitingShares") { (owner: String) throws -> [[String: Any]] in
      try self.safely { try self.store().unassigned(owner: owner).map(BabySharePayload.summary) }
    }
    AsyncFunction("claimShare") { (token: String, owner: String, generation: Int) throws -> String in
      try self.safely { try self.store().claim(token, owner: owner, generation: generation).rawValue }
    }
    AsyncFunction("blockShare") { (token: String, reason: String) throws -> Bool in try self.safely { try self.store().block(token, reason: reason) } }
    AsyncFunction("blockedShares") { (owner: String) throws -> [[String: Any]] in
      try self.safely { try self.store().blocked(owner: owner).map(BabySharePayload.summary) }
    }
    AsyncFunction("removeBlockedShare") { (token: String, owner: String) throws -> Bool in
      try self.safely { try self.store().removeBlocked(token, owner: owner) }
    }
    AsyncFunction("returnClaim") { (token: String, owner: String) throws -> Bool in
      try self.safely { try self.store().returnClaim(token, owner: owner) }
    }
    AsyncFunction("discardShare") { (token: String) throws -> Bool in try self.safely { try self.store().discard(token) } }
    AsyncFunction("installationId") { () throws -> String in
      try self.store().locked {
        guard let defaults = UserDefaults(suiteName: self.group) else { throw BabyShareStore.Failure.unavailable }
        let key = "baby.share.installation.v1"
        let id = defaults.string(forKey: key) ?? UUID().uuidString
        defaults.set(id, forKey: key); defaults.synchronize(); return id
      }
    }
    AsyncFunction("configureSession") { (token: String, base: String, expires: String, owner: String, generation: Int, automaticEpoch: Int?, destination: String?) throws in
      try BabyShareSession.configure(storage: self.store(), token: token, base: base, expires: expires, owner: owner, generation: generation, automaticEpoch: automaticEpoch ?? 0, destination: destination)
    }
    AsyncFunction("publishCategories") { (items: [[String: String]], owner: String, generation: Int, destination: String?) throws in
      try self.safely { try BabyShareSession.publishCategories(storage: self.store(), items, owner: owner, generation: generation, destination: destination) }
    }
  }

  private func snapshot() throws -> [String: Any]? { try BabySharePayload.next(store()) }
}
