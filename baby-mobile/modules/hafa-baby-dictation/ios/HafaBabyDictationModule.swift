import ExpoModulesCore

/// The JavaScript side of DictationAudio. Errors carry a code JavaScript can act on: busy, disk_full, start_failed,
/// cancelled, timeout, unreadable, network.
public final class HafaBabyDictationModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HafaBabyDictation")
    Events("rolled", "level", "stopped", "progress")

    OnStartObserving { DictationAudio.shared.emit = { [weak self] name, body in self?.sendEvent(name, body) } }
    OnStopObserving { DictationAudio.shared.emit = nil }

    Function("permission") { DictationAudio.permission() }
    AsyncFunction("requestPermission") { () async -> Bool in await DictationAudio.requestPermission() }
    Function("state") { DictationAudio.shared.state() }

    AsyncFunction("start") { () async throws in
      do { try await DictationAudio.shared.start() } catch { throw Self.coded(error) }
    }
    AsyncFunction("resume") { () async throws in
      do { try await DictationAudio.shared.resume() } catch { throw Self.coded(error) }
    }
    AsyncFunction("pause") { () async -> [[String: Any]] in await DictationAudio.shared.pause() }
    AsyncFunction("stop") { () async -> [[String: Any]] in await DictationAudio.shared.stop() }
    AsyncFunction("discard") { () async in await DictationAudio.shared.discard() }

    AsyncFunction("remove") { (names: [String]) in DictationAudio.shared.folder.remove(names) }
    /// Deletes every part not named, leaving alone whatever a recording or an upload holds right now.
    AsyncFunction("sweep") { (keep: [String]) in
      let audio = DictationAudio.shared
      audio.folder.sweep(keep: Set(keep).union(audio.held()), sending: audio.uploader.sending)
    }
    /// Sign-out and erase: the recording stops, uploads are cancelled, and the folder goes.
    AsyncFunction("wipe") { () async in
      let audio = DictationAudio.shared
      await audio.discard()
      audio.uploader.cancelAll()
      audio.folder.wipe()
    }

    AsyncFunction("upload") { (id: String, url: URL, name: String, fields: [String: String], headers: [String: String], timeoutMs: Double) async throws -> [String: Any] in
      do {
        let reply = try await DictationAudio.shared.upload(id: id, to: url, name: name, fields: fields.sorted { $0.key < $1.key },
                                                            headers: headers, timeout: max(10, timeoutMs / 1000))
        return ["status": reply.status, "body": reply.body, "headers": reply.headers]
      } catch {
        throw Self.coded(error)
      }
    }
    Function("cancelUpload") { (id: String) in DictationAudio.shared.uploader.cancel(id) }
  }

  private static func coded(_ error: Error) -> Exception {
    let code: String
    switch error {
    case DictationFailure.busy: code = "busy"
    case DictationFailure.diskFull: code = "disk_full"
    case DictationUploadError.cancelled: code = "cancelled"
    case DictationUploadError.timedOut: code = "timeout"
    case DictationUploadError.unreadable: code = "unreadable"
    case DictationUploadError.network: code = "network"
    default: code = "start_failed"
    }
    return Exception(name: "DictationError", description: code, code: code)
  }
}
