import AVFoundation
import CoreMedia
import CoreVideo
import Foundation

// Every file here is made by the test: hand-built boxes, and a short clip AVAssetWriter draws from flat frames.
struct TestFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

func require(_ condition: Bool, _ message: String) throws {
  if !condition { throw TestFailure(message) }
}

let place = "+12.3456-045.6789/"
let camera = "Juniper Camera"

func be(_ value: UInt64, _ width: Int) -> Data { Data((0..<width).reversed().map { UInt8(truncatingIfNeeded: value >> (8 * UInt64($0))) }) }
func box(_ type: String, _ payload: Data = Data()) -> Data { be(UInt64(8 + payload.count), 4) + Data(type.utf8) + payload }
func box(_ type: String, _ children: [Data]) -> Data { box(type, children.reduce(Data(), +)) }
func full(_ type: String, version: UInt8 = 0, _ payload: Data) -> Data { box(type, Data([version, 0, 0, 0]) + payload) }
/// A header with times 1 and 2 (or 64-bit ones) and a duration of 600 that must stay.
func header(_ type: String, version: UInt8) -> Data {
  let times = version == 1 ? be(1, 8) + be(2, 8) : be(1, 4) + be(2, 4)
  return full(type, version: version, times + be(600, 4) + be(600, version == 1 ? 8 : 4) + Data(count: 20))
}
func location() -> Data { box("udta", [box("\u{a9}xyz", be(UInt64(place.utf8.count), 2) + be(0, 2) + Data(place.utf8)), box("\u{a9}mak", Data(camera.utf8))]) }
func handler(_ type: String) -> Data { full("hdlr", be(0, 4) + Data(type.utf8) + Data(count: 12)) }
/// A track with one sample in each chunk, at these (offset, size). The `meta` kind stands for a timed location track.
/// `entry` is its sample description, `inner` boxes go into its media, information and sample table.
func track(_ kind: String?, _ chunks: [(UInt64, UInt64)], wide: Bool = false, extra: [Data] = [], entry: Data? = nil,
           inner: [Data] = [], runs: [UInt64] = [1], sizes: Data? = nil, twice: String? = nil) -> Data {
  let count = be(UInt64(chunks.count), 4)
  let offsets = wide ? full("co64", count + chunks.map { be($0.0, 8) }.reduce(Data(), +)) : full("stco", count + chunks.map { be($0.0, 4) }.reduce(Data(), +))
  let stsc = full("stsc", be(UInt64(runs.count), 4) + runs.map { be($0, 4) + be(1, 4) + be(1, 4) }.reduce(Data(), +))
  let stsz = sizes ?? full("stsz", be(0, 4) + count + chunks.map { be($0.1, 4) }.reduce(Data(), +))
  let stsd = full("stsd", be(entry == nil ? 0 : 1, 4) + (entry ?? Data()))
  // `twice` repeats one box a player reads, to check it's refused rather than half read.
  let again = { (name: String, made: Data) in twice == name ? [made, made] : [made] }
  let other = wide ? full("stco", count + chunks.map { be($0.0, 4) }.reduce(Data(), +)) : full("co64", count + chunks.map { be($0.0, 8) }.reduce(Data(), +))
  let table = box("stbl", [stsd, full("stts", be(0, 4))] + again("stsc", stsc) + again("stsz", stsz) + [offsets] + (twice == "offsets" ? [other] : []) + inner)
  let minf = box("minf", inner + again("stbl", table))
  let mdia = box("mdia", [header("mdhd", version: 1)] + (kind.map { again("hdlr", handler($0)) } ?? []) + inner + again("minf", minf))
  return box("trak", [header("tkhd", version: 0)] + extra + again("mdia", mdia))
}
func track(_ kind: String, offset: UInt64, size: UInt64, wide: Bool = false, extra: [Data] = []) -> Data {
  track(kind, [(offset, size)], wide: wide, extra: extra)
}

