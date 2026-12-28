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
      Section {
        ForEach(rows, id: \.title) { row in
          NavigationLink(value: row.route) { Label(row.title, systemImage: row.symbol) }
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
        LabeledContent("App", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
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

  private var rows: [(title: String, symbol: String, route: Route)] {
    var rows = SettingsPage.allCases.filter { $0 != .account && $0 != .stats && ($0 != .shortcuts || keyboard) }
      .map { (title: $0.title, symbol: $0.symbol, route: Route.settingsPage($0)) }
    rows.append(("Characters", "person.crop.rectangle.stack", .characters))
    rows.append(("Share Links", "link", .shares))
    if session.notifications.offered { rows.append(("Notifications", "bell.badge", .notifications)) }
    rows.append(("Dream", "moon.stars", .dreamSettings))
    rows.append(("Prompt Rules", "checklist", .promptRules))
    rows.append(("Taste", "heart.text.square", .taste))
    // Where Dream runs, its own screens lead there.
    if session.has(plugin: "taste"), !session.has(plugin: "dream") {
      rows.append(("Suggestions", "lightbulb", .dreamSuggestions(project: nil)))
    }
    rows.sort { $0.title < $1.title }
    rows.append((SettingsPage.stats.title, SettingsPage.stats.symbol, .settingsPage(.stats)))
    return rows.filter { session.offers($0.route) }
  }
}
