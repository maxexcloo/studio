#if MEASURE && os(macOS)
  import AppKit

  /// Drags and throws eight cards by itself, counting the frames of each: `-meter-deck image`, or `video`.
  enum DeckMeter {
    static func run(_ deck: Deck, _ motion: StackMotion, judge: (Verdict) -> Void) async {
      guard let kind = UserDefaults.standard.string(forKey: "meter-deck") else { return }
      deck.view.kind = kind
      func rest(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }
      await rest(5)
      guard let window = NSApp.windows.first(where: \.isVisible),
        let screen = NSScreen.screens.max(by: { $0.maximumFramesPerSecond < $1.maximumFramesPerSecond })
      else { return }
      window.setFrameOrigin(CGPoint(x: screen.visibleFrame.minX, y: screen.visibleFrame.maxY - window.frame.height))
      await rest(1)
      for turn in 0..<8 {
        guard let card = deck.entries.first else { return }
        let right = turn.isMultiple(of: 2)
        let began = CACurrentMediaTime()
        while case let share = (CACurrentMediaTime() - began) / 0.6, share < 1 {
          motion.drag(card.id, to: CGSize(width: (right ? 100 : -100) * share, height: 0))
          await rest(0.008)
        }
        judge(right ? .accept : .dislike)
        await rest(1.1)
      }
    }
  }
#endif
