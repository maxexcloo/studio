import StudioKit
import SwiftUI

/// An account's own settings; Studio's are in Administration, on its web pages.
struct SettingsView: View {
  @Environment(AppModel.self) private var app
  @Environment(Session.self) private var session
  @AppStorage("singleUser") private var singleUser = false
  @State private var keyboard = Keyboard.attached

  var body: some View {
    Form {
      Section {
        NavigationLink(value: Route.settingsPage(.account)) {
          HStack(spacing: 14) {
            Image(systemName: "person.crop.circle.fill")
              .font(.largeTitle)
              .foregroundStyle(.secondary)
            VStack(alignment: .leading) {
              Text(session.me?.name ?? "Account").font(.headline)
              Text(session.account.session.server.name).font(.subheadline).foregroundStyle(.secondary)
            }
          }
          .padding(.vertical, 4)
          .accessibilityElement(children: .combine)
        }
      }
      ForEach(session.settings(keyboard: keyboard), id: \.title) { section in
        Section(section.title) {
          ForEach(section.rows, id: \.title) { row in
            NavigationLink(value: row.route) { Label(row.title, systemImage: row.symbol) }
          }
        }
      }
      if session.administrator {
        Section {
          NavigationLink(value: Route.web(.administration)) { Label("Administration", systemImage: "gearshape.2") }
          if session.me?.setup == true {
            NavigationLink(value: Route.web(.setup)) { Label("Set Up Studio", systemImage: "wand.and.stars") }
          }
        } footer: {
          Text("Studio's own settings, plugins, models and accounts, for everyone on it.")
        }
      }
      Section {
        LabeledContent("Studio", value: session.me?.version ?? "")
        LabeledContent("App", value: Self.version)
      }
      Section {
        // An account of a Studio without sign-in has nothing to sign out of but this address.
        Button(singleUser ? "Disconnect" : "Sign Out", role: .destructive) { app.signOut() }
      }
    }
    .formStyle(.grouped)
    .navigationTitle("Settings")
    .onReceive(Keyboard.changes) { _ in keyboard = Keyboard.attached }
    .task {
      if let deployment = try? await session.send(API.getSettingsDeployment()) { singleUser = deployment.singleUser }
    }
  }

  static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
}

extension Session {
  typealias SettingsRow = (title: String, symbol: String, route: Route)

  /// The pages of Settings this Studio has, by section.
  func settings(keyboard: Bool) -> [(title: String, rows: [SettingsRow])] {
    func page(_ page: SettingsPage) -> SettingsRow { (page.title, page.symbol, .settingsPage(page)) }
    var app = [page(.appearance)]
    if notifications.offered { app.append(("Notifications", "bell.badge", .notifications)) }
    app.append(page(.device))
    if keyboard { app.append(page(.shortcuts)) }
    let all: [(title: String, rows: [SettingsRow])] = [
      ("Creating", [page(.prompts), page(.models), page(.chat), ("Dream", "moon.stars", .dreamSettings), ("Taste", "heart.text.square", .taste)]),
      ("App", app),
      ("Your Library", [("Characters", "person.crop.rectangle.stack", .characters), ("Share Links", "link", .shares), page(.stats)]),
      ("Connections", [page(.connections), page(.mcp)]),
    ]
    return all.map { ($0.title, $0.rows.filter { offers($0.route) }) }.filter { !$0.rows.isEmpty }
  }
}
