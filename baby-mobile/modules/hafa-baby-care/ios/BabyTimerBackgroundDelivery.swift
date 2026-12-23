import Foundation

/// LiveActivityIntent runs in the app process, including for the widget's buttons. URLSession owns the upload after
/// the intent returns. The shared queue still controls ordering, Undo, and replay after a failed upload.
@MainActor
final class BabyTimerBackgroundDelivery: NSObject, URLSessionTaskDelegate {
  static let shared = BabyTimerBackgroundDelivery()
  static let identifier = "com.shimizutechnology.hafababy.care-feed"
  private let store = BabyCareStore.shared
  private var uploads: [String: URLSessionUploadTask] = [:]
  private var completionHandlers: [() -> Void] = []
  private var settlement: Task<Void, Never>?

  private lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.background(withIdentifier: Self.identifier)
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.sharedContainerIdentifier = BabyCareShared.appGroup
    configuration.sessionSendsLaunchEvents = true
    configuration.isDiscretionary = false
    configuration.timeoutIntervalForRequest = 15
    configuration.timeoutIntervalForResource = 40
    return URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
  }()

  func schedule() {
    let claim = UUID().uuidString
    guard case .tap(let tap, let care, let token) = try? store.claimNext(claim: claim, now: .now(), background: true) else { return }
    do {
      let body = try JSONEncoder().encode(tap.body)
      guard var request = BabyCareSyncClient.request(care.apiBaseUrl, tap.path, method: "POST", token: token, body: body) else {
        throw BabyCareError.invalidBaseURL
      }
      request.httpBody = nil
      let file = try store.writeUploadBody(body, tap: tap.id, claim: claim)
      let task = session.uploadTask(with: request, fromFile: file)
      task.taskDescription = "\(tap.id):\(claim)"
      task.earliestBeginDate = tap.backgroundStart(at: .now())
      do {
        guard try store.attachUpload(task.taskIdentifier, tap: tap.id, claim: claim) else { throw BabyCareError.wrongBinding }
      } catch {
        task.cancel()
        try? FileManager.default.removeItem(at: file)
        throw error
      }
      uploads[claim] = task
      task.resume()
    } catch {
      try? store.release(tap.id, claim: claim, error: nil, attempted: false)
      if let record = tap.feedTap?.recordId {
        Task {
          let fetched = await BabyTimerIntentDelivery.send(held: tap.heldForUndo(at: .now()))
          await BabyTimerTaps.settle(record, fetched: fetched)
        }
      }
    }
  }

  /// A fresh process can recover the upload by its persisted claim and task description. On a warm Undo the handle
  /// is already here. The store checks that the Undo window is still open before invoking cancel.
  func cancel(_ id: String) async -> [BabyCarePendingTap]? {
    var recovered: [URLSessionTask] = []
    if let tap = try? store.pending(strict: true).first(where: { $0.id == id }), let claim = tap.claim,
       tap.backgroundScheduled == true, uploads[claim] == nil {
      recovered = await session.allTasks
    }
    // Snapshot URLSession handles before taking the file lock. Cancel after the
    // undo is durable. A response that wins the race uses the persisted undo to compensate.
    let candidates = (uploads.values.map { $0 as URLSessionTask } + recovered).compactMap { task in
      BabyCarePendingTap.canCancelUpload(state: task.state, bytesSent: task.countOfBytesSent,
                                        earliestBeginDate: task.earliestBeginDate)
        ? (task, task.taskDescription, task.taskIdentifier) : nil
    }
    var cancel: URLSessionTask?
    let removed = try? store.undoFeedTap(id: id, cancelUpload: { tap in
      guard let claim = tap.claim else { return false }
      cancel = candidates.first { _, description, taskID in
        if let description { return description == "\(tap.id):\(claim)" }
        return tap.uploadTaskId == taskID
      }?.0
      return cancel != nil
    })
    if removed != nil { cancel?.cancel() }
    return removed
  }

  /// Recover after an app launch. The delegate normally clears claims, but a task may have vanished after a crash.
  /// Session changes, access purges and explicit discards also remove a transfer's authority to send.
  func reconcile() async {
    let captured = (try? store.activeUploads()) ?? []
    let tasks = await session.allTasks
    defer { try? store.sweepUploadBodies() }
    guard let pending = try? store.activeUploads() else {
      for task in tasks { task.cancel() }
      for task in uploads.values { task.cancel() }
      return
    }
    for task in tasks {
      if !pending.contains(where: { tap in
        tap.claim.map { matches(task, tap: tap, claim: $0) } ?? false
      }) {
        task.cancel()
      }
    }
    for (claim, task) in uploads where !pending.contains(where: { $0.claim == claim }) { task.cancel() }
    for tap in captured {
      guard let claim = tap.claim, uploads[claim] == nil,
        !tasks.contains(where: { matches($0, tap: tap, claim: claim) })
      else { continue }
      try? store.release(tap.id, claim: claim, error: nil, attempted: false)
    }
  }

  func reconnect(_ handler: @escaping () -> Void) {
    completionHandlers.append(handler)
    _ = session
  }

  private func matches(_ task: URLSessionTask, tap: BabyCarePendingTap, claim: String) -> Bool {
    if let description = task.taskDescription { return description == "\(tap.id):\(claim)" }
    return task.taskIdentifier == tap.uploadTaskId
  }

  private func taskKey(_ task: URLSessionTask, pending: [BabyCarePendingTap]) -> (String, String)? {
    if let parts = task.taskDescription?.split(separator: ":"), parts.count == 2 {
      return (String(parts[0]), String(parts[1]))
    }
    guard let tap = pending.first(where: { $0.uploadTaskId == task.taskIdentifier }), let claim = tap.claim else { return nil }
    return (tap.id, claim)
  }

  nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    // The session uses OperationQueue.main, so the shared queue is reconciled before iOS's finish-events callback.
    MainActor.assumeIsolated { completed(task, error: error) }
  }

  private func completed(_ task: URLSessionTask, error: Error?) {
    defer { try? store.sweepUploadBodies() }
    let pending = (try? store.pending(strict: true)) ?? []
    let undone = (try? store.state())?.undoneFeedUploads ?? []
    guard let (id, claim) = taskKey(task, pending: pending + undone) else { return }
    uploads.removeValue(forKey: claim)
    let responseStatus = (task.response as? HTTPURLResponse)?.statusCode
    let accepted = responseStatus.map { (200..<300).contains($0) } ?? false
    if let undone = try? store.resolveUndoneUpload(id, claim: claim, succeeded: accepted) {
      if accepted, let record = undone.feedTap?.recordId { settle(record, refresh: true, advance: true) }
      return
    }
    guard let tap = pending.first(where: { $0.id == id && $0.claim == claim }),
      let record = tap.feedTap?.recordId else { return }
    let status = error == nil || accepted ? responseStatus : nil
    var advance = false, refresh = false
    switch status {
    case (200..<300)?:
      advance = (try? store.complete(id)) != nil
    case 401?, 403?:
      if let header = task.originalRequest?.value(forHTTPHeaderField: "Authorization"), header.hasPrefix("Bearer ") {
        try? store.refuse(id, claim: claim, revoked: status == 401, token: String(header.dropFirst(7)))
      } else {
        try? store.release(id, claim: claim, error: BabyCareError.reconnectRequired.errorDescription)
      }
    case 400?, 404?, 409?, 410?, 422?:
      try? store.drop(id, error: "Something changed in Håfa Baby. Open it to check.")
      refresh = true
      advance = true
    default:
      let cancelled = (error as? URLError)?.code == .cancelled
      try? store.release(id, claim: claim, error: cancelled ? nil : "Waiting to sync", attempted: !cancelled)
    }
    settle(record, refresh: refresh, advance: advance)
  }

  private func settle(_ record: String, refresh: Bool, advance: Bool) {
    let preceding = settlement
    settlement = Task {
      await preceding?.value
      let fetched = refresh ? await BabyTimerIntentDelivery.refresh() : false
      await BabyTimerTaps.settle(record, fetched: fetched)
      if advance { schedule() }
    }
  }

  nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    MainActor.assumeIsolated {
      let handlers = completionHandlers, settling = settlement
      completionHandlers.removeAll()
      Task {
        await settling?.value
        handlers.forEach { $0() }
      }
    }
  }
}
