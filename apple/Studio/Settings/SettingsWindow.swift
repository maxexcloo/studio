import SwiftUI

/// Opens Settings: its own window on the Mac, and a page elsewhere.
struct SettingsButton: View {
  let router: Router?

  var body: some View {
    #if os(macOS)
      SettingsLink { Label("Settings…", systemImage: "gear") }
    #else
      Button("Settings", systemImage: "gear") { router?.leave(for: .settings) }
    #endif
  }
}

#if os(macOS)
  /// The Mac's Settings window: its pages beside the one shown, and what that opens on top of it.
  struct SettingsWindow: Scene {
    let app: AppModel

    var body: some Scene {
      Settings {
        SignedIn(app: app) { _ in SettingsPanes() }.frame(minWidth: 720, idealWidth: 820, minHeight: 480, idealHeight: 620)
      }
      .windowResizability(.contentMinSize)
    }
  }

  private struct SettingsPanes: View {
    @Environment(Session.self) private var session
    @State private var router = Router(single: true)
    @State private var shown: Route? = .settingsPage(.account)

    var body: some View {
      @Bindable var router = router
      NavigationSplitView {
        List(selection: $shown) {
          NavigationLink(value: Route.settingsPage(.account)) { Label(SettingsPage.account.title, systemImage: SettingsPage.account.symbol) }
          ForEach(session.settings(keyboard: true), id: \.title) { section in
            Section(section.title) {
              ForEach(section.rows, id: \.title) { row in
                NavigationLink(value: row.route) { Label(row.title, systemImage: row.symbol) }
              }
            }
          }
          if session.administrator {
            Section("Studio") { NavigationLink(value: Route.web(.administration)) { Label("Administration", systemImage: "gearshape.2") } }
          }
        }
        .navigationSplitViewColumnWidth(min: 190, ideal: 210, max: 260)
        .safeAreaInset(edge: .bottom) {
          Text("Studio \(session.me?.version ?? "") · App \(SettingsView.version)").font(.caption).foregroundStyle(.secondary).padding(8)
        }
      } detail: {
        NavigationStack(path: $router[.gallery]) {
          if let shown { RouteView(route: shown).navigationDestination(for: Route.self) { RouteView(route: $0) } }
        }
      }
      .onChange(of: shown) { router[.gallery] = [] }
      .opensSheets(from: router)
      .studioAppearance()
    }
  }
#endif
