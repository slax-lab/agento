import ActivityKit

// Compiled into both targets. Only counts travel through ActivityKit.
struct AgentStatus: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var running: Int
    var waiting: Int
  }
}
