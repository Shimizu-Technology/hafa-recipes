import Darwin
import Foundation

/// An assertion is advisory. The same transactions run if iOS refuses it, delivers it late or expires it.
final class BabyLockProtection: @unchecked Sendable {
  typealias Release = @Sendable () -> Void
  typealias Start = @Sendable (@escaping @Sendable (Release?) -> Void, @escaping @Sendable () -> Void) -> Void
  static let shared = BabyLockProtection(start: { granted, expired in
    #if os(iOS)
    // Extensions cannot call UIKit's background task API. The activity lives until the pool releases it.
    ProcessInfo.processInfo.performExpiringActivity(withReason: "Håfa Baby App Group transactions") { isExpired in
      if isExpired { expired(); return }
      let finished = DispatchGroup()
      finished.enter()
      granted { finished.leave() }
      finished.wait()
    }
    #else
    granted(nil)
    #endif
  })

  private final class Activity: @unchecked Sendable {
    var release: Release?
    var expired = false
  }
  private let mutex = NSLock()
  private let transactions = DispatchGroup()
  private var start: Start
  private var foreground = false
  private var users = 0
  private var activity: Activity?
  private var idleGeneration = 0

  init(start: @escaping Start) { self.start = start }

  func installAppProvider(_ start: @escaping Start) {
    mutex.withLock { self.start = start }
  }

  /// UIKit calls this synchronously on willResignActive, before suspension is possible.
  /// Foreground transactions already count, so work crossing the transition gets the same assertion.
  func setForeground(_ foreground: Bool) {
    let request = mutex.withLock {
      self.foreground = foreground
      return reserveActivity(needed: !foreground && users > 0)
    }
    request?()
  }

  func enter(credential: Bool = false) {
    let request = mutex.withLock {
      users += 1
      transactions.enter()
      return reserveActivity(needed: !foreground || credential)
    }
    request?()
  }

  func leave() {
    mutex.withLock {
      users -= 1
      transactions.leave()
      guard users == 0, let activity else { return }
      idleGeneration += 1
      let generation = idleGeneration
      DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(350)) {
        let release = self.mutex.withLock { () -> Release? in
          guard self.users == 0, self.idleGeneration == generation, self.activity === activity else { return nil }
          self.activity = nil
          let end = activity.release
          activity.release = nil
          return end
        }
        release?()
      }
    }
  }

  // Called with mutex held. Reserving before starting prevents concurrent requests.
  private func reserveActivity(needed: Bool) -> (() -> Void)? {
    guard needed, activity == nil else { return nil }
    let ticket = Activity()
    activity = ticket
    let start = self.start
    return {
      start({ release in
        let accepted = self.mutex.withLock {
          guard self.activity === ticket, !ticket.expired else { return false }
          ticket.release = release
          return true
        }
        if !accepted { release?() }
      }, {
        let granted = self.mutex.withLock {
          ticket.expired = true
          return self.activity === ticket && ticket.release != nil
        }
        // Expiration is a second callback. Give current holders a bounded grace to
        // unlock and close before returning it, without unlocking from this thread.
        if granted { _ = self.transactions.wait(timeout: .now() + .milliseconds(250)) }
        let release = self.mutex.withLock {
          let end = ticket.release
          ticket.release = nil
          return end
        }
        release?()
      })
    }
  }
}

public enum BabyAppGroupLock {
  public static func withLock<T>(_ url: URL, credential: Bool = false, wait: Bool = true,
                                _ operation: () throws -> T) throws -> T {
    try withLock(url, protection: .shared, credential: credential, wait: wait, operation)
  }

  static func withLock<T>(_ url: URL, protection: BabyLockProtection, credential: Bool = false,
                          wait: Bool = true, _ operation: () throws -> T) throws -> T {
    let descriptor = open(url.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    protection.enter(credential: credential)
    defer { protection.leave() }
    defer { close(descriptor) }
    // Required transactions keep the kernel wait used by main. Only display-only
    // reads may elect to use cached data when another process is writing.
    while flock(descriptor, LOCK_EX | (wait ? 0 : LOCK_NB)) != 0 {
      let error = errno
      if error != EINTR { throw POSIXError(POSIXErrorCode(rawValue: error) ?? .EIO) }
    }
    defer { flock(descriptor, LOCK_UN) }
    return try operation()
  }
}
