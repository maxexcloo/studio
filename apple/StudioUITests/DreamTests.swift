import XCTest

/// Uses Dream and Taste against the Studio `Scripts/fixture.sh` runs, dealt by `Scripts/fixture-dream.sh`.
@MainActor
final class DreamTests: XCTestCase {
  private let app = XCUIApplication()
  /// The Studio signed in to.
  private var studio = ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"

  override func setUp() async throws {
    continueAfterFailure = false
    #if os(iOS)
      XCUIDevice.shared.orientation = .portrait
    #endif
  }

  /// Each verdict deals the next card, and Undo brings each back in turn.
  func testJudging() {
    open()
    let first = title
    keep("deck")

    deck.swipeRight(velocity: .fast)
    let second = dealt(after: first)
    deck.swipeLeft(velocity: .fast)
    let third = dealt(after: second)
    app.buttons["Like"].firstMatch.tap()
    let fourth = dealt(after: third)
    XCTAssertNotEqual(first, fourth)

    let undo = app.buttons["Undo"].firstMatch
    for card in [third, second, first] {
      undo.tap()
      XCTAssert(shows(card), "Undo brings back \(card), not \(title)")
    }
    XCTAssertFalse(undo.isEnabled)

    // Short of its mark, a drag lets the card go back.
    let from = deck.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 60, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
    pause()
    XCTAssertEqual(title, first)
  }

  func testLandscape() {
    XCUIDevice.shared.orientation = .landscapeLeft
    open()
    keep("landscape")
    app.buttons["Details"].firstMatch.tap(); pause(); keep("landscape-details")
    XCUIDevice.shared.orientation = .portrait
    pause()
  }

  func testDeckScreens() {
    open()
    deck.tap()
    pause()
    keep("full-screen")
    deck.tap()
    pause()
    app.buttons["Details"].firstMatch.tap()
    pause()
    keep("card-details")
    app.swipeUp()
    pause()
    keep("card-details-more")
    dismiss()
    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    keep("filters")
    app.buttons["Done"].firstMatch.tap()
    pause()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Videos'")).firstMatch.tap()
    pause(3)
    keep("video")
    pill("Status")
    keep("status")
    app.buttons["Done"].firstMatch.tap()
    pause()
    pill("Morning Picks")
    keep("morning")
    app.buttons["Done"].firstMatch.tap()
    pause()
    showImages()
  }

  func testDreamPages() {
    open()
    page("Discards")
    page("Projects") {
      self.app.buttons["Coastal Light"].firstMatch.tap()
      self.pause()
      self.keep("project")
      for index in 1...3 {
        self.app.swipeUp()
        self.pause()
        self.keep("project-\(index)")
      }
      self.app.buttons["Edit"].firstMatch.tap()
      self.pause()
      self.keep("project-form")
      self.app.swipeUp()
      self.pause()
      self.keep("project-form-limits")
      self.app.buttons["Cancel"].firstMatch.tap()
      self.pause()
      self.back()
    }
    page("Suggestions") {
      self.app.swipeUp()
      self.pause()
      self.keep("suggestions-more")
    }
  }

  func testTastePages() {
    open()
    page("Taste") {
      for index in 1...3 {
        self.app.swipeUp()
        self.pause()
        self.keep("taste-\(index)")
      }
    }
    app.buttons["Dream Settings"].firstMatch.tap()
    pause()
    keep("settings")
    do {
      self.app.swipeUp()
      self.pause()
      self.keep("settings-more")
      back()
    }
  }

