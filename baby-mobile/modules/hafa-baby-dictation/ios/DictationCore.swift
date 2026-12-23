import Foundation

// Everything here is Foundation only, so plugins/baby-dictation.test.mjs compiles and runs it on the Mac
// (plugins/__tests__/BabyDictationTests.swift). DictationAudio.swift joins it to the microphone on a phone.

// MARK: - Levels and when to roll

/// The average power of one buffer, in dBFS (-160 for silence).
func dictationLevel(_ samples: UnsafeBufferPointer<Float>) -> Float {
  guard !samples.isEmpty else { return -160 }
  var sum: Float = 0
  for sample in samples { sum += sample * sample }
  let rms = (sum / Float(samples.count)).squareRoot()
  return rms > 0 ? max(-160, 20 * log10(rms)) : -160
}

/**
 When the open part rolls into a new file. After `after` seconds it rolls at the first pause: half a second well under
 this room's usual level (its 10th percentile over the last 30 s, where speech stands at least 10 dB clear of it), or
 plain silence. With no pause by `force` it takes the quietest moment of the last ten seconds; by `last` it rolls anyway.
 The roll happens between two buffers, so no sound falls between files.
 */
struct RollPlanner {
  static let after: Double = 180, force: Double = 300, last: Double = 330
  static let silence: Float = -50
  static let room: Double = 30, pause: Double = 0.5, quietest: Double = 10

  private var history: [(db: Float, seconds: Double)] = []
  private var span: Double = 0

  mutating func reset() { history.removeAll(); span = 0 }

  mutating func add(db: Float, seconds: Double) {
    history.append((db, seconds))
    span += seconds
    while let first = history.first, span - first.seconds >= Self.room {
      span -= first.seconds
      history.removeFirst()
    }
  }

  func due(partSeconds: Double) -> Bool {
    if partSeconds >= Self.last { return true }
    guard partSeconds >= Self.after, let newest = history.last else { return false }
    let sorted = history.map(\.db).sorted()
    let floor = sorted[Int(Double(sorted.count - 1) * 0.1)], top = sorted[Int(Double(sorted.count - 1) * 0.9)]
    let clear = top - floor >= 10
    func quiet(_ db: Float) -> Bool { db < Self.silence || (clear && db <= floor + 6) }
    var tail = 0.0
    for entry in history.reversed() {
      guard quiet(entry.db) else { break }
      tail += entry.seconds
      if tail >= Self.pause { return true }
    }
    guard partSeconds >= Self.force else { return false }
    var window = 0.0, lowest = Float.greatestFiniteMagnitude
    for entry in history.reversed() {
      lowest = min(lowest, entry.db)
      window += entry.seconds
      if window >= Self.quietest { break }
    }
    return newest.db <= lowest + 1
  }
}

// MARK: - The recorder

/// One buffer of mono audio, already in the file's format. `payload` is the AVAudioPCMBuffer on a phone.
struct DictationBuffer {
  let frames: Int
  let sampleRate: Double
  let db: Float
  let payload: AnyObject?
  var seconds: Double { sampleRate > 0 ? Double(frames) / sampleRate : 0 }
}

/// The microphone. `start` sets up and takes the audio session; `stop` stops and gives it back so other audio resumes.
protocol DictationInput: AnyObject {
  func start(_ deliver: @escaping (DictationBuffer) -> Void) throws
  func stop()
}

/// One part's file. After `close` it's complete on disk: its index is written.
protocol DictationPartFile: AnyObject {
  func write(_ buffer: DictationBuffer) throws
  func close()
}

/// A finished, complete part. `sequence` only ever grows in this run of the app, so parts sort in the order she spoke.
struct DictationPart: Equatable {
  let name: String
  let sequence: Int
  let seconds: Double
  /// Rolled on, or resumed after Pause, without her stopping: one recording to her.
  let continues: Bool
}

enum DictationStopReason: String {
  case interrupted, background, route, reset, stalled, error, disk
}

enum DictationFailure: Error, Equatable {
  case busy, diskFull, startFailed
}

/// Something outside her control. None of these ever starts the microphone: only `start` and `resume` do.
enum DictationSystemEvent: Equatable {
  case interruptionBegan, interruptionEnded, routeChanged, configurationChanged, mediaReset, background
}

protocol DictationRecorderEvents: AnyObject {
  /// A part rolled while she keeps talking.
  func rolled(_ part: DictationPart)
  /// At most five times a second while recording: the level of the latest buffer and the seconds recorded so far.
  func level(db: Float, seconds: Double)
  /// The system stopped her recording. Every part so far is complete on disk.
  func stopped(_ reason: DictationStopReason, parts: [DictationPart])
}

/**
 The recording's state, one serial queue's worth: the caller runs every method and every delivered buffer on the same
 queue. A recording is everything from `start` to `stop` (or a system stop, or `discard`), across Pause and rolls.
 */
