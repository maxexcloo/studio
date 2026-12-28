import StudioKit
import SwiftUI

extension Verdict {
  /// What its button and its stamp say. Going through what is unjudged, a card thrown right is only skipped.
  func title(skips: Bool = false) -> String {
    switch self {
    case .dislike: StudioAction.dislike.title
    case .like: StudioAction.like.title
    case .accept: skips ? "Skip" : StudioAction.accept.title
    }
  }

  func symbol(skips: Bool = false) -> String {
    switch self {
    case .dislike: StudioAction.dislike.symbol
    case .like: StudioAction.like.symbol
    case .accept: skips ? "arrow.right" : StudioAction.accept.symbol
    }
  }

  var color: Color {
    switch self {
    case .dislike: .red
    case .like: .green
    case .accept: .orange
    }
  }
}

/// One card's place, which only the modifier that moves it reads.
@Observable
final class CardPlace {
  var offset = CGSize.zero
  var faded = false
  /// How much a pinch has enlarged it, and about where.
  var scale = 1.0
  var anchor = UnitPoint.center
}

/// The stack's cards on the move. A drag changes only the top card's place and the pull beneath it,
/// so following a finger redraws no card.
@Observable
final class StackMotion {
  /// Cards on their way out, under their verdicts.
  private(set) var leaving: [(id: AnyHashable, entry: Any)] = []
  /// How far the top card is pulled toward each verdict, which its stamps and buttons show.
  private(set) var pull: (verdict: Verdict, share: Double)?
  /// How far the card beneath has risen.
  private(set) var rise = 0.0
  private(set) var moving = false
  /// Whether the hidden last card is drawn, which waits until the ones above have come to rest.
  private(set) var full = true
  /// Whether letting go now judges the card.
  private(set) var ripe = false
  @ObservationIgnored private var places: [AnyHashable: CardPlace] = [:]
  @ObservationIgnored private var thrown: Set<AnyHashable> = []
  @ObservationIgnored private var flights = 0

  func place(_ id: AnyHashable) -> CardPlace {
    if let place = places[id] { return place }
    let place = CardPlace()
    places[id] = place
    return place
  }

  func drag(_ id: AnyHashable, to offset: CGSize) {
    if !moving {
      moving = true
      Meter.watch("Deck drag")
    }
    place(id).offset = offset
    let (x, y) = (offset.width, offset.height)
    let verdict: Verdict? = abs(x) >= abs(y) ? (x > 0 ? .accept : x < 0 ? .dislike : nil) : (y > 0 ? .like : nil)
    let share = min(1, max(abs(x), abs(y)) / Fling.commit)
    pull = verdict.map { ($0, share) }
    if ripe != (share >= 1) { ripe = share >= 1 }
    rise = verdict == nil ? 0 : share
  }

  /// Shows the top card's buttons, then a moment later draws the last card, so no one frame does both.
  private func rest() {
    moving = false
    guard !full else { return }
    Task {
      try? await Task.sleep(for: .milliseconds(150))
      if !moving { full = true }
    }
  }

  /// Enlarges the top card under two fingers, giving a little the other way.
  func pinch(_ id: AnyHashable, by scale: Double, about anchor: UnitPoint) {
    let place = place(id)
    if place.anchor != anchor { place.anchor = anchor }
    place.scale = max(0.9, scale)
  }

  func unpinch(_ id: AnyHashable) {
    let place = place(id)
    if place.scale != 1 { withMotion { place.scale = 1 } }
  }

  /// Lets a card go back to its place, from the speed it had.
  func settle(_ id: AnyHashable, velocity: CGSize = .zero) {
    ripe = false
    let pace = Fling.pace(velocity, from: place(id).offset, to: .zero)
    withAnimation(.interpolatingSpring(duration: 0.35, bounce: 0.2, initialVelocity: pace)) {
      place(id).offset = .zero
      place(id).faded = false
      pull = nil
      rise = 0
    } completion: {
      if self.flights == 0 { self.rest() }
    }
  }

  /// Sends the top card off as `change` deals the next.
  func fling<Entry: Identifiable>(
    _ entry: Entry, _ verdict: Verdict, in box: CGSize, velocity: CGSize = .zero, calm: Bool, change: () -> Void
  ) {
    let place = place(entry.id)
    let target = Fling.target(verdict, from: place.offset, velocity, in: box)
    let pace = max(0, Fling.pace(velocity, from: place.offset, to: target))
    thrown.insert(entry.id)
    leaving.removeAll { $0.id == AnyHashable(entry.id) }
    leaving.append((entry.id, entry))
    moving = true
    full = false
    ripe = false
    Meter.watch("Deck throw")
    flights += 1
    let throwing = Animation.interpolatingSpring(duration: 0.42, bounce: 0, initialVelocity: pace)
    withAnimation(calm ? .easeOut(duration: 0.2) : throwing, completionCriteria: .logicallyComplete) {
      if calm { place.faded = true } else { place.offset = target }
      pull = nil
      change()
      rise = 0
    } completion: {
      self.flights -= 1
      if self.thrown.contains(entry.id) { self.leaving.removeAll { $0.id == AnyHashable(entry.id) } }
      if self.flights == 0 { self.rest() }
    }
  }

  /// Brings back any thrown card the deck deals again, from where it went.
  func dealt(_ ids: [AnyHashable], calm: Bool) {
    let back = ids.filter(thrown.contains)
    guard !back.isEmpty else { return }
    thrown.subtract(back)
    leaving.removeAll { back.contains($0.id) }
    withAnimation(calm ? .easeOut(duration: 0.2) : .spring(duration: 0.42, bounce: 0.12)) {
      for id in back {
        place(id).offset = .zero
        place(id).faded = false
      }
    }
  }
}

