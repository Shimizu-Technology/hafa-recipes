#if os(iOS)
import AVFoundation
import UIKit

/// What a part file holds: the microphone's sound as mono float at 22.05 kHz, written out as AAC at about 32 kbps.
enum DictationFormat {
  static let sampleRate = 22050.0
  static let pcm = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
  static let aac: [String: Any] = [
    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32000,
  ]
}

/// One .m4a. Closing it writes its index, so a closed part is complete even if the app is killed a moment later.
final class AACPartFile: DictationPartFile {
  private var file: AVAudioFile?
  private let url: URL

  init(_ url: URL) throws {
    self.url = url
    file = try AVAudioFile(forWriting: url, settings: DictationFormat.aac, commonFormat: .pcmFormatFloat32, interleaved: false)
    // Readable after the phone locks, so a part being closed as the screen goes dark is still written out.
    try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
  }

  func write(_ buffer: DictationBuffer) throws {
    guard let file, let pcm = buffer.payload as? AVAudioPCMBuffer else { return }
    try file.write(from: pcm)
  }

  /**
   Written out, then read back: only a part that opens, has sound in it, and decodes at its end counts as complete. A
   damaged file can open and report a length yet fail to read, so a little of its last stretch is read too. A write
   that failed earlier doesn't decide it: what was written before it still opens, and is kept.
   */
  func close() -> Bool {
    guard file != nil else { return false }
    if #available(iOS 18.0, *) { file?.close() }
    // On iOS 17 the index is written as the last reference goes.
    file = nil
    guard let check = try? AVAudioFile(forReading: url), check.length > 0 else { return false }
    let frames = AVAudioFrameCount(min(check.length, 2048))
    guard let tail = AVAudioPCMBuffer(pcmFormat: check.processingFormat, frameCapacity: frames) else { return false }
    check.framePosition = check.length - AVAudioFramePosition(frames)
    do { try check.read(into: tail, frameCount: frames) } catch { return false }
    return tail.frameLength > 0
  }
}

/**
 The microphone through AVAudioEngine's input tap. `start` takes the audio session for recording (other audio stops);
 `stop` gives it back with notifyOthersOnDeactivation and puts back the category it found, so music, a podcast or a
 video in the app sounds as before. Nothing else here touches the session, so an idle app leaves it alone.

 Tap buffers are converted under `lock` and queued; the recorder's queue takes them in order. `stop` takes whatever is
 still queued and flushes the converter, so the last word she said goes into the part.
 */
final class EngineInput: DictationInput {
  private let queue: DispatchQueue
  private var engine: AVAudioEngine?
  private var tapped = false
  private var activated = false, categorySet = false
  private var previous: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?
  private var observer: NSObjectProtocol?
  private var deliver: ((DictationBuffer) -> Void)?
  /// On the queue: the engine in use stopped itself because the hardware changed (a new microphone, a new sample rate).
  var changed: (() -> Void)?

  private let lock = NSLock()
  private var live = false
  private var converter: AVAudioConverter?
  private var pending: [DictationBuffer] = []

  init(queue: DispatchQueue) { self.queue = queue }

  func start(_ deliver: @escaping (DictationBuffer) -> Void) throws {
    let session = AVAudioSession.sharedInstance()
    guard session.isInputAvailable else { throw DictationFailure.startFailed }
    previous = (session.category, session.mode, session.categoryOptions)
    self.deliver = deliver
    do {
      try session.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
      categorySet = true
      try session.setActive(true)
      activated = true
      try build()
    } catch {
      _ = stop()
      throw error
    }
  }

  func restart() throws {
    let tail = teardown()
    lock.withLock { pending = tail + pending }
    try build()
    // What was heard before the change goes into the part ahead of anything new.
    queue.async { [weak self] in self?.deliverPending() }
  }