final class DictationRecorder {
  enum State: String { case idle, recording, paused }

  /// Seconds without a buffer, while recording, before the microphone counts as gone.
  static let stallSeconds: Double = 1.5
  /// System notices this soon after starting are the start itself (the session and route settling), not a change.
  static let settleSeconds: Double = 1.0
  static let levelInterval: Double = 0.2

  private(set) var state = State.idle
  private(set) var parts: [DictationPart] = []
  private(set) var seconds: Double = 0

  private let input: DictationInput
  private let folder: DictationFolder
  private let makeFile: (URL) throws -> DictationPartFile
  private let clock: () -> Double
  private weak var events: DictationRecorderEvents?

  private var open: (file: DictationPartFile, name: String, seconds: Double, continues: Bool)?
  private var planner = RollPlanner()
  private var continuing = false
  private var sinceLevel: Double = 0
  private var startedAt: Double = 0
  private var lastBuffer: Double = 0
  private static var sequence = 0
  /// Bumped at every start and stop, so a buffer from an earlier start can't land in a later file.
  private var generation = 0

  init(input: DictationInput, folder: DictationFolder, events: DictationRecorderEvents?, clock: @escaping () -> Double,
       makeFile: @escaping (URL) throws -> DictationPartFile) {
    self.input = input
    self.folder = folder
    self.events = events
    self.clock = clock
    self.makeFile = makeFile
  }

  /// The names of every file this recording holds, open one included, for a sweep to leave alone.
  var held: Set<String> { Set(parts.map(\.name) + (open.map { [$0.name] } ?? [])) }

  func start() throws {
    guard state == .idle else { throw DictationFailure.busy }
    parts = []
    seconds = 0
    continuing = false
    try begin()
  }

  func resume() throws {
    guard state == .paused else { throw DictationFailure.busy }
    try begin()
  }

  private func begin() throws {
    guard folder.hasRoom() else { throw DictationFailure.diskFull }
    planner.reset()
    try openPart()
    generation += 1
    let current = generation
    do {
      try input.start { [weak self] buffer in self?.receive(buffer, generation: current) }
    } catch {
      scrapOpen()
      generation += 1
      throw DictationFailure.startFailed
    }
    startedAt = clock()
    lastBuffer = startedAt
    sinceLevel = 0
    state = .recording
  }

  private func openPart() throws {
    let url = folder.newPart()
    do {
      open = (try makeFile(url), url.lastPathComponent, 0, continuing)
    } catch {
      try? FileManager.default.removeItem(at: url)
      throw folder.hasRoom() ? DictationFailure.startFailed : DictationFailure.diskFull
    }
    continuing = true
  }

  /// Closes the open part. One with no sound in it is deleted instead of kept.
  private func closePart() {
    guard let part = open else { return }
    open = nil
    part.file.close()
    if part.seconds > 0 {
      Self.sequence += 1
      parts.append(DictationPart(name: part.name, sequence: Self.sequence, seconds: part.seconds, continues: part.continues))
    } else {
      folder.remove([part.name])
    }
  }

  private func scrapOpen() {
    guard let part = open else { return }
    open = nil
    part.file.close()
    folder.remove([part.name])
  }

  func receive(_ buffer: DictationBuffer, generation: Int? = nil) {
    guard state == .recording, generation == nil || generation == self.generation, var part = open else { return }
    do {
      try part.file.write(buffer)
    } catch {
      return systemStop(folder.hasRoom() ? .error : .disk)
    }
    lastBuffer = clock()
    part.seconds += buffer.seconds
    open = part
    seconds += buffer.seconds
    planner.add(db: buffer.db, seconds: buffer.seconds)
    sinceLevel += buffer.seconds
    if sinceLevel >= Self.levelInterval {
      sinceLevel = 0
      events?.level(db: buffer.db, seconds: seconds)
    }
    if planner.due(partSeconds: part.seconds) { roll() }
  }

  /// Between two buffers: the one just written ends this file, the next one starts the new file.
  private func roll() {
    closePart()
    planner.reset()
    if let part = parts.last { events?.rolled(part) }
    do { try openPart() } catch { systemStop(folder.hasRoom() ? .error : .disk) }
  }

  /// Pause: the microphone stops and the part so far is written out in full. Only `resume` starts it again.
  @discardableResult
  func pause() -> [DictationPart] {
    guard state == .recording else { return parts }
    halt()
    state = .paused
    return parts
  }

  /// Done, Send now or Stop: every part, complete. The recording is over.
  @discardableResult
  func stop() -> [DictationPart] {
    if state == .recording { halt() }
    state = .idle
    return parts
  }

