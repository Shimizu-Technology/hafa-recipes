import AVFoundation
import Foundation

/// Takes where and when a video was made, and what made it, out of the copy of an MP4 or QuickTime file the app is about
/// to keep (lib/files.ts cleans it before it counts as kept, so a half-edited one is only ever thrown away).
///
/// In place, for a file it fully understands: only its boxes' headers, its metadata and its sample tables are read, never
/// its picture or sound. Each box that holds metadata (`udta`, `meta`, `uuid` such as XMP, `meco`, at the top level and in
/// the movie, its tracks and their media) becomes `free` with its contents zeroed, at the same length, so every chunk
/// offset still points where it did. A timed metadata track (handler `meta`: `mebx`, `gpmd`, `camm`…, which can carry a
/// running location) becomes `free` too, with its samples zeroed in `mdat`, provided no byte of them is another track's.
/// Creation and modification times in `mvhd`, `tkhd` and `mdhd` become 0, as ffmpeg writes them. Picture, sound,
/// sample descriptions (rotation, `colr`, `dvcC`…), edit lists, track references and durations aren't touched.
///
/// Anything else (fragments, more than one movie, `cmov`, an unknown version, a table that doesn't add up, too many
/// scattered writes) is refused before a byte is written, and `clean` copies its tracks without their metadata instead.
enum BabyVideoMetadata {
  /// The file isn't laid out in a way this edits safely. Nothing was written.
  struct Unsupported: Error {}
  /// What stopped it wasn't the file: try again once the phone is unlocked, has room, or is left to finish.
  enum Stopped: Error { case locked, full, interrupted }

  private static let maxBoxes = 1_000_000
  /// Only so a crafted file can't run for ever: four hours of an iPhone video with three timed tracks at two chunks a
  /// second is about 86,400 writes.
  private static let maxWrites = 1_000_000
  private static let maxZeroed: UInt64 = 64 * 1024 * 1024
  private static let containers: Set<String> = ["udta", "meta", "uuid", "meco"]
  private static let queue = DispatchQueue(label: "baby.video.metadata", qos: .userInitiated)

