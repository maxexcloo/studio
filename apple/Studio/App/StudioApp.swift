import CoreSpotlight
import SwiftUI

@main
struct StudioApp: App {
  #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  #else
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  #endif
  @Environment(\.scenePhase) private var phase
  @State private var app = AppModel()

  init() {
    Meter.mark("app made")
    Meter.start()
  }

  var body: some Scene {
    WindowGroup(id: "main") {
      RootView()
        #if os(macOS)
          .frame(minWidth: 760, minHeight: 480)
        #endif
        .environment(app)
        .task {
          delegate.app = app
          await app.start()
        }
        #if os(macOS)
          // As a browser's tab does, hidden or covered windows leave Studio to send notifications.
          .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeOcclusionStateNotification)) { _ in
            app.paused = !NSApp.occlusionState.contains(.visible)
          }
        #endif
    }
    #if os(macOS)
      .defaultSize(width: 1280, height: 860)
    #endif
    #if os(iOS)
      .onChange(of: phase, initial: true) { app.paused = phase == .background }
    #endif
    .commands {
      StudioCommands(app: app)
      ActionCommands()
      DreamCommands(app: app)
    }
    #if os(macOS)
      .commands {
        SidebarCommands()
        ToolbarCommands()
      }
    #endif

    // One item in a window of its own.
    WindowGroup("Item", id: "item", for: OpenedWindow.self) { $opened in
      SignedIn(app: app) { session in
        if let opened, opened.account == session.account.session.description {
          ItemWindow(route: ItemRoute(id: opened.item))
            #if os(macOS)
              .frame(minWidth: 480, minHeight: 360)
            #endif
        } else {
          ContentUnavailableView("Opened From Another Account", systemImage: "person.crop.circle")
        }
      }
    }
    #if os(macOS)
      .defaultSize(width: 900, height: 760)
      .defaultLaunchBehavior(.suppressed)
      .commandsRemoved()
    #endif

    #if os(macOS)
      SettingsWindow(app: app)

      // The Mac keeps Create and Activity beside the gallery rather than over it.
      Window("Create", id: "create") {
        SignedIn(app: app) { session in
          ComposerView(start: session.composing.start).id(session.composing.id)
        }
      }
      .defaultSize(width: 520, height: 760)
      .defaultLaunchBehavior(.suppressed)
      .commandsRemoved()

      Window("Activity", id: "activity") {
        SignedIn(app: app) { _ in ActivityView() }
      }
      .defaultSize(width: 440, height: 640)
      .defaultLaunchBehavior(.suppressed)
      .commandsRemoved()
    #endif
  }
}

/// What an item's window shows, and whose it is: the same number is another item on another Studio.
struct OpenedWindow: Codable, Hashable {
  let item: Int
  let account: String
}

/// A window of its own for the signed-in account.
struct SignedIn<Content: View>: View {
  let app: AppModel
  @ViewBuilder let content: (Session) -> Content

  var body: some View {
    Group {
      if let session = app.session {
        content(session)
          .environment(session)
          .environment(session.router)
          .id(ObjectIdentifier(session))
      } else {
        ContentUnavailableView("Not Signed In", systemImage: "person.crop.circle")
      }
    }
    .task { await app.start() }
    .locks()
  }
}

/// An item with its own place to go from, so what it opens stays in its window.
private struct ItemWindow: View {
  @Environment(Session.self) private var session
  let route: ItemRoute
  @State private var router = Router(single: true)

  var body: some View {
    @Bindable var router = router
    NavigationStack(path: $router[.gallery]) {
      RouteView(route: .item(route)).navigationDestination(for: Route.self) { RouteView(route: $0) }
    }
    .opensSheets(from: router)
    .studioAppearance()
  }
}

private struct RootView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    phase.locks()
  }

  @ViewBuilder private var phase: some View {
    switch app.phase {
    case .starting:
      Color.clear.holdsLinks()
    case .signedOut(let notice):
      SignInView(notice: notice).holdsLinks()
    case .signedIn(let session):
      Shell()
        .environment(session)
        .id(ObjectIdentifier(session))
    }
  }
}

extension View {
  /// Keeps what a widget or the system's search asked to open until the account shows.
  fileprivate func holdsLinks() -> some View {
    onOpenURL { Inbox.shared.link = $0 }
      .onContinueUserActivity(CSSearchableItemActionType) { found in
        guard let id = found.userInfo?[CSSearchableItemActivityIdentifier] as? String else { return }
        Inbox.shared.link = URL(string: "studio://images/\(id)")
      }
  }
}
