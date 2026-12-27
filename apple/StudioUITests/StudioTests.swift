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
    let close = app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'Cancel'}")).firstMatch
    if close.exists {
      close.tap()
    } else {
      // iPad keeps the field open, with only its text to clear.
      app.buttons["Clear text"].firstMatch.tap()
      app.typeText("\n")
    }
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

  /// Writes a prompt, looks through the composer's choices and makes images on the fixture.
  func testCreating() {
    open()
    app.buttons["Create"].firstMatch.tap()
    let prompt = app.descendants(matching: .any)["prompt"].firstMatch
    XCTAssert(prompt.waitForExistence(timeout: 5))
    if app.buttons["Clear"].firstMatch.isEnabled { app.buttons["Clear"].firstMatch.tap() }
    keep("create")
    prompt.tap()
    prompt.typeText("a red lighthouse in the snow")
    pause()
    keep("create-typed")
    app.buttons["Recent"].firstMatch.tap()
    pause()
    keep("create-recent")
    app.navigationBars.buttons.firstMatch.tap()
    pause()
    app.swipeUp()
    pause()
    keep("create-lower")
    app.buttons["Add LoRA…"].firstMatch.tap()
    pause(2)
    keep("create-loras")
    app.navigationBars.buttons.firstMatch.tap()
    app.swipeDown()
    pause()
    app.descendants(matching: .any)["model"].firstMatch.tap()
    pause()
    keep("create-model")
    app.navigationBars.buttons.firstMatch.tap()
    pause()
    app.buttons["generate"].firstMatch.tap()
    // Review Prompt First, on unless turned off, shows the enhanced prompt before anything runs.
    if app.staticTexts["Prompt enhanced"].waitForExistence(timeout: 5) {
      keep("create-reviewed")
      app.buttons["generate"].firstMatch.tap()
    }
    let made = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Making'")).firstMatch
    XCTAssert(made.waitForExistence(timeout: 5))
    keep("create-sent")
  }

  /// Edits, animates and recreates an item from the viewer's bar.
  func testMakingFromAnItem() {
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 6).tap()
    for action in ["Edit", "Animate", "Recreate"] {
      let button = app.buttons[action].firstMatch
      XCTAssert(button.waitForExistence(timeout: 5))
      button.tap()
      pause(2)
      keep("from-" + action.lowercased())
      if action == "Edit" {
        app.buttons["Paint Mask…"].firstMatch.tap()
        pause(2)
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
          .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)))
        pause()
        keep("mask")
        app.buttons["Done"].firstMatch.tap()
        pause()
        keep("masked")
      }
      app.buttons["Close"].firstMatch.tap()
      pause()
    }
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
