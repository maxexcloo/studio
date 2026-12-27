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
    closeDetails()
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

  func testCivitaiMore() {
    open("Civitai")
    app.buttons["Search"].firstMatch.tap()
    app.typeText("https://civitai.com/models/101\n")
    pause(3)
    keep("model-lora")
    app.swipeUp()
    pause()
    keep("model-lora-below")
    back()
    app.segmentedControls.buttons["Images"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    tiles.element(boundBy: 0).tap()
    pause(2)
    app.buttons["Like"].firstMatch.tap()
    app.buttons["Details"].firstMatch.tap()
    pause(2)
    app.swipeUp()
    pause()
    keep("details-models")
    let clone = app.buttons["Clone…"].firstMatch
    for _ in 0..<4 where !(clone.exists && clone.isHittable) {
      app.swipeUp()
      pause()
    }
    keep("details-lower")
    if clone.exists {
      clone.tap()
      pause(3)
      keep("clone")
      app.buttons["Cancel"].firstMatch.tap()
      pause()
    }
    if app.buttons["Recreate"].firstMatch.isHittable {
      app.buttons["Recreate"].firstMatch.tap()
      pause(3)
      keep("recreate")
    }
  }

  func testLooks() {
    open("Civitai")
    app.segmentedControls.buttons["Videos"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    tiles.firstMatch.tap()
    pause(3)
    keep("video-viewer")
    back()
    app.segmentedControls.buttons["Reddit"].tap()
    app.segmentedControls.buttons["All"].tap()
    pause(2)
    app.buttons["View"].firstMatch.tap()
    pause()
    app.buttons["Feed"].firstMatch.tap()
    pause(2)
    keep("feed")
    app.swipeUp()
    pause(3)
    keep("feed-scrolled")
    app.buttons["View"].firstMatch.tap()
    pause()
    app.buttons["Default"].firstMatch.tap()
    pause()
    app.buttons["places"].firstMatch.tap()
    pause()
    app.buttons["Hidden"].firstMatch.tap()
    pause()
    keep("hidden")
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
    closeDetails()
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
    app.segmentedControls.buttons["Media"].tap()
    pause(2)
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
    if app.buttons["Done"].exists { app.buttons["Done"].firstMatch.tap() }
    pause()
    app.buttons["places"].firstMatch.tap()
    pause()
    app.buttons["New Feed…"].firstMatch.tap()
    pause()
    app.textFields["Name"].tap()
    app.typeText("Landscapes \(Int(Date.now.timeIntervalSince1970))")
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

  /// Beside the picture where there is room, else over its lower half.
  private func closeDetails() {
    let button = app.buttons["Details"].firstMatch
    if button.exists, button.isHittable { return button.tap() }
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.49)).press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
    pause()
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
