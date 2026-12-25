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

/**
 The microphone. `start` sets up and takes the audio session; `stop` stops it, gives the session back so other audio
 resumes, and answers the sound it captured but hadn't delivered yet (the converter's tail included), in order, so the
 last word is never cut off. `restart` rebuilds the tap and engine for the same recording.
 */
protocol DictationInput: AnyObject {
  func start(_ deliver: @escaping (DictationBuffer) -> Void) throws
  func restart() throws
  func stop() -> [DictationBuffer]
}

/// One part's file. `close` writes its index and answers whether it's complete and readable on disk.
protocol DictationPartFile: AnyObject {
  func write(_ buffer: DictationBuffer) throws
  func close() -> Bool
}

/// A finished, complete part. `sequence` only ever grows in this run of the app, so parts sort in the order she spoke.
struct DictationPart: Equatable {
  let name: String
  let sequence: Int
  let seconds: Double
  /// Rolled on, or resumed after Pause, without her stopping: one recording to her. False for a recording's first part.
  let continues: Bool
}

enum DictationStopReason: String {
  case interrupted, background, route, reset, stalled, error, disk
}

enum DictationFailure: Error, Equatable {
  case busy, diskFull, startFailed
  /// The session id JavaScript named isn't a UUID.
  case invalidSession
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
  /// A part with sound in it couldn't be written out, so this much of what she said is gone. Said before the stop.
  func lost(seconds: Double)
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
  /// How often free space is looked at while recording, besides at every roll.
  static let spaceInterval: Double = 5

  private(set) var state = State.idle
  private(set) var parts: [DictationPart] = []
  private(set) var seconds: Double = 0

  private let input: DictationInput
  private let folder: DictationFolder
  private let makeFile: (URL) throws -> DictationPartFile
  private let clock: () -> Double
  private weak var events: DictationRecorderEvents?

  private var open: (file: DictationPartFile, name: String, seconds: Double, continues: Bool)?
  /// JavaScript's id for this recording, in every part's name, so a part can only ever be its own session's.
  private var session = ""
  private var planner = RollPlanner()
  private var continuing = false
  private var sinceLevel: Double = 0
  private var startedAt: Double = 0
  private var lastBuffer: Double = 0
  private var spaceCheckedAt: Double = 0
  /// This start or resume has already rebuilt the engine once for a microphone that changed as it began.
  private var rearmed = false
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

  /**
   The names of every file this recording holds, open one included, for a sweep to leave alone. Parts stay held after
   a stop until the next start, so a sweep can't take one JavaScript hasn't stored yet.
   */
  var held: Set<String> { Set(parts.map(\.name) + (open.map { [$0.name] } ?? [])) }

  /// `session` is JavaScript's id for the recording (a UUID). Resume and every roll keep it.
  func start(session: String) throws {
    guard state == .idle else { throw DictationFailure.busy }
    guard let session = DictationFolder.sessionName(session) else { throw DictationFailure.invalidSession }
    self.session = session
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
    spaceCheckedAt = startedAt
    sinceLevel = 0
    rearmed = false
    state = .recording
  }

  private func openPart() throws {
    let url = folder.newPart(session: session)
    do {
      open = (try makeFile(url), url.lastPathComponent, 0, continuing)
    } catch {
      try? FileManager.default.removeItem(at: url)
      throw folder.hasRoom() ? DictationFailure.startFailed : DictationFailure.diskFull
    }
    continuing = true
  }

  /**
   Closes the open part and answers it if it was kept. One with no sound in it is deleted quietly. One with sound that
   didn't finalise is deleted too, and `lost` says how much: she's told, rather than finding a stretch missing.
   */
  @discardableResult
  private func closePart() -> DictationPart? {
    guard let part = open else { return nil }
    open = nil
    let complete = part.file.close()
    if complete && part.seconds > 0 {
      Self.sequence += 1
      let kept = DictationPart(name: part.name, sequence: Self.sequence, seconds: part.seconds, continues: part.continues && !parts.isEmpty)
      parts.append(kept)
      return kept
    }
    letGo([part.name])
    if part.seconds > 0 { events?.lost(seconds: part.seconds) }
    return nil
  }

  private func scrapOpen() {
    guard let part = open else { return }
    open = nil
    _ = part.file.close()
    letGo([part.name])
  }