  /// In place when it can be; otherwise a passthrough copy of its tracks without their metadata takes its place, made in
  /// `folder` at the original's protection. Then its size can change. A copy that doesn't pass `strip` too is refused.
  /// Unsupported means it can't be cleaned; Stopped, that the phone stopped it.
  static func clean(_ url: URL, quickTime: Bool, folder: URL) async throws -> Int {
    do {
      return try await background { try strip(url) }
    } catch let error where !(error is Unsupported) {
      throw stopped(error).map { $0 as Error } ?? error
    } catch {
      let type: AVFileType = quickTime ? .mov : .mp4
      // The name may have no extension: the type is told, not guessed.
      let asset = AVURLAsset(url: url, options: [AVURLAssetOverrideMIMETypeKey: quickTime ? "video/quicktime" : "video/mp4"])
      guard let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetPassthrough),
        exporter.supportedFileTypes.contains(type) else { throw Unsupported() }
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      } catch {
        throw stopped(error).map { $0 as Error } ?? error
      }
      let target = folder.appendingPathComponent(".clean-\(UUID().uuidString).\(quickTime ? "mov" : "mp4")")
      defer { try? FileManager.default.removeItem(at: target) }
      exporter.metadata = []
      exporter.metadataItemFilter = .forSharing()
      exporter.outputURL = target
      exporter.outputFileType = type
      await exporter.export()
      guard exporter.status == .completed else {
        if exporter.status == .cancelled { throw Stopped.interrupted }
        throw exporter.error.flatMap(stopped) ?? Unsupported()
      }
      do {
        _ = try await background { try strip(target) }
        // The export's own protection (the app's default, NSFileProtectionComplete) would stop a locked phone's upload.
        if let protection = try FileManager.default.attributesOfItem(atPath: url.path)[.protectionKey] {
          try FileManager.default.setAttributes([.protectionKey: protection], ofItemAtPath: target.path)
        }
        _ = try FileManager.default.replaceItemAt(url, withItemAt: target, options: .usingNewMetadataOnly)
      } catch let error where !(error is Unsupported) {
        throw stopped(error).map { $0 as Error } ?? error
      }
      return 1
    }
  }

  /// Empties `folder` of what a closed app left there. Nothing in it is kept: a kept video has been moved out.
  static func sweep(_ folder: URL) {
    try? FileManager.default.removeItem(at: folder)
  }

  /// A locked phone, a full one, or one that broke off the work, read from the error or any it wraps.
  static func stopped(_ error: Error) -> Stopped? {
    var next: NSError? = error as NSError
    for _ in 0..<8 {
      guard let error = next else { return nil }
      switch (error.domain, error.code) {
      case (NSCocoaErrorDomain, NSFileWriteOutOfSpaceError), (AVFoundationErrorDomain, AVError.diskFull.rawValue),
           (NSPOSIXErrorDomain, Int(ENOSPC)):
        return .full
      case (NSCocoaErrorDomain, NSFileReadNoPermissionError), (NSCocoaErrorDomain, NSFileWriteNoPermissionError),
           (NSPOSIXErrorDomain, Int(EPERM)), (NSPOSIXErrorDomain, Int(EACCES)):
        return .locked
      // -11847: AVErrorOperationInterrupted, the app sent to the background mid-export (named only on iOS).
      case (AVFoundationErrorDomain, -11847), (NSCocoaErrorDomain, NSUserCancelledError),
           (NSPOSIXErrorDomain, Int(ECANCELED)):
        return .interrupted
      default:
        next = error.userInfo[NSUnderlyingErrorKey] as? NSError
      }
    }
    return nil
  }

  /// Off Swift's shared threads: the work is blocking file I/O.
  private static func background<T>(_ work: @escaping () throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in queue.async { continuation.resume(with: Result { try work() }) } }
  }

  /// The number of boxes, tracks and times it removed: 0 when there was nothing to remove.
  @discardableResult
  static func strip(_ url: URL, writes limit: Int = maxWrites) throws -> Int {
    let reader = try Reader(url)
    defer { try? reader.handle.close() }
    var plan = Plan()
    let top = try reader.boxes(0, reader.length)
    let movies = top.filter { $0.type == "moov" }
    guard movies.count == 1, !top.contains(where: { $0.type == "moof" || $0.type == "mfra" }) else { throw Unsupported() }
    let media = top.filter { $0.type == "mdat" }.map { $0.payload..<$0.end }
    var kept: [Range<UInt64>] = []
    for box in top where containers.contains(box.type) { plan.blank(box) }
    for child in try reader.boxes(movies[0].payload, movies[0].end) {
      switch child.type {
      case "cmov", "mvex": throw Unsupported()
      case "mvhd": try plan.times(child, reader)
      case "trak": try track(child, reader, &plan, &kept, media)
      default: if containers.contains(child.type) { plan.blank(child) }
      }
    }
    // No byte written may be any kept track's. Both sorted by start, a sweep finds any overlap, even among written
    // ranges that overlap each other: one is passed over only once it ends before the chunk starts.
    let names = plan.freed.map { $0 + 4..<$0 + 8 }
    let zeroed = (plan.ranges + plan.bodies + plan.fields + names).sorted { $0.lowerBound < $1.lowerBound }
    let chunks = kept.sorted { $0.lowerBound < $1.lowerBound }
    var index = 0
    for chunk in chunks {
      while index < zeroed.count, zeroed[index].upperBound <= chunk.lowerBound { index += 1 }
      if index < zeroed.count, zeroed[index].lowerBound < chunk.upperBound { throw Unsupported() }
    }
    guard zeroed.count <= limit else { throw Unsupported() }
    var total: UInt64 = 0
    for range in plan.ranges + plan.bodies + plan.fields {
      let (sum, overflow) = total.addingReportingOverflow(range.upperBound - range.lowerBound)
      guard !overflow, sum <= maxZeroed else { throw Unsupported() }
      total = sum
    }
    if plan.count == 0 { return 0 }
    let handle = try FileHandle(forUpdating: url)
    defer { try? handle.close() }
    // Samples and times first, then the names, then what the renamed boxes held: each step on disk before the next.
    try zero(plan.ranges + plan.fields, handle)
    for start in plan.freed.sorted() {
      try handle.seek(toOffset: start + 4)
      try handle.write(contentsOf: Data("free".utf8))
    }
    try handle.synchronize()
    try zero(plan.bodies, handle)
    return plan.count
  }

  /// In file order, with ranges that touch written as one (a timed chunk of each track usually sits beside the next),
  /// one `pwrite` each, so the phone reads ahead instead of seeking back and forth between tracks.
  private static func zero(_ ranges: [Range<UInt64>], _ handle: FileHandle) throws {
    let zeros = Data(count: 1024 * 1024)
    let merged = ranges.sorted { $0.lowerBound < $1.lowerBound }.reduce(into: [Range<UInt64>]()) { result, range in
      if let last = result.last, range.lowerBound <= last.upperBound {
        result[result.count - 1] = last.lowerBound..<max(last.upperBound, range.upperBound)
      } else {
        result.append(range)
      }
    }
    try zeros.withUnsafeBytes { buffer in
      for range in merged {
        var at = range.lowerBound
        while at < range.upperBound {
          let count = Int(min(range.upperBound - at, UInt64(buffer.count)))
          let written = pwrite(handle.fileDescriptor, buffer.baseAddress, count, off_t(at))
          guard written > 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
          at += UInt64(written)
        }
      }
    }
    try handle.synchronize()
  }

  /// A timed metadata track goes whole, samples and all. Any other keeps its media and loses its metadata boxes.
  private static func track(_ trak: Box, _ reader: Reader, _ plan: inout Plan, _ kept: inout [Range<UInt64>],
                            _ media: [Range<UInt64>]) throws {
    // Exactly one of each, so nothing a player reads is left unread here.
    var inner = Plan()
    let children = try reader.boxes(trak.payload, trak.end), mdia = try one(children, ["mdia"])
    let parts = try reader.boxes(mdia.payload, mdia.end), hdlr = try one(parts, ["hdlr"]), minf = try one(parts, ["minf"])
    let infos = try reader.boxes(minf.payload, minf.end), stbl = try one(infos, ["stbl"])
    let tables = try reader.boxes(stbl.payload, stbl.end)
    guard hdlr.end - hdlr.payload >= 12, try reader.bytes(hdlr.payload, 1)[0] == 0 else { throw Unsupported() }
    let handler = String(decoding: try reader.bytes(hdlr.payload + 8, 4), as: UTF8.self)
    for child in children where child.type == "tkhd" { try inner.times(child, reader) }
    for part in parts where part.type == "mdhd" { try inner.times(part, reader) }
    for box in children + parts + infos + tables where containers.contains(box.type) { inner.blank(box) }
    let chunks = try chunkRanges(tables, reader)
    guard handler == "meta" else {
      kept += chunks
      plan.absorb(inner)
      return
    }
    for chunk in chunks {
      guard media.contains(where: { $0.lowerBound <= chunk.lowerBound && chunk.upperBound <= $0.upperBound }) else { throw Unsupported() }
      if let last = plan.ranges.last, last.upperBound == chunk.lowerBound { plan.ranges[plan.ranges.count - 1] = last.lowerBound..<chunk.upperBound }
      else { plan.ranges.append(chunk) }
    }
    plan.blank(trak)
  }

  /// Every chunk of a track as [start, end), from its sample table. One that doesn't add up is refused.
  private static func chunkRanges(_ table: [Box], _ reader: Reader) throws -> [Range<UInt64>] {
    let stsz = try one(table, ["stsz", "stz2"]), stsc = try one(table, ["stsc"]), stco = try one(table, ["stco", "co64"])
    guard stsz.type == "stsz", stsz.end - stsz.payload >= 12 else { throw Unsupported() }
    for box in [stsz, stsc, stco] { if try reader.bytes(box.payload, 1)[0] != 0 { throw Unsupported() } }
    let head = try reader.bytes(stsz.payload + 4, 8)
    let fixed = head.number(0, 4), sampleCount = Int(head.number(4, 4))
    let sizes = fixed == 0 ? try Entries(reader, stsz, width: 4, skip: 4) : nil
    guard fixed != 0 || sizes!.count == sampleCount else { throw Unsupported() }
    let runs = try Entries(reader, stsc, width: 12, skip: 0)
    let offsets = try Entries(reader, stco, width: stco.type == "co64" ? 8 : 4, skip: 0)
    var ranges: [Range<UInt64>] = [], sample = 0, run = 0, previous: UInt64 = 0
    for index in 0..<runs.count {
      let first = try runs.value(index, field: 0)
      guard first > previous, index > 0 || first == 1 else { throw Unsupported() }
      previous = first
    }
    for chunk in 0..<offsets.count {
      let number = UInt64(chunk + 1)
      while run + 1 < runs.count, try runs.value(run + 1, field: 0) <= number { run += 1 }
      let perChunk = runs.count > 0 ? Int(try runs.value(run, field: 1)) : 0
      guard perChunk <= sampleCount - sample else { throw Unsupported() }
      var (bytes, overflow) = fixed.multipliedReportingOverflow(by: UInt64(perChunk))
      if let sizes {
        for index in sample..<sample + perChunk where !overflow {
          (bytes, overflow) = bytes.addingReportingOverflow(try sizes.value(index))
        }
      }
      sample += perChunk
      let start = try offsets.value(chunk)
      guard !overflow, start <= UInt64.max - bytes else { throw Unsupported() }
      if bytes > 0 { ranges.append(start..<start + bytes) }
    }
    guard sample == sampleCount else { throw Unsupported() }
    return ranges
  }

  private static func one(_ boxes: [Box], _ types: Set<String>) throws -> Box {
    let found = boxes.filter { types.contains($0.type) }
    guard found.count == 1 else { throw Unsupported() }
    return found[0]
  }

  private struct Box {
    let type: String, start: UInt64, payload: UInt64, end: UInt64
  }

  private struct Plan {
    var ranges: [Range<UInt64>] = []  // Samples of timed tracks.
    var fields: [Range<UInt64>] = []  // Times.
    var freed: [UInt64] = []  // Boxes renamed `free`,
    var bodies: [Range<UInt64>] = []  // and what they held.
    var count = 0

    mutating func blank(_ box: Box) {
      if box.payload < box.end { bodies.append(box.payload..<box.end) }
      freed.append(box.start)
      count += 1
    }

    mutating func absorb(_ other: Plan) {
      fields += other.fields
      freed += other.freed
      bodies += other.bodies
      count += other.count
    }

    mutating func times(_ box: Box, _ reader: Reader) throws {
      guard box.end - box.payload >= 4 else { throw Unsupported() }
      let version = try reader.bytes(box.payload, 1)[0]
      guard version <= 1 else { throw Unsupported() }
      let width: UInt64 = version == 1 ? 16 : 8
      guard box.end - box.payload >= 4 + width else { throw Unsupported() }
      guard try reader.bytes(box.payload + 4, Int(width)).contains(where: { $0 != 0 }) else { return }
      fields.append(box.payload + 4..<box.payload + 4 + width)
      count += 1
    }
  }

  /// A table's entries, read a block at a time: one with hundreds of thousands of samples is never held whole.
  private final class Entries {
    let reader: Reader, start: UInt64, width: Int, count: Int
    private var block = Data(), first = 0

    init(_ reader: Reader, _ box: Box, width: Int, skip: UInt64) throws {
      guard box.end - box.payload >= 8 + skip else { throw Unsupported() }
      let count = Int(try reader.bytes(box.payload + 4 + skip, 4).number(0, 4))
      let start = box.payload + 8 + skip
      guard UInt64(count) * UInt64(width) <= box.end - start else { throw Unsupported() }
      (self.reader, self.start, self.width, self.count) = (reader, start, width, count)
    }

    func value(_ index: Int, field: Int = 0) throws -> UInt64 {
      guard index >= 0, index < count else { throw Unsupported() }
      if index < first || index >= first + block.count / width {
        first = index
        block = try reader.bytes(start + UInt64(index * width), min(count - index, 16_384) * width)
      }
      let size = width == 12 ? 4 : width
      return block.number((index - first) * width + field * size, size)
    }
  }

  private final class Reader {
    let handle: FileHandle, length: UInt64

    init(_ url: URL) throws {
      handle = try FileHandle(forReadingFrom: url)
      length = try handle.seekToEnd()
    }

    func bytes(_ offset: UInt64, _ count: Int) throws -> Data {
      guard offset <= length, UInt64(count) <= length - offset else { throw Unsupported() }
      try handle.seek(toOffset: offset)
      let data = try handle.read(upToCount: count) ?? Data()
      guard data.count == count else { throw Unsupported() }
      return data
    }

    /// The boxes from `start` to `end`. Size 0 runs to `end`; size 1 has a 64-bit size after its type. A box that
    /// doesn't fit is refused; fewer than 8 bytes left over (QuickTime's 4-byte terminator) end the list.
    func boxes(_ start: UInt64, _ end: UInt64) throws -> [Box] {
      var found: [Box] = [], at = start
      while end - at >= 8 {
        guard found.count < BabyVideoMetadata.maxBoxes else { throw Unsupported() }
        let head = try bytes(at, 8)
        var size = head.number(0, 4), header: UInt64 = 8
        if size == 1 {
          guard end - at >= 16 else { throw Unsupported() }
          size = try bytes(at + 8, 8).number(0, 8)
          header = 16
        } else if size == 0 {
          size = end - at
        }
        guard size >= header, size <= end - at else { throw Unsupported() }
        let type = String(decoding: head.suffix(4), as: UTF8.self)
        found.append(Box(type: type, start: at, payload: at + header, end: at + size))
        at += size
      }
      return found
    }
  }
}

private extension Data {
  func number(_ at: Int, _ width: Int) -> UInt64 {
    (0..<width).reduce(0) { $0 << 8 | UInt64(self[startIndex + at + $1]) }
  }
}
