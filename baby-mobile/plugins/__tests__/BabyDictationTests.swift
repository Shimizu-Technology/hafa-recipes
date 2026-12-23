import Foundation

// Host tests for modules/hafa-baby-dictation/ios/DictationCore.swift, compiled with it by plugins/baby-dictation.test.mjs.

struct TestFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}
func require(_ condition: Bool, _ message: String) throws {
  if !condition { throw TestFailure(message) }
}

/// The microphone: hands out its deliver closure, and remembers every start and stop.
final class FakeInput: DictationInput {
  var deliver: ((DictationBuffer) -> Void)?
  var starts = 0, stops = 0
  var fails = false
  func start(_ deliver: @escaping (DictationBuffer) -> Void) throws {
    if fails { throw TestFailure("no microphone") }
    starts += 1
    self.deliver = deliver
  }
  func stop() { stops += 1 }
}

final class FakeFile: DictationPartFile {
  let url: URL
  var frames = 0, closed = false
  var fails = false
  init(_ url: URL) throws {
    self.url = url
    FileManager.default.createFile(atPath: url.path, contents: Data("open".utf8))
  }
  func write(_ buffer: DictationBuffer) throws {
    if fails { throw TestFailure("write failed") }
    frames += buffer.frames
  }
  func close() { closed = true }
}

final class Heard: DictationRecorderEvents {
  var rolls: [DictationPart] = [], stops: [(DictationStopReason, [DictationPart])] = [], levels = 0
  func rolled(_ part: DictationPart) { rolls.append(part) }
  func level(db: Float, seconds: Double) { levels += 1 }
  func stopped(_ reason: DictationStopReason, parts: [DictationPart]) { stops.append((reason, parts)) }
}

final class Rig {
  let root: URL
  let folder: DictationFolder
  let input = FakeInput()
  let heard = Heard()
  var now = 0.0
  final class Space { var bytes: Int64 = 10 * 1024 * 1024 * 1024 }
  private let space: Space
  var free: Int64 { get { space.bytes } set { space.bytes = newValue } }
  var files: [FakeFile] = []
  var failNextFile = false
  lazy var recorder = DictationRecorder(input: input, folder: folder, events: heard, clock: { [unowned self] in self.now }) { [unowned self] url in
    if self.failNextFile { throw TestFailure("no file") }
    let file = try FakeFile(url)
    self.files.append(file)
    return file
  }

  init() throws {
    root = FileManager.default.temporaryDirectory.appendingPathComponent("baby-dictation-\(UUID().uuidString)", isDirectory: true)
    let space = Space()
    self.space = space
    folder = DictationFolder(root: root, free: { space.bytes })
    try folder.prepare()
  }