  /**
   Files this recording no longer holds. One the disk won't delete now is in no part list and held by nothing, so the
   app's next sweep (at launch and each time it's in front) takes it, and says so if it can't either.
   */
  private func letGo(_ names: [String]) {
    do { try folder.remove(names) } catch { return }
  }

  /// One buffer into the open part. False when the file refused it.
  private func write(_ buffer: DictationBuffer) -> Bool {
    guard var part = open else { return false }
    do { try part.file.write(buffer) } catch { return false }
    part.seconds += buffer.seconds
    open = part
    seconds += buffer.seconds
    return true
  }

  func receive(_ buffer: DictationBuffer, generation: Int? = nil) {
    guard state == .recording, generation == nil || generation == self.generation, open != nil else { return }
    guard write(buffer) else { return systemStop(folder.canContinue() ? .error : .disk) }
    lastBuffer = clock()
    planner.add(db: buffer.db, seconds: buffer.seconds)
    sinceLevel += buffer.seconds
    if sinceLevel >= Self.levelInterval {
      sinceLevel = 0
      events?.level(db: buffer.db, seconds: seconds)
    }
    if let part = open, planner.due(partSeconds: part.seconds) { roll() }
  }

  /// Between two buffers: the one just written ends this file, the next one starts the new file.
  private func roll() {
    // Not enough room for another part: stop now, while this one can still be written out in full.
    guard folder.canContinue() else { return systemStop(.disk) }
    let spoken = (open?.seconds ?? 0) > 0
    planner.reset()
    if let closed = closePart() {
      events?.rolled(closed)
    } else if spoken {
      // It couldn't be written out, and `lost` said so: the recording stops here rather than carry on past a hole.
      return systemStop(folder.canContinue() ? .error : .disk)
    }
    do { try openPart() } catch { systemStop(folder.canContinue() ? .error : .disk) }
  }

  /// Pause: the microphone stops and the part so far is written out in full. Only `resume` starts it again.
  @discardableResult
  func pause() -> [DictationPart] {
    guard state == .recording else { return parts }
    halt(keepTail: true)
    state = .paused
    return parts
  }

  /// Done, Send now or Stop: every part, complete. The recording is over.
  @discardableResult
  func stop() -> [DictationPart] {
    if state == .recording { halt(keepTail: true) }
    state = .idle
    return parts
  }

  /// Cancel: the microphone stops and every file of this recording is deleted, the sound still on its way too.
  func discard() {
    if state == .recording { generation += 1; _ = input.stop() }
    scrapOpen()
    letGo(parts.map(\.name))
    parts = []
    seconds = 0
    state = .idle
  }

  /// The microphone off, and the sound it had already heard written into the open part before it closes.
  private func halt(keepTail: Bool) {
    let tail = input.stop()
    generation += 1
    if keepTail { for buffer in tail where !write(buffer) { break } }
    closePart()
  }

  private func systemStop(_ reason: DictationStopReason) {
    guard state == .recording else { return }
    halt(keepTail: true)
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
    case .routeChanged:
      guard clock() - startedAt >= Self.settleSeconds else { return }
      systemStop(.route)
    case .configurationChanged:
      guard state == .recording else { return }
      // The engine stops itself at a configuration change. Settling after her own tap (AirPods taking over as it
      // starts), it's rebuilt once, in this same recording and part. That's the only time the microphone is re-armed.
      guard clock() - startedAt < Self.settleSeconds, !rearmed else { return systemStop(.route) }
      rearmed = true
      do {
        try input.restart()
        lastBuffer = clock()
      } catch {
        systemStop(.route)
      }
    }
  }

  /// Run every half second: a microphone gone quiet at the hardware, or a phone filling up, stops and keeps it.
  func check() {
    guard state == .recording else { return }
    let now = clock()
    if now - lastBuffer >= Self.stallSeconds { return systemStop(.stalled) }
    guard now - spaceCheckedAt >= Self.spaceInterval else { return }
    spaceCheckedAt = now
    if !folder.canContinue() { systemStop(.disk) }
  }
}

/**
 Background time, ended exactly once: by its owner when the work is done, or at the system's expiry, whichever comes
 first. `begin` and `end` are UIApplication's on a phone. An expiry that comes before `begin` has returned still ends it.
 */
