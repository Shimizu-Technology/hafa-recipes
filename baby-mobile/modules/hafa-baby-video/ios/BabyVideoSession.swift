import Foundation
import UIKit

public enum BabyVideoBackgroundEvents {
  public static func handle(_ identifier: String, completionHandler: @escaping () -> Void) -> Bool {
    guard identifier == BabyVideoSession.identifier else { return false }
    BabyVideoSession.shared.reconnect(completionHandler)
    return true
  }
}

final class BabyVideoSession: NSObject, URLSessionTaskDelegate {
  static let shared = BabyVideoSession()
  static let identifier = (Bundle.main.bundleIdentifier ?? "hafa.baby") + ".video-parts"
  private var files: FileManager { .default }
  private let staging = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("BabyVideoParts", isDirectory: true)
  private let lock = NSLock()
  private let preparation = DispatchQueue(label: "baby.video.parts")
  private var backgroundCompletion: (() -> Void)?

  // The system reconnects existing transfers using this identifier, even after JS has restarted.
  private lazy var background: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
    config.sessionSendsLaunchEvents = true
    config.httpMaximumConnectionsPerHost = 3
    config.timeoutIntervalForResource = 7 * 24 * 60 * 60
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  private lazy var local: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpMaximumConnectionsPerHost = 3
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  private func sessions() -> (URLSession, URLSession) {
    lock.lock()
    defer { lock.unlock() }
    return (background, local)
  }

  func reconnect(_ completion: @escaping () -> Void) {
    lock.lock()
    backgroundCompletion = completion
    _ = background
    lock.unlock()
  }

  private func tasks(_ id: String) async -> [URLSessionTask] {
    let (background, local) = sessions()
    async let stored = background.allTasks
    async let testing = local.allTasks
    return await (stored + testing).filter { $0.taskDescription?.hasPrefix(id + "/") == true }
  }

  func parts(_ id: String) async -> [[String: Int]] {
    await tasks(id).compactMap { task in
      let key = task.taskDescription?.split(separator: "/") ?? []
      guard key.count == 3, let number = Int(key[1]) else { return nil }
      return ["number": number, "sent": Int(task.countOfBytesSent)]
    }
  }

  func enqueue(_ id: String, source: URL, parts: [VideoPart]) async throws {
    guard UUID(uuidString: id) != nil, source.isFileURL else { throw BabyVideoError.unreadable }
    let active = await tasks(id).compactMap { $0.taskDescription?.split(separator: "/").last.map(String.init) }
    let activeNumbers = Set(active.compactMap { $0.split(separator: "-").first.flatMap { Int($0) } })
    let (background, local) = sessions()
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      preparation.async {
        do {
          let input = try FileHandle(forReadingFrom: source)
          defer { try? input.close() }
          let folder = self.staging.appendingPathComponent(id, isDirectory: true)
          try self.files.createDirectory(at: folder, withIntermediateDirectories: true,
                                         attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
          var excluded = URLResourceValues()
          excluded.isExcludedFromBackup = true
          var staging = self.staging
          try staging.setResourceValues(excluded)
          let incomplete = try self.files.contentsOfDirectory(atPath: folder.path).filter { !active.contains($0) }
          for orphan in incomplete { try? self.files.removeItem(at: folder.appendingPathComponent(orphan)) }
          for part in parts {
            if activeNumbers.contains(part.number) { continue }
            guard let url = part.url, part.number > 0, part.offset >= 0, part.size > 0 else {
              throw BabyVideoError.prepareFailed
            }
            let localPart = url.host == "127.0.0.1" || url.host == "localhost"
            guard localPart || (url.scheme == "https" && part.headers == nil) else {
              throw BabyVideoError.prepareFailed
            }
            // Each task owns a uniquely named file. A callback from a previous task can only remove its own file.
            let body = folder.appendingPathComponent("\(part.number)-" + UUID().uuidString)
            do {
              try self.write(input, at: part.offset, count: part.size, to: body)
            } catch {
              try? self.files.removeItem(at: body)
              throw BabyVideoError.prepareFailed
            }
            var request = URLRequest(url: url)
            request.httpMethod = "PUT"
            request.allHTTPHeaderFields = part.headers
            let task = (localPart ? local : background).uploadTask(with: request, fromFile: body)
            // The description survives a relaunch and ties progress and cleanup back to the upload and its part.
            task.taskDescription = "\(id)/\(part.number)/" + body.lastPathComponent
            task.resume()
          }
          continuation.resume()
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private func write(_ input: FileHandle, at offset: Int, count: Int, to target: URL) throws {
    guard files.createFile(atPath: target.path, contents: nil,
                           attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else {
      throw BabyVideoError.prepareFailed
    }
    let output = try FileHandle(forWritingTo: target)
    defer { try? output.close() }
    try input.seek(toOffset: UInt64(offset))
    var left = count
    while left > 0 {
      guard let bytes = try input.read(upToCount: min(left, 1024 * 1024)), !bytes.isEmpty else {
        throw BabyVideoError.unreadable
      }
      try output.write(contentsOf: bytes)
      left -= bytes.count
    }
  }

  func cancel(_ id: String) async {
    for task in await tasks(id) { task.cancel() }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let key = task.taskDescription?.split(separator: "/") ?? []
    guard key.count == 3, UUID(uuidString: String(key[0])) != nil else { return }
    try? files.removeItem(at: staging.appendingPathComponent(String(key[0])).appendingPathComponent(String(key[2])))
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    lock.lock()
    let completion = backgroundCompletion
    backgroundCompletion = nil
    lock.unlock()
    DispatchQueue.main.async { completion?() }
  }
}
