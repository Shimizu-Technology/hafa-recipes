import Foundation

public enum BabyVideoBackgroundEvents {
  public static func handle(_ identifier: String, completionHandler: @escaping () -> Void) -> Bool {
    guard identifier == BabyVideoSession.identifier else { return false }
    BabyVideoSession.shared.reconnect(completionHandler)
    return true
  }
}

final class BabyVideoSession: NSObject, URLSessionTaskDelegate {
  typealias PartWriter = @Sendable (FileHandle, Int, Int, URL) throws -> Void

  static let shared = BabyVideoSession()
  static let identifier = (Bundle.main.bundleIdentifier ?? "hafa.baby") + ".video-parts"
  private var files: FileManager { .default }
  private let staging: URL
  private let writePart: PartWriter
  private let testConfiguration: URLSessionConfiguration?
  private let lock = NSLock()
  private let preparation = DispatchQueue(label: "baby.video.parts")
  private var backgroundCompletions: [() -> Void] = []
  // A part's unique body URL also identifies its reservation and eventual task.
  private var reserved: [String: [Int: URL]] = [:]
  private var swept = Set<String>()  // Accessed only on preparation, before this process stages any body for the upload.

  init(staging: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
         .appendingPathComponent("BabyVideoParts", isDirectory: true),
       writePart: PartWriter? = nil, testConfiguration: URLSessionConfiguration? = nil) {
    self.staging = staging
    self.writePart = writePart ?? { try Self.write($0, at: $1, count: $2, to: $3) }
    self.testConfiguration = testConfiguration
    super.init()
  }

  // The system reconnects existing transfers using this identifier, even after JS has restarted.
  private lazy var background: URLSession = {
    if let testConfiguration { return URLSession(configuration: testConfiguration, delegate: self, delegateQueue: nil) }
    let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
    config.sessionSendsLaunchEvents = true
    config.httpMaximumConnectionsPerHost = 3
    config.timeoutIntervalForResource = 7 * 24 * 60 * 60
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.urlCache = nil
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  private lazy var local: URLSession = {
    let config = testConfiguration ?? URLSessionConfiguration.ephemeral
    config.httpMaximumConnectionsPerHost = 3
    config.urlCache = nil
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  private func sessions() -> (URLSession, URLSession) {
    lock.lock()
    defer { lock.unlock() }
    return (background, local)
  }

  func reconnect(_ completion: @escaping () -> Void) {
    lock.lock()
    backgroundCompletions.append(completion)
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
      guard task.state == .running || task.state == .suspended, let part = descriptor(task) else { return nil }
      return ["number": part.number, "sent": Int(task.countOfBytesSent)]
    }
  }

  func enqueue(_ id: String, source: URL, parts: [VideoPart]) async throws {
    guard UUID(uuidString: id) != nil, source.isFileURL else { throw BabyVideoError.unreadable }
    let folder = staging.appendingPathComponent(id, isDirectory: true)
    let batch = lock.withLock {
      var owned = reserved[id] ?? [:]
      let batch = parts.compactMap { part -> (VideoPart, URL)? in
        guard owned[part.number] == nil else { return nil }
        let body = folder.appendingPathComponent("\(part.number)-" + UUID().uuidString)
        owned[part.number] = body
        return (part, body)
      }
      if !batch.isEmpty { reserved[id] = owned }
      return batch
    }
    guard !batch.isEmpty else { return }
    let existing = await tasks(id)
    let activeNumbers = Set(existing.filter { $0.state == .running || $0.state == .suspended }
      .compactMap { descriptor($0)?.number })
    let activeBodies = Set(existing.compactMap { descriptor($0)?.filename })
    let (background, local) = sessions()
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      preparation.async {
        let outcome = Result<Void, Error> {
          var started = Set<URL>()
          defer {
            for (part, body) in batch where !started.contains(body) {
              try? self.files.removeItem(at: body)
              self.release(id, part.number, body)
            }
            self.pruneFolder(id, emptyOnly: true)
          }
          guard batch.contains(where: { self.owns(id, $0.0.number, $0.1) }) else { return }
          let input = try FileHandle(forReadingFrom: source)
          defer { try? input.close() }
          try Self.protectDirectory(self.staging)
          try Self.protectDirectory(folder)
          if !self.swept.contains(id) {
            let remnants = try self.files.contentsOfDirectory(atPath: folder.path).filter { !activeBodies.contains($0) }
            for orphan in remnants { try? self.files.removeItem(at: folder.appendingPathComponent(orphan)) }
            self.swept.insert(id)
          }
          for (part, body) in batch {
            guard !activeNumbers.contains(part.number), self.owns(id, part.number, body) else { continue }
            guard let url = part.url, part.number > 0, part.offset >= 0, part.size > 0 else {
              throw BabyVideoError.prepareFailed
            }
            let localPart = (url.scheme == "http" || url.scheme == "https") && (url.host == "127.0.0.1" || url.host == "localhost")
            guard localPart || (url.scheme == "https" && part.headers == nil) else {
              throw BabyVideoError.prepareFailed
            }
            do {
              try self.writePart(input, part.offset, part.size, body)
            } catch {
              throw BabyVideoError.prepareFailed
            }
            var request = URLRequest(url: url)
            request.httpMethod = "PUT"
            request.allHTTPHeaderFields = part.headers
            self.lock.withLock {
              // Cancel and task creation/resume take the same lock, so the PUT either starts before cancel or never starts.
              guard self.reserved[id]?[part.number] == body else { return }
              let task = (localPart ? local : background).uploadTask(with: request, fromFile: body)
              task.taskDescription = "\(id)/\(part.number)/" + body.lastPathComponent
              started.insert(body)
              task.resume()
            }
          }
        }
        continuation.resume(with: outcome)
      }
    }
  }