/// A file in a folder of its own, so a test can see what else was left there. `discard` removes the folder.
func temporary(_ name: String) -> URL {
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("baby-video-" + UUID().uuidString, isDirectory: true)
  try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  return folder.appendingPathComponent(name)
}

func discard(_ url: URL) { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

func contains(_ url: URL, _ text: String) throws -> Bool {
  try Data(contentsOf: url, options: .alwaysMapped).range(of: Data(text.utf8)) != nil
}

/// What must come through untouched: an HDR picture's description, an edit list and a track reference.
let picture = box("hvc1", Data(count: 78) + box("colr", Data("nclx".utf8) + be(9, 2) + be(18, 2) + be(9, 2) + Data([0])) + box("dvcC", Data(repeating: 7, count: 24)))
let edits = box("edts", [full("elst", be(1, 4) + be(600, 4) + be(0, 4) + be(0x10000, 4))])
let references = box("tref", [box("cdsc", be(2, 4))])

/// Hand-built movies: moov before and after mdat, metadata in the movie, its tracks and their media (`meco`, `uuid`,
/// `udta`), a timed location track and a top-level XMP box.
func handBuilt(moovFirst: Bool) throws {
  let video = Data(repeating: 0x5A, count: 64), timed = Data(place.utf8) + Data(camera.utf8)
  let ftyp = box("ftyp", Data("qt  ".utf8) + be(0, 4) + Data("qt  ".utf8))
  let xmp = box("uuid", Data(repeating: 0xBE, count: 16) + Data("<x:xmpmeta>\(place)</x:xmpmeta>".utf8))
  func movie(_ media: UInt64) -> Data {
    box("moov", [header("mvhd", version: 0), location(),
                 box("meta", [handler("mdta"), box("ilst", Data(camera.utf8))]),
                 box("meco", [box("meta", [handler("mdir"), box("ilst", Data(place.utf8))])]),
                 track("vide", [(media, UInt64(video.count))], extra: [edits, references, box("meta", [handler("mdir"), box("ilst", Data(place.utf8))]), location()],
                       entry: picture, inner: [box("uuid", Data(repeating: 1, count: 16) + Data(place.utf8)), location()]),
                 track("meta", offset: media + UInt64(video.count), size: UInt64(timed.count))])
  }
  // The movie's length doesn't depend on where its chunks are, so its offsets can be worked out first.
  let file = moovFirst ? ftyp + movie(UInt64(ftyp.count + movie(0).count + 8)) + box("mdat", video + timed) + xmp
    : ftyp + box("mdat", video + timed) + movie(UInt64(ftyp.count + 8)) + xmp
  let url = temporary(moovFirst ? "first.mov" : "last.mov")
  defer { discard(url) }
  try file.write(to: url)
  let removed = try BabyVideoMetadata.strip(url)
  let after = try Data(contentsOf: url)
  try require(after.count == file.count, "the file changed length")
  try require(!(try contains(url, place)) && !(try contains(url, camera)), "location or camera left behind (\(moovFirst))")
  for kept in [video, picture, edits, references] {
    try require(after.range(of: kept)?.lowerBound == file.range(of: kept)!.lowerBound, "picture, HDR, edit list or reference changed")
  }
  for name in ["udta", "uuid", "meco", "ilst"] { try require(!(try contains(url, name)), "a \(name) box is still named") }
  // mvhd, tkhd: times 0, duration kept. mdhd (version 1): the same, 64-bit.
  let mvhd = after.range(of: Data("mvhd".utf8))!.upperBound
  try require(after[mvhd + 4..<mvhd + 12] == Data(count: 8) && after[mvhd + 16..<mvhd + 20] == be(600, 4), "mvhd times or duration")
  let tkhd = after.range(of: Data("tkhd".utf8))!.upperBound
  try require(after[tkhd + 4..<tkhd + 12] == Data(count: 8) && after[tkhd + 16..<tkhd + 20] == be(600, 4), "tkhd times or the next field")
  let mdhd = after.range(of: Data("mdhd".utf8))!.upperBound
  try require(after[mdhd + 4..<mdhd + 20] == Data(count: 16) && after[mdhd + 24..<mdhd + 32] == be(600, 8), "mdhd times or duration")
  try require(removed >= 12, "expected every box, track and time, got \(removed)")
  try require(try BabyVideoMetadata.strip(url) == 0 && (try Data(contentsOf: url)) == after, "a second pass changed something")
}

/// A 64-bit mdat that runs past 4 GB, made sparse, with the timed track's chunk past 4 GB in co64.
func largeFile() throws {
  let url = temporary("large.mp4")
  defer { discard(url) }
  let ftyp = box("ftyp", Data("isom".utf8) + be(0, 4))
  let mdatLength: UInt64 = 5 * 1024 * 1024 * 1024, mdatStart = UInt64(ftyp.count)
  let far = mdatStart + 4_500_000_000
  let movie = box("moov", [header("mvhd", version: 1), location(),
                           track("soun", offset: mdatStart + 16, size: 8, wide: true),
                           track("meta", offset: far, size: UInt64(place.utf8.count), wide: true)])
  FileManager.default.createFile(atPath: url.path, contents: ftyp + be(1, 4) + Data("mdat".utf8) + be(mdatLength, 8))
  let handle = try FileHandle(forUpdating: url)
  try handle.seek(toOffset: mdatStart + 16)
  try handle.write(contentsOf: Data("SOUNDSND".utf8))
  try handle.seek(toOffset: far)
  try handle.write(contentsOf: Data(place.utf8))
  try handle.seek(toOffset: mdatStart + mdatLength)
  try handle.write(contentsOf: movie)
  try handle.close()
  try require(try BabyVideoMetadata.strip(url) > 0, "nothing removed from the large file")
  let reader = try FileHandle(forReadingFrom: url)
  defer { try? reader.close() }
  try reader.seek(toOffset: far)
  try require(try reader.read(upToCount: place.utf8.count) == Data(count: place.utf8.count), "the timed sample past 4 GB wasn't zeroed")
  try reader.seek(toOffset: mdatStart + 16)
  try require(try reader.read(upToCount: 8) == Data("SOUNDSND".utf8), "the sound past the header changed")
  try reader.seek(toOffset: mdatStart + mdatLength)
  try require(try reader.readToEnd()?.range(of: Data(place.utf8)) == nil, "moov still holds the location")
}

/// Files it doesn't fully understand are refused in place and left exactly as they were (`clean` then copies them).
func refused() throws {
  let ftyp = box("ftyp", Data("isom".utf8) + be(0, 4))
  let good = box("moov", [header("mvhd", version: 0), location()])
  // mdat's contents start at 24: 16 bytes of ftyp, 8 of mdat's header.
  let media = box("mdat", Data(count: 20_000)), m: UInt64 = 24
  var truncatedTable = track("meta", offset: m, size: 4)
  truncatedTable.replaceSubrange(truncatedTable.count - 8..<truncatedTable.count - 4, with: be(9, 4))  // stco says 9 chunks
  var newVersion = header("mvhd", version: 0)
  newVersion[8] = 2
  let cases: [(String, Data)] = [
    ("no moov", ftyp + box("mdat", Data(count: 16))),
    ("child past its parent", ftyp + be(16, 4) + Data("moov".utf8) + be(64, 4) + Data("udta".utf8)),
    ("size under its header", ftyp + be(4, 4) + Data("moov".utf8) + Data(count: 8)),
    ("64-bit size under its header", ftyp + be(1, 4) + Data("moov".utf8) + be(8, 8)),
    ("box past the file", ftyp + good + be(1 << 20, 4) + Data("free".utf8)),
    ("two movies", ftyp + media + good + box("moov", [track("vide", offset: m, size: 64)])),
    ("fragmented, location in a fragment", ftyp + box("moov", [track("vide", offset: m, size: 4), box("mvex")]) + box("moof", [box("traf", [location()])]) + media),
    ("a fragment index", ftyp + good + box("mfra")),
    ("a fragment the movie doesn't announce", ftyp + good + box("moof", [box("traf", [location()])])),
    ("a movie that announces fragments", ftyp + box("moov", [header("mvhd", version: 0), box("mvex")])),
    ("compressed movie", ftyp + box("moov", [box("cmov")])),
    ("unknown header version", ftyp + box("moov", [newVersion])),
    ("first chunk 0", ftyp + media + box("moov", [track("vide", [(m, 4)], runs: [0])])),
    ("chunk runs out of order", ftyp + media + box("moov", [track("vide", [(m, 4)], runs: [1, 1])])),
    ("a kept track's table it can't read", ftyp + media + box("moov", [track("vide", [(m, 4)], sizes: box("stz2", Data(count: 12)))])),
    ("chunk count past its table", ftyp + media + box("moov", [truncatedTable])),
    ("timed track outside mdat", ftyp + box("moov", [header("mvhd", version: 0), track("meta", offset: 4, size: 4)])),
    ("timed track on the picture's start", ftyp + media + box("moov", [track("vide", offset: m, size: 4), track("meta", offset: m, size: 4)])),
    ("timed track inside a picture chunk", ftyp + media + box("moov", [track("vide", offset: m, size: 1000), track("meta", offset: m + 100, size: 64)])),
    ("overlapping timed chunks over a picture chunk", ftyp + media + box("moov", [track("meta", [(m + 100, 400), (m + 200, 50)]), track("vide", offset: m + 300, size: 10)])),
    ("a chunk past the end of numbers", ftyp + media + box("moov", [track("meta", offset: UInt64.max - 2, size: 8, wide: true)])),
    ("a track with no handler", ftyp + media + box("moov", [track(nil, [(m, 4)])])),
    ("two handlers", ftyp + media + box("moov", [track("meta", [(m, 4)], twice: "hdlr")])),
    ("two media", ftyp + media + box("moov", [track("vide", [(m, 4)], twice: "mdia")])),
    ("two media informations", ftyp + media + box("moov", [track("vide", [(m, 4)], twice: "minf")])),
    ("two sample tables", ftyp + media + box("moov", [track("vide", [(m, 4)], twice: "stbl")])),
    ("two sample sizes", ftyp + media + box("moov", [track("vide", [(m, 4)], twice: "stsz")])),
    ("two sample-to-chunk tables", ftyp + media + box("moov", [track("vide", [(m, 4)], twice: "stsc")])),
    ("both chunk offset kinds", ftyp + media + box("moov", [track("meta", [(m, 4)], twice: "offsets")])),
    ("empty", Data()),
    ("only a stray header", Data([0, 0, 0])),
  ]
  // A kept track's chunk that points at a box being renamed, or a time being zeroed.
  func pointing(at target: String, _ shift: Int) -> Data {
    let build = { (offset: UInt64) in ftyp + box("moov", [header("mvhd", version: 0), location(), track("vide", offset: offset, size: 4)]) }
    let at = build(0).range(of: Data(target.utf8))!.lowerBound + shift
    return build(UInt64(at))
  }
  for (name, bytes) in cases + [("a picture chunk on a box's name", pointing(at: "udta", 0)), ("a picture chunk on a time", pointing(at: "mvhd", 8))] {
    let url = temporary("bad.mp4")
    defer { discard(url) }
    try bytes.write(to: url)
    do {
      _ = try BabyVideoMetadata.strip(url)
      throw TestFailure("\(name): wasn't refused")
    } catch is BabyVideoMetadata.Unsupported {}
    try require(try Data(contentsOf: url) == bytes, "\(name): changed the file it refused")
  }
  // The cap counts every write: three boxes are three renames and three bodies.
  let capped = temporary("capped.mov")
  defer { discard(capped) }
  let three = ftyp + box("moov", [header("mvhd", version: 0), location(), location(), location()])
  try three.write(to: capped)
  do {
    _ = try BabyVideoMetadata.strip(capped, writes: 6)
    throw TestFailure("more writes than the cap weren't refused")
  } catch is BabyVideoMetadata.Unsupported {}
  try require(try Data(contentsOf: capped) == three && (try BabyVideoMetadata.strip(capped, writes: 7)) > 0, "the cap is off by more than the times")
  // Size 0 runs to the end of the file. QuickTime's 4-byte terminator ends a list.
  let url = temporary("open.mov")
  defer { discard(url) }
  try (ftyp + good + be(0, 4) + Data("uuid".utf8) + Data(place.utf8)).write(to: url)
  try require(try BabyVideoMetadata.strip(url) > 0 && !(try contains(url, place)), "a box to the end of the file kept its contents")
  try (ftyp + box("moov", [header("mvhd", version: 0), location(), be(0, 4)])).write(to: url)
  try require(try BabyVideoMetadata.strip(url) > 0 && !(try contains(url, place)), "a terminated list kept its location")
}

/// Four hours of an iPhone video at two chunks a second: a picture track and three timed tracks, 86,400 scattered
/// timed chunks between the picture's, in a sparse file. All of it in place.
func longVideo() throws {
  let url = temporary("long.mov")
  defer { discard(url) }
  let ftyp = box("ftyp", Data("qt  ".utf8) + be(0, 4)), steps = 28_800, picture: UInt64 = 1 << 20, timed: UInt64 = 32
  let start = UInt64(ftyp.count) + 16, step = picture + 3 * timed
  let pictures = (0..<steps).map { (start + UInt64($0) * step, picture) }
  let tracks = (0..<3).map { kind in (0..<steps).map { (start + UInt64($0) * step + picture + UInt64(kind) * timed, timed) } }
  let movie = box("moov", [header("mvhd", version: 0), track("vide", pictures, wide: true)] + tracks.map { track("meta", $0, wide: true) })
  let length = 16 + UInt64(steps) * step
  FileManager.default.createFile(atPath: url.path, contents: ftyp + be(1, 4) + Data("mdat".utf8) + be(length, 8))
  let handle = try FileHandle(forUpdating: url)
  for (offset, _) in tracks[0].prefix(3) + tracks[2].suffix(3) {
    try handle.seek(toOffset: offset)
    try handle.write(contentsOf: Data(place.utf8))
  }
  try handle.seek(toOffset: start + picture - 8)
  try handle.write(contentsOf: Data("PICTURE!".utf8))
  try handle.seek(toOffset: UInt64(ftyp.count) + length)
  try handle.write(contentsOf: movie)
  try handle.close()
  let began = Date()
  try require(try BabyVideoMetadata.strip(url) == 3 + 3, "the long video wasn't cleaned in place")
  print("Four hours, 86,400 timed chunks, sparse: \(String(format: "%.1f", Date().timeIntervalSince(began))) s")
  let reader = try FileHandle(forReadingFrom: url)
  defer { try? reader.close() }
  for (offset, _) in tracks[0].prefix(3) + tracks[2].suffix(3) {
    try reader.seek(toOffset: offset)
    try require(try reader.read(upToCount: place.utf8.count) == Data(count: place.utf8.count), "a timed chunk kept its location")
  }
  try reader.seek(toOffset: start + picture - 8)
  try require(try reader.read(upToCount: 8) == Data("PICTURE!".utf8), "the picture's last bytes changed")
}

/// What stopped it is read from the error or any it wraps, and a copy that can't be written is the phone's doing.
func stops() async throws {
  func wrapped(_ inner: NSError) -> NSError {
    NSError(domain: AVFoundationErrorDomain, code: -11800, userInfo: [NSUnderlyingErrorKey: NSError(domain: AVFoundationErrorDomain, code: -11820, userInfo: [NSUnderlyingErrorKey: inner])])
  }
  try require(BabyVideoMetadata.stopped(wrapped(NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC)))) == .full, "a wrapped full disk")
  try require(BabyVideoMetadata.stopped(NSError(domain: AVFoundationErrorDomain, code: AVError.diskFull.rawValue)) == .full, "AVFoundation's full disk")
  try require(BabyVideoMetadata.stopped(wrapped(NSError(domain: NSCocoaErrorDomain, code: NSFileReadNoPermissionError))) == .locked, "a wrapped locked file")
  try require(BabyVideoMetadata.stopped(NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))) == .locked, "EPERM")
  try require(BabyVideoMetadata.stopped(wrapped(NSError(domain: AVFoundationErrorDomain, code: -11847))) == .interrupted, "an interrupted export")
  try require(BabyVideoMetadata.stopped(wrapped(NSError(domain: AVFoundationErrorDomain, code: -11821))) == nil, "an undecodable file is the file's")
  let more: [(String, Int, BabyVideoMetadata.Stopped)] = [(NSCocoaErrorDomain, NSFileWriteOutOfSpaceError, .full),
    (NSCocoaErrorDomain, NSFileWriteNoPermissionError, .locked), (NSPOSIXErrorDomain, Int(EACCES), .locked),
    (NSCocoaErrorDomain, NSUserCancelledError, .interrupted), (NSPOSIXErrorDomain, Int(ECANCELED), .interrupted)]
  for (domain, code, stop) in more {
    try require(BabyVideoMetadata.stopped(wrapped(NSError(domain: domain, code: code))) == stop, "\(domain) \(code)")
  }
  // The copy's folder can't be written: the export says so, and that isn't "can't be cleaned".
  let url = temporary("Video.mov"), folder = url.deletingLastPathComponent().appendingPathComponent("shut", isDirectory: true)
  defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder.path); discard(url) }
  try await writeClip(url, moovFirst: false)
  let handle = try FileHandle(forUpdating: url)
  try handle.seekToEnd()
  try handle.write(contentsOf: box("moof"))
  try handle.close()
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o555])
  do {
    _ = try await BabyVideoMetadata.clean(url, quickTime: true, folder: folder)
    throw TestFailure("a copy into a shut folder was made")
  } catch BabyVideoMetadata.Stopped.locked {}
  // Nor can the folder itself be made, as on the first copy after the app opens and sweeps it.
  do {
    _ = try await BabyVideoMetadata.clean(url, quickTime: true, folder: folder.appendingPathComponent("swept", isDirectory: true))
    throw TestFailure("a folder inside a shut one was made")
  } catch BabyVideoMetadata.Stopped.locked {}
}

