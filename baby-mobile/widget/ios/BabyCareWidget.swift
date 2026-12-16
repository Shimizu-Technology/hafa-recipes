import SwiftUI
import WidgetKit

// WidgetKit can mark the controls pending before the intent even starts in a cold app.
// Keep the original footprint and leave the clock and child label alone. Only the
// generic acknowledgement can shed the invalidated styling, never private content.
private struct CareActionFeedback: ViewModifier {
  @Environment(\.redactionReasons) private var reasons
  let ink: Color

  func body(content: Content) -> some View {
    let pending = reasons.contains(.invalidated)
    content
      .opacity(pending ? 0 : 1)
      .disabled(pending)
      .accessibilityHidden(pending)
      .overlay {
        if pending {
          Label("Updating…", systemImage: "hourglass")
            .font(.headline)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .foregroundStyle(ink)
            .environment(\.redactionReasons, reasons.subtracting(.invalidated))
        }
      }
  }
}

extension View {
  func careActionFeedback(_ ink: Color) -> some View {
    modifier(CareActionFeedback(ink: ink)).invalidatableContent()
  }
}

/// "Last feed and diapers": home small and medium, and the three Lock Screen sizes (design ticket M3).
struct BabyCareWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: BabyCareTimeline.widgetKind, provider: BabyCareProvider()) { entry in
      BabyCareEntryView(entry: entry)
    }
    .configurationDisplayName("Last feed and diapers")
    .description("Time since the last feed, the side to offer next and today's diapers.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline, .accessoryCircular])
  }
}

struct BabyCareEntry: TimelineEntry {
  let date: Date
  let content: BabyCareContent
}

struct BabyCareProvider: TimelineProvider {
  /// The gallery's example. It's made up, and never the family's own.
  static func sample(at date: Date) -> BabyCareEntry {
    BabyCareEntry(date: date, content: .glance(BabyCareGlance(
      date: date, lastFeedAt: date.addingTimeInterval(-(2 * 3600 + 10 * 60)), feedingSide: nil, feeding: false, nextSide: "left",
      wet: 6, dirty: 3, asOf: date, staleSince: nil, note: nil, childLabel: "")))
  }

  func placeholder(in context: Context) -> BabyCareEntry { Self.sample(at: .now) }

  func getSnapshot(in context: Context, completion: @escaping (BabyCareEntry) -> Void) {
    if context.isPreview { return completion(Self.sample(at: .now)) }
    let now = Date()
    let input = try? BabyCareStore.shared.timelineInput()
    completion(BabyCareEntry(date: now, content: BabyCareTimeline.content(at: now, state: input?.state, pending: input?.pending ?? [])))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<BabyCareEntry>) -> Void) {
    Task {
      let store = BabyCareStore.shared
      let input = try? store.timelineInput(), queued = input?.pending ?? []
      // Draw local taps without waiting for a send. A later change requests a second timeline.
      if BabyCareTimeline.needsFetch(input?.state, pending: queued, now: .now()) {
        _ = await BabyCareTimeline.settle(within: BabyCareTimeline.redrawWait(pending: queued), {
          await BabyCareSyncClient.shared.refresh()
        }, later: {
          WidgetCenter.shared.reloadTimelines(ofKind: BabyCareTimeline.widgetKind)
        })
      }
      let latest = try? store.timelineInput(), clock = BabyCareInstant.now(), now = clock.date
      let state = latest?.state, pending = latest?.pending ?? []
      let entries = BabyCareTimeline.entryDates(from: now, state: state, pending: pending).map {
        BabyCareEntry(date: $0, content: BabyCareTimeline.content(at: $0, state: state, pending: pending))
      }
      completion(Timeline(entries: entries, policy: .after(BabyCareTimeline.reloadDate(from: clock, state: state, pending: pending))))
    }
  }
}

/// Tapping anywhere but a button opens Today, where the feed and diaper buttons are.
private let todayURL = URL(string: "hafababy://")!

struct BabyCareEntryView: View {
  let entry: BabyCareEntry
  @Environment(\.widgetFamily) private var family

  var body: some View {
    Group {
      switch entry.content {
      case .openApp: OpenAppView(family: family)
      case .glance(let glance):
        switch family {
        case .systemMedium: MediumView(glance: glance)
        case .accessoryRectangular: RectangularView(glance: glance)
        case .accessoryInline: InlineView(glance: glance)
        case .accessoryCircular: CircularView(glance: glance)
        default: SmallView(glance: glance)
        }
      case .expecting(let expecting):
        BabyExpectingView(expecting: expecting, family: family)
      case .addDates(let message):
        AddDatesView(message: message, family: family)
      }
    }
    .widgetURL(todayURL)
    .containerBackground(for: .widget) { BabyCarePalette.background }
  }
}

