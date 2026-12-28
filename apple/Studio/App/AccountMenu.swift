import SwiftUI

/// The account's own menu: who is signed in, how Studio looks, its settings, and Administration.
struct AccountMenu: View {
  @Environment(AppModel.self) private var app
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @AppStorage("singleUser") private var singleUser = false

  var body: some View {
    Menu("Account", systemImage: session.offline ? "icloud.slash" : "person.crop.circle") {
      Section(who) {
        if session.offline { Text("Offline. Showing what this device last saw.") }
        ColourSchemePicker().pickerStyle(.menu)
      }
      Section {
        // Where Dream runs, its own screens lead there.
        if session.offers(.taste), !session.has(.dream) {
          Button("Taste", systemImage: "heart.text.square") { router.leave(for: .taste) }
        }
        if router.folded { Button("Library", systemImage: Place.library.symbol) { router.leave(for: .library) } }
        Button("Settings", systemImage: "gear") { router.leave(for: .settings) }
        if session.administrator {
          Button("Administration", systemImage: "wrench.and.screwdriver") { router.leave(for: .web(.administration)) }
        }
      }
      Section {
        // An account of a Studio without sign-in has nothing to sign out of but this address.
        Button(singleUser ? "Disconnect" : "Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { app.signOut() }
      }
    }
  }

  private var who: String {
    let role = session.administrator ? "Administrator" : session.me?.groupName ?? ""
    return [session.me?.name ?? "", role, session.account.session.server.name].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}