  /// Cancel: the microphone stops and every file of this recording is deleted.
  func discard() {
    if state == .recording { generation += 1; input.stop() }
    scrapOpen()
    folder.remove(parts.map(\.name))
    parts = []
    seconds = 0
    state = .idle
  }

  private func halt() {
    generation += 1
    input.stop()
    closePart()
  }

  private func systemStop(_ reason: DictationStopReason) {
    guard state == .recording else { return }
    halt()
    state = .idle
    events?.stopped(reason, parts: parts)
  }

  func handle(_ event: DictationSystemEvent) {
    switch event {
    // The end of a call or of Siri never starts the microphone again, whatever the system suggests.
    case .interruptionEnded: return
    case .interruptionBegan:
      // Paused, nothing is open: it stays paused.
      systemStop(.interrupted)
    case .background: systemStop(.background)
    case .mediaReset: systemStop(.reset)
    case .routeChanged, .configurationChanged:
      guard clock() - startedAt >= Self.settleSeconds else { return }
      systemStop(.route)
    }
  }

  /// Run every half second: a microphone that has gone quiet at the hardware (no buffers at all) is stopped and kept.
  func check() {
    guard state == .recording, clock() - lastBuffer >= Self.stallSeconds else { return }
    systemStop(.stalled)
  }
}

// MARK: - Files

/**
 The one folder dictation audio lives in: Library/Caches/HafaBabyDictation, never the App Group. Caches isn't backed up,
 and the folder is also marked excluded. Its files stay readable for a moment after the phone locks, so a part being
 closed as the screen goes dark is still written out in full.
 */
final class DictationFolder {
  /// Below this much free space recording doesn't start, and a recording in progress stops and keeps what it has.
  static let minimumFree: Int64 = 100 * 1024 * 1024

  let root: URL
  private let free: () -> Int64?

  init(root: URL, free: @escaping () -> Int64? = { nil }) {
    self.root = root
    self.free = free
  }

  var uploads: URL { root.appendingPathComponent("uploads", isDirectory: true) }

  func prepare() throws {
    let files = FileManager.default
    try files.createDirectory(at: uploads, withIntermediateDirectories: true)
    var root = self.root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    #if os(iOS)
    for folder in [self.root, uploads] {
      try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: folder.path)
    }
    #endif
  }

  func hasRoom() -> Bool { (free() ?? .max) >= Self.minimumFree }

  func newPart() -> URL { root.appendingPathComponent("part-\(UUID().uuidString).m4a") }

  /// Only a name this folder gave out: never a path, never anything outside it.
  func url(named name: String) -> URL? {
    guard name.range(of: "^part-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\\.m4a$", options: .regularExpression) != nil
    else { return nil }
    return root.appendingPathComponent(name)
  }

  func remove(_ names: [String]) {
    for name in names { if let url = url(named: name) { try? FileManager.default.removeItem(at: url) } }
  }

  /// Every part not named in `keep`, and every upload body not in flight, goes.
  func sweep(keep: Set<String>, sending: Set<String> = []) {
    let files = FileManager.default
    for url in (try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] where url.lastPathComponent != "uploads" {
      if !keep.contains(url.lastPathComponent) { try? files.removeItem(at: url) }
    }
    for url in (try? files.contentsOfDirectory(at: uploads, includingPropertiesForKeys: nil)) ?? [] {
      if !sending.contains(url.lastPathComponent) { try? files.removeItem(at: url) }
    }
  }

  func wipe() { try? FileManager.default.removeItem(at: root) }
}

// MARK: - Upload

/// The request body, streamed from the part in small pieces: the whole recording is never in memory.
enum DictationMultipart {
  static let chunk = 64 * 1024

  static func write(part: URL, name: String, fields: [(String, String)], boundary: String, to body: URL) throws {
    let files = FileManager.default
    guard files.createFile(atPath: body.path, contents: nil) else { throw CocoaError(.fileWriteUnknown) }
    #if os(iOS)
    try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: body.path)
    #endif
    let output = try FileHandle(forWritingTo: body)
    defer { try? output.close() }
    var head = ""
    for (key, value) in fields {
      head += "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n"
    }
    head += "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: audio/mp4\r\n\r\n"
    try output.write(contentsOf: Data(head.utf8))
    let input = try FileHandle(forReadingFrom: part)
    defer { try? input.close() }
    while let data = try input.read(upToCount: chunk), !data.isEmpty {
      try output.write(contentsOf: data)
    }
    try output.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
  }
}

enum DictationUploadError: Error, Equatable {
  case cancelled, timedOut, unreadable
  case network(String)
}

struct DictationReply: Equatable {
  let status: Int
  let body: String
  let headers: [String: String]
}

/**
 Sends one part. Its own ephemeral URLSession: no cookies, no cache, no stored credentials; the token is in this one
 request's headers and nowhere else. The body is a file in the folder's uploads/, deleted whatever happens. A time limit
 that counts from the start and cancels the request when it runs out, and a Cancel that works before the request has
 even started.
 */