  /// The verdicts swiping sideways doesn't cover, and what a card shows of its other versions.
  func testVersionsAndReasons() {
    open()
    let first = title
    deck.swipeDown(velocity: .fast)
    let second = dealt(after: first)
    app.buttons["Undo"].firstMatch.tap()
    XCTAssert(shows(first), "Undo brings back a liked card, not \(second)")

    named("Dislike").press(forDuration: 1)
    keep("dislike-reasons")
    app.buttons["Too Similar"].firstMatch.tap()
    _ = dealt(after: first)
    app.buttons["Undo"].firstMatch.tap()
    XCTAssert(shows(first))

    // Newest first, an edit comes before a comparison, after the card Undo brought back.
    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    app.buttons["Newest First"].firstMatch.tap()
    app.buttons["Done"].firstMatch.tap()
    pause(2)
    let current = app.buttons["Current"].firstMatch
    if !current.exists { app.buttons["Accept"].firstMatch.tap(); pause(2) }
    XCTAssert(current.waitForExistence(timeout: 5))
    current.tap()
    XCTAssert(app.buttons["Original"].firstMatch.waitForExistence(timeout: 2))
    pause()
    keep("original")
    XCTAssertFalse(app.buttons["Accept"].firstMatch.isEnabled)
    app.buttons["Original"].firstMatch.tap()
    let edit = title
    app.buttons["Accept"].firstMatch.tap()
    _ = dealt(after: edit)
    let sides = named("Sides")
    // A series may come first, each of its results judged in turn.
    for _ in 0..<4 where !sides.exists { app.buttons["Accept"].firstMatch.tap(); pause(2) }
    XCTAssert(sides.waitForExistence(timeout: 5))
    let one = title
    sides.tap()
    pause()
    keep("comparison")
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Guidance 7'")).firstMatch.tap()
    pause()
    XCTAssertNotEqual(title, one)
    // Each side takes its own verdict, and Undo brings back the last of them.
    app.buttons["Accept"].firstMatch.tap()
    pause()
    XCTAssertEqual(title, one)
    named("Dislike").tap()
    pause()
    XCTAssertNotEqual(title, one)
    app.buttons["Undo"].firstMatch.tap()
    pause()
    XCTAssertEqual(title, one)
    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    app.buttons["Mixed"].firstMatch.tap()
    app.buttons["Done"].firstMatch.tap()
    pause()
  }