  private func build() throws {
    let engine = AVAudioEngine()
    self.engine = engine
    let node = engine.inputNode
    // Both sides of the input node: a route that's changing can leave either one empty, and a tap on it would fail.
    let format = node.inputFormat(forBus: 0), output = node.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0, output.sampleRate > 0, output.channelCount > 0 else {
      throw DictationFailure.startFailed
    }
    lock.withLock { live = true }
    // nil: the tap takes the node's own format at install time, so a format that changed meanwhile can't throw here.
    // The converter follows each buffer's real format.
    node.installTap(onBus: 0, bufferSize: 4096, format: nil) { [weak self] buffer, _ in self?.captured(buffer) }
    tapped = true
    // Only for the engine still in use: a late one from an engine already replaced (restart) or gone (stop) is ignored.
    observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self, weak engine] _ in
      self?.queue.async {
        guard let self, let engine, self.engine === engine else { return }
        self.changed?()
      }
    }
    engine.prepare()
    try engine.start()
  }

  /// On the tap's thread.
  private func captured(_ buffer: AVAudioPCMBuffer) {
    let queued = lock.withLock { () -> Bool in
      guard live, buffer.format.sampleRate > 0, buffer.format.channelCount > 0 else { return false }
      if converter?.inputFormat != buffer.format {
        flushConverter()
        converter = AVAudioConverter(from: buffer.format, to: DictationFormat.pcm)
        converter?.downmix = true
      }
      guard let converter, let converted = Self.convert(buffer, with: converter) else { return false }
      pending.append(Self.item(converted))
      return true
    }
    if queued { queue.async { [weak self] in self?.deliverPending() } }
  }

  /// On the recorder's queue, in order.
  private func deliverPending() {
    let items = lock.withLock { () -> [DictationBuffer] in
      let items = pending
      pending = []
      return items
    }
    for item in items { deliver?(item) }
  }

  func stop() -> [DictationBuffer] {
    let tail = teardown()
    deliver = nil
    let session = AVAudioSession.sharedInstance()
    if activated { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
    if categorySet, let previous { try? session.setCategory(previous.category, mode: previous.mode, options: previous.options) }
    activated = false
    categorySet = false
    previous = nil
    return tail
  }

  /// The tap and engine gone; answers the sound still queued and the converter's tail.
  private func teardown() -> [DictationBuffer] {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    if let engine {
      // Only a node with a tap is touched: asking a failed engine for its input node can itself fail.
      if tapped { engine.inputNode.removeTap(onBus: 0) }
      engine.stop()
    }
    tapped = false
    engine = nil
    return lock.withLock { () -> [DictationBuffer] in
      live = false
      flushConverter()
      converter = nil
      let items = pending
      pending = []
      return items
    }
  }

  /// Under `lock`: what the converter still holds, out to `pending`.
  private func flushConverter() {
    guard let converter, let output = AVAudioPCMBuffer(pcmFormat: DictationFormat.pcm, frameCapacity: 4096) else { return }
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, inputStatus in
      inputStatus.pointee = .endOfStream
      return nil
    }
    if status != .error, output.frameLength > 0 { pending.append(Self.item(output)) }
    converter.reset()
  }

  private static func item(_ buffer: AVAudioPCMBuffer) -> DictationBuffer {
    let count = Int(buffer.frameLength)
    let db = buffer.floatChannelData.map { dictationLevel(UnsafeBufferPointer(start: $0[0], count: count)) } ?? -160
    return DictationBuffer(frames: count, sampleRate: DictationFormat.sampleRate, db: db, payload: buffer)
  }

  /// One tap buffer to the file's format. The converter keeps its state between buffers, so the sound runs on unbroken.
  private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter) -> AVAudioPCMBuffer? {
    let ratio = DictationFormat.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 64)
    guard let output = AVAudioPCMBuffer(pcmFormat: DictationFormat.pcm, frameCapacity: capacity) else { return nil }
    var fed = false
    var error: NSError?
    let status = converter.convert(to: output, error: &error) { _, inputStatus in
      if fed {
        inputStatus.pointee = .noDataNow
        return nil
      }
      fed = true
      inputStatus.pointee = .haveData
      return buffer
    }
    guard status != .error, output.frameLength > 0 else { return nil }
    return output
  }
}

/**
 The phone's side of dictation, one for the app. Every recorder call, every buffer, every sweep and every wipe runs on
 `queue`. It listens for calls, Siri, alarms, route and engine changes, media services resets, the app going to the
 background and the app closing, and each of those stops and keeps the recording. None of them starts it: only `start`
 and `resume` do (and a Bluetooth microphone taking over in the first second rebuilds the engine for that same start).
 */
