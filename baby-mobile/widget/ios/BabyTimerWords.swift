import Foundation

// What the feed Live Activity says, in one place, so the views, VoiceOver and the timer tests agree. Foundation only.
// Plain and short: these get read at 3 a.m., often on a locked phone.
enum BabyTimerWords {
  static func side(_ side: String) -> String { side == "left" ? "Left" : "Right" }
  static func other(_ side: String) -> String { side == "left" ? "Right" : "Left" }

  static let stillFeeding = "Still feeding?"
  static func staleHint(_ state: BabyTimerAttributes.ContentState) -> String {
    state.isPaused ? "Open Håfa Baby to resume or finish" : "Open Håfa Baby to finish it"
  }
  static let stop = "Stop"

  /// "Feeding · Left side", "Mia · Feeding · Left side" with the name setting on, "Feed ended", or "Feed stopped" while
  /// its Undo is open.
  static func headline(_ state: BabyTimerAttributes.ContentState, stale: Bool, undoOpen: Bool = false) -> String {
    let main = state.endedAt != nil ? ended(state, undoOpen: undoOpen) : state.isPaused ? "Paused · \(side(state.side)) side" : stale ? stillFeeding : "Feeding · \(side(state.side)) side"
    return state.childLabel.isEmpty ? main : "\(state.childLabel) · \(main)"
  }

  static func ended(_ state: BabyTimerAttributes.ContentState, undoOpen: Bool) -> String { undoOpen ? "Feed stopped" : "Feed ended" }

  /// The expanded Island's heading: "Left side", "Still feeding?" once the feed is overdue (its Switch and Stop are gone,
  /// as on the Lock Screen), or "Feed stopped" / "Feed ended".
  static func islandHeading(_ state: BabyTimerAttributes.ContentState, stale: Bool, undoOpen: Bool) -> String {
    if state.endedAt != nil { return ended(state, undoOpen: undoOpen) }
    if state.isPaused { return "Paused · \(side(state.side))" }
    return stale ? stillFeeding : "\(side(state.side)) side"
  }

  /// Where Undo goes in the card's button row: on the half the tap wasn't on. Switch is the left half, so its Undo is on
  /// the right; Stop is the right half (and Start comes from the widget), so theirs is on the left.
  static func undoOnRight(_ undo: BabyTimerAttributes.ContentState.Undo) -> Bool { undo.action == "switch" }

  /// Beside Undo: what it takes back. Nil for a Stop, whose headline already says "Feed stopped".
  static func undoLine(_ undo: BabyTimerAttributes.ContentState.Undo) -> String? {
    switch undo.action {
    case "start": return "Feed started"
    case "switch": return "Switched to \(other(undo.side))"
    default: return nil
    }
  }

  static func spokenUndo(_ undo: BabyTimerAttributes.ContentState.Undo) -> String {
    switch undo.action {
    case "start": return "Undo starting the feed"
    case "switch": return "Undo the switch, back to \(side(undo.side).lowercased())"
    default: return "Undo stopping the feed"
    }
  }

  /// "Switch to Right".
  static func switchTitle(_ state: BabyTimerAttributes.ContentState) -> String { "Switch to \(other(state.side))" }

  static func frozen(_ seconds: Double) -> String {
    let count = max(0, Int(seconds))
    if count >= 3600 { return String(format: "%d:%02d:%02d", count / 3600, count / 60 % 60, count % 60) }
    return String(format: "%d:%02d", count / 60, count % 60)
  }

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
  static func spoken(_ state: BabyTimerAttributes.ContentState, stale: Bool, undoOpen: Bool = false, at date: Date, timeZone: TimeZone = .current,
                     locale: Locale = .current) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.setLocalizedDateFormatFromTemplate("jmm")
    let name = state.childLabel.isEmpty ? "" : "\(state.childLabel), "
    let started = formatter.string(from: state.startedAt)
    let note = state.note.map { " \($0)" } ?? ""
    if let ended = state.endedAt {
      let (left, right) = state.seconds(at: ended)
      return "\(name)\(self.ended(state, undoOpen: undoOpen)), \(minutes(left + right)). Left \(minutes(left)), right \(minutes(right)).\(note)"
    }
    if state.isPaused {
      let detail = stale ? " \(staleHint(state))." : note
      return "\(name)Feeding paused, \(side(state.side).lowercased()) side.\(detail)"
    }
    if stale { return "\(name)Still feeding? Started \(started). \(staleHint(state))." }
    return "\(name)Feeding, \(side(state.side).lowercased()) side, started \(started).\(note)"
  }

  /// "Feed length, 14 minutes": what VoiceOver says for an ended feed's length.
  static func spokenLength(_ seconds: Double) -> String { "Feed length, \(minutes(seconds))" }

  private static func minutes(_ seconds: Double) -> String {
    let count = max(0, Int(seconds / 60))
    return "\(count) minute\(count == 1 ? "" : "s")"
  }
}
