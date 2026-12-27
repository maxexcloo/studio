import AVKit
import StudioKit
import SwiftUI

/// One picture of a find, a page in the viewer.
struct FindLeaf: Identifiable, Equatable {
  struct ID: Hashable {
    let find: Find.ID
    let index: Int
  }

  let find: Find
  let index: Int
  var id: ID { ID(find: find.id, index: index) }
  var picture: FindPicture { find.pictures[index] }
}

/// What a listing found, full screen: every picture of each post in turn, with its actions and details.
struct FindViewer: View {
  @Environment(Session.self) private var session
  @Environment(\.zoomSpace) private var space
  @Environment(\.dismiss) private var dismiss
  @Environment(\.horizontalSizeClass) private var sizeClass
  let query: FindQuery
  private let start: Find.ID

  @State private var current: FindLeaf.ID?
  @State private var place = 0
  @State private var chrome = true
  @State private var details = false

  init(query: FindQuery, id: Find.ID, index: Int) {
    self.query = query
    start = id
    _current = State(initialValue: .init(find: id, index: index))
  }

  private var browse: BrowseStore { session.browse }
  private var list: FindList { browse.list(query) }
  private var leaf: FindLeaf? { current.flatMap(leaf) }

  private func leaf(_ id: FindLeaf.ID) -> FindLeaf? {
    guard let find = list.item(id.find), find.pictures.indices.contains(id.index) else { return nil }
    return FindLeaf(find: find, index: id.index)
  }

  /// The page beside another: the post's next picture, else the next find with any.
  private func beside(_ id: FindLeaf.ID, _ step: Int) -> FindLeaf? {
    let list = list
    guard let at = list.index(of: id.find) else { return nil }
    list.reached(at)
    if let next = leaf(.init(find: id.find, index: id.index + step)) { return next }
    var index = at + step
    while list.items.indices.contains(index) {
      let find = list.items[index]
      let count = find.pictures.count
      if count > 0 { return FindLeaf(find: find, index: step > 0 ? 0 : count - 1) }
      index += step
    }
    return nil
  }

  var body: some View {
    let list = list
    let raised = details && sizeClass == .compact
    GeometryReader { space in
      let top = raised ? space.safeAreaInsets.top : 0
      let whole = space.size.height + space.safeAreaInsets.top + space.safeAreaInsets.bottom
      pager(list)
        .frame(height: raised ? whole / 2 - top : whole)
        .padding(.top, top)
        .ignoresSafeArea(edges: details ? .vertical : .all)
        .animation(.snappy, value: raised)
    }
    .background(chrome ? AnyShapeStyle(.background) : AnyShapeStyle(.black))
    .ignoresSafeArea()
    .overlay(alignment: .bottom) {
      if chrome, !details {
        VStack(spacing: 10) {
          caption
          if sizeClass == .compact, let leaf { bar(leaf) }
        }
        .padding(.bottom, 8)
        .transition(.opacity)
      }
    }
    .overlay { if leaf == nil { placeholder(list) } }
    .navigationTitle(leaf?.find.title ?? "")
    .navigationSubtitle(subtitle)
    .toolbar { toolbar }
    .inspector(isPresented: $details) {
      if let leaf {
        FindDetails(find: leaf.find, index: leaf.index)
          .contentMargins(.top, 20, for: .scrollContent)
          .presentationDetents([.medium, .large])
          .presentationBackgroundInteraction(.enabled(upThrough: .medium))
          .environment(session)
          .environment(session.router)
          #if os(iOS)
            .presentationBackground(Color(.systemGroupedBackground))
          #endif
      }
    }
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarVisibility(chrome ? .visible : .hidden, for: .navigationBar)
      .toolbarVisibility(.hidden, for: .tabBar)
      .statusBarHidden(!chrome)
    #endif
    .zoomsFrom(current?.find ?? start, in: space)
    .task { await list.load() }
    .task(id: current) { await fill() }
    .onChange(of: current, initial: true) {
      if let current, let at = list.index(of: current.find) { (list.focus, place) = (current.find, at) }
    }
    .onChange(of: list.items.count) { moveOn(list) }
    .focusable()
    .focusEffectDisabled()
    .onKeyPress(.leftArrow) { step(-1) }
    .onKeyPress(.rightArrow) { step(1) }
    .onKeyPress("f") { act { browse.toggleLike([$0]) } }
    .onKeyPress("x") { act { browse.toggleHidden([$0]) } }
    .onKeyPress("i") {
      details.toggle()
      return .handled
    }
    .onKeyPress(.escape) {
      dismiss()
      return .handled
    }
    // Details would cover what a menu opens over the viewer.
    .onChange(of: browse.sheet?.id) { if browse.sheet != nil, sizeClass == .compact { details = false } }
    .onChange(of: session.router.sheet) { if session.router.sheet != nil, sizeClass == .compact { details = false } }
  }

