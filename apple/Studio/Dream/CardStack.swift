import StudioKit
import SwiftUI

/// Where a card is thrown for each verdict, and where a pull up opens Details.
nonisolated enum Fling {
  static let commit = 110.0
  static let flick = 550.0

  static func target(_ verdict: Verdict, in box: CGSize) -> CGSize {
    switch verdict {
    case .accept: CGSize(width: box.width * 1.25 + 60, height: 0)
    case .dislike: CGSize(width: -box.width * 1.25 - 60, height: 0)
    case .like: CGSize(width: 0, height: box.height * 1.25 + 60)
    }
  }
}

/// One card's place, which only the modifier that moves it reads.
@Observable
final class CardPlace {
  var offset = CGSize.zero
  var faded = false
}

/// The stack's cards on the move. A drag changes only the top card's place and the pull beneath it,
/// so following a finger redraws no card.
@Observable
final class StackMotion {
  /// Cards on their way out, under their verdicts.
  private(set) var leaving: [(id: Int, entry: Any)] = []
  /// How far the top card is pulled toward each verdict, which its stamps and buttons show.
  private(set) var pull: (verdict: Verdict, share: Double)?
  /// How far the card beneath has risen.
  private(set) var rise = 0.0
  private(set) var moving = false
  /// Whether the hidden last card is drawn, which waits until the ones above have come to rest.
  private(set) var full = true
  /// Whether letting go now judges the card.
  private(set) var ripe = false
  @ObservationIgnored private var places: [Int: CardPlace] = [:]
  @ObservationIgnored private var thrown: Set<Int> = []
  @ObservationIgnored private var flights = 0

  func place(_ id: Int) -> CardPlace {
    if let place = places[id] { return place }
    let place = CardPlace()
    places[id] = place
    return place
  }

