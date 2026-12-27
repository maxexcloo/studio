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
  @State private var chrome = true
  @State private var details = false
  @State private var deleting = false
  @State private var opened = OpenedItem()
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
  }

  /// Whether Details covers the lower half, so the item moves into the upper.
  private var raised: Bool { details && sizeClass == .compact }

  /// A video plays on black, whatever the appearance.
  private var dark: Bool { item?.kind == "video" }

  private var list: MediaList { session.list(route.among) }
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
      #endif
      .overlay { if list.items.isEmpty { placeholder(list) } }
      #if os(iOS)
        .navigationTitle(item?.label ?? "")
        .toolbar { toolbar }
      #else
        .navigationTitle(title ?? item?.label ?? "")
        .modifier(ViewerToolbar(shown: shown, details: $details, deleting: $deleting))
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
      .task { await list.load() }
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
      .onAppear { (opened.details, opened.delete) = ({ details.toggle() }, { deleting = true }) }
      .focusable()
      .focusEffectDisabled()
      .onKeyPress(.leftArrow) { step(-1) }
      .onKeyPress(.rightArrow) { step(1) }
      .onKeyPress("f") { rate(.star) }
      .onKeyPress("d") { rate(.hide) }
      .onKeyPress("a") { act(.accept) { session.dream.accept([$0.id]) } }
      .onKeyPress("c") {
        withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() }
        return .handled
      }
      .onKeyPress("e") { act(.edit) { router.sheet = .change([$0.id], .edit) } }
      .onKeyPress("i") {
        details.toggle()
        return .handled
      }
      .onKeyPress(.escape) {
        dismiss()
        return .handled
      }
  }

  private func pager(_ list: MediaList) -> some View {
    Pager(list: list, current: $current) { item, showing in
      ViewerPage(item: item, showing: showing, controls: chrome && !raised) {
        withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() }
      } zoom: {
        if !details { withAnimation(.easeInOut(duration: 0.2)) { chrome = false } }
      }
        .environment(session)
    }
    .accessibilityIdentifier("viewer")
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
        ItemBar(item: item)
          .frame(maxWidth: 560)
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
          Button("Details", systemImage: "info.circle") { details.toggle() }
          Menu("More", systemImage: "ellipsis") { ItemMenu(item: item) { deleting = true } }
        }
      }
    }
  #endif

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
  let tap: () -> Void
  let zoom: () -> Void

  var body: some View {
    switch item.kind {
    case "image": ImagePage(item: item, showing: showing, tap: tap, zoom: zoom)
    case "audio": AudioPage(item: item, showing: showing, tap: tap)
    default: PlayerPage(item: item, showing: showing, controls: controls, tap: tap)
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
    @Binding var details: Bool
    @Binding var deleting: Bool

    func body(content: Content) -> some View {
      content.toolbar {
        ForEach([[ItemAction.accept, .like, .dislike], [.edit, .animate, .recreate, .upscale], [.collect, .share]], id: \.self) { actions in
          ToolbarItemGroup(placement: .primaryAction) {
            ForEach(actions) { ShownAction(action: $0, shown: shown) }
          }
          ToolbarSpacer(.fixed)
        }
        ToolbarItemGroup(placement: .primaryAction) {
          Button("Details", systemImage: "info.circle") { details.toggle() }.help("Details")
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
