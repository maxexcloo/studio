import StudioKit
import SwiftUI

/// The app signed in: its places, with Create always in reach.
struct Shell: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.scenePhase) private var phase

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
      // `-meter-comparison 3`, `-meter-trail <session>`, `-meter-deck image` or `-meter-taste YES` opens the screen to measure.
      .task {
        let defaults = UserDefaults.standard
        let comparison = defaults.integer(forKey: "meter-comparison")
        if comparison > 0 { router.open(.comparison(comparison)) }
        if let trail = defaults.string(forKey: "meter-trail") { router.open(.trail(trail)) }
        if defaults.string(forKey: "meter-deck") != nil { router.place = .dream }
        if defaults.bool(forKey: "meter-taste") { router.open(.taste) }
      }
    #endif
    .createAccessory(shown: !router.full)
    .task { if session.has(plugin: "dream") { await session.dream.count.follow() } }
    .onStudioEvents(session.account.events, signedOut: { session.ended() }) { session.receive($0) }
    .onOpenURL { session.follow($0) }
    .onChange(of: phase, initial: true) { if phase == .active { session.notifications.seen() } }
    .sheet(item: $router.sheet) { sheet in
      SheetView(sheet: sheet)
        .readableSheet()
        .environment(session)
        .environment(router)
    }
    #if os(macOS)
      .modifier(OwnWindows())
      #if MEASURE
        .onAppear { MeterTour.start(session) }
      #endif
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
      content.onAppear {
        router.elsewhere = { sheet in
          switch sheet {
          case .activity: openWindow(id: "activity")
          case .composer(let start):
            // Create alone brings back the draft as it was left.
            if start != .blank { router.composing = (UUID(), start) }
            openWindow(id: "create")
          default: return false
          }
          return true
        }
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
            .scrollContentBackground(.hidden)
            .background(Color(.systemGroupedBackground))
            .inspectorColumnWidth(min: 340, ideal: 390, max: 520)
        }
        .onChange(of: sizeClass, initial: true) {
          guard sizeClass != .compact else {
            router.elsewhere = nil
            // A window made narrow has no room beside it, so Create carries on as a sheet.
            if router.creating {
              router.creating = false
              router.sheet = .composer(.blank)
            }
            return
          }
          router.elsewhere = { sheet in
            guard case .composer(let start) = sheet else { return false }
            if start != .blank { router.composing = (UUID(), start) }
            router.creating = true
            return true
          }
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
        .task(id: session.noticed) {
          AccessibilityNotification.Announcement(notice).post()
          guard (try? await Task.sleep(for: .seconds(2.5))) != nil else { return }
          session.notice = nil
        }
      }
    }
    .padding(.top, 8)
    .animation(.snappy, value: session.notice)
    .sensoryFeedback(.success, trigger: session.noticed) { _, _ in session.notice != nil }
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