final class DictationBackgroundTasks: @unchecked Sendable {
  typealias Begin = (_ name: String, _ expired: @escaping () -> Void) -> Int?
  private let lock = NSLock()
  private let beginSystem: Begin
  private let endSystem: (Int) -> Void
  private var active: [Int: Int] = [:]
  /// Inside `begin`: an expiry then is held for `begin` to act on. Any other unknown id is already over, and ignored.
  private var beginning: Set<Int> = []
  private var ended: Set<Int> = []
  private var next = 0

  init(begin: @escaping Begin, end: @escaping (Int) -> Void) {
    beginSystem = begin
    endSystem = end
  }

  /// `onExpire` runs first when time runs out (cancel the work there); the task is ended right after, either way.
  func begin(_ name: String, onExpire: (() -> Void)? = nil) -> Int {
    let id = lock.withLock { () -> Int in next += 1; beginning.insert(next); return next }
    let system = beginSystem(name) { [weak self] in
      onExpire?()
      self?.end(id)
    }
    guard let system else {
      lock.withLock { beginning.remove(id); ended.remove(id) }
      return id
    }
    let early = lock.withLock { () -> Bool in
      beginning.remove(id)
      if ended.remove(id) != nil { return true }
      active[id] = system
      return false
    }
    if early { endSystem(system) }
    return id
  }

  func end(_ id: Int) {
    let system = lock.withLock { () -> Int? in
      guard let system = active.removeValue(forKey: id) else {
        if beginning.contains(id) { ended.insert(id) }
        return nil
      }
      return system
    }
    if let system { endSystem(system) }
  }

  var running: Int { lock.withLock { active.count } }
  /// For the host tests: nothing is left behind for an id that's over.
  var remembered: Int { lock.withLock { ended.count + beginning.count } }
}

// MARK: - Files

/**
 The one folder dictation audio lives in: Library/Caches/HafaBabyDictation, never the App Group. Caches isn't backed up,
 and the folder is also marked excluded. Its files stay readable for a moment after the phone locks, so a part being
 closed as the screen goes dark is still written out in full.

 Deleting more than one named file (a sweep, a wipe) and creating an upload body happen under `lock`, and the files an
 upload uses are reserved under it first, so a sweep can never take a body or its part from under a request. Parts are
 created on the recorder's queue, which is also where sweeps and wipes run.
 */
final class DictationFolder {
  /// Below this much free space recording doesn't start.
  static let minimumFree: Int64 = 100 * 1024 * 1024
  /// Below this, a recording in progress stops and keeps what it has, while there's still room to write it out.
  static let continueFree: Int64 = 50 * 1024 * 1024

  let root: URL
  private let free: () -> Int64?
  private let lock = NSRecursiveLock()
  private var reserved: [String: Int] = [:]

  init(root: URL, free: @escaping () -> Int64? = { nil }) {
    self.root = root
    self.free = free
  }

