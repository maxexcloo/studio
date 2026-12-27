import SwiftUI

/// The Mac's menus, and the shortcuts a keyboard brings to iPad.
struct StudioCommands: Commands {
  let app: AppModel

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("Create…") { app.session?.router.sheet = .composer(.blank) }
        .keyboardShortcut("n")
        .disabled(app.session == nil)
    }
    CommandGroup(replacing: .appSettings) {
      Button("Settings…") { app.session?.router.follow(.settings) }
        .keyboardShortcut(",")
        .disabled(app.session == nil)
    }
    CommandMenu("Go") {
      if let session = app.session {
        ForEach(Array(session.places.enumerated()), id: \.element) { index, place in
          Button(place.title) { session.router.place = place }
            .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")))
        }
        Divider()
        Button("Activity") { session.router.sheet = .activity }
          .keyboardShortcut("0")
      }
    }
  }
}
