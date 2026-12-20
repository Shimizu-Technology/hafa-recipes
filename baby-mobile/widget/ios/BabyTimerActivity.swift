import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The feed timer on the Lock Screen and in the Dynamic Island (design ticket M4): the side and a live elapsed time,
/// Switch and Stop that work with the app closed, Undo for 10 seconds after either (or a Start), and "Still feeding?"
/// past the app's threshold. No name unless the phone's setting is on. Sand & Cocoa from BabyCarePalette, nothing else.
struct BabyTimerActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BabyTimerAttributes.self) { context in
      BabyTimerLockScreen(context: context)
        .widgetURL(timerTodayURL)
    } dynamicIsland: { context in
      // The Island is always black: the dark set, whatever the phone's appearance.
      let ink = BabyCarePalette.ink(.dark)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Text(BabyTimerWords.islandHeading(context.state, stale: stillFeeding(context), undoOpen: undoOpen(context)))
            .font(.headline)
            .foregroundStyle(ink.accentText)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .accessibilityLabel(BabyTimerWords.spoken(shown(context), stale: stillFeeding(context), undoOpen: undoOpen(context), at: .now))
            // Clear of the Island's rounded corner (#954).
            .padding(.leading, 6)
            .padding(.top, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          TimerText(state: context.state, ink: ink).font(.title2.weight(.semibold))
            .padding(.trailing, 6)
            .padding(.top, 4)
        }
        DynamicIslandExpandedRegion(.bottom) {
          // Overdue: Switch and Stop are gone, as on the Lock Screen, so say where to finish it.
          if stillFeeding(context) {
            Text(BabyTimerWords.staleHint)
              .font(.subheadline)
              .foregroundStyle(ink.muted)
              .lineLimit(1)
              .minimumScaleFactor(0.7)
          } else {
            VStack(spacing: 2) {
              if let note = context.state.note {
                Text(note)
                  .font(.caption)
                  .foregroundStyle(ink.muted)
                  .lineLimit(2)
                  .minimumScaleFactor(0.8)
                  .accessibilityHidden(true) // The heading already speaks the note.
              }
              TimerControls(context: context, ink: ink).careActionFeedback(ink.text)
            }
          }
        }
      } compactLeading: {
        TimerMark(state: context.state)
          .font(.headline)
          .foregroundStyle(ink.accentText)
          .accessibilityLabel(BabyTimerWords.islandHeading(context.state, stale: stillFeeding(context), undoOpen: undoOpen(context)))
      } compactTrailing: {
        TimerText(state: context.state, ink: ink)
          .font(.subheadline.weight(.semibold))
          .lineLimit(1)
          .minimumScaleFactor(0.7)
          .frame(maxWidth: 52)
      } minimal: {
        TimerMark(state: context.state)
          .font(.headline)
          .foregroundStyle(ink.accentText)
          .accessibilityLabel(BabyTimerWords.spoken(shown(context), stale: stillFeeding(context), undoOpen: undoOpen(context), at: .now))
      }
      .widgetURL(timerTodayURL)
    }
  }
}

// Keep the side while running. A frozen clock alone is easy to mistake for a running feed.
private struct TimerMark: View {
  let state: BabyTimerAttributes.ContentState

  var body: some View {
    if state.endedAt != nil {
      Image(systemName: "stop.fill")
    } else if state.isPaused {
      Image(systemName: "pause.fill")
    } else {
      Text(String(BabyTimerWords.side(state.side).prefix(1)))
    }
  }
}

/// Opens Today, where the running feed card is, including its "Still feeding?" fix.
private let timerTodayURL = URL(string: "hafababy://")

/// What the card says, with the baby's name put back after a push if this phone's setting shows it.
private func shown(_ context: ActivityViewContext<BabyTimerAttributes>) -> BabyTimerAttributes.ContentState {
  context.state.named(for: context.attributes, from: try? BabyCareStore.shared.state())
}

/// While a tap's Undo is open the system's stale date is its end, so stale with an Undo means it ran out; stale without
/// one is the running feed's "Still feeding?".
private func undoOpen(_ context: ActivityViewContext<BabyTimerAttributes>) -> Bool { context.state.undo != nil && !context.isStale }
private func stillFeeding(_ context: ActivityViewContext<BabyTimerAttributes>) -> Bool {
  context.isStale && !context.state.isPaused && context.state.undo == nil && context.state.endedAt == nil
}

/// The elapsed time, counting with no updates while running, and the feed's length once it's ended. VoiceOver reads the
/// running timer itself (a label would replace the time); the ended length is spoken as "Feed length, 14 minutes".
private struct TimerText: View {
  let state: BabyTimerAttributes.ContentState
  let ink: BabyCarePalette.Ink