  /// 0.1 s buffers at 22.05 kHz through the latest deliver closure; `db` follows the clock.
  func talk(_ seconds: Double, _ db: (Double) -> Float = { _ in -20 }) {
    var at = 0.0
    while at < seconds - 0.0001 {
      now += 0.1
      input.deliver?(DictationBuffer(frames: 2205, sampleRate: 22050, db: db(at), payload: nil))
      at += 0.1
    }
  }
  var written: Int { files.reduce(0) { $0 + $1.frames } }
  var onDisk: [String] { ((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []).filter { $0 != "uploads" }.sorted() }
  deinit { try? FileManager.default.removeItem(at: root) }
}

/// Two seconds of speech then most of a second of quiet, against a quiet room.
let speech: (Double) -> Float = { at in at.truncatingRemainder(dividingBy: 2.8) < 2 ? -20 : -44 }

/// A server that answers from the test, or never.
final class StubServer: URLProtocol {
  static let lock = NSLock()
  nonisolated(unsafe) static var hold = false
  nonisolated(unsafe) static var seen: [URLRequest] = []
  nonisolated(unsafe) static var reply: (Int, String, [String: String]) = (200, "{}", [:])
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Self.lock.withLock { Self.seen.append(request) }
    if Self.hold { return }
    let (status, body, headers) = Self.reply
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(body.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

func cases() async throws {
  // MARK: rolling
  do {
    var planner = RollPlanner()
    for i in 0..<300 { planner.add(db: speech(Double(i) / 10), seconds: 0.1) }
    try require(!planner.due(partSeconds: RollPlanner.after - 1), "Rolled before three minutes")
    var talking = RollPlanner()
    for _ in 0..<300 { talking.add(db: -20, seconds: 0.1) }
    try require(!talking.due(partSeconds: RollPlanner.after + 1), "Rolled in plain speech")
    try require(talking.due(partSeconds: RollPlanner.last), "Didn't roll at the last point")
    var steady = RollPlanner()
    for _ in 0..<300 { steady.add(db: -30, seconds: 0.1) }
    try require(!steady.due(partSeconds: RollPlanner.force - 1), "Took steady noise for a pause")
    try require(steady.due(partSeconds: RollPlanner.force), "Steady noise didn't roll at the forced point")
  }

  // Rolls at a pause, between buffers: every frame in, one file each, nothing lost or doubled.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(RollPlanner.after + 20, speech)
    try require(rig.heard.rolls.count == 1, "Expected one roll, got \(rig.heard.rolls.count)")
    let fed = Int((RollPlanner.after + 20) * 10) * 2205
    try require(rig.written == fed, "Frames lost or doubled across the roll: \(rig.written) of \(fed)")
    try require(rig.files[0].closed && !rig.files[1].closed, "The old part wasn't closed, or the new one was")
    try require(rig.heard.rolls[0].seconds >= RollPlanner.after, "Rolled too early")
    try require(!rig.heard.rolls[0].continues, "The first part shouldn't continue another")
    try require(rig.input.starts == 1 && rig.input.stops == 0, "A roll touched the microphone or the session")
    // The roll came at a quiet buffer.
    let at = rig.heard.rolls[0].seconds - 0.1
    try require(speech(at) == -44, "Rolled mid-word at \(at)")
    let parts = rig.recorder.stop()
    try require(parts.count == 2 && parts[1].continues && parts[0].sequence < parts[1].sequence, "Parts out of order")
    try require(abs(parts.reduce(0) { $0 + $1.seconds } - (RollPlanner.after + 20)) < 0.01, "The seconds don't add up")
  }

  // Steady noise, no pause: rolls at the forced point.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(RollPlanner.force - 1) { _ in -30 }
    try require(rig.heard.rolls.isEmpty, "Rolled in steady noise before the forced point")
    rig.talk(2) { _ in -30 }
    try require(rig.heard.rolls.count == 1, "Didn't roll at the forced point")
  }

  // A call: finalised and kept. Its end never starts the microphone again.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(5)
    rig.recorder.handle(.interruptionBegan)
    try require(rig.recorder.state == .idle && rig.input.stops == 1, "A call didn't stop the microphone")
    try require(rig.heard.stops.count == 1 && rig.heard.stops[0].0 == .interrupted && rig.heard.stops[0].1.count == 1, "The call's stop wasn't reported with its part")
    try require(rig.files[0].closed, "The part wasn't written out")
    rig.recorder.handle(.interruptionEnded)
    try require(rig.input.starts == 1 && rig.recorder.state == .idle, "The end of a call started the microphone")
  }

