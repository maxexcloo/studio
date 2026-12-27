import StudioKit
import SwiftUI

/// The Mac's menus, and the shortcuts a keyboard brings to iPad.
struct StudioCommands: Commands {
  let app: AppModel
  @Environment(\.openWindow) private var openWindow
  @FocusedValue(\.item) private var item
  @FocusedValue(\.gallery) private var gallery
  @AppStorage("grid.columns") private var columns = 0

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
    CommandGroup(after: .textEditing) {
      Button("Search Gallery") { gallery?.search() }.keyboardShortcut("f").disabled(gallery == nil)
      Button("Select Items") { gallery?.select() }.disabled(gallery == nil)
    }
    CommandGroup(before: .toolbar) {
      Button("Larger Tiles") { step(-1) }.keyboardShortcut("+").disabled(gallery == nil)
      Button("Smaller Tiles") { step(1) }.keyboardShortcut("-").disabled(gallery == nil)
      Button("Filters…") { gallery?.filter() }.keyboardShortcut("f", modifiers: [.command, .option]).disabled(gallery == nil)
      Button("Go to Date…") { gallery?.date?() }.disabled(gallery?.date == nil)
      Button("Refresh") { gallery?.refresh() }.disabled(gallery == nil)
      Divider()
      Button("Details") { item?.details() }.keyboardShortcut("i").disabled(item == nil)
      Divider()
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

extension StudioCommands {
  fileprivate func step(_ by: Int) { columns = GridOptions.clamp((columns == 0 ? 6 : columns) + by) }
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
  let details: () -> Void
  let delete: () -> Void
}

/// The gallery a window shows, which the Edit and View menus act on.
struct OpenedGallery {
  let search: () -> Void
  let filter: () -> Void
  let date: (() -> Void)?
  let select: () -> Void
  let refresh: () -> Void
}

extension FocusedValues {
  @Entry var gallery: OpenedGallery?
  @Entry var item: OpenedItem?
}
