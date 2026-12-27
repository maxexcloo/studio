import StudioKit
import SwiftUI

/// The app signed in: its places, with Create always in reach.
struct Shell: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.scenePhase) private var phase

  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
  #endif

  /// The Mac's Create and Activity have windows and iPad's Create a panel, so they never show as sheets.
  private var sheet: Binding<Sheet?> {
    #if os(macOS)
      Binding { router.sheet?.hasWindow == true ? nil : router.sheet } set: { router.sheet = $0 }
    #else
      Binding { if sizeClass != .compact, case .composer = router.sheet { nil } else { router.sheet } } set: { router.sheet = $0 }
    #endif
  }

  var body: some View {
    @Bindable var router = router
    TabView(selection: $router.place) {
      ForEach(session.places) { place in
        Tab(place.title, systemImage: place.symbol, value: place) {
          if place == .chat { ChatPlace() } else { PlaceView(place: place) }
        }
        .badge(place == .dream ? session.dream.waiting : 0)
      }
    }
    .tabViewStyle(.sidebarAdaptable)
    #if MEASURE
      // `-meter-comparison 3` or `-meter-trail <session>` opens the screen to measure.
      .task {
        let defaults = UserDefaults.standard
        let comparison = defaults.integer(forKey: "meter-comparison")
        if comparison > 0 { router.open(.comparison(comparison)) }
        if let trail = defaults.string(forKey: "meter-trail") { router.open(.trail(trail)) }
      }
    #endif
    .createAccessory(shown: !router.full)
    .task { if session.has(plugin: "dream") { await session.dream.count.follow() } }
    .onStudioEvents(session.account.events, signedOut: { session.ended() }) { session.receive($0) }
    .onOpenURL { session.follow($0) }
    .onChange(of: phase, initial: true) { if phase == .active { session.notifications.seen() } }
    .sheet(item: sheet) { sheet in
      SheetView(sheet: sheet)
        .readableSheet()
        .environment(session)
        .environment(router)
    }
    #if os(macOS)
      .modifier(OwnWindows())
    #else
      .modifier(CreatePanel())
    #endif
    .overlay(alignment: .top) { NoticeBanner() }
    .alert("Something Went Wrong", isPresented: session.problemShown, presenting: session.problem) { _ in
      Button("OK") {}
    } message: { problem in
      Text(problem)
    }
    .studioAppearance()
  }
}

#if os(macOS)
  /// Opens Create and Activity in their windows wherever iPhone and iPad would show a sheet.
  private struct OwnWindows: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
      content.onChange(of: router.sheet, initial: true) {
        switch router.sheet {
        case .activity: openWindow(id: "activity")
        case .composer(let start):
          // Create alone brings back the draft as it was left.
          if start != .blank { router.composing = (UUID(), start) }
          openWindow(id: "create")
        default: return
        }
        router.sheet = nil
      }
    }
  }
#endif

#if os(iOS)
  /// Stands Create beside the gallery where there is room, so results arrive in view of it.
  private struct CreatePanel: ViewModifier {
    @Environment(Session.self) private var session
    @Environment(Router.self) private var router
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
      @Bindable var router = router
      content
        .inspector(isPresented: $router.creating) {
          ComposerView(start: router.composing.start) { router.creating = false }
            .id(router.composing.id)
            .inspectorColumnWidth(min: 340, ideal: 390, max: 520)
        }
        .onChange(of: router.sheet) {
          guard sizeClass != .compact, case .composer(let start) = router.sheet else { return }
          if start != .blank { router.composing = (UUID(), start) }
          router.sheet = nil
          router.creating = true
        }
        .onChange(of: sizeClass) {
          // A window made narrow has no room beside it, so Create carries on as a sheet.
          guard sizeClass == .compact, router.creating else { return }
          router.creating = false
          router.sheet = .composer(.blank)
        }
    }
  }
#endif

/// What just began, for a moment, opening Activity.
struct NoticeBanner: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  var body: some View {
    ZStack {
      if let notice = session.notice {
        Button(notice, systemImage: "sparkles") {
          session.notice = nil
          router.sheet = .activity
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .accessibilityHint("Opens Activity")
        .transition(.move(edge: .top).combined(with: .opacity))
        .task(id: notice) {
          AccessibilityNotification.Announcement(notice).post()
          guard (try? await Task.sleep(for: .seconds(2.5))) != nil else { return }
          session.notice = nil
        }
      }
    }
    .padding(.top, 8)
    .animation(.snappy, value: session.notice)
    .sensoryFeedback(.success, trigger: session.notice) { $1 != nil }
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
    case .notifications: NotificationSettings()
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
    case .projects(let ids): ProjectPicker(ids: ids)
    case .notes(let id): NotesEditor(id: id)
    case .report(let id): ReportView(id: id)
    case .comparison(let start): CompareSetup(start: start)
    case .character(let start): CharacterWizard(start: start)
    case .strengths(let id): StrengthTest(id: id)
    }
  }
}

#if os(iOS)
  private struct CreateAccessory: ViewModifier {
    @Environment(\.horizontalSizeClass) private var sizeClass
    let shown: Bool

    func body(content: Content) -> some View {
      content
        .tabViewBottomAccessory(isEnabled: shown && sizeClass == .compact) { CreateBar() }
        .overlay(alignment: .bottomTrailing) {
          if shown, sizeClass != .compact { CreateButton().padding(24) }
        }
    }
  }
#endif

extension View {
  /// A solid ground for a sheet of forms or text, which pictures behind glass would colour.
  func readableSheet() -> some View {
    #if os(iOS)
      presentationBackground(Color(.systemGroupedBackground))
    #else
      self
    #endif
  }

  /// Create, above iPhone's tab bar, over the corner on iPad and in the toolbar on the Mac.
  fileprivate func createAccessory(shown: Bool) -> some View {
    #if os(iOS)
      modifier(CreateAccessory(shown: shown))
    #else
      self
    #endif
  }
}
