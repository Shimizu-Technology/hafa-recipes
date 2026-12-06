import SwiftUI
import WidgetKit

@main
struct HafaBabyCareBundle: WidgetBundle {
  var body: some Widget {
    BabyCareWidgets().body
    BabyTimerWidgets().body
  }
}
