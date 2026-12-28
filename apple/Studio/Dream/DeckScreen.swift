import StudioKit
import SwiftUI

/// Dream: its deck to judge, with what it is doing and everything it draws on under Status.
struct DeckScreen: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.displayScale) private var scale
  @Environment(\.zoomSpace) private var space
  @Environment(\.scenePhase) private var phase
  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
  #endif

  enum Over: Identifiable {
    case filters, morning, status
    var id: Self { self }
  }

  @State private var motion = StackMotion()
  @State private var clips: [Int: Clip] = [:]
  @State private var stage = CGSize.zero
  @State private var box = CGSize.zero
  /// How much of the screen's foot the tabs take.
  @State private var foot = 0.0
  @State private var words = 0.0
  /// How much of its top the bar takes.
  @State private var head = 0.0
  @State private var full = false
  @State private var original = false
  @State private var details = false
  @State private var over: Over?
  @State private var showing = false
  @State private var bursts = 0
  @State private var burstAt = CGPoint.zero
  @FocusState private var focused: Bool

  /// Whether details stand beside the deck rather than over it.
  private var wide: Bool {
    #if os(iOS)
      sizeClass == .regular
    #else
      true
    #endif
  }

  private var dream: Dream { session.dream }
  private var deck: Deck { dream.deck }
  private var top: DeckEntry? { deck.entries.first }
  private var parent: StoreMedia? { top?.card.axis == nil ? top?.card.parent : nil }
  private var onOriginal: Bool { original && parent != nil }
  private var shown: StoreMedia? { onOriginal ? parent : top?.media }

  var body: some View {
    HStack(spacing: 0) {
      deckAndBar
      #if os(iOS)
        // The system's inspector keeps room for a bar that Full Screen hid.
        if wide, details, !full {
          Divider().ignoresSafeArea()
          beside.frame(width: 340).transition(calm ? .opacity : .move(edge: .trailing))
        }
      #endif
    }
    .background { if full { Color.black.ignoresSafeArea() } }
    .onGeometryChange(for: CGSize.self) { window in
      let edges = window.safeAreaInsets
      return CGSize(
        width: window.size.width + edges.leading + edges.trailing, height: window.size.height + edges.top + edges.bottom)
    } action: {
      stage = $0
    }
    .onGeometryChange(for: Double.self) { $0.safeAreaInsets.bottom } action: { foot = $0 }
    .onGeometryChange(for: Double.self) { $0.safeAreaInsets.top } action: { head = $0 }
    .navigationTitle("Dream")
    .toolbar { DeckToolbar(dream: dream, wide: wide, empty: top == nil, over: $over) }
    #if os(macOS)
      .inspector(isPresented: $details) { inspector }
    #else
      .toolbar(removing: wide ? .title : nil)
      .moves(with: details)
      .sheet(isPresented: Binding { details && !wide } set: { details = $0 }) {
        inspector.drawer().environment(session).environment(router)
      }
      // What details lead to opens under them.
      .onChange(of: router[.dream].count) { if !wide { details = false } }
      .onChange(of: router.sheet == nil) { if !wide { details = false } }
      .navigationBarTitleDisplayMode(.inline)
      .toolbarVisibility(full ? .hidden : .automatic, for: .navigationBar, .tabBar)
      .statusBarHidden(full)
      .persistentSystemOverlays(full ? .hidden : .automatic)
    #endif
    .sheet(item: $over) { over in
      Group {
        switch over {
        case .filters: DeckFilters(deck: deck)
        case .morning: MorningPicks(dream: dream).calmed()
        case .status: StatusView(dream: dream) { self.over = .morning }
        }
      }
      .environment(session)
      .environment(router)
    }
    .modifier(DeckKeys(focused: $focused, act: act))
    .undoes("Verdict", last: top?.id, when: deck.canUndo, undo: undo)
    .sensoryFeedback(.thrown, trigger: bursts)
    .follows(dream.state)
    .follows(dream.count)
    .follows(dream.morning)
    .follows(dream.inbox)
    .follows(dream.projects)
    .follows(deck.page)
    .task { if dream.tastes { await dream.taste.follow() } }
    .task(id: ahead) { await prepare() }
    .task(id: playing) { play() }
    #if MEASURE && os(macOS)
      .task { await DeckMeter.run(deck, motion) { judge($0) } }
    #endif
    .onChange(of: top?.id) { original = false }
    .onChange(of: deck.sent) {
      guard let entry = deck.sent else { return }
      deck.sent = nil
      if entry.id == top?.id { fling(entry, .accept, .zero) } else { deck.judge(entry, .accept) }
    }
    .onChange(of: full) { router.immersed = full }
    .onAppear {
      showing = true
      focused = true
      let session = session
      Task { _ = try? await session.send(API.postDreamVisit()) }
    }
    .onDisappear {
      showing = false
      full = false
      router.immersed = false
      clips.values.forEach { $0.close() }
      clips = [:]
    }
  }

  // MARK: The cards

  /// The cards fill the screen, with their words and one bar over the foot.
  private var deckAndBar: some View {
    ZStack(alignment: .bottom) {
      cards
      if !full, let top {
        VStack(spacing: 0) {
          CardWords(
            entry: top, parent: onOriginal ? parent : nil, original: $original, clip: shown.flatMap { clips[$0.id] }, motion: motion,
            details: { details.toggle() }, fill: { fill(true) }
          )
          .onGeometryChange(for: Double.self) { $0.size.height } action: { words = $0 }
          .padding(.bottom, beneath)
          .modifier(HidesWhileMoving(motion: motion))
          DeckBar(
            motion: motion, entry: top, original: onOriginal ? parent : nil, held: held, status: { over = .status }, undo: undo,
            judge: judge, rate: rate, create: create)
        }
        .padding(.bottom, 8)
        .background {
          VStack(spacing: 0) {
            LinearGradient(colors: [.clear, .black.opacity(0.6)], startPoint: .top, endPoint: .bottom).frame(height: words + 48)
            Color.black.opacity(0.6)
          }
          .padding(.top, -48)
          .ignoresSafeArea(edges: wide ? .bottom : [.bottom, .horizontal])
          .allowsHitTesting(false)
        }
        .transition(.opacity)
      }
    }
  }

  /// The room between the words and the bar: the words stand straight under a wide picture, and over a tall one's foot.
  private var beneath: Double {
    guard let ratio = shown?.ratio, ratio > 0 else { return 8 }
    let room = box.height - foot
    let below = (room - min(room, box.width / ratio)) / 2
    // The bar, and 8 pt under it and over the words.
    return max(8, below - words - 72)
  }

  private var cards: some View {
    CardStack(entries: deck.entries, motion: motion, locked: held || onOriginal, judge: fling) {
      details = true
    } zoom: { _ in
      zoom()
    } face: { entry, isTop in
      CardFace(
        entry: entry, stage: stage, clip: entry.media.flatMap { clips[$0.id] }, original: isTop && onOriginal,
        originalClip: entry.card.parent.flatMap { clips[$0.id] }, full: full, foot: full ? 0 : foot + (entry.card.character == nil ? 0 : words + 72), head: head)
        .opensViewer((isTop ? shown : entry.media)?.id ?? 0, in: space)
    }
    // With nothing left the stack has no size of its own to say so in.
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    // On the cards alone, so the buttons over them keep their own taps.
    .gesture(
      SpatialTapGesture(count: 2).onEnded { mark(at: $0.location) }
        .exclusively(before: TapGesture().onEnded { if top != nil { fill(!full) } })
    )
    .overlay { if top == nil { DeckEmpty(dream: dream, undo: undo) } }
    .background { PullHaptics(motion: motion) }
    .overlay { LikeBurst(count: bursts, at: burstAt) }
    .onGeometryChange(for: CGSize.self) { $0.size } action: { box = $0 }
    // Beside a sidebar or details, up to them.
    .ignoresSafeArea(edges: full || !wide ? .all : .vertical)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("deck")
    .accessibilityAction(named: "Accept") { judge(.accept) }
    .accessibilityAction(named: "Like") { judge(.like) }
    .accessibilityAction(named: "Dislike") { judge(.dislike) }
    .accessibilityAction(named: "Undo") { undo() }
    .accessibilityAction(.escape) { fill(false) }
  }

  @ViewBuilder private var about: some View {
    if let top { CardDetails(entry: top, original: onOriginal ? parent : nil) { item in open(item) }.id(top.id) }
  }

  #if os(iOS)
    /// Details beside the card. A bar of their own would stand under the screen's.
    private var beside: some View {
      about
        // Create floats over the corner.
        .contentMargins(.bottom, 96, for: .scrollContent)
        .safeAreaBar(edge: .top) {
          HStack {
            Text("Details").font(.headline).accessibilityAddTraits(.isHeader)
            Spacer()
            Button("Done") { details = false }.fontWeight(.semibold).frame(minHeight: 44)
          }
          .padding(.horizontal, 16)
        }
    }
  #endif

  @ViewBuilder private var inspector: some View {
    if top != nil {
      #if os(macOS)
        about.inspectorColumnWidth(min: 300, ideal: 360, max: 460)
      #else
        NavigationStack {
          about
            .drawerGround()
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { details = false } } }
        }
      #endif
    }
  }

  private var held: Bool { top.map(deck.holds) ?? false }

  // MARK: Judging

  private func judge(_ verdict: Verdict, _ reason: DislikeReason? = nil) {
    guard let top, !onOriginal, !held else { return }
    motion.fling(top, verdict, in: box, calm: calm) { deck.judge(top, verdict, reason: reason) }
  }

  private func fling(_ entry: DeckEntry, _ verdict: Verdict, _ velocity: CGSize) {
    motion.fling(entry, verdict, in: box, velocity: velocity, calm: calm) { deck.judge(entry, verdict) }
  }

  private func undo() {
    guard deck.canUndo else { return }
    withMotion { deck.undo() }
  }

  /// Like and Dislike rate the original itself while it shows.
  private func rate(_ rating: GalleryQuery.Rating) { if let parent, onOriginal { session.rate(parent, rating) } }

  private func mark(at point: CGPoint) {
    guard let top else { return }
    let on: Bool
    if onOriginal, let parent {
      on = !parent.liked
      rate(.star)
    } else {
      on = !deck.liked.contains(top.id)
      deck.toggleLiked(top)
    }
    if on {
      burstAt = point
      bursts += 1
    }
  }

  private func fill(_ on: Bool) { withAnimation(calm ? nil : .smooth(duration: 0.3)) { full = on } }

  private func zoom() { if let shown, shown.kind == "image" { open(shown) } }

  private func open(_ item: StoreMedia) {
    guard router[.dream].last.map({ if case .item = $0 { false } else { true } }) ?? true else { return }
    details = false
    router.open(.item(ItemRoute(id: item.id)))
  }

  /// A result's card is accepted once something made of it is on its way.
  private func create(_ mode: ChangeMode) {
    guard let shown else { return }
    deck.changing = onOriginal ? nil : top
    router.sheet = .change([shown.id], mode)
  }

  /// Upscales at the model and size last chosen.
  private func upscale() {
    let preferences = session.catalogue.preferences
    guard let shown else { return }
    let engines = session.upscalers(for: shown)
    guard let engine = engines.first(where: { $0.id == preferences?.upscaleEngine }) ?? engines.first else { return }
    Task { await session.upscale([shown], with: engine, to: UpscaleSize(preferences?.upscaleSize)) }
  }

  private func side(_ by: Int) -> Bool {
    guard let top, top.card.axis != nil else { return false }
    let sides = dream.sides(of: top.card)
    guard var index = sides.firstIndex(where: { $0.id == top.media?.id }) else { return false }
    index += by
    while sides.indices.contains(index) {
      if !sides[index].judged {
        deck.show(sides[index].id, of: top.card)
        return true
      }
      index += by
    }
    return true
  }

  private func act(_ key: DeckKeys.Key) -> Bool {
    // The menu bar's keys reach under what is open over the deck.
    guard router.sheet == nil, over == nil else { return false }
    switch key {
    case .accept: judge(.accept)
    case .like: onOriginal ? rate(.star) : judge(.like)
    case .dislike: onOriginal ? rate(.hide) : judge(.dislike)
    case .undo: undo()
    case .upscale: upscale()
    case .full: if top != nil { fill(!full) }
    case .leave:
      guard full else { return false }
      fill(false)
    case .details: if top != nil { details.toggle() }
    case .zoom: zoom()
    case .before: return side(-1)
    case .after: return side(1)
    }
    return true
  }

  // MARK: Loading ahead

  /// The cards on screen and the next few, whose pictures are decoded before they come up.
  private struct Ahead: Equatable {
    var ids: [Int]
    var stage: CGSize
    var showing: Bool
  }

  private var ahead: Ahead {
    Ahead(ids: deck.entries.prefix(Deck.depth + 8).map(\.id), stage: stage, showing: showing)
  }

  private func prepare() async {
    guard showing, stage != .zero else { return }
    let next = deck.entries.prefix(Deck.depth + 8)
    let pictures = next.flatMap { [$0.media, $0.card.axis == nil ? $0.card.parent : nil].compactMap(\.self) }
    let requests = pictures.map { DeckPicture.request($0, stage: stage, scale: scale) }
    async let pictured: Void = session.account.images.prefetch(requests)
    // Making a player takes a moment, so it waits until no card moves.
    await still()
    if !Task.isCancelled {
      let wanted = next.prefix(3).enumerated().flatMap { index, entry in
        [entry.media, index == 0 && entry.card.axis == nil ? entry.card.parent : nil].compactMap(\.self).filter { $0.kind == "video" }
      }
      for (id, clip) in clips where !wanted.contains(where: { $0.id == id }) {
        clip.close()
        clips[id] = nil
      }
      for item in wanted where clips[item.id] == nil {
        clips[item.id] = Clip(item, client: session.account.client)
        await still()
        if Task.isCancelled { break }
      }
    }
    await pictured
  }

  private func still() async {
    repeat { try? await Task.sleep(for: .milliseconds(80)) } while motion.moving && !Task.isCancelled
  }

  private struct Playing: Equatable {
    var item: Int?
    var loaded: Bool
    var active: Bool
  }

  private var playing: Playing {
    Playing(
      item: shown?.id, loaded: shown.map { clips[$0.id] != nil } ?? false,
      active: showing && phase == .active && over == nil && router.sheet == nil)
  }

  private func play() {
    for (id, clip) in clips where id != playing.item || !playing.active { clip.pause() }
    guard playing.active, let shown else { return }
    if !onOriginal { deck.show(shown) }
    clips[shown.id]?.play(from: true)
  }
}

