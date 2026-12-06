import Foundation

// What the feed Live Activity says, in one place, so the views, VoiceOver and the timer tests agree. Foundation only.
// Plain and short: these get read at 3 a.m., often on a locked phone.
enum BabyTimerWords {
  static func side(_ side: String) -> String { side == "left" ? "Left" : "Right" }
  static func other(_ side: String) -> String { side == "left" ? "Right" : "Left" }

  static let stillFeeding = "Still feeding?"
  static let staleHint = "Open Håfa Baby to finish it"
  static let stop = "Stop"

  /// "Feeding · Left side", "Mia · Feeding · Left side" with the name setting on, "Feed ended".
  static func headline(_ state: BabyTimerAttributes.ContentState, stale: Bool) -> String {
    let main = state.endedAt != nil ? "Feed ended" : stale ? stillFeeding : "Feeding · \(side(state.side)) side"
    return state.childLabel.isEmpty ? main : "\(state.childLabel) · \(main)"
  }

  /// "Switch to Right".
  static func switchTitle(_ state: BabyTimerAttributes.ContentState) -> String { "Switch to \(other(state.side))" }

  /// "14m", "1h 5m": a whole feed's length, for the ended state (a running one counts live on screen).
  static func length(_ seconds: Double) -> String {
    let minutes = max(0, Int(seconds / 60))
    return minutes < 60 ? "\(minutes)m" : minutes % 60 == 0 ? "\(minutes / 60)h" : "\(minutes / 60)h \(minutes % 60)m"
  }

  /// "Left 6m · Right 8m".
  static func sides(_ state: BabyTimerAttributes.ContentState, at date: Date) -> String {
    let (left, right) = state.seconds(at: date)
    return "Left \(length(left)) · Right \(length(right))"
  }

  /// What VoiceOver reads for the whole activity.
  static func spoken(_ state: BabyTimerAttributes.ContentState, stale: Bool, at date: Date, timeZone: TimeZone = .current, locale: Locale = .current) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.setLocalizedDateFormatFromTemplate("jmm")
    let name = state.childLabel.isEmpty ? "" : "\(state.childLabel), "
    let started = formatter.string(from: state.startedAt)
    if let ended = state.endedAt {
      let (left, right) = state.seconds(at: ended)
      return "\(name)Feed ended, \(minutes(left + right)). Left \(minutes(left)), right \(minutes(right))."
    }
    if stale { return "\(name)Still feeding? Started \(started). Open Håfa Baby to finish it." }
    let note = state.note.map { " \($0)." } ?? ""
    return "\(name)Feeding, \(side(state.side).lowercased()) side, started \(started).\(note)"
  }

  private static func minutes(_ seconds: Double) -> String {
    let count = max(0, Int(seconds / 60))
    return "\(count) minute\(count == 1 ? "" : "s")"
  }
}