  var uploads: URL { root.appendingPathComponent("uploads", isDirectory: true) }
  /**
   The saved sessions' index (lib/dictation-files.ts): one small JSON per recording, naming its chat and parts, never
   words. It lives here, not in the app's cache, because the app's default protection is NSFileProtectionComplete, which
   a locked phone can neither read nor write. Every file here is written readable after the first unlock, like the
   parts, set on each file and on the folder, never left to inheritance.
   */
  var index: URL { root.appendingPathComponent("sessions", isDirectory: true) }
  /// What the index answers when it can't be read or written (before the first unlock, say): never "nothing there".
  enum IndexError: Error, Equatable { case unavailable, invalidName }
  /// Only names the app gives the index: a session id and ".json". Never a path.
  static func isIndexName(_ name: String) -> Bool {
    name.range(of: #"\A[A-Za-z0-9_-]{1,80}\.json\z"#, options: .regularExpression) != nil
  }
  /// A file or folder that isn't there, as opposed to one that can't be read.
  static func isMissing(_ error: Error) -> Bool {
    let error = error as NSError
    if error.domain == NSCocoaErrorDomain && [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(error.code) { return true }
    if error.domain == NSPOSIXErrorDomain && error.code == Int(ENOENT) { return true }
    if let underlying = error.userInfo[NSUnderlyingErrorKey] as? Error { return isMissing(underlying) }
    return false
  }
  /// The index's file names. No folder yet means no sessions; any other failure throws, so nothing is taken as gone.
  func listIndex() throws -> [String] {
    try locked {
      do { return try FileManager.default.contentsOfDirectory(atPath: index.path).filter(Self.isIndexName).sorted() } catch {
        if Self.isMissing(error) { return [] }
        throw IndexError.unavailable
      }
    }
  }
  /// One session's JSON, or nil if it isn't there. One that's there but can't be read throws.
  func readIndex(_ name: String) throws -> String? {
    guard Self.isIndexName(name) else { throw IndexError.invalidName }
    return try locked {
      do { return String(decoding: try Data(contentsOf: index.appendingPathComponent(name)), as: UTF8.self) } catch {
        if Self.isMissing(error) { return nil }
        throw IndexError.unavailable
      }
    }
  }
  /// Written whole (a reader sees the old file or the new one), readable after the first unlock.
  func writeIndex(_ name: String, _ text: String) throws {
    guard Self.isIndexName(name) else { throw IndexError.invalidName }
    try locked {
      let files = FileManager.default, url = index.appendingPathComponent(name)
      do {
        try files.createDirectory(at: index, withIntermediateDirectories: true)
        #if os(iOS)
        try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: index.path)
        try Data(text.utf8).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #else
        try Data(text.utf8).write(to: url, options: [.atomic])
        #endif
      } catch {
        throw IndexError.unavailable
      }
    }
  }
  /// Gone already is fine. Deleting works on a locked phone.
  func removeIndex(_ name: String) throws {
    guard Self.isIndexName(name) else { throw IndexError.invalidName }
    try remove(at: index.appendingPathComponent(name))
  }
  /// Every session's index, unread: sign-out, erase and AI permission off need nothing read to do this.
  func clearIndex() throws { try remove(at: index) }
  private func remove(at url: URL) throws {
    try locked {
      do { try FileManager.default.removeItem(at: url) } catch {
        if Self.isMissing(error) { return }
        throw IndexError.unavailable
      }
    }
  }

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
  func canContinue() -> Bool { (free() ?? .max) >= Self.continueFree }

  /// `part-<session>-<part>.m4a`: whose part it is is in its name, so nothing has to guess it from a file's time.
  func newPart(session: String) -> URL { root.appendingPathComponent("part-\(session.uppercased())-\(UUID().uuidString).m4a") }

  private static let uuid = "[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}"
  /// A session id as it goes into a part's name (upper case), or nil if it isn't a UUID.
  static func sessionName(_ id: String) -> String? {
    let name = id.uppercased()
    return name.range(of: "\\A\(uuid)\\z", options: .regularExpression) != nil ? name : nil
  }

  /// Only a name this folder gave out: never a path, never anything outside it.
  func url(named name: String) -> URL? {
    guard name.range(of: "\\Apart-\(Self.uuid)-\(Self.uuid)\\.m4a\\z", options: .regularExpression) != nil else { return nil }
    return root.appendingPathComponent(name)
  }

  func locked<T>(_ work: () throws -> T) rethrows -> T {
    lock.lock()
    defer { lock.unlock() }
    return try work()
  }

  /// An upload's part and body: no sweep deletes them until they're released.
  func reserve(_ names: [String]) { locked { for name in names { reserved[name, default: 0] += 1 } } }
  func release(_ names: [String]) {
    locked {
      for name in names {
        let count = (reserved[name] ?? 0) - 1
        reserved[name] = count > 0 ? count : nil
      }
    }
  }
  var inUse: Set<String> { locked { Set(reserved.keys) } }

  /**
   A delete the disk refused: what it was taking may still be there. The caller hears it (the app keeps it owed, or
   leaves it to the next sweep, which takes every part no one names), so nothing is left behind silently.
   */
  enum RemoveError: Error, Equatable { case failed }
  /// False only if it's still there: one that's gone already is gone.
  private func delete(_ url: URL) -> Bool {
    do { try FileManager.default.removeItem(at: url); return true } catch { return Self.isMissing(error) }
  }
  /// The folder's entries. No folder means none; one that can't be listed throws, so it's never taken as empty.
  private func entries(_ folder: URL) throws -> [URL] {
    do { return try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) } catch {
      if Self.isMissing(error) { return [] }
      throw RemoveError.failed
    }
  }

