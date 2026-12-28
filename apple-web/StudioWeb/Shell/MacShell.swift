#if os(macOS)
  import SwiftUI
  import WebKit

  /// Studio's page in a Mac window: its places in the sidebar and its bar in the toolbar.
  struct MacShell: View {
    let page: StudioPage
    @State private var host: MacHost

    init(page: StudioPage) {
      self.page = page
      _host = State(initialValue: MacHost(page: page))
    }

    private var state: Host.State { page.state }
    private var root: Bool { state.stack.isEmpty }

    var body: some View {
      NavigationSplitView {
        List(selection: Binding { state.place } set: { if let place = $0 { page.go(to: place) } }) {
          ForEach(state.places, id: \.self) { place in
            Label(Host.Place.label(place), systemImage: Host.Place.symbol(place)).badge(state.badges[place] ?? 0)
          }
        }
        .navigationSplitViewColumnWidth(min: 170, ideal: 190, max: 260)
      } detail: {
        detail
          .frame(minWidth: 780, maxWidth: .infinity, minHeight: 560, maxHeight: .infinity)
          .background(Color(page.look.background))
          .navigationTitle(root || state.title.isEmpty ? Host.Place.label(state.place) : state.title)
          .navigationSubtitle(root ? "" : state.subtitle ?? "")
          .toolbar { if bars { toolbar } }
      }
    }

    /// The viewer and an older server's page have bars of their own.
    private var bars: Bool { page.phase != .failed(offline: true) && page.phase != .failed(offline: false) && !page.plain && state.cover != .viewer }

    @ViewBuilder private var detail: some View {
      ZStack(alignment: .bottom) {
        WebPage(view: page.view).accessibilityHidden(page.phase != .shown)
        switch page.phase {
        case .opening: Outline(place: state.place).background(Color(page.look.background))
        case .failed(let offline): Unreachable(page: page, offline: offline)
        case .shown: MacNotices(page: page, host: host).padding(.bottom, (state.foot ?? 0) + 16)
        }
      }
      .animation(.snappy, value: page.phase)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
      if !root {
        ToolbarItem(placement: .navigation) {
          Button("Back", systemImage: "chevron.backward") { page.back() }
        }
      }
      if let segments = state.segments {
        ToolbarItem(placement: .principal) {
          Picker("Show", selection: Binding { segments.value } set: { page.press($0) }) {
            ForEach(segments.options, id: \.id) { Text($0.label).tag($0.id) }
          }
          .pickerStyle(.segmented)
        }
      }
      ToolbarItemGroup(placement: .primaryAction) {
        ForEach(items) { item in
          Button { host.press(item) } label: { MacItem(item: item) }
            .help(item.label)
            .disabled(item.disabled == true || state.cover == .sheet)
        }
      }
      if root {
        ToolbarItem(placement: .primaryAction) {
          Button("Create", systemImage: "plus") { page.open("/create") }.buttonStyle(.glassProminent).help("Create")
        }
      }
    }

    private var items: [Host.Item] {
      let own = state.items.filter { $0.role == nil || $0.role == .primary }
      return root ? own + state.items.filter { $0.role == .activity } + state.items.filter { $0.role == .account } : own
    }
  }

  private struct MacItem: View {
    let item: Host.Item

    var body: some View {
      if let symbol = item.role == .account ? "person.crop.circle" : Standard.symbol(item.label) ?? item.symbol {
        Label {
          Text(item.label)
        } icon: {
          Image(systemName: symbol, variableValue: item.progress).symbolVariant(item.on == true ? .fill : .none)
        }
      } else {
        Text(item.text ?? item.label)
      }
    }
  }

  private struct WebPage: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> NSView {
      let holder = NSView()
      view.frame = holder.bounds
      view.autoresizingMask = [.width, .height]
      holder.addSubview(view)
      return holder
    }
    func updateNSView(_ holder: NSView, context: Context) {}
  }

  /// What is said at the foot of the page.
  private struct MacNotices: View {
    let page: StudioPage
    let host: MacHost

    var body: some View {
      VStack(spacing: 8) {
        if let notice = host.notice {
          line(["error": "exclamationmark.triangle", "success": "checkmark.circle"][notice.kind], notice.message, working: notice.kind == "loading") {
            if let action = notice.action { Button(action) { page.act() }.buttonStyle(.borderless) }
          }
        }
        if let lost = page.lost {
          line("wifi.slash", lost == .offline ? "You're Offline" : "Can't Reach Studio. Trying Again…") {}
        }
      }
      .animation(.snappy, value: host.notice)
      .animation(.snappy, value: page.lost)
    }

    private func line(_ symbol: String?, _ words: String, working: Bool = false, @ViewBuilder action: () -> some View) -> some View {
      HStack(spacing: 8) {
        if working { ProgressView().controlSize(.small) }
        if let symbol { Image(systemName: symbol).foregroundStyle(.secondary).accessibilityHidden(true) }
        Text(words)
        action()
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
      .glassEffect(.regular, in: .capsule)
      .transition(.opacity)
    }
  }

  /// Draws what the page asks for with the Mac's own menus, alerts and panels.
  @Observable
  final class MacHost: PageShell {
    private(set) var notice: Host.Notice?
    @ObservationIgnored private let page: StudioPage

    init(page: StudioPage) {
      self.page = page
      page.shell = self
      page.inset(top: 0, tabs: 0)
      #if DEBUG
        Probe.listen(page) { [weak page] in $0 == "window" ? "\(page?.view.window?.windowNumber ?? 0)" : nil }
      #endif
    }

    private var window: NSWindow? { page.view.window }

    func show(_ state: Host.State) {}
    func painted() {}
    func note(_ next: Host.Notice) {
      if next.message.isEmpty {
        if notice?.id == next.id { notice = nil }
      } else {
        notice = next
      }
    }

    func press(_ item: Host.Item) {
      guard let id = item.menu else { return page.press(item) }
      Task { MacMenu.menu(await page.rows(of: id), of: id, page: page).popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil) }
    }

    func menu(_ menu: Host.Menu) {
      let rect = page.points(menu.rect)
      MacMenu.menu(menu.rows, of: menu.id, page: page).popUp(positioning: nil, at: CGPoint(x: rect.minX, y: rect.maxY + 4), in: page.view)
    }

    func ask(_ question: Host.Question) async -> Bool {
      let alert = NSAlert()
      alert.messageText = question.title
      alert.informativeText = question.message
      alert.addButton(withTitle: question.action).hasDestructiveAction = question.danger
      alert.addButton(withTitle: "Cancel")
      return await run(alert)
    }

    func answer(_ kind: StudioPage.Dialog, _ message: String, text: String) async -> String? {
      let alert = NSAlert()
      alert.messageText = message
      alert.addButton(withTitle: "OK")
      if kind != .alert { alert.addButton(withTitle: "Cancel") }
      let field = NSTextField(string: text)
      field.frame.size = CGSize(width: 260, height: 24)
      if kind == .prompt { alert.accessoryView = field }
      return await run(alert) ? field.stringValue : nil
    }

    private func run(_ alert: NSAlert) async -> Bool {
      guard let window else { return false }
      return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }

    func save(_ file: URL) {
      let panel = NSSavePanel()
      panel.nameFieldStringValue = file.lastPathComponent
      panel.canCreateDirectories = true
      Task {
        guard let window, await panel.beginSheetModal(for: window) == .OK, let to = panel.url else { return }
        do {
          if FileManager.default.fileExists(atPath: to.path()) { try FileManager.default.removeItem(at: to) }
          try FileManager.default.moveItem(at: file, to: to)
        } catch { note(Host.Notice(id: "download", message: "Couldn't save the file.", kind: "error")) }
      }
    }
  }

  /// The web app's menus as the Mac's own.
  enum MacMenu {
    static func menu(_ rows: [Host.Row], of id: String, page: StudioPage) -> NSMenu {
      let menu = NSMenu()
      menu.autoenablesItems = false
      menu.items = items(rows, of: id, page: page)
      return menu
    }

    fileprivate static func items(_ rows: [Host.Row], of id: String, page: StudioPage) -> [NSMenuItem] {
      rows.enumerated().flatMap { index, row in
        var made: [NSMenuItem] = []
        if index > 0, row.divider == true || row.section != nil { made.append(.separator()) }
        if let section = row.section, !section.isEmpty { made.append(.sectionHeader(title: section)) }
        return made + [item(row, of: id, page: page)]
      }
    }

    private static func item(_ row: Host.Row, of id: String, page: StudioPage) -> NSMenuItem {
      guard let rows = row.rows else { return pick(row, of: id, page: page) }
      let made = drawn(row)
      // The row's own action leads its submenu, as a Mac's menus open one rather than run it.
      let own = row.split == true ? [pick(row, of: id, page: page), .separator()] : []
      let under = NSMenu()
      under.autoenablesItems = false
      if row.lazy == true {
        let filler = Filler(rows: { [weak page] in await page?.rows(of: id, under: row.id) ?? [] }, own: own, id: id, page: page)
        let wait = NSMenuItem(title: "Loading…", action: nil, keyEquivalent: "")
        wait.isEnabled = false
        under.items = own + [wait]
        under.delegate = filler
        made.representedObject = filler
      } else {
        under.items = own + items(rows, of: id, page: page)
      }
      made.submenu = under
      return made
    }

    private static func pick(_ row: Host.Row, of id: String, page: StudioPage) -> NSMenuItem {
      let press = Press { [weak page] in page?.pick(id, row.id) }
      let made = drawn(row)
      made.target = press
      made.action = #selector(Press.press)
      made.representedObject = press
      return made
    }

    private static func drawn(_ row: Host.Row) -> NSMenuItem {
      let made = NSMenuItem(title: row.label, action: nil, keyEquivalent: "")
      made.subtitle = row.detail ?? row.hint
      made.image = row.symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
      made.state = row.checked == true ? .on : .off
      made.isEnabled = row.disabled != true
      return made
    }

    // A menu item holds its target weakly, so each is kept as what the item stands for.
    private final class Press: NSObject {
      private let run: () -> Void
      init(_ run: @escaping () -> Void) { self.run = run }
      @objc func press() { run() }
    }

    /// Fills a submenu whose rows are read as it opens.
    private final class Filler: NSObject, NSMenuDelegate {
      private let rows: () async -> [Host.Row]
      private let own: [NSMenuItem]
      private let id: String
      private weak var page: StudioPage?

      init(rows: @escaping () async -> [Host.Row], own: [NSMenuItem], id: String, page: StudioPage) {
        (self.rows, self.own, self.id, self.page) = (rows, own, id, page)
      }

      func menuWillOpen(_ menu: NSMenu) {
        menu.delegate = nil
        Task {
          let next = await rows()
          guard let page else { return }
          menu.items = own + MacMenu.items(next, of: id, page: page)
        }
      }
    }
  }
#endif
