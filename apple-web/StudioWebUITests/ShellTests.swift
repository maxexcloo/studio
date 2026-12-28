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
    XCTAssert(app.tabBars.buttons["Gallery"].waitForExistence(timeout: 15))
  }

  private func shot(_ name: String) {
    let kept = XCTAttachment(screenshot: app.screenshot())
    kept.name = name
    kept.lifetime = .keepAlways
    add(kept)
  }

  func testSwipesBackFromAChat() {
    app.tabBars.buttons["Chat"].tap()
    let row = app.webViews.staticTexts["Boats at anchor."].firstMatch
    XCTAssert(row.waitForExistence(timeout: 5))
    row.tap()
    XCTAssert(app.navigationBars.buttons["Back"].waitForExistence(timeout: 5))
    let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
    edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
    XCTAssert(app.tabBars.buttons["Chat"].waitForExistence(timeout: 5))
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
    let tile = app.webViews.links.matching(NSPredicate(format: "label BEGINSWITH 'Blue Boathouse'")).firstMatch
    XCTAssert(tile.waitForExistence(timeout: 5))
    tile.press(forDuration: 0.8)
    let delete = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Delete'")).firstMatch
    let animate = app.buttons["Animate"].firstMatch
    XCTAssert(animate.waitForExistence(timeout: 5))
    shot("Held")
    for _ in 0..<3 where !delete.exists { app.buttons["Dislike"].firstMatch.swipeUp() }
    delete.tap()
    // The app's own alert or notice answers, whichever Studio asks for.
    sleep(1)
    shot("Delete")
  }
}