  private func pager(_ list: FindList) -> some View {
    Pager(
      current: $current, item: leaf,
      index: { id in list.index(of: id.find).map { $0 * 1000 + id.index } }, beside: beside
    ) { leaf, showing in
      FindPageView(leaf: leaf, showing: showing) {
        withAnimation(.easeInOut(duration: 0.2)) { chrome.toggle() }
      } zoom: {
        if !details { withAnimation(.easeInOut(duration: 0.2)) { chrome = false } }
      }
      .environment(session)
    }
    .accessibilityIdentifier("find-viewer")
  }

  private var subtitle: String {
    guard let leaf else { return "" }
    let count = leaf.find.pictures.count
    // An image's title names who made it.
    let from = if case .media(let item) = leaf.find { item.baseModel ?? "" } else { leaf.find.byline }
    return ([from] + (count > 1 ? ["\(leaf.index + 1) of \(count)"] : [])).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  @ViewBuilder private var caption: some View {
    if let text = leaf?.picture.caption, !text.isEmpty {
      Text(text)
        .font(.footnote)
        .lineLimit(4)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .rect(cornerRadius: 16))
        .padding(.horizontal, 20)
    }
  }

  @ViewBuilder private func placeholder(_ list: FindList) -> some View {
    switch list.state {
    case .failed(let message): LoadFailure(message: message) { await list.reload() }
    case .done: ContentUnavailableView("This Item Has Gone", systemImage: "photo")
    default: ProgressView()
    }
  }

  // MARK: Actions

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    if let leaf {
      if sizeClass != .compact { ToolbarItemGroup(placement: .primaryAction) { actions(leaf) } }
      ToolbarItem(placement: .primaryAction) {
        Menu("More", systemImage: "ellipsis") { FindMenu(find: leaf.find, index: leaf.index) }.accessibilityIdentifier("find-more")
      }
    }
  }

  /// Everything done often, all in reach of a thumb on iPhone.
  @ViewBuilder private func bar(_ leaf: FindLeaf) -> some View {
    HStack(spacing: 0) {
      actions(leaf)
        .frame(maxWidth: .infinity, minHeight: 48)
        .contentShape(.rect)
    }
    .labelStyle(.iconOnly)
    .buttonStyle(.plain)
    .font(.title3)
    .padding(.horizontal, 6)
    .frame(maxWidth: 480)
    .glassEffect(.regular.interactive(), in: .capsule)
    .padding(.horizontal, 16)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }

  @ViewBuilder private func actions(_ leaf: FindLeaf) -> some View {
    let find = leaf.find
    let liked = browse.liked(find)
    Button(liked ? "Unlike" : "Like", systemImage: liked ? "hand.thumbsup.fill" : "hand.thumbsup") { browse.toggleLike([find]) }
      .foregroundStyle(liked ? AnyShapeStyle(.green) : AnyShapeStyle(.primary))
      .sensoryFeedback(.selection, trigger: liked)
    Button("Dislike", systemImage: "hand.thumbsdown") { browse.toggleHidden([find]) }
    if let id = browse.imported(find, leaf.index) {
      Button("Show in Gallery", systemImage: "photo.on.rectangle") { session.router.open(.item(ItemRoute(id: id))) }
    } else {
      AsyncButton { await browse.importOne(find, leaf.index) } label: { Label("Import", systemImage: "square.and.arrow.down") }
    }
    if !leaf.picture.video {
      Button("Animate…", systemImage: "film") { Task { await browse.animate(find, leaf.index) } }
    }
    Button("Edit…", systemImage: "paintbrush") { Task { await browse.edit(find, leaf.index) } }
    Button("Recreate…", systemImage: "arrow.clockwise") { Task { await browse.recreate(find, leaf.index) } }
    Button("Details", systemImage: "info.circle") { details.toggle() }
  }

  private func step(_ by: Int) -> KeyPress.Result {
    guard let current, let next = beside(current, by) else { return .ignored }
    self.current = next.id
    return .handled
  }

  private func act(_ run: (Find) -> Void) -> KeyPress.Result {
    guard let leaf else { return .ignored }
    run(leaf.find)
    return .handled
  }

  /// Shows what took a find's place once it is hidden or unliked, or closes with the last.
  private func moveOn(_ list: FindList) {
    guard let current, list.index(of: current.find) == nil else {
      if let current, let at = list.index(of: current.find) { place = at }
      return
    }
    guard list.state != .loading || !list.items.isEmpty else { return }
    if let next = list.items.dropFirst(place).first(where: { !$0.pictures.isEmpty }) ?? list.items.prefix(place).last(where: { !$0.pictures.isEmpty }) {
      self.current = .init(find: next.id, index: 0)
    } else if list.items.isEmpty, list.state == .done || list.state == .ready {
      dismiss()
    }
  }

  /// Reads the prompt a picture's own file or its post's page shares, once it has stayed in view.
  private func fill() async {
    guard let leaf, (try? await Task.sleep(for: .milliseconds(350))) != nil else { return }
    let full = await browse.filled(leaf.find, leaf.index)
    if !Task.isCancelled, full != leaf.find { list.update(full) }
  }
}

