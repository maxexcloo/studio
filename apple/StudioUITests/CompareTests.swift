import XCTest

private struct Refused: Error { let words: String }

/// Uses Compare, Iterate and Storyboards against the Studio `Scripts/fixture.sh` runs.
@MainActor
final class CompareTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws { continueAfterFailure = false }

  override func tearDown() async throws { keep("last-\(name.filter(\.isLetter))") }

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
    back()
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
    let steps = app.collectionViews["steps"]
    XCTAssert(steps.buttons["Edit Prompt"].firstMatch.waitForExistence(timeout: 20))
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
    // A varied step's pictures each offer the same as a step does.
    XCTAssertGreaterThanOrEqual(steps.buttons.matching(identifier: "Continue From Here").allElementsBoundByIndex.count(where: \.isHittable), 4)
    choose("Rename…", in: "Session Actions")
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
    back()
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
          let lora = app.collectionViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Analogue Film'")).firstMatch
          XCTAssert(lora.waitForExistence(timeout: 10))
          lora.tap()
          app.navigationBars["LoRAs"].buttons.firstMatch.tap()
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

    let search = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == 'Search Sessions'")).firstMatch
    if !search.exists { app.collectionViews.firstMatch.swipeDown() }
    search.tap()
    search.typeText("lighthouse")
    XCTAssert(row.waitForNonExistence(timeout: 5))
    keep("sessions-searched")
    app.buttons.matching(NSPredicate(format: "label CONTAINS 'White Lighthouse'")).firstMatch.tap()

    let more = app.collectionViews["steps"].buttons["Continue From Here"].firstMatch
    XCTAssert(more.waitForExistence(timeout: 10))
    keep("session-opened")
    app.collectionViews["steps"].buttons["Edit Prompt"].firstMatch.tap()
    pause()
    keep("session-edit")
    app.buttons["Cancel"].firstMatch.tap()
    if app.keyboards.firstMatch.exists { app.collectionViews["steps"].swipeDown() }
    app.collectionViews["steps"].buttons["Continue From Here"].firstMatch.tap()
    pause(); pause()
    keep("session-continued")
    let field = app.descendants(matching: .any)["change"].firstMatch
    field.tap()
    field.typeText("fixture:reply {\"prompt\":\"A white lighthouse in fog\"}")
    app.buttons["Generate"].firstMatch.tap()
    pause(); pause(); pause(); pause(); pause(); pause()
    keep("session-continued-changed")
  }

  func testComparisonActions() throws {
    // Enough ahead of it that a side is still waiting when it is stopped.
    for _ in 0..<8 { _ = try send("POST", "jobs", #"{"kind":"image","model":"fixture-image","request":{"prompt":"A quiet pier"}}"#) }
    let made = try send("POST", "plugins/compare/comparisons", """
      {"prompt":"A harbour at dawn","vary":{"axis":"seed","values":[11,12],
       "base":{"kind":"image","model":"fixture-image","settings":{"count":1,"steps":4}}}}
      """)
    let id = try XCTUnwrap(made["id"] as? Int)
    // Stopped, one side offers Retry.
    let variants = try send("GET", "plugins/compare/comparisons/\(id)")["variants"] as? [[String: Any]]
    _ = try send("DELETE", "jobs/\(variants?.last?["jobId"] as? Int ?? 0)")

    open("Compare")
    let mine = app.scrollViews["comparisons"].buttons.matching(NSPredicate(format: "label CONTAINS 'Harbour at Dawn' OR label CONTAINS 'harbour at dawn'")).firstMatch
    XCTAssert(mine.waitForExistence(timeout: 10))
    mine.tap()
    let grid = app.scrollViews["comparison"]
    XCTAssert(grid.waitForExistence(timeout: 10))
    pause()
    keep("actions-stopped")
    if app.buttons["Retry"].waitForExistence(timeout: 3) {
      app.buttons["Retry"].firstMatch.tap()
      XCTAssert(app.buttons["Retry"].waitForNonExistence(timeout: 20), "Retry")
    } else {
      XCTFail("nothing to retry")
    }
    let sides = grid.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Select' OR label BEGINSWITH 'Open'"))
    XCTAssert(sides.element(boundBy: 1).waitForExistence(timeout: 20))

    app.buttons["Add Variant"].firstMatch.tap()
    app.buttons["New Seed"].firstMatch.tap()
    XCTAssert(sides.element(boundBy: 2).waitForExistence(timeout: 20), "Add Variant")
    keep("actions-added")

    sides.element(boundBy: 1).tap()
    app.buttons["Pick Winner"].firstMatch.tap()
    XCTAssert(app.buttons["Clear Winner"].waitForExistence(timeout: 5))
    app.buttons["Clear Winner"].firstMatch.tap()
    XCTAssert(app.buttons["Pick Winner"].waitForExistence(timeout: 5), "Clear Winner")

    choose("Rename…", in: "Comparison")
    let title = app.textFields["Title"].firstMatch
    XCTAssert(title.waitForExistence(timeout: 5))
    let name = "Harbour \(id)"
    title.typeText(name)
    app.buttons["Rename"].firstMatch.tap()
    XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch.waitForExistence(timeout: 5), "Rename")

    app.buttons["Compare with Changes"].firstMatch.tap()
    XCTAssert(app.buttons["vary"].firstMatch.waitForExistence(timeout: 5))
    pause()
    keep("actions-changes")
    compare.tap()
    XCTAssert(app.buttons["Cancel"].waitForNonExistence(timeout: 10), "Compare with Changes")
    pause()
    keep("actions-changed")
    app.buttons["Compare Again"].firstMatch.tap()
    pause(); pause()
    keep("actions-again")
    back()
    pause()
    back()
    pause()

    app.buttons["Archive"].firstMatch.tap()
    let toggle = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Archived'")).firstMatch
    XCTAssert(toggle.waitForExistence(timeout: 10), "Archive")
    toggle.tap()
    let kept = app.scrollViews["comparisons"].buttons.matching(NSPredicate(format: "label CONTAINS %@", name.capitalized)).firstMatch
    XCTAssert(kept.waitForExistence(timeout: 10), "Archived")
    keep("actions-archived")
    kept.tap()
    XCTAssert(grid.waitForExistence(timeout: 5))
    app.buttons["Restore"].firstMatch.tap()
    XCTAssert(app.buttons["Add Variant"].firstMatch.waitForExistence(timeout: 10), "Restore")
  }

  func testStrengthStopAndVideo() throws {
    let lora = try send("POST", "plugins/compare/comparisons", """
      {"prompt":"A pier in fog","variants":[
       {"kind":"image","model":"fixture-image","label":"fixture-adapter 0.4","settings":{"count":1,"seed":5,"loras":[{"name":"fixture-adapter","strength":0.4}]}},
       {"kind":"image","model":"fixture-image","label":"fixture-adapter 0.8","settings":{"count":1,"seed":5,"loras":[{"name":"fixture-adapter","strength":0.8}]}}]}
      """)
    XCTAssertNotNil(lora["id"])
    _ = try send("POST", "plugins/compare/comparisons", """
      {"prompt":"A quiet cove","matrix":{"count":2,"scout":true,"prompts":["A quiet cove","A busy cove"],"models":["fixture-image","fixture-pool"],
       "base":{"kind":"image","model":"fixture-image","settings":{"count":1}}}}
      """)
    open("Compare")
    func enter(_ name: String) {
      let found = app.scrollViews["comparisons"].buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", name)).firstMatch
      XCTAssert(found.waitForExistence(timeout: 20), name)
      found.tap()
    }
    enter("cove")
    XCTAssert(app.buttons["Stop Here"].waitForExistence(timeout: 10))
    keep("matrix-scout")
    app.buttons["Stop Here"].firstMatch.tap()
    XCTAssert(app.buttons["Stop Here"].waitForNonExistence(timeout: 10), "Stop Here")
    back()

    enter("pier")
    let sides = app.scrollViews["comparison"].buttons.matching(NSPredicate(format: "label BEGINSWITH 'Select' OR label BEGINSWITH 'Open'"))
    XCTAssert(sides.element(boundBy: 1).waitForExistence(timeout: 20))
    sides.element(boundBy: 1).tap()
    app.buttons["Pick Winner"].firstMatch.tap()
    let save = app.buttons["Save Default Strength…"].firstMatch
    XCTAssert(save.waitForExistence(timeout: 5))
    keep("strength")
    save.tap()
    XCTAssert(app.buttons["Save"].waitForExistence(timeout: 5))
    keep("strength-saving")
    app.buttons["Save"].firstMatch.tap()
    pause()
    let record = try send("GET", "library/items/loras/fixture-adapter")
    XCTAssertEqual((record["data"] as? [String: Any])?["strength"] as? Double, 0.8, "Save Default Strength")
    XCTAssertNotNil(record["reviewed"], "Still offered")
    back()

    app.buttons["Videos"].firstMatch.tap()
    let clip = app.scrollViews["comparisons"].buttons.firstMatch
    XCTAssert(clip.waitForExistence(timeout: 5))
    pause()
    clip.tap()
    let sound = app.buttons.matching(NSPredicate(format: "label IN {'Mute', 'Unmute'}")).firstMatch
    XCTAssert(sound.waitForExistence(timeout: 10))
    let before = sound.label
    sound.tap()
    pause()
    XCTAssertNotEqual(sound.label, before, "Sound")
    sound.tap()
  }

  /// Taps a dialog's own Delete, where iPad's toolbar has one too.
  private func confirm() { app.buttons.matching(identifier: "Delete").allElementsBoundByIndex.last { $0.isHittable }?.tap() }

  func testSessionChanges() throws {
    open("Iterate")
    let field = app.descendants(matching: .any)["change"].firstMatch
    app.buttons["New Session"].firstMatch.tap()
    XCTAssert(field.waitForExistence(timeout: 5))
    field.tap()
    field.typeText("a paper boat on a pond")
    app.buttons["Generate"].firstMatch.tap()
    let steps = app.collectionViews["steps"]
    XCTAssert(steps.buttons["Edit Prompt"].firstMatch.waitForExistence(timeout: 20))

    // A typed change gives way to a prompt to edit, and comes back with Undo.
    field.tap()
    field.typeText("add fog")
    steps.buttons["Edit Prompt"].firstMatch.tap()
    XCTAssert(app.buttons["Undo"].waitForExistence(timeout: 5))
    keep("changes-replaced")
    app.buttons["Undo"].firstMatch.tap()
    XCTAssertEqual(field.value as? String, "add fog")
    steps.buttons["Edit Prompt"].firstMatch.tap()
    field.typeText(" at night")

    app.buttons["References, LoRAs & Settings"].firstMatch.tap()
    let advanced = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Advanced Settings'")).firstMatch
    XCTAssert(advanced.waitForExistence(timeout: 5))
    keep("changes-settings")
    for _ in 0..<4 where !advanced.isHittable { app.swipeUp() }
    advanced.tap()
    let dice = app.buttons["New Seed"].firstMatch
    for _ in 0..<4 where !dice.isHittable { app.swipeUp() }
    dice.tap()
    keep("changes-seed")
    app.buttons["Close"].firstMatch.tap()
    pause()
    keep("changes-editing")
    app.buttons["Generate"].firstMatch.tap()
    let bins = steps.buttons.matching(identifier: "Delete Step")
    XCTAssert(app.staticTexts["a paper boat on a pond at night"].waitForExistence(timeout: 20), "Edit Prompt")
    pause(); pause(); pause()
    keep("changes-edited")

    let count = bins.count
    bins.element(boundBy: count - 1).tap()
    XCTAssert(app.staticTexts["Delete Step"].waitForExistence(timeout: 5))
    keep("changes-delete")
    confirm()
    XCTAssert(app.staticTexts["a paper boat on a pond at night"].waitForNonExistence(timeout: 10), "Delete Step")

    steps.buttons["Vary"].firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: -70)).press(forDuration: 1.2)
    keep("changes-menu")
    let delete = app.collectionViews.buttons["Delete"].firstMatch
    // Let go above the menu, as one let go over a row picks it.
    let low = app.buttons["Dislike"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    for _ in 0..<3 where !delete.isHittable { low.press(forDuration: 0, thenDragTo: low.withOffset(CGVector(dx: 0, dy: -500)), withVelocity: .fast, thenHoldForDuration: 0) }
    delete.tap()
    XCTAssert(app.staticTexts["Delete Item"].waitForExistence(timeout: 5))
    keep("changes-delete-item")
    confirm()
    XCTAssert(app.staticTexts["No Steps"].waitForExistence(timeout: 10), "Delete Item")
    keep("changes-empty")
  }

  func testSessionList() throws {
    open("Iterate")
    let rows = app.buttons.matching(NSPredicate(format: "label MATCHES '.*[0-9] Steps?.*'"))
    XCTAssert(rows.firstMatch.waitForExistence(timeout: 10))
    func sort(_ name: String) -> String {
      app.buttons["Sort & Filter"].firstMatch.tap()
      app.buttons.matching(NSPredicate(format: "label == 'Sort' OR label BEGINSWITH 'Sort,'")).firstMatch.tap()
      app.buttons[name].firstMatch.tap()
      pause()
      return rows.firstMatch.label
    }
    func steps(_ label: String) -> Int { Int(label.components(separatedBy: " Step")[0].split(separator: " ").last ?? "") ?? 0 }
    let most = sort("Most Steps")
    keep("list-most")
    XCTAssertNotEqual(sort("Name A–Z"), sort("Name Z–A"))
    XCTAssertGreaterThan(steps(most), steps(sort("Fewest Steps")))
    _ = sort("Recently Active")

    rows.firstMatch.press(forDuration: 1.2)
    app.buttons["Pin"].firstMatch.tap()
    XCTAssert(app.staticTexts["Pinned"].waitForExistence(timeout: 5))
    app.buttons["Sort & Filter"].firstMatch.tap()
    keep("list-filters")
    app.buttons["Pinned"].firstMatch.tap()
    pause()
    XCTAssertEqual(rows.count, 1, "Pinned")
    app.buttons["Sort & Filter"].firstMatch.tap()
    app.buttons["Clear Filters"].firstMatch.tap()
    pause()
    XCTAssertGreaterThan(rows.count, 1)

    app.buttons["Select"].firstMatch.tap()
    let gone = rows.firstMatch.label
    rows.firstMatch.tap()
    keep("list-selecting")
    app.buttons["Delete"].firstMatch.tap()
    XCTAssert(app.staticTexts["Delete Session"].waitForExistence(timeout: 5))
    confirm()
    XCTAssert(app.buttons[gone].waitForNonExistence(timeout: 20), "Delete")
    keep("list-deleted")
  }

  func testStoryboardEdits() throws {
    let made = try send("POST", "plugins/storyboard/storyboards", #"{"title":"Lamplighter","brief":"A lamplighter walks home."}"#)
    let id = try XCTUnwrap(made["id"] as? Int)
    _ = try send("POST", "plugins/storyboard/storyboards/\(id)/shots",
      #"{"shots":[{"prompt":"A lamp is lit","camera":"","seconds":5},{"prompt":"An empty street","camera":"","seconds":4}]}"#)
    open("Storyboards")
    let row = app.staticTexts["Lamplighter"].firstMatch
    XCTAssert(row.waitForExistence(timeout: 10))
    row.tap()
    app.staticTexts["A lamp is lit"].tap()
    let prompt = app.descendants(matching: .any)["shot-prompt"].firstMatch
    XCTAssert(prompt.waitForExistence(timeout: 5))
    prompt.tap()
    prompt.typeText(" slowly")
    app.buttons["Save"].firstMatch.tap()
    XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'slowly'")).firstMatch.waitForExistence(timeout: 10), "Edit Shot")
    app.staticTexts["An empty street"].swipeLeft()
    app.buttons["Delete"].firstMatch.tap()
    app.buttons.matching(identifier: "Delete").allElementsBoundByIndex.last { $0.isHittable }?.tap()
    XCTAssert(app.staticTexts["An empty street"].waitForNonExistence(timeout: 10), "Delete Shot")
    app.buttons["Edit…"].firstMatch.tap()
    let title = app.textFields["Title"].firstMatch
    XCTAssert(title.waitForExistence(timeout: 5))
    title.tap()
    title.typeText(" Home")
    keep("storyboard-edit")
    app.buttons["Save"].firstMatch.tap()
    XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Home'")).firstMatch.waitForExistence(timeout: 10), "Edit Storyboard")
    keep("storyboard-edited")
    app.buttons["Edit…"].firstMatch.tap()
    let delete = app.buttons["Delete"].firstMatch
    XCTAssert(delete.waitForExistence(timeout: 5))
    if !delete.isHittable { app.swipeUp() }
    delete.tap()
    XCTAssert(app.staticTexts["Delete Storyboard"].waitForExistence(timeout: 5))
    app.buttons.matching(identifier: "Delete").allElementsBoundByIndex.last { $0.isHittable }?.tap()
    XCTAssert(app.buttons["New Storyboard"].waitForExistence(timeout: 10), "Delete Storyboard")
  }

  /// A step that works from a picture, on a composer's draft taken into Compare, and the keys an iPad's keyboard gives.
  func testReferencesAndKeys() throws {
    open("Iterate")
    app.typeKey("n", modifierFlags: [.command, .option])
    let field = app.descendants(matching: .any)["change"].firstMatch
    XCTAssert(field.waitForExistence(timeout: 5), "New Session by key")
    app.buttons["References, LoRAs & Settings"].firstMatch.tap()
    let add = app.buttons["Add Image to Edit"].firstMatch
    XCTAssert(add.waitForExistence(timeout: 5))
    add.tap()
    XCTAssert(app.buttons["Files"].waitForExistence(timeout: 10))
    pause(); pause()
    keep("reference-picker")
    app.buttons.matching(identifier: "reference").firstMatch.tap()
    // A model that takes several keeps the picker open for the rest.
    if app.buttons["Add 1"].waitForExistence(timeout: 2) { app.buttons["Add 1"].firstMatch.tap() }
    XCTAssert(app.buttons["Change Image to Edit"].waitForExistence(timeout: 5))
    let more = app.buttons["Add LoRA…"].firstMatch
    for _ in 0..<3 where !more.isHittable { app.swipeUp() }
    more.tap()
    let lora = app.collectionViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Analogue Film'")).firstMatch
    XCTAssert(lora.waitForExistence(timeout: 10))
    lora.tap()
    keep("lora-picker")
    app.navigationBars["LoRAs"].buttons.firstMatch.tap()
    app.buttons["Close"].firstMatch.tap()
    pause()
    XCTAssertEqual(app.buttons["References, LoRAs & Settings"].firstMatch.value as? String, "1 Reference · 1 LoRA")
    field.tap()
    let words = "a kite over dunes \(Int.random(in: 1000...9999))"
    field.typeText(words)
    keep("reference-ready")
    app.buttons["Generate"].firstMatch.tap()
    let steps = app.collectionViews["steps"]
    XCTAssert(steps.buttons["Edit Prompt"].firstMatch.waitForExistence(timeout: 20))
    keep("reference-made")
    let made = try send("GET", "media?limit=1&kind=image")["items"] as? [[String: Any]]
    let settings = made?.first?["settings"] as? [String: Any]
    XCTAssertEqual((settings?["references"] as? [Any])?.count, 1, "Reference sent")
    XCTAssertEqual((settings?["loras"] as? [[String: Any]])?.first?["name"] as? String, "fixture-adapter", "LoRA sent")

    open("Compare")
    let first = app.scrollViews["comparisons"].buttons.firstMatch
    XCTAssert(first.waitForExistence(timeout: 10))
    app.typeKey("n", modifierFlags: [.command, .option])
    XCTAssert(app.buttons["vary"].firstMatch.waitForExistence(timeout: 5), "New Comparison by key")
    app.buttons["Cancel"].firstMatch.tap()
    pause()
    first.tap()
    XCTAssert(app.buttons["Pick Winner"].waitForExistence(timeout: 10))
    app.typeKey("1", modifierFlags: [])
    XCTAssert(app.buttons["Clear Winner"].waitForExistence(timeout: 5), "Pick by key")
    app.typeKey("0", modifierFlags: [])
    XCTAssert(app.buttons["Pick Winner"].waitForExistence(timeout: 5), "Clear by key")
    app.buttons["Split"].firstMatch.tap()
    let split = app.descendants(matching: .any)["split"].firstMatch
    XCTAssert(split.waitForExistence(timeout: 5))
    let before = split.value as? String
    app.typeKey(.leftArrow, modifierFlags: .shift)
    pause()
    XCTAssertNotEqual(split.value as? String, before, "Divider by key")
    app.buttons["Grid"].firstMatch.tap()
  }

  /// Each screen at the largest text, and what the system's own audit says of it at the usual size.
  func testAccessibility() throws {
    for large in [false, true] {
      let name = large ? "large" : "usual"
      open("Iterate", large: large)
      let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Blue Boathouse'")).firstMatch
      XCTAssert(row.waitForExistence(timeout: 10))
      try audit("sessions-\(name)", large)
      row.tap()
      XCTAssert(app.collectionViews["steps"].buttons.firstMatch.waitForExistence(timeout: 10))
      try audit("session-\(name)", large)
      app.buttons["References, LoRAs & Settings"].firstMatch.tap()
      XCTAssert(app.buttons["Close"].waitForExistence(timeout: 5))
      try audit("settings-\(name)", large)

      open("Compare", large: large)
      let first = app.scrollViews["comparisons"].buttons.firstMatch
      XCTAssert(first.waitForExistence(timeout: 10))
      try audit("comparisons-\(name)", large)
      first.tap()
      XCTAssert(app.buttons["Add Variant"].waitForExistence(timeout: 10))
      try audit("comparison-\(name)", large)

      open("Storyboards", large: large)
      let storyboard = app.staticTexts["Harbour Morning"].firstMatch
      XCTAssert(storyboard.waitForExistence(timeout: 10))
      keep("audit-storyboards-\(name)")
      storyboard.tap()
      pause(); pause()
      keep("audit-storyboard-opened")
      XCTAssert(app.staticTexts["Shots"].waitForExistence(timeout: 10))
      try audit("storyboard-\(name)", large)
    }
  }

  private func audit(_ name: String, _ large: Bool) throws {
    pause()
    keep("audit-\(name)")
    guard !large else { return }
    try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .trait, .elementDetection]) { issue in
      print("AUDIT \(name): \(issue.compactDescription) \(issue.detailedDescription) — \(issue.element?.debugDescription.split(separator: "\n").first(where: { $0.contains("label") }) ?? "")")
      return true
    }
  }

  // MARK: Helpers

  private func send(_ method: String, _ path: String, _ body: String? = nil) throws -> [String: Any] {
    let server = ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"
    var request = URLRequest(url: try XCTUnwrap(URL(string: "\(server)/api/\(path)")))
    request.httpMethod = method
    request.httpBody = body.map { Data($0.utf8) }
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let done = expectation(description: path)
    nonisolated(unsafe) var (data, status) = (Data(), 0)
    URLSession.shared.dataTask(with: request) { got, answer, _ in
      (data, status) = (got ?? Data(), (answer as? HTTPURLResponse)?.statusCode ?? 0)
      done.fulfill()
    }
    .resume()
    wait(for: [done], timeout: 10)
    guard (200..<300).contains(status) else { throw Refused(words: "\(method) \(path) answered \(status): \(String(decoding: data, as: UTF8.self))") }
    return try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) as? [String: Any] ?? [:]
  }

  private var compare: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Compare'")).firstMatch }

  /// Ticks rows until there are enough runs, as those ticked last time still are.
  private func choose(_ rows: [String], runs: Int = 2) {
    for row in rows where !(2...16).contains(where: { $0 >= runs && app.buttons["Compare · \($0)"].exists }) {
      let check = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
      if !check.exists || !check.isHittable { app.swipeUp() }
      if check.exists { check.tap() }
    }
  }

  private func back() {
    let button = app.buttons["BackButton"].firstMatch
    button.exists ? button.tap() : app.navigationBars.buttons.firstMatch.tap()
  }

  /// Taps an action a wide toolbar shows and a narrow one keeps in a menu.
  private func choose(_ action: String, in menu: String) {
    if !app.buttons[action].firstMatch.exists { app.buttons[menu].firstMatch.tap() }
    app.buttons[action].firstMatch.tap()
  }

  private func open(_ place: String, large: Bool = false) {
    app.launchArguments = (large ? ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"] : []) + ["-connect", ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"]
    app.launch()
    XCTAssert(app.scrollViews["gallery-views"].buttons["Iterate"].waitForExistence(timeout: 40))
    pause()
    let views = app.scrollViews["gallery-views"]
    let button = views.buttons[place]
    XCTAssert(button.waitForExistence(timeout: 5))
    pause()
    for _ in 0..<16 where button.frame.maxX > views.frame.maxX - 90 {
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
