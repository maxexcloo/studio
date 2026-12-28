import SwiftUI

@main
struct StudioWebApp: App {
  @Environment(\.scenePhase) private var phase
  @State private var app = AppModel()

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(app)
        .task { await app.start() }
        .onOpenURL { app.open($0) }
    }
    .onChange(of: phase) { if phase == .background { app.page?.keep() } }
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
