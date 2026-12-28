import SwiftUI

/// One row of a menu, written once and shown by SwiftUI's menus and by the native grids'.
struct MenuRow: Identifiable {
  enum Does {
    case run(() -> Void)
    case share(MediaFile)
    case open([MenuGroup])
    case nothing
  }

  let title: String
  var symbol = ""
  /// Ticked or not, for a row that is a choice.
  var checked: Bool?
  var destructive = false
  /// Leaves the menu open, for a choice made before running something.
  var stays = false
  /// What it does, for its key in the menu bar.
  var action: StudioAction?
  let does: Does

  var id: String { title + symbol }

  static func button(_ title: String, _ symbol: String = "", destructive: Bool = false, _ run: @escaping () -> Void) -> Self {
    Self(title: title, symbol: symbol, destructive: destructive, does: .run(run))
  }

  static func choice(_ title: String, on: Bool, stays: Bool = false, _ run: @escaping () -> Void) -> Self {
    Self(title: title, checked: on, stays: stays, does: .run(run))
  }
}

struct MenuGroup: Identifiable {
  var title = ""
  let rows: [MenuRow]
  /// Shows its rows beside each other as symbols, where the system's menus can.
  var symbols = false

  var id: String { title + (rows.first?.id ?? "") }
}

/// Menu groups in a SwiftUI menu.
struct MenuGroups: View {
  let groups: [MenuGroup]

  var body: some View {
    ForEach(groups) { group in
      if group.symbols {
        ControlGroup { MenuRows(rows: group.rows) }.controlGroupStyle(.compactMenu)
      } else {
        Section(group.title) { MenuRows(rows: group.rows) }
      }
    }
  }
}

struct MenuRows: View {
  let rows: [MenuRow]

  var body: some View {
    ForEach(rows) { row in
      switch row.does {
      case .run(let run):
        if let checked = row.checked {
          Toggle(row.title, isOn: Binding { checked } set: { _ in run() })
            #if os(iOS)
              .menuActionDismissBehavior(row.stays ? .disabled : .automatic)
            #endif
        } else {
          Button(row.title, systemImage: row.symbol, role: row.destructive ? .destructive : nil, action: run)
        }
      case .share(let file): ShareLink(item: file, preview: SharePreview(file.name))
      case .open(let groups): Menu(row.title, systemImage: row.symbol) { MenuGroups(groups: groups) }
      case .nothing: Button(row.title) {}.disabled(true)
      }
    }
  }
}

#if os(iOS)
  extension MenuGroup {
    /// The groups as UIKit shows them. `share` presents a file from where the menu opened.
    static func menu(_ groups: [Self], title: String = "", share: @escaping (MediaFile) -> Void) -> UIMenu {
      UIMenu(title: title, children: groups.filter { !$0.rows.isEmpty }.map { group in
        let menu = UIMenu(title: group.title, options: .displayInline, children: group.rows.map { $0.element(share: share) })
        if group.symbols { menu.preferredElementSize = .small }
        return menu
      })
    }
  }

  extension MenuRow {
    fileprivate func element(share: @escaping (MediaFile) -> Void) -> UIMenuElement {
      let image = symbol.isEmpty ? nil : UIImage(systemName: symbol)
      let attributes: UIMenuElement.Attributes = destructive ? .destructive : []
      switch does {
      case .run(let run):
        return UIAction(title: title, image: image, attributes: attributes, state: checked == true ? .on : .off) { _ in run() }
      case .share(let file):
        return UIAction(title: title, image: image) { _ in share(file) }
      case .open(let groups):
        let menu = MenuGroup.menu(groups, title: title, share: share)
        return UIMenu(title: title, image: image, children: menu.children)
      case .nothing:
        return UIAction(title: title, attributes: .disabled) { _ in }
      }
    }
  }
#else
  extension MenuGroup {
    static func menu(_ groups: [Self], title: String = "", share: @escaping (MediaFile) -> Void) -> NSMenu {
      let menu = NSMenu(title: title)
      for group in groups where !group.rows.isEmpty {
        if !menu.items.isEmpty { menu.addItem(.separator()) }
        if !group.title.isEmpty { menu.addItem(.sectionHeader(title: group.title)) }
        for row in group.rows { menu.addItem(row.item(share: share)) }
      }
      return menu
    }
  }

  extension MenuRow {
    fileprivate func item(share: @escaping (MediaFile) -> Void) -> NSMenuItem {
      let item: NSMenuItem
      switch does {
      case .run(let run): item = Runner(run).item(title)
      case .share(let file): item = Runner { share(file) }.item(title)
      case .open(let groups):
        item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.submenu = MenuGroup.menu(groups, title: title, share: share)
      case .nothing: item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      }
      item.image = symbol.isEmpty ? nil : NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
      item.state = checked == true ? .on : .off
      return item
    }
  }

  /// Runs a closure for a menu item, which keeps it.
  private final class Runner: NSObject {
    private let run: () -> Void

    init(_ run: @escaping () -> Void) { self.run = run }

    func item(_ title: String) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: #selector(chosen), keyEquivalent: "")
      item.target = self
      item.representedObject = self
      return item
    }

    @objc private func chosen() { run() }
  }

  /// A button whose menu is built as it opens. SwiftUI's own builds a toolbar's menus again on every change, which holds up turning pages.
  struct MenuButton: View {
    @Environment(Session.self) private var session
    let title: String
    let symbol: String
    let groups: () -> [MenuGroup]

    var body: some View {
      Button(title, systemImage: symbol) {
        guard let place = Pressed() else { return }
        MenuGroup.menu(groups(), share: { place.share($0, in: session) }).popUp(positioning: nil, at: CGPoint(x: 0, y: place.foot), in: place.view)
      }
    }
  }

  /// Shares a file from the button pressed, for the same reason.
  struct ShareButton: View {
    @Environment(Session.self) private var session
    let file: () -> MediaFile?

    var body: some View {
      Button(.share) { if let file = file() { Pressed()?.share(file, in: session) } }
    }
  }

  /// The view just clicked, or the window's own when a key pressed it.
  private struct Pressed {
    let view: NSView

    init?() {
      guard let window = NSApp.currentEvent?.window ?? NSApp.keyWindow, let content = window.contentView else { return nil }
      let point = NSApp.currentEvent.flatMap { $0.type == .leftMouseUp || $0.type == .leftMouseDown ? $0.locationInWindow : nil }
      view = point.flatMap { content.superview?.hitTest($0) } ?? content
    }

    var foot: Double { view.isFlipped ? view.bounds.maxY + 4 : -4 }

    func share(_ file: MediaFile, in session: Session) {
      Task {
        await session.perform {
          let url = try await file.fetch()
          NSSharingServicePicker(items: [url]).show(relativeTo: view.bounds, of: view, preferredEdge: .minY)
        }
      }
    }
  }
#endif
