import StudioKit
import SwiftUI

/// Deals a listing's unjudged pictures one at a time: right skips, left dislikes and down likes.
struct ReviewDeck: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @FocusState private var keyed: Bool
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.horizontalSizeClass) private var sizeClass
  let query: FindQuery

  @State private var deck = FindDeck()
  @State private var bare = false
  @State private var details = false

  private var browse: BrowseStore { session.browse }
  private var list: FindList { browse.list(query) }

  var body: some View {
    let list = list
    VStack(spacing: 0) {
      if deck.deals {
        if !bare { DeckHeading(deck: deck) { details = true } }
        GeometryReader { space in
          DeckCards(deck: deck, size: space.size, bare: bare, playing: !details, judge: judge)
            .contentShape(.rect)
            .gesture(drag(in: space.size))
            .simultaneousGesture(MagnifyGesture().onEnded { if $0.magnification > 1.15, let top = deck.top { zoom(top) } })
            .onTapGesture { withAnimation { bare.toggle() } }
        }
        .padding(bare ? 0 : 12)
        if !bare { actions }
      } else if list.state == .loading || list.state == .ready {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if case .failed(let message) = list.state {
        LoadFailure(message: message) { list.more() }
      } else {
        ContentUnavailableView {
          Label("All Caught Up", systemImage: "checkmark.circle")
        } actions: {
          if list.state == .paused { Button("Search More") { list.more() }.buttonStyle(.bordered) }
          if deck.undoable { Button("Undo", action: undo).buttonStyle(.bordered) }
        }
      }
    }
    .background(bare ? AnyShapeStyle(.black) : AnyShapeStyle(.background))
    .navigationTitle("Review")
    .inlineTitle()
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Undo", systemImage: "arrow.uturn.backward", action: undo).disabled(!deck.undoable)
        if deck.deals { Menu("More", systemImage: "ellipsis") { DeckMenu(deck: deck) } }
      }
    }
    #if os(iOS)
      .toolbarVisibility(bare ? .hidden : .visible, for: .navigationBar)
      .toolbarVisibility(.hidden, for: .tabBar)
      .statusBarHidden(bare)
    #endif
    .inspector(isPresented: $details) {
      if details, let top = deck.top {
        FindDetails(find: top)
          .contentMargins(.top, 20, for: .scrollContent)
          .presentationDetents([.medium, .large])
          .environment(session)
          .environment(session.router)
      }
    }
    .task { await list.load() }
    .onAppear { deck.fill(from: list, browse) }
    .onChange(of: list.items.count) { deck.fill(from: list, browse) }
    .background { DeckAhead(deck: deck) }
    .focusable()
    .focused($keyed)
    .focusEffectDisabled()
    .onAppear { keyed = true }
    .onChange(of: details) { if !details { keyed = true } }
    .onKeyPress(.rightArrow) { key(.skip) }
    .onKeyPress(.leftArrow) { key(.dislike) }
    .onKeyPress(.downArrow) { key(.like) }
    .onKeyPress("f") { key(.like) }
    .onKeyPress("x") { key(.dislike) }
    .onKeyPress("z") {
      undo()
      return .handled
    }
    .onKeyPress("i") {
      details.toggle()
      return .handled
    }
    .onKeyPress(.escape) {
      if bare { bare = false } else { dismiss() }
      return .handled
    }
  }

  /// Acts on whichever card is on top as it is pressed, so a deal leaves the bar alone.
  private var actions: some View {
    ActionBar {
      Button("Dislike", systemImage: "hand.thumbsdown") { _ = key(.dislike) }.tint(.red)
      Button("Like", systemImage: "hand.thumbsup") { _ = key(.like) }.tint(.green)
      Button("Skip", systemImage: "arrow.right") { _ = key(.skip) }.tint(.orange)
      if deck.still { Button("Animate", systemImage: "film") { top { await browse.animate($0) } } }
      Button("Edit", systemImage: "paintbrush") { top { await browse.edit($0) } }
      Button("Recreate", systemImage: "arrow.clockwise") { top { await browse.recreate($0) } }
    }
    .padding(12)
  }

  private func top(_ run: @escaping (Find) async -> Void) {
    if let top = deck.top { Task { await run(top) } }
  }

  // MARK: Judging

  private func drag(in space: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 12)
      .onChanged { value in
        if deck.motion.leaving != nil { return }
        if deck.motion.move == .zero { Meter.watch("Deck swipe") }
        deck.motion.drag(value.translation)
      }
      .onEnded { value in
        guard deck.motion.leaving == nil else { return }
        let thrown = value.predictedEndTranslation
        if thrown.height < -240, abs(thrown.width) < 160 {
          withAnimation(.snappy) { deck.motion.drag(.zero) }
          details = true
        } else if let top = deck.top, let verdict = DeckMotion.Verdict(thrown, past: min(space.width, 500) * 0.45) {
          judge(top, verdict)
        } else {
          withAnimation(.snappy) { deck.motion.drag(.zero) }
        }
      }
  }

  private func key(_ verdict: DeckMotion.Verdict) -> KeyPress.Result {
    guard let top = deck.top else { return .ignored }
    judge(top, verdict)
    return .handled
  }

  /// Sends the card off, then deals the next.
  private func judge(_ find: Find, _ verdict: DeckMotion.Verdict) {
    guard deck.motion.leaving == nil else { return }
    (deck.motion.leaving, deck.motion.verdict) = (verdict, verdict)
    withAnimation(still ? nil : .easeIn(duration: 0.2)) {
      switch verdict {
      case .skip: deck.motion.move = CGSize(width: 1000, height: deck.motion.move.height)
      case .dislike: deck.motion.move = CGSize(width: -1000, height: deck.motion.move.height)
      case .like: deck.motion.move = CGSize(width: deck.motion.move.width, height: 1200)
      }
    } completion: {
      deck.judged(find, verdict, from: list, browse)
      switch verdict {
      case .skip: break
      case .dislike: browse.hides(find.site).hide([find.hideables[0]], quiet: true)
      case .like: browse.toggleLike([find])
      }
    }
  }

  private func undo() {
    guard deck.motion.leaving == nil, let last = deck.undo(from: list, browse) else { return }
    switch last.verdict {
    case .skip: break
    case .dislike: browse.hides(last.find.site).show([last.find.hideables[0]])
    case .like:
      browse.toggleLike([last.find])
      browse.notice = nil
    }
  }

  private func zoom(_ find: Find) { session.router.open(.find(.viewer(query, find.id, index: 0))) }
}