/// A short clip as the phone would keep one: a turned picture, a location, the camera, and a timed location track.
func writeClip(_ url: URL, moovFirst: Bool) async throws {
  let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
  writer.shouldOptimizeForNetworkUse = moovFirst
  func item(_ identifier: AVMetadataIdentifier, _ value: String) -> AVMetadataItem {
    let item = AVMutableMetadataItem()
    item.identifier = identifier
    item.value = value as NSString
    item.dataType = identifier == .quickTimeMetadataLocationISO6709 ? kCMMetadataDataType_QuickTimeMetadataLocation_ISO6709 as String
      : kCMMetadataBaseDataType_UTF8 as String
    return item
  }
  writer.metadata = [item(.quickTimeMetadataLocationISO6709, place), item(.quickTimeMetadataMake, camera),
                     item(.quickTimeMetadataModel, camera), item(.quickTimeMetadataSoftware, camera),
                     item(.quickTimeMetadataCreationDate, "2026-12-26T09:00:00-1000")]
  let video = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 128, AVVideoHeightKey: 96])
  video.transform = CGAffineTransform(rotationAngle: .pi / 2)
  video.expectsMediaDataInRealTime = false
  let frames = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: nil)
  var hint: CMFormatDescription?
  let spec = [kCMMetadataFormatDescriptionMetadataSpecificationKey_Identifier: AVMetadataIdentifier.quickTimeMetadataLocationISO6709.rawValue,
              kCMMetadataFormatDescriptionMetadataSpecificationKey_DataType: kCMMetadataDataType_QuickTimeMetadataLocation_ISO6709] as [CFString: Any]
  CMMetadataFormatDescriptionCreateWithMetadataSpecifications(allocator: nil, metadataType: kCMMetadataFormatType_Boxed,
                                                              metadataSpecifications: [spec] as CFArray, formatDescriptionOut: &hint)
  let timed = AVAssetWriterInput(mediaType: .metadata, outputSettings: nil, sourceFormatHint: hint)
  timed.expectsMediaDataInRealTime = false
  let groups = AVAssetWriterInputMetadataAdaptor(assetWriterInput: timed)
  writer.add(video)
  writer.add(timed)
  timed.addTrackAssociation(withTrackOf: video, type: AVAssetTrack.AssociationType.metadataReferent.rawValue)
  try require(writer.startWriting(), "the writer didn't start: \(String(describing: writer.error))")
  writer.startSession(atSourceTime: .zero)
  func ready(_ input: AVAssetWriterInput) async throws {
    for _ in 0..<500 where !input.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 10_000_000) }
    try require(input.isReadyForMoreMediaData, "the writer stalled")
  }
  for frame in 0..<10 {
    let time = CMTime(value: CMTimeValue(frame), timescale: 10)
    var buffer: CVPixelBuffer?
    CVPixelBufferCreate(nil, 128, 96, kCVPixelFormatType_32BGRA, nil, &buffer)
    try await ready(video)
    try require(frames.append(buffer!, withPresentationTime: time), "a frame wasn't written")
    try await ready(timed)
    let group = AVTimedMetadataGroup(items: [item(.quickTimeMetadataLocationISO6709, place)],
                                     timeRange: CMTimeRange(start: time, duration: CMTime(value: 1, timescale: 10)))
    try require(groups.append(group), "a timed location wasn't written")
  }
  video.markAsFinished()
  timed.markAsFinished()
  await writer.finishWriting()
  try require(writer.status == .completed, "the clip wasn't written: \(String(describing: writer.error))")
}

