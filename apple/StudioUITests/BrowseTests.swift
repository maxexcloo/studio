import XCTest

/// Uses Browse against a Studio whose Civitai and Reddit are stand-ins.
@MainActor
final class BrowseTests: XCTestCase {
  private let app = XCUIApplication()
  private var tiles: XCUIElementQuery { app.buttons.matching(identifier: "find") }

  override func setUp() async throws { continueAfterFailure = false }

  func testCivitai() {
    open("Civitai")
    keep("civitai-models")
    app.buttons["Filters"].firstMatch.tap()
    pause()
    keep("civitai-filters")
    app.buttons["Done"].firstMatch.tap()
    tiles.firstMatch.tap()
    pause(2)
    keep("civitai-model")
    app.swipeUp()
    pause()
    keep("civitai-model-below")
    back()
    app.segmentedControls.buttons["Images"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    pause(2)
    keep("civitai-images")
    app.swipeUp()
    app.swipeUp()
    pause(2)
    keep("civitai-images-scrolled")
    tiles.element(boundBy: 2).tap()
    pause(2)
    keep("civitai-viewer")
    app.swipeLeft()
    pause(2)
    keep("civitai-viewer-next")
    app.buttons["Details"].firstMatch.tap()
    pause(2)
    keep("civitai-details")
    app.buttons["Details"].firstMatch.tap()
    pause()
    back()
    pause()
    keep("civitai-back")
  }

  func testCivitaiVideosAndReview() {
    open("Civitai")
    app.segmentedControls.buttons["Videos"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    pause(4)
    keep("civitai-videos")
    app.segmentedControls.buttons["Images"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    tiles.firstMatch.press(forDuration: 1)
    pause()
    keep("civitai-menu")
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.1)).tap()
    pause()
    app.buttons["Review"].firstMatch.tap()
    pause(3)
    keep("review")
    app.buttons["Skip"].firstMatch.tap()
    pause()
    app.buttons["Like"].firstMatch.tap()
    pause()
    app.swipeLeft()
    pause()
    keep("review-judged")
    app.buttons["Undo"].firstMatch.tap()
    pause()
    keep("review-undone")
  }

  func testReddit() {
    open("Reddit")
    keep("reddit")
    app.buttons["places"].firstMatch.tap()
    pause()
    keep("reddit-places")
    app.buttons["Popular"].firstMatch.tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    tiles.firstMatch.tap()
    pause(2)
    keep("reddit-viewer")
    app.buttons["Details"].firstMatch.tap()
    pause(2)
    keep("reddit-details")
    app.buttons["Details"].firstMatch.tap()
    pause()
    back()
    app.segmentedControls.buttons["Posts"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    pause()
    keep("reddit-posts")
    tiles.firstMatch.tap()
    pause(2)
    keep("reddit-post")
    app.swipeUp()
    pause()
    keep("reddit-comments")
  }

  func testRedditSelectAndFeed() {
    open("Reddit")
    app.buttons["View"].firstMatch.tap()
    pause()
    keep("reddit-view-menu")
    app.buttons["Select"].firstMatch.tap()
    tiles.element(boundBy: 0).tap()
    tiles.element(boundBy: 1).tap()
    pause()
    keep("reddit-selected")
    app.buttons["Import"].firstMatch.tap()
    pause(4)
    keep("reddit-imported")
    app.buttons["places"].firstMatch.tap()
    pause()
    app.buttons["New Feed…"].firstMatch.tap()
    pause()
    app.textFields["Name"].tap()
    app.typeText("Landscapes")
    app.textFields["Add Subreddits"].tap()
    app.typeText("earthporn+pics\n")
    pause()
    keep("reddit-feed")
    app.buttons["Save"].firstMatch.tap()
    pause()
    app.buttons["Search"].firstMatch.tap()
    app.typeText("pics")
    pause(2)
    keep("reddit-search")
  }

  // MARK: Helpers

  private func open(_ site: String) {
    app.launchArguments = ["-browse.site", site.lowercased()]
    app.launch()
    let server = app.textFields["server"]
    let browse = app.buttons["Browse"].firstMatch
    let first = NSPredicate { _, _ in server.exists || browse.exists }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 40)
    if server.exists {
      server.tap()
      server.typeText((ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799") + "\n")
    }
    XCTAssert(browse.waitForExistence(timeout: 30))
    browse.tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 30))
    pause(2)
  }

  private func back() { app.navigationBars.buttons.firstMatch.tap() }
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
