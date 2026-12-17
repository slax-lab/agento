import SwiftUI
import WidgetKit

@main
struct AgentActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: AgentStatus.self) { context in
      HStack(spacing: 12) {
        Image(systemName: context.state.waiting > 0 ? "bubble.left.and.exclamationmark.bubble.right" : "bolt.circle")
          .font(.title)
        VStack(alignment: .leading, spacing: 4) {
          Text("Agent Connect").font(.headline)
          if context.isStale {
            Text("打开 App 更新任务状态")
          } else {
            Text("\(context.state.running) 进行中 · \(context.state.waiting) 待处理")
          }
        }
        Spacer()
      }.padding()
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Text("Agent Connect") }
        DynamicIslandExpandedRegion(.bottom) {
          if context.isStale {
            Text("打开 App 更新任务状态")
          } else {
            Text("\(context.state.running) 进行中 · \(context.state.waiting) 待处理")
          }
        }
      } compactLeading: {
        Image(systemName: context.state.waiting > 0 ? "questionmark.circle" : "bolt.circle")
      } compactTrailing: {
        Text(context.isStale ? "–" : String(context.state.running + context.state.waiting))
      } minimal: {
        Text(context.isStale ? "–" : String(context.state.running + context.state.waiting))
      }
    }
  }
}
