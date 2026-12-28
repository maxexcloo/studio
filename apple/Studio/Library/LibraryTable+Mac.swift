#if os(macOS)
  import StudioKit
  import SwiftUI

  /// The rows of a long list in the system's own table, which reuses a few of them however many there are.
  struct LibraryTable: NSViewRepresentable {
    @Environment(Session.self) private var session
    @Environment(Router.self) private var router
    @Environment(\.openURL) private var openURL
    let list: LibraryArranged
    let ratings: [String: Bool]
    let tint: Color

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSScrollView { context.coordinator.make() }
    func updateNSView(_ view: NSScrollView, context: Context) { context.coordinator.update(to: self) }
    /// Otherwise it is measured afresh as each row scrolls in.
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
      proposal.replacingUnspecifiedDimensions()
    }

    private enum Line {
      case heading(title: String, count: String)
      case row(LibraryRow)
    }

    final class Coordinator: NSObject, NSTableViewDataSource, NSTableViewDelegate, NSMenuDelegate {
      private var table: LibraryTable
      private let view = RowsView()
      private var lines: [Line] = []
      private var revision = -1

      // Made once, as a button given a new one draws its symbol again.
      private var tint: NSColor

      init(_ table: LibraryTable) {
        self.table = table
        tint = NSColor(table.tint)
      }

      func make() -> NSScrollView {
        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("row"))
        column.resizingMask = .autoresizingMask
        view.addTableColumn(column)
        view.headerView = nil
        view.style = .inset
        view.backgroundColor = .clear
        view.intercellSpacing = .zero
        view.gridStyleMask = []
        view.floatsGroupRows = false
        view.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        (view.dataSource, view.delegate) = (self, self)
        (view.target, view.action) = (self, #selector(clicked))
        view.returned = { [weak self] in self?.open(self?.view.selectedRow ?? -1) }
        view.asked = { [weak self] in self?.menu($0) }
        let scroll = NSScrollView()
        scroll.documentView = view
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        return scroll
      }

      func update(to table: LibraryTable) {
        let changed = table.list.revision != revision
        if table.tint != self.table.tint { tint = NSColor(table.tint) }
        self.table = table
        guard changed else { return refill() }
        revision = table.list.revision
        let kept = row(view.selectedRow)?.id
        lines = table.list.groups.flatMap { group in
          [Line.heading(title: group.title, count: group.rows.count.formatted())] + group.rows.map(Line.row)
        }
        view.reloadData()
        let again = lines.indices.first { kept != nil && row($0)?.id == kept }
        view.selectRowIndexes(again.map { IndexSet(integer: $0) } ?? [], byExtendingSelection: false)
      }

      /// A rating or the accent changed, which only what is in view shows.
      private func refill() {
        view.enumerateAvailableRowViews { [self] _, at in
          if let row = row(at), let cell = view.view(atColumn: 0, row: at, makeIfNecessary: false) as? RowCell { fill(cell, row) }
        }
      }

      private func row(_ at: Int) -> LibraryRow? {
        if lines.indices.contains(at), case .row(let row) = lines[at] { row } else { nil }
      }

      private func fill(_ cell: RowCell, _ row: LibraryRow) {
        let session = table.session
        let liked = table.ratings[row.id]
        cell.show(row, tint: tint, images: session.account.images)
        cell.like.isHidden = !row.rates(in: session)
        cell.like.set(liked == true ? "hand.thumbsup.fill" : "hand.thumbsup", liked == true ? "Undo Like" : "Like") {
          session.library.rate(row.id, true)
        }
        cell.like.contentTintColor = liked == true ? .systemGreen : .secondaryLabelColor
        cell.use.isHidden = !row.makes
        cell.use.set("sparkles", "Use in Composer") { [table] in
          if let start = session.library.draft(row) { table.router.sheet = .composer(start) }
        }
        cell.test.isHidden = !row.tests(in: session)
        cell.test.set("flask", "Test…") { [table] in table.router.sheet = .strengths(row.id) }
      }

      private func open(_ at: Int) {
        if let row = row(at) { table.router.open(.libraryItem(kind: row.group.rawValue, id: row.id)) }
      }

      @objc private func clicked() { open(view.clickedRow) }

      private func menu(_ at: Int) -> NSMenu? {
        guard let row = row(at) else { return nil }
        return NSHostingMenu(
          rootView: LibraryItemMenu(row: row).environment(table.session).environment(table.router).environment(\.openURL, table.openURL))
      }

      func numberOfRows(in view: NSTableView) -> Int { lines.count }
      func tableView(_ view: NSTableView, isGroupRow row: Int) -> Bool { self.row(row) == nil }
      func tableView(_ view: NSTableView, shouldSelectRow row: Int) -> Bool { self.row(row) != nil }
      func tableView(_ view: NSTableView, heightOfRow row: Int) -> CGFloat { self.row(row) == nil ? 40 : 76 }

      func tableView(_ view: NSTableView, viewFor column: NSTableColumn?, row at: Int) -> NSView? {
        switch lines[at] {
        case .heading(let title, let count):
          let cell = view.makeView(withIdentifier: HeadingCell.id, owner: nil) as? HeadingCell ?? HeadingCell()
          cell.show(title, count)
          return cell
        case .row(let row):
          let cell = view.makeView(withIdentifier: RowCell.id, owner: nil) as? RowCell ?? RowCell()
          fill(cell, row)
          return cell
        }
      }
    }
  }

  private final class RowsView: NSTableView {
    var returned: () -> Void = {}
    var asked: (Int) -> NSMenu? = { _ in nil }

    override func keyDown(with event: NSEvent) {
      if event.charactersIgnoringModifiers == "\r" { returned() } else { super.keyDown(with: event) }
    }

    override func menu(for event: NSEvent) -> NSMenu? { asked(row(at: convert(event.locationInWindow, from: nil))) }

    override func viewDidChangeBackingProperties() {
      super.viewDidChangeBackingProperties()
      ImagePipeline.screen = window?.screen?.colorSpace?.cgColorSpace ?? ImagePipeline.screen
    }
  }

  private final class HeadingCell: NSView {
    static let id = NSUserInterfaceItemIdentifier("heading")
    private let title = NSTextField(labelWithString: "")
    private let count = NSTextField(labelWithString: "")

    init() {
      super.init(frame: .zero)
      identifier = Self.id
      title.font = .preferredFont(forTextStyle: .headline)
      count.font = .monospacedDigitSystemFont(ofSize: NSFont.preferredFont(forTextStyle: .headline).pointSize, weight: .semibold)
      for label in [title, count] {
        label.textColor = .secondaryLabelColor
        addSubview(label)
      }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ title: String, _ count: String) {
      (self.title.stringValue, self.count.stringValue) = (title, count)
      needsLayout = true
    }

    override func layout() {
      super.layout()
      title.sizeToFit()
      count.sizeToFit()
      title.setFrameOrigin(CGPoint(x: 0, y: 6))
      count.setFrameOrigin(CGPoint(x: bounds.maxX - count.frame.width, y: 6))
    }
  }

  /// A row laid out by hand, as measuring its text takes longer than drawing it.
  private final class RowCell: NSView {
    static let id = NSUserInterfaceItemIdentifier("row")
    let like = RowButton()
    let use = RowButton()
    let test = RowButton()
    private let name = NSTextField(labelWithString: "")
    private let line = NSTextField(labelWithString: "")
    private let marks = NSTextField(labelWithString: "")
    private let cover = NSView()
    private let symbol = NSImageView()
    private let rule = NSBox()
    private var pictured = false
    private var shown: ImageRequest?
    private var loading: Task<Void, Never>?

    init() {
      super.init(frame: .zero)
      identifier = Self.id
      name.font = .systemFont(ofSize: NSFont.preferredFont(forTextStyle: .body).pointSize, weight: .medium)
      line.font = .preferredFont(forTextStyle: .subheadline)
      line.textColor = .secondaryLabelColor
      marks.font = .preferredFont(forTextStyle: .caption1)
      for label in [name, line, marks] { label.lineBreakMode = .byTruncatingTail }
      cover.wantsLayer = true
      cover.layerContentsRedrawPolicy = .never
      cover.layer?.cornerRadius = 10
      cover.layer?.masksToBounds = true
      cover.layer?.contentsGravity = .resizeAspectFill
      symbol.image = NSImage(systemSymbolName: "wand.and.sparkles", accessibilityDescription: nil)
      symbol.symbolConfiguration = NSImage.SymbolConfiguration(textStyle: .title2)
      symbol.contentTintColor = .secondaryLabelColor
      rule.boxType = .separator
      for view in [cover, symbol, name, line, marks, like, use, test, rule] { addSubview(view) }
      cover.setAccessibilityElement(false)
      symbol.setAccessibilityElement(false)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override var isFlipped: Bool { true }

    func show(_ row: LibraryRow, tint: NSColor, images: ImagePipeline) {
      name.stringValue = row.name
      line.stringValue = row.line
      marks.stringValue = row.marks
      marks.textColor = row.alert == nil ? .secondaryLabelColor : .systemOrange
      for button in [use, test] where button.contentTintColor !== tint { button.contentTintColor = tint }
      pictured = row.group == .loras
      cover.isHidden = !pictured
      picture(row.cover, images)
      needsLayout = true
    }

    private func picture(_ id: Int?, _ images: ImagePipeline) {
      let side = 56 * (window?.backingScaleFactor ?? 2)
      let request = id.map { ImageRequest(media: $0, .thumb, pixels: CGSize(width: side, height: side)) }
      symbol.isHidden = !pictured || request != nil
      guard request != shown || request == nil else { return }
      loading?.cancel()
      shown = request
      let ready = request.flatMap(images.cached)
      cover.layer?.contents = ready
      cover.layer?.backgroundColor = ready == nil ? NSColor.quaternaryLabelColor.cgColor : nil
      guard let request, ready == nil else { return }
      loading = Task { [cover] in
        if let image = try? await images.image(request), !Task.isCancelled { cover.layer?.contents = image }
      }
    }

    override func layout() {
      super.layout()
      let height = bounds.height
      cover.frame = CGRect(x: 0, y: (height - 56) / 2, width: 56, height: 56)
      symbol.frame = cover.frame
      var right = bounds.maxX
      for button in [test, use, like] where !button.isHidden {
        let wide = button.fit(named: button !== like && bounds.width > 640)
        button.frame = CGRect(x: right - wide, y: (height - 34) / 2, width: wide, height: 34)
        right -= wide + 6
      }
      let left = pictured ? 68.0 : 0
      let labels = [(name, 18.0), (line, 16.0), (marks, 15.0)].filter { !$0.0.stringValue.isEmpty }
      var top = (height - labels.reduce(0) { $0 + $1.1 } - 3 * Double(labels.count - 1)) / 2
      for (label, tall) in labels {
        label.frame = CGRect(x: left, y: top, width: max(0, right - left - 10), height: tall)
        top += tall + 3
      }
      for label in [name, line, marks] { label.isHidden = label.stringValue.isEmpty }
      rule.frame = CGRect(x: left, y: height - 1, width: bounds.width - left, height: 1)
    }
  }

  /// One of a row's actions, named to VoiceOver and by its tooltip.
  private final class RowButton: NSButton {
    private static let symbols = NSCache<NSString, NSImage>()
    private var act: () -> Void = {}
    private var symbol = ""
    private var width = 0.0

    init() {
      super.init(frame: .zero)
      isBordered = false
      font = .preferredFont(forTextStyle: .subheadline)
      (target, action) = (self, #selector(pressed))
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    /// Its symbol, with its name beside it where there is room, and how wide that is.
    func fit(named: Bool) -> Double {
      if !named {
        if imagePosition != .imageOnly { imagePosition = .imageOnly }
        return 34
      }
      if imagePosition != .imageLeading { (imagePosition, imageHugsTitle) = (.imageLeading, true) }
      if width == 0 { width = intrinsicContentSize.width + 12 }
      return width
    }

    func set(_ symbol: String, _ title: String, act: @escaping () -> Void) {
      self.act = act
      guard symbol != self.symbol else { return }
      self.symbol = symbol
      image = Self.image(symbol)
      (self.title, width) = (title, 0)
      toolTip = title
      setAccessibilityLabel(title)
    }

    private static func image(_ name: String) -> NSImage? {
      if let kept = symbols.object(forKey: name as NSString) { return kept }
      let made = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
        .withSymbolConfiguration(NSImage.SymbolConfiguration(textStyle: .title3))
      if let made { symbols.setObject(made, forKey: name as NSString) }
      return made
    }

    @objc private func pressed() { act() }
  }
#endif
