import SwiftUI

extension FocusedValues {
  @Entry var dreamDeck: DeckActions?
}

/// What the deck can be told to do from the Mac's menu bar, kept by one reference so dealing a card leaves the menu be.
final class DeckActions {
  var act: (DeckKeys.Key) -> Void = { _ in }
}

/// The Mac's Dream menu, naming the deck's keys. It answers while the deck has the keyboard, so typing stays typing.
struct DreamCommands: Commands {
  let app: AppModel
  @FocusedValue(\.dreamDeck) private var deck

  var body: some Commands {
    CommandMenu("Dream") {
      if app.session?.has(plugin: "dream") == true {
        Group {
          item("Accept", .accept, "a")
          item("Like", .like, "f")
          item("Dislike", .dislike, "d")
          item("Undo", .undo, "z")
          Divider()
          item("Upscale", .upscale, "u")
          item("Full Screen", .full, "c")
          item("Details", .details, .upArrow)
        }
        .disabled(deck == nil)
      }
    }
  }

  private func item(_ title: String, _ key: DeckKeys.Key, _ press: KeyEquivalent) -> some View {
    Button(title) { deck?.act(key) }.keyboardShortcut(press, modifiers: [])
  }
}
