import SwiftUI

@main
struct StudioApp: App {
  #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  #else
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  #endif
  @State private var app = AppModel()

  init() {
    Meter.mark("app made")
    Meter.start()
  }

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(app)
        .task {
          await app.start()
          delegate.app = app
        }
    }
    #if os(macOS)
      .defaultSize(width: 1280, height: 860)
    #endif
    .commands { StudioCommands(app: app) }
    #if os(macOS)
      .commands { DreamCommands(app: app) }
    #endif

    #if os(macOS)
      // The Mac keeps Create and Activity beside the gallery rather than over it.
      Window("Create", id: "create") {
        SignedIn(app: app) { session in
          ComposerView(start: session.router.composing.start).id(session.router.composing.id)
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

#if os(macOS)
  /// A window of its own for the signed-in account.
  private struct SignedIn<Content: View>: View {
    let app: AppModel
    @ViewBuilder let content: (Session) -> Content

    var body: some View {
      if let session = app.session {
        content(session)
          .environment(session)
          .environment(session.router)
          .id(ObjectIdentifier(session))
      } else {
        ContentUnavailableView("Not Signed In", systemImage: "person.crop.circle")
      }
    }
  }
#endif

private struct RootView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    switch app.phase {
    case .starting:
      Color.clear
    case .signedOut(let notice):
      SignInView(notice: notice)
    case .signedIn(let session):
      Shell()
        .environment(session)
        .environment(session.router)
        .id(ObjectIdentifier(session))
    }
  }
}