  /// Each named part goes, unless an upload holds it. Every one is tried; if any is still there, this throws.
  func remove(_ names: [String]) throws {
    try locked {
      var failed = false
      for name in names where reserved[name] == nil {
        if let url = url(named: name), !delete(url) { failed = true }
      }
      if failed { throw RemoveError.failed }
    }
  }

  /**
   Every part not named in `keep`, and every upload body, goes: but never one an upload has reserved. Everything is
   tried; if anything that should have gone is still there, or a folder can't be listed, this throws.
   */
  func sweep(keep: Set<String>) throws {
    try locked {
      let keep = keep.union(reserved.keys)
      var failed = false
      for folder in [root, uploads] {
        do {
          for url in try entries(folder) where !["uploads", "sessions"].contains(url.lastPathComponent) {
            if !keep.contains(url.lastPathComponent) && !delete(url) { failed = true }
          }
        } catch { failed = true }
      }
      if failed { throw RemoveError.failed }
    }
  }

  /// Sign-out: everything, the index included, reserved or not. The caller has cancelled every upload first. A folder
  /// that's gone already is fine. One refused file doesn't keep the rest: every other one still goes, then this throws.
  func wipe() throws {
    try locked {
      if delete(root) { return }
      for folder in [root.appendingPathComponent("sessions"), uploads, root] {
        for url in (try? entries(folder)) ?? [] { _ = delete(url) }
      }
      if !delete(root) { throw RemoveError.failed }
    }
  }
}

// MARK: - Upload

/// The request body, streamed from the part in small pieces: the whole recording is never in memory.
enum DictationMultipart {
  static let chunk = 64 * 1024

  /// Into `body`, which already exists. Stops with `cancelled` between two pieces once `cancelled` says so.
  static func write(part: URL, name: String, fields: [(String, String)], boundary: String, to body: URL,
                    cancelled: () -> Bool = { false }) throws {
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
      if cancelled() { throw DictationUploadError.cancelled }
      try output.write(contentsOf: data)
    }
    try output.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
  }

  /// Creates an empty body file only this app can read, readable after the phone locks.
  static func create(_ body: URL) -> Bool {
    let files = FileManager.default
    guard files.createFile(atPath: body.path, contents: nil) else { return false }
    #if os(iOS)
    try? files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: body.path)
    #endif
    return true
  }
}

enum DictationUploadError: Error, Equatable {
  case cancelled, timedOut, unreadable
  /// Not HTTPS (or plain HTTP to a development host), or an upload id used before (each attempt has its own).
  case refused
  case network(String)
}

struct DictationReply: Equatable {
  let status: Int
  let body: String
  let headers: [String: String]
}

/// How one upload ends: the first of these wins, so a late timer can't turn an answer or a Cancel into a timeout.
final class DictationUploadRace: @unchecked Sendable {
  enum Outcome { case completed, cancelled, timedOut }
  private let lock = NSLock()
  private var outcome: Outcome?
  private var task: URLSessionTask?
  private var stopTimer: (() -> Void)?

  /// The winner, which is `want` if nothing came first.
  func claim(_ want: Outcome) -> Outcome {
    let (winner, timer) = lock.withLock { () -> (Outcome, (() -> Void)?) in
      if let outcome { return (outcome, nil) }
      outcome = want
      let timer = stopTimer
      stopTimer = nil
      return (want, timer)
    }
    timer?()
    return winner
  }
  var isCancelled: Bool { lock.withLock { outcome == .cancelled } }
  var identifier: Int? { lock.withLock { task?.taskIdentifier } }

  /// False when it was cancelled before its request existed: the request then never starts.
  func attach(_ task: URLSessionTask, stopTimer: @escaping () -> Void) -> Bool {
    let attached = lock.withLock { () -> Bool in
      guard outcome == nil else { return false }
      self.task = task
      self.stopTimer = stopTimer
      return true
    }
    if !attached { stopTimer() }
    return attached
  }

  func cancel() {
    guard claim(.cancelled) == .cancelled else { return }
    lock.withLock { task }?.cancel()
  }
}

/// The upload session's delegate. The session holds it strongly, and it holds the uploader weakly.
final class DictationUploadForwarder: NSObject, URLSessionTaskDelegate {
  /// Set once, at the end of the uploader's `init`, before the session has any task.
  weak var owner: DictationUploader?

