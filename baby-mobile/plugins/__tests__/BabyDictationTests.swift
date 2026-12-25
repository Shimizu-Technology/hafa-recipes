import Foundation

// Host tests for modules/hafa-baby-dictation/ios/DictationCore.swift, compiled with it by plugins/baby-dictation.test.mjs.

struct TestFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}
func require(_ condition: Bool, _ message: String) throws {
  if !condition { throw TestFailure(message) }
}
/// The app's id for a recording, as JavaScript passes it to `start` (lower case, as `randomUUID` makes it).
let testSession = "0f8fad5b-d9cb-469f-a165-70867728950e"

/// The microphone: hands out its deliver closure, remembers every start, restart and stop, and holds back `tail` (sound
/// captured but not yet delivered, as the tap's queue and the converter hold it) until it's stopped.
final class FakeInput: DictationInput {
  var deliver: ((DictationBuffer) -> Void)?
  var starts = 0, stops = 0, restarts = 0
  var fails = false, restartFails = false
  var tail: [DictationBuffer] = []
  func start(_ deliver: @escaping (DictationBuffer) -> Void) throws {
    if fails { throw TestFailure("no microphone") }
    starts += 1
    self.deliver = deliver
  }
  func restart() throws {
    if restartFails { throw TestFailure("no engine") }
    restarts += 1
  }
  func stop() -> [DictationBuffer] {
    stops += 1
    defer { tail = [] }
    return tail
  }
}

final class FakeFile: DictationPartFile {
  let url: URL
  var frames = 0, closed = false
  var fails = false, completes = true
  init(_ url: URL) throws {
    self.url = url
    FileManager.default.createFile(atPath: url.path, contents: Data("open".utf8))
  }
  func write(_ buffer: DictationBuffer) throws {
    if fails { throw TestFailure("write failed") }
    frames += buffer.frames
  }
  /// Like the real file: it opens afterwards if it finalised and something was written, whatever failed on the way.
  func close() -> Bool { closed = true; return completes && frames > 0 }
}

