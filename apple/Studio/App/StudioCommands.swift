import StudioKit
import SwiftUI

/// The Mac's menus, and the shortcuts a keyboard brings to iPad.
struct StudioCommands: Commands {
  let app: AppModel
  @Environment(\.openWindow) private var openWindow
  @FocusedValue(\.item) private var item
  @FocusedValue(\.gallery) private var gallery
  @FocusedValue(\.search) private var search
  private var sizing = GridSizing()

  init(app: AppModel) { self.app = app }

  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("Create…") { app.session?.router.sheet = .composer(.blank) }
        .keyboardShortcut("n")
        .disabled(app.session == nil)
      Button("New Window") { openWindow(id: "main") }
        .keyboardShortcut("n", modifiers: [.command, .shift])
      if let session = app.session {
        if session.has(plugin: "chat") {
          Button("New Chat") { session.router.follow(.newChat(ChatStart())) }
            .keyboardShortcut("o", modifiers: [.command, .shift])
        }
        Button("New Session") { session.router.follow(.trail(Trail.fresh())) }
        if session.offers(.comparisons) {
          Button("New Comparison…") { session.router.sheet = .comparison(.draft(Draft())) }
        }
        Divider()
        Menu("Import") { ImportChoices() }.environment(session).environment(session.router)
      }
    }
    CommandGroup(replacing: .appSettings) {
      Button("Settings…") { app.session?.router.follow(.settings) }
        .keyboardShortcut(",")
        .disabled(app.session == nil)
    }
    CommandGroup(after: .textEditing) {
      Button("Search") { search?.go() }.keyboardShortcut("f").disabled(search == nil)
      Button("Select Items") { gallery?.select() }.disabled(gallery == nil)
    }
    CommandGroup(before: .toolbar) {
      Button("Larger Tiles") { sizing.step(-1, compact: false) }.keyboardShortcut("+").disabled(gallery == nil || sizing.arrangement == .feed)
      Button("Smaller Tiles") { sizing.step(1, compact: false) }.keyboardShortcut("-").disabled(gallery == nil || sizing.arrangement == .feed)
      if let gallery, let session = app.session { GalleryCommands(opened: gallery).environment(session) }
      Button("Sort & Filter…") { gallery?.filter() }.keyboardShortcut("f", modifiers: [.command, .option]).disabled(gallery == nil)
      Button("Go to Date…") { gallery?.date() }.disabled(gallery?.query.byDay != true)
      Button("Refresh") { gallery?.refresh() }.disabled(gallery == nil)
      Divider()
      Button("Thumbnails") { item?.thumbnails?() }.disabled(item?.thumbnails == nil)
      Button("Details") { item?.details?() }.keyboardShortcut("i").disabled(item?.details == nil)
      Divider()
    }
    CommandMenu("Go") {
      if let session = app.session {
        #if os(macOS)
          // iPad's navigation bar brings its own.
          Button("Back") { session.router.back() }
            .keyboardShortcut("[")
            .disabled(!session.router.deep)
          Divider()
        #endif
        ForEach(Array(session.places.enumerated()), id: \.element) { index, place in
          Button(place.title) { session.router.go(place) }
            .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")))
        }
        Divider()
        ForEach(Place.making.filter(session.has)) { place in
          Button(place.title) { session.router.go(place) }
        }
        Divider()
        Button("Activity") { session.router.sheet = .activity }
          .keyboardShortcut("0")
      }
    }
    CommandGroup(replacing: .help) {
      Button("Keyboard Shortcuts") { app.session?.router.follow(.settingsPage(.shortcuts)) }
        .keyboardShortcut("?")
        .disabled(app.session == nil)
    }
    // What the item's own menu holds, with keys for the actions used most.
    CommandMenu("Item") {
      if let session = app.session, let item {
        ItemCommands(opened: item, session: session)
      } else {
        Button("No Item Chosen") {}.disabled(true)
      }
    }
  }
}

/// How the gallery in front is sorted and laid out, and what its tiles show.
private struct GalleryCommands: View {
  @Bindable var opened: OpenedGallery
  private var sizing = GridSizing()

  init(opened: OpenedGallery) { self.opened = opened }