/// What a deck has dealt and will. Each part of the screen reads only what it shows, so a card leaving
/// redraws the cards and their heading, not the bars around them.
@Observable private final class FindDeck {
  private(set) var cards: [Find] = []
  /// The top card, with what its page adds.
  private(set) var top: Find?
  /// The card the menu is for, set once it has come to rest: remaking a toolbar takes several frames.
  var settled: Find?
  private(set) var deals = false
  private(set) var still = false
  private(set) var undoable = false
  private(set) var count = 0
  let motion = DeckMotion()

  @ObservationIgnored private var past: [(find: Find, verdict: DeckMotion.Verdict)] = []
  @ObservationIgnored private var ids: Set<Find.ID> = []
  @ObservationIgnored private var revived: [Find] = []

  func fill(from list: FindList, _ browse: BrowseStore) {
    let back = Set(revived.map(\.id))
    let next =
      revived
      + list.items.lazy.filter { !$0.pictures.isEmpty && !self.ids.contains($0.id) && !back.contains($0.id) && !browse.liked($0) }.prefix(20)
    if next.map(\.id) != cards.map(\.id) { cards = next }
    if top?.id != next.first?.id { top = next.first }
    func set(_ key: ReferenceWritableKeyPath<FindDeck, Bool>, _ value: Bool) { if self[keyPath: key] != value { self[keyPath: key] = value } }
    set(\.deals, !next.isEmpty)
    set(\.still, next.first?.pictures.first?.video == false)
    set(\.undoable, !past.isEmpty)
    if count != past.count { count = past.count }
    if next.count < 15, list.state == .ready { list.more() }
  }

  func judged(_ find: Find, _ verdict: DeckMotion.Verdict, from list: FindList, _ browse: BrowseStore) {
    past.append((find, verdict))
    ids.insert(find.id)
    revived.removeAll { $0.id == find.id }
    motion.settle()
    fill(from: list, browse)
  }

  func undo(from list: FindList, _ browse: BrowseStore) -> (find: Find, verdict: DeckMotion.Verdict)? {
    guard let last = past.popLast() else { return nil }
    ids.remove(last.find.id)
    revived.insert(last.find, at: 0)
    withAnimation(.snappy) { fill(from: list, browse) }
    return last
  }

  func learned(_ find: Find) {
    guard top?.id == find.id else { return }
    if top != find { top = find }
    if settled != find { settled = find }
  }
}

private struct DeckHeading: View {
  let deck: FindDeck
  let open: () -> Void

  var body: some View {
    if let find = deck.top {
      Button(action: open) {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text(find.title).font(.headline).lineLimit(1)
            Text(find.byline).font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
          Spacer()
          Image(systemName: "info.circle").foregroundStyle(.secondary)
        }
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 16)
      .padding(.top, 8)
      .accessibilityHint("Shows details")
    }
  }
}

private struct DeckMenu: View {
  @Environment(Session.self) private var session
  let deck: FindDeck

  var body: some View {
    if let find = deck.settled {
      let rows = FindRows(session: session, finds: [find])
      let prompt: [MenuRow] = find.prompt == nil ? [] : [.button("Use Prompt", "text.quote") { Task { await session.browse.usePrompt(find) } }]
      MenuGroups(groups: [prompt, rows.keeping, rows.follows + rows.dislikesOthers, rows.source].filter { !$0.isEmpty }.map { MenuGroup(rows: $0) })
    }
  }
}

