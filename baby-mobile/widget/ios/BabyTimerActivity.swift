import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The feed timer on the Lock Screen and in the Dynamic Island (design ticket M4): the side and a live elapsed time,
/// Switch and Stop that work with the app closed, and "Still feeding?" past the app's threshold. No name unless the
/// phone's setting is on. Sand & Cocoa from BabyCarePalette, nothing else.
struct BabyTimerActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BabyTimerAttributes.self) { context in
      BabyTimerLockScreen(context: context)
        .activityBackgroundTint(BabyCarePalette.background)
        .activitySystemActionForegroundColor(BabyCarePalette.text)
        .widgetURL(timerTodayURL)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Text(context.state.endedAt == nil ? "\(BabyTimerWords.side(context.state.side)) side" : "Feed ended")
            .font(.headline)
            .foregroundStyle(BabyCarePalette.accentText)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .accessibilityLabel(BabyTimerWords.spoken(context.state, stale: context.isStale, at: .now))
        }
        DynamicIslandExpandedRegion(.trailing) {
          TimerText(state: context.state).font(.title2.weight(.semibold))
        }
        DynamicIslandExpandedRegion(.bottom) {
          TimerControls(context: context)
        }
      } compactLeading: {
        Text(String(BabyTimerWords.side(context.state.side).prefix(1)))
          .font(.headline)
          .foregroundStyle(BabyCarePalette.accentText)
          .accessibilityLabel("\(BabyTimerWords.side(context.state.side)) side")
      } compactTrailing: {
        TimerText(state: context.state).font(.subheadline.weight(.semibold)).frame(maxWidth: 52)
      } minimal: {
        Text(String(BabyTimerWords.side(context.state.side).prefix(1)))
          .font(.headline)
          .foregroundStyle(BabyCarePalette.accentText)
          .accessibilityLabel(BabyTimerWords.spoken(context.state, stale: context.isStale, at: .now))
      }
      .widgetURL(timerTodayURL)
    }
  }
}

/// Opens Today, where the running feed card is, including its "Still feeding?" fix.
private let timerTodayURL = URL(string: "hafababy://")

/// The elapsed time, counting with no updates while running, and the feed's length once it's ended.
private struct TimerText: View {
  let state: BabyTimerAttributes.ContentState

  var body: some View {
    Group {
      if let ended = state.endedAt {
        Text(BabyTimerWords.length(ended.timeIntervalSince(state.startedAt)))
      } else {
        Text(timerInterval: state.startedAt...Date.distantFuture, countsDown: false)
      }
    }
    .monospacedDigit()
    .multilineTextAlignment(.trailing)
    .foregroundStyle(BabyCarePalette.text)
    .accessibilityLabel(state.endedAt == nil ? "Elapsed time" : "Feed length")
  }
}

private struct BabyTimerLockScreen: View {
  let context: ActivityViewContext<BabyTimerAttributes>

  var body: some View {
    let state = context.state, stale = context.isStale && state.endedAt == nil
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .firstTextBaseline) {
        VStack(alignment: .leading, spacing: 2) {
          Text(BabyTimerWords.headline(state, stale: stale))
            .font(.headline)
            .foregroundStyle(BabyCarePalette.text)
            .lineLimit(2)
            .minimumScaleFactor(0.7)
          if let line = stale ? BabyTimerWords.staleHint : state.note ?? (state.endedAt != nil ? BabyTimerWords.sides(state, at: state.endedAt!) : nil) {
            Text(line)
              .font(.subheadline)
              .foregroundStyle(BabyCarePalette.muted)
              .lineLimit(2)
              .minimumScaleFactor(0.7)
          }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(BabyTimerWords.spoken(state, stale: stale, at: .now))
        Spacer(minLength: 8)
        TimerText(state: state).font(.title.weight(.semibold))
      }
      TimerControls(context: context)
    }
    .padding(16)
  }
}

/// Switch and Stop: whole-tile buttons at least 44 points tall. Gone once it's ended or gone stale, where the fix is in
/// the app.
private struct TimerControls: View {
  let context: ActivityViewContext<BabyTimerAttributes>

  var body: some View {
    if context.state.endedAt == nil && !context.isStale {
      HStack(spacing: 10) {
        Button(intent: SwitchFeedSideIntent(recordId: context.attributes.recordId)) {
          TimerButtonFace(title: BabyTimerWords.switchTitle(context.state), strong: false)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(BabyTimerWords.switchTitle(context.state))
        Button(intent: StopFeedIntent(recordId: context.attributes.recordId)) {
          TimerButtonFace(title: BabyTimerWords.stop, strong: true)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop the feed")
      }
    }
  }
}

private struct TimerButtonFace: View {
  let title: String
  let strong: Bool

  var body: some View {
    Text(title)
      .font(.headline)
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .padding(.horizontal, 8)
      .foregroundStyle(strong ? BabyCarePalette.onAction : BabyCarePalette.text)
      .frame(maxWidth: .infinity, minHeight: 44)
      .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(strong ? BabyCarePalette.action : BabyCarePalette.tile))
      .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
  }
}
