import StudioKit
import SwiftUI

/// Deals a listing's unjudged pictures one at a time: right skips, left dislikes and down likes.
struct ReviewDeck: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.horizontalSizeClass) private var sizeClass
  let query: FindQuery

  private typealias Verdict = DeckMotion.Verdict

  @State private var judged: [(find: Find, verdict: Verdict)] = []
  @State private var ids: Set<Find.ID> = []
  @State private var revived: [Find] = []
  @State private var motion = DeckMotion()
  @State private var bare = false
  @State private var details = false
  @State private var filled: Find?

  private var browse: BrowseStore { session.browse }
  private var list: FindList { browse.list(query) }

  private var cards: [Find] {
    let back = Set(revived.map(\.id))
    return revived
      + list.items.lazy.filter { !$0.pictures.isEmpty && !ids.contains($0.id) && !back.contains($0.id) && !browse.liked($0) }.prefix(20)
  }

  var body: some View {
    let cards = cards
    let top = cards.first.map { filled?.id == $0.id ? filled! : $0 }
    VStack(spacing: 0) {
      if let top {
        if !bare { heading(top) }
        GeometryReader { space in
          ZStack {
            ForEach(cards.prefix(3).reversed()) { find in
              let front = find.id == top.id
              card(find, front: front, in: space.size)
                .modifier(Dealt(motion: motion, place: front ? .top : find.id == cards.dropFirst().first?.id ? .next : .later, still: still))
                .allowsHitTesting(front)
                .accessibilityHidden(!front)
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .contentShape(.rect)
          .gesture(drag(top, in: space.size))
          .simultaneousGesture(MagnifyGesture().onEnded { if $0.magnification > 1.15 { zoom(top) } })
          .onTapGesture { withAnimation { bare.toggle() } }
        }
        .padding(bare ? 0 : 12)
        if !bare { actions(top) }
      } else if list.state == .loading || list.state == .ready {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if case .failed(let message) = list.state {
        LoadFailure(message: message) { list.more() }
      } else {
        ContentUnavailableView {
          Label("All Caught Up", systemImage: "checkmark.circle")
        } actions: {
          if list.state == .paused { Button("Search More") { list.more() }.buttonStyle(.bordered) }
          if !judged.isEmpty { Button("Undo", action: undo).buttonStyle(.bordered) }
        }
      }
    }
    .background(bare ? AnyShapeStyle(.black) : AnyShapeStyle(.background))
    .navigationTitle("Review")
    .inlineTitle()
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Undo", systemImage: "arrow.uturn.backward", action: undo).disabled(judged.isEmpty)
        if let top { Menu("More", systemImage: "ellipsis") { more(top) } }
      }
    }
    #if os(iOS)
      .toolbarVisibility(bare ? .hidden : .visible, for: .navigationBar)
      .toolbarVisibility(.hidden, for: .tabBar)
      .statusBarHidden(bare)
    #endif
    .inspector(isPresented: $details) {
      if let top {
        FindDetails(find: top)
          .contentMargins(.top, 20, for: .scrollContent)
          .presentationDetents([.medium, .large])
          .environment(session)
          .environment(session.router)
      }
    }
    .task { await list.load() }
    .task(id: top?.id) { await deal(cards) }
    .onChange(of: list.items.count) { if self.cards.count < 15, list.state == .ready { list.more() } }
    .sensoryFeedback(.selection, trigger: judged.count)
    .focusable()
    .focusEffectDisabled()
    .onKeyPress(.rightArrow) { key(top, .skip) }
    .onKeyPress(.leftArrow) { key(top, .dislike) }
    .onKeyPress(.downArrow) { key(top, .like) }
    .onKeyPress("f") { key(top, .like) }
    .onKeyPress("x") { key(top, .dislike) }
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

  // MARK: Showing

  private func heading(_ find: Find) -> some View {
    Button { details = true } label: {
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

  private func card(_ find: Find, front: Bool, in space: CGSize) -> some View {
    let picture = find.pictures[0]
    let ratio = browse.ratio(picture)
    let width = max(1, min(space.width, space.height * ratio))
    let size = CGSize(width: width, height: width / ratio)
    return RemoteImage(address: picture.full, size: size)
      .overlay {
        if front, picture.video, !details, let asset = session.clip(picture.stream ?? picture.clip ?? "") { ClipView(asset: asset) }
      }
      .overlay(alignment: .top) { if front { Stamp(motion: motion) } }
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

  private func actions(_ find: Find) -> some View {
    ActionBar {
      Button("Dislike", systemImage: "hand.thumbsdown") { judge(find, .dislike) }.tint(.red)
      Button("Like", systemImage: "hand.thumbsup") { judge(find, .like) }.tint(.green)
      Button("Skip", systemImage: "arrow.right") { judge(find, .skip) }.tint(.orange)
      if find.pictures.first?.video == false { Button("Animate", systemImage: "film") { Task { await browse.animate(find) } } }
      Button("Edit", systemImage: "paintbrush") { Task { await browse.edit(find) } }
      Button("Recreate", systemImage: "arrow.clockwise") { Task { await browse.recreate(find) } }
    }
    .padding(12)
  }

  @ViewBuilder private func more(_ find: Find) -> some View {
    Section {
      if find.prompt != nil { Button("Use Prompt", systemImage: "text.quote") { Task { await browse.usePrompt(find) } } }
    }
    let rows = FindRows(session: session, finds: [find])
    MenuGroups(groups: [rows.keeping, rows.follows + rows.dislikesOthers, rows.source].filter { !$0.isEmpty }.map { MenuGroup(rows: $0) })
  }

  // MARK: Judging

  private func drag(_ find: Find, in space: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 12)
      .onChanged { value in
        if motion.leaving != nil { return }
        if motion.move == .zero { Meter.watch("Deck swipe") }
        motion.drag(value.translation)
      }
      .onEnded { value in
        guard motion.leaving == nil else { return }
        let thrown = value.predictedEndTranslation
        if thrown.height < -240, abs(thrown.width) < 160 {
          withAnimation(.snappy) { motion.drag(.zero) }
          details = true
        } else if let verdict = Verdict(thrown, past: min(space.width, 500) * 0.45) {
          judge(find, verdict)
        } else {
          withAnimation(.snappy) { motion.drag(.zero) }
        }
      }
  }

  private func key(_ find: Find?, _ verdict: Verdict) -> KeyPress.Result {
    guard let find else { return .ignored }
    judge(find, verdict)
    return .handled
  }

  /// Sends the card off, then deals the next.
  private func judge(_ find: Find, _ verdict: Verdict) {
    guard motion.leaving == nil else { return }
    (motion.leaving, motion.verdict) = (verdict, verdict)
    withAnimation(still ? nil : .easeIn(duration: 0.2)) {
      switch verdict {
      case .skip: motion.move = CGSize(width: 1000, height: motion.move.height)
      case .dislike: motion.move = CGSize(width: -1000, height: motion.move.height)
      case .like: motion.move = CGSize(width: motion.move.width, height: 1200)
      }
    } completion: {
      judged.append((find, verdict))
      ids.insert(find.id)
      revived.removeAll { $0.id == find.id }
      motion.settle()
      switch verdict {
      case .skip: break
      case .dislike: browse.hides(find.site).hide([find.hideables[0]], quiet: true)
      case .like: browse.toggleLike([find])
      }
    }
  }

  private func undo() {
    guard motion.leaving == nil, let last = judged.popLast() else { return }
    ids.remove(last.find.id)
    withAnimation(.snappy) { revived.insert(last.find, at: 0) }
    switch last.verdict {
    case .skip: break
    case .dislike: browse.hides(last.find.site).show([last.find.hideables[0]])
    case .like:
      browse.toggleLike([last.find])
      browse.notice = nil
    }
  }

  private func zoom(_ find: Find) { session.router.open(.find(.viewer(query, find.id, index: 0))) }

  /// Readies the next cards, and reads the prompt the one on top shares, which teaches Taste.
  private func deal(_ cards: [Find]) async {
    if cards.count < 15, list.state == .ready { list.more() }
    guard (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
    let images = session.account.images
    let ahead = cards.dropFirst(1).prefix(5).map { ImageRequest(address: $0.pictures[0].full, pixels: CGSize(width: 1200, height: 1200)) }
    async let warmed: Void = images.prefetch(Array(ahead))
    if let top = cards.first {
      let full = await browse.filled(top, 0)
      if !Task.isCancelled { filled = full }
    }
    await warmed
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
