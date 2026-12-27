import XCTest

/// Uses Compare, Iterate and Storyboards against the Studio `Scripts/fixture.sh` runs.
@MainActor
final class CompareTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws { continueAfterFailure = false }

  func testCompare() throws {
    open("Comparisons")
    let first = app.scrollViews["comparisons"].buttons.firstMatch
    XCTAssert(first.waitForExistence(timeout: 10))
    pause()
    keep("comparisons")

    app.buttons["New Comparison…"].firstMatch.tap()
    XCTAssert(app.buttons["Cancel"].waitForExistence(timeout: 5))
    app.buttons["vary"].firstMatch.tap()
    app.buttons["Seed"].firstMatch.tap()
    let prompt = app.descendants(matching: .any)["prompt"].firstMatch
    prompt.tap()
    prompt.typeText("a lighthouse at dusk")
    keep("setup-seed")
    app.buttons["Compare · 4"].firstMatch.tap()

    let grid = app.scrollViews["comparison"]
    XCTAssert(grid.waitForExistence(timeout: 10))
    keep("compare-running")
    let done = grid.buttons.element(boundBy: 3)
    XCTAssert(done.waitForExistence(timeout: 20))
    pause()
    keep("compare-grid")
    done.tap()
    app.buttons["Pick Winner"].firstMatch.tap()
    XCTAssert(app.buttons["Continue in Iterate"].waitForExistence(timeout: 5))
    keep("compare-winner")

    app.buttons["Split"].firstMatch.tap()
    let split = app.descendants(matching: .any)["split"].firstMatch
    XCTAssert(split.waitForExistence(timeout: 5))
    pause()
    keep("compare-split")
    split.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .press(forDuration: 0.05, thenDragTo: split.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)))
    pause()
    keep("compare-split-dragged")
    split.pinch(withScale: 3, velocity: 3)
    pause()
    keep("compare-split-zoomed")
    app.buttons["Grid"].firstMatch.tap()
  }

  // MARK: Helpers

  private func open(_ place: String) {
    app.launch()
    let server = app.textFields["server"]
    let gallery = app.scrollViews["gallery"]
    let first = NSPredicate { _, _ in server.exists || gallery.exists }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 20)
    if server.exists {
      server.tap()
      server.typeText((ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799") + "\n")
    }
    XCTAssert(gallery.buttons.firstMatch.waitForExistence(timeout: 20))
    pause()
    app.buttons["gallery-places"].firstMatch.tap()
    let row = app.buttons[place].firstMatch
    XCTAssert(row.waitForExistence(timeout: 5))
    row.tap()
  }

  private func pause() { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: 1) }

  private func keep(_ name: String) {
    guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
    try? app.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
  }
}
