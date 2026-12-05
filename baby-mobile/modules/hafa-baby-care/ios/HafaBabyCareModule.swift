import ActivityKit
import ExpoModulesCore
import WidgetKit

public final class HafaBabyCareModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HafaBabyCare")
    Function("areActivitiesEnabled") { () -> Bool in ActivityAuthorizationInfo().areActivitiesEnabled }
    Function("reloadWidgets") { WidgetCenter.shared.reloadAllTimelines() }
  }
}
