import ExpoModulesCore
import Foundation

/// The JavaScript side of DictationAudio. Errors carry a code JavaScript can act on: busy, disk_full, start_failed,
/// cancelled, timeout, unreadable, network, refused (an address this build won't send to, an upload id used before, or
/// a name the index doesn't give out: trying again can't help), unavailable (the index can't be read or written now,
/// as before the phone's first unlock, or a file the disk wouldn't delete: try again later, and take nothing as gone).
public final class HafaBabyDictationModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HafaBabyDictation")
    Events("rolled", "level", "stopped", "lost", "progress")

    OnStartObserving { DictationAudio.shared.listen { [weak self] name, body in self?.sendEvent(name, body) } }
    OnStopObserving { DictationAudio.shared.listen(nil) }

    Function("permission") { DictationAudio.permission() }
    AsyncFunction("requestPermission") { () async -> Bool in await DictationAudio.requestPermission() }
    Function("state") { DictationAudio.shared.state() }

    AsyncFunction("start") { (session: String) async throws in
      do { try await DictationAudio.shared.start(session: session) } catch { throw Self.coded(error) }
    }
    AsyncFunction("resume") { () async throws in
      do { try await DictationAudio.shared.resume() } catch { throw Self.coded(error) }
    }
    AsyncFunction("pause") { () async -> [[String: Any]] in await DictationAudio.shared.pause() }
    AsyncFunction("stop") { () async -> [[String: Any]] in await DictationAudio.shared.stop() }
    AsyncFunction("discard") { () async in await DictationAudio.shared.discard() }

    /// Each of these rejects with `unavailable` when the disk wouldn't delete something it should have, so the app keeps
    /// it owed or leaves it to the next sweep: a file is never left behind without the app hearing of it.
    AsyncFunction("remove") { (names: [String]) async throws in
      do { try await DictationAudio.shared.remove(names) } catch { throw Self.coded(error) }
    }
    /// Deletes every part not named, leaving alone whatever a recording or an upload holds right now.
    AsyncFunction("sweep") { (keep: [String]) async throws in
      do { try await DictationAudio.shared.sweep(keep: Set(keep)) } catch { throw Self.coded(error) }
    }
    /// Sign-out and erase: the recording stops, uploads are cancelled, and the folder goes.
    AsyncFunction("wipe") { () async throws in
      do { try await DictationAudio.shared.wipe() } catch { throw Self.coded(error) }
    }

    /// The saved sessions' index (DictationFolder.index): readable and writable after the first unlock, like the parts.
    AsyncFunction("indexList") { () throws -> [String] in
      do { return try DictationAudio.shared.folder.listIndex() } catch { throw Self.coded(error) }
    }
    AsyncFunction("indexRead") { (name: String) throws -> String? in
      do { return try DictationAudio.shared.folder.readIndex(name) } catch { throw Self.coded(error) }
    }
    AsyncFunction("indexWrite") { (name: String, text: String) throws in
      do { try DictationAudio.shared.folder.writeIndex(name, text) } catch { throw Self.coded(error) }
    }
    AsyncFunction("indexRemove") { (name: String) throws in
      do { try DictationAudio.shared.folder.removeIndex(name) } catch { throw Self.coded(error) }
    }
    AsyncFunction("indexClear") { () throws in
      do { try DictationAudio.shared.folder.clearIndex() } catch { throw Self.coded(error) }
    }

    AsyncFunction("upload") { (id: String, url: URL, name: String, fields: [String: String], headers: [String: String], timeoutMs: Double) async throws -> [String: Any] in
      do {
        guard DictationUploader.allowed(url) else { throw DictationUploadError.refused }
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
    case DictationFailure.invalidSession: code = "refused"
    case DictationUploadError.cancelled: code = "cancelled"
    case DictationUploadError.timedOut: code = "timeout"
    case DictationUploadError.unreadable: code = "unreadable"
    case DictationUploadError.network: code = "network"
    case DictationUploadError.refused: code = "refused"
    case DictationFolder.IndexError.unavailable: code = "unavailable"
    case DictationFolder.IndexError.invalidName: code = "refused"
    case DictationFolder.RemoveError.failed: code = "unavailable"
    default: code = "start_failed"
    }
    return Exception(name: "DictationError", description: code, code: code)
  }
}
