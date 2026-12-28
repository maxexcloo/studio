import StudioKit
import SwiftUI

/// Items full screen, one page each, with their actions and details.
struct ViewerView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var space
  @Environment(\.dismiss) private var dismiss

  @Environment(\.horizontalSizeClass) private var sizeClass

  @Environment(\.colorScheme) private var scheme

  let route: ItemRoute

  @State private var current: Int?
  /// The list its pages turn through: the one it was opened from, until the strip picks from another.
  @State private var among: GalleryQuery
  @State private var chrome = true
  @State private var details = false
  @State private var deleting = false
  @State private var opened = OpenedItem()
  @State private var keys = PageKeys()
  @FocusState private var keyed: Bool
  @AppStorage("viewer.strip") private var strip = false
  #if os(macOS)
    @State private var shown = Shown()
    @State private var title: String?

    private struct Settling: Equatable {
      let item, upscale: Int?
      let label: String?
    }
  #endif

  init(route: ItemRoute) {
    self.route = route
    _current = State(initialValue: route.id)
    _among = State(initialValue: route.among)
  }

  /// Whether Details covers the lower half, so the item moves into the upper.
  private var raised: Bool { details && sizeClass == .compact }

  /// A video plays on black, whatever the appearance.
  private var dark: Bool { item?.kind == "video" }

  private var list: MediaList { session.list(among) }
  private var item: StoreMedia? { current.flatMap(list.item) }

  var body: some View {
    let list = list
    // The whole display, whatever the bars do, so hiding them never moves or unzooms the picture.
    GeometryReader { space in
      let top = raised ? space.safeAreaInsets.top : 0
      let whole = space.size.height + space.safeAreaInsets.top + space.safeAreaInsets.bottom
      pager(list)
        .frame(height: raised ? whole / 2 - top : whole)
        .padding(.top, top)
        // Beside Details, a picture keeps to the room left.
        .ignoresSafeArea(edges: details ? .vertical : .all)
        .animation(.snappy, value: raised)
    }
      .background { Rectangle().fill(chrome ? AnyShapeStyle(.background) : AnyShapeStyle(.black)).ignoresSafeArea() }
      #if os(iOS)
        .overlay(alignment: .bottom) { bar }
        .simultaneousGesture(raise, isEnabled: chrome && !details)
      #else
        .overlay(alignment: .bottom) { thumbnails.padding(12) }
      #endif
      .overlay { if list.items.isEmpty { placeholder(list) } }
      #if os(iOS)
        .navigationTitle(item?.label ?? "")
        .toolbar { toolbar }
      #else
        .navigationTitle(title ?? item?.label ?? "")
        .modifier(ViewerToolbar(shown: shown, strip: $strip, details: $details, deleting: $deleting))
        .onChange(of: item, initial: true) {
          shown.show(item, in: session)
          if title == nil { title = item?.label }
        }
      #endif
      .inspector(isPresented: $details) {
        if let item {
          DetailsView(item: item)
            .contentMargins(.top, 20, for: .scrollContent)
            .presentationDetents([.medium, .large])
            // The picture stays bright and turns behind it.
            .presentationBackgroundInteraction(.enabled(upThrough: .medium))
            #if os(iOS)
              .presentationBackground(Color(.systemGroupedBackground))
            #endif
        }
      }
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(chrome ? .visible : .hidden, for: .navigationBar)
        .toolbarVisibility(.hidden, for: .tabBar)
        .toolbarColorScheme(dark ? .dark : nil, for: .navigationBar)
        .statusBarHidden(!chrome)
        .zoomsFrom(current ?? route.id, in: space)
      #endif
      .task(id: among) { await list.load() }
      .task(id: current) { await viewed() }
      #if os(iOS)
        .onChange(of: current) { list.focus = current }
      #else
        // The grid behind and the window's title catch up once the pages stop turning, so they take no time from them.
        .task(id: Settling(item: current, upscale: item?.upscaleId, label: item?.label)) {
          guard (try? await Task.sleep(for: .milliseconds(500))) != nil, let item else { return }
          list.focus = current
          title = item.label
          let versions = (try? await session.send(API.getMediaUpscales(id: item.id))) ?? []
          if shown.item?.id == item.id { shown.versions = versions }
        }
        .onDisappear { list.focus = current }
      #endif
      .confirmationDialog("Delete Item", isPresented: $deleting, titleVisibility: .visible) {
        Button("Delete", role: .destructive) { remove() }
      } message: {
        Text("This can't be undone.")
      }
      .focusedSceneValue(\.item, opened)
      .onChange(of: item, initial: true) { opened.show(item) }
      .onAppear { (opened.thumbnails, opened.details, opened.delete) = ({ strip.toggle() }, { details.toggle() }, { deleting = true }) }
      .focusable()
      .focused($keyed)
      .focusEffectDisabled()
      .onAppear { keyed = true }
      .onChange(of: details || deleting || router.sheet != nil) { _, covered in if !covered { keyed = true } }
      .onKeyPress(phases: [.down, .repeat], action: pressed)
      .arrows(arrows)
  }

  private func pager(_ list: MediaList) -> some View {
    Pager(list: list, current: $current) { item, showing in
      ViewerPage(item: item, showing: showing, controls: chrome && !raised, head: raised ? 0 : head, foot: raised ? 16 : foot, keys: keys) {
        withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() }
      } zoom: {
        if !details { withAnimation(.easeInOut(duration: 0.2)) { chrome = false } }
      }
        .environment(session)
    }
    .accessibilityIdentifier("viewer")
  }

  /// The room the bars take over a page.
  private var head: Double {
    #if os(iOS)
      104
    #else
      60
    #endif
  }

  private var foot: Double {
    #if os(iOS)
      112 + (strip ? ViewerStrip.height : 0)
    #else
      strip ? 24 + ViewerStrip.height : 24
    #endif
  }

  @ViewBuilder private var thumbnails: some View {
    if let item, strip, chrome, !raised {
      ViewerStrip(item: item, results: session.list(route.among), pick: pick)
        .frame(maxWidth: 720)
        .environment(\.colorScheme, dark ? .dark : scheme)
        .transition(.opacity)
    }
  }

  private func pick(_ id: Int, _ from: GalleryQuery) {
    guard id != current else { return }
    (among, current) = (from, id)
  }

  @ViewBuilder private func placeholder(_ list: MediaList) -> some View {
    switch list.state {
    case .loading: ProgressView()
    case .failed(let message): LoadFailure(message: message) { await list.reload() }
    case .ready: ContentUnavailableView("This Item Has Gone", systemImage: "photo")
    }
  }

  #if os(iOS)
    /// The item's actions, in reach of a thumb and clear of the bars.
    @ViewBuilder private var bar: some View {
      if let item, chrome, !raised {
        VStack(spacing: 8) {
          thumbnails
          ItemBar(item: item) { Button("Delete", systemImage: "trash", role: .destructive) { deleting = true } }
            .frame(maxWidth: 560)
        }
          .padding(.horizontal, 12)
          .padding(.bottom, 4)
          .environment(\.colorScheme, dark ? .dark : scheme)
          .transition(.opacity)
      }
    }

    /// A swipe up opens Details.
    private var raise: some Gesture {
      DragGesture(minimumDistance: 30).onEnded {
        if $0.translation.height < -60, abs($0.translation.width) < 40 { details = true }
      }
    }
  #endif

  #if os(iOS)
    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
      if let item {
        ToolbarItemGroup(placement: .primaryAction) {
          Button("Thumbnails", systemImage: "squares.below.rectangle") { withAnimation(.snappy) { strip.toggle() } }
            .accessibilityAddTraits(strip ? .isSelected : [])
          Button("Details", systemImage: "info.circle") { details.toggle() }
          Menu("More", systemImage: "ellipsis") { ItemMenu(item: item) { deleting = true } }
        }
      }
    }
  #endif

  /// The web's keys. One held down only repeats what moves.
  private func pressed(_ press: KeyPress) -> KeyPress.Result {
    guard press.modifiers.isDisjoint(with: [.command, .control, .option]) else { return .ignored }
    let playing = keys.playing.flatMap { $0.item == current ? $0 : nil }
    switch press.key {
    case .leftArrow, .rightArrow:
      let way = press.key == .leftArrow ? -1 : 1
      guard press.modifiers.contains(.shift) else { return step(way) }
      return hit(playing) { $0.skip(Double(way) * 5) }
    default: break
    }
    let picture = item?.kind == "image" ? keys.picture : nil
    switch press.characters {
    case "+", "=": return hit(picture) { $0.zoom(by: 1.5) }
    case "-": return hit(picture) { $0.zoom(by: 1 / 1.5) }
    default: break
    }
    guard press.phase == .down else { return .ignored }
    switch press.key {
    case .escape: return leave()
    case .delete, .deleteForward: return hit(item) { _ in deleting = true }
    default: break
    }
    switch press.characters.lowercased() {
    case "0": return hit(picture) { $0.zoom(by: nil) }
    case "k", " ": return hit(playing) { $0.toggle() }
    case "f": return rate(.star)
    case "d": return rate(.hide)
    case "a": return act(.accept) { session.dream.accept([$0.id]) }
    case "e": return act(.edit) { router.sheet = .change([$0.id], .edit) }
    case "u": return act(.upscale) { item in Task { await session.turnUpscale(of: item) } }
    case "r":
      return hit(item.flatMap { $0.prompt.isEmpty ? nil : $0 }) { Changing(items: [$0], mode: .recreate, session: session).again() }
    case "p": return hit(item) { router.sheet = .composer(.recreate($0.id)) }
    case "c": return hit(item) { _ in withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() } }
    case "t": return hit(item) { _ in withAnimation(.snappy) { strip.toggle() } }
    case "i": return hit(item) { _ in details.toggle() }
    default: return .ignored
    }
  }

  private var arrows: [KeyboardShortcut: () -> Void] {
    [
      KeyboardShortcut(.leftArrow, modifiers: []): { _ = step(-1) },
      KeyboardShortcut(.rightArrow, modifiers: []): { _ = step(1) },
      KeyboardShortcut(.leftArrow, modifiers: .shift): { skip(-1) },
      KeyboardShortcut(.rightArrow, modifiers: .shift): { skip(1) },
      KeyboardShortcut(.escape, modifiers: []): { _ = leave() },
    ]
  }

  private func skip(_ way: Double) {
    if let playing = keys.playing, playing.item == current { playing.skip(way * 5) }
  }

  private func hit<Target>(_ target: Target?, _ run: (Target) -> Void) -> KeyPress.Result {
    guard let target else { return .ignored }
    run(target)
    return .handled
  }

  /// Leaves full screen, then Details, then the viewer.
  private func leave() -> KeyPress.Result {
    if !chrome {
      withAnimation(.easeInOut(duration: 0.2)) { chrome = true }
    } else if details {
      details = false
    } else {
      dismiss()
    }
    return .handled
  }

  private func step(_ by: Int) -> KeyPress.Result {
    guard let current, let index = list.index(of: current), list.items.indices.contains(index + by) else { return .ignored }
    self.current = list.items[index + by].id
    return .handled
  }

  private func act(_ action: ItemAction, _ run: (StoreMedia) -> Void) -> KeyPress.Result {
    guard let item, action.suits(item, in: session) else { return .ignored }
    run(item)
    return .handled
  }

  @discardableResult
  private func rate(_ rating: GalleryQuery.Rating) -> KeyPress.Result {
    guard let item else { return .ignored }
    session.rate(item, rating)
    return .handled
  }

  /// Moves to the neighbour before the item goes, or closes with the last.
  private func remove() {
    guard let item, let index = list.index(of: item.id) else { return }
    let next = list.items.indices.contains(index + 1) ? index + 1 : index - 1
    if list.items.indices.contains(next) { current = list.items[next].id } else { dismiss() }
    Task { await session.delete([item.id]) }
  }

  /// Marks an item viewed once it has stayed in view.
  private func viewed() async {
    guard let item, (try? await Task.sleep(for: .seconds(1))) != nil else { return }
    await Spotlight.saw(item, label: item.label, account: session.account)
    guard item.viewedAt == nil else { return }
    _ = try? await session.send(API.patchMediaMarks(id: item.id, body: HttpapiMarksFormInput(viewed: true)))
  }
}

