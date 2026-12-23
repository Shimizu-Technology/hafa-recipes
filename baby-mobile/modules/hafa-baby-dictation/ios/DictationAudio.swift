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

  init(_ url: URL) throws {
    file = try AVAudioFile(forWriting: url, settings: DictationFormat.aac, commonFormat: .pcmFormatFloat32, interleaved: false)
    // Readable after the phone locks, so a part being closed as the screen goes dark is still written out.
    try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
  }

  func write(_ buffer: DictationBuffer) throws {
    guard let file, let pcm = buffer.payload as? AVAudioPCMBuffer else { return }
    try file.write(from: pcm)
  }

  func close() {
    if #available(iOS 18.0, *) { file?.close() }
    // On iOS 17 the index is written as the last reference goes.
    file = nil
  }
}

/**
 The microphone through AVAudioEngine's input tap. `start` takes the audio session for recording (other audio stops);
 `stop` gives it back with notifyOthersOnDeactivation, so music or a podcast carries on. Nothing else here ever touches
 the session, so an idle app leaves it alone.
 */
final class EngineInput: DictationInput {
  private let queue: DispatchQueue
  private var engine: AVAudioEngine?
  private var observer: NSObjectProtocol?
  /// The engine stopped itself because the hardware changed (a new microphone, a new sample rate).
  var changed: (() -> Void)?

  init(queue: DispatchQueue) { self.queue = queue }

  func start(_ deliver: @escaping (DictationBuffer) -> Void) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
    try session.setActive(true)
    let engine = AVAudioEngine()
    self.engine = engine
    do {
      let node = engine.inputNode
      let format = node.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0, let converter = AVAudioConverter(from: format, to: DictationFormat.pcm) else {
        throw DictationFailure.startFailed
      }
      converter.downmix = true
      let queue = self.queue
      node.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
        guard let converted = Self.convert(buffer, with: converter) else { return }
        let count = Int(converted.frameLength)
        let db = converted.floatChannelData.map { dictationLevel(UnsafeBufferPointer(start: $0[0], count: count)) } ?? -160
        let item = DictationBuffer(frames: count, sampleRate: DictationFormat.sampleRate, db: db, payload: converted)
        queue.async { deliver(item) }
      }
      observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
        self?.changed?()
      }
      engine.prepare()
      try engine.start()
    } catch {
      stop()
      throw error
    }
  }

  func stop() {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
    }
    engine = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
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
 The phone's side of dictation, one for the app. Every recorder call and every buffer runs on `queue`. It listens for
 calls, Siri, alarms, route and engine changes, media services resets, the app going to the background and the app
 closing, and each of those stops and keeps the recording. None of them starts it: only `start` and `resume` do.
 */
final class DictationAudio: DictationRecorderEvents, @unchecked Sendable {
  static let shared = DictationAudio()

  let queue = DispatchQueue(label: "com.shimizutechnology.hafababy.dictation")
  let folder: DictationFolder
  lazy var uploader = DictationUploader(folder: folder)
  /// The module's sendEvent, while JavaScript is listening.
  var emit: ((String, [String: Any?]) -> Void)?

  private lazy var input: EngineInput = {
    let input = EngineInput(queue: queue)
    input.changed = { [weak self] in self?.queue.async { self?.handle(.configurationChanged) } }
    return input
  }()
  private lazy var recorder = DictationRecorder(input: input, folder: folder, events: self, clock: { ProcessInfo.processInfo.systemUptime }) {
    try AACPartFile($0)
  }
  private var watchdog: DispatchSourceTimer?
  private var observers: [NSObjectProtocol] = []
  /// Owned by `queue`.
  private var recording = false
  /// Owned by the main thread.
  private var awakeRecording = false, uploads = 0

