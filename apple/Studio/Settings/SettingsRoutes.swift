import SwiftUI

struct SettingsRoutes: View {
  @Environment(AppModel.self) private var app
  @Environment(Session.self) private var session
  let route: Route

  var body: some View {
    Form {
      Section("Account") {
        LabeledContent("Name", value: session.me?.name ?? "")
        LabeledContent("Server", value: session.account.session.server.name)
        LabeledContent("Studio", value: session.me?.version ?? "")
      }
      Section {
        if session.administrator {
          NavigationLink("Administration", value: Route.web(.administration))
        }
        Button("Sign Out", role: .destructive) { app.signOut() }
      }
    }
    .formStyle(.grouped)
    .navigationTitle("Settings")
  }
}