/// What a card shows and what made it, which open its details, over its picture's foot, with what to compare it with
/// and a clip's controls above. The words never change height, so nothing jumps.
private struct CardWords: View {
  @Environment(Session.self) private var session
  let entry: DeckEntry
  let parent: StoreMedia?
  @Binding var original: Bool
  let clip: Clip?
  let motion: StackMotion
  let details: () -> Void
  let fill: () -> Void

  var body: some View {
    VStack(spacing: 8) {
      ZStack(alignment: .topLeading) {
        if let clip { ClipControls(clip: clip, motion: motion) }
        // Clear of a clip's buttons.
        choice.padding(.trailing, clip == nil ? 0 : 104)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 8) {
        Button(action: details) {
          VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.headline).lineLimit(1)
            Label(caption, systemImage: entry.card.mix.symbol).font(.footnote).opacity(0.85).lineLimit(1).monospacedDigit()
          }
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.white)
        .shadow(color: .black.opacity(0.5), radius: 3)
        .accessibilityLabel("Details")
        .accessibilityValue("\(title), \(caption)")
        .accessibilityHint(entry.card.mix.title)
        Button("Full Screen", systemImage: "arrow.up.left.and.arrow.down.right", action: fill).buttonStyle(CornerButton())
      }
    }
    .padding(.horizontal, 16)
    .frame(maxWidth: 640)
    // Their details say it all, however large; here they leave the picture its room.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  private var title: String {
    if let parent { return parent.title.isEmpty ? PlainPrompt.title(parent.prompt) : parent.title }
    let text = session.dream.heading(entry)
    return text.isEmpty ? " " : text
  }

  private var caption: String {
    let text = parent.map(session.dream.caption(original:)) ?? session.dream.caption(entry)
    return text.isEmpty ? " " : text
  }

  @ViewBuilder private var choice: some View {
    if let axis = entry.card.axisName, entry.several {
      SideStrip(sides: session.dream.sides(of: entry.card), chosen: entry.media?.id) { session.dream.deck.show($0, of: entry.card) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(axis) Sides")
    } else if entry.card.axis == nil, entry.card.parent != nil {
      Button(original ? "Original" : "Current") { original.toggle() }
        .buttonStyle(CornerPill())
        .accessibilityHint("Switches between the result and what it was made from")
    }
  }
}

