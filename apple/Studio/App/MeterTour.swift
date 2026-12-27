#if MEASURE && os(macOS)
  import AppKit
  import StudioKit

  /// Uses the viewer, Create and the mask brush by itself, counting the frames of each: `-meter-tour YES`.
  enum MeterTour {
    static func start(_ session: Session) {
      guard UserDefaults.standard.bool(forKey: "meter-tour") else { return }
      Task { await run(session) }
    }

    private static func rest(_ seconds: Double) async { try? await Task.sleep(for: .seconds(seconds)) }

    private static func run(_ session: Session) async {
      await rest(6)
      guard let window = NSApp.windows.first(where: \.isVisible),
        let screen = NSScreen.screens.max(by: { $0.maximumFramesPerSecond < $1.maximumFramesPerSecond })
      else { return }
      window.setFrameOrigin(CGPoint(x: screen.visibleFrame.minX, y: screen.visibleFrame.maxY - window.frame.height))
      await rest(1)
      let router = session.router
      let query = GalleryQuery()
      let items = session.list(query).items
      for round in 0..<3 {
        Meter.watch("open item", for: 1)
        router.open(.item(ItemRoute(id: items[round * 7].id, among: query)))
        await rest(2)
        for _ in 0..<4 {
          Meter.watch("next item", for: 0.6)
          key(window, NSRightArrowFunctionKey, code: 124)
          await rest(1)
        }
        if let zoom = window.contentView.flatMap(find) {
          for closer in [true, false] {
            Meter.watch(closer ? "zoom in" : "zoom out", for: 1) { [weak zoom] elapsed in
              guard let zoom else { return }
              let middle = CGPoint(x: zoom.documentView!.bounds.midX, y: zoom.documentView!.bounds.midY)
              zoom.setMagnification(zoom.magnification * (closer ? 1 + 1.6 * elapsed : 1 - 1.6 * elapsed), centeredAt: middle)
            }
            await rest(1.4)
          }
        }
        Meter.watch("close item", for: 1)
        router[.gallery].removeLast()
        await rest(1.6)
      }

      session.composer.draft = Draft()
      Meter.watch("open Create", for: 1.2)
      router.sheet = .composer(.blank)
      await rest(3)
      guard let create = NSApp.windows.first(where: { $0.title == "Create" && $0.isVisible }) else { return }
      create.setFrameOrigin(CGPoint(x: screen.visibleFrame.minX + 300, y: screen.visibleFrame.maxY - create.frame.height))
      await rest(1)
      let words = Array("A red kite over dunes at dusk, long shadows and a cold wind off the sea. ")
      var (frame, at) = (0, 0)
      Meter.watch("type", for: 6) { [weak create] _ in
        frame += 1
        // About twenty letters a second, faster than anyone types.
        guard frame % 6 == 0, let text = create?.firstResponder as? NSTextView else { return }
        text.insertText(String(words[at % words.count]), replacementRange: text.selectedRange())
        at += 1
      }
      await rest(7)
      Meter.mark("typed \(session.composer.draft.prompt.count) letters")

      router.sheet = .composer(.edit(items[0].id))
      // Time for the script to press Paint Mask.
      await rest(14)
      var turn = 0.0
      func mouse(_ type: NSEvent.EventType) {
        let point = CGPoint(x: create.frame.width / 2 + 120 * cos(turn), y: create.frame.height / 2 + 60 + 80 * sin(turn * 1.3))
        if let event = NSEvent.mouseEvent(
          with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: create.windowNumber,
          context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { create.sendEvent(event) }
      }
      for _ in 0..<3 {
        mouse(.leftMouseDown)
        Meter.watch("paint", for: 3) { elapsed in
          turn += 3 * elapsed
          mouse(.leftMouseDragged)
        }
        await rest(3.3)
        mouse(.leftMouseUp)
        await rest(0.3)
      }
      Meter.mark("tour done")
    }

    private static func find(in view: NSView) -> ZoomScrollView? {
      (view as? ZoomScrollView) ?? view.subviews.lazy.compactMap(find).first
    }

    private static func key(_ window: NSWindow, _ key: Int, code: UInt16) {
      let text = String(UnicodeScalar(key)!)
      if let event = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: [.function, .numericPad], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code)
      { window.sendEvent(event) }
    }
  }
#endif
