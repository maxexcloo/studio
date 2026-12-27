import SwiftUI

/// The messages in the system's scroll view, each in a SwiftUI view of its own. In one lazy stack, every line
/// of a reply being written laid the whole screen out again, which takes longer than a frame.
struct ThreadList {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(ChatStore.self) private var store
  @Environment(ThreadSheets.self) private var sheets
  @Environment(\.chatOpener) private var opener
  @Environment(\.chatsBeside) private var beside
  @Environment(\.zoomSpace) private var space
  @Environment(\.accessibilityReduceMotion) private var still
  let thread: ChatThread
  let scroll: ThreadScroll
  let width: Double
  let insets: EdgeInsets

  private func update(_ column: ThreadColumn) {
    scroll.column = column
    column.still = still
    column.draw = { [self] row in
      AnyView(
        Group {
          if let row {
            ChatRowView(row: row).equatable().modifier(Flash(scroll: scroll, place: row.place))
          } else {
            VStack(spacing: 20) { ThreadTail(thread: thread) }
          }
        }
        .environment(session).environment(router).environment(store).environment(sheets)
        .environment(\.chatThread, thread).environment(\.messageWidth, width)
        .environment(\.openURL, OpenURLAction(handler: follow))
        .environment(\.chatOpener, opener).environment(\.chatsBeside, beside).environment(\.zoomSpace, space))
    }
    column.update(thread.rows, width: width, insets: insets)
  }

  /// Opens a link to one of Studio's own pages in the app, and any other in the browser.
  private func follow(_ link: URL) -> OpenURLAction.Result {
    let server = session.account.client.server.url
    guard link.host() == nil || (link.host() == server.host() && link.port == server.port) else { return .systemAction }
    // A filtered gallery's address says more than a route holds, so it opens as the page it is.
    let filtered = link.query() != nil && Int(link.lastPathComponent) == nil
    if !filtered, let route = Route(link: link), session.offers(route) {
      router.open(route)
      return .handled
    }
    return .systemAction(URL(string: link.relativeString, relativeTo: server)?.absoluteURL ?? link)
  }

  private func make() -> ThreadColumn { ThreadColumn(scroll: scroll) }
}

#if os(macOS)
  extension ThreadList: NSViewRepresentable {
    func makeCoordinator() -> ThreadColumn { make() }
    func makeNSView(context: Context) -> ThreadScrollView { context.coordinator.view }
    func updateNSView(_ view: ThreadScrollView, context: Context) { update(context.coordinator) }
  }
#else
  extension ThreadList: UIViewRepresentable {
    func makeCoordinator() -> ThreadColumn { make() }
    func makeUIView(context: Context) -> ThreadScrollView { context.coordinator.view }
    func updateUIView(_ view: ThreadScrollView, context: Context) { update(context.coordinator) }
  }
#endif

/// Lights a message a search matched for a moment.
private struct Flash: ViewModifier {
  let scroll: ThreadScroll
  let place: Int

  func body(content: Content) -> some View {
    content.background(.tint.opacity(scroll.flash == place ? 0.15 : 0), in: .rect(cornerRadius: 12))
  }
}

/// Where the thread is scrolled to, as little as the views over it need: a scroll sets these only as they
/// change, and only what reads one draws again.
@Observable
final class ThreadScroll {
  /// Far enough from the end to offer a way back.
  fileprivate(set) var away = false
  /// The message to light.
  var flash: Int?
  /// The first message to be read is above what shows.
  fileprivate(set) var above = false
  @ObservationIgnored fileprivate weak var column: ThreadColumn?
  /// The first message to be read, which the thread looks for as it moves until it has shown.
  @ObservationIgnored fileprivate var awaited: (message: Int, waited: Bool, seen: () -> Void)?

  /// Tells once a message has shown. One that came while the thread followed its end was seen as it came,
  /// unless it `waited` from before the chat was opened.
  func watch(_ message: Int?, waited: Bool, seen: @escaping () -> Void) {
    awaited = message.map { ($0, waited, seen) }
    column?.tile()
  }