/// A comparison's sides, small, to look at one after another.
private struct SideStrip: View {
  let sides: [CardSide]
  let chosen: Int?
  let show: (Int) -> Void

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(sides) { side in
          Button { show(side.id) } label: {
            MediaTile(item: side.media, size: CGSize(width: 44, height: 44)).equatable()
              .opacity(side.judged ? 0.4 : 1)
              .overlay { if side.judged { Image(systemName: "checkmark").font(.footnote.bold()).foregroundStyle(.white) } }
              .clipShape(.thumbnail)
              .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.white, lineWidth: side.id == chosen ? 3 : 0) }
              .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .disabled(side.judged)
          .help(side.label)
          .accessibilityLabel(side.label)
          .accessibilityValue(side.judged ? "Judged" : side.detail)
          .accessibilityAddTraits(side.id == chosen ? .isSelected : [])
        }
      }
    }
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    .shadow(color: .black.opacity(0.4), radius: 3)
  }
}

/// The words belong to a card at rest, so they fade as it leaves its place.
private struct HidesWhileMoving: ViewModifier {
  let motion: StackMotion

  func body(content: Content) -> some View {
    content.opacity(motion.moving ? 0 : 1).animation(.easeOut(duration: 0.12), value: motion.moving)
  }
}

struct CornerPill: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline.weight(.semibold))
      .foregroundStyle(.white)
      .lineLimit(1)
      .padding(.horizontal, 16)
      .frame(minWidth: 44, minHeight: 44)
      .contentShape(.capsule)
      .glassEffect(.regular.interactive().tint(.black.opacity(0.25)), in: .capsule)
      .environment(\.colorScheme, .dark)
  }
}