  var body: some View {
    let query = Binding { opened.query } set: { opened.change($0) }
    Picker("Sort By", selection: query.sorting) {
      ForEach(GalleryQuery.Sort.allCases.filter { $0 != .best || opened.best || opened.query.sort == .best }) { Text($0.title) }
    }
    .disabled(!opened.query.similar.isEmpty)
    Picker("Layout", selection: sizing.$arrangement) { ForEach(TileArrangement.allCases) { Text($0.title) } }
    Menu("Show") { GridShows(query: query) }
  }
}

private struct ItemCommands: View {
  let opened: OpenedItem
  let session: Session

  var body: some View {
    if opened.item == nil { Button("No Item Chosen") {}.disabled(true) }
    let groups = opened.item.map { rows($0).map { $0.map(live) } } ?? []
    ForEach(groups.indices, id: \.self) { index in
      Section {
        ForEach(groups[index]) { row in
          MenuRows(rows: [row]).keyboardShortcut(row.action?.key)
        }
      }
    }
  }

  private func rows(_ item: StoreMedia) -> [[MenuRow]] {
    ItemMenuRows(item: item, session: session, delete: opened.delete).whole.map(\.rows)
  }

  /// A key pressed before the menu follows a turned page acts on the page in view, never the last one.
  private func live(_ row: MenuRow) -> MenuRow {
    guard case .run(let run) = row.does else { return row }
    let made = opened.item?.id
    return MenuRow(title: row.title, symbol: row.symbol, checked: row.checked, destructive: row.destructive, stays: row.stays, action: row.action, does: .run {
      guard let now = opened.current else { return }
      if now.id == made { return run() }
      if case .run(let run)? = rows(now).joined().first(where: { $0.action != nil ? $0.action == row.action : $0.title == row.title })?.does { run() }
    })
  }
}

/// The item a window shows, or the one marked in the Mac's gallery, which the Item menu acts on. It is one object for as long as the window shows items,
/// as the system makes its menus again for a new one: they follow once the pages stop turning.
@Observable
final class OpenedItem {
  /// What the menu reads.
  private(set) var item: StoreMedia?
  /// What it acts on.
  @ObservationIgnored private(set) var current: StoreMedia?
  /// Only the viewer has these.
  @ObservationIgnored var thumbnails: (() -> Void)?
  @ObservationIgnored var details: (() -> Void)?
  @ObservationIgnored var delete: () -> Void = {}
  @ObservationIgnored private var settling: Task<Void, Never>?

  func show(_ next: StoreMedia?) {
    current = next
    settling?.cancel()
    guard let item, let next, next.id != item.id else { return item = next }
    settling = Task {
      guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
      self.item = current
    }
  }
}

/// The gallery a window shows, which the Edit and View menus act on; one object, for the same reason.
@Observable
final class OpenedGallery {
  var query = GalleryQuery()
  var best = false
  @ObservationIgnored var change: (GalleryQuery) -> Void = { _ in }
  @ObservationIgnored var filter: () -> Void = {}
  @ObservationIgnored var date: () -> Void = {}
  @ObservationIgnored var select: () -> Void = {}
  @ObservationIgnored var refresh: () -> Void = {}
}

/// The search a window shows, which the Edit menu goes to; one object, for the same reason.
final class OpenedSearch {
  var go: () -> Void = {}
}

extension View {
  /// Lets the Edit menu's Search, and its key, go to the search field of the screen.
  func findable() -> some View { modifier(Findable()) }

  /// The same for a screen that follows its search field's focus itself.
  func findable(_ searching: FocusState<Bool>.Binding) -> some View { modifier(OffersSearch(searching: searching)) }
}

private struct Findable: ViewModifier {
  @FocusState private var searching: Bool

  func body(content: Content) -> some View { content.searchFocused($searching).findable($searching) }
}

private struct OffersSearch: ViewModifier {
  let searching: FocusState<Bool>.Binding
  @State private var opened = OpenedSearch()

  func body(content: Content) -> some View {
    content
      .focusedSceneValue(\.search, opened)
      .onAppear { opened.go = { searching.wrappedValue = true } }
  }
}

extension FocusedValues {
  @Entry var search: OpenedSearch?
  @Entry var gallery: OpenedGallery?
  @Entry var item: OpenedItem?
}
