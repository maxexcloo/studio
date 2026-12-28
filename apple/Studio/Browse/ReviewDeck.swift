import StudioKit
import SwiftUI

/// Deals a listing's unjudged finds as a deck, as Gallery's Review does its items: right skips, left dislikes and down likes.
struct ReviewDeck: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.scenePhase) private var phase
  @Environment(\.zoomSpace) private var space
  let query: FindQuery

  @State private var deck = FindDeck()
  @State private var motion = StackMotion()
  @State private var box = CGSize.zero
  @State private var details = false
  @State private var showing = false
  @FocusState private var focused: Bool

  private var browse: BrowseStore { session.browse }
  private var list: FindList { browse.list(query) }

  var body: some View {
    VStack(spacing: 0) {
      cards
      actions.padding(.horizontal, 16).padding(.top, 8).opacity(deck.deals ? 1 : 0).disabled(!deck.deals)
      SkimBar(motion: motion, idle: !deck.deals, canUndo: deck.undoable, undo: undo, judge: judge).padding(.vertical, 8)
    }
    .navigationTitle("Review")
    .inlineTitle()
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button(.details) { details.toggle() }.disabled(!deck.deals)
        Menu(.more) { DeckMenu(deck: deck) }.disabled(!deck.deals)
      }
    }
    .details(isPresented: $details) {
      if details, let top = deck.top {
        FindDetails(find: top)
          .environment(session)
          .environment(session.router)
      }
    }
    .modifier(DeckKeys(focused: $focused, act: act))
    .undoes("Verdict", last: deck.cards.first?.id, when: deck.undoable, undo: undo)
    .task { await list.load() }
    .onAppear {
      showing = true
      focused = true
      deck.fill(from: list, browse)
    }
    .onDisappear { showing = false }
    .onChange(of: list.items.count) { deck.fill(from: list, browse) }
    .background { DeckAhead(deck: deck, motion: motion) }
  }

  // MARK: The cards

  private var cards: some View {
    CardStack(entries: deck.cards, motion: motion, locked: false, skips: true, judge: fling) {
      details = true
    } zoom: { _ in
      open()
    } face: { find, isTop in
      FindFace(find: find, playing: isTop && showing && phase == .active && router.sheet == nil && browse.sheet == nil)
        .opensFind(find.id, in: space)
    }
    // With nothing left the stack has no size of its own to say so in.
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onTapGesture(perform: open)
    .overlay { if !deck.deals { empty } }
    .overlay(alignment: .bottom) { DeckWords(deck: deck, motion: motion) }
    .onGeometryChange(for: CGSize.self) { $0.size } action: { box = $0 }
    .padding(.horizontal, 16)
    .frame(maxWidth: 1100)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("review")
    .accessibilityAction(named: "Skip") { judge(.accept) }
    .accessibilityAction(named: "Like") { judge(.like) }
    .accessibilityAction(named: "Dislike") { judge(.dislike) }
    .accessibilityAction(named: "Undo") { undo() }
  }

  @ViewBuilder private var empty: some View {
    let list = list
    if list.state == .loading || list.state == .ready {
      ProgressView()
    } else if case .failed(let message) = list.state {
      LoadFailure(message: message) { list.more() }
    } else {
      EmptyList(
        "All Caught Up", symbol: "checkmark.circle", about: "What you like, dislike or skip here isn't dealt again.",
        action: list.state == .paused ? ("Search More", { list.more() }) : nil)
    }
  }

  /// Acts on whichever card is on top as it is pressed, so a deal leaves the bar alone.
  private var actions: some View {
    ActionBar {
      Button(.edit) { top { await browse.edit($0) } }
      if deck.still { Button(.animate) { top { await browse.animate($0) } } }
      Button(.recreate) { top { await browse.recreate($0) } }
      if let find = deck.settled {
        FindKeeping(find: find)
        ImportButton(find: find)
      }
    }
  }

  private func top(_ run: @escaping (Find) async -> Void) {
    if let top = deck.top { Task { await run(top) } }
  }

  private func open() { if let top = deck.cards.first { router.open(.find(.viewer(query, top.id, index: 0))) } }

  // MARK: Judging

  private func judge(_ verdict: Verdict) { if let top = deck.cards.first { fling(top, verdict, .zero) } }

  private func fling(_ find: Find, _ verdict: Verdict, _ velocity: CGSize) {
    motion.fling(find, verdict, in: box, velocity: velocity, calm: calm) { deck.judged(find, verdict, from: list, browse) }
    switch verdict {
    case .accept: break
    case .dislike: browse.hides(find.site).hide([find.hideables[0]], quiet: true)
    case .like: browse.toggleLike([find])
    }
  }

  private func undo() {
    guard let last = (withMotion { deck.undo(from: list, browse) }) else { return }
    switch last.verdict {
    case .accept: break
    case .dislike: browse.hides(last.find.site).show([last.find.hideables[0]])
    case .like: browse.toggleLike([last.find], quiet: true)
    }
  }

  private func act(_ key: DeckKeys.Key) -> Bool {
    switch key {
    case .accept, .after: judge(.accept)
    case .like: judge(.like)
    case .dislike: judge(.dislike)
    case .undo, .before: undo()
    case .details: if deck.deals { details.toggle() }
    case .full, .zoom: open()
    case .upscale, .leave: return false
    }
    return true
  }
}

