import StudioKit
import SwiftUI

/// The app signed in: its places, with Create always in reach.
struct Shell: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  var body: some View {
    @Bindable var router = router
    TabView(selection: $router.place) {
      ForEach(session.places) { place in
        Tab(place.title, systemImage: place.symbol, value: place) {
          PlaceView(place: place)
        }
      }
    }
    .tabViewStyle(.sidebarAdaptable)
    .createAccessory(shown: !router.full)
    .onStudioEvents(session.account.events, signedOut: { session.ended() }) { session.receive($0) }
    .sheet(item: $router.sheet) { sheet in
      SheetView(sheet: sheet)
        .environment(session)
        .environment(router)
    }
    .alert("Something Went Wrong", isPresented: session.problemShown, presenting: session.problem) { _ in
      Button("OK") {}
    } message: { problem in
      Text(problem)
    }
    .studioAppearance()
  }
}

private struct PlaceView: View {
  @Environment(Router.self) private var router
  let place: Place
  @Namespace private var space

  var body: some View {
    @Bindable var router = router
    NavigationStack(path: $router[place]) {
      RouteView(route: place.root)
        .navigationDestination(for: Route.self) { RouteView(route: $0) }
    }
    .environment(\.zoomSpace, space)
  }
}

/// Hands each route to the feature that shows it.
struct RouteView: View {
  let route: Route

  var body: some View {
    switch route {
    case .gallery, .item: GalleryRoutes(route: route)
    case .dream, .dreamProject, .taste: DreamRoutes(route: route)
    case .dreamDiscards, .dreamProjects, .dreamSuggestions, .dreamSettings, .promptRules: DreamRoutes(route: route)
    case .chats, .chat, .newChat: ChatRoutes(route: route)
    case .browse, .civitai, .reddit: BrowseRoutes(route: route)
    case .library, .libraryList, .libraryItem: LibraryRoutes(route: route)
    case .shares, .itemLinks: SharesRoutes(route: route)
    case .iterate, .trail: IterateRoutes(route: route)
    case .comparisons, .comparison: CompareRoutes(route: route)
    case .storyboards, .storyboard: StoryboardRoutes(route: route)
    case .characters: CharacterRoutes(route: route)
    case .settings, .settingsPage: SettingsRoutes(route: route)
    case .web(let page): StudioWebView(page: page)
    }
  }
}

private struct SheetView: View {
  let sheet: Sheet

  var body: some View {
    switch sheet {
    case .composer(let start): ComposerView(start: start)
    case .activity: ActivityView()
    case .collections(let ids): CollectionPicker(ids: ids)
    case .notes(let id): NotesEditor(id: id)
    case .report(let id): ReportView(id: id)
    case .character(let start): CharacterWizard(start: start)
    case .strengths(let id): StrengthTest(id: id)
    }
  }
}

extension View {
  /// Create, above iPhone's tab bar and in the toolbar elsewhere.
  fileprivate func createAccessory(shown: Bool) -> some View {
    #if os(iOS)
      tabViewBottomAccessory(isEnabled: shown) { CreateBar() }
        .tabBarMinimizeBehavior(.onScrollDown)
    #else
      self
    #endif
  }
}