/// A tick as a pull reaches its verdict, and another as it falls short again.
private struct PullHaptics: View {
  let motion: StackMotion

  var body: some View {
    Color.clear.sensoryFeedback(.toggled, trigger: motion.ripe)
  }
}

/// A thumb that pops where a double tap marked a result to like.
private struct LikeBurst: View {
  @Environment(\.accessibilityReduceMotion) private var calm
  let count: Int
  let at: CGPoint

  var body: some View {
    Image(systemName: "hand.thumbsup.fill")
      .font(.system(size: 72))
      .foregroundStyle(.green)
      .shadow(radius: 6)
      .phaseAnimator([0, 1, 2], trigger: count) { view, phase in
        view.scaleEffect(calm || phase == 1 ? 1 : 0.4).opacity(phase == 1 ? 1 : 0)
      } animation: { $0 == 1 ? (calm ? .easeOut(duration: 0.15) : .bouncy(duration: 0.25)) : .easeOut(duration: 0.3) }
      .position(at)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }
}

/// The deck's keys, heard while nothing else is being typed in.
struct DeckKeys: ViewModifier {
  enum Key { case accept, like, dislike, undo, upscale, full, leave, details, zoom, before, after }

  let focused: FocusState<Bool>.Binding
  let act: (Key) -> Bool
  @State private var actions = DeckActions()

