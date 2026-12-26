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
  private static let queued = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("BabyQueuedVideos", isDirectory: true)
  /// Where a video's details are taken out (lib/files.ts copies there too).
  private static let cleaning = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("BabyVideoClean", isDirectory: true)

  public func definition() -> ModuleDefinition {
    Name("HafaBabyVideo")
    // As the app opens, before JavaScript can call cleanVideo: a copy a closed app left there may still have its location.
    OnCreate { BabyVideoMetadata.sweep(Self.cleaning) }

    AsyncFunction("parts") { (id: String) async -> [[String: Int]] in
      await BabyVideoSession.shared.parts(id)
    }
    AsyncFunction("enqueue") { (id: String, source: URL, parts: [VideoPart]) async throws in
      try await BabyVideoSession.shared.enqueue(id, source: source, parts: parts)
    }
    AsyncFunction("cancel") { (id: String) async in
      await BabyVideoSession.shared.cancel(id)
    }
    AsyncFunction("clearParts") { () async in await BabyVideoSession.shared.clearAll() }
    Function("videoDirectory") { (owner: String) in
      try Self.videoDirectory(owner).absoluteString
    }
    AsyncFunction("keepVideo") { (owner: String, source: URL, name: String) throws -> String in
      guard source.isFileURL, !name.isEmpty, name == URL(fileURLWithPath: name).lastPathComponent else {
        throw BabyVideoError.unreadable
      }
      let folder = try Self.videoDirectory(owner)
      try BabyVideoSession.protectDirectory(Self.queued)
      try BabyVideoSession.protectDirectory(folder)
      let target = folder.appendingPathComponent(name)
      let files = FileManager.default
      try files.moveItem(at: source, to: target)
      do {
        try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: target.path)
      } catch {
        try? files.removeItem(at: target)
        throw error
      }
      return target.absoluteString
    }
    AsyncFunction("exportVideo") { (source: URL) async throws -> String? in
      try await Self.exportVideo(source)
    }
    // Only a copy in this app's own folders, never her library's original: lib/files.ts calls it before keeping one.
    // Each way it can stop has its own code, so the app knows it in any language. What she reads is lib/video-native.ts
    // `cleaningError`: Expo hands the app this description with its own debug text around it.
    AsyncFunction("cleanVideo") { (source: URL, mime: String) async throws -> Int in
      let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).resolvingSymlinksInPath().path + "/"
      guard source.isFileURL, source.resolvingSymlinksInPath().path.hasPrefix(home),
        mime == "video/mp4" || mime == "video/quicktime" else { throw BabyVideoError.unreadable }
      do {
        return try await BabyVideoMetadata.clean(source, quickTime: mime == "video/quicktime", folder: Self.cleaning)
      } catch is BabyVideoMetadata.Unsupported {
        throw Exception(name: "UncleanVideo", description: "This video’s location couldn’t be removed.", code: "ERR_UNCLEAN_VIDEO")
      } catch BabyVideoMetadata.Stopped.locked {
        // lib/models.ts `lockedFileAccess` knows this code, so a share waits for the phone to be unlocked.
        throw Exception(name: "VideoLocked", description: "Your phone is locked, so this video couldn’t be read. Unlock it and try again.", code: "ERR_FILE_NOT_READABLE")
      } catch BabyVideoMetadata.Stopped.full {
        throw Exception(name: "VideoDiskFull", description: "Your phone is almost out of space. Free up some room, then add the video again.", code: "ERR_VIDEO_DISK_FULL")
      } catch BabyVideoMetadata.Stopped.interrupted {
        throw Exception(name: "VideoInterrupted", description: "Preparing this video was interrupted. Try again.", code: "ERR_VIDEO_INTERRUPTED")
      }
    }
  }

  private static func videoDirectory(_ owner: String) throws -> URL {
    guard owner.range(of: "^hb\\.[0-9a-f]+\\.[0-9a-f]+$", options: .regularExpression) != nil else {
      throw BabyVideoError.unreadable
    }
    return queued.appendingPathComponent(owner, isDirectory: true)
  }

  private static func exportVideo(_ source: URL) async throws -> String? {
    guard source.isFileURL else { throw BabyVideoError.unreadable }
    let asset = AVURLAsset(url: source)
    guard let track = try await asset.loadTracks(withMediaType: .video).first else {
      throw BabyVideoError.unreadable
    }
    let (size, frameRate) = try await track.load(.naturalSize, .nominalFrameRate)
    let dimensions = [abs(size.width), abs(size.height)].sorted()
    let oversize = dimensions[0] > 1080 || dimensions[1] > 1920
    let fast = frameRate > 30.5
    guard oversize || fast else { return nil }
    // For a small high-frame-rate video, preserve its dimensions and only cap the frame rate.
    let preset = oversize ? AVAssetExportPresetHEVC1920x1080 : AVAssetExportPresetHEVCHighestQuality
    guard let exporter = AVAssetExportSession(asset: asset, presetName: preset),
      exporter.supportedFileTypes.contains(.mp4) else { throw BabyVideoError.exportFailed }
    if fast {
      let composition = try await AVMutableVideoComposition.videoComposition(withPropertiesOf: asset)
      composition.sourceTrackIDForFrameTiming = kCMPersistentTrackID_Invalid
      composition.frameDuration = CMTime(value: 1, timescale: 30)
      if oversize {
        let transform = try await track.load(.preferredTransform)
        let oriented = CGRect(origin: .zero, size: size).applying(transform)
        let scale = min(1920 / max(oriented.width, oriented.height), 1080 / min(oriented.width, oriented.height))
        composition.renderSize = CGSize(width: floor(oriented.width * scale / 2) * 2,
                                        height: floor(oriented.height * scale / 2) * 2)
        let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: track)
        let normalized = transform.concatenating(CGAffineTransform(translationX: -oriented.minX, y: -oriented.minY))
        layer.setTransform(normalized.concatenating(CGAffineTransform(scaleX: scale, y: scale)), at: .zero)
        let instruction = AVMutableVideoCompositionInstruction()
        instruction.timeRange = CMTimeRange(start: .zero, duration: try await asset.load(.duration))
        instruction.layerInstructions = [layer]
        composition.instructions = [instruction]
      }
      exporter.videoComposition = composition
    }
    let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
    exporter.outputURL = target
    exporter.outputFileType = .mp4
    // Without where and when it was made, or the camera. lib/files.ts takes what's left out as it keeps the result.
    exporter.metadata = []
    exporter.metadataItemFilter = .forSharing()
    exporter.shouldOptimizeForNetworkUse = true
    await exporter.export()
    guard exporter.status == .completed else {
      try? FileManager.default.removeItem(at: target)
      throw BabyVideoError.exportFailed
    }
    return target.absoluteString
  }
}
