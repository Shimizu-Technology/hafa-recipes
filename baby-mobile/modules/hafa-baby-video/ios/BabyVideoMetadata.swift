import AVFoundation
import Foundation

/// Takes where and when a video was made, and what made it, out of an MP4 or QuickTime file the app keeps, in place.
///
/// Only its boxes' headers and its metadata are read, never its picture or sound, so an hours-long video takes as long
/// as a short one. Each box that holds metadata (`udta` and `meta` in the movie and its tracks, `uuid` such as XMP,
/// and the same at the top level) becomes `free` with its contents zeroed, at the same length, so every chunk offset
/// still points where it did. A timed metadata track (handler `meta`: `mebx`, `gpmd`, `camm` and the like, which can
/// carry a running location) becomes `free` too, with its samples zeroed in `mdat`; players never draw one. The movie's,
/// tracks' and media's creation and modification times become 0, as ffmpeg writes them. Picture, sound, rotation,
/// colour and duration aren't touched. Everything is planned before anything is written: a file it can't follow is
/// refused unchanged. Writes are ordered so a run cut short leaves nothing marked `free` that isn't zeroed yet, and
/// running it again finishes the job. A second run finds nothing to do.
enum BabyVideoMetadata {
  /// The file isn't laid out in a way this can edit safely. Nothing was written.
  struct Unsupported: Error {}

  private static let maxBoxes = 1_000_000
  private static let maxZeroed: UInt64 = 64 * 1024 * 1024
  private static let containers: Set<String> = ["udta", "meta", "uuid"]