final class Heard: DictationRecorderEvents {
  var rolls: [DictationPart] = [], stops: [(DictationStopReason, [DictationPart])] = [], levels = 0, lost: [Double] = []
  func rolled(_ part: DictationPart) { rolls.append(part) }
  func lost(seconds: Double) { lost.append(seconds) }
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

/// A server that answers from the test, or never. A 3xx with a Location asks the session to follow it.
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
    if (300..<400).contains(status), let location = headers["Location"], let next = URL(string: location) {
      var onward = request
      onward.url = next
      client?.urlProtocol(self, wasRedirectedTo: onward, redirectResponse: response)
    }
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
    try rig.recorder.start(session: testSession)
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
    // Both parts are named for the session that started them, in upper case, each with its own part id.
    let prefix = "part-\(testSession.uppercased())-"
    try require(parts.allSatisfy { $0.name.hasPrefix(prefix) && rig.folder.url(named: $0.name) != nil }, "A part isn't named for its session: \(parts.map(\.name))")
    try require(parts[0].name != parts[1].name, "Two parts share a name")
    try require(abs(parts.reduce(0) { $0 + $1.seconds } - (RollPlanner.after + 20)) < 0.01, "The seconds don't add up")
  }

  // Steady noise, no pause: rolls at the forced point.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(RollPlanner.force - 1) { _ in -30 }
    try require(rig.heard.rolls.isEmpty, "Rolled in steady noise before the forced point")
    rig.talk(2) { _ in -30 }
    try require(rig.heard.rolls.count == 1, "Didn't roll at the forced point")
  }

  // A call: finalised and kept. Its end never starts the microphone again.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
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
    try rig.recorder.start(session: testSession)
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
    try rig.recorder.start(session: testSession)
    rig.talk(1)
    rig.recorder.pause()
    try rig.recorder.resume()
    let parts = rig.recorder.stop()
    try require(parts.count == 1 && rig.onDisk.count == 1, "An empty part was kept")
  }

  // Buffers from before a stop, or from an earlier start, never land.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    let first = rig.input.deliver
    rig.talk(1)
    rig.recorder.stop()
    first?(DictationBuffer(frames: 2205, sampleRate: 22050, db: -20, payload: nil))
    try rig.recorder.start(session: testSession)
    first?(DictationBuffer(frames: 2205, sampleRate: 22050, db: -20, payload: nil))
    try require(rig.written == 10 * 2205, "A late buffer was written: \(rig.written)")
  }

  // A microphone that stops sending sound at the hardware is stopped and kept.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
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
    try rig.recorder.start(session: testSession)
    rig.recorder.handle(.routeChanged)
    try require(rig.recorder.state == .recording, "The start's own route change stopped it")
    rig.talk(2)
    rig.recorder.handle(.routeChanged)
    try require(rig.heard.stops.first?.0 == .route, "A new microphone didn't stop and keep")
  }

  // AirPods taking over as she starts: the engine stops itself, and is rebuilt once in the same part, with what she'd
  // said so far kept. Never twice, never after the first second, and never for a recording already paused or stopped.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(0.3)
    rig.recorder.handle(.configurationChanged)
    try require(rig.recorder.state == .recording && rig.input.restarts == 1 && rig.input.starts == 1, "The Bluetooth start wasn't rebuilt once")
    rig.now += 1.0
    rig.recorder.check()
    try require(rig.recorder.state == .recording, "The rebuilt engine counted as stalled")
    rig.talk(2)
    try require(rig.files.count == 1 && rig.written == 23 * 2205, "The rebuild lost sound or opened a new part: \(rig.written)")
    rig.recorder.handle(.configurationChanged)
    try require(rig.heard.stops.first?.0 == .route && rig.input.restarts == 1, "A change after the first second was rebuilt")
    try require(rig.recorder.stop().count == 1, "What she said before the rebuild wasn't kept")
  }
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.recorder.handle(.configurationChanged)
    rig.recorder.handle(.configurationChanged)
    try require(rig.input.restarts == 1 && rig.heard.stops.first?.0 == .route, "A second change in the first second was rebuilt again")
  }
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(0.2)
    rig.input.restartFails = true
    rig.recorder.handle(.configurationChanged)
    try require(rig.heard.stops.first?.0 == .route && rig.recorder.state == .idle && rig.heard.stops[0].1.count == 1, "A failed rebuild didn't stop and keep, with its reason")
  }
  for first in [DictationSystemEvent.interruptionBegan, .background] {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(0.2)
    rig.recorder.handle(first)
    rig.recorder.handle(.configurationChanged)
    try require(rig.input.restarts == 0 && rig.input.starts == 1 && rig.recorder.state == .idle, "\(first) didn't beat the rebuild")
  }
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(0.2)
    rig.recorder.pause()
    rig.recorder.handle(.configurationChanged)
    try require(rig.input.restarts == 0 && rig.recorder.state == .paused, "Pause didn't beat the rebuild")
    _ = rig.recorder.stop()
    rig.recorder.handle(.configurationChanged)
    try rig.recorder.start(session: testSession)
    rig.recorder.discard()
    rig.recorder.handle(.configurationChanged)
    try require(rig.input.restarts == 0 && rig.recorder.state == .idle, "Stop or discard didn't beat the rebuild")
  }

  // The last word: sound already captured when she taps Pause or Done goes into the part. Discard drops it.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(2)
    let word = DictationBuffer(frames: 6615, sampleRate: 22050, db: -20, payload: nil)
    rig.input.tail = [word]
    let paused = rig.recorder.pause()
    try require(abs(paused[0].seconds - 2.3) < 0.001 && rig.written == 20 * 2205 + 6615, "Pause cut off the last word")
    try rig.recorder.resume()
    rig.talk(1)
    rig.input.tail = [word, word]
    let parts = rig.recorder.stop()
    try require(abs(parts[1].seconds - 1.6) < 0.001, "Done cut off the last word")
    try rig.recorder.start(session: testSession)
    rig.talk(1)
    let before = rig.written
    rig.input.tail = [word]
    rig.recorder.discard()
    try require(rig.written == before, "Discard wrote what was still on its way")
  }
  // A call or locking the phone keeps the last word too.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(1)
    rig.input.tail = [DictationBuffer(frames: 2205, sampleRate: 22050, db: -20, payload: nil)]
    rig.recorder.handle(.interruptionBegan)
    try require(abs((rig.heard.stops.first?.1.first?.seconds ?? 0) - 1.1) < 0.001, "A call cut off the last word")
  }

  // Free space while she talks: looked at every few seconds and at every roll, and the recording stops and keeps what it
  // has while there's still room to write it out.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(3)
    rig.free = DictationFolder.continueFree - 1
    rig.recorder.check()
    try require(rig.recorder.state == .recording, "Looked at free space every half second")
    rig.talk(DictationRecorder.spaceInterval)
    rig.recorder.check()
    try require(rig.heard.stops.first?.0 == .disk && rig.files[0].closed && rig.heard.stops[0].1.count == 1, "A filling phone didn't stop and keep")
  }
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(RollPlanner.after - 1, speech)
    rig.free = DictationFolder.continueFree - 1
    rig.talk(10, speech)
    try require(rig.heard.stops.first?.0 == .disk && rig.heard.rolls.isEmpty && rig.files.count == 1, "A roll opened a new part on a full phone")
  }
  // A part that didn't finalise is never handed back as good, and its file goes.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(2)
    rig.files[0].completes = false
    let parts = rig.recorder.stop()
    try require(parts.isEmpty && rig.onDisk.isEmpty, "A part that didn't finalise was returned or kept")
    try require(rig.heard.lost.count == 1 && abs(rig.heard.lost[0] - 2) < 0.01, "The lost seconds weren't reported")
  }
  // A part that won't finalise at a roll: she's told how much is gone, the recording stops there, and no part is
  // reported twice. First the only part, then the second after a good roll.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(5, speech)
    rig.files[0].completes = false
    rig.talk(RollPlanner.force, speech)
    try require(rig.heard.lost.count == 1 && rig.heard.lost[0] >= RollPlanner.after, "A lost first part wasn't reported")
    try require(rig.heard.stops.count == 1 && rig.heard.stops[0].0 == .error && rig.heard.stops[0].1.isEmpty, "A lost part didn't stop the recording")
    try require(rig.heard.rolls.isEmpty && rig.files.count == 1 && rig.onDisk.isEmpty, "Carried on past a lost part, or kept it")
    try require(rig.recorder.state == .idle, "Still recording after a lost part")
  }
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(RollPlanner.after + 20, speech)
    try require(rig.heard.rolls.count == 1 && rig.files.count == 2, "Expected one good roll first")
    rig.files[1].completes = false
    rig.talk(RollPlanner.force + 5, speech)
    try require(rig.heard.rolls.count == 1, "The part before a lost one was reported again")
    try require(rig.heard.lost.count == 1 && rig.heard.stops.first?.0 == .error, "A lost second part didn't stop and say so")
    try require(rig.heard.stops[0].1.map(\.name) == [rig.heard.rolls[0].name], "The stop didn't hand back exactly the part kept")
    try require(rig.onDisk == [rig.heard.rolls[0].name], "The lost part's file stayed, or the kept one went")
  }
  // Disk full at a roll whose part won't finalise: the stop says disk.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(5, speech)
    rig.files[0].completes = false
    rig.talk(RollPlanner.after - 5, speech)
    rig.free = DictationFolder.continueFree + 1
    rig.talk(RollPlanner.force, speech)
    try require(rig.heard.lost.count == 1 && rig.heard.stops.first.map { [.disk, .error].contains($0.0) } == true, "A lost part on a filling phone wasn't reported")
  }
  // The first part of a recording never continues another, even after an empty first stretch.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.recorder.pause()
    try rig.recorder.resume()
    rig.talk(1)
    let parts = rig.recorder.stop()
    try require(parts.count == 1 && !parts[0].continues, "The first part said it continued another")
  }

  // MARK: background time
  do {
    var begun: [Int] = [], ended: [Int] = [], expiries: [() -> Void] = [], order: [String] = []
    let tasks = DictationBackgroundTasks(begin: { _, expired in
      begun.append(begun.count + 100)
      expiries.append(expired)
      return begun.last
    }, end: { ended.append($0); order.append("end") })
    // Time runs out: the work is cancelled, then the task ends, once, there and then.
    let upload = tasks.begin("upload") { order.append("cancel") }
    expiries[0]()
    try require(ended == [100] && order == ["cancel", "end"], "The expired task wasn't ended there and then, after the cancel")
    tasks.end(upload)
    expiries[0]()
    try require(ended == [100], "The task was ended twice")
    // Done first: ended once, and a late expiry does nothing.
    let closing = tasks.begin("closing")
    tasks.end(closing)
    tasks.end(closing)
    expiries[1]()
    try require(ended == [100, 101] && tasks.running == 0, "A finished task was ended again")
    // Expired before begin had returned: still ended.
    let eager = DictationBackgroundTasks(begin: { _, expired in expired(); return 7 }, end: { ended.append($0) })
    _ = eager.begin("eager")
    try require(ended.last == 7 && eager.running == 0 && eager.remembered == 0, "An expiry during begin left the task running")
    // An end for a task that's over, or never was, leaves nothing behind.
    tasks.end(upload)
    tasks.end(closing)
    tasks.end(999)
    try require(tasks.remembered == 0, "Ended ids were kept")
  }

  // Media services reset and backgrounding stop and keep.
  for (event, reason) in [(DictationSystemEvent.mediaReset, DictationStopReason.reset), (.background, .background)] {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(2)
    rig.recorder.handle(event)
    try require(rig.heard.stops.first?.0 == reason && rig.files[0].closed, "\(event) didn't stop and keep")
  }

  // A write that fails stops and keeps what was written, with room left: an error, not a full phone.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(2)
    rig.files[0].fails = true
    rig.talk(0.1)
    try require(rig.heard.stops.first?.0 == .error && rig.files[0].closed, "A failed write didn't stop and keep, as an error")
    try require(rig.heard.stops[0].1.count == 1 && abs(rig.heard.stops[0].1[0].seconds - 2) < 0.01 && rig.heard.lost.isEmpty, "A failed write lost what came before it")
  }
  // The same failed write on a phone that's full says so: the write decides, before any look at free space.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(2)
    rig.files[0].fails = true
    rig.free = 1
    // One buffer: the write fails on it, before the periodic look at free space comes round.
    rig.talk(0.1)
    try require(rig.heard.stops.first?.0 == .disk && rig.files[0].closed, "A full phone didn't stop and keep")
    try require(rig.heard.stops[0].1.count == 1 && abs(rig.heard.stops[0].1[0].seconds - 2) < 0.01, "The part written before the failure wasn't handed back")
    try require(rig.onDisk == [rig.heard.stops[0].1[0].name] && rig.heard.lost.isEmpty, "The kept part went, or was called lost")
  }

  // A microphone that won't start leaves no file, and an almost full phone doesn't start at all.
  do {
    let rig = try Rig()
    rig.input.fails = true
    do { try rig.recorder.start(session: testSession); throw TestFailure("Started without a microphone") } catch DictationFailure.startFailed {}
    try require(rig.onDisk.isEmpty && rig.recorder.state == .idle, "A failed start left a file or a state")
    rig.input.fails = false
    rig.free = 1
    do { try rig.recorder.start(session: testSession); throw TestFailure("Started on a full phone") } catch DictationFailure.diskFull {}
    try require(rig.onDisk.isEmpty, "A full phone got a file")
  }

  // A second start while recording is refused, not a second microphone.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    do { try rig.recorder.start(session: testSession); throw TestFailure("Started twice") } catch DictationFailure.busy {}
    try require(rig.input.starts == 1, "Two microphones")
  }

  // Discard deletes every file of the recording, the open one included.
  do {
    let rig = try Rig()
    try rig.recorder.start(session: testSession)
    rig.talk(RollPlanner.after + 5, speech)
    try require(rig.onDisk.count == 2, "Expected two parts on disk")
    rig.recorder.discard()
    try require(rig.onDisk.isEmpty && rig.recorder.state == .idle && rig.input.stops == 1, "Discard left files or a microphone")
    try require(rig.heard.lost.isEmpty && rig.heard.stops.isEmpty, "Discard reported what it deleted as lost or stopped")
  }

  // MARK: files
  do {
    let rig = try Rig()
    let good = rig.folder.newPart(session: testSession).lastPathComponent
    try require(rig.folder.url(named: good) != nil, "Refused its own name")
    for bad in ["../secrets", "part-x.m4a", "/etc/passwd", "part-\(UUID().uuidString).m4a/../../x", "part-\(UUID().uuidString).m4a",
                good + "\n", "\n" + good, good.lowercased(), "part-\(UUID().uuidString)-\(UUID().uuidString)-\(UUID().uuidString).m4a"] {
      try require(rig.folder.url(named: bad) == nil, "Accepted \(bad.debugDescription)")
    }
    // A session id that isn't a UUID never names a part, and a start with one is refused.
    for bad in ["", "not-a-uuid", testSession + "\n", "../\(testSession)", String(testSession.dropLast())] {
      try require(DictationFolder.sessionName(bad) == nil, "Took \(bad.debugDescription) for a session id")
    }
    do { try rig.recorder.start(session: "id-1"); throw TestFailure("Started with a session that isn't a UUID") } catch DictationFailure.invalidSession {}
    try require(rig.recorder.state == .idle && rig.input.starts == 0, "A refused start touched the microphone")
    let keep = rig.folder.newPart(session: testSession), stray = rig.folder.newPart(session: testSession), uploading = rig.folder.newPart(session: testSession),
      body = rig.folder.uploads.appendingPathComponent("a.body"), sending = rig.folder.uploads.appendingPathComponent("b.body")
    for url in [keep, stray, uploading, body, sending] { FileManager.default.createFile(atPath: url.path, contents: Data("x".utf8)) }
    rig.folder.reserve([uploading.lastPathComponent, "b.body"])
    try rig.folder.sweep(keep: [keep.lastPathComponent])
    try require(rig.onDisk == [keep.lastPathComponent, uploading.lastPathComponent].sorted(), "Sweep kept a stray, or took a kept or uploading part")
    try require(!FileManager.default.fileExists(atPath: body.path) && FileManager.default.fileExists(atPath: sending.path), "Sweep got the upload bodies wrong")
    try rig.folder.remove([uploading.lastPathComponent])
    try require(FileManager.default.fileExists(atPath: uploading.path), "Remove took a part an upload holds")
    rig.folder.release([uploading.lastPathComponent, "b.body"])
    try rig.folder.sweep(keep: [keep.lastPathComponent])
    try require(rig.onDisk == [keep.lastPathComponent], "A released part was still held")
    // A part that's gone already is fine to remove, and so is a folder already wiped.
    try rig.folder.remove([rig.folder.newPart(session: testSession).lastPathComponent])
    // A delete the disk refuses says so, never quietly: here a folder this host can't write to. Every file is still
    // tried, the part stays on disk, and the next sweep that can takes it.
    if getuid() != 0 {
      let stuck = rig.folder.newPart(session: testSession), stuckBody = rig.folder.uploads.appendingPathComponent("c.body")
      for url in [stuck, stuckBody] { FileManager.default.createFile(atPath: url.path, contents: Data("x".utf8)) }
      // A recording under way, whose own discard will be refused below.
      try rig.recorder.start(session: testSession)
      rig.talk(1)
      try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: rig.root.path)
      defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: rig.root.path) }
      do { try rig.folder.remove([stuck.lastPathComponent]); throw TestFailure("A refused remove said it was done") } catch DictationFolder.RemoveError.failed {}
      do { try rig.folder.sweep(keep: [keep.lastPathComponent]); throw TestFailure("A refused sweep said it was done") } catch DictationFolder.RemoveError.failed {}
      try require(FileManager.default.fileExists(atPath: stuck.path), "A refused delete took the part anyway")
      try require(!FileManager.default.fileExists(atPath: stuckBody.path), "A refused delete stopped the sweep before the upload bodies")
      // Its discard, refused too: what it couldn't delete is held by nothing, so the next sweep takes it.
      let recorded = rig.recorder.held
      rig.recorder.discard()
      try require(!recorded.isEmpty && recorded.isSubset(of: Set(rig.onDisk)), "The refused discard took its file anyway")
      try require(rig.recorder.held.isEmpty && rig.recorder.state == .idle, "A refused discard kept holding its files")
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: rig.root.path)
      try rig.folder.sweep(keep: [keep.lastPathComponent])
      try require(rig.onDisk == [keep.lastPathComponent], "The next sweep left a part the disk had refused")
      // A wipe the disk refuses says so too, and the next one finishes it.
      let body = rig.folder.uploads.appendingPathComponent("d.body")
      let index = rig.root.appendingPathComponent("sessions")
      try FileManager.default.createDirectory(at: index, withIntermediateDirectories: true)
      let first = rig.root.appendingPathComponent("a.m4a"), last = rig.root.appendingPathComponent("zz.m4a")
      for url in [body, first, last, index.appendingPathComponent("s.json")] { FileManager.default.createFile(atPath: url.path, contents: Data("x".utf8)) }
      try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: rig.folder.uploads.path)
      do { try rig.folder.wipe(); throw TestFailure("A refused wipe said it was done") } catch DictationFolder.RemoveError.failed {}
      try require(FileManager.default.fileExists(atPath: body.path), "A refused wipe took the file anyway")
      try require(![first, last, index].contains { FileManager.default.fileExists(atPath: $0.path) }, "One refused file kept the others from being wiped")
      try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: rig.folder.uploads.path)
      try rig.folder.wipe()
      try require(!FileManager.default.fileExists(atPath: rig.root.path), "The next wipe left the folder")
      try rig.folder.wipe()
      try rig.folder.prepare()
    }
    let values = try rig.root.resourceValues(forKeys: [.isExcludedFromBackupKey])
    try require(values.isExcludedFromBackup == true, "The folder isn't excluded from backup")
    try rig.folder.wipe()
    try require(!FileManager.default.fileExists(atPath: rig.root.path), "Wipe left the folder")
  }

  // MARK: the sessions' index: "can't read" is never "nothing there".
  do {
    let rig = try Rig()
    let folder = rig.folder
    try require(try folder.listIndex() == [] && (try folder.readIndex("s1.json")) == nil, "No index yet wasn't an empty one")
    try folder.writeIndex("s1.json", "{\"v\":3}")
    try folder.writeIndex("s2.json", "{\"v\":3,\"id\":\"s2\"}")
    try folder.writeIndex("s1.json", "{\"v\":3,\"id\":\"s1\"}")
    try require(try folder.listIndex() == ["s1.json", "s2.json"], "The index didn't list what was written")
    try require(try folder.readIndex("s1.json") == "{\"v\":3,\"id\":\"s1\"}", "A rewrite didn't replace the file whole")
    for bad in ["../x.json", "s1", "s1.json\n", "s1.json/../../x.json", "", "a b.json", "/etc/passwd"] {
      do { _ = try folder.readIndex(bad); throw TestFailure("Read \(bad)") } catch DictationFolder.IndexError.invalidName {}
      do { try folder.writeIndex(bad, "x"); throw TestFailure("Wrote \(bad)") } catch DictationFolder.IndexError.invalidName {}
    }
    // A sweep of the parts leaves the index alone; a remove of one, or of a file that's gone, is fine.
    let part = folder.newPart(session: testSession)
    FileManager.default.createFile(atPath: part.path, contents: Data("x".utf8))
    try folder.sweep(keep: [])
    try require(try folder.listIndex().count == 2 && !FileManager.default.fileExists(atPath: part.path), "A sweep took the index, or kept a stray part")
    try folder.removeIndex("s2.json")
    try folder.removeIndex("s2.json")
    try require(try folder.listIndex() == ["s1.json"], "Remove took the wrong file")
    // A file that's there but can't be read (here a folder in its place) throws: it's never taken as gone.
    try FileManager.default.createDirectory(at: folder.index.appendingPathComponent("s3.json"), withIntermediateDirectories: true)
    do { _ = try folder.readIndex("s3.json"); throw TestFailure("An unreadable file read as missing") } catch DictationFolder.IndexError.unavailable {}
    try FileManager.default.removeItem(at: folder.index.appendingPathComponent("s3.json"))
    // A folder that can't be listed throws too (a locked phone can't read; this host can't open it).
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: folder.index.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.index.path) }
    if getuid() != 0 {
      do { _ = try folder.listIndex(); throw TestFailure("A folder that can't be read listed as empty") } catch DictationFolder.IndexError.unavailable {}
      do { _ = try folder.readIndex("s1.json"); throw TestFailure("A file that can't be read read as missing") } catch DictationFolder.IndexError.unavailable {}
      do { try folder.writeIndex("s4.json", "x"); throw TestFailure("A write that can't happen said it did") } catch DictationFolder.IndexError.unavailable {}
    }
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.index.path)
    // Clearing needs nothing read, and a wipe takes the index with everything else.
    try folder.writeIndex("s5.json", "x")
    try folder.clearIndex()
    try folder.clearIndex()
    try require(try folder.listIndex() == [], "Clear left the index")
    try folder.writeIndex("s6.json", "x")
    try folder.wipe()
    try require(try folder.listIndex() == [] && !FileManager.default.fileExists(atPath: folder.index.path), "Wipe left the index")
  }

  // MARK: upload
  do {
    let rig = try Rig()
    let part = rig.folder.newPart(session: testSession)
    let audio = Data((0..<(300 * 1024)).map { UInt8($0 % 251) })
    try audio.write(to: part)
    let body = rig.folder.uploads.appendingPathComponent("test.body")
    try require(DictationMultipart.create(body), "No body file")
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

    // Time running out in the background cancels that attempt: the part stays, and it goes again later as a new attempt.
    // An expiry or a Cancel that comes after an attempt is over touches nothing, and its id is never used again.
    StubServer.hold = true
    let attempt = DictationUploadRace()
    let expiring = Task { try await uploader.upload(id: "u6", to: URL(string: "https://api.example/x")!, part: part, fields: [("request_id", "r-6")], headers: [:], timeout: 30, attempt: attempt) { _, _ in } }
    let seenBefore = StubServer.seen.count
    for _ in 0..<100 where StubServer.seen.count == seenBefore { try await Task.sleep(nanoseconds: 20_000_000) }
    attempt.cancel()
    do { _ = try await expiring.value; throw TestFailure("The expired upload went on") } catch DictationUploadError.cancelled {}
    StubServer.hold = false
    try require(FileManager.default.fileExists(atPath: part.path), "The expired upload took its part")
    attempt.cancel()
    uploader.cancel("u6")
    try require(uploader.held == 0, "A Cancel after the end was held for the next attempt")
    do {
      _ = try await uploader.upload(id: "u6", to: URL(string: "https://api.example/x")!, part: part, fields: [("request_id", "r-6")], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("An attempt's id was used twice")
    } catch DictationUploadError.refused {}
    let again = try await uploader.upload(id: "u6-again", to: URL(string: "https://api.example/x")!, part: part, fields: [("request_id", "r-6")], headers: [:], timeout: 30) { _, _ in }
    try require(again.status == 200, "The same part couldn't go again as a new attempt")

    // A sweep while a request is on its way leaves its part and its body alone.
    StubServer.hold = true
    let swept = Task { try await uploader.upload(id: "u7", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in } }
    let seenSweep = StubServer.seen.count
    for _ in 0..<100 where StubServer.seen.count == seenSweep { try await Task.sleep(nanoseconds: 20_000_000) }
    try rig.folder.sweep(keep: [])
    let bodies = (try? FileManager.default.contentsOfDirectory(atPath: rig.folder.uploads.path)) ?? []
    try require(FileManager.default.fileExists(atPath: part.path) && bodies.count == 1, "A sweep took an upload's part or body")
    uploader.cancelAll()
    do { _ = try await swept.value; throw TestFailure("cancelAll didn't end the request") } catch DictationUploadError.cancelled {}
    StubServer.hold = false

    // The same upload twice at once is refused, not sent twice.
    StubServer.hold = true
    let first = Task { try await uploader.upload(id: "u8", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in } }
    let seenTwice = StubServer.seen.count
    for _ in 0..<100 where StubServer.seen.count == seenTwice { try await Task.sleep(nanoseconds: 20_000_000) }
    do {
      _ = try await uploader.upload(id: "u8", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("The same upload went twice")
    } catch DictationUploadError.refused {}
    uploader.cancel("u8")
    _ = try? await first.value
    StubServer.hold = false

    // A part that's gone says so, rather than sending nothing.
    try FileManager.default.removeItem(at: part)
    do {
      _ = try await uploader.upload(id: "u5", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("Sent a missing part")
    } catch DictationUploadError.unreadable {}
  }

  // Cancel while the body is still being written (Cancel, sign-out): it stops there, nothing goes, nothing stays.
  do {
    let rig = try Rig()
    let part = rig.folder.newPart(session: testSession)
    try Data(count: 1024 * 1024).write(to: part)
    let uploader = DictationUploader(folder: rig.folder, protocols: [StubServer.self])
    var chunks = 0
    uploader.willWriteChunk = {
      chunks += 1
      if chunks == 2 { uploader.cancelAll() }
    }
    let before = StubServer.seen.count
    do {
      _ = try await uploader.upload(id: "w1", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("An upload cancelled mid-body went")
    } catch DictationUploadError.cancelled {}
    try require(chunks == 2 && StubServer.seen.count == before, "The body kept being written, or the request went")
    try require(((try? FileManager.default.contentsOfDirectory(atPath: rig.folder.uploads.path)) ?? []).isEmpty, "The half-written body stayed")
    try require(FileManager.default.fileExists(atPath: part.path), "Cancel took the part")
  }

  // Sign-out: a wipe takes everything, uploads' files included, and an upload that comes after finds nothing to send
  // and leaves nothing behind.
  do {
    let rig = try Rig()
    let part = rig.folder.newPart(session: testSession)
    try Data("audio".utf8).write(to: part)
    rig.folder.reserve([part.lastPathComponent])
    try rig.folder.wipe()
    try require(!FileManager.default.fileExists(atPath: rig.root.path), "Wipe spared a reserved part")
    let uploader = DictationUploader(folder: rig.folder, protocols: [StubServer.self])
    do {
      _ = try await uploader.upload(id: "w2", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
      throw TestFailure("Sent after a wipe")
    } catch DictationUploadError.unreadable {}
    try require(!FileManager.default.fileExists(atPath: rig.root.path), "An upload after a wipe made the folder again")
  }

  // After a cold launch, uploads/ isn't there yet: the first upload makes it.
  do {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("baby-dictation-cold-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let folder = DictationFolder(root: root)
    let part = folder.newPart(session: testSession)
    try Data("audio".utf8).write(to: part)
    StubServer.reply = (200, "{}", [:])
    let reply = try await DictationUploader(folder: folder, protocols: [StubServer.self]).upload(
      id: "c1", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
    try require(reply.status == 200, "The first upload after a cold launch failed")
  }

  // HTTPS only (plain HTTP to a development machine), and never a redirect: a 307 sends neither body nor token on.
  do {
    let development = ["http://localhost:8000/x", "http://127.0.0.1:8000/x", "http://192.168.1.20:8000/x", "http://10.0.0.5/x",
                       "http://172.16.0.9/x", "http://mac.local/x"]
    for good in ["https://api.example/x"] + development {
      try require(DictationUploader.allowed(URL(string: good)!, development: true), "Refused \(good)")
    }
    for bad in ["http://api.example/x", "ftp://api.example/x", "https://user:pass@api.example/x", "http://8.8.8.8/x", "file:///etc/passwd",
                "http://10.1.2.3.evil.com/x", "http://192.168.1.20.evil.com/x", "http://10.1.2/x", "http://10.1.2.3.4/x",
                "http://10.1.2.256/x", "http://10.1.2.-3/x", "http://10..2.3/x", "http://10.1.2.3./x", "http://.local/x",
                "http://172.32.0.1/x", "http://192.169.0.1/x", "http://010.0.0.1/x", "http://10.01.2.3/x", "http://192.168.001.20/x",
                "http://mac..local/x", "http://a..b.local/x"] {
      try require(!DictationUploader.allowed(URL(string: bad)!, development: true), "Allowed \(bad)")
    }
    try require(!DictationUploader.isLocalDevelopmentHost(".local") && !DictationUploader.isLocalDevelopmentHost("+10.1.2.3"), "A bare .local or a signed number passed")
    try require(!DictationUploader.isLocalDevelopmentHost("mac..local") && !DictationUploader.isLocalDevelopmentHost("010.0.0.1"), "A doubled dot or a leading zero passed")
    try require(DictationUploader.isLocalDevelopmentHost("10.0.0.5") && DictationUploader.isLocalDevelopmentHost("192.168.0.10"), "A plain zero octet was refused")
    // A release build sends over HTTPS only, to anywhere.
    for local in development {
      try require(!DictationUploader.allowed(URL(string: local)!, development: false), "A release build allowed \(local)")
    }
    try require(DictationUploader.allowed(URL(string: "https://api.example/x")!, development: false), "A release build refused HTTPS")
    let rig = try Rig()
    let part = rig.folder.newPart(session: testSession)
    try Data("audio".utf8).write(to: part)
    let uploader = DictationUploader(folder: rig.folder, protocols: [StubServer.self])
    do {
      _ = try await uploader.upload(id: "h1", to: URL(string: "http://api.example/x")!, part: part, fields: [], headers: ["Authorization": "Bearer t"], timeout: 30, development: true) { _, _ in }
      throw TestFailure("Sent over plain HTTP")
    } catch DictationUploadError.refused {}
    StubServer.lock.withLock { StubServer.seen = [] }
    StubServer.reply = (307, "", ["Location": "https://elsewhere.example/steal"])
    let reply = try? await uploader.upload(id: "h2", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: ["Authorization": "Bearer t"], timeout: 30) { _, _ in }
    StubServer.reply = (200, "{}", [:])
    let hosts = StubServer.lock.withLock { StubServer.seen.map { $0.url?.host ?? "" } }
    try require(hosts == ["api.example"], "The redirect was followed: \(hosts)")
    try require(reply == nil || reply?.status == 307, "A redirect came back as something else")
  }

  // The time limit against an answer or a Cancel: whichever comes first wins, and the timer goes when the request ends.
  do {
    let rig = try Rig()
    let part = rig.folder.newPart(session: testSession)
    try Data("audio".utf8).write(to: part)
    final class Timers: @unchecked Sendable { var fire: [@Sendable () -> Void] = []; var stopped = 0 }
    let timers = Timers()
    let uploader = DictationUploader(folder: rig.folder, protocols: [StubServer.self]) { _, fire in
      timers.fire.append(fire)
      return { timers.stopped += 1 }
    }
    StubServer.reply = (200, "{\"text\":\"done\"}", [:])
    let answered = try await uploader.upload(id: "t1", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in }
    timers.fire[0]()
    try require(answered.status == 200 && timers.stopped == 1, "A late timer beat the answer, or wasn't stopped")
    StubServer.hold = true
    let cancelled = Task { try await uploader.upload(id: "t2", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in } }
    for _ in 0..<100 where timers.fire.count < 2 { try await Task.sleep(nanoseconds: 20_000_000) }
    uploader.cancel("t2")
    timers.fire[1]()
    do { _ = try await cancelled.value; throw TestFailure("Cancel didn't end it") } catch DictationUploadError.cancelled {}
    let timed = Task { try await uploader.upload(id: "t3", to: URL(string: "https://api.example/x")!, part: part, fields: [], headers: [:], timeout: 30) { _, _ in } }
    for _ in 0..<100 where timers.fire.count < 3 { try await Task.sleep(nanoseconds: 20_000_000) }
    timers.fire[2]()
    uploader.cancel("t3")
    do { _ = try await timed.value; throw TestFailure("The timer didn't end it") } catch DictationUploadError.timedOut {}
    StubServer.hold = false
    try require(uploader.running == 0 && uploader.reporting == 0 && uploader.held == 0, "An upload, its progress or a Cancel was left behind")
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
