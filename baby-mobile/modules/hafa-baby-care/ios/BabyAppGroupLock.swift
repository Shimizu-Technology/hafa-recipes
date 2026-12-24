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
    var starting = true
  }
  private static let linger = DispatchTimeInterval.milliseconds(350)
  private let mutex = NSLock()
  private let transactions = DispatchGroup()
  private var start: Start
  private var foreground = false
  private var users = 0
  private var activity: Activity?
  private var idleGeneration = 0
  private var lastExpiry: DispatchTime?
  private var retryAfter: DispatchTime?

  init(start: @escaping Start) { self.start = start }

  func installAppProvider(_ start: @escaping Start) {
    mutex.withLock { self.start = start }
  }

  /// UIKit calls this synchronously on willResignActive, before suspension is possible.
  /// Foreground transactions already count, so work crossing the transition gets the same assertion.
  func setForeground(_ foreground: Bool) {
    let request = mutex.withLock {
      self.foreground = foreground
      if foreground { (retryAfter, lastExpiry) = (nil, nil) }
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
      DispatchQueue.global().asyncAfter(deadline: .now() + Self.linger) {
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
    if let retryAfter, .now() < retryAfter { return nil }
    let ticket = Activity()
    activity = ticket
    let start = self.start
    return {
      let starter = pthread_mach_thread_np(pthread_self())
      start({ release in
        let accepted = self.mutex.withLock {
          guard self.activity === ticket else { return false }
          if release == nil { self.activity = nil }
          ticket.release = release
          return true
        }
        if !accepted { release?() }
      }, {
        let (release, inline) = self.mutex.withLock { () -> (Release?, Bool) in
          guard self.activity === ticket else { return (nil, false) }
          self.activity = nil
          let end = ticket.release
          ticket.release = nil
          let now = DispatchTime.now()
          // Refusal and repeated short grants should not make a busy queue hammer the provider.
          if ticket.starting || end == nil || self.lastExpiry.map({ now < $0 + Self.linger }) == true {
            self.retryAfter = now + Self.linger
          }
          self.lastExpiry = now
          return (end, ticket.starting && pthread_mach_thread_np(pthread_self()) == starter)
        }
        // A provider can expire inline, before enter has returned and before flock.
        // That callback cannot wait for the transaction that invoked it. Otherwise,
        // give holders of a granted activity a bounded grace to unlock and close.
        if let release {
          if !inline { _ = self.transactions.wait(timeout: .now() + .milliseconds(250)) }
          release()
        }
      })
      self.mutex.withLock { ticket.starting = false }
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