/// The cards of any deck, the top one following the finger to its verdict.
struct CardStack<Entry: Identifiable, Face: View>: View {
  @Environment(\.accessibilityReduceMotion) private var calm

  let entries: [Entry]
  let motion: StackMotion
  /// Verdicts wait, or the card shows its original.
  let locked: Bool
  /// Whether a pull to the right only skips.
  var skips = false
  let judge: (Entry, Verdict, CGSize) -> Void
  let details: () -> Void
  /// Opens a card two fingers have spread.
  let zoom: (Entry) -> Void
  @ViewBuilder let face: (Entry, Bool) -> Face

  @GestureState private var held = false
  @GestureState private var pinching = false
  /// A pinch's fingers also drag, which mustn't judge the card, nor may the one left behind as the other lifts.
  @State private var pinched = false

  private struct Dealt: Identifiable {
    let entry: Entry
    /// 0 on top; less than that on its way out.
    let depth: Int
    var id: Entry.ID { entry.id }
  }

  private var cards: [Dealt] {
    let showing = entries.prefix(motion.full ? Deck.depth : Deck.depth - 1).enumerated().map { Dealt(entry: $1, depth: $0) }
    let ids = Set(showing.map { AnyHashable($0.id) })
    let leaving = motion.leaving.filter { !ids.contains($0.id) }.compactMap { $0.entry as? Entry }
    return showing + leaving.enumerated().map { Dealt(entry: $1, depth: $0 - leaving.count) }
  }

  var body: some View {
    ZStack {
      ForEach(cards) { card in
        face(card.entry, card.depth == 0)
          .modifier(Placed(place: motion.place(card.id), motion: motion, depth: card.depth, calm: calm, skips: skips))
          .zIndex(Double(-card.depth))
          .allowsHitTesting(card.depth == 0)
          .accessibilityHidden(card.depth != 0)
      }
    }
    .contentShape(.rect)
    .gesture(swipe)
    .simultaneousGesture(pinch)
    .keepsSwipes()
    // A drag the system takes over ends without saying so.
    .onChange(of: held) { _, held in
      if !held, let top = entries.first, motion.pull != nil { motion.settle(top.id) }
      if !held, !pinching { pinched = false }
    }
    .onChange(of: pinching) { _, pinching in
      if pinching { return pinched = true }
      if !held { pinched = false }
      if let top = entries.first { motion.unpinch(top.id) }
    }
    .onChange(of: entries.prefix(Deck.depth).map(\.id), initial: true) { _, ids in motion.dealt(ids.map { AnyHashable($0) }, calm: calm) }
  }

  private var swipe: some Gesture {
    DragGesture(minimumDistance: 8)
      .updating($held) { _, held, _ in held = true }
      .onChanged { drag in
        guard let top = entries.first, !pinched else { return }
        motion.drag(top.id, to: given(drag.translation))
      }
      .onEnded { drag in
        guard let top = entries.first else { return }
        if pinched { return motion.settle(top.id) }
        let release = Fling.release(drag.translation, drag.velocity)
        if case .judged(let verdict) = release, !locked { return judge(top, verdict, drag.velocity) }
        if release == .details { details() }
        motion.settle(top.id, velocity: given(drag.velocity))
      }
  }

  private var pinch: some Gesture {
    MagnifyGesture(minimumScaleDelta: 0.04)
      .updating($pinching) { _, pinching, _ in pinching = true }
      .onChanged { if let top = entries.first { motion.pinch(top.id, by: $0.magnification, about: $0.startAnchor) } }
      .onEnded { if let top = entries.first, $0.magnification > 1.15 { zoom(top) } }
  }

  /// What a card takes on of a finger's movement: less upward, and held, it gives a little and springs back.
  private func given(_ by: CGSize) -> CGSize {
    let give = locked ? 0.25 : 1
    return CGSize(width: by.width * give, height: (by.height < 0 ? by.height * 0.35 : by.height) * give)
  }
}

private struct Placed: ViewModifier {
  let place: CardPlace
  let motion: StackMotion
  let depth: Int
  let calm: Bool
  let skips: Bool

  func body(content: Content) -> some View {
    let offset = place.offset
    content
      .overlay { if depth <= 0 { Stamp(offset: offset, skips: skips) } }
      .scaleEffect(calm || depth <= 0 ? 1 : depth == 1 ? 0.95 + 0.05 * motion.rise : 0.95)
      .scaleEffect(place.scale, anchor: place.anchor)
      .rotationEffect(calm ? .zero : .degrees(offset.width / 24), anchor: .bottom)
      .offset(offset)
      .opacity(place.faded ? 0 : 1)
  }
}

/// The verdict a card is being pulled toward, as its button has it.
private struct Stamp: View {
  let offset: CGSize
  let skips: Bool

  var body: some View {
    let (x, y) = (offset.width, offset.height)
    let across = abs(x) >= abs(y)
    ZStack {
      word(.accept, across ? x : 0)
      word(.dislike, across ? -x : 0)
      word(.like, across ? 0 : y)
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  // Drawn only once it shows, as words this big take a while to draw.
  @ViewBuilder private func word(_ verdict: Verdict, _ distance: Double) -> some View {
    if distance > 20 {
      Label(verdict.title(skips: skips), systemImage: verdict.symbol(skips: skips))
        .labelStyle(.titleAndIcon)
        .font(.title.weight(.bold))
        .foregroundStyle(verdict.color)
        .padding(.horizontal, 24)
        .padding(.vertical, 12)
        .background(.thickMaterial, in: .capsule)
        .opacity(min(1, (distance - 20) / 70))
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }
  }
}
