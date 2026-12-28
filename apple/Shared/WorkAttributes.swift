#if os(iOS)
  import ActivityKit
  import Foundation

  /// The work a Live Activity follows, on the Lock Screen and in the Dynamic Island.
  nonisolated struct WorkAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
      var title: String
      var phase: String
      var progress: Int
      /// How many runs wait behind it.
      var waiting: Int
      /// When it should end at its present pace, so the bar moves while the app is away.
      var began: Date?
      var ends: Date?
      var finished = false
      /// What it made, once it has.
      var item: Int?
    }
  }
#endif
