import StudioKit
import SwiftUI

/// Iterate: every session, beside the open one where there is room and before it where there isn't.
struct IterateView: View {
  @Environment(Session.self) private var session
  @Environment(\.horizontalSizeClass) private var sizeClass

  /// The session the route names, or none for the list.
  @State private var trail: String?
  private let named: Bool

  init(open id: String? = nil) {
    _trail = State(initialValue: id)
    named = id != nil
  }

  private var wide: Bool { sizeClass != .compact }

  var body: some View {
    Group {
      if wide {
        HStack(spacing: 0) {
          TrailList(open: $trail, beside: true).frame(width: 300)
          Divider().ignoresSafeArea()
          if let trail { TrailView(id: trail, open: $trail).id(trail) } else { Color.clear }
        }
      } else if named, let trail {
        TrailView(id: trail, open: $trail).id(trail)
      } else {
        TrailList(open: $trail, beside: false)
      }
    }
    .task {
      await session.iterate.load()
      // Beside the list there is always a session open: the newest, or a new one.
      if trail == nil, wide { trail = session.iterate.trails.first?.id ?? Trail.fresh() }
    }
    .onChange(of: wide) { if wide, trail == nil { trail = session.iterate.trails.first?.id ?? Trail.fresh() } }
  }
}
