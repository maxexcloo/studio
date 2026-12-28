import CoreSpotlight
import StudioKit
import SwiftUI
import WidgetKit

/// The app signed in: its places, with Create always in reach.
struct Shell: View {
  @Environment(Session.self) private var session
  @Environment(\.scenePhase) private var phase
  /// Each window goes its own way.
  @State private var router = Router()
  /// Where the window was, which it opens at again.
  @SceneStorage("place") private var last = Place.gallery
  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var narrow: Bool { sizeClass == .compact }
  #else
    private let narrow = false
  #endif

  private struct Fit: Equatable {
    let narrow: Bool
    let places: [Place]
  }

  /// The tabs: iPhone's bar holds five with Create, so Library gives up its own once there are five without it.
  private var places: [Place] {
    let all = session.places
    return narrow && all.count > 4 ? all.filter { $0 != .library } : all
  }

  /// The place shown. Create stands among the tabs, but opens over the place it is tapped in.
  private var tab: Binding<Place?> {
    Binding { router.place } set: { place in
      if let place { router.place = place } else { router.sheet = .composer(.blank) }
    }
  }

  var body: some View {
    TabView(selection: tab) {
      ForEach(places) { place in
        Tab(place.title, systemImage: place.symbol, value: place) {
          Group { if place == .chat { ChatPlace() } else { PlaceView(place: place) } }
            .task { router.showed(place) }
            #if os(iOS)
              .toolbarVisibility(router.coversTabs(in: place, beside: !narrow) ? .hidden : .automatic, for: .tabBar)
            #endif
        }
        .badge(place == .dream ? session.dream.waiting : 0)
      }
      if !narrow {
        ForEach(Place.making.filter(session.has)) { place in
          Tab(place.title, systemImage: place.symbol, value: place) {
            PlaceView(place: place).task { router.showed(place) }
              #if os(iOS)
                .toolbarVisibility(router.coversTabs(in: place, beside: true) ? .hidden : .automatic, for: .tabBar)
              #endif
          }
          .tabPlacement(.sidebarOnly)
        }
      }
      #if os(iOS)
        if narrow { Tab("Create", systemImage: "plus", value: Place?.none, role: .prominent) { Color.clear } }
      #endif
    }
    .tabViewStyle(.sidebarAdaptable)
    .tabViewSidebarBottomBar { AccountMenu().labelStyle(.titleAndIcon).frame(maxWidth: .infinity, alignment: .leading).padding(8) }
    .task(id: session.offline) {
      // A connection lost for a moment, as when the app returns, says nothing.
      guard session.offline, phase == .active, (try? await Task.sleep(for: .seconds(3))) != nil else { return }
      session.mention("You're Offline")
    }
    .onChange(of: session.me != nil && !session.has(router.place), initial: true) { _, gone in
      if gone { router.place = .gallery }
    }
    .onAppear {
      // A link that opened the app comes first.
      guard router.place == .gallery, router[.gallery].isEmpty, session.has(last), !narrow || places.contains(last) else { return }
      router.place = last
    }
    .onChange(of: router.place) { last = router.place }
    .onChange(of: Fit(narrow: narrow, places: places), initial: true) {
      router.folded = !places.contains(.library)
      router.sidebar = !narrow
      // A window made narrow has no sidebar, so what was open there carries on in Gallery.
      guard narrow, Place.making.contains(router.place) || (router.folded && router.place == .library) else { return }
      router[.gallery] = [router.place.root] + router[router.place]
      router.place = .gallery
    }
    #if MEASURE
      // `-meter-comparison 3`, `-meter-trail <session>`, `-meter-deck image` or `-meter-taste YES` opens the screen to measure.
      .task {
        let defaults = UserDefaults.standard
        let comparison = defaults.integer(forKey: "meter-comparison")
        if comparison > 0 { router.open(.comparison(comparison)) }
        if let trail = defaults.string(forKey: "meter-trail") { router.open(.trail(trail)) }
        // `-meter-library loras` or `-meter-library characters`.
        switch defaults.string(forKey: "meter-library") {
        case "loras": router.open(.libraryList(.loras))
        case "characters": router.open(.characters)
        default: break
        }
        if defaults.string(forKey: "meter-deck") != nil { router.place = .dream }
        if defaults.bool(forKey: "meter-taste") { router.open(.taste) }
      }
    #endif
    .createAccessory(shown: !router.full)
    .task { if session.has(plugin: "dream") { await session.dream.count.follow() } }
    .onOpenURL {
      session.front(router)
      session.follow($0)
    }
    .onChange(of: phase == .active && session.notifications.offered, initial: true) { _, looking in
      if looking { session.notifications.seen() }
    }
    #if MEASURE && os(macOS)
      .onAppear { MeterTour.start(session, router) }
    #endif
    #if os(iOS)
      .modifier(CreatePanel())
      .modifier(SwipesPlaces())
      .showsLiveWork()
    #endif
    .onChange(of: Inbox.shared.link, initial: true) { _, link in
      // Only the first window to see it opens it.
      guard let link, Inbox.shared.link == link else { return }
      Inbox.shared.link = nil
      session.front(router)
      session.follow(link)
    }
    .onContinueUserActivity(CSSearchableItemActionType) { found in
      guard let id = (found.userInfo?[CSSearchableItemActivityIdentifier] as? String).flatMap(Int.init) else { return }
      router.follow(.item(ItemRoute(id: id)))
    }
    .onChange(of: phase) { if phase == .background { WidgetCenter.shared.reloadTimelines(ofKind: "recent") } }
    .opensSheets(from: router)
    .studioAppearance()
  }
}