  private static let keys: [KeyEquivalent: Key] = [
    "a": .accept, "f": .like, "d": .dislike, "z": .undo, "u": .upscale, "c": .full, .escape: .leave, .upArrow: .details, "+": .zoom,
    "=": .zoom, .leftArrow: .before, .rightArrow: .after,
  ]

  func body(content: Content) -> some View {
    actions.act = { _ = act($0) }
    #if os(iOS)
      // Held as shortcuts, so a keyboard works without the deck asking for one on screen.
      return content.background {
        ForEach(Array(Self.keys), id: \.key) { key, meaning in
          Button("") { _ = act(meaning) }.keyboardShortcut(key, modifiers: key == "+" ? .shift : [])
        }
        .opacity(0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      }
      .focusedSceneValue(\.dreamDeck, actions)
    #else
      return content
        .focusable()
        .focused(focused)
        .focusEffectDisabled()
        .focusedValue(\.dreamDeck, focused.wrappedValue ? actions : nil)
        .onKeyPress(keys: Set(Self.keys.keys)) { press in
          guard press.modifiers.isDisjoint(with: [.command, .control, .option]), let key = Self.keys[press.key] else { return .ignored }
          return act(key) ? .handled : .ignored
        }
    #endif
  }
}

/// An empty deck: no matches, nothing left with when more comes, or a wait.
private struct DeckEmpty: View {
  let dream: Dream
  let undo: () -> Void