  private init() {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    let root = caches.appendingPathComponent("HafaBabyDictation", isDirectory: true)
    folder = DictationFolder(root: root) {
      let values = try? root.deletingLastPathComponent().resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      return values?.volumeAvailableCapacityForImportantUsage
    }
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
      let task = Self.beginTask()
      self.queue.async {
        self.handle(.background)
        DispatchQueue.main.async { Self.endTask(task) }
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

  func start() async throws { try await run { try self.recorder.start() } }
  func resume() async throws { try await run { try self.recorder.resume() } }
  func pause() async -> [[String: Any]] { await closing { self.recorder.pause() } }
  func stop() async -> [[String: Any]] { await closing { self.recorder.stop() } }
  func discard() async { _ = await closing { self.recorder.discard(); return [] } }
  func state() -> String { queue.sync { recorder.state.rawValue } }
  /// Every file a recording holds now, for a sweep to leave alone.
  func held() -> Set<String> { queue.sync { recorder.held } }

  private func run(_ work: @escaping () throws -> Void) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        do {
          try self.folder.prepare()
          try work()
          continuation.resume()
        } catch {
          continuation.resume(throwing: error)
        }
        self.settle()
      }
    }
  }

  /// Pause, Stop or Discard: done under a little background time, so the file is written out even if the phone locks.
  private func closing(_ work: @escaping () -> [DictationPart]) async -> [[String: Any]] {
    let task = await MainActor.run { Self.beginTask() }
    let parts = await withCheckedContinuation { continuation in
      queue.async {
        continuation.resume(returning: work().map(self.describe))
        self.settle()
      }
    }
    await MainActor.run { Self.endTask(task) }
    return parts
  }

  private func handle(_ event: DictationSystemEvent) {
    recorder.handle(event)
    settle()
  }

  /// After anything that may have started or stopped the microphone: the watchdog, and whether the screen may sleep.
  private func settle() {
    let now = recorder.state == .recording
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

  func rolled(_ part: DictationPart) { emit?("rolled", ["part": describe(part)]) }
  func level(db: Float, seconds: Double) { emit?("level", ["db": Double(db), "seconds": seconds]) }
  func stopped(_ reason: DictationStopReason, parts: [DictationPart]) {
    emit?("stopped", ["reason": reason.rawValue, "parts": parts.map(describe)])
  }

  private func describe(_ part: DictationPart) -> [String: Any] {
    ["name": part.name, "uri": folder.url(named: part.name)?.absoluteString ?? "", "sequence": part.sequence, "seconds": part.seconds,
     "continues": part.continues]
  }

  // MARK: uploads

  func upload(id: String, to url: URL, name: String, fields: [(String, String)], headers: [String: String], timeout: TimeInterval) async throws -> DictationReply {
    guard let part = folder.url(named: name) else { throw DictationUploadError.unreadable }
    let task = await MainActor.run { () -> UIBackgroundTaskIdentifier in
      uploads += 1
      awake()
      return UIApplication.shared.beginBackgroundTask(withName: "Håfa Baby voice typing") { [weak self] in self?.uploader.cancel(id) }
    }
    defer {
      Task { @MainActor in
        self.uploads -= 1
        self.awake()
        Self.endTask(task)
      }
    }
    return try await uploader.upload(id: id, to: url, part: part, fields: fields, headers: headers, timeout: timeout) { [weak self] sent, total in
      self?.emit?("progress", ["id": id, "sent": Double(sent), "total": Double(total)])
    }
  }

  // MARK: the phone

  /// On the main thread: the screen stays on while she talks and while her words are on their way, and not otherwise.
  private func awake() {
    UIApplication.shared.isIdleTimerDisabled = awakeRecording || uploads > 0
  }

  private static func beginTask() -> UIBackgroundTaskIdentifier {
    var task = UIBackgroundTaskIdentifier.invalid
    task = UIApplication.shared.beginBackgroundTask(withName: "Håfa Baby recording") {
      UIApplication.shared.endBackgroundTask(task)
      task = .invalid
    }
    return task
  }

  private static func endTask(_ task: UIBackgroundTaskIdentifier) {
    if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
  }
}
#endif