  func follow() { column?.follow() }
  func show(_ place: Int, centred: Bool = false) { column?.show(place, centred: centred) }
}

#if os(macOS)
  private typealias RowController = NSHostingController<RowView>
#else
  private typealias RowController = UIHostingController<RowView>
#endif

/// One message as tall as it asks to be, telling when that changes.
private struct RowView: View {
  let content: AnyView
  let width: Double
  let gap: Double
  let resized: (Double) -> Void

  var body: some View {
    content
      .frame(width: width)
      .padding(.bottom, gap)
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: Double.self) { $0.size.height } action: { resized($0) }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }
}

/// Lays messages one under another, making those near the screen and measuring each as it is made. It opens at
/// the end and stays there as the thread grows; anywhere else, what is being read stays put.
final class ThreadColumn: NSObject {
  let view = ThreadScrollView()
  var draw: ((ChatRow?) -> AnyView)?
  var still = false

  private let scroll: ThreadScroll
  private var rows: [Row] = []
  private var hosts: [Int: Host] = [:]
  private var width = 0.0
  private var top = 0.0
  private var bottom = 0.0
  private var height = 0.0
  /// At the end, so new words push the rest up.
  private var following = true
  private var tiling = false
  private var pass = 0
  private var more = false

  private final class Row {
    let place: Int
    let row: ChatRow?
    var height: Double
    /// Measured, rather than a guess from its length.
    var known: Bool
    var y = 0.0

    init(place: Int, row: ChatRow?, height: Double, known: Bool) {
      (self.place, self.row, self.height, self.known) = (place, row, height, known)
    }
  }

  private final class Host {
    let controller: RowController
    var row: ChatRow?
    var used = 0

    init(_ controller: RowController, _ row: ChatRow?) { (self.controller, self.row) = (controller, row) }
  }

  /// What follows the messages.
  private static let tail = Int.max
  private static let gap = 20.0
  /// How far beyond the screen messages are made.
  private static let ahead = 700.0
  private static let kept = 60

  init(scroll: ThreadScroll) {
    self.scroll = scroll
    super.init()
    view.column = self
  }

  // MARK: Messages

  func update(_ next: [ChatRow], width: Double, insets: EdgeInsets) {
    let wider = width != self.width
    let known = Dictionary(uniqueKeysWithValues: rows.map { ($0.place, $0) })
    rows = next.map { row in
      if let old = known[row.place], old.row == row || old.known { return Row(place: row.place, row: row, height: old.height, known: old.known && !wider) }
      return Row(place: row.place, row: row, height: Self.guess(row, width: width), known: false)
    }
    rows.append(Row(place: Self.tail, row: nil, height: known[Self.tail]?.height ?? 0, known: known[Self.tail]?.known == true && !wider))
    self.width = width
    for (place, host) in hosts where place != Self.tail {
      guard let row = rows.first(where: { $0.place == place })?.row else {
        drop(place)
        continue
      }
      if wider || host.row != row {
        host.row = row
        host.controller.rootView = root(place, row)
      }
    }
    if wider, let host = hosts[Self.tail] { host.controller.rootView = root(Self.tail, nil) }
    if top != insets.top || bottom != insets.bottom {
      (top, bottom) = (insets.top, insets.bottom)
      view.inset(top: top, bottom: bottom)
    }
    place()
    tile()
  }

  private static func guess(_ row: ChatRow, width: Double) -> Double {
    let line = max(width / 7.5, 20)
    switch row.body {
    case .said(let message): return 80 + (Double(message.content?.count ?? 0) / (line - 8)).rounded(.up) * 20 + (message.images.isEmpty ? 0 : 100)
    case .reply(let reply?):
      let words = (Double(reply.message.content?.count ?? 0) / line).rounded(.up) * 22
      return words + (reply.ends ? 66 : 20) + reply.runs.reduce(0) { $0 + ($1.folds ? 42 : 340) }
    case .reply(nil): return 60
    }
  }