  var body: some View {
    let deck = dream.deck
    let video = deck.view.kind == "video"
    if !deck.loaded || (deck.view.filtered == 0 && deck.ready(deck.view.kind) > 0) {
      if let failure = deck.page.failure {
        LoadFailure(message: failure) { await deck.page.reload() }
      } else {
        ProgressView("Loading Dream")
      }
    } else if deck.view.filtered > 0 {
      ContentUnavailableView {
        Label("No Matches", systemImage: "line.3.horizontal.decrease")
      } actions: {
        Button("Clear Filters") { deck.view.clear() }.buttonStyle(.bordered)
        takeBack
      }
    } else {
      let other = video ? "image" : "video"
      ContentUnavailableView {
        Label(video ? "No More Videos" : "No More Images", systemImage: "moon.stars")
      } description: {
        if let hint { Text(hint) }
      } actions: {
        if deck.ready(other) > 0 {
          Button("Show \(counted(deck.ready(other), video ? "Image" : "Video"))") { deck.view.kind = other }.buttonStyle(.bordered)
        }
        takeBack
      }
    }
  }

  /// The last verdict can still be a mistake.
  @ViewBuilder private var takeBack: some View {
    if dream.deck.canUndo { Button(.undo, perform: undo).buttonStyle(.bordered) }
  }

  private var hint: String? {
    guard let state = dream.state.value, !state.paused else { return nil }
    let today = dream.deck.view.kind == "video" ? state.video : state.image
    guard today.limit > 0, today.used >= today.limit, let at = Date(studio: state.resetsAt) else { return nil }
    return "Today's limit is reached. More from \(at.formatted(date: .omitted, time: .shortened))."
  }
}
