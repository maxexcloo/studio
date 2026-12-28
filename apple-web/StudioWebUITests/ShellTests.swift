import XCTest

/// The shell under a real finger, against a fixture at `TEST_RUNNER_SERVER`.
@MainActor
final class ShellTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws {
    continueAfterFailure = false
    let server = ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8901"
    app.launchArguments = ["-connect", server]
    app.launch()
    XCTAssert(app.buttons["Gallery"].firstMatch.waitForExistence(timeout: 15))
  }

  private func shot(_ name: String) {
    let kept = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    kept.name = name
    kept.lifetime = .keepAlways
    add(kept)
  }

  func testSwipesBackFromAChat() {
    app.buttons["Chat"].firstMatch.tap()
    let row = app.webViews.staticTexts["Boats at anchor."].firstMatch
    XCTAssert(row.waitForExistence(timeout: 5))
    row.tap()
    XCTAssert(app.navigationBars.buttons["Back"].waitForExistence(timeout: 5))
    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
    edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
    XCTAssert(app.buttons["Chat"].firstMatch.waitForExistence(timeout: 5))
    sleep(1)
    shot("Swiped Back")
    XCTAssert(row.isHittable)
  }

  func testSwipesBetweenGalleriesAndSearches() {
    app.webViews.firstMatch.swipeLeft()
    let videos = app.segmentedControls.buttons["Videos"]
    expectation(for: NSPredicate(format: "selected == true"), evaluatedWith: videos)
    waitForExpectations(timeout: 5)
    shot("Videos")
    app.segmentedControls.buttons["Images"].tap()
    app.navigationBars.buttons["Search"].firstMatch.tap()
    let field = app.searchFields.firstMatch
    XCTAssert(field.waitForExistence(timeout: 3))
    field.typeText("lighthouse")
    sleep(2)
    shot("Search")
  }

  func testHoldsATileAndDeletes() {
    let tiles = app.webViews.links.matching(NSPredicate(format: "label BEGINSWITH 'Bowl of Dark Grapes'"))
    let tile = tiles.firstMatch
    XCTAssert(tile.waitForExistence(timeout: 5))
    // The fixture gives several items one name.
    let count = tiles.count
    tile.press(forDuration: 0.8)
    // A row only the menu has, as the tiles beneath have a Dislike of their own.
    let animate = app.buttons["Animate"].firstMatch
    XCTAssert(animate.waitForExistence(timeout: 5))
    shot("Held")
    let delete = app.buttons["Delete"].firstMatch
    // Quickly, as a finger resting on a row with a menu of its own opens that.
    let window = app.coordinate(withNormalizedOffset: .zero)
    let point = { (row: CGRect) in window.withOffset(CGVector(dx: row.midX, dy: row.midY)) }
    let (low, high) = (point(app.buttons["Add to Collection"].firstMatch.frame), point(animate.frame))
    for _ in 0..<3 where !delete.exists || !delete.isHittable {
      low.press(forDuration: 0, thenDragTo: high, withVelocity: .fast, thenHoldForDuration: 0)
    }
    delete.tap()
    let sure = app.alerts.buttons["Delete"].firstMatch
    XCTAssert(sure.waitForExistence(timeout: 5))
    shot("Confirms")
    sure.tap()
    expectation(for: NSPredicate { _, _ in MainActor.assumeIsolated { tiles.count == count - 1 } }, evaluatedWith: nil)
    waitForExpectations(timeout: 5)
    shot("Deleted")
  }

  func testTurnsSideways() {
    let tile = app.webViews.links.firstMatch
    XCTAssert(tile.waitForExistence(timeout: 5))
    defer { XCUIDevice.shared.orientation = .portrait }
    for (name, side) in [("Sideways", UIDeviceOrientation.landscapeLeft), ("Upright", .portrait)] {
      XCUIDevice.shared.orientation = side
      sleep(2)
      shot(name)
      XCTAssert(tile.isHittable)
      XCTAssert(app.buttons["Chat"].firstMatch.isHittable)
    }
    app.buttons["Chat"].firstMatch.tap()
    XCUIDevice.shared.orientation = .landscapeLeft
    sleep(2)
    shot("Chat Sideways")
  }
}
