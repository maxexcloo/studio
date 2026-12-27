import XCTest

/// Uses the app against the Studio `Scripts/fixture.sh` runs.
@MainActor
final class StudioTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws {
    continueAfterFailure = false
  }

  func testGalleryAndViewer() throws {
    open()
    let tiles = app.scrollViews["gallery"].buttons
    keep("gallery")

    app.swipeUp()
    app.swipeUp()
    keep("gallery-scrolled")
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)

    tiles.element(boundBy: 1).tap()
    XCTAssert(app.buttons["Like"].firstMatch.waitForExistence(timeout: 5))
    pause()
    keep("viewer")
    app.swipeLeft()
    pause()
    keep("viewer-next")
    app.windows.firstMatch.doubleTap()
    pause()
    keep("viewer-zoomed")
    app.windows.firstMatch.doubleTap()
    app.buttons["Details"].firstMatch.tap()
    pause()
    keep("details")
    app.swipeDown(velocity: .fast)
    pause()
    app.navigationBars.buttons.firstMatch.tap()
    pause()
    keep("back")
  }

  func testLaunch() {
    open()
    app.terminate()
    measure(metrics: [XCTApplicationLaunchMetric()]) { app.launch() }
  }

  func testScrolling() {
    open()
    let gallery = app.scrollViews["gallery"]
    let options = XCTMeasureOptions()
    options.invocationOptions = [.manuallyStop]
    options.iterationCount = 5
    measure(metrics: [XCTHitchMetric(application: app), XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options) {
      gallery.swipeUp(velocity: .fast)
      gallery.swipeUp(velocity: .fast)
      stopMeasuring()
      gallery.swipeDown(velocity: .fast)
      gallery.swipeDown(velocity: .fast)
    }
  }

  /// Opens the app on the gallery, signing in the first time.
  private func open() {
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
  }

  private func pause() { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: 1) }

  /// Keeps a screenshot in the results, and in the folder `SHOTS` names.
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