extension View {
  /// Opens what a window's router asks for over it, or in a window of its own, and says what was begun or went wrong.
  func opensSheets(from router: Router) -> some View { modifier(OpensSheets(router: router)) }
}

/// Lets Edit's Undo, ⌘Z and a shake take back what a notice offers to, for as long as it does.
private struct TakesBack: ViewModifier {
  @Environment(Session.self) private var session
  @Environment(\.undoManager) private var manager

  func body(content: Content) -> some View {
    content.onChange(of: session.noticed) {
      guard let manager else { return }
      manager.removeAllActions(withTarget: session)
      if session.undo != nil { manager.registerUndo(withTarget: session) { session in MainActor.assumeIsolated { session.takeBack() } } }
    }
  }
}

/// Says what went wrong in the window in front, over its sheet when one is open: said from beneath, it would close the sheet.
private struct SaysProblems: ViewModifier {
  @Environment(Session.self) private var session
  let router: Router
  let inSheet: Bool

  private var shown: Binding<Bool> {
    Binding {
      session.problem != nil && session.router === router && (router.sheet != nil) == inSheet
    } set: { if !$0 { session.problem = nil } }
  }

  func body(content: Content) -> some View {
    content.alert("Something Went Wrong", isPresented: shown, presenting: session.problem) { _ in
      Button("OK") {}
    } message: { problem in
      Text(problem)
    }
  }
}

private struct OpensSheets: ViewModifier {
  @Environment(Session.self) private var session
  @Environment(\.scenePhase) private var phase
  @Environment(\.openWindow) private var openWindow
  @Environment(\.supportsMultipleWindows) private var windows
  @Bindable var router: Router

  func body(content: Content) -> some View {
    content
    .onAppear {
      let account = session.account.session.description
      if windows { session.openWindow = { openWindow(id: "item", value: OpenedWindow(item: $0, account: account)) } }
    }
    .sheet(item: $router.sheet) { sheet in
      SheetView(sheet: sheet)
        #if os(iOS)
          .overlay(alignment: .top) { NoticeBanner() }
        #endif
        .modifier(SaysProblems(router: router, inSheet: true))
        .environment(session)
        .environment(router)
    }
    #if os(macOS)
      .modifier(OwnWindows(router: router))
    #endif
    #if os(iOS)
      // Over a sheet the same words stand on the sheet, where they can be seen.
      .overlay(alignment: .top) { if router.sheet == nil { NoticeBanner() } }
    #else
      .overlay(alignment: .top) { NoticeBanner() }
    #endif
    .modifier(SaysProblems(router: router, inSheet: false))
    .environment(router)
    .modifier(TakesBack())
    // Studio's own addresses, as a chat writes them, open here rather than in a browser.
    .environment(\.openURL, OpenURLAction { url in
      guard let route = session.route(within: url) else { return .systemAction }
      router.leave(for: route)
      return .handled
    })
    // Menus and actions open things in the window in front.
    .background { FrontWindow(router: router) { session.front(router) } }
    #if os(iOS)
      .onChange(of: phase, initial: true) { if phase == .active { session.front(router) } }
    #endif
  }
}

