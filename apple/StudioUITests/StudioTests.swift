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
    let tiles = app.collectionViews["gallery"].cells
    keep("gallery")

    app.swipeUp()
    app.swipeUp()
    keep("gallery-scrolled")
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)

    tiles.element(boundBy: 0).tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 5))
    pause()
    keep("viewer")
    app.windows.firstMatch.doubleTap()
    pause(3)
    keep("viewer-zoomed")
    app.windows.firstMatch.doubleTap()
    app.windows.firstMatch.tap()
    pause()
    app.swipeLeft()
    pause()
    keep("viewer-next")
    app.buttons["Details"].firstMatch.tap()
    pause()
    keep("details")
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.25))
      .press(forDuration: 0.01, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.25)))
    pause()
    keep("details-next")
    app.buttons["Details"].firstMatch.tap()
    pause()
    app.navigationBars.buttons.firstMatch.tap()
    pause()
    keep("back")
  }

  func testNarrowing() {
    open()
    let tiles = app.collectionViews["gallery"].cells
    app.buttons["Search"].firstMatch.tap()
    app.typeText("lighthouse")
    pause(2)
    keep("search")
    XCTAssert(tiles.firstMatch.label.localizedCaseInsensitiveContains("lighthouse"))
    app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'Cancel'}")).firstMatch.tap()
    pause()

    app.buttons["Filters"].firstMatch.tap()
    pause()
    keep("filters")
    app.buttons["Done"].firstMatch.tap()

    app.buttons["Sort & Size"].firstMatch.tap()
    pause()
    keep("sort-menu")
    app.buttons["Newest First"].firstMatch.tap()
    app.buttons["Select"].firstMatch.tap()
    tiles.element(boundBy: 0).tap()
    tiles.element(boundBy: 2).tap()
    XCTAssert(app.staticTexts["2 Selected"].exists)
    // Dragging across tiles takes in each one.
    tiles.element(boundBy: 3).press(forDuration: 0.05, thenDragTo: tiles.element(boundBy: 5))
    XCTAssert(app.staticTexts["5 Selected"].waitForExistence(timeout: 2))
    keep("selected")
    app.buttons["Like"].firstMatch.tap()
    pause()
    app.buttons["Done"].firstMatch.tap()
    pause()
    tiles.element(boundBy: 1).press(forDuration: 1)
    pause()
    keep("item-menu")
  }

  /// Upscales from the viewer's bar, on the fixture's stand-in for Radiance.
  func testUpscaling() {
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 1).tap()
    let upscale = app.buttons["Upscale"].firstMatch
    XCTAssert(upscale.waitForExistence(timeout: 5))
    upscale.tap()
    pause()
    keep("upscale-menu")
    app.collectionViews.buttons.firstMatch.tap()
    XCTAssert(app.buttons["Upscaling"].waitForExistence(timeout: 5))
    keep("upscaling")
  }

  func testVideoAndAudio() {
    open()
    let tiles = app.collectionViews["gallery"].cells
    for (kind, name) in [("Videos", "video"), ("Audio", "audio")] {
      app.segmentedControls.buttons[kind].firstMatch.tap()
      XCTAssert(tiles.firstMatch.waitForExistence(timeout: 5))
      pause()
      keep(name + "-gallery")
      tiles.firstMatch.tap()
      pause(2)
      keep(name)
      if name == "video" {
        app.buttons["Pause"].firstMatch.tap()
        XCTAssert(app.buttons["Play"].firstMatch.waitForExistence(timeout: 3))
      }
      app.navigationBars.buttons.firstMatch.tap()
      pause()
    }
  }

  func testLaunch() {
    open()
    app.terminate()
    measure(metrics: [XCTApplicationLaunchMetric()]) { app.launch() }
  }

  func testScrolling() {
    open()
    let gallery = app.collectionViews["gallery"]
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
    let gallery = app.collectionViews["gallery"]
    let first = NSPredicate { _, _ in server.exists || gallery.exists }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 20)
    if server.exists {
      server.tap()
      server.typeText((ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799") + "\n")
    }
    XCTAssert(gallery.cells.firstMatch.waitForExistence(timeout: 20))
    pause()
  }

  private func pause(_ seconds: Double = 1) { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: seconds) }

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
