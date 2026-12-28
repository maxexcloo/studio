import SwiftUI

@main
struct StudioWebApp: App {
  @Environment(\.scenePhase) private var phase
  @State private var app = AppModel()

  var body: some Scene {
    main
      .commands { StudioCommands(page: app.page) }
    .onChange(of: phase) {
      guard phase == .background else { return }
      app.page?.keep()
      app.page?.renew()
    }
  }

  #if os(macOS)
    /// One window, as there is one page.
    private var main: some Scene { Window("Studio Web", id: "studio") { root }.defaultSize(width: 1280, height: 860) }
  #else
    private var main: some Scene { WindowGroup { root } }
  #endif

  private var root: some View {
    RootView()
      .environment(app)
      .task { await app.start() }
      .onOpenURL { app.open($0) }
  }
}

private struct RootView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    switch app.phase {
    case .starting: Color(app.look.background)
    case .signedOut(let notice): SignInView(notice: notice)
    case .signedIn(let page):
      Shell(page: page)
        .ignoresSafeArea()
        .id(ObjectIdentifier(page))
        .tint(Color(app.look.accent))
        .preferredColorScheme(app.look.scheme)
    }
  }
}