#if os(iOS)
  /// Says when its window is the one touched, as two can be in view side by side.
  private struct FrontWindow: UIViewRepresentable {
    let router: Router
    let came: () -> Void

    func makeUIView(context: Context) -> Watcher { Watcher() }
    func updateUIView(_ view: Watcher, context: Context) { view.came = came }

    final class Watcher: UIView {
      var came: () -> Void = {}

      override func didMoveToWindow() {
        super.didMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        guard let window else { return }
        NotificationCenter.default.addObserver(self, selector: #selector(front), name: UIWindow.didBecomeKeyNotification, object: window)
      }

      @objc private func front() { came() }
    }
  }
#endif

#if os(macOS)
  /// Says when its window comes to the front, and brings it there.
  private struct FrontWindow: NSViewRepresentable {
    let router: Router
    let came: () -> Void

    func makeNSView(context: Context) -> Watcher { Watcher() }
    func updateNSView(_ view: Watcher, context: Context) {
      view.came = came
      router.raise = { [weak view] in view?.window?.makeKeyAndOrderFront(nil) }
    }

    final class Watcher: NSView {
      var came: () -> Void = {}

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        guard let window else { return }
        came()
        NotificationCenter.default.addObserver(self, selector: #selector(front), name: NSWindow.didBecomeMainNotification, object: window)
      }

      @objc private func front() { came() }
    }
  }
#endif

#if os(macOS)
  /// Opens Create and Activity in their windows wherever iPhone and iPad would show a sheet.
  private struct OwnWindows: ViewModifier {
    @Environment(Session.self) private var session
    let router: Router
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
      content.onAppear {
        router.elsewhere = { sheet in
          switch sheet {
          case .activity: openWindow(id: "activity")
          case .composer(let start):
            // Create alone brings back the draft as it was left.
            if start != .blank { session.composing = (UUID(), start) }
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

/// What just began, for a moment, opening Activity; or what was just done, with Undo beside it.
struct NoticeBanner: View {
  @Environment(Session.self) private var session
  @Environment(\.scenePhase) private var phase
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.accessibilityVoiceOverEnabled) private var spoken
  @Environment(Router.self) private var router

  var body: some View {
    ZStack {
      if let notice = session.notice {
        Group {
          if session.undo != nil {
            HStack(spacing: 14) {
              Text(notice).lineLimit(2)
              Button("Undo") { session.takeBack() }
                .buttonStyle(.borderless)
                .fontWeight(.semibold)
                .frame(minHeight: 44)
            }
            .padding(.horizontal, 18)
            .glassEffect(.regular, in: .capsule)
          } else if !session.leads {
            Button(notice) { session.notice = nil }
              .buttonStyle(.glass)
              .controlSize(.large)
              .accessibilityHint("Dismisses")
          } else {
            Button(notice, systemImage: "sparkles") {
              session.notice = nil
              router.sheet = .activity
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            .accessibilityHint("Opens Activity")
          }
        }
        .transition(calm ? .opacity : .move(edge: .top).combined(with: .opacity))
        .task(id: session.noticed) {
          AccessibilityNotification.Announcement(session.undo == nil ? notice : "\(notice). Undo is at the top of the screen.").post()
          // Undo stays up long enough for VoiceOver to reach.
          guard (try? await Task.sleep(for: .seconds(session.undo == nil ? 2.5 : spoken ? 30 : 8))) != nil else { return }
          session.notice = nil
        }
      }
    }
    .padding(.top, 8)
    // What waits for Undo to pass is done before the app can be closed.
    .onChange(of: phase) { if phase == .background, session.undo != nil { session.notice = nil } }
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
        .showsActivity(besideSearch: place == .gallery || place == .browse)
        .navigationDestination(for: Route.self) { RouteView(route: $0) }
    }
    .environment(\.zoomSpace, space)
  }
}

extension View {
  /// Activity at the top right of a place on iPhone.
  func showsActivity(besideSearch: Bool = false) -> some View {
    #if os(iOS)
      modifier(ShowsActivity(besideSearch: besideSearch))
    #else
      self
    #endif
  }
}

#if os(iOS)
  private struct ShowsActivity: ViewModifier {
    let besideSearch: Bool
    @Environment(Router.self) private var router
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
      content.toolbar {
        if sizeClass == .compact, !router.immersed {
          // Pinned beside a search button, it shuts the field as it opens.
          ToolbarItem(placement: besideSearch ? .topBarTrailing : .topBarPinnedTrailing) { ActivityButton() }
        }
      }
    }
  }
#endif

/// Hands each route to the feature that shows it.
struct RouteView: View {
  let route: Route

  // A link can put another page of the same kind in a page's place, which takes a state of its own. A
  // new chat becomes its own address without starting again, so Chat minds that itself.
  var body: some View {
    switch route {
    case .chats, .chat, .newChat: ChatRoutes(route: route)
    default: screen.id(route)
    }
  }

  @ViewBuilder private var screen: some View {
    switch route {
    case .gallery, .review, .item: GalleryRoutes(route: route)
    case .dream, .dreamProject, .taste: DreamRoutes(route: route)
    case .dreamDiscards, .dreamProjects, .dreamSuggestions, .dreamSettings, .promptRules: DreamRoutes(route: route)
    case .chats, .chat, .newChat: ChatRoutes(route: route)
    case .browse, .civitai, .reddit, .find: BrowseRoutes(route: route)
    case .library, .libraryList, .libraryItem: LibraryRoutes(route: route)
    case .shares, .itemLinks: SharesRoutes(route: route)
    case .iterate, .trail: IterateRoutes(route: route)
    case .comparisons, .comparison: CompareRoutes(route: route)
    case .storyboards, .storyboard: StoryboardRoutes(route: route)
    case .characters, .character: CharacterRoutes(route: route)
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
    case .change(let ids, let mode): ChangeView(ids: ids, mode: mode)
    case .collections(let ids): CollectionPicker(ids: ids)
    case .projects(let ids): ProjectPicker(ids: ids)
    case .join(let ids): JoinClips(ids: ids)
    case .moodboard(let ids): Moodboard(ids: ids)
    case .notes(let id): NotesEditor(id: id)
    case .runNotes(let id): NotesEditor(id: id, run: true)
    case .report(let id): ReportView(id: id)
    case .upscales(let id): UpscaleCompare(id: id)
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
        .overlay(alignment: .bottomTrailing) {
          if shown, sizeClass != .compact { CreateButton().padding(24) }
        }
    }
  }
#endif

extension View {
  /// A solid ground for a sheet whose words can't be read over the pictures behind it.
  func readableSheet() -> some View {
    #if os(iOS)
      presentationBackground(Color(.systemGroupedBackground))
    #else
      self
    #endif
  }

  /// Choices about the screen behind them: a popover under the toolbar on the Mac and iPad, and a sheet on iPhone.
  /// It hangs from the screen's corner, as the button that opens it can be in the menu of what didn't fit.
  func choices<Choices: View>(isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> Choices) -> some View {
    #if os(iOS)
      popover(isPresented: isPresented, attachmentAnchor: .point(.topTrailing)) {
        content().frame(idealWidth: 400, idealHeight: 560)
      }
    #else
      popover(isPresented: isPresented, attachmentAnchor: .point(.topTrailing), arrowEdge: .bottom, content: content)
    #endif
  }

  /// Create, over the corner on iPad; it is among iPhone's tabs and in the Mac's toolbar.
  fileprivate func createAccessory(shown: Bool) -> some View {
    #if os(iOS)
      modifier(CreateAccessory(shown: shown))
    #else
      self
    #endif
  }
}
