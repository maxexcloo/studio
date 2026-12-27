import XCTest

/// Uses Dream and Taste against the Studio `Scripts/fixture.sh` runs, dealt by `Scripts/fixture-dream.sh`.
@MainActor
final class DreamTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws {
    continueAfterFailure = false
    #if os(iOS)
      XCUIDevice.shared.orientation = .portrait
    #endif
  }

  /// Each verdict deals the next card, and Undo brings each back in turn.
  func testJudging() {
    open()
    let first = title
    keep("deck")

    deck.swipeRight(velocity: .fast)
    let second = dealt(after: first)
    deck.swipeLeft(velocity: .fast)
    let third = dealt(after: second)
    app.buttons["Like"].firstMatch.tap()
    let fourth = dealt(after: third)
    XCTAssertNotEqual(first, fourth)

    let undo = app.buttons["Undo"].firstMatch
    for card in [third, second, first] {
      undo.tap()
      XCTAssert(shows(card), "Undo brings back \(card), not \(title)")
    }
    XCTAssertFalse(undo.isEnabled)

    // Short of its mark, a drag lets the card go back.
    let from = deck.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 60, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
    pause()
    XCTAssertEqual(title, first)
  }

  func testLandscape() {
    XCUIDevice.shared.orientation = .landscapeLeft
    open()
    keep("landscape")
    app.buttons["Details"].firstMatch.tap(); pause(); keep("landscape-details")
    XCUIDevice.shared.orientation = .portrait
    pause()
  }

  func testDeckScreens() {
    open()
    deck.tap()
    pause()
    keep("full-screen")
    deck.tap()
    pause()
    app.buttons["Details"].firstMatch.tap()
    pause()
    keep("card-details")
    app.swipeUp()
    pause()
    keep("card-details-more")
    dismiss()
    app.buttons["Filters"].firstMatch.tap()
    pause()
    keep("filters")
    app.buttons["Done"].firstMatch.tap()
    pause()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Videos'")).firstMatch.tap()
    pause(3)
    keep("video")
    pill("Status")
    keep("status")
    app.buttons["Done"].firstMatch.tap()
    pause()
    pill("Morning Picks")
    keep("morning")
    app.buttons["Done"].firstMatch.tap()
    pause()
    showImages()
  }

  func testDreamPages() {
    open()
    page("Discards")
    page("Projects") {
      self.app.buttons["Coastal Light"].firstMatch.tap()
      self.pause()
      self.keep("project")
      for index in 1...3 {
        self.app.swipeUp()
        self.pause()
        self.keep("project-\(index)")
      }
      self.app.buttons["Edit"].firstMatch.tap()
      self.pause()
      self.keep("project-form")
      self.app.swipeUp()
      self.pause()
      self.keep("project-form-limits")
      self.app.buttons["Cancel"].firstMatch.tap()
      self.pause()
      self.back()
    }
    page("Suggestions") {
      self.app.swipeUp()
      self.pause()
      self.keep("suggestions-more")
    }
  }

  func testTastePages() {
    open()
    page("Taste") {
      for index in 1...3 {
        self.app.swipeUp()
        self.pause()
        self.keep("taste-\(index)")
      }
    }
    app.buttons["Dream Settings"].firstMatch.tap()
    pause()
    keep("settings")
    do {
      self.app.swipeUp()
      self.pause()
      self.keep("settings-more")
      back()
    }
  }

  /// A gallery item becomes a project's source from its menu.
  func testAddingToAProject() {
    open()
    app.buttons["Gallery"].firstMatch.tap()
    pause(2)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.45)).press(forDuration: 1.2)
    let add = app.buttons["Add to Project…"].firstMatch
    XCTAssert(add.waitForExistence(timeout: 5))
    keep("item-menu")
    add.tap()
    let project = app.buttons["High Country"].firstMatch
    XCTAssert(project.waitForExistence(timeout: 10))
    pause()
    keep("add-to-project")
    project.tap()
    XCTAssert(app.descendants(matching: .any)["Added to High Country"].firstMatch.waitForExistence(timeout: 5))
  }

  /// How smoothly cards follow a finger and fly.
  func testSwiping() {
    open()
    let options = XCTMeasureOptions()
    options.iterationCount = 4
    measure(metrics: [XCTHitchMetric(application: app)], options: options) {
      for _ in 0..<3 {
        deck.swipeRight(velocity: .fast)
        deck.swipeLeft(velocity: .default)
      }
    }
  }

  // MARK: Getting about

  private var deck: XCUIElement { app.descendants(matching: .any)["deck"].firstMatch }

  private var title: String { app.buttons["Details"].firstMatch.value as? String ?? "" }

  private func dealt(after last: String) -> String {
    let next = NSPredicate { _, _ in MainActor.assumeIsolated { !self.title.isEmpty && self.title != last } }
    wait(for: [XCTNSPredicateExpectation(predicate: next, object: nil)], timeout: 5)
    return title
  }

  private func shows(_ card: String) -> Bool {
    let shown = NSPredicate { _, _ in MainActor.assumeIsolated { self.title == card } }
    return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: shown, object: nil)], timeout: 5) == .completed
  }

  /// Opens Dream, signing in the first time.
  private func open() {
    app.launch()
    let server = app.textFields["server"]
    // A tab, or a row of the sidebar.
    let dream = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Dream' AND elementType IN %@", [XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.cell.rawValue, XCUIElement.ElementType.staticText.rawValue])).firstMatch
    let first = NSPredicate { _, _ in MainActor.assumeIsolated { server.exists || dream.exists } }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 20)
    if server.exists {
      server.tap()
      server.typeText((ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799") + "\n")
    }
    XCTAssert(dream.waitForExistence(timeout: 20))
    pause()
    dream.tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 10))
    showImages()
  }

  private func showImages() {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Images'")).firstMatch.tap()
    pause()
  }

  /// Opens one of the places in the strip over the deck.
  private func pill(_ name: String) {
    let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    for _ in 0..<3 where button.frame.maxX > app.frame.maxX {
      let strip = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.9, dy: button.frame.midY))
      strip.press(forDuration: 0.05, thenDragTo: strip.withOffset(CGVector(dx: -app.frame.width * 0.8, dy: 0)))
      pause()
    }
    button.tap()
    pause()
  }

  private func page(_ name: String, _ look: () -> Void = {}) {
    pill(name)
    pause()
    keep(name.lowercased())
    look()
    back()
  }

  private func back() {
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    pause()
  }

  private func dismiss() {
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)
    pause()
  }

  private func pause(_ seconds: Double = 1) { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: seconds) }

  private func keep(_ name: String) {
    let shot = app.screenshot()
    let attachment = XCTAttachment(screenshot: shot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
      try? shot.pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }
  }
}
