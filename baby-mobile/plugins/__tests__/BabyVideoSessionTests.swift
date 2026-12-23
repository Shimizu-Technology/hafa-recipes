import Foundation

// The Expo bridge decodes these values before passing them to the session.
struct VideoPart {
  let number: Int
  let offset: Int
  let size: Int
  let url: URL?
  let headers: [String: String]? = nil
}

enum BabyVideoError: Error { case unreadable, prepareFailed }

final class HeldPart: @unchecked Sendable {
  let staged = DispatchSemaphore(value: 0)
  let proceed = DispatchSemaphore(value: 0)
  private let lock = NSLock()
  private var bodies: [URL] = []

  var files: [URL] { lock.withLock { bodies } }

  func write(_ source: FileHandle, _ offset: Int, _ count: Int, _ body: URL) throws {
    try source.seek(toOffset: UInt64(offset))
    try source.read(upToCount: count)?.write(to: body)
    let first = lock.withLock {
      bodies.append(body)
      return bodies.count == 1
    }
    if first {
      staged.signal()
      try require(proceed.wait(timeout: .now() + 15) == .success, "The test didn't release staging")
    }
  }
}

// Tasks remain visible in URLSession while the test makes its assertions. No request leaves the process.
final class HeldPUT: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {}
  override func stopLoading() {}
}

struct TestFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

func require(_ condition: Bool, _ message: String) throws {
  if !condition { throw TestFailure(message) }
}

func waitFor(_ signal: DispatchSemaphore) async -> Bool {
  await withCheckedContinuation { continuation in
    DispatchQueue.global().async {
      continuation.resume(returning: signal.wait(timeout: .now() + 5) == .success)
    }
  }
}

@main
struct BabyVideoSessionTests {
  static func main() async throws {
    try await run { session, id, source, part, gate in
      let first = Task { try await session.enqueue(id, source: source, parts: [part, part]) }
      try require(await waitFor(gate.staged), "The first enqueue never staged")
      let returned = DispatchSemaphore(value: 0)
      let second = Task {
        defer { returned.signal() }
        try await session.enqueue(id, source: source, parts: [part])
      }
      let skipped = await waitFor(returned)
      gate.proceed.signal()
      try await first.value
      try await second.value
      try require(skipped, "An overlapping enqueue tried to stage an already reserved part")
      try require(gate.files.count == 1, "The same part was staged more than once")
      try require(FileManager.default.fileExists(atPath: gate.files[0].path), "The overlapping enqueue removed the active body")
      try require(await session.parts(id).map { $0["number"] } == [part.number], "Expected exactly one active PUT")
    }

    try await run { session, id, source, part, gate in
      let first = Task { try await session.enqueue(id, source: source, parts: [part]) }
      try require(await waitFor(gate.staged), "The first enqueue never staged")
      await session.cancel(id)
      gate.proceed.signal()
      try await first.value
      try require(await session.parts(id).isEmpty, "A PUT started after its staging was cancelled")
      try require(!FileManager.default.fileExists(atPath: gate.files[0].path), "The cancelled staging body was left behind")
      try await session.enqueue(id, source: source, parts: [part])
      try require(gate.files.count == 2, "An explicit enqueue didn't reserve the cancelled part again")
      try require(await session.parts(id).map { $0["number"] } == [part.number], "The explicit enqueue didn't start a PUT")
    }
    print("Baby video session race cases passed")
  }

  private static func run(_ test: (BabyVideoSession, String, URL, VideoPart, HeldPart) async throws -> Void) async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let source = directory.appendingPathComponent("Juniper.mov")
    try Data([1, 2, 3]).write(to: source)
    let id = UUID().uuidString
    let gate = HeldPart()
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [HeldPUT.self]
    let session = BabyVideoSession(staging: directory.appendingPathComponent("parts", isDirectory: true), writePart: {
      try gate.write($0, $1, $2, $3)
    }, testConfiguration: config)
    let part = VideoPart(number: 1, offset: 0, size: 3, url: URL(string: "http://localhost/part"))
    try await test(session, id, source, part, gate)
    await session.cancel(id)
  }
}