/// The picture's samples, as AVFoundation reads them.
func pictureBytes(_ asset: AVAsset) async throws -> Data {
  let track = try await asset.loadTracks(withMediaType: .video)[0]
  let reader = try AVAssetReader(asset: asset)
  let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
  reader.add(output)
  reader.startReading()
  var bytes = Data()
  while let sample = output.copyNextSampleBuffer() {
    guard let block = CMSampleBufferGetDataBuffer(sample) else { continue }
    let length = CMBlockBufferGetDataLength(block)
    var chunk = Data(count: length)
    _ = chunk.withUnsafeMutableBytes { CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!) }
    bytes += chunk
  }
  return bytes
}

func readsNoLocation(_ asset: AVAsset) async throws -> Bool {
  let formats = try await asset.load(.availableMetadataFormats)
  var items = try await asset.load(.metadata)
  for format in formats { items += try await asset.loadMetadata(for: format) }
  let timed = try await asset.loadTracks(withMediaType: .metadata)
  return items.isEmpty && timed.isEmpty
}

func clip(moovFirst: Bool) async throws {
  let url = temporary("clip.mov")
  defer { discard(url) }
  try await writeClip(url, moovFirst: moovFirst)
  let before = AVURLAsset(url: url)
  let (duration, picture) = (try await before.load(.duration), try await pictureBytes(before))
  let transform = try await before.loadTracks(withMediaType: .video)[0].load(.preferredTransform)
  try require(!(try await readsNoLocation(before)) && (try contains(url, place)), "the clip was written without its location")
  try require(try BabyVideoMetadata.strip(url) > 0, "nothing was removed from the clip")
  let after = AVURLAsset(url: url)
  try require(try await readsNoLocation(after), "AVFoundation still reads metadata (moov first: \(moovFirst))")
  try require(!(try contains(url, place)) && !(try contains(url, camera)), "the clip still holds its location or camera")
  try require(try await after.load(.duration) == duration, "the duration changed")
  try require(try await after.loadTracks(withMediaType: .video)[0].load(.preferredTransform) == transform, "the turn changed")
  try require(try await pictureBytes(after) == picture, "the picture's bytes changed")
  try require(try await after.load(.isPlayable), "the clip no longer plays")
  try require(try BabyVideoMetadata.strip(url) == 0, "a second pass found more")
}