  var body: some View {
    Group {
      if state.endedAt != nil {
        Text(BabyTimerWords.length(state.activeSeconds))
          .accessibilityLabel(BabyTimerWords.spokenLength(state.activeSeconds))
      } else if state.isPaused {
        Text(BabyTimerWords.frozen(state.activeSeconds))
      } else {
        Text(timerInterval: state.activeStart...Date.distantFuture, countsDown: false)
      }
    }
    .monospacedDigit()
    .multilineTextAlignment(.trailing)
    .foregroundStyle(ink.text)
  }
}

private struct BabyTimerLockScreen: View {
  let context: ActivityViewContext<BabyTimerAttributes>
  /// The Lock Screen's scheme (usually dark). The card and all its ink come from this one scheme's set, so they never
  /// disagree.
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let state = shown(context), stale = stillFeeding(context), undo = undoOpen(context), ink = BabyCarePalette.ink(scheme)
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline) {
        VStack(alignment: .leading, spacing: 2) {
          Text(BabyTimerWords.headline(state, stale: stale, undoOpen: undo))
            .font(.headline)
            .foregroundStyle(ink.text)
            .lineLimit(2)
            .minimumScaleFactor(0.7)
          if let line = stale ? BabyTimerWords.staleHint : state.note ?? (state.endedAt != nil ? BabyTimerWords.sides(state, at: state.endedAt!) : nil) {
            Text(line)
              .font(.subheadline)
              .foregroundStyle(ink.muted)
              .lineLimit(2)
              .minimumScaleFactor(0.7)
          }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(BabyTimerWords.spoken(state, stale: stale, undoOpen: undo, at: .now))
        Spacer(minLength: 8)
        TimerText(state: state, ink: ink).font(.title.weight(.semibold))
      }
      TimerControls(context: context, ink: ink).careActionFeedback(ink.text)
    }
    .padding(16)
    .activityBackgroundTint(ink.background)
    .activitySystemActionForegroundColor(ink.text)
  }
}

/// Switch and Stop: whole-tile buttons at least 44 points tall. For 10 seconds after a tap here, Undo instead, on the
/// half the tap wasn't on (`BabyTimerWords.undoOnRight`), so a sleepy double tap can't undo it. The other half is
/// words, or nothing, and takes no tap. Gone once it's ended or asks "Still feeding?", where the fix is in
/// the app.
private struct TimerControls: View {
  let context: ActivityViewContext<BabyTimerAttributes>
  let ink: BabyCarePalette.Ink

  var body: some View {
    if let undo = context.state.undo, undoOpen(context) {
      HStack(spacing: 10) {
        if BabyTimerWords.undoOnRight(undo) {
          undoWords(undo)
          undoButton(undo)
        } else {
          undoButton(undo)
          undoWords(undo)
        }
      }
    } else if context.state.endedAt == nil && !stillFeeding(context) {
      let attributes = context.attributes
      let binding = BabyCareBinding(spaceId: attributes.spaceId, childId: attributes.childId, generation: attributes.generation)
      let paused = context.state.isPaused
      HStack(spacing: 6) {
        if !paused {
          Button(intent: SwitchFeedSideIntent(recordId: attributes.recordId, from: context.state.side)) {
            TimerButtonFace(title: "Switch", strong: false, ink: ink)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(BabyTimerWords.switchTitle(context.state))
        }
        Button(intent: SetFeedPausedIntent(recordId: attributes.recordId, pause: !paused, binding: binding)) {
          TimerButtonFace(title: paused ? "Resume" : "Pause", strong: false, ink: ink)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(paused ? "Resume the feed" : "Pause the feed")
        Button(intent: StopFeedIntent(recordId: context.attributes.recordId)) {
          TimerButtonFace(title: BabyTimerWords.stop, strong: true, ink: ink)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop the feed")
      }
    }
  }
}

private extension TimerControls {
  func undoButton(_ undo: BabyTimerAttributes.ContentState.Undo) -> some View {
    Button(intent: UndoFeedTapIntent(tapId: undo.tapId)) {
      TimerButtonFace(title: "Undo", strong: true, ink: ink)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(BabyTimerWords.spokenUndo(undo))
  }

  func undoWords(_ undo: BabyTimerAttributes.ContentState.Undo) -> some View {
    Text(BabyTimerWords.undoLine(undo) ?? "")
      .font(.headline)
      .foregroundStyle(ink.text)
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .accessibilityHidden(BabyTimerWords.undoLine(undo) == nil)
  }
}

private struct TimerButtonFace: View {
  let title: String
  let strong: Bool
  let ink: BabyCarePalette.Ink

  var body: some View {
    Text(title)
      .font(.headline)
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .padding(.horizontal, 8)
      .foregroundStyle(strong ? ink.onAction : ink.text)
      .frame(maxWidth: .infinity, minHeight: 44)
      .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(strong ? ink.action : ink.tile))
      .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
  }
}
