import SwiftUI
import WidgetKit

/// The feed timer Live Activity (M4). Its own file, so the care widgets (M3) and the sleep timer (M5) each add one line.
struct BabyTimerWidgets: WidgetBundle {
  var body: some Widget {
    BabyTimerActivity()
  }
}
