import AVFoundation

/// What the keyboard works in the page that shows: its picture's zoom, or its video or sound.
final class PageKeys {
  struct Playing {
    /// Whose it is, as the page before may still be leaving.
    let item: Int
    let toggle: () -> Void
    let skip: (Double) -> Void
  }

  weak var picture: ZoomScrollView?
  var playing: Playing?
}

extension AVPlayer {
  /// Moves back or forward, within a clip of a known length.
  func skip(_ seconds: Double, of length: Double) {
    let to = min(max(currentTime().seconds + seconds, 0), max(length - 0.1, 0))
    seek(to: CMTime(seconds: to, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
  }
}