  /// In place when it can be. When it can't and `rewrite` is set, a passthrough copy of its tracks without their
  /// metadata takes its place, made beside it so it keeps its folder's protection; then its size can change. That's a
  /// whole second copy, so it's only for an unusual file. Either way the file it leaves has been through `strip`.
  static func clean(_ url: URL, rewrite: Bool, check: Bool) async throws -> Int {
    do {
      return try strip(url, check: check)
    } catch is Unsupported where rewrite && !check {
      let asset = AVURLAsset(url: url), quickTime = url.pathExtension.lowercased() == "mov"
      let type: AVFileType = quickTime ? .mov : .mp4
      guard let exporter = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetPassthrough),
        exporter.supportedFileTypes.contains(type) else { throw Unsupported() }
      let target = url.deletingLastPathComponent().appendingPathComponent(".clean-\(UUID().uuidString).\(quickTime ? "mov" : "mp4")")
      defer { try? FileManager.default.removeItem(at: target) }
      exporter.metadata = []
      exporter.metadataItemFilter = .forSharing()
      exporter.outputURL = target
      exporter.outputFileType = type
      await exporter.export()
      guard exporter.status == .completed else { throw Unsupported() }
      try strip(target)
      _ = try FileManager.default.replaceItemAt(url, withItemAt: target)
      return 1
    }
  }

  /// The number of boxes, tracks and times it removed: 0 when there was nothing to remove. `check` only counts them.
  @discardableResult
  static func strip(_ url: URL, check: Bool = false) throws -> Int {
    let reader = try Reader(url)
    defer { try? reader.handle.close() }
    var plan = Plan()
    let top = try reader.boxes(0, reader.length)
    guard top.contains(where: { $0.type == "moov" }) else { throw Unsupported() }
    let media = top.filter { $0.type == "mdat" }.map { $0.payload..<$0.end }
    let fragmented = top.contains { $0.type == "moof" }
    for box in top where containers.contains(box.type) { plan.blank(box) }
    for movie in top where movie.type == "moov" {
      let children = try reader.boxes(movie.payload, movie.end)
      guard !children.contains(where: { $0.type == "cmov" }) else { throw Unsupported() }
      let fragments = fragmented || children.contains { $0.type == "mvex" }
      var timed: [Box] = [], tables: [Box] = []
      for child in children {
        switch child.type {
        case "mvhd": try plan.times(child, reader)
        case "trak":
          let (handler, table) = try track(child, reader)
          if handler == "meta" {
            guard !fragments, let table else { throw Unsupported() }
            try plan.samples(table, reader, within: media)
            timed.append(child)
          } else {
            try neutralTrack(child, reader, &plan)
            if let table { tables.append(table) }
          }
        default: if containers.contains(child.type) { plan.blank(child) }
        }
      }
      for box in timed { plan.blank(box) }
      // A timed track's samples must be its own: one whose table points into another track's chunks is refused.
      if !timed.isEmpty {
        let zeroed = plan.ranges.sorted { $0.lowerBound < $1.lowerBound }
        for table in tables {
          guard let stco = try reader.boxes(table.payload, table.end).first(where: { $0.type == "stco" || $0.type == "co64" })
          else { continue }
          let offsets = try Entries(reader, stco, width: stco.type == "co64" ? 8 : 4, skip: 0)
          for index in 0..<offsets.count { if covered(try offsets.value(index), zeroed) { throw Unsupported() } }
        }
      }
    }
    guard plan.zeroed <= maxZeroed else { throw Unsupported() }
    if check || plan.count == 0 { return plan.count }
    let handle = try FileHandle(forUpdating: url)
    defer { try? handle.close() }
    let zeros = Data(count: 1024 * 1024)
    for range in plan.ranges + plan.fields {
      try handle.seek(toOffset: range.lowerBound)
      var left = range.upperBound - range.lowerBound
      while left > 0 {
        let count = Int(min(left, UInt64(zeros.count)))
        try handle.write(contentsOf: zeros.prefix(count))
        left -= UInt64(count)
      }
    }
    for start in plan.freed {
      try handle.seek(toOffset: start + 4)
      try handle.write(contentsOf: Data("free".utf8))
    }
    try handle.synchronize()
    return plan.count
  }

  /// A track's handler and its sample table.
  private static func track(_ trak: Box, _ reader: Reader) throws -> (String?, Box?) {
    guard let mdia = try reader.boxes(trak.payload, trak.end).first(where: { $0.type == "mdia" }) else { return (nil, nil) }
    let parts = try reader.boxes(mdia.payload, mdia.end)
    let handler = try parts.first { $0.type == "hdlr" }.map { hdlr -> String in
      guard hdlr.end - hdlr.payload >= 12 else { throw Unsupported() }
      return String(decoding: try reader.bytes(hdlr.payload + 8, 4), as: UTF8.self)
    }
    let minf = parts.first { $0.type == "minf" }
    let stbl = try minf.flatMap { try reader.boxes($0.payload, $0.end).first { $0.type == "stbl" } }
    return (handler, stbl)
  }

  private static func neutralTrack(_ trak: Box, _ reader: Reader, _ plan: inout Plan) throws {
    for child in try reader.boxes(trak.payload, trak.end) {
      if child.type == "tkhd" { try plan.times(child, reader) }
      if containers.contains(child.type) { plan.blank(child) }
      if child.type == "mdia" {
        for part in try reader.boxes(child.payload, child.end) where part.type == "mdhd" { try plan.times(part, reader) }
      }
    }
  }

  private static func covered(_ offset: UInt64, _ sorted: [Range<UInt64>]) -> Bool {
    var low = 0, high = sorted.count
    while low < high {
      let middle = (low + high) / 2
      if sorted[middle].lowerBound <= offset { low = middle + 1 } else { high = middle }
    }
    return low > 0 && sorted[low - 1].contains(offset)
  }

  private struct Box {
    let type: String, start: UInt64, payload: UInt64, end: UInt64
  }

  private struct Plan {
    var ranges: [Range<UInt64>] = []  // Sample bytes and box contents, zeroed first.
    var fields: [Range<UInt64>] = []  // Times.
    var freed: [UInt64] = []  // Boxes renamed `free` once their contents are zero.
    var count = 0
    var zeroed: UInt64 { (ranges + fields).reduce(0) { $0 + $1.upperBound - $1.lowerBound } }

    mutating func blank(_ box: Box) {
      if box.payload < box.end { ranges.append(box.payload..<box.end) }
      freed.append(box.start)
      count += 1
    }

    mutating func times(_ box: Box, _ reader: Reader) throws {
      guard box.end - box.payload >= 4 else { throw Unsupported() }
      let width: UInt64 = try reader.bytes(box.payload, 1)[0] == 1 ? 16 : 8
      guard box.end - box.payload >= 4 + width else { throw Unsupported() }
      guard try reader.bytes(box.payload + 4, Int(width)).contains(where: { $0 != 0 }) else { return }
      fields.append(box.payload + 4..<box.payload + 4 + width)
      count += 1
    }

    /// Every chunk of a timed metadata track, from its sample table: each must lie inside one `mdat`.
    mutating func samples(_ stbl: Box, _ reader: Reader, within media: [Range<UInt64>]) throws {
      let table = try reader.boxes(stbl.payload, stbl.end)
      guard let stsz = table.first(where: { $0.type == "stsz" }), let stsc = table.first(where: { $0.type == "stsc" }),
        let stco = table.first(where: { $0.type == "stco" || $0.type == "co64" }) else { throw Unsupported() }
      guard stsz.end - stsz.payload >= 12 else { throw Unsupported() }
      let head = try reader.bytes(stsz.payload + 4, 8)
      let fixed = UInt64(head.number(0, 4)), sampleCount = Int(head.number(4, 4))
      let sizes = fixed == 0 ? try Entries(reader, stsz, width: 4, skip: 4) : nil
      guard fixed != 0 || (sizes?.count ?? 0) >= sampleCount else { throw Unsupported() }
      let runs = try Entries(reader, stsc, width: 12, skip: 0), offsets = try Entries(reader, stco, width: stco.type == "co64" ? 8 : 4, skip: 0)
      var sample = 0, run = 0
      for chunk in 0..<offsets.count {
        let number = UInt64(chunk + 1)
        while run + 1 < runs.count, try runs.value(run + 1, field: 0) <= number { run += 1 }
        var perChunk = 0
        if runs.count > 0, try runs.value(run, field: 0) <= number { perChunk = Int(try runs.value(run, field: 1)) }
        guard perChunk <= sampleCount - sample else { throw Unsupported() }
        var (bytes, overflow) = fixed.multipliedReportingOverflow(by: UInt64(perChunk))
        guard !overflow else { throw Unsupported() }
        if let sizes { for index in sample..<sample + perChunk { bytes += try sizes.value(index) } }
        sample += perChunk
        let start = try offsets.value(chunk)
        guard bytes > 0 else { continue }
        guard start <= UInt64.max - bytes, media.contains(where: { $0.contains(start) && start + bytes <= $0.upperBound })
        else { throw Unsupported() }
        if let last = ranges.last, last.upperBound == start { ranges[ranges.count - 1] = last.lowerBound..<start + bytes }
        else { ranges.append(start..<start + bytes) }
        guard ranges.count < maxBoxes else { throw Unsupported() }
      }
      guard sample == sampleCount else { throw Unsupported() }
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
        var size = UInt64(head.number(0, 4)), header: UInt64 = 8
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