/// One it can't edit in place (here, more metadata than it zeroes, and a name with no extension) is copied without it,
/// kept at the protection the original had.
func rewritten() async throws {
  let url = temporary("copy-id-Video")
  defer { discard(url) }
  try await writeClip(url, moovFirst: false)
  let duration = try await AVURLAsset(url: url, options: [AVURLAssetOverrideMIMETypeKey: "video/quicktime"]).load(.duration)
  let handle = try FileHandle(forUpdating: url)
  let end = try handle.seekToEnd()
  try handle.write(contentsOf: be(80 * 1024 * 1024, 4) + Data("uuid".utf8) + Data(place.utf8))
  try handle.truncate(atOffset: end + 80 * 1024 * 1024)
  try handle.close()
  // Not this Mac's default for a new file, so only carrying the original's over can pass. The phone's is
  // completeUntilFirstUserAuthentication (keepVideo's), where a new file gets NSFileProtectionComplete.
  let protection = FileProtectionType.completeUnlessOpen
  try FileManager.default.setAttributes([.protectionKey: protection], ofItemAtPath: url.path)
  do {
    _ = try BabyVideoMetadata.strip(url)
    throw TestFailure("an oversized box was zeroed in place")
  } catch is BabyVideoMetadata.Unsupported {}
  let folder = url.deletingLastPathComponent().appendingPathComponent("BabyVideoClean", isDirectory: true)
  try require(try await BabyVideoMetadata.clean(url, quickTime: true, folder: folder) == 1, "the copy wasn't made")
  let after = AVURLAsset(url: url, options: [AVURLAssetOverrideMIMETypeKey: "video/quicktime"])
  try require(try await readsNoLocation(after) && !(try contains(url, place)), "the copy kept its location")
  try require(try await after.load(.duration) == duration, "the copy's duration changed")
  try require(try FileManager.default.attributesOfItem(atPath: url.path)[.protectionKey] as? FileProtectionType == protection,
              "the copy lost the original's protection")
  let leftovers = try FileManager.default.contentsOfDirectory(atPath: folder.path)
  try require(leftovers.isEmpty, "the copy left a file behind")
  // What a closed app left there goes at the next launch, and an empty start is fine.
  try Data(place.utf8).write(to: folder.appendingPathComponent(".clean-left.mov"))
  BabyVideoMetadata.sweep(folder)
  try require(!FileManager.default.fileExists(atPath: folder.path), "a leftover copy stayed")
  BabyVideoMetadata.sweep(folder)
}

@main
struct BabyVideoMetadataTests {
  static func main() async throws {
    try handBuilt(moovFirst: true)
    try handBuilt(moovFirst: false)
    try largeFile()
    try refused()
    try longVideo()
    try await stops()
    try await clip(moovFirst: true)
    try await clip(moovFirst: false)
    try await rewritten()
    print("Baby video metadata cases passed")
  }
}