/// A picture to zoom, or a clip with its sound.
struct FindPageView: View {
  let leaf: FindLeaf
  let showing: Bool
  let tap: () -> Void
  let zoom: () -> Void

  var body: some View {
    if leaf.picture.video {
      FindPlayer(picture: leaf.picture, label: leaf.find.label, showing: showing)
    } else {
      FindImage(picture: leaf.picture, label: leaf.find.label, showing: showing, tap: tap, zoom: zoom)
    }
  }
}

/// A picture that zooms: its tile first, then sharp for the screen, then sharper once zoomed in.
private struct FindImage: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale
  let picture: FindPicture
  let label: String
  let showing: Bool
  let tap: () -> Void
  let zoom: () -> Void

  private struct Need: Equatable {
    let picture: FindPicture
    let size: CGSize
    let close: Bool
  }

  @State private var size = CGSize.zero
  @State private var image: CGImage?
  @State private var close = false
  @State private var failed = false

  var body: some View {
    let ratio = image.map { Double($0.width) / Double($0.height) } ?? session.browse.ratio(picture)
    ZoomView(image: image, ratio: ratio, resets: !showing, tap: tap) {
      close = true
      zoom()
    }
    .overlay {
      if image == nil { if failed { Image(systemName: "photo.badge.exclamationmark").font(.largeTitle).foregroundStyle(.secondary) } else { ProgressView() } }
    }
    .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
    .task(id: Need(picture: picture, size: size, close: close && showing)) { await load() }
    .onChange(of: showing) { if !showing { close = false } }
    .accessibilityElement()
    .accessibilityLabel(picture.caption ?? label)
    .accessibilityAddTraits(.isImage)
    .accessibilityAction(.default, tap)
  }

  private func load() async {
    guard size != .zero else { return }
    let images = session.account.images
    let more = close && showing ? 3.0 : 1
    let pixels = CGSize(width: size.width * scale * more, height: size.height * scale * more)
    if image == nil {
      let tile = ImageRequest(address: picture.thumbnail, pixels: CGSize(width: 768, height: 768), fill: false)
      image = images.cached(ImageRequest(address: picture.full, pixels: pixels, fill: false)) ?? images.cached(tile)
      if image == nil { image = try? await images.image(tile) }
    }
    do {
      image = try await images.image(ImageRequest(address: picture.full, pixels: pixels, fill: false))
      failed = false
    } catch is CancellationError {
    } catch {
      failed = image == nil
    }
  }
}

/// A clip going round with its sound, played by the system's player while its page shows.
private struct FindPlayer: View {
  @Environment(Session.self) private var session
  let picture: FindPicture
  let label: String
  let showing: Bool

  @State private var player: AVQueuePlayer?
  @State private var looper: AVPlayerLooper?
  @State private var size = CGSize.zero

  var body: some View {
    let ratio = session.browse.ratio(picture)
    let width = min(size.width, size.height * ratio)
    ZStack {
      if size != .zero { RemoteImage(address: picture.thumbnail, size: CGSize(width: width, height: width / ratio)) }
      if let player { VideoPlayer(player: player) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
    .task(id: showing) { showing ? play() : stop() }
    .onDisappear(perform: stop)
    .accessibilityLabel(label)
  }

  private func play() {
    guard player == nil, let address = picture.stream ?? picture.clip, let asset = session.clip(address) else { return }
    let queue = AVQueuePlayer()
    looper = AVPlayerLooper(player: queue, templateItem: AVPlayerItem(asset: asset))
    player = queue
    queue.play()
  }

  private func stop() {
    player?.pause()
    looper?.disableLooping()
    (looper, player) = (nil, nil)
  }
}
