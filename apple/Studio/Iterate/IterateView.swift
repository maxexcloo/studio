import SwiftUI

/// Iterate's place where there is room: every session in a column beside the open one.
struct IteratePlace: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  /// The session beside the list: the one last opened, the newest, or a new one.
  @State private var trail: String?
  #if os(macOS)
    @State private var sidebar = 0.0
  #endif

  var body: some View {
    NavigationSplitView {
      TrailList(open: $trail).navigationSplitViewColumnWidth(min: 280, ideal: 340, max: 420)
    } detail: {
      NavigationStack(path: path) {
        Group { if let trail { TrailView(id: trail, open: $trail).id(trail) } else { Color.clear } }
          .aboveFoot()
          .navigationDestination(for: Route.self) { RouteView(route: $0).aboveFoot() }
      }
      #if os(macOS)
        // macOS keeps this clear of the app's own sidebar a second time.
        .padding(.leading, -sidebar)
      #endif
    }
    .navigationSplitViewStyle(.balanced)
    #if os(macOS)
      .onGeometryChange(for: Double.self) { $0.frame(in: .global).minX } action: { sidebar = $0 }
    #endif
    .task {
      await session.iterate.load()
      if trail == nil { trail = session.iterate.trails.first?.id ?? Trail.fresh() }
    }
    .onChange(of: router[.iterate].first, initial: true) { adopt() }
    // Its own field stands where Create floats.
    .onAppear { router.immersed = true }
    .onDisappear { router.immersed = false }
  }

  /// What is open over the session, without one a link has just asked for, which goes beside the list.
  private var path: Binding<[Route]> {
    Binding {
      let path = router[.iterate]
      if case .trail? = path.first { return Array(path.dropFirst()) }
      return path
    } set: { router[.iterate] = $0 }
  }

  private func adopt() {
    guard case .trail(let id)? = router[.iterate].first else { return }
    trail = id
    router[.iterate].removeFirst()
  }
}