  private func root(_ place: Int, _ row: ChatRow?) -> RowView {
    RowView(content: draw?(row) ?? AnyView(EmptyView()), width: width, gap: place == Self.tail ? 0 : Self.gap) { [weak self] height in
      self?.resized(place, to: height)
    }
  }

  private func host(_ at: Int) -> Host {
    let row = rows[at]
    if let host = hosts[row.place] { return host }
    let controller = RowController(rootView: root(row.place, row.row))
    #if os(macOS)
      controller.sizingOptions = []
    #else
      controller.view.backgroundColor = nil
    #endif
    controller.safeAreaRegions = []
    let host = Host(controller, row.row)
    hosts[row.place] = host
    return host
  }

  private func drop(_ place: Int) {
    guard let host = hosts.removeValue(forKey: place) else { return }
    view.take(host.controller)
  }

  // MARK: Layout

  private func place() {
    var y = 12.0
    for at in rows.indices {
      rows[at].y = y
      y += rows[at].height
    }
    height = y
  }

  private var end: Double { max(-top, height + bottom - view.room) }
  private var left: Double { end - view.offset }

  /// A message grew or shrank where it is.
  private func resized(_ place: Int, to height: Double) {
    guard !tiling, let at = rows.firstIndex(where: { $0.place == place }), abs(rows[at].height - height) > 0.5 else { return }
    let shift = resize(at, to: height)
    self.place()
    if shift != 0 { view.offset += shift }
    tile()
  }

  /// The reply being written is about to need more room.
  func grow(by more: Double) {
    guard let row = rows.last(where: { $0.row?.body == .reply(nil) }), row.known else { return }
    resized(row.place, to: row.height + more)
  }

  /// Sets a height, and says how far that moves what is on screen.
  private func resize(_ at: Int, to height: Double) -> Double {
    let row = rows[at]
    let seen = view.offset + top
    let above = row.known ? row.y + row.height <= seen : row.y < seen
    (rows[at].height, rows[at].known) = (height, true)
    return above ? height - row.height : 0
  }

  /// Makes and places what is on screen and, one at a time, what is near it.
  func tile() {
    guard !tiling, width > 0, view.room > 0, !rows.isEmpty else { return }
    tiling = true
    defer { tiling = false }
    pass += 1
    more = false
    if following { view.extend(height) }
    if following, !view.held { view.offset = end }
    var made = 0
    while let at = nextUnknown(beyond: made > 0 ? 0 : Self.ahead) {
      let host = host(at)
      let shift = resize(at, to: host.controller.sizeThatFits(in: CGSize(width: view.wide, height: 0)).height)
      place()
      if following, !view.held { view.offset = end } else if shift != 0 { view.offset += shift }
      made += 1
    }
    view.extend(height)
    if following, !view.held { view.offset = end }
    let shown = range(Self.ahead)
    for at in rows.indices where shown.contains(at) && rows[at].known {
      let host = host(at)
      host.used = pass
      view.put(host.controller, at: CGRect(x: 0, y: rows[at].y, width: view.wide, height: rows[at].height))
    }
    for host in hosts.values where host.used != pass { view.take(host.controller) }
    if hosts.count > Self.kept {
      for (place, _) in hosts.filter({ $0.value.used != pass }).sorted(by: { $0.value.used < $1.value.used }).prefix(hosts.count - Self.kept) { drop(place) }
    }
    if nextUnknown(beyond: Self.ahead) != nil, !more {
      more = true
      DispatchQueue.main.async { [weak self] in self?.tile() }
    }
    let away = left > view.room / 2
    if scroll.away != away { scroll.away = away }
    look()
  }

  /// Notes whether the first message to be read shows, and which way it is.
  private func look() {
    guard let awaited = scroll.awaited, let row = rows.first(where: { $0.row.map { $0.id >= awaited.message } ?? false }) else { return }
    let above = row.y < view.offset + top
    if scroll.above != above { scroll.above = above }
    guard (following && !awaited.waited) || (!above && row.y < view.offset + view.room - bottom) else { return }
    scroll.awaited = nil
    DispatchQueue.main.async { awaited.seen() }
  }