/// What a deck has dealt and will. Each part of the screen reads only what it shows, so a card leaving
/// redraws the cards and their words, not the bars around them.
@Observable private final class FindDeck {
  private(set) var cards: [Find] = []
  /// The top card, with what its page adds.
  private(set) var top: Find?
  /// The card the bar and menu are for, set once it has come to rest: remaking them takes several frames.
  var settled: Find?
  private(set) var deals = false
  private(set) var still = false
  private(set) var undoable = false

  @ObservationIgnored private var past: [(find: Find, verdict: Verdict)] = []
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
    if next.count < 15, list.state == .ready { list.more() }
  }

  func judged(_ find: Find, _ verdict: Verdict, from list: FindList, _ browse: BrowseStore) {
    past.append((find, verdict))
    ids.insert(find.id)
    revived.removeAll { $0.id == find.id }
    fill(from: list, browse)
  }

  func undo(from list: FindList, _ browse: BrowseStore) -> (find: Find, verdict: Verdict)? {
    guard let last = past.popLast() else { return nil }
    ids.remove(last.find.id)
    revived.insert(last.find, at: 0)
    fill(from: list, browse)
    return last
  }

  func learned(_ find: Find) {
    guard top?.id == find.id else { return }
    if top != find { top = find }
    if settled != find { settled = find }
  }
}

/// What the top card is and who it is from, over its foot, which fade as it leaves its place.
private struct DeckWords: View {
  let deck: FindDeck
  let motion: StackMotion

  var body: some View {
    if let find = deck.top {
      HStack {
        VStack(alignment: .leading, spacing: 4) {
          Text(find.title).font(.headline)
          Text(find.byline).font(.footnote).opacity(0.85)
        }
        Spacer()
        if find.pictures.count > 1 { Label("\(find.pictures.count)", systemImage: "square.on.square").font(.footnote.bold()) }
      }
      .lineLimit(1)
      .foregroundStyle(.white)
      .padding(16)
      .background { LinearGradient(colors: [.clear, .black.opacity(0.6)], startPoint: .top, endPoint: .bottom) }
      .clipShape(.card)
      .opacity(motion.moving ? 0 : 1)
      .animation(.easeOut(duration: 0.12), value: motion.moving)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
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
      MenuGroups(groups: [rows.imports, prompt, rows.keeping, rows.follows + rows.dislikesOthers, rows.source].filter { !$0.isEmpty }.map { MenuGroup(rows: $0) })
    }
  }
}

/// Readies the next cards, and reads the prompt the one on top shares, which teaches Taste.
private struct DeckAhead: View {
  @Environment(Session.self) private var session
  let deck: FindDeck
  let motion: StackMotion

  var body: some View { Color.clear.task(id: deck.top?.id) { await deal() } }

  private func deal() async {
    repeat { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } } while motion.moving
    guard let top = deck.top else { return }
    deck.settled = top
    let ahead = deck.cards.dropFirst(1).prefix(5).map { ImageRequest(address: $0.pictures[0].full, pixels: CGSize(width: 1200, height: 1200)) }
    async let warmed: Void = session.account.images.prefetch(Array(ahead))
    let full = await session.browse.filled(top, 0)
    if !Task.isCancelled { deck.learned(full) }
    await warmed
  }
}

/// A find on a card: its first picture whole, on the card's own ground.
private struct FindFace: View {
  @Environment(Session.self) private var session
  let find: Find
  let playing: Bool

  var body: some View {
    let picture = find.pictures[0]
    let ratio = session.browse.ratio(picture)
    GeometryReader { space in
      let width = max(1, min(space.size.width, space.size.height * ratio))
      RemoteImage(address: picture.full, size: CGSize(width: width, height: width / ratio), preview: picture.thumbnail)
        .overlay { if playing, picture.video, let asset = session.clip(picture.stream ?? picture.clip ?? "") { ClipView(asset: asset) } }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    .background(.background.secondary)
    .clipShape(.card)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(find.label)
    .accessibilityAddTraits(.isImage)
  }
}