  private static func write(_ input: FileHandle, at offset: Int, count: Int, to target: URL) throws {
    guard FileManager.default.createFile(atPath: target.path, contents: nil,
                           attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else {
      throw BabyVideoError.prepareFailed
    }
    let output = try FileHandle(forWritingTo: target)
    defer { try? output.close() }
    try input.seek(toOffset: UInt64(offset))
    var left = count
    while left > 0 {
      let written = try autoreleasepool {
        guard let bytes = try input.read(upToCount: min(left, 1024 * 1024)), !bytes.isEmpty else {
          throw BabyVideoError.unreadable
        }
        try output.write(contentsOf: bytes)
        return bytes.count
      }
      left -= written
    }
  }

  static func protectDirectory(_ directory: URL) throws {
    let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: attributes)
    try FileManager.default.setAttributes(attributes, ofItemAtPath: directory.path)
    #if os(iOS) && !targetEnvironment(simulator)
    let verified = try FileManager.default.attributesOfItem(atPath: directory.path)
    guard verified[.protectionKey] as? FileProtectionType == .completeUntilFirstUserAuthentication else {
      throw BabyVideoError.prepareFailed
    }
    #endif
    var directory = directory, excluded = URLResourceValues()
    excluded.isExcludedFromBackup = true
    try directory.setResourceValues(excluded)
  }

  func cancel(_ id: String) async {
    lock.withLock { reserved[id] = nil }
    for task in await tasks(id) {
      guard let part = descriptor(task) else { continue }
      lock.withLock {
        // A later enqueue has its own body. Leave its tasks alone, even if they arrived during enumeration.
        if reserved[id]?[part.number]?.lastPathComponent != part.filename { task.cancel() }
      }
    }
    if UUID(uuidString: id) != nil { preparation.async { self.pruneFolder(id, emptyOnly: false) } }
  }

  func clearAll() async {
    lock.withLock { reserved.removeAll() }
    let (background, local) = sessions()
    async let running = background.allTasks
    async let testing = local.allTasks
    for task in await running + testing { task.cancel() }
    await withCheckedContinuation { continuation in
      preparation.async {
        for id in (try? self.files.contentsOfDirectory(atPath: self.staging.path)) ?? [] {
          self.pruneFolder(id, emptyOnly: false)
        }
        continuation.resume()
      }
    }
  }

  private func pruneFolder(_ id: String, emptyOnly: Bool) {
    lock.withLock {
      guard reserved[id] == nil else { return }
      let folder = staging.appendingPathComponent(id, isDirectory: true)
      guard !emptyOnly || (try? files.contentsOfDirectory(atPath: folder.path).isEmpty) == true else { return }
      try? files.removeItem(at: folder)
      swept.remove(id)
    }
  }

  private func descriptor(_ task: URLSessionTask) -> (id: String, number: Int, filename: String)? {
    let key = task.taskDescription?.split(separator: "/") ?? []
    guard key.count == 3, UUID(uuidString: String(key[0])) != nil, let number = Int(key[1]) else { return nil }
    return (String(key[0]), number, String(key[2]))
  }

  private func owns(_ id: String, _ number: Int, _ body: URL) -> Bool {
    lock.withLock { reserved[id]?[number] == body }
  }

  private func release(_ id: String, _ number: Int, _ body: URL) {
    lock.withLock {
      guard reserved[id]?[number] == body else { return }
      reserved[id]?[number] = nil
      if reserved[id]?.isEmpty == true { reserved[id] = nil }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let part = descriptor(task) else { return }
    let body = staging.appendingPathComponent(part.id, isDirectory: true).appendingPathComponent(part.filename)
    try? files.removeItem(at: body)
    release(part.id, part.number, body)
    preparation.async { self.pruneFolder(part.id, emptyOnly: true) }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    lock.lock()
    let completions = backgroundCompletions
    backgroundCompletions.removeAll()
    lock.unlock()
    DispatchQueue.main.async { completions.forEach { $0() } }
  }
}