/// Readies the next cards, and reads the prompt the one on top shares, which teaches Taste.
private struct DeckAhead: View {
  @Environment(Session.self) private var session
  let deck: FindDeck

  var body: some View { Color.clear.task(id: deck.top?.id) { await deal() } }

  private func deal() async {
    guard (try? await Task.sleep(for: .milliseconds(400))) != nil, let top = deck.top else { return }
    deck.settled = top
    let ahead = deck.cards.dropFirst(1).prefix(5).map { ImageRequest(address: $0.pictures[0].full, pixels: CGSize(width: 1200, height: 1200)) }
    async let warmed: Void = session.account.images.prefetch(Array(ahead))
    let full = await session.browse.filled(top, 0)
    if !Task.isCancelled { deck.learned(full) }
    await warmed
  }
}

/// The top cards, the first under a finger.
private struct DeckCards: View {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityReduceMotion) private var still
  let deck: FindDeck
  let size: CGSize
  let bare: Bool
  let playing: Bool
  let judge: (Find, DeckMotion.Verdict) -> Void

  var body: some View {
    let next = deck.cards.dropFirst().first?.id
    ZStack {
      ForEach(deck.cards.prefix(3).reversed()) { find in
        let front = find.id == deck.cards.first?.id
        card(find, front: front)
          .modifier(Dealt(motion: deck.motion, place: front ? .top : find.id == next ? .next : .later, still: still))
          .allowsHitTesting(front)
          .accessibilityHidden(!front)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .sensoryFeedback(.selection, trigger: deck.count)
  }

  private func card(_ find: Find, front: Bool) -> some View {
    let picture = find.pictures[0]
    let ratio = session.browse.ratio(picture)
    let width = max(1, min(size.width, size.height * ratio))
    return RemoteImage(address: picture.full, size: CGSize(width: width, height: width / ratio), preview: picture.thumbnail)
      .overlay {
        if front, picture.video, playing, let asset = session.clip(picture.stream ?? picture.clip ?? "") { ClipView(asset: asset) }
      }
      .overlay(alignment: .top) { if front { Stamp(motion: deck.motion) } }
      .overlay(alignment: .bottomTrailing) {
        if find.pictures.count > 1 {
          Label("\(find.pictures.count)", systemImage: "square.on.square").labelStyle(.titleAndIcon).font(.caption.bold()).foregroundStyle(.white)
            .shadow(radius: 2).padding(12)
        }
      }
      .clipShape(.rect(cornerRadius: bare ? 0 : 20))
      .shadow(color: .black.opacity(bare ? 0 : 0.18), radius: 12, y: 4)
      .accessibilityElement()
      .accessibilityLabel(find.label)
      .accessibilityAddTraits(.isImage)
      .accessibilityAction(named: "Like") { judge(find, .like) }
      .accessibilityAction(named: "Dislike") { judge(find, .dislike) }
      .accessibilityAction(named: "Skip") { judge(find, .skip) }
  }
}

/// Where the top card is under a finger, apart from the deck so a drag redraws nothing else.
@Observable private final class DeckMotion {
  enum Verdict {
    case skip, dislike, like

    var stamp: String {
      switch self {
      case .skip: "Skipped."
      case .dislike: "Not This."
      case .like: "Liked."
      }
    }
    var tint: Color {
      switch self {
      case .skip: .orange
      case .dislike: .red
      case .like: .green
      }
    }

    /// What letting go of a card would say of it.
    init?(_ move: CGSize, past: Double) {
      if move.height > past, move.height > abs(move.width) {
        self = .like
      } else if abs(move.width) > past {
        self = move.width > 0 ? .skip : .dislike
      } else {
        return nil
      }
    }
  }

  var move = CGSize.zero
  /// What letting go now would say, and what a card on its way out said.
  var verdict: Verdict?
  var leaving: Verdict?

  func drag(_ to: CGSize) {
    move = to
    let next = Verdict(to, past: 40)
    if next != verdict { verdict = next }
  }

  func settle() { (move, verdict, leaving) = (.zero, nil, nil) }
}

private struct Dealt: ViewModifier {
  enum Place { case top, next, later }
  let motion: DeckMotion
  let place: Place
  let still: Bool

  func body(content: Content) -> some View {
    let move = place == .later ? .zero : motion.move
    content
      .offset(place == .top ? move : .zero)
      .rotationEffect(place == .top && !still ? .degrees(move.width / 30) : .zero)
      .scaleEffect(place == .top ? 1 : 0.96)
      // The next shows as the top one leaves, so a tall one never frames a wide one.
      .opacity(place == .top ? 1 : min(1, hypot(move.width, move.height) / 120))
  }
}

private struct Stamp: View {
  let motion: DeckMotion

  var body: some View {
    if let verdict = motion.verdict {
      Text(verdict.stamp)
        .font(.title2.bold())
        .foregroundStyle(.white)
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
        .background(verdict.tint.opacity(0.85), in: .capsule)
        .padding(20)
    }
  }
}