  /// The first message within reach still to be measured: on screen first, then the nearest to it.
  private func nextUnknown(beyond: Double) -> Int? {
    if let at = range(0).first(where: { !rows[$0].known }) { return at }
    return beyond > 0 ? range(beyond).first { !rows[$0].known } : nil
  }

  private func range(_ beyond: Double) -> Range<Int> {
    let from = view.offset - beyond
    let to = view.offset + view.room + beyond
    let first = rows.partitioningIndex { $0.y + $0.height >= from }
    let last = rows.partitioningIndex { $0.y > to }
    return first..<max(first, last)
  }

  // MARK: Scrolling

  /// A person moved the thread, or let go of it.
  func moved(by change: Double) {
    guard !tiling else { return }
    if change < 0 { following = false } else if left < 60, !view.held { following = true }
    tile()
  }

  func released() {
    following = left < 60
    tile()
  }

  func follow() {
    if left > view.room * 2 { view.offset = end - view.room }
    tile()
    view.glide(to: end, still: still) { [weak self] in
      self?.following = true
      self?.tile()
    }
  }

  func show(_ place: Int, centred: Bool) {
    following = false
    // What is near it is measured as it comes into reach, which may move it.
    for _ in 0..<3 {
      guard let row = rows.first(where: { $0.place == place }) else { return }
      let room = view.room - top - bottom
      view.offset = min(max(centred ? row.y - top - max(0, (room - row.height) / 2) : row.y - top, -top), end)
      tile()
    }
  }
}

extension RandomAccessCollection {
  /// The first index whose element is past a line, in a collection ordered by it.
  fileprivate func partitioningIndex(where past: (Element) -> Bool) -> Index {
    var (low, high) = (startIndex, endIndex)
    while low < high {
      let middle = index(low, offsetBy: distance(from: low, to: high) / 2)
      if past(self[middle]) { high = middle } else { low = index(after: middle) }
    }
    return low
  }
}

