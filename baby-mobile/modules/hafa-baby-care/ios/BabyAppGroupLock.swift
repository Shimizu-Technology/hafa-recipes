import Darwin
import Foundation

/// App Group transactions in the host and extensions use the same suspension protection.
/// The caller and the activity callback never dispatch synchronously to the main queue.
final class BabyLockActivity: @unchecked Sendable {
  private let mutex = NSLock()
  private let started = DispatchSemaphore(value: 0)
  private let finished = DispatchSemaphore(value: 0)
  private var granted = false
  private var expired = false

  func signal(expired: Bool) {
    mutex.withLock {
      if expired { self.expired = true }
      else { granted = true }
    }
    started.signal()
  }

  func run(expired: Bool) {
    signal(expired: expired)
    // Foundation holds the assertion while this callback runs. The synchronous caller
    // retains its own thread/executor and signals only after the descriptor is closed.
    // Expiry asks that caller to unwind. Releasing from the callback would let
    // another process in while the first transaction was still reading or writing.
    if !expired { finished.wait() }
  }

  func waitForGrant() throws {
    guard started.wait(timeout: .now() + .milliseconds(250)) == .success,
      mutex.withLock({ granted && !expired }) else { throw POSIXError(.ECANCELED) }
  }

  func whileValid<T>(_ work: () throws -> T) throws -> T {
    try mutex.withLock {
      if expired { throw POSIXError(.ECANCELED) }
      return try work()
    }
  }

  func end() { finished.signal() }
}

enum BabyAppGroupLock {
  typealias StartActivity = (BabyLockActivity) -> Void
  @TaskLocal private static var currentActivity: BabyLockActivity?

  /// Check between synchronous filesystem or Keychain calls so expiry unwinds through unlock.
  static func checkActivity() throws { try currentActivity?.whileValid {} }

  static func startActivity(_ activity: BabyLockActivity) {
    #if os(iOS)
    ProcessInfo.processInfo.performExpiringActivity(withReason: "Håfa Baby App Group transaction") { expired in
      activity.run(expired: expired)
    }
    #else
    activity.signal(expired: false)
    #endif
  }

  static func withLock<T>(_ url: URL, startActivity: StartActivity = startActivity,
                          _ operation: () throws -> T) throws -> T {
    let descriptor = open(url.path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
    guard descriptor >= 0 else { throw POSIXError(.EIO) }
    let activity = BabyLockActivity()
    defer { activity.end() }
    defer { close(descriptor) }
    startActivity(activity)
    try activity.waitForGrant()
    let deadline = DispatchTime.now() + .milliseconds(250)
    while true {
      let error = try activity.whileValid { flock(descriptor, LOCK_EX | LOCK_NB) == 0 ? 0 : errno }
      if error == 0 { break }
      guard error == EWOULDBLOCK || error == EINTR else { throw POSIXError(.EIO) }
      guard DispatchTime.now() < deadline else { throw POSIXError(.ETIMEDOUT) }
      Thread.sleep(forTimeInterval: 0.005)
    }
    defer { flock(descriptor, LOCK_UN) }
    // Expiry can race flock. In that case release it immediately without entering the transaction.
    return try $currentActivity.withValue(activity) {
      try checkActivity()
      return try operation()
    }
  }
}
