import ActivityKit
import ExpoModulesCore
import UIKit

public final class AgentoTransferModule: Module {
  private var tasks: [Int: UIBackgroundTaskIdentifier] = [:]
  private var sequence = 0

  private func finish(_ key: Int) {
    if let task = tasks.removeValue(forKey: key) {
      UIApplication.shared.endBackgroundTask(task)
    }
  }

  public func definition() -> ModuleDefinition {
    Name("AgentoTransfer")
    AsyncFunction("displayStatus") { (running: Int, waiting: Int) async throws in
      let active = Activity<AgentStatus>.activities.filter {
        $0.activityState == .active || $0.activityState == .stale
      }
      if running + waiting == 0 {
        for activity in active { await activity.end(nil, dismissalPolicy: .immediate) }
        return
      }
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
      let state = AgentStatus.ContentState(running: running, waiting: waiting)
      let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(90))
      if let activity = active.first {
        await activity.update(content)
      } else {
        _ = try Activity.request(attributes: AgentStatus(), content: content)
      }
    }
    AsyncFunction("begin") { () -> Int in
      self.sequence += 1
      let key = self.sequence
      let task = UIApplication.shared.beginBackgroundTask(withName: "Send attachment") {
        self.finish(key)
      }
      if task != .invalid { self.tasks[key] = task }
      return key
    }.runOnQueue(.main)
    AsyncFunction("end") { (key: Int) in self.finish(key) }.runOnQueue(.main)
    OnDestroy {
      DispatchQueue.main.async {
        for key in Array(self.tasks.keys) { self.finish(key) }
      }
    }
  }
}