  func drag(_ id: Int, to offset: CGSize) {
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

  /// Lets a card go back to its place.
  func settle(_ id: Int) {
    ripe = false
    withAnimation(.spring(duration: 0.35, bounce: 0.2)) {
      place(id).offset = .zero
      place(id).faded = false
      pull = nil
      rise = 0
    } completion: {
      if self.flights == 0 { self.rest() }
    }
  }

  /// Sends the top card off as `change` deals the next.
  func fling<Entry: Identifiable<Int>>(
    _ entry: Entry, _ verdict: Verdict, in box: CGSize, velocity: Double = 0, calm: Bool, change: () -> Void
  ) {
    let place = place(entry.id)
    var target = Fling.target(verdict, in: box)
    // It keeps the line it was thrown along.
    if verdict == .like { target.width = place.offset.width } else { target.height = place.offset.height }
    let left = max(1, hypot(target.width - place.offset.width, target.height - place.offset.height))
    thrown.insert(entry.id)
    leaving.removeAll { $0.id == entry.id }
    leaving.append((entry.id, entry))
    moving = true
    full = false
    ripe = false
    Meter.watch("Deck throw")
    flights += 1
    let throwing = Animation.interpolatingSpring(duration: 0.42, bounce: 0, initialVelocity: min(12, max(0, velocity) / left))
    withAnimation(calm ? .easeOut(duration: 0.2) : throwing, completionCriteria: .logicallyComplete) {
      if calm { place.faded = true } else { place.offset = target }
      pull = nil
      change()
      rise = 0
    } completion: {
      self.flights -= 1
      if self.thrown.contains(entry.id) { self.leaving.removeAll { $0.id == entry.id } }
      if self.flights == 0 { self.rest() }
    }
  }

  /// Brings back any thrown card the deck deals again, from where it went.
  func dealt(_ ids: [Int], calm: Bool) {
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

/// Dream's or Review's cards, the top one following the finger to its verdict.
struct CardStack<Entry: Identifiable<Int>, Face: View>: View {
  @Environment(\.accessibilityReduceMotion) private var calm

  let entries: [Entry]
  let motion: StackMotion
  /// Verdicts wait, or the card shows its original.
  let locked: Bool
  /// What a pull to the right says.
  var keeps = "Kept."
  let judge: (Entry, Verdict, Double) -> Void
  let details: () -> Void
  @ViewBuilder let face: (Entry, Bool) -> Face

  @GestureState private var held = false

  private struct Dealt: Identifiable {
    let entry: Entry
    /// 0 on top; less than that on its way out.
    let depth: Int
    var id: Int { entry.id }
  }

  private var cards: [Dealt] {
    let showing = entries.prefix(motion.full ? Deck.depth : Deck.depth - 1).enumerated().map { Dealt(entry: $1, depth: $0) }
    let ids = Set(showing.map(\.id))
    let leaving = motion.leaving.filter { !ids.contains($0.id) }.compactMap { $0.entry as? Entry }
    return showing + leaving.enumerated().map { Dealt(entry: $1, depth: $0 - leaving.count) }
  }

  var body: some View {
    ZStack {
      ForEach(cards) { card in
        face(card.entry, card.depth == 0)
          .modifier(Placed(place: motion.place(card.id), motion: motion, depth: card.depth, calm: calm, keeps: keeps))
          .zIndex(Double(-card.depth))
          .allowsHitTesting(card.depth == 0)
          .accessibilityHidden(card.depth != 0)
      }
    }
    .contentShape(.rect)
    .gesture(swipe)
    .keepsSwipes()
    // A drag the system takes over ends without saying so.
    .onChange(of: held) { _, held in
      if !held, let top = entries.first, motion.pull != nil { motion.settle(top.id) }
    }
    .onChange(of: entries.prefix(Deck.depth).map(\.id), initial: true) { _, ids in motion.dealt(ids, calm: calm) }
  }

  private var swipe: some Gesture {
    DragGesture(minimumDistance: 8)
      .updating($held) { _, held, _ in held = true }
      .onChanged { drag in
        guard let top = entries.first else { return }
        // Held, it gives a little and springs back.
        let give = locked ? 0.25 : 1
        let y = drag.translation.height
        motion.drag(top.id, to: CGSize(width: drag.translation.width * give, height: (y < 0 ? y * 0.35 : y) * give))
      }
      .onEnded { drag in
        guard let top = entries.first else { return }
        let (x, y) = (drag.translation.width, drag.translation.height)
        let (vx, vy) = (drag.velocity.width, drag.velocity.height)
        let across = abs(x) >= abs(y)
        func flung(_ distance: Double, _ speed: Double, _ far: Double) -> Bool {
          abs(distance) > far || (abs(distance) > 16 && abs(speed) > Fling.flick && (speed > 0) == (distance > 0))
        }
        if across, !locked, flung(x, vx, Fling.commit) {
          judge(top, x > 0 ? .accept : .dislike, abs(vx))
        } else if !across, !locked, y > 0, flung(y, vy, Fling.commit) {
          judge(top, .like, abs(vy))
        } else {
          if !across, y < 0, flung(y, vy, 55) { details() }
          motion.settle(top.id)
        }
      }
  }
}

private struct Placed: ViewModifier {
  let place: CardPlace
  let motion: StackMotion
  let depth: Int
  let calm: Bool
  let keeps: String

  func body(content: Content) -> some View {
    let offset = place.offset
    content
      .overlay { if depth <= 0 { Stamp(offset: offset, keeps: keeps) } }
      .scaleEffect(calm || depth <= 0 ? 1 : depth == 1 ? 0.95 + 0.05 * motion.rise : 0.95)
      .rotationEffect(calm ? .zero : .degrees(offset.width / 24), anchor: .bottom)
      .offset(offset)
      .opacity(place.faded ? 0 : 1)
  }
}

/// The verdict a card is being pulled toward.
private struct Stamp: View {
  let offset: CGSize
  let keeps: String

  var body: some View {
    let (x, y) = (offset.width, offset.height)
    let across = abs(x) >= abs(y)
    ZStack {
      word(keeps, .orange, across ? x : 0)
      word("Not This.", .red, across ? -x : 0)
      word("Liked.", .green, across ? 0 : y)
    }
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }

  // Drawn only once it shows, as words this big take a while to draw.
  @ViewBuilder private func word(_ text: String, _ color: Color, _ distance: Double) -> some View {
    if distance > 20 {
      Text(text)
        .font(.largeTitle.weight(.heavy))
        .foregroundStyle(.white)
        .padding(.horizontal, 24)
        .padding(.vertical, 12)
        .background(color.gradient, in: .capsule)
        .opacity(min(1, (distance - 20) / 70))
    }
  }
}
