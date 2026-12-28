import SwiftUI

/// Iterate opened over another place, or on iPhone: its sessions, then the one tapped on top.
struct IterateRoutes: View {
  @Environment(Session.self) private var session
  let route: Route

  var body: some View {
    Group {
      if case .trail(let id) = route { TrailView(id: id).id(id) } else { TrailList() }
    }
    .task { await session.iterate.load() }
  }
}