  /// A discard is accepted from the viewer and from a selection.
  func testAcceptingDiscards() {
    open()
    pill("Discards")
    pause()
    let tiles = app.scrollViews.firstMatch.images
    let count = tiles.count
    let grid = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.3))
    grid.tap()
    let accept = app.buttons["Accept"].firstMatch
    XCTAssert(accept.waitForExistence(timeout: 5))
    pause(3)
    keep("discard-viewer")
    accept.tap()
    XCTAssert(accept.waitForNonExistence(timeout: 3))
    back()
    pause(2)
    app.buttons["Select"].firstMatch.tap()
    grid.tap()
    pause()
    keep("discards-selected")
    app.buttons["Accept"].firstMatch.tap()
    pause(2)
    keep("discards-accepted")
    XCTAssert(count == 0 || tiles.count < count)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    back()
  }

  /// Deletes the fixture's discarded pictures for good, so run it last.
  func testDeletingDiscards() throws {
    guard ProcessInfo.processInfo.environment["DELETING"] != nil else { throw XCTSkip("It uses the fixture up") }
    open()
    pill("Discards")
    app.buttons["Delete All…"].firstMatch.tap()
    pause()
    keep("delete-discards")
    let unseen = app.switches.firstMatch
    if unseen.exists { unseen.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap() }
    app.buttons["Delete"].firstMatch.tap()
    pause(2)
    keep("discards-deleted")
    XCTAssertFalse(app.buttons["Select"].firstMatch.isEnabled)
    XCTAssertFalse(app.alerts.firstMatch.exists)
  }

  /// Picks judged from the morning's sheet leave it, and Undo brings them back.
  func testMorningPicks() {
    open()
    pill("Morning Picks")
    let less = app.buttons.matching(identifier: "Less of This")
    XCTAssert(less.firstMatch.waitForExistence(timeout: 5))
    let shown = app.staticTexts["Morning Picks"].firstMatch
    XCTAssert(shown.exists)
    let undo = app.buttons["Undo"].firstMatch
    XCTAssertFalse(undo.isEnabled)
    less.firstMatch.tap()
    pause()
    app.buttons["More of This"].firstMatch.tap()
    pause(2)
    XCTAssert(undo.isEnabled)
    keep("morning-judged")
    undo.tap()
    pause()
    undo.tap()
    pause()
    XCTAssertFalse(undo.isEnabled)
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show ' AND label ENDSWITH ' in Dream'")).firstMatch.tap()
    XCTAssert(less.firstMatch.waitForNonExistence(timeout: 5))
    XCTAssertFalse(app.alerts.firstMatch.exists)
  }

  /// A note keeps with its card, and taking a card to Create accepts it.
  func testNotesAndMaking() {
    open()
    app.buttons["Details"].firstMatch.tap()
    pause()
    let note = field("Card Notes")
    for _ in 0..<3 where !(note.exists && note.isHittable) { app.swipeUp(); pause() }
    note.tap()
    note.typeText("Softer light")
    pause()
    pause()
    keep("note")
    // On iPad the details stand beside the deck, and the same button closes them.
    if UIDevice.current.userInterfaceIdiom == .pad { app.buttons["Details"].firstMatch.tap() } else { dismiss() }
    pause()
    app.buttons["Details"].firstMatch.tap()
    pause()
    for _ in 0..<3 where !(note.exists && note.isHittable) { app.swipeUp(); pause() }
    XCTAssertEqual(note.value as? String, "Softer light")
    if UIDevice.current.userInterfaceIdiom == .pad { app.buttons["Details"].firstMatch.tap() } else { dismiss() }
    XCTAssertFalse(app.alerts.firstMatch.exists)
    let first = title
    app.buttons["Make"].firstMatch.tap()
    app.buttons["Animate"].firstMatch.tap()
    pause(2)
    keep("animate")
    XCTAssert(app.navigationBars.buttons.firstMatch.exists)
    dismiss()
    _ = dealt(after: first)
  }

  /// Items chosen in the gallery start a project of their own.
  func testStartingAProjectFromTheGallery() {
    open()
    app.buttons["Gallery"].firstMatch.tap()
    pause(2)
    app.buttons["Select"].firstMatch.tap()
    pause()
    // Within a tile on either device: three columns, or four.
    for x in [0.2, 0.7] { app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.4)).tap() }
    let add = app.buttons["Add to Project"].firstMatch
    XCTAssert(add.waitForExistence(timeout: 5))
    for _ in 0..<3 where add.frame.maxX > app.frame.maxX { slide(at: add.frame.midY) }
    keep("selection-project")
    add.tap()
    app.buttons["New Project…"].firstMatch.tap()
    let name = app.alerts.textFields.firstMatch
    XCTAssert(name.waitForExistence(timeout: 5))
    pause()
    keep("project-naming")
    app.alerts.buttons["Create"].tap()
    XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Added to '")).firstMatch.waitForExistence(timeout: 5))
  }

  /// Declining can say why.
  func testDecliningWithAReason() {
    open()
    pill("Suggestions")
    let light = app.staticTexts["Softer Light for Coastal Light"].firstMatch
    XCTAssert(light.waitForExistence(timeout: 5))
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Decline With Reason'")).firstMatch.tap()
    let reason = app.alerts.textFields.firstMatch
    XCTAssert(reason.waitForExistence(timeout: 5))
    reason.typeText("Too close to the last one")
    keep("decline-reason")
    app.alerts.buttons["Decline"].tap()
    XCTAssert(light.waitForNonExistence(timeout: 5))
    app.buttons["Undo"].firstMatch.tap()
    XCTAssert(light.waitForExistence(timeout: 5))
  }

  func testDecidingSuggestions() {
    open()
    pill("Suggestions")
    let night = app.staticTexts["Night Trains"].firstMatch
    XCTAssert(night.waitForExistence(timeout: 5))
    app.swipeUp()
    pause()
    let card = app.buttons.matching(identifier: "Decline").allElementsBoundByIndex.first { $0.frame.minY > night.frame.minY }
    card?.tap()
    XCTAssert(night.waitForNonExistence(timeout: 5))
    app.buttons["Undo"].firstMatch.tap()
    XCTAssert(night.waitForExistence(timeout: 5))

    app.swipeUp()
    app.swipeUp()
    pause()
    let tidy = app.staticTexts["Never Use Lens Flare"].firstMatch
    XCTAssert(tidy.exists)
    let accept = { self.app.buttons.matching(identifier: "Accept").allElementsBoundByIndex.first { $0.frame.minY > tidy.frame.minY } }
    for _ in 0..<3 where accept()?.isHittable != true { app.swipeUp(); pause() }
    accept()?.tap()
    XCTAssert(tidy.waitForNonExistence(timeout: 5))
    keep("tidied")
    app.buttons["Undo"].firstMatch.tap()
    pause(2)
    app.swipeUp()
    XCTAssert(tidy.waitForExistence(timeout: 5))
    back()
  }

  func testEditingTaste() {
    open()
    pill("Taste")
    app.buttons["Add to Likes"].firstMatch.tap()
    pause()
    app.buttons["Add Word…"].firstMatch.tap()
    pause()
    app.typeText("fog banks")
    app.buttons.matching(identifier: "Add").allElementsBoundByIndex.last?.tap()
    pause()
    keep("taste-adding")
    app.buttons["Done"].firstMatch.tap()
    let tag = app.buttons.matching(NSPredicate(format: "label CONTAINS 'fog banks'")).firstMatch
    XCTAssert(tag.waitForExistence(timeout: 5))
    tag.tap()
    XCTAssert(tag.waitForNonExistence(timeout: 5))

    app.swipeUp()
    pause()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Prompt Rules'")).firstMatch.tap()
    pause()
    app.buttons["Add Word…"].firstMatch.tap()
    pause()
    app.typeText("natural skin")
    app.buttons.matching(identifier: "Add").allElementsBoundByIndex.last?.tap()
    let rule = app.buttons.matching(NSPredicate(format: "label CONTAINS 'natural skin'")).firstMatch
    XCTAssert(rule.waitForExistence(timeout: 5))
    keep("rules")
    rule.tap()
    XCTAssert(rule.waitForNonExistence(timeout: 5))
    XCTAssertFalse(app.alerts.firstMatch.exists)
  }

  /// A cast entry becomes a character, written and pictured by the fake Radiance.
  func testBuildingACharacter() {
    open()
    pill("Taste")
    let build = app.buttons["Build Character"].firstMatch
    for _ in 0..<4 where !(build.exists && build.isHittable) { app.swipeUp() }
    keep("taste-cast")
    build.tap()
    XCTAssert(app.navigationBars["New Character"].waitForExistence(timeout: 5))
    pause(3)
    keep("build-character")
    app.buttons["Cancel"].firstMatch.tap()
    XCTAssert(app.navigationBars["New Character"].waitForNonExistence(timeout: 5))
  }

  func testEditingAProject() {
    open()
    pill("Projects")
    app.buttons["High Country"].firstMatch.tap()
    pause()
    app.buttons["Edit"].firstMatch.tap()
    pause()
    let name = field("Styles")
    name.tap()
    name.typeText("blue hour")
    app.navigationBars["Edit Project"].buttons.element(boundBy: 1).tap()
    XCTAssert(app.navigationBars["Edit Project"].waitForNonExistence(timeout: 5))
    app.swipeUp()
    pause()
    keep("project-edited")
    XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'blue hour'")).firstMatch.exists)
  }

  /// A filter narrows the deck, and what another device changes shows here.
  func testFiltersAndOtherDevices() async throws {
    open()
    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Format'")).firstMatch.tap()
    pause()
    app.buttons["Series"].firstMatch.tap()
    pause()
    keep("filters-chosen")
    app.buttons["Done"].firstMatch.tap()
    pause()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 5))
    keep("filtered")
    // A series has its variations already.
    let variations = app.buttons.matching(NSPredicate(format: "label ENDSWITH 'Variations'")).firstMatch
    app.buttons["Make"].firstMatch.tap()
    pause()
    XCTAssertFalse(variations.exists)
    deck.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
    pause()
    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Format'")).firstMatch.tap()
    pause()
    app.buttons["Single"].firstMatch.tap()
    pause()
    app.buttons["Done"].firstMatch.tap()
    pause()

    let paused = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Status, Paused'")).firstMatch
    let was = paused.exists
    try await ask(was ? "resume" : "pause")
    XCTAssert(was ? paused.waitForNonExistence(timeout: 5) : paused.waitForExistence(timeout: 5))
    try await ask(was ? "pause" : "resume")

    app.buttons["Make"].firstMatch.tap()
    pause()
    variations.tap()
    pause(2)
    XCTAssertFalse(app.alerts.firstMatch.exists)
    keep("variations")
    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    app.buttons["Reset"].firstMatch.tap()
    app.buttons["Done"].firstMatch.tap()
    pause()
  }

  private func ask(_ what: String) async throws {
    var request = URLRequest(url: URL(string: "\(studio)/api/plugins/dream/\(what)")!)
    request.httpMethod = "POST"
    let (_, response) = try await URLSession.shared.data(for: request)
    XCTAssert((200..<300).contains((response as! HTTPURLResponse).statusCode))
  }

  /// Needs a Studio that refuses verdicts, named by REFUSING, and the app signed out: the card comes back, saying why.
  func testRefusedVerdict() throws {
    guard let refusing = ProcessInfo.processInfo.environment["REFUSING"] else { throw XCTSkip("No Studio refuses verdicts") }
    studio = refusing
    open()
    let first = title
    app.buttons["Accept"].firstMatch.tap()
    XCTAssert(app.alerts.firstMatch.waitForExistence(timeout: 10))
    keep("refused")
    app.alerts.buttons.firstMatch.tap()
    XCTAssert(shows(first))
  }

  /// Needs a Studio with Dream off, named by WITHOUT_DREAM, and the app signed out.
  func testWithoutDream() throws { try without("WITHOUT_DREAM") }

  /// Needs a Studio with Taste off, named by WITHOUT_TASTE, and the app signed out. Dream can't run without it.
  func testWithoutTaste() throws { try without("WITHOUT_TASTE") }

  private func without(_ name: String) throws {
    guard let studio = ProcessInfo.processInfo.environment[name] else { throw XCTSkip("Every plugin is on") }
    app.launchArguments = ["-connect", studio]
    app.launch()
    XCTAssert(app.buttons["Library"].firstMatch.waitForExistence(timeout: 20))
    XCTAssertFalse(app.buttons["Dream"].firstMatch.exists)
    pause(2)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.35)).press(forDuration: 1.2)
    pause()
    keep(name.lowercased().replacing("_", with: "-"))
    XCTAssertFalse(app.buttons["Add to Project…"].firstMatch.exists)
  }

  /// Keys judge, and what the buttons ask of Studio is taken.
  func testActing() {
    open()
    #if os(iOS)
      let first = title
      for (key, back) in [("a", "z"), ("f", "z"), ("d", "z")] {
        app.typeKey(key, modifierFlags: [])
        _ = dealt(after: first)
        app.typeKey(back, modifierFlags: [])
        XCTAssert(shows(first), "\(back) undoes \(key)")
      }
    #endif
    let steer = app.buttons["Steer Toward This"].firstMatch
    app.buttons["Make"].firstMatch.tap()
    pause()
    steer.tap()
    XCTAssert(app.buttons["Dream Will Make More Like This"].firstMatch.waitForExistence(timeout: 5))
    keep("steered")

    pill("Suggestions")
    let accepts = app.buttons.matching(identifier: "Accept")
    XCTAssert(accepts.firstMatch.waitForExistence(timeout: 5))
    accepts.firstMatch.tap()
    pause(2)
    XCTAssertFalse(app.staticTexts["Softer Light for Coastal Light"].exists)
    keep("suggestion-accepted")
    back()

    pill("Projects")
    app.buttons["New Project"].firstMatch.tap()
    pause()
    let name = "Quiet Streets \(Int(Date.now.timeIntervalSince1970) % 10000)"
    for (field, text) in [("Name", name), ("Brief", "Empty streets after rain.")] {
      let box = self.field(field)
      box.tap()
      box.typeText(text)
    }
    keep("new-project")
    app.navigationBars["New Project"].buttons.element(boundBy: 1).tap()
    pause(2)
    XCTAssert(app.buttons[name].firstMatch.waitForExistence(timeout: 5) || app.staticTexts[name].exists)
    keep("project-made")
    back()

    app.buttons["Dream Settings"].firstMatch.tap()
    pause()
    let draft = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Draft Videos First'")).firstMatch
    let was = draft.value as? String
    draft.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
    pause(2)
    XCTAssertNotEqual(draft.value as? String, was)
    XCTAssertFalse(app.alerts.firstMatch.exists)
  }

  /// A gallery item becomes a project's source from its menu.
  func testAddingToAProject() {
    open()
    app.buttons["Gallery"].firstMatch.tap()
    pause(2)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.45)).press(forDuration: 1.2)
    let add = app.buttons["Add to Project…"].firstMatch
    XCTAssert(add.waitForExistence(timeout: 5))
    keep("item-menu")
    add.tap()
    let project = app.buttons["High Country"].firstMatch
    XCTAssert(project.waitForExistence(timeout: 10))
    pause()
    keep("add-to-project")
    project.tap()
    XCTAssert(app.descendants(matching: .any)["Added to High Country"].firstMatch.waitForExistence(timeout: 5))
  }

  /// How smoothly cards follow a finger and fly.
  func testSwiping() {
    open()
    let options = XCTMeasureOptions()
    options.iterationCount = 4
    measure(metrics: [XCTHitchMetric(application: app)], options: options) {
      for _ in 0..<3 {
        deck.swipeRight(velocity: .fast)
        deck.swipeLeft(velocity: .default)
      }
    }
  }

  // MARK: Getting about

  private var deck: XCUIElement { app.descendants(matching: .any)["deck"].firstMatch }

  private var title: String { app.buttons["Details"].firstMatch.value as? String ?? "" }

  /// A control by what its name ends with, whatever kind of button it is.
  private func named(_ name: String) -> XCUIElement {
    let types = [XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.popUpButton.rawValue, XCUIElement.ElementType.menuButton.rawValue]
    return app.descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH %@ AND elementType IN %@", name, types)).firstMatch
  }

  private func field(_ name: String) -> XCUIElement {
    let types = [XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.textView.rawValue]
    return app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", name, types)).firstMatch
  }

  private func dealt(after last: String) -> String {
    let next = NSPredicate { _, _ in MainActor.assumeIsolated { !self.title.isEmpty && self.title != last } }
    wait(for: [XCTNSPredicateExpectation(predicate: next, object: nil)], timeout: 5)
    return title
  }

  private func shows(_ card: String) -> Bool {
    let shown = NSPredicate { _, _ in MainActor.assumeIsolated { self.title == card } }
    return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: shown, object: nil)], timeout: 5) == .completed
  }

  /// Opens Dream, signing in the first time.
  private func open() {
    app.launchArguments += ["-connect", studio]
    app.launch()
    let server = app.textFields["server"]
    // A tab, or a row of the sidebar.
    let dream = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Dream' AND elementType IN %@", [XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.cell.rawValue, XCUIElement.ElementType.staticText.rawValue])).firstMatch
    let first = NSPredicate { _, _ in MainActor.assumeIsolated { server.exists || dream.exists } }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 20)
    if server.exists {
      server.tap()
      server.typeText(studio + "\n")
    }
    XCTAssert(dream.waitForExistence(timeout: 20))
    pause()
    dream.tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 10))
    showImages()
  }

  private func showImages() {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Images'")).firstMatch.tap()
    pause()
  }

  /// Opens Status, or one of the places it leads to.
  private func pill(_ name: String) {
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Status'")).firstMatch.tap()
    pause()
    guard name != "Status" else { return }
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    for _ in 0..<3 where !(row.exists && row.isHittable) { app.swipeUp(); pause() }
    row.tap()
    pause()
  }

  /// Scrolls the row of buttons at a height along.
  private func slide(at y: Double) {
    let from = app.windows.firstMatch.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.9, dy: y))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -app.frame.width * 0.8, dy: 0)))
    pause()
  }

  private func page(_ name: String, _ look: () -> Void = {}) {
    pill(name)
    pause()
    keep(name.lowercased())
    look()
    back()
  }

  private func back() {
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    pause()
  }

  private func dismiss() {
    app.swipeDown(velocity: .fast)
    app.swipeDown(velocity: .fast)
    pause()
  }

  private func pause(_ seconds: Double = 1) { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: seconds) }

  private func keep(_ name: String) {
    let shot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: shot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
      try? shot.pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }
  }
}
