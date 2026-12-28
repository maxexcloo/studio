import CoreGraphics

/// What throwing a card says of what it shows: to the left, down or to the right.
public enum Verdict: CaseIterable, Sendable { case dislike, like, accept }

/// How a card let go of is read, and sent on its way.
public enum Fling {
  /// How far a slow pull goes before it judges.
  public static let commit = 110.0
  /// The speed that judges a card from anywhere past a touch's own wobble, in points a second.
  static let flick = 550.0
  /// The speed back toward its place that calls a pull off, however far it went.
  static let recall = 150.0
  /// How far a pull up goes before it opens Details.
  static let lift = 55.0

  public enum Release: Equatable, Sendable { case judged(Verdict), details, back }

  /// What letting go of a card says, by how far it was pulled and how fast it was moving.
  public static func release(_ pull: CGSize, _ velocity: CGSize) -> Release {
    let across = abs(pull.width) >= abs(pull.height)
    let (distance, speed) = across ? (pull.width, velocity.width) : (pull.height, velocity.height)
    let onward = distance < 0 ? -speed : speed
    func goes(_ far: Double) -> Bool { onward > -recall && (abs(distance) > far || (abs(distance) > 16 && onward > flick)) }
    if across { return goes(commit) ? .judged(distance > 0 ? .accept : .dislike) : .back }
    if distance > 0 { return goes(commit) ? .judged(.like) : .back }
    return goes(lift) ? .details : .back
  }

  /// Where a card goes for a verdict, off the screen along the line it was moving on.
  public static func target(_ verdict: Verdict, from place: CGSize, _ velocity: CGSize, in box: CGSize) -> CGSize {
    /// How much it strays for each point it goes.
    func slope(_ aside: Double, _ onward: Double) -> Double { abs(onward) > flick ? min(0.6, max(-0.6, aside / abs(onward))) : 0 }
    switch verdict {
    case .like:
      let height = box.height * 1.25 + 60
      return CGSize(width: place.width + slope(velocity.width, velocity.height) * (height - place.height), height: height)
    case .accept, .dislike:
      let width = (box.width * 1.25 + 60) * (verdict == .accept ? 1 : -1)
      return CGSize(width: width, height: place.height + slope(velocity.height, velocity.width) * abs(width - place.width))
    }
  }

  /// A speed as a spring takes it: the share of the way from one place to another covered in a second.
  public static func pace(_ velocity: CGSize, from: CGSize, to: CGSize) -> Double {
    let way = CGSize(width: to.width - from.width, height: to.height - from.height)
    let length = way.width * way.width + way.height * way.height
    guard length > 1 else { return 0 }
    return min(14, max(-14, (velocity.width * way.width + velocity.height * way.height) / length))
  }
}