  func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
                  totalBytesExpectedToSend: Int64) {
    owner?.sent(task, totalBytesSent, of: totalBytesExpectedToSend)
  }

  /// Never followed: the body and the token go to the one URL they were meant for, or nowhere.
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

/**
 Sends one part. Its own ephemeral URLSession: no cookies, no cache, no stored credentials, no redirects; the token is
 in this one request's headers and nowhere else, and only ever goes to HTTPS (or plain HTTP to a development machine).
 The body is a file in the folder's uploads/, deleted whatever happens. A time limit that counts from the start, and a
 Cancel that works before the request has started, while its body is being written, and while it's on its way.
 */
final class DictationUploader: NSObject {
  typealias Timer = (_ seconds: TimeInterval, _ fire: @escaping @Sendable () -> Void) -> () -> Void
  private let folder: DictationFolder
  private let lock = NSLock()
  private var active: [String: DictationUploadRace] = [:]
  private var progress: [Int: (Int64, Int64) -> Void] = [:]
  /// Cancelled before its upload had begun here.
  private var early: Set<String> = []
  /// Ids whose upload is over, most recent last: a Cancel that arrives after the end is for nothing, and is dropped.
  private var finished: [String] = []
  private static let finishedKept = 64
  /// Made in `init`, before any thread can reach it. Its delegate is a small forwarder, so `session` can be a `let`.
  private let session: URLSession
  private let forwarder: DictationUploadForwarder
  private let timer: Timer
  /// For the host tests: called before each piece of a body is written.
  var willWriteChunk: (() -> Void)?

  init(folder: DictationFolder, protocols: [AnyClass] = [], timer: Timer? = nil) {
    self.folder = folder
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.urlCredentialStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.waitsForConnectivity = false
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    if !protocols.isEmpty { configuration.protocolClasses = protocols }
    let forwarder = DictationUploadForwarder()
    self.forwarder = forwarder
    session = URLSession(configuration: configuration, delegate: forwarder, delegateQueue: nil)
    self.timer = timer ?? { seconds, fire in
      let work = DispatchWorkItem(block: fire)
      DispatchQueue.global().asyncAfter(deadline: .now() + seconds, execute: work)
      return { work.cancel() }
    }
    super.init()
    forwarder.owner = self
  }

  #if DEBUG
  static let developmentBuild = true
  #else
  static let developmentBuild = false
  #endif

  /// HTTPS. Plain HTTP only from a development build, and only to this Mac or a machine on its local network.
  static func allowed(_ url: URL, development: Bool = developmentBuild) -> Bool {
    guard let scheme = url.scheme?.lowercased(), let host = url.host, url.user == nil, url.password == nil else { return false }
    return scheme == "https" || (development && scheme == "http" && isLocalDevelopmentHost(host))
  }

