import SwiftUI

/// The menu bar's own commands, on a Mac and for an iPad's keyboard.
struct StudioCommands: Commands {
  let page: StudioPage?

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("Create", systemImage: "plus") { page?.open("/create") }.keyboardShortcut("n").disabled(off)
    }
    CommandGroup(replacing: .appSettings) {
      Button("Settings…", systemImage: "gear") { page?.open("/settings") }.keyboardShortcut(",").disabled(off)
    }
    CommandGroup(before: .sidebar) {
      Button("Reload", systemImage: "arrow.clockwise") { page?.reload() }.keyboardShortcut("r").disabled(page == nil)
      Divider()
    }
    CommandMenu("Go") {
      ForEach(Array((page?.state.places ?? []).enumerated()), id: \.element) { index, place in
        Button(Host.Place.label(place), systemImage: Host.Place.symbol(place)) { page?.go(to: place) }
          .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")))
          .disabled(off)
      }
      Divider()
      Button("Back", systemImage: "chevron.backward") { page?.back() }
        .keyboardShortcut("[")
        .disabled(off || page?.state.stack.isEmpty != false)
    }
  }

  private var off: Bool { page?.phase != .shown }
}
