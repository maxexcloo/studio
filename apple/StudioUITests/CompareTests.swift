import XCTest

/// Uses Compare, Iterate and Storyboards against the Studio `Scripts/fixture.sh` runs.
@MainActor
final class CompareTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws { continueAfterFailure = false }

  override func tearDown() async throws { keep("last") }

  func testCompare() throws {
    open("Compare")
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

  func testMatrixAndVideo() throws {
    open("Compare")
    app.buttons["New Comparison…"].firstMatch.tap()
    XCTAssert(app.buttons["vary"].firstMatch.waitForExistence(timeout: 5))
    app.buttons["vary"].firstMatch.tap()
    app.buttons["LoRA"].firstMatch.tap()
    pause()
    keep("setup-lora")
    app.buttons["vary"].firstMatch.tap()
    app.buttons["Prompt & Model"].firstMatch.tap()
    let prompts = app.descendants(matching: .any)["prompts"].firstMatch
    prompts.tap()
    prompts.typeText("a red gum blossom\na snowfield range")
    keep("setup-matrix")
    app.buttons["Cancel"].firstMatch.tap()
    pause()
    let boathouse = app.scrollViews["comparisons"].buttons.matching(NSPredicate(format: "label CONTAINS 'Blue Boathouse'")).firstMatch
    for _ in 0..<30 where !boathouse.waitForExistence(timeout: 1) { app.scrollViews["comparisons"].swipeUp() }
    boathouse.tap()
    XCTAssert(app.scrollViews["matrix"].waitForExistence(timeout: 10))
    pause()
    keep("matrix")
    app.scrollViews["matrix"].swipeLeft()
    app.scrollViews["matrix"].swipeUp()
    pause()
    keep("matrix-scrolled")
    app.navigationBars.buttons.firstMatch.tap()
    app.buttons["Videos"].firstMatch.tap()
    let clip = app.scrollViews["comparisons"].buttons.firstMatch
    XCTAssert(clip.waitForExistence(timeout: 5))
    pause()
    clip.tap()
    pause(); pause()
    keep("video-grid")
    app.buttons["Split"].firstMatch.tap()
    pause(); pause()
    keep("video-split")
    app.buttons["Grid"].firstMatch.tap()
  }

  func testIterate() throws {
    open("Iterate")
    let list = app.descendants(matching: .any)["sessions"].firstMatch
    XCTAssert(list.waitForExistence(timeout: 10))
    pause()
    keep("sessions")
    app.buttons["New Session"].firstMatch.tap()
    let field = app.descendants(matching: .any)["change"].firstMatch
    XCTAssert(field.waitForExistence(timeout: 5))
    keep("session-new")
    field.tap()
    field.typeText("a blue boathouse on a jetty")
    app.buttons["Generate"].firstMatch.tap()
    pause()
    keep("session-running")
    let steps = app.scrollViews["steps"]
    XCTAssert(steps.buttons.element(boundBy: 1).waitForExistence(timeout: 20))
    pause(); pause(); pause(); pause()
    field.tap()
    field.typeText("fixture:reply {\"prompt\":\"A blue boathouse at sunset\"}")
    app.buttons["Generate"].firstMatch.tap()
    pause()
    keep("session-changing")
    pause(); pause(); pause(); pause(); pause(); pause()
    keep("session-changed")
    app.buttons["Vary"].firstMatch.tap()
    pause()
    keep("session-vary")
    app.buttons["Generate"].firstMatch.tap()
    pause()
    keep("session-varying")
    pause(); pause(); pause(); pause(); pause(); pause()
    keep("session-varied")
    if app.buttons["Iterate Actions"].exists { app.buttons["Iterate Actions"].firstMatch.tap() }
    app.buttons["Rename…"].firstMatch.tap()
    app.textFields["Title"].firstMatch.typeText(" Renamed")
    app.buttons["Rename"].firstMatch.tap()
    pause()
    keep("session-renamed")
  }

  func testStoryboards() throws {
    open("Storyboards")
    XCTAssert(app.buttons["New Storyboard"].firstMatch.waitForExistence(timeout: 10))
    pause()
    app.buttons["New Storyboard"].firstMatch.tap()
    let title = app.textFields["Title"].firstMatch
    XCTAssert(title.waitForExistence(timeout: 5))
    title.tap()
    title.typeText("Harbour Morning")
    let brief = app.descendants(matching: .any)["brief"].firstMatch
    brief.tap()
    brief.typeText("A container port wakes up as the first ship comes in.")
    keep("storyboard-new")
    app.navigationBars["New Storyboard"].buttons["Create"].tap()
    let add = app.buttons["New Shot"].firstMatch
    XCTAssert(add.waitForExistence(timeout: 10))
    for prompt in ["Cranes against a pink sky", "A tug crosses the harbour", "Containers swing ashore"] {
      add.tap()
      let field = app.descendants(matching: .any)["shot-prompt"].firstMatch
      XCTAssert(field.waitForExistence(timeout: 5))
      field.tap()
      field.typeText(prompt)
      if prompt.hasPrefix("Cranes") { keep("shot-new") }
      app.buttons["Add"].firstMatch.tap()
      XCTAssert(app.staticTexts[prompt].waitForExistence(timeout: 5))
      pause()
    }
    keep("storyboard")
    app.staticTexts["Containers swing ashore"].press(forDuration: 1, thenDragTo: app.staticTexts["Cranes against a pink sky"])
    pause()
    keep("storyboard-moved")
    app.buttons["Write…"].firstMatch.tap()
    pause()
    keep("storyboard-write")
    app.buttons["Replace"].firstMatch.tap()
    pause(); pause(); pause(); pause()
    keep("storyboard-written")
    app.buttons["Chat About This"].firstMatch.tap()
    pause(); pause()
    keep("storyboard-chat")
    back()
    XCTAssert(add.waitForExistence(timeout: 5))
    app.navigationBars.buttons.firstMatch.tap()
    pause()
    keep("storyboards")
  }

  func testEveryAxis() throws {
    open("Compare")
    for axis in ["Prompt", "Model", "Resolution", "LoRA", "Prompt & Model"] {
      let new = app.buttons["New Comparison…"].firstMatch
      XCTAssert(new.waitForExistence(timeout: 10))
      new.tap()
      let vary = app.buttons["vary"].firstMatch
      XCTAssert(vary.waitForExistence(timeout: 5))
      vary.tap()
      app.buttons[axis].firstMatch.tap()
      pause()
      let words = axis.hasPrefix("Prompt") ? "prompts" : "prompt"
      let field = app.descendants(matching: .any)[words].firstMatch
      if !field.exists || !field.isHittable { app.swipeUp() }
      field.tap()
      field.typeText(axis.hasPrefix("Prompt") ? "a red gum blossom\na snowfield range" : "a mug of coffee on timber")
      switch axis {
      case "Model": choose(["Fixture Pool", "Fixture Image", "Fixture Pool"])
      case "Prompt & Model": choose(["Fixture Pool", "Fixture Image", "Fixture Pool"], runs: 16)
      case "Resolution": choose(["1K", "2K", "4K", "Standard", "High"])
      case "LoRA":
        if !compare.isEnabled {
          app.swipeDown()
          app.buttons["Choose LoRAs"].firstMatch.tap()
          app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'adapter'")).firstMatch.tap()
          app.navigationBars.buttons.firstMatch.tap()
        }
      default: break
      }
      keep("axis-\(axis)-setup")
      XCTAssert(compare.isEnabled)
      compare.tap()
      let made = app.scrollViews[axis == "Prompt & Model" ? "matrix" : "comparison"]
      XCTAssert(made.waitForExistence(timeout: 10), axis)
      XCTAssert(app.buttons["Pick Winner"].firstMatch.waitForExistence(timeout: 20), axis)
      pause()
      if axis == "Prompt & Model" {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Run Remaining'")).firstMatch.tap()
        XCTAssert(app.buttons["Stop Here"].waitForNonExistence(timeout: 20))
        pause()
      }
      keep("axis-\(axis)")
      back()
    }
  }

  func testSessionActions() throws {
    open("Iterate")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Blue Boathouse'")).firstMatch
    XCTAssert(row.waitForExistence(timeout: 10))
    row.swipeRight()
    app.buttons["Pin"].firstMatch.tap()
    XCTAssert(app.staticTexts["Pinned"].waitForExistence(timeout: 5))
    keep("sessions-pinned")
    row.swipeRight()
    app.buttons["Unpin"].firstMatch.tap()
    XCTAssert(app.staticTexts["Pinned"].waitForNonExistence(timeout: 5))

    let search = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == 'Search Iterate'")).firstMatch
    if !search.exists { app.collectionViews.firstMatch.swipeDown() }
    search.tap()
    search.typeText("lighthouse")
    XCTAssert(row.waitForNonExistence(timeout: 5))
    keep("sessions-searched")
    app.buttons.matching(NSPredicate(format: "label CONTAINS 'White Lighthouse'")).firstMatch.tap()

    let more = app.scrollViews["steps"].buttons["Continue From Here"].firstMatch
    XCTAssert(more.waitForExistence(timeout: 10))
    keep("session-opened")
    app.scrollViews["steps"].buttons["Edit Prompt"].firstMatch.tap()
    pause()
    keep("session-edit")
    app.buttons["Cancel"].firstMatch.tap()
    if app.keyboards.firstMatch.exists { app.scrollViews["steps"].swipeDown() }
    app.scrollViews["steps"].buttons["Continue From Here"].firstMatch.tap()
    pause(); pause()
    keep("session-continued")
    let field = app.descendants(matching: .any)["change"].firstMatch
    field.tap()
    field.typeText("fixture:reply {\"prompt\":\"A white lighthouse in fog\"}")
    app.buttons["Generate"].firstMatch.tap()
    pause(); pause(); pause(); pause(); pause(); pause()
    keep("session-continued-changed")
  }

  // MARK: Helpers

  private var compare: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Compare'")).firstMatch }

  /// Ticks rows until there are enough runs, as those ticked last time still are.
  private func choose(_ rows: [String], runs: Int = 2) {
    for row in rows where !(2...16).contains(where: { $0 >= runs && app.buttons["Compare · \($0)"].exists }) {
      let check = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
      if !check.exists || !check.isHittable { app.swipeUp() }
      if check.exists { check.tap() }
    }
  }

  private func back() { app.navigationBars.buttons.matching(NSPredicate(format: "label IN {'Back', 'Comparisons', 'Harbour Morning'}")).firstMatch.tap() }

  private func open(_ place: String) {
    app.launchArguments = ["-connect", ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"]
    app.launch()
    XCTAssert(app.scrollViews["gallery-views"].buttons["Iterate"].waitForExistence(timeout: 40))
    pause()
    let views = app.scrollViews["gallery-views"]
    let button = views.buttons[place]
    XCTAssert(button.waitForExistence(timeout: 5))
    pause()
    for _ in 0..<8 where button.frame.maxX > views.frame.maxX - 90 {
      views.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5))
        .press(forDuration: 0.05, thenDragTo: views.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0.1)
    }
    button.tap()
  }

  private func pause() { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: 1) }

  private func keep(_ name: String) {
    guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
    try? app.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
  }
}
