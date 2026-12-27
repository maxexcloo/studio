import StudioKit
import SwiftUI

/// The Mac's menus, and the shortcuts a keyboard brings to iPad.
struct StudioCommands: Commands {
  let app: AppModel
  @Environment(\.openWindow) private var openWindow
  @FocusedValue(\.item) private var item

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("Create…") { app.session?.router.sheet = .composer(.blank) }
        .keyboardShortcut("n")
        .disabled(app.session == nil)
      Button("New Window") { openWindow(id: "main") }
        .keyboardShortcut("n", modifiers: [.command, .shift])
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
        ForEach(Place.making.filter(session.has)) { place in
          Button(place.title) { session.router.place = place }
        }
        Divider()
        Button("Activity") { session.router.sheet = .activity }
          .keyboardShortcut("0")
      }
    }
    // What the item's own menu holds, with keys for the actions used most.
    CommandMenu("Item") {
      if let session = app.session, let item {
        ItemCommands(item: item, session: session)
      } else {
        Button("No Item Open") {}.disabled(true)
      }
    }
  }
}

private struct ItemCommands: View {
  let item: OpenedItem
  let session: Session

  var body: some View {
    let rows = ItemMenuRows(item: item.item, session: session, delete: item.delete)
    let groups = [rows.making, rows.rating, rows.organising, rows.sharing, rows.record, rows.deleting]
    ForEach(groups.indices, id: \.self) { index in
      Section {
        ForEach(groups[index]) { row in
          MenuRows(rows: [row]).keyboardShortcut(Self.key(row))
        }
      }
    }
  }

  private static func key(_ row: MenuRow) -> KeyboardShortcut? {
    switch row.title {
    case "Edit…": KeyboardShortcut("e")
    case "Animate…", "Extend…": KeyboardShortcut("e", modifiers: [.command, .shift])
    case "Recreate…": KeyboardShortcut("r")
    case "Run Again": KeyboardShortcut("r", modifiers: [.command, .shift])
    case "Like", "Undo Like": KeyboardShortcut("l")
    case "Dislike", "Undo Dislike": KeyboardShortcut("d")
    case "Add to Collection…": KeyboardShortcut("k")
    case "Open in New Window": KeyboardShortcut("o", modifiers: [.command, .option])
    case "Delete": KeyboardShortcut(.delete)
    default: nil
    }
  }
}

/// The item a window shows, which the Item menu acts on.
struct OpenedItem {
  let item: StoreMedia
  let delete: () -> Void
}

extension FocusedValues {
  @Entry var item: OpenedItem?
}