  // Paused, a call and its end change nothing: paused stays paused.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(3)
    let paused = rig.recorder.pause()
    try require(paused.count == 1 && rig.files[0].closed && rig.input.stops == 1, "Pause didn't stop and write out the part")
    rig.recorder.handle(.interruptionBegan)
    rig.recorder.handle(.interruptionEnded)
    rig.recorder.handle(.background)
    try require(rig.recorder.state == .paused && rig.input.starts == 1 && rig.heard.stops.isEmpty, "Something other than Resume touched a paused recording")
    try rig.recorder.resume()
    rig.talk(2)
    let parts = rig.recorder.stop()
    try require(parts.count == 2 && parts[1].continues, "Resume didn't continue the same recording")
    try require(abs(rig.recorder.seconds - 5) < 0.01, "Seconds didn't carry across the pause")
  }

  // A pause with nothing new leaves no empty file behind.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(1)
    rig.recorder.pause()
    try rig.recorder.resume()
    let parts = rig.recorder.stop()
    try require(parts.count == 1 && rig.onDisk.count == 1, "An empty part was kept")
  }

  // Buffers from before a stop, or from an earlier start, never land.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    let first = rig.input.deliver
    rig.talk(1)
    rig.recorder.stop()
    first?(DictationBuffer(frames: 2205, sampleRate: 22050, db: -20, payload: nil))
    try rig.recorder.start()
    first?(DictationBuffer(frames: 2205, sampleRate: 22050, db: -20, payload: nil))
    try require(rig.written == 10 * 2205, "A late buffer was written: \(rig.written)")
  }

  // A microphone that stops sending sound at the hardware is stopped and kept.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(2)
    rig.now += 1.0
    rig.recorder.check()
    try require(rig.recorder.state == .recording, "Stopped before the stall time")
    rig.now += 1.0
    rig.recorder.check()
    try require(rig.heard.stops.first?.0 == .stalled && rig.files[0].closed, "A dead microphone wasn't stopped and kept")
  }

  // A route change: ignored while the start settles, stops and keeps after.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.recorder.handle(.routeChanged)
    rig.recorder.handle(.configurationChanged)
    try require(rig.recorder.state == .recording, "The start's own route change stopped it")
    rig.talk(2)
    rig.recorder.handle(.configurationChanged)
    try require(rig.heard.stops.first?.0 == .route, "A new microphone didn't stop and keep")
  }

  // Media services reset and backgrounding stop and keep.
  for (event, reason) in [(DictationSystemEvent.mediaReset, DictationStopReason.reset), (.background, .background)] {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(2)
    rig.recorder.handle(event)
    try require(rig.heard.stops.first?.0 == reason && rig.files[0].closed, "\(event) didn't stop and keep")
  }

  // A write that fails stops and keeps what was written; the phone filling up says so.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(2)
    rig.files[0].fails = true
    rig.free = 1
    rig.talk(0.1)
    try require(rig.heard.stops.first?.0 == .disk && rig.files[0].closed, "A full phone didn't stop and keep")
  }

  // A microphone that won't start leaves no file, and an almost full phone doesn't start at all.
  do {
    let rig = try Rig()
    rig.input.fails = true
    do { try rig.recorder.start(); throw TestFailure("Started without a microphone") } catch DictationFailure.startFailed {}
    try require(rig.onDisk.isEmpty && rig.recorder.state == .idle, "A failed start left a file or a state")
    rig.input.fails = false
    rig.free = 1
    do { try rig.recorder.start(); throw TestFailure("Started on a full phone") } catch DictationFailure.diskFull {}
    try require(rig.onDisk.isEmpty, "A full phone got a file")
  }

  // A second start while recording is refused, not a second microphone.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    do { try rig.recorder.start(); throw TestFailure("Started twice") } catch DictationFailure.busy {}
    try require(rig.input.starts == 1, "Two microphones")
  }

  // Discard deletes every file of the recording, the open one included.
  do {
    let rig = try Rig()
    try rig.recorder.start()
    rig.talk(RollPlanner.after + 5, speech)
    try require(rig.onDisk.count == 2, "Expected two parts on disk")
    rig.recorder.discard()
    try require(rig.onDisk.isEmpty && rig.recorder.state == .idle && rig.input.stops == 1, "Discard left files or a microphone")
  }

  // MARK: files
  do {
    let rig = try Rig()
    let good = rig.folder.newPart().lastPathComponent
    try require(rig.folder.url(named: good) != nil, "Refused its own name")
    for bad in ["../secrets", "part-x.m4a", "/etc/passwd", "part-\(UUID().uuidString).m4a/../../x"] {
      try require(rig.folder.url(named: bad) == nil, "Accepted \(bad)")
    }
    let keep = rig.folder.newPart(), stray = rig.folder.newPart(), body = rig.folder.uploads.appendingPathComponent("a.body"),
      sending = rig.folder.uploads.appendingPathComponent("b.body")
    for url in [keep, stray, body, sending] { FileManager.default.createFile(atPath: url.path, contents: Data("x".utf8)) }
    rig.folder.sweep(keep: [keep.lastPathComponent], sending: ["b.body"])
    try require(rig.onDisk == [keep.lastPathComponent], "Sweep kept a stray or dropped a kept part")
    try require(!FileManager.default.fileExists(atPath: body.path) && FileManager.default.fileExists(atPath: sending.path), "Sweep got the upload bodies wrong")
    let values = try rig.root.resourceValues(forKeys: [.isExcludedFromBackupKey])
    try require(values.isExcludedFromBackup == true, "The folder isn't excluded from backup")
    rig.folder.wipe()
    try require(!FileManager.default.fileExists(atPath: rig.root.path), "Wipe left the folder")
  }

  // MARK: upload
  do {
    let rig = try Rig()
    let part = rig.folder.newPart()
    let audio = Data((0..<(300 * 1024)).map { UInt8($0 % 251) })
    try audio.write(to: part)
    let body = rig.folder.uploads.appendingPathComponent("test.body")
    try DictationMultipart.write(part: part, name: part.lastPathComponent, fields: [("request_id", "r-1")], boundary: "B", to: body)
    let written = try Data(contentsOf: body)
    let head = Data("--B\r\nContent-Disposition: form-data; name=\"request_id\"\r\n\r\nr-1\r\n--B\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(part.lastPathComponent)\"\r\nContent-Type: audio/mp4\r\n\r\n".utf8)
    try require(written == head + audio + Data("\r\n--B--\r\n".utf8), "The multipart body isn't exact")
    try FileManager.default.removeItem(at: body)

    let uploader = DictationUploader(folder: rig.folder, protocols: [StubServer.self])
    StubServer.reply = (200, "{\"request_id\":\"r-1\",\"text\":\"Juniper slept.\"}", ["Retry-After": "5"])
    let reply = try await uploader.upload(id: "u1", to: URL(string: "https://api.example/api/v1/baby/dictation")!, part: part,
                                          fields: [("request_id", "r-1")], headers: ["Authorization": "Bearer t"], timeout: 30) { _, _ in }
    try require(reply.status == 200 && reply.body.contains("Juniper slept."), "Wrong reply")
    try require(reply.headers.first { $0.key.lowercased() == "retry-after" }?.value == "5", "Headers lost")
    let request = StubServer.seen.last
    try require(request?.value(forHTTPHeaderField: "Authorization") == "Bearer t", "Token not on the request")
    try require(request?.value(forHTTPHeaderField: "Cookie") == nil, "A cookie went with it")
    try require(request?.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=") == true, "Not multipart")
    try require(((try? FileManager.default.contentsOfDirectory(atPath: rig.folder.uploads.path)) ?? []).isEmpty, "An upload body was left behind")

    // Cancel before the request starts: it never reaches the server.
    let before = StubServer.seen.count
    uploader.cancel("u2")
    do {
      _ = try await uploader.upload(id: "u2", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("A cancelled upload went")
    } catch DictationUploadError.cancelled {}
    try require(StubServer.seen.count == before, "A cancelled upload reached the server")

    // Cancel mid-request, and a time limit that runs out: both end it and leave nothing behind.
    StubServer.hold = true
    let held = Task { try await uploader.upload(id: "u3", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in } }
    for _ in 0..<50 where StubServer.seen.count == before { try await Task.sleep(nanoseconds: 20_000_000) }
    uploader.cancel("u3")
    do { _ = try await held.value; throw TestFailure("Cancel didn't end the request") } catch DictationUploadError.cancelled {}
    do {
      _ = try await uploader.upload(id: "u4", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 0.3) { _, _ in }
      throw TestFailure("No time limit")
    } catch DictationUploadError.timedOut {}
    StubServer.hold = false
    try require(((try? FileManager.default.contentsOfDirectory(atPath: rig.folder.uploads.path)) ?? []).isEmpty, "A cancelled upload left its body")

    // A part that's gone says so, rather than sending nothing.
    try FileManager.default.removeItem(at: part)
    do {
      _ = try await uploader.upload(id: "u5", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("Sent a missing part")
    } catch DictationUploadError.unreadable {}
  }
}

@main
struct BabyDictationTests {
  static func main() async {
    do {
      try await cases()
      print("Baby dictation cases passed")
    } catch {
      print("FAILED: \(error.localizedDescription)")
      exit(1)
    }
  }
}
