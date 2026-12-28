import CoreGraphics
import Testing

@testable import StudioKit

@Test func aCardFlickedBackIsNotJudged() {
  func release(_ x: Double, _ y: Double, moving vx: Double = 0, _ vy: Double = 0) -> Fling.Release {
    Fling.release(CGSize(width: x, height: y), CGSize(width: vx, height: vy))
  }
  // Pulled past its mark and let go, or flicked from short of it.
  #expect(release(140, 10) == .judged(.accept))
  #expect(release(-140, 10) == .judged(.dislike))
  #expect(release(10, 140) == .judged(.like))
  #expect(release(30, 0, moving: 900) == .judged(.accept))
  // Pulled past it, then flicked back.
  #expect(release(140, 10, moving: -900) == .back)
  #expect(release(-140, 10, moving: 300) == .back)
  #expect(release(10, 140, moving: 0, -900) == .back)
  #expect(release(0, -80, moving: 0, 900) == .back)
  // Short of it, and up.
  #expect(release(60, 0) == .back)
  #expect(release(0, -80) == .details)
}

@Test func aThrownCardKeepsItsSpeed() {
  let from = CGSize(width: 100, height: 0), to = CGSize(width: 600, height: 0)
  #expect(Fling.pace(CGSize(width: 1000, height: 0), from: from, to: to) == 2)
  // Going back to its place, what still moves it on is away from there.
  #expect(Fling.pace(CGSize(width: 100, height: 0), from: from, to: .zero) == -1)
  #expect(Fling.pace(CGSize(width: 100, height: 0), from: .zero, to: .zero) == 0)
}