#if os(macOS)
  final class ThreadScrollView: NSScrollView {
    weak var column: ThreadColumn?
    private let page = Page()
    private var last = 0.0
    private var gliding = false
    /// A person is scrolling, rather than the view settling its own size and insets.
    private var live = false

    private final class Page: NSView {
      override var isFlipped: Bool { true }
    }

    override init(frame: NSRect) {
      super.init(frame: frame)
      documentView = page
      hasVerticalScroller = true
      drawsBackground = false
      automaticallyAdjustsContentInsets = false
      contentView.postsBoundsChangedNotifications = true
      setAccessibilityIdentifier("messages")
      NotificationCenter.default.addObserver(self, selector: #selector(slid), name: NSView.boundsDidChangeNotification, object: contentView)
      NotificationCenter.default.addObserver(self, selector: #selector(began), name: NSScrollView.willStartLiveScrollNotification, object: self)
      NotificationCenter.default.addObserver(self, selector: #selector(stopped), name: NSScrollView.didEndLiveScrollNotification, object: self)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layout() {
      super.layout()
      column?.tile()
    }

    // macOS counts the app's sidebar again here, which would start the blur under the toolbar partway across.
    override var safeAreaInsets: NSEdgeInsets { NSEdgeInsets() }

    @objc private func slid() {
      let change = offset - last
      last = offset
      // It also tells of every line a reply grows by.
      guard change != 0 else { return }
      if live || NSApp.currentEvent?.type == .scrollWheel { column?.moved(by: change) } else { column?.tile() }
    }

    @objc private func began() { live = true }

    @objc private func stopped() {
      live = false
      column?.released()
    }

    fileprivate var room: Double { contentView.bounds.height }
    fileprivate var wide: Double { contentView.bounds.width }
    fileprivate var held: Bool { gliding }
    fileprivate var offset: Double {
      get { contentView.bounds.minY }
      set {
        guard abs(newValue - offset) > 0.01 else { return }
        last = newValue
        contentView.setBoundsOrigin(CGPoint(x: 0, y: newValue))
        reflectScrolledClipView(contentView)
      }
    }

    fileprivate func extend(_ height: Double) {
      let size = CGSize(width: wide, height: height)
      if page.frame.size != size { page.setFrameSize(size) }
    }

    fileprivate func inset(top: Double, bottom: Double) {
      contentInsets = NSEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
    }

    fileprivate func put(_ row: RowController, at frame: CGRect) {
      if row.view.superview !== page { page.addSubview(row.view) }
      if row.view.frame != frame { row.view.frame = frame }
    }

    fileprivate func take(_ row: RowController) { if row.view.superview != nil { row.view.removeFromSuperview() } }

    fileprivate func glide(to end: Double, still: Bool, done: @escaping @MainActor @Sendable () -> Void) {
      guard !still else {
        offset = end
        return done()
      }
      gliding = true
      NSAnimationContext.runAnimationGroup { context in
        context.duration = 0.3
        context.timingFunction = CAMediaTimingFunction(name: .easeOut)
        contentView.animator().setBoundsOrigin(CGPoint(x: 0, y: end))
      } completionHandler: { [weak self] in
        MainActor.assumeIsolated {
          self?.gliding = false
          done()
        }
      }
    }
  }
#else
  final class ThreadScrollView: UIScrollView, UIScrollViewDelegate {
    weak var column: ThreadColumn?
    private var last = 0.0
    private var glided: (() -> Void)?

    override init(frame: CGRect) {
      super.init(frame: frame)
      contentInsetAdjustmentBehavior = .never
      alwaysBounceVertical = true
      keyboardDismissMode = .interactive
      delegate = self
      accessibilityIdentifier = "messages"
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
      super.layoutSubviews()
      let change = offset - last
      last = offset
      if change != 0, isTracking || isDecelerating { column?.moved(by: change) } else { column?.tile() }
    }

    func scrollViewDidEndDragging(_ view: UIScrollView, willDecelerate: Bool) { if !willDecelerate { column?.released() } }
    func scrollViewDidEndDecelerating(_ view: UIScrollView) { column?.released() }
    func scrollViewDidScrollToTop(_ view: UIScrollView) { column?.released() }
    func scrollViewDidEndScrollingAnimation(_ view: UIScrollView) {
      glided?()
      glided = nil
    }

    fileprivate var room: Double { bounds.height }
    fileprivate var wide: Double { bounds.width }
    /// A finger holds it, or it runs on from one.
    fileprivate var held: Bool { isTracking || isDecelerating || glided != nil }
    fileprivate var offset: Double {
      get { bounds.minY }
      set {
        guard abs(newValue - offset) > 0.01 else { return }
        last = newValue
        // Its bounds rather than its offset, which would stop a scroll running on.
        bounds.origin.y = newValue
      }
    }

    fileprivate func extend(_ height: Double) {
      let size = CGSize(width: wide, height: height)
      if contentSize != size { contentSize = size }
    }

    fileprivate func inset(top: Double, bottom: Double) {
      contentInset = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
      verticalScrollIndicatorInsets = contentInset
    }

    fileprivate func put(_ row: RowController, at frame: CGRect) {
      if row.view.superview !== self {
        var next = next
        while let responder = next, !(responder is UIViewController) { next = responder.next }
        (next as? UIViewController)?.addChild(row)
        addSubview(row.view)
        row.didMove(toParent: next as? UIViewController)
      }
      if row.view.frame != frame { UIView.performWithoutAnimation { row.view.frame = frame } }
    }

    fileprivate func take(_ row: RowController) {
      guard row.view.superview != nil else { return }
      row.willMove(toParent: nil)
      row.view.removeFromSuperview()
      row.removeFromParent()
    }

    fileprivate func glide(to end: Double, still: Bool, done: @escaping @MainActor @Sendable () -> Void) {
      guard !still, abs(end - offset) > 1 else {
        offset = end
        return done()
      }
      glided = done
      setContentOffset(CGPoint(x: 0, y: end), animated: true)
    }
  }
#endif
