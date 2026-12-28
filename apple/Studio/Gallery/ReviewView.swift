import StudioKit
import SwiftUI

/// Review: the gallery's unrated items as a deck, thrown right to skip, left to dislike and down to like.
struct ReviewView: View {
  @Environment(Session.self) private var session
  let query: GalleryQuery
  @State private var deck: GalleryDeck?

  var body: some View {
    Group { if let deck { ReviewScreen(deck: deck) } else { ProgressView() } }
      .task {
        guard deck == nil else { return }
        let made = GalleryDeck(query: query.toReview(), session: session)
        deck = made
        await made.deal()
      }
  }
}

private struct ReviewScreen: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.displayScale) private var scale
  @Environment(\.scenePhase) private var phase
  @Bindable var deck: GalleryDeck

  @State private var motion = StackMotion()
  @State private var clips: [Int: Clip] = [:]
  @State private var stage = CGSize.zero
  @State private var box = CGSize.zero
  @State private var details = false
  @State private var filtering = false
  @State private var showing = false
  @State private var marking: Marking?
  @FocusState private var focused: Bool

  private var top: StoreMedia? { deck.items.first }

  var body: some View {
    VStack(spacing: 0) {
      cards
      if let top {
        ItemBar(item: top, actions: [.edit, .animate, .recreate, .upscale, .collect, .share]).padding(.horizontal, 12).padding(.top, 10)
      }
      verdicts.padding(.vertical, 10)
    }
    .onGeometryChange(for: CGSize.self) { $0.size } action: { stage = $0 }
    .navigationTitle(deck.query.view == .all ? "Review" : "Review \(deck.query.view.title)")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .navigationSubtitle(remaining)
      .toolbarVisibility(.hidden, for: .tabBar)
    #else
      .navigationSubtitle(remaining)
    #endif
    .toolbar { toolbar }
    .inspector(isPresented: $details) {
      if let top {
        DetailsView(item: top)
          .id(top.id)
          .presentationDetents([.medium, .large])
          .presentationBackgroundInteraction(.enabled(upThrough: .medium))
          #if os(iOS)
            .presentationBackground(Color(.systemGroupedBackground))
          #endif
      }
    }
    .sheet(isPresented: $filtering) { FilterView(query: $deck.query).readableSheet().environment(session) }
    .confirmationDialog(marking?.title ?? "", isPresented: $marking.presence(), titleVisibility: .visible, presenting: marking) { what in
      Button("Mark Viewed") { what.run(on: deck) }
    } message: { Text($0.says) }
    .modifier(DeckKeys(focused: $focused, act: act))
    .onStudioEvent { deck.receive($0) }
    .task(id: Ahead(ids: deck.items.prefix(10).map(\.id), stage: stage)) { await prepare() }
    .task(id: Playing(item: top?.id, loaded: top.map { clips[$0.id] != nil } ?? false, active: showing && phase == .active && router.sheet == nil)) { play() }
    .onAppear {
      showing = true
      focused = true
      router.immersed = true
    }
    .onDisappear {
      showing = false
      router.immersed = false
      clips.values.forEach { $0.close() }
      clips = [:]
    }
  }

  private var remaining: String { deck.left.map { $0 > 0 ? "\($0.formatted()) Left" : "" } ?? "" }

  private var cards: some View {
    CardStack(entries: deck.items, motion: motion, locked: false, keeps: "Skipped.", judge: fling) {
      details = true
    } face: { item, isTop in
      ReviewFace(item: item, stage: stage, clip: clips[item.id], showing: isTop && showing)
    }
    // With nothing left the stack has no size of its own to say so in.
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onTapGesture { if let top { router.open(.item(ItemRoute(id: top.id))) } }
    .overlay { if top == nil { empty } }
    .overlay(alignment: .bottom) { if let clip = top.flatMap({ clips[$0.id] }) { ClipControls(clip: clip, motion: motion) } }
    .onGeometryChange(for: CGSize.self) { $0.size } action: { box = $0 }
    .padding(.horizontal, 12)
    .frame(maxWidth: 1100)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("review")
    .accessibilityAction(named: "Skip") { judge(.accept) }
    .accessibilityAction(named: "Like") { judge(.like) }
    .accessibilityAction(named: "Dislike") { judge(.dislike) }
    .accessibilityAction(named: "Undo") { undo() }
  }

  @ViewBuilder private var empty: some View {
    if let failure = deck.failure {
      LoadFailure(message: failure) { await deck.deal() }
    } else if !deck.loaded {
      ProgressView()
    } else if deck.query.filters > 0 {
      ContentUnavailableView {
        Label("No Matches", systemImage: "line.3.horizontal.decrease")
      } actions: {
        Button("Clear Filters") { deck.query = deck.query.cleared() }.buttonStyle(.bordered)
      }
    } else {
      ContentUnavailableView("All Caught Up", systemImage: "checkmark.circle", description: Text("New results show here until you rate or skip them."))
    }
  }

  private var verdicts: some View {
    GlassEffectContainer(spacing: 10) {
      HStack(spacing: 10) {
        Button("Undo", systemImage: "arrow.uturn.backward", action: undo)
          .buttonStyle(BarButton())
          .disabled(!deck.canUndo)
          .help("Undo (Z)")
          .padding(.trailing, 14)
        verdict("Dislike", "hand.thumbsdown", .dislike, .red, "Dislike (D)")
        verdict("Like", "hand.thumbsup", .like, .green, "Like (F)")
        verdict("Skip", "arrow.right", .accept, .orange, "Skip (A)")
      }
    }
    .accessibilityElement(children: .contain)
  }

  private func verdict(_ title: String, _ symbol: String, _ verdict: Verdict, _ color: Color, _ help: String) -> some View {
    Button(title, systemImage: symbol) { judge(verdict) }
      .buttonStyle(BarButton(light: verdict, motion: motion, color: color))
      .disabled(top == nil)
      .help(help)
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      if deck.narrow {
        Button("Mark Rest Viewed", systemImage: "checkmark.rectangle.stack") { deck.mark() }.disabled(top == nil || deck.marking)
      } else {
        Menu("Mark Viewed", systemImage: "checkmark.rectangle.stack") {
          Section("Mark Older Viewed") {
            if let top { Button("Older Than Current Card") { marking = .older(than: top.made, keeping: top.id, "this card") } }
            ForEach([1, 7, 30], id: \.self) { days in
              let name = days == 1 ? "1 Day" : "\(days) Days"
              Button("Older Than \(name)") { marking = .older(than: .now.addingTimeInterval(-86_400 * Double(days)), keeping: nil, name.lowercased()) }
            }
          }
          Button("Mark All Viewed") { marking = .all }
        }
        .disabled(deck.marking)
      }
      Menu("Sort", systemImage: "arrow.up.arrow.down") {
        Picker("Sort", selection: Binding { deck.query.sort } set: { sort in
          var next = deck.query
          (next.sort, next.seed) = (sort, Int.random(in: 1..<1_000_000))
          deck.query = next
        }) {
          ForEach([GalleryQuery.Sort.newest, .oldest, .best, .shuffle]) { Text($0.title) }
        }
        .pickerStyle(.inline)
      }
      Button("Filters", systemImage: "line.3.horizontal.decrease") { filtering = true }.badge(deck.query.filters)
      Button("Details", systemImage: "info.circle") { details.toggle() }.disabled(top == nil)
    }
  }

  private enum Marking {
    case all
    case older(than: Date, keeping: Int?, String)

    var title: String { if case .all = self { "Mark All Viewed" } else { "Mark Older Viewed" } }

    var says: String {
      switch self {
      case .all: "All matching items in the current review filter will be marked viewed and reviewed."
      case .older(_, _, let name): "Items older than \(name) in the current review filter will be marked viewed and reviewed."
      }
    }

    @MainActor func run(on deck: GalleryDeck) {
      switch self {
      case .all: deck.mark()
      case .older(let moment, let kept, _): deck.mark(olderThan: moment, keeping: kept)
      }
    }
  }

  // MARK: Judging

  private func judge(_ verdict: Verdict) {
    guard let top else { return }
    motion.fling(top, verdict, in: box, calm: calm) { deck.judge(top, verdict) }
  }

  private func fling(_ item: StoreMedia, _ verdict: Verdict, _ velocity: Double) {
    motion.fling(item, verdict, in: box, velocity: velocity, calm: calm) { deck.judge(item, verdict) }
  }

  private func undo() { if deck.canUndo { withAnimation(calm ? nil : .snappy) { deck.undo() } } }

  private func act(_ key: DeckKeys.Key) -> Bool {
    switch key {
    case .accept, .after: judge(.accept)
    case .like: judge(.like)
    case .dislike: judge(.dislike)
    case .undo, .before: undo()
    case .details: details.toggle()
    case .full, .zoom: if let top { router.open(.item(ItemRoute(id: top.id))) }
    case .upscale, .leave: return false
    }
    return true
  }

  // MARK: Loading ahead

  private struct Ahead: Equatable {
    let ids: [Int]
    let stage: CGSize
  }

  private struct Playing: Equatable {
    let item: Int?
    let loaded, active: Bool
  }

  private func prepare() async {
    guard stage != .zero else { return }
    let next = deck.items.prefix(10)
    let pictures = next.filter { $0.kind != "audio" }.map { DeckPicture.request($0, stage: stage, scale: scale) }
    async let pictured: Void = session.account.images.prefetch(pictures)
    // Making a player takes a moment, so it waits until no card moves.
    repeat { try? await Task.sleep(for: .milliseconds(80)) } while motion.moving && !Task.isCancelled
    if !Task.isCancelled {
      let wanted = next.prefix(3).filter { $0.kind == "video" }
      for (id, clip) in clips where !wanted.contains(where: { $0.id == id }) {
        clip.close()
        clips[id] = nil
      }
      for item in wanted where clips[item.id] == nil { clips[item.id] = Clip(item, client: session.account.client) }
    }
    await pictured
  }

  private func play() {
    let active = showing && phase == .active && router.sheet == nil
    for (id, clip) in clips where id != top?.id || !active { clip.pause() }
    guard active, let top else { return }
    deck.show(top)
    clips[top.id]?.play(from: true)
  }
}

/// An item on a card: whole, over its own colours.
private struct ReviewFace: View {
  let item: StoreMedia
  let stage: CGSize
  let clip: Clip?
  let showing: Bool

  var body: some View {
    ZStack {
      if item.kind == "audio" {
        AudioPage(item: item, showing: showing) {}
      } else {
        if let blur = item.thumbhash.flatMap(ThumbHash.image) {
          Color.clear.overlay { Image(decorative: blur, scale: 1).resizable().aspectRatio(contentMode: .fill).opacity(0.55) }.clipped()
        }
        DeckPicture(item: item, stage: stage, fill: false)
        if let clip { ClipLayer(player: clip.player, fill: false) }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(.background.secondary)
    .clipShape(.rect(cornerRadius: 22))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(item.label)
  }
}

extension GalleryQuery {
  /// What Review deals of it: only what is unrated and unviewed, unless its filters say otherwise.
  func toReview() -> Self {
    var query = self
    query.reviewing = true
    query.rating = rating ?? .neutral
    query.viewed = viewed ?? false
    return query
  }
}