#if os(iOS)
  extension View {
    @ViewBuilder fileprivate func zoomsFrom(_ id: Int, in space: Namespace.ID?) -> some View {
      if let space { navigationTransition(.zoom(sourceID: id, in: space)) } else { self }
    }
  }
#endif

/// One item's page.
private struct ViewerPage: View {
  let item: StoreMedia
  let showing: Bool
  let controls: Bool
  let head, foot: Double
  let keys: PageKeys
  let tap: () -> Void
  let zoom: () -> Void

  var body: some View {
    switch item.kind {
    case "image": ImagePage(item: item, showing: showing, keys: keys, tap: tap, zoom: zoom)
    case "audio": AudioPage(item: item, showing: showing, top: head, foot: foot, keys: keys, tap: tap)
    default: PlayerPage(item: item, showing: showing, controls: controls, foot: foot, keys: keys, tap: tap)
    }
  }
}

#if os(macOS)
  /// The item in view, of which the toolbar's buttons watch only what they show: macOS takes several frames to
  /// make a toolbar again, so turning pages mustn't touch it.
  @Observable
  private final class Shown {
    @ObservationIgnored private(set) var item: StoreMedia?
    @ObservationIgnored var versions: [StoreUpscale] = []
    private(set) var liked = false
    private(set) var disliked = false
    private(set) var video = false
    private(set) var suited: Set<ItemAction> = []

    func show(_ item: StoreMedia?, in session: Session) {
      if item?.id != self.item?.id || item?.upscaleId != self.item?.upscaleId { versions = [] }
      self.item = item
      guard let item else { return }
      let suited = Set(ItemAction.allCases.filter { $0.suits(item, in: session) })
      if liked != item.liked { liked = item.liked }
      if disliked != item.disliked { disliked = item.disliked }
      if video != (item.kind == "video") { video.toggle() }
      if self.suited != suited { self.suited = suited }
    }
  }

  private struct ViewerToolbar: ViewModifier {
    let shown: Shown
    @Binding var strip: Bool
    @Binding var details: Bool
    @Binding var deleting: Bool

    func body(content: Content) -> some View {
      content.toolbar {
        ForEach([[ItemAction.accept, .like, .dislike], [.edit, .animate, .recreate, .iterate, .upscale], [.collect, .chat, .share, .save]], id: \.self) { actions in
          ToolbarItemGroup(placement: .primaryAction) {
            ForEach(actions) { ShownAction(action: $0, shown: shown) }
          }
          ToolbarSpacer(.fixed)
        }
        ToolbarItemGroup(placement: .primaryAction) {
          Button("Thumbnails", systemImage: "squares.below.rectangle") { strip.toggle() }.help("Thumbnails")
          Button("Details", systemImage: "info.circle") { details.toggle() }.help("Details")
          Button("Delete", systemImage: "trash") { deleting = true }.help("Delete")
          ShownMenu(shown: shown, deleting: $deleting)
        }
      }
    }
  }

  private struct ShownAction: View {
    @Environment(Session.self) private var session
    @Environment(Router.self) private var router
    let action: ItemAction
    let shown: Shown

    var body: some View {
      if action != .accept || shown.suited.contains(.accept) { button.disabled(!shown.suited.contains(action)) }
    }

    @ViewBuilder private var button: some View {
      switch action {
      case .accept: press("Accept", "checkmark") { session.dream.accept([$0.id]) }
      case .like: rate("Like", "hand.thumbsup", shown.liked, .green, .star)
      case .dislike: rate("Dislike", "hand.thumbsdown", shown.disliked, .red, .hide)
      case .edit: press("Edit", "paintbrush") { router.sheet = .change([$0.id], .edit) }
      case .animate: press(shown.video ? "Extend" : "Animate", "film") { router.sheet = .change([$0.id], .animate) }
      case .recreate: press("Recreate", "arrow.clockwise") { router.sheet = .change([$0.id], .recreate) }
      case .iterate:
        press("Iterate", "arrow.trianglehead.2.clockwise") { router.open(.trail(Trail.fresh(from: $0.id))) }.help("Continue in Iterate")
      case .chat: press("Chat", "bubble.left") { router.open(.newChat(ChatStart(pictures: [$0.id]))) }.help("Chat About This")
      case .save: press("Save", "square.and.arrow.down") { session.save([$0]) }.help(Session.saveTitle)
      case .upscale:
        MenuButton(title: "Upscale", symbol: "arrow.up.left.and.arrow.down.right") {
          shown.item.map { session.upscaleMenu(for: $0, versions: shown.versions) } ?? []
        }
        .help("Upscale")
      case .share: ShareButton { shown.item.map { MediaFile(item: $0, client: session.account.client) } }.help("Share")
      case .collect: press("Collect", "folder.badge.plus") { router.sheet = .collections([$0.id]) }.help("Add to Collection")
      }
    }

    private func press(_ title: String, _ symbol: String, _ run: @escaping (StoreMedia) -> Void) -> some View {
      Button(title, systemImage: symbol) { if let item = shown.item { run(item) } }.help(title)
    }

    private func rate(_ title: String, _ symbol: String, _ on: Bool, _ colour: Color, _ rating: GalleryQuery.Rating) -> some View {
      Button { if let item = shown.item { session.rate(item, rating) } } label: { RatingLabel(title: title, symbol: symbol, on: on, colour: colour) }
        .accessibilityAddTraits(on ? .isSelected : [])
        .help(on ? "Undo \(title)" : title)
    }
  }

  private struct ShownMenu: View {
    @Environment(Session.self) private var session
    let shown: Shown
    @Binding var deleting: Bool

    var body: some View {
      MenuButton(title: "More", symbol: "ellipsis") {
        shown.item.map { ItemMenuRows(item: $0, session: session) { deleting = true }.groups } ?? []
      }
      .help("More")
    }
  }
#endif