private struct OpenAppView: View {
  let family: WidgetFamily

  var body: some View {
    switch family {
    case .accessoryInline:
      Text(BabyCareWords.openApp)
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        Text("Open")
          .font(.headline)
          .minimumScaleFactor(0.6)
          .widgetAccentable()
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(BabyCareWords.openApp)
    case .accessoryRectangular:
      Text(BabyCareWords.openApp)
        .font(.headline)
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetAccentable()
    default:
      Text(BabyCareWords.openApp)
        .font(.title3.weight(.semibold))
        .foregroundStyle(BabyCarePalette.text)
        .multilineTextAlignment(.center)
        .minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

/// The feed line, the side, and the counts, stacked. Shared by the small and medium widgets.
private struct GlanceText: View {
  let glance: BabyCareGlance
  let showCounts: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if !glance.childLabel.isEmpty {
        Text(glance.childLabel)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(BabyCarePalette.muted)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
      }
      Text(BabyCareWords.feed(glance))
        .font(.title3.weight(.bold))
        .foregroundStyle(BabyCarePalette.text)
        .lineLimit(2)
        .minimumScaleFactor(0.6)
        .widgetAccentable()
        .accessibilityLabel(BabyCareWords.spokenFeed(glance))
      if let next = BabyCareWords.next(glance) {
        Text(next)
          .font(.headline)
          .foregroundStyle(BabyCarePalette.accentText)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
          .accessibilityLabel(BabyCareWords.spokenNext(glance) ?? next)
          // A running feed's side is already in the feed line VoiceOver reads.
          .accessibilityHidden(glance.feeding)
      }
      if showCounts {
        Text(BabyCareWords.counts(glance))
          .font(.subheadline.weight(.medium))
          .foregroundStyle(BabyCarePalette.text)
          .lineLimit(2)
          .minimumScaleFactor(0.7)
          .accessibilityLabel(BabyCareWords.spokenCounts(glance))
      }
      Spacer(minLength: 0)
      StatusText(glance: glance)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// "Wet logged" and a big Undo, in place of the diaper and feed buttons for about ten seconds after a tap: a wrong tap
/// at 3 a.m. should be one tap to fix, and the button area has room for "Wet and dirty logged" on an SE. Undo goes in
/// the half the tap wasn't on (#953): under the words after Wet or Dirty (top row), over them after Both (bottom left),
/// so a sleepy double tap never lands on it.
private struct UndoPanel: View {
  let log: BabyCareRecentLog

  var body: some View {
    VStack(spacing: 8) {
      if BabyCareWords.undoOnTop(log) {
        undo
        words
      } else {
        words
        undo
      }
    }
  }

  private var words: some View {
    Text(BabyCareWords.logged(log))
      .font(.headline)
      .foregroundStyle(BabyCarePalette.text)
      .multilineTextAlignment(.center)
      .lineLimit(2)
      .minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private var undo: some View {
    Button(intent: UndoDiaperIntent(recordId: log.recordId)) {
      ButtonFace(title: "Undo", strong: true)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(BabyCareWords.spokenUndo(log))
  }
}

/// A big Undo over "Feed stopped", after a feed Start, Switch or Stop from here (M4). Undo is in the top half: Start
/// and Stop are bottom right, so the finger that tapped them never lands on Undo. The tap waits on this phone meanwhile,
/// so Undo takes it back before anyone else sees it.
private struct FeedUndoPanel: View {
  let undo: BabyCareFeedUndo

  var body: some View {
    VStack(spacing: 8) {
      Button(intent: UndoFeedTapIntent(tapId: undo.tapId)) {
        ButtonFace(title: "Undo", strong: true)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(BabyCareWords.spokenUndo(undo))
      Text(BabyCareWords.fed(undo))
        .font(.headline)
        .foregroundStyle(BabyCarePalette.text)
        .multilineTextAlignment(.center)
        .lineLimit(2)
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

/// Before birth (#938): the week and day and the days to go, a contraction session if one is going, and on the medium
/// widget the two things she reaches for now: the contraction timer and the kick counter. No care, no care buttons.
private struct BabyExpectingView: View {
  let expecting: BabyCareExpecting
  let family: WidgetFamily

  var body: some View {
    switch family {
    case .accessoryInline:
      Text(expectingInline).accessibilityLabel(BabyCareWords.spokenExpecting(expecting))
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 0) {
          Text("\(expecting.week)w").font(.title2.weight(.bold)).minimumScaleFactor(0.5).widgetAccentable()
          Text("\(expecting.day)d").font(.caption2)
        }
        .lineLimit(1)
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(BabyCareWords.spokenExpecting(expecting))
    case .accessoryRectangular:
      VStack(alignment: .leading, spacing: 1) {
        Text(BabyCareWords.expectingLine(expecting)).font(.headline).widgetAccentable()
        if let line = BabyCareWords.contractions(expecting) ?? status { Text(line).font(.caption) }
      }
      .lineLimit(1)
      .minimumScaleFactor(0.7)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(BabyCareWords.spokenExpecting(expecting))
    case .systemMedium:
      HStack(spacing: 12) {
        text
        VStack(spacing: 8) {
          Link(destination: URL(string: "hafababy://contractions")!) { ButtonFace(title: "Contraction timer", strong: true) }
            .accessibilityLabel("Open the contraction timer")
          Link(destination: URL(string: "hafababy://kicks")!) { ButtonFace(title: "Kick counter", strong: false) }
            .accessibilityLabel("Open the kick counter")
        }
        .frame(maxWidth: 150)
      }
      .dynamicTypeSize(...homeTypeLimit)
    default:
      text.dynamicTypeSize(...homeTypeLimit)
    }
  }

  private var status: String? {
    let lines = [BabyCareWords.note(expecting.note), BabyCareWords.asOf(expecting.staleSince, at: expecting.date)].compactMap { $0 }
    return lines.isEmpty ? nil : lines.joined(separator: " · ")
  }

  private var expectingInline: String {
    BabyCareWords.asOf(expecting.staleSince, at: expecting.date).map { "\(BabyCareWords.expectingLine(expecting)) · \($0)" }
      ?? BabyCareWords.expectingLine(expecting)
  }

  private var text: some View {
    VStack(alignment: .leading, spacing: 4) {
      if !expecting.childLabel.isEmpty {
        Text(expecting.childLabel)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(BabyCarePalette.muted)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
      }
      Text(BabyCareWords.weekDay(expecting))
        .font(.title3.weight(.bold))
        .foregroundStyle(BabyCarePalette.text)
        .lineLimit(2)
        .minimumScaleFactor(0.6)
        .widgetAccentable()
      Text(BabyCareWords.daysToGo(expecting))
        .font(.headline)
        .foregroundStyle(BabyCarePalette.accentText)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
      if let line = BabyCareWords.contractions(expecting) {
        Text(line)
          .font(.subheadline.weight(.medium))
          .foregroundStyle(BabyCarePalette.text)
          .lineLimit(2)
          .minimumScaleFactor(0.7)
      }
      Spacer(minLength: 0)
      if let status {
        Text(status).font(.caption.weight(.medium)).foregroundStyle(BabyCarePalette.muted).lineLimit(2).minimumScaleFactor(0.7)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(BabyCareWords.spokenExpecting(expecting))
  }
}

/// No due date or birth date the widget can use: one plain line, and a tap opens the app.
private struct AddDatesView: View {
  let message: String
  let family: WidgetFamily

  var body: some View {
    switch family {
    case .accessoryInline: Text(message)
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        Text("Open").font(.headline).minimumScaleFactor(0.6).widgetAccentable()
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(message)
    case .accessoryRectangular:
      Text(message).font(.headline).lineLimit(2).minimumScaleFactor(0.7).frame(maxWidth: .infinity, alignment: .leading)
    default:
      Text(message)
        .font(.headline)
        .foregroundStyle(BabyCarePalette.text)
        .multilineTextAlignment(.center)
        .minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .dynamicTypeSize(...homeTypeLimit)
    }
  }
}

/// "Waiting to sync", "Open Håfa Baby to reconnect" and "as of 3:12 PM", only when they apply.
private struct StatusText: View {
  let glance: BabyCareGlance

  var body: some View {
    if let status = BabyCareWords.status(glance) {
      Text(status)
        .font(.caption.weight(.medium))
        .foregroundStyle(BabyCarePalette.muted)
        .lineLimit(2)
        .minimumScaleFactor(0.7)
    }
  }
}

private struct SmallView: View {
  let glance: BabyCareGlance
  var body: some View { GlanceText(glance: glance, showCounts: false).dynamicTypeSize(...homeTypeLimit) }
}

private struct MediumView: View {
  let glance: BabyCareGlance

  var body: some View {
    HStack(spacing: 12) {
      GlanceText(glance: glance, showCounts: true)
      Group {
        // Just logged from here: "Wet logged" and Undo, for about ten seconds.
        if let undo = glance.undo {
          UndoPanel(log: undo)
        } else if let undo = glance.feedUndo {
          FeedUndoPanel(undo: undo)
        } else if let record = glance.feedingRecordId, let binding = glance.binding {
          VStack(spacing: 6) {
            HStack(spacing: 5) {
              DiaperButton(type: .wet, title: "Wet", spoken: "Log a wet diaper")
              DiaperButton(type: .dirty, title: "Dirty", spoken: "Log a dirty diaper")
              DiaperButton(type: .both, title: "Both", spoken: "Log a wet and dirty diaper")
            }
            HStack(spacing: 6) {
              Button(intent: SetFeedPausedIntent(recordId: record, pause: !glance.paused, binding: binding)) {
                ButtonFace(title: glance.paused ? "Resume" : "Pause", strong: false)
              }
              .buttonStyle(.plain)
              .accessibilityLabel(glance.paused ? "Resume the feed" : "Pause the feed")
              FeedButton(glance: glance)
            }
          }
        } else {
          Grid(horizontalSpacing: 8, verticalSpacing: 8) {
            GridRow {
              DiaperButton(type: .wet, title: "Wet", spoken: "Log a wet diaper")
              DiaperButton(type: .dirty, title: "Dirty", spoken: "Log a dirty diaper")
            }
            GridRow {
              DiaperButton(type: .both, title: "Both", spoken: "Log a wet and dirty diaper")
              FeedButton(glance: glance)
            }
          }
        }
      }
      .frame(maxWidth: 168)
      .careActionFeedback(BabyCarePalette.text)
    }
    .dynamicTypeSize(...homeTypeLimit)
  }
}

/// Home tiles are a fixed size: past AX1 even a 0.6 scale cuts "Start feed" and the counts line. Up to it, every word
/// fits by scaling. The Lock Screen families keep the system's sizes.
private let homeTypeLimit = DynamicTypeSize.accessibility1

/// One big, plain button: the whole tile is the target, at least 44 points tall.
private struct ButtonFace: View {
  let title: String
  let strong: Bool
  @Environment(\.widgetRenderingMode) private var renderingMode

  var body: some View {
    let fullColor = renderingMode == .fullColor
    Text(title)
      .font(.headline)
      .multilineTextAlignment(.center)
      .lineLimit(2)
      .minimumScaleFactor(0.6)
      .foregroundStyle(fullColor ? (strong ? BabyCarePalette.onAction : BabyCarePalette.text) : Color.primary)
      // A little room at the sides, so a large Dynamic Type size shrinks the word instead of touching the edge.
      .padding(.horizontal, 4)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .frame(minHeight: 44)
      .background(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          // Tinted and clear modes flatten colour, so the tiles become a soft white plate the system tints.
          .fill(fullColor ? (strong ? BabyCarePalette.action : BabyCarePalette.tile) : Color.primary.opacity(0.16))
      )
      .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
  }
}

private struct DiaperButton: View {
  let type: BabyDiaperType
  let title: String
  let spoken: String

  var body: some View {
    Button(intent: LogDiaperIntent(type: type)) {
      ButtonFace(title: title, strong: false)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(spoken)
  }
}

/// Start feed (breast, the side to offer next) through the store, with the app closed (M4). While a feed runs, Stop.
private struct FeedButton: View {
  let glance: BabyCareGlance

  var body: some View {
    if glance.feeding, let record = glance.feedingRecordId {
      Button(intent: StopFeedIntent(recordId: record)) {
        ButtonFace(title: "Stop feed", strong: true)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Stop the feed")
    } else {
      Button(intent: StartFeedIntent(binding: glance.binding)) {
        ButtonFace(title: "Start feed", strong: true)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(BabyCareWords.side(glance.nextSide).map { "Start a feed, \($0.lowercased()) side" } ?? "Start a feed")
    }
  }
}

private struct RectangularView: View {
  let glance: BabyCareGlance

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(BabyCareWords.feed(glance))
        .font(.headline)
        .widgetAccentable()
        .accessibilityLabel(BabyCareWords.spokenFeed(glance))
      if let next = BabyCareWords.next(glance) {
        Text(next)
          .accessibilityLabel(BabyCareWords.spokenNext(glance) ?? next)
          .accessibilityHidden(glance.feeding)
      }
      // "Waiting to sync · as of 3:12 PM": both, never one hiding the other.
      if let status = BabyCareWords.status(glance) {
        Text(status).font(.caption)
      }
    }
    .lineLimit(1)
    .minimumScaleFactor(0.7)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct InlineView: View {
  let glance: BabyCareGlance

  var body: some View {
    let line = BabyCareWords.inline(glance)
    Text(line.text).accessibilityLabel(line.spoken)
  }
}

private struct CircularView: View {
  let glance: BabyCareGlance

  var body: some View {
    let face = BabyCareWords.circular(glance)
    ZStack {
      AccessoryWidgetBackground()
      VStack(spacing: 0) {
        Text(face.big)
          .font(.title2.weight(.bold))
          .minimumScaleFactor(0.5)
          .widgetAccentable()
        Text(face.small)
          .font(.caption2)
      }
      .lineLimit(1)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(glance.staleSince == nil ? face.spoken : "\(face.spoken), \(BabyCareWords.asOf(glance) ?? "")")
  }
}