final class DictationUploader: NSObject, URLSessionTaskDelegate {
  private let folder: DictationFolder
  private let lock = NSLock()
  private var tasks: [String: URLSessionTask] = [:]
  private var progress: [Int: (Int64, Int64) -> Void] = [:]
  private var cancelled: Set<String> = []
  private var bodies: [String: String] = [:]
  private lazy var session: URLSession = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
  private let configuration: URLSessionConfiguration

  init(folder: DictationFolder, protocols: [AnyClass] = []) {
    self.folder = folder
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.waitsForConnectivity = false
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    if !protocols.isEmpty { configuration.protocolClasses = protocols }
    self.configuration = configuration
  }

  /// The upload bodies in flight, for a sweep to leave alone.
  var sending: Set<String> { lock.withLock { Set(bodies.values) } }

  func cancel(_ id: String) {
    let task: URLSessionTask? = lock.withLock {
      cancelled.insert(id)
      return tasks[id]
    }
    task?.cancel()
  }

  func cancelAll() {
    let all: [URLSessionTask] = lock.withLock {
      cancelled.formUnion(tasks.keys)
      return Array(tasks.values)
    }
    all.forEach { $0.cancel() }
  }

  private func isCancelled(_ id: String) -> Bool { lock.withLock { cancelled.contains(id) } }

  func upload(id: String, to url: URL, part: URL, fields: [(String, String)], headers: [String: String], timeout: TimeInterval,
              onProgress: @escaping (Int64, Int64) -> Void) async throws -> DictationReply {
    defer { _ = lock.withLock { cancelled.remove(id) } }
    guard !isCancelled(id) else { throw DictationUploadError.cancelled }
    guard FileManager.default.isReadableFile(atPath: part.path) else { throw DictationUploadError.unreadable }
    let boundary = "HafaBaby-\(UUID().uuidString)", bodyName = "\(UUID().uuidString).body"
    let body = folder.uploads.appendingPathComponent(bodyName)
    lock.withLock { bodies[id] = bodyName }
    defer {
      try? FileManager.default.removeItem(at: body)
      _ = lock.withLock { bodies.removeValue(forKey: id) }
    }
    do {
      try DictationMultipart.write(part: part, name: part.lastPathComponent, fields: fields, boundary: boundary, to: body)
    } catch {
      throw DictationUploadError.unreadable
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
    request.httpMethod = "POST"
    for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
    request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    let timedOut = Flag()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<DictationReply, Error>) in
        let task = session.uploadTask(with: request, fromFile: body) { [weak self] data, response, error in
          guard let self else { return continuation.resume(throwing: DictationUploadError.cancelled) }
          let started = self.lock.withLock { () -> URLSessionTask? in self.tasks.removeValue(forKey: id) }
          if let started { _ = self.lock.withLock { self.progress.removeValue(forKey: started.taskIdentifier) } }
          if timedOut.value { return continuation.resume(throwing: DictationUploadError.timedOut) }
          if let error = error as? URLError {
            switch error.code {
            case .cancelled: return continuation.resume(throwing: DictationUploadError.cancelled)
            case .timedOut: return continuation.resume(throwing: DictationUploadError.timedOut)
            default: return continuation.resume(throwing: DictationUploadError.network(error.code.rawValue.description))
            }
          }
          if let error { return continuation.resume(throwing: DictationUploadError.network((error as NSError).code.description)) }
          guard let response = response as? HTTPURLResponse else { return continuation.resume(throwing: DictationUploadError.network("no response")) }
          var headers: [String: String] = [:]
          for (key, value) in response.allHeaderFields { headers["\(key)"] = "\(value)" }
          continuation.resume(returning: DictationReply(status: response.statusCode, body: String(decoding: data ?? Data(), as: UTF8.self), headers: headers))
        }
        let proceed = lock.withLock { () -> Bool in
          guard !cancelled.contains(id) else { return false }
          tasks[id] = task
          progress[task.taskIdentifier] = onProgress
          return true
        }
        // Cancelled while the body was being written: the request never starts.
        guard proceed else { return task.cancel() }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { [weak task] in
          guard let task, task.state == .running || task.state == .suspended else { return }
          timedOut.value = true
          task.cancel()
        }
        task.resume()
      }
    } onCancel: { [weak self] in self?.cancel(id) }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
                  totalBytesExpectedToSend: Int64) {
    let report = lock.withLock { progress[task.taskIdentifier] }
    report?(totalBytesSent, totalBytesExpectedToSend)
  }
}

final class Flag: @unchecked Sendable {
  private let lock = NSLock()
  private var stored = false
  var value: Bool {
    get { lock.withLock { stored } }
    set { lock.withLock { stored = newValue } }
  }
}