final class DictationAudio: DictationRecorderEvents, @unchecked Sendable {
  static let shared = DictationAudio()

  let queue = DispatchQueue(label: "com.shimizutechnology.hafababy.dictation")
  let folder: DictationFolder
  /// Made with the folder in `init`: never first touched from two threads at once.
  let uploader: DictationUploader
  let tasks = DictationBackgroundTasks(
    begin: { name, expired in
      let task = UIApplication.shared.beginBackgroundTask(withName: name, expirationHandler: expired)
      return task == .invalid ? nil : task.rawValue
    },
    end: { UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: $0)) })

  /// The module's sendEvent while JavaScript is listening. Set on JavaScript's thread, used on the queue and by uploads.
  private let sinkLock = NSLock()
  private var sink: ((String, [String: Any?]) -> Void)?
  func listen(_ sink: ((String, [String: Any?]) -> Void)?) { sinkLock.withLock { self.sink = sink } }
  private func emit(_ name: String, _ body: [String: Any?]) { sinkLock.withLock { sink }?(name, body) }

  private lazy var input: EngineInput = {
    let input = EngineInput(queue: queue)
    input.changed = { [weak self] in self?.handle(.configurationChanged) }
    return input
  }()
  private lazy var recorder = DictationRecorder(input: input, folder: folder, events: self, clock: { ProcessInfo.processInfo.systemUptime }) {
    try AACPartFile($0)
  }
  private var watchdog: DispatchSourceTimer?
  private var observers: [NSObjectProtocol] = []
  /// Owned by `queue`.
  private var recording = false
  /// The recorder's state as of its last change, for `state()` to answer without waiting on the queue.
  private let stateLock = NSLock()
  private var snapshot = DictationRecorder.State.idle
  /// Owned by the main thread.
  private var awakeRecording = false, uploads = 0

  private init() {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    let root = caches.appendingPathComponent("HafaBabyDictation", isDirectory: true)
    folder = DictationFolder(root: root) {
      let values = try? root.deletingLastPathComponent().resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      return values?.volumeAvailableCapacityForImportantUsage
    }
    uploader = DictationUploader(folder: folder)
    let center = NotificationCenter.default, session = AVAudioSession.sharedInstance()
    observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
      guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
      self?.queue.async { self?.handle(type == .began ? .interruptionBegan : .interruptionEnded) }
    })
    observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: nil) { [weak self] note in
      guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt, let reason = AVAudioSession.RouteChangeReason(rawValue: raw),
        reason == .newDeviceAvailable || reason == .oldDeviceUnavailable else { return }
      self?.queue.async { self?.handle(.routeChanged) }
    })
    observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
      self?.queue.async { self?.handle(.mediaReset) }
    })
    observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self else { return }
      // Lock or leave: the part is written out under a little background time, whatever JavaScript is doing.
      let task = self.tasks.begin("Håfa Baby recording")
      self.queue.async {
        self.handle(.background)
        self.tasks.end(task)
      }
    })
    observers.append(center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
      self?.queue.sync { self?.handle(.background) }
    })
  }

  // MARK: recording

  static func permission() -> String {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  static func requestPermission() async -> Bool {
    await withCheckedContinuation { continuation in AVAudioApplication.requestRecordPermission { continuation.resume(returning: $0) } }
  }

  func start(session: String) async throws { try await run { try self.recorder.start(session: session) } }
  func resume() async throws { try await run { try self.recorder.resume() } }
  func pause() async -> [[String: Any]] { await closing { self.recorder.pause() } }
  func stop() async -> [[String: Any]] { await closing { self.recorder.stop() } }
  func discard() async { _ = await closing { self.recorder.discard(); return [] } }
  /// The hardware's state as of the recorder's last change. Never waits behind the queue (or the session it's setting).
  func state() -> String { stateLock.withLock { snapshot.rawValue } }

  /// Deletes every part not named, on the queue that creates parts, and never one a recording or an upload holds.
  /// Throws `DictationFolder.RemoveError.failed` if something that should have gone is still there.
  func sweep(keep: Set<String>) async throws {
    try await onQueue { try self.folder.sweep(keep: keep.union(self.recorder.held)) }
  }
  func remove(_ names: [String]) async throws {
    try await onQueue { try self.folder.remove(names) }
  }
  /**
   Sign-out and erase: the recording stops and goes, every upload is cancelled (those still writing their body too), and
   the folder goes, all in one turn of the queue, so a start or a roll can't slip in between and leave a file behind.
   */
  func wipe() async throws {
    let task = tasks.begin("Håfa Baby sign-out")
    defer { tasks.end(task) }
    try await onQueue {
      self.recorder.discard()
      self.uploader.cancelAll()
      defer { self.settle() }
      try self.folder.wipe()
    }
  }

  private func onQueue(_ work: @escaping () throws -> Void) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        do {
          try work()
          continuation.resume()
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private func run(_ work: @escaping () throws -> Void) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        defer { self.settle() }
        do {
          try self.folder.prepare()
          try work()
          continuation.resume()
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  /// Pause, Stop or Discard: done under a little background time, so the file is written out even if the phone locks.
  private func closing(_ work: @escaping () -> [DictationPart]) async -> [[String: Any]] {
    let task = tasks.begin("Håfa Baby recording")
    let parts = await withCheckedContinuation { continuation in
      queue.async {
        let parts = work().map(self.describe)
        self.settle()
        continuation.resume(returning: parts)
      }
    }
    tasks.end(task)
    return parts
  }

  private func handle(_ event: DictationSystemEvent) {
    recorder.handle(event)
    settle()
  }

  /// After anything that may have started or stopped the microphone: the snapshot, the watchdog, and the screen.
  private func settle() {
    let state = recorder.state, now = state == .recording
    stateLock.withLock { snapshot = state }
    if now, watchdog == nil {
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now() + 0.5, repeating: 0.5)
      timer.setEventHandler { [weak self] in
        self?.recorder.check()
        self?.settle()
      }
      timer.resume()
      watchdog = timer
    } else if !now, let timer = watchdog {
      timer.cancel()
      watchdog = nil
    }
    if now != recording {
      recording = now
      DispatchQueue.main.async {
        self.awakeRecording = now
        self.awake()
      }
    }
  }

  // MARK: events

  func rolled(_ part: DictationPart) { emit("rolled", ["part": describe(part)]) }
  func level(db: Float, seconds: Double) { emit("level", ["db": Double(db), "seconds": seconds]) }
  func lost(seconds: Double) { emit("lost", ["seconds": seconds]) }
  func stopped(_ reason: DictationStopReason, parts: [DictationPart]) {
    // The snapshot moves before JavaScript hears, so a state() it asks on hearing this is already idle.
    stateLock.withLock { snapshot = recorder.state }
    emit("stopped", ["reason": reason.rawValue, "parts": parts.map(describe)])
  }

  private func describe(_ part: DictationPart) -> [String: Any] {
    ["name": part.name, "uri": folder.url(named: part.name)?.absoluteString ?? "", "sequence": part.sequence, "seconds": part.seconds,
     "continues": part.continues]
  }

  // MARK: uploads

  /**
   Under background time that, if it runs out, cancels this request and is ended there and then: the part stays on disk,
   and JavaScript sends it again with the same request ID when she's back. The expiry cancels this attempt only, so an
   expiry that comes late can't touch the next one.
   */
  func upload(id: String, to url: URL, name: String, fields: [(String, String)], headers: [String: String], timeout: TimeInterval) async throws -> DictationReply {
    guard let part = folder.url(named: name) else { throw DictationUploadError.unreadable }
    let attempt = DictationUploadRace()
    let task = tasks.begin("Håfa Baby voice typing") { attempt.cancel() }
    DispatchQueue.main.async {
      self.uploads += 1
      self.awake()
    }
    defer {
      tasks.end(task)
      DispatchQueue.main.async {
        self.uploads -= 1
        self.awake()
      }
    }
    return try await uploader.upload(id: id, to: url, part: part, fields: fields, headers: headers, timeout: timeout, attempt: attempt) { [weak self] sent, total in
      self?.emit("progress", ["id": id, "sent": Double(sent), "total": Double(total)])
    }
  }

  // MARK: the phone

  /// On the main thread: the screen stays on while she talks and while her words are on their way, and not otherwise.
  private func awake() {
    UIApplication.shared.isIdleTimerDisabled = awakeRecording || uploads > 0
  }
}
#endif
