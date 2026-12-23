import AVFoundation
import ExpoModulesCore
import UIKit

struct VideoPart: Record {
  @Field var number: Int = 0
  @Field var offset: Int = 0
  @Field var size: Int = 0
  @Field var url: URL?
  @Field var headers: [String: String]?
}

enum BabyVideoError: LocalizedError {
  case unreadable, exportFailed, prepareFailed

  var errorDescription: String? {
    switch self {
    case .unreadable: return "This video couldn’t be read. Choose it again from Photos."
    case .exportFailed: return "This video couldn’t be prepared at 1080p. Try Original quality."
    case .prepareFailed: return "This phone couldn’t prepare the next part. Check available space, then retry."
    }
  }
}

public final class HafaBabyVideoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HafaBabyVideo")

    AsyncFunction("parts") { (id: String) async -> [[String: Int]] in
      await BabyVideoSession.shared.parts(id)
    }
    AsyncFunction("enqueue") { (id: String, source: URL, parts: [VideoPart]) async throws in
      try await BabyVideoSession.shared.enqueue(id, source: source, parts: parts)
    }
    AsyncFunction("cancel") { (id: String) async in
      await BabyVideoSession.shared.cancel(id)
    }
    AsyncFunction("exportVideo") { (source: URL) async throws -> String? in
      try await Self.exportVideo(source)
    }
  }

  private static func exportVideo(_ source: URL) async throws -> String? {
    let asset = AVURLAsset(url: source)
    guard let track = try await asset.loadTracks(withMediaType: .video).first else {
      throw BabyVideoError.unreadable
    }
    let (size, frameRate) = try await track.load(.naturalSize, .nominalFrameRate)
    let dimensions = [abs(size.width), abs(size.height)].sorted()
    let oversize = dimensions[0] > 1080 || dimensions[1] > 1920
    guard oversize || frameRate > 30 else { return nil }
    // For a small high-frame-rate video, preserve its dimensions and only cap the frame rate.
    let preset = oversize ? AVAssetExportPresetHEVC1920x1080 : AVAssetExportPresetHEVCHighestQuality
    guard let exporter = AVAssetExportSession(asset: asset, presetName: preset),
      exporter.supportedFileTypes.contains(.mp4) else { throw BabyVideoError.exportFailed }
    if frameRate > 30 {
      let composition = try await AVMutableVideoComposition.videoComposition(withPropertiesOf: asset)
      composition.sourceTrackIDForFrameTiming = kCMPersistentTrackID_Invalid
      composition.frameDuration = CMTime(value: 1, timescale: 30)
      exporter.videoComposition = composition
    }
    let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
    exporter.outputURL = target
    exporter.outputFileType = .mp4
    exporter.shouldOptimizeForNetworkUse = true
    await exporter.export()
    guard exporter.status == .completed else {
      try? FileManager.default.removeItem(at: target)
      throw BabyVideoError.exportFailed
    }
    return target.absoluteString
  }
}
