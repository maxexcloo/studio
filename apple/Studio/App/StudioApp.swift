import SwiftUI

@main
struct StudioApp: App {
  @State private var app = AppModel()

  #if MEASURE
    init() {
      Meter.mark("app made")
      Meter.watchFrames()
    }
  #endif

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(app)
        .task { await app.start() }
    }
    #if os(macOS)
      .defaultSize(width: 1280, height: 860)
    #endif
    .commands { StudioCommands(app: app) }
  }
}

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