  /// localhost, `name.local`, or a private IPv4 address written as exactly four numbers from 0 to 255, none with a leading zero.
  static func isLocalDevelopmentHost(_ host: String) -> Bool {
    let host = host.lowercased()
    if ["localhost", "127.0.0.1", "::1"].contains(host) { return true }
    if host.hasSuffix(".local") {
      let name = host.dropLast(".local".count)
      return !name.isEmpty && !name.hasPrefix(".") && !name.hasSuffix(".") && !name.contains("..")
    }
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard labels.count == 4 else { return false }
    var octets: [Int] = []
    for label in labels {
      // "010" is refused: some resolvers read a leading zero as octal, so it may not be the machine it looks like.
      guard (1...3).contains(label.count), label.allSatisfy({ ("0"..."9").contains($0) }), label == "0" || !label.hasPrefix("0"),
            let value = UInt8(label) else { return false }
      octets.append(Int(value))
    }
    return octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) || (octets[0] == 172 && (16...31).contains(octets[1]))
  }

  var running: Int { lock.withLock { active.count } }
  /// For the host tests: progress handlers still held.
  var reporting: Int { lock.withLock { progress.count } }

  /**
   JavaScript's Cancel, by the id of the one call it made. Before that call has reached here it's held for it; after
   the call is over it's dropped, so it can never cancel a later request. Background time that runs out cancels its own
   attempt instead (`upload`'s `attempt`), never an id.
   */
  func cancel(_ id: String) {
    let race = lock.withLock { () -> DictationUploadRace? in
      if let race = active[id] { return race }
      if !finished.contains(id) { early.insert(id) }
      return nil
    }
    race?.cancel()
  }

  /// Every upload, the ones still writing their body included.
  func cancelAll() {
    lock.withLock { () -> [DictationUploadRace] in
      early.removeAll()
      return Array(active.values)
    }.forEach { $0.cancel() }
  }

  /// For the host tests: Cancels held for a call that hasn't arrived.
  var held: Int { lock.withLock { early.count } }

  func upload(id: String, to url: URL, part: URL, fields: [(String, String)], headers: [String: String], timeout: TimeInterval,
              attempt race: DictationUploadRace = DictationUploadRace(), development: Bool = developmentBuild,
              onProgress: @escaping (Int64, Int64) -> Void) async throws -> DictationReply {
    guard Self.allowed(url, development: development) else { throw DictationUploadError.refused }
    // An id is one attempt, once: one on its way or recently over is refused, so a Cancel meant for one attempt can never
    // reach another, and a Cancel dropped as "too late" was right to be. JavaScript makes a new UUID for every attempt.
    try lock.withLock {
      guard active[id] == nil, !finished.contains(id) else { throw DictationUploadError.refused }
      active[id] = race
    }
    defer {
      lock.withLock {
        if active[id] === race { active[id] = nil }
        early.remove(id)
        finished.removeAll { $0 == id }
        finished.append(id)
        if finished.count > Self.finishedKept { finished.removeFirst(finished.count - Self.finishedKept) }
      }
    }
    if lock.withLock({ early.remove(id) != nil }) { race.cancel() }

    let boundary = "HafaBaby-\(UUID().uuidString)", bodyName = "\(UUID().uuidString).body"
    let body = folder.uploads.appendingPathComponent(bodyName), names = [part.lastPathComponent, bodyName]
    // Checked, reserved and created under the folder's lock, so a sweep or a wipe either comes first (and this finds
    // the part gone) or leaves both alone until the request is over.
    try folder.locked {
      guard !race.isCancelled else { throw DictationUploadError.cancelled }
      guard FileManager.default.isReadableFile(atPath: part.path) else { throw DictationUploadError.unreadable }
      // After a cold launch, uploads/ may not be there yet.
      try? folder.prepare()
      guard DictationMultipart.create(body) else { throw DictationUploadError.unreadable }
      folder.reserve(names)
    }
    defer {
      folder.locked {
        try? FileManager.default.removeItem(at: body)
        folder.release(names)
      }
    }
    do {
      try DictationMultipart.write(part: part, name: part.lastPathComponent, fields: fields, boundary: boundary, to: body) { [weak self] in
        self?.willWriteChunk?()
        return race.isCancelled
      }
    } catch {
      throw race.isCancelled ? DictationUploadError.cancelled : DictationUploadError.unreadable
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
    request.httpMethod = "POST"
    for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
    request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    var handler: Int?
    defer { if let handler { _ = lock.withLock { progress.removeValue(forKey: handler) } } }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<DictationReply, Error>) in
        let task = session.uploadTask(with: request, fromFile: body) { data, response, error in
          let outcome = race.claim(.completed)
          switch outcome {
          case .timedOut: return continuation.resume(throwing: DictationUploadError.timedOut)
          case .cancelled: return continuation.resume(throwing: DictationUploadError.cancelled)
          case .completed: break
          }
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
        // Its progress is in place before anything can end it, and taken away once this call is over, whatever ended it.
        handler = task.taskIdentifier
        lock.withLock { progress[task.taskIdentifier] = onProgress }
        let stop = timer(timeout) { [weak task] in
          if race.claim(.timedOut) == .timedOut { task?.cancel() }
        }
        // Cancelled while the body was being written: the request never starts, and its completion reports the cancel.
        guard race.attach(task, stopTimer: stop) else { return task.cancel() }
        task.resume()
      }
    } onCancel: { race.cancel() }
  }

  fileprivate func sent(_ task: URLSessionTask, _ total: Int64, of expected: Int64) {
    let report = lock.withLock { progress[task.taskIdentifier] }
    report?(total, expected)
  }
}
