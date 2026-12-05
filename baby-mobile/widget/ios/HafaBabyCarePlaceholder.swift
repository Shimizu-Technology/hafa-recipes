import SwiftUI
import WidgetKit

// Stands in until the care widgets and the timer Live Activity land. It reads nothing and only opens the app.
struct HafaBabyCarePlaceholder: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: BabyCareShared.placeholderKind, provider: PlaceholderProvider()) { _ in
      PlaceholderView()
    }
    .configurationDisplayName("Håfa Baby")
    .description("Opens Håfa Baby.")
    .supportedFamilies([.systemSmall])
  }
}

private struct PlaceholderEntry: TimelineEntry {
  let date: Date
}

private struct PlaceholderProvider: TimelineProvider {
  func placeholder(in context: Context) -> PlaceholderEntry { PlaceholderEntry(date: .now) }
  func getSnapshot(in context: Context, completion: @escaping (PlaceholderEntry) -> Void) {
    completion(PlaceholderEntry(date: .now))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<PlaceholderEntry>) -> Void) {
    completion(Timeline(entries: [PlaceholderEntry(date: .now)], policy: .never))
  }
}

private struct PlaceholderView: View {
  var body: some View {
    Text("Open Håfa Baby")
      .font(.headline)
      .multilineTextAlignment(.center)
      .containerBackground(.fill.tertiary, for: .widget)
  }
}
