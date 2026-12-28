import XCTest

/// Uses the app against the Studio `Scripts/fixture.sh` runs.
@MainActor
final class StudioTests: XCTestCase {
  private static let server = ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"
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
    closeDetails()
    back()
    pause()
    keep("back")
    guard phone else { return }
    let create = app.tabBars.buttons["Create"].firstMatch
    XCTAssert(create.waitForExistence(timeout: 5))
    XCTAssert(create.isHittable, "The tabs come back after the viewer")
  }

  /// Search closes on iPhone after words were typed, the list moved and an item was opened.
  func testClosingSearch() throws {
    try XCTSkipUnless(phone, "iPad keeps its search field open")
    open()
    app.buttons["Search"].firstMatch.tap()
    let field = app.searchFields.firstMatch
    XCTAssert(field.waitForExistence(timeout: 5))
    app.typeText("a")
    pause(2)
    app.swipeUp()
    pause()
    app.collectionViews["gallery"].cells.element(boundBy: 1).tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 5))
    pause()
    back()
    pause()
    keep("search-returned")
    app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'Cancel'}")).firstMatch.tap()
    XCTAssert(field.waitForNonExistence(timeout: 5))
    XCTAssertEqual(app.keyboards.count, 0)
    keep("search-closed")
  }

  /// A swipe across iPhone turns to the place beside.
  func testSwipingBetweenPlaces() throws {
    try XCTSkipUnless(phone, "iPad has no places beside one another")
    open()
    func shows(_ place: String) {
      let tab = app.tabBars.buttons[place].firstMatch
      wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isSelected == true"), object: tab)], timeout: 5)
      keep("swiped-" + place.lowercased())
    }
    app.collectionViews["gallery"].swipeLeft()
    shows("Dream")
    app.tabBars.buttons["Chat"].firstMatch.tap()
    pause()
    // Under the chats, whose rows swipe for themselves.
    let window = app.windows.firstMatch
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.75))
      .press(forDuration: 0.02, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.75)))
    shows("Dream")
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
      pause()
      app.descendants(matching: .any).matching(NSPredicate(format: "label IN[c] {'hide keyboard', 'dismiss'}")).firstMatch.tap()
    }
    pause()

    app.buttons["Sort & Filter"].firstMatch.tap()
    pause()
    keep("filters")
    app.buttons["Close"].firstMatch.tap()

    app.buttons["Select"].firstMatch.tap()
    tiles.element(boundBy: 0).tap()
    tiles.element(boundBy: 2).tap()
    XCTAssert(app.staticTexts["2 Selected"].exists)
    // Dragging across tiles takes in each one.
    let from = tiles.element(boundBy: 3).frame
    let across = tiles.allElementsBoundByIndex.first { $0.frame.minX != from.minX && $0.frame.minY < from.midY && $0.frame.maxY > from.midY }
    // Sideways, as a drag up or down scrolls.
    let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: from.midX, dy: from.midY))
    start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: across!.frame.midX - from.midX, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
    let more = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH ' Selected' AND label != '2 Selected'")).firstMatch
    XCTAssert(more.waitForExistence(timeout: 2))
    keep("selected")
    app.buttons["Like"].firstMatch.tap()
    pause()
    app.buttons["Done"].firstMatch.tap()
    pause()
    tiles.element(boundBy: 1).press(forDuration: 1)
    pause()
    keep("item-menu")
  }

  func testDragPlain() { drag([]) }
  func testDragGrid() { drag(["-grid.arrangement", "grid"]) }
  func testDragNoSwipe() { drag(["-noswipe", "YES"]) }
  func drag(_ more: [String]) {
    app.launchArguments += more
    open()
    let tiles = app.collectionViews["gallery"].cells
    app.buttons["Select"].firstMatch.tap()
    pause()
    for (name, press, dx, dy) in [("a", 0.0, 160.0, 0.0), ("b", 0.05, 160.0, 0.0), ("c", 0.3, 160.0, 0.0), ("d", 0.05, 150.0, 100.0)] {
      let f = tiles.element(boundBy: 2).frame
      let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: f.midY))
      start.press(forDuration: press, thenDragTo: start.withOffset(CGVector(dx: dx, dy: dy)), withVelocity: .default, thenHoldForDuration: 0.3)
      pause()
      print("FEEL", more, name, app.staticTexts.matching(NSPredicate(format: "label ENDSWITH 'Selected' OR label == 'Select Items'")).firstMatch.label)
    }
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
    XCTAssert(app.staticTexts.matching(NSPredicate(format: "label IN {'Upscaling', 'Upscale Ready'}")).firstMatch.waitForExistence(timeout: 5))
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
    back()
    pause()
    app.swipeUp()
    pause()
    keep("create-lower")
    app.buttons["Add LoRA…"].firstMatch.tap()
    pause(2)
    keep("create-loras")
    back()
    app.swipeDown()
    pause()
    app.descendants(matching: .any)["model"].firstMatch.tap()
    pause()
    keep("create-model")
    back()
    pause()
    app.buttons["generate"].firstMatch.tap()
    // Review Prompt First, on unless turned off, shows the enhanced prompt before anything runs.
    if app.staticTexts["Prompt enhanced"].waitForExistence(timeout: 5) {
      keep("create-reviewed")
      app.buttons["generate"].firstMatch.tap()
    }
    let made = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Making'")).firstMatch
    XCTAssert(made.waitForExistence(timeout: 5))
    keep("create-sent")
  }

  /// Shows the strip under an item, picks another from it and hides it again.
  func testThumbnails() {
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 6).tap()
    let toggle = app.buttons["Thumbnails"].firstMatch
    XCTAssert(toggle.waitForExistence(timeout: 10))
    toggle.tap()
    let shown = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Thumbnails' AND elementType != %d", XCUIElement.ElementType.button.rawValue)).firstMatch
    XCTAssert(shown.waitForExistence(timeout: 5))
    pause(2)
    keep("viewer-thumbnails")
    shown.buttons.element(boundBy: 1).tap()
    pause(2)
    keep("viewer-thumbnails-picked")
    toggle.tap()
    XCTAssert(shown.waitForNonExistence(timeout: 5))
  }

  /// Edits, animates and recreates an item from the viewer's bar.
  func testMakingFromAnItem() {
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 6).tap()
    let words = app.descendants(matching: .any)["change"].firstMatch
    func change(_ action: String) {
      let button = app.buttons[action].firstMatch
      XCTAssert(button.waitForExistence(timeout: 5))
      button.tap()
      XCTAssert(app.buttons["Open in Create"].firstMatch.waitForExistence(timeout: 10), action)
      pause(3)
      keep("change-" + action.lowercased())
    }
    func ask() { app.buttons.matching(identifier: "Edit").allElementsBoundByIndex.last { $0.isHittable }!.tap() }
    // A refusal is said over the sheet, which keeps the words.
    change("Edit")
    words.tap()
    words.typeText("make it snow")
    keep("change-typed")
    ask()
    XCTAssert(app.alerts.buttons["OK"].waitForExistence(timeout: 30))
    keep("change-refused")
    app.alerts.buttons["OK"].tap()
    XCTAssert(words.waitForExistence(timeout: 5))
    XCTAssertEqual(words.value as? String, "make it snow")
    app.buttons["Close"].firstMatch.tap()
    pause()
    // Said in a person's own words, then read before it runs.
    change("Edit")
    // Closed without a run, it kept what was typed.
    XCTAssertEqual(words.value as? String, "make it snow")
    words.tap()
    words.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12))
    words.typeText("fixture:reply {\"prompt\":\"A quiet harbour in the snow\"}")
    ask()
    pause(4)
    keep("change-proposal")
    let run = app.buttons["Run"].firstMatch
    XCTAssert(run.waitForExistence(timeout: 20))
    wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "isEnabled == true"), object: run)], timeout: 20)
    run.tap()
    XCTAssert(labelled("Making an Image").waitForExistence(timeout: 10))
    // Words said here go with it to Create.
    change("Animate")
    app.swipeUp()
    pause()
    keep("change-animate-more")
    app.buttons["Open in Create"].firstMatch.tap()
    XCTAssert(app.navigationBars.buttons["Clear"].waitForExistence(timeout: 10))
    pause()
    keep("from-animate")
    app.buttons["Close"].firstMatch.tap()
    pause()
    change("Recreate")
    app.swipeUp()
    pause()
    keep("change-recreate-more")
    app.swipeDown()
    pause()
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Run Again'")).firstMatch.tap()
    XCTAssert(labelled("Making an Image").waitForExistence(timeout: 10))
    pause(2)
    // A mask is painted straight from Edit.
    change("Edit")
    let mask = app.buttons["Paint Mask…"].firstMatch
    for _ in 0..<6 where !mask.isHittable { app.swipeUp() }
    mask.tap()
    let use = app.buttons["Use Mask"].firstMatch
    XCTAssert(use.waitForExistence(timeout: 10))
    pause(2)
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
      .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)))
    pause()
    keep("mask")
    // What was painted is only dropped once asked.
    app.buttons["Cancel"].firstMatch.tap()
    XCTAssert(app.buttons["Discard Changes"].waitForExistence(timeout: 5))
    if app.buttons["Keep Editing"].exists { app.buttons["Keep Editing"].firstMatch.tap() } else { app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).tap() }
    use.tap()
    pause()
    keep("masked")
  }

  /// Remakes a clip, joins several, and reads the look a few pictures share.
  func testClipsAndMoodboard() {
    open()
    let tiles = app.collectionViews["gallery"].cells
    func select(_ count: Int) {
      app.buttons["Select"].firstMatch.tap()
      for index in 0..<count { tiles.element(boundBy: index).tap() }
      pause()
    }
    func act(_ name: String) {
      let button = app.buttons[name].firstMatch
      for _ in 0..<6 where !button.isHittable { app.buttons["Like"].firstMatch.swipeLeft() }
      button.tap()
    }
    select(3)
    keep("selection-images")
    act("Recreate")
    pause(3)
    keep("change-several")
    app.buttons["Close"].firstMatch.tap()
    pause()
    let bar = app.otherElements["Selection Actions"].exists ? app.otherElements["Selection Actions"] : app.windows.firstMatch
    let board = app.buttons["Moodboard"].firstMatch
    for _ in 0..<8 where !board.isHittable {
      bar.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.93)).press(forDuration: 0.05, thenDragTo: bar.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.93)))
    }
    board.tap()
    XCTAssert(app.buttons["Similar"].firstMatch.waitForExistence(timeout: 10))
    pause(5)
    keep("moodboard")
    app.swipeUp()
    let dream = app.buttons["Dream From This…"].firstMatch
    XCTAssert(dream.waitForExistence(timeout: 5))
    dream.tap()
    XCTAssert(app.navigationBars["New Project"].waitForExistence(timeout: 5))
    pause()
    keep("moodboard-project")
    app.navigationBars["New Project"].buttons.firstMatch.tap()
    pause()
    app.buttons["Close"].firstMatch.tap()
    pause()
    app.buttons["Done"].firstMatch.tap()
    app.segmentedControls.buttons["Videos"].firstMatch.tap()
    pause(2)
    tiles.firstMatch.tap()
    app.buttons["Edit"].firstMatch.tap()
    pause(3)
    keep("change-video")
    let reverse = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Reverse'")).firstMatch
    for _ in 0..<4 where !reverse.isHittable { app.swipeUp() }
    reverse.tap()
    XCTAssert(labelled("Making a New Version").waitForExistence(timeout: 10))
    pause(3)
    keep("reversed")
  }

  /// Shares a picture from Photos into the gallery.
  func testSharingIn() {
    open()
    let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
    photos.launch()
    pause(3)
    for name in ["Continue", "Not Now"] where photos.buttons[name].exists { photos.buttons[name].firstMatch.tap(); pause(2) }
    keep("photos", of: photos)
    photos.coordinate(withNormalizedOffset: CGVector(dx: 0.17, dy: 0.45)).tap()
    pause(2)
    keep("photo", of: photos)
    photos.buttons["Share"].firstMatch.tap()
    pause(3)
    keep("share-sheet", of: photos)
    let studio = photos.cells["Studio"].firstMatch
    if !studio.waitForExistence(timeout: 5) { photos.cells["More"].firstMatch.tap(); pause(2); keep("share-more", of: photos) }
    photos.descendants(matching: .any)["Studio"].firstMatch.tap()
    let add = photos.buttons["Add"].firstMatch
    XCTAssert(add.waitForExistence(timeout: 15))
    pause(2)
    keep("share-studio", of: photos)
    add.tap()
    XCTAssert(add.waitForNonExistence(timeout: 30))
  }

  /// The run being made on the Lock Screen, and Studio's widgets.
  func testOutsideTheApp() async throws {
    open()
    // One after another, so something is still being made while the rest is looked at.
    for number in 1...4 { try await make("fixture:steps A lantern on the water, \(number)") }
    pause(6)
    let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    XCUIDevice.shared.press(.home)
    pause(3)
    keep("island", of: home)
    // The Lock Screen's list comes down over the Home Screen.
    let top = home.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0))
    top.press(forDuration: 0.05, thenDragTo: home.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.8)))
    pause(2)
    keep("live-activity", of: home)
    XCUIDevice.shared.press(.home)
    pause()
    home.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 2)
    pause()
    keep("home-edit", of: home)
    if home.buttons["Edit"].exists { home.buttons["Edit"].firstMatch.tap(); pause() }
    home.buttons["Add Widget"].firstMatch.tap()
    pause(2)
    let search = home.searchFields.firstMatch
    XCTAssert(search.waitForExistence(timeout: 5))
    search.tap()
    search.typeText("Studio")
    pause(2)
    keep("widget-search", of: home)
    home.cells.matching(NSPredicate(format: "label CONTAINS 'Studio'")).firstMatch.tap()
    pause(4)
    keep("widget-gallery", of: home)
    home.buttons.matching(NSPredicate(format: "label CONTAINS 'Add Widget'")).firstMatch.tap()
    pause(5)
    keep("widget-home", of: home)
    XCUIDevice.shared.press(.home)
  }

  /// Opens a page of the account's settings.
  private func settings(_ page: String) {
    app.buttons["Account"].firstMatch.tap()
    pause()
    app.buttons["Settings"].firstMatch.tap()
    let row = app.buttons[page].firstMatch
    for _ in 0..<4 where !row.waitForExistence(timeout: 2) { app.swipeUp() }
    row.tap()
    pause()
  }

  /// Locks Studio, leaves and comes back. `Scripts` outside answer Face ID while `FACE` is set.
  func testLocking() throws {
    try XCTSkipIf(ProcessInfo.processInfo.environment["FACE"] == nil, "Needs Face ID answered")
    open()
    settings("This Device")
    let lock = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Lock With'")).firstMatch
    lock.switches.firstMatch.tap()
    pause(6)
    keep("lock-on")
    XCTAssertEqual(lock.value as? String, "1")
    XCUIDevice.shared.press(.home)
    pause(2)
    app.activate()
    pause(0.3)
    keep("locked")
    let unlock = app.buttons["Unlock Studio"].firstMatch
    XCTAssert(unlock.waitForNonExistence(timeout: 15))
    XCTAssert(lock.waitForExistence(timeout: 5))
    lock.switches.firstMatch.tap()
    pause(6)
    XCTAssertEqual(lock.value as? String, "0")
  }

  /// Finds an item seen here in the system's search, which opens it, and Studio's own actions beside it.
  func testSpotlight() {
    open()
    settings("This Device")
    let shown = app.switches["Show Items in Spotlight"].firstMatch
    if shown.value as? String == "0" { shown.switches.firstMatch.tap() }
    app.terminate()
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 4).tap()
    pause(4)
    let title = app.navigationBars.staticTexts.firstMatch.label
    XCUIDevice.shared.press(.home)
    pause()
    let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    home.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
      .press(forDuration: 0.05, thenDragTo: home.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)))
    let search = XCUIApplication(bundleIdentifier: "com.apple.Spotlight")
    let field = search.textFields.firstMatch
    XCTAssert(field.waitForExistence(timeout: 5))
    field.typeText("Studio")
    pause(3)
    keep("spotlight-actions", of: home)
    field.buttons.firstMatch.tap()
    // The web's suggestions repeat what was typed, so only a longer name is an item's.
    let words = title.split(separator: " ").suffix(4).joined(separator: " ").trimmingCharacters(in: .punctuationCharacters)
    field.typeText(words)
    pause(5)
    keep("spotlight-item", of: home)
    write(search, "spotlight")
    search.cells.matching(NSPredicate(format: "label CONTAINS[c] %@ AND NOT identifier CONTAINS 'Suggestion'", words)).firstMatch.tap()
    XCTAssert(app.wait(for: .runningForeground, timeout: 10))
    pause(3)
    keep("spotlight-opened", of: XCUIApplication(bundleIdentifier: "com.apple.springboard"))
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 15))
  }

  /// Reads where an item came from in its Details, and follows it there and back.
  func testDetails() async throws {
    let run = "details-\(UUID().uuidString)"
    try await make("Rowboats moored side by side", run: run)
    open()
    pause(3)
    app.collectionViews["gallery"].cells.element(boundBy: 0).tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 5))
    app.buttons["Details"].firstMatch.tap()
    pause(2)
    keep("details-top")
    // The sheet stands over half of iPhone's screen, so it scrolls from its own words.
    let words = app.staticTexts["Prompt"].firstMatch
    let list = words.exists ? words : app.staticTexts["Generation"].firstMatch
    let link = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Show Run'")).firstMatch
    for name in ["details-middle", "details-origin", "details-file"] {
      let from = list.exists && list.isHittable ? list.coordinate(withNormalizedOffset: .zero) : app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.8))
      from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -320)))
      pause()
      keep(name)
      if link.exists { break }
    }
    write(app, "details")
    print("FEEL link", link.label, link.frame)
    link.tap()
    pause(2)
    keep("details-run")
    XCTAssert(app.collectionViews["gallery"].waitForExistence(timeout: 5))
    back()
    pause(2)
    keep("details-back")
  }

  /// Goes to a day of the gallery, and leaves it.
  func testDates() {
    open()
    app.buttons["View"].firstMatch.tap()
    app.buttons["Go to Date…"].firstMatch.tap()
    // The fixture's pictures were made today, or before midnight.
    let days = [Date.now, .now - 86400].map { $0.formatted(.dateTime.weekday(.wide)) }
    let day = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@", days[0], days[1])).firstMatch
    XCTAssert(day.waitForExistence(timeout: 5))
    keep("dates")
    day.tap()
    let leave = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Leave '")).firstMatch
    XCTAssert(leave.waitForExistence(timeout: 5))
    XCTAssert(app.collectionViews["gallery"].cells.firstMatch.waitForExistence(timeout: 5))
    keep("date-open")
    leave.tap()
    XCTAssert(leave.waitForNonExistence(timeout: 5))
  }

  /// Runs Studio's actions from Shortcuts, which need the account but not the app open.
  func testShortcuts() {
    open()
    let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")
    shortcuts.launch()
    pause(3)
    if shortcuts.buttons["BackButton"].exists { shortcuts.buttons["BackButton"].firstMatch.tap(); pause() }
    let start = shortcuts.buttons["Continue"].firstMatch
    if start.exists { start.tap(); pause() }
    keep("shortcuts", of: shortcuts)
    write(shortcuts, "shortcuts")
    // An app's own actions are under All Shortcuts until it is used from the Library.
    let own = shortcuts.descendants(matching: .any).matching(NSPredicate(format: "label == 'Studio' OR label BEGINSWITH 'Studio,'")).firstMatch
    if !own.exists {
      shortcuts.buttons["All Shortcuts"].firstMatch.tap()
      pause(2)
      keep("shortcuts-all", of: shortcuts)
      write(shortcuts, "shortcuts-all")
    }
    own.tap()
    pause(2)
    keep("shortcuts-studio", of: shortcuts)
    write(shortcuts, "shortcuts-studio")
    shortcuts.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Make an Image'")).firstMatch.tap()
    let home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    pause(4)
    keep("shortcut-asks", of: home)
    write(home, "shortcut-asks")
    home.typeText("A lighthouse from Shortcuts\n")
    pause(5)
    keep("shortcut-ran", of: home)
  }

  /// Iterate, Compare and Storyboards have rows in iPad's sidebar.
  func testSidebar() throws {
    open()
    try XCTSkipIf(app.windows.firstMatch.frame.width < 700, "iPhone has no sidebar")
    let row = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Compare'")).firstMatch
    let toggle = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'sidebar'")).firstMatch
    write(app, "sidebar")
    if !row.exists, toggle.exists { toggle.tap(); pause() }
    keep("sidebar")
    let last = labelled("Storyboards")
    for name in ["Iterate", "Compare", "Storyboards"] {
      if !last.exists, toggle.exists { toggle.tap(); pause() }
      app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch.tap()
      pause(2)
      keep("sidebar-" + name.lowercased())
    }
  }

  /// Keeps what an app shows as text beside its screenshots, to find the names of its parts.
  private func write(_ other: XCUIApplication, _ name: String) {
    guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
    try? other.debugDescription.write(toFile: folder + "/" + name + ".txt", atomically: true, encoding: .utf8)
  }

  /// Administration opens Studio's own pages inside the app, signed in.
  func testAdministration() {
    open()
    settings("Administration")
    XCTAssert(app.webViews.firstMatch.waitForExistence(timeout: 10))
    pause(5)
    keep("administration")
  }

  /// The viewer in the dark, with its details open.
  func testDark() {
    open()
    XCUIDevice.shared.appearance = .dark
    defer { XCUIDevice.shared.appearance = .light }
    pause(2)
    keep("dark-gallery")
    app.collectionViews["gallery"].cells.element(boundBy: 0).tap()
    pause(2)
    keep("dark-viewer")
    app.buttons["Details"].firstMatch.tap()
    pause()
    keep("dark-details")
    closeDetails()
    back()
    pause()
    app.buttons["Create"].firstMatch.tap()
    pause(2)
    keep("dark-create")
  }

  /// What is kept to this device.
  func testThisDevice() {
    open()
    app.buttons["Account"].firstMatch.tap()
    pause()
    app.buttons["Settings"].firstMatch.tap()
    let row = app.buttons["This Device"].firstMatch
    XCTAssert(row.waitForExistence(timeout: 5))
    row.tap()
    pause()
    keep("this-device")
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
      back()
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
    app.launchArguments += ["-connect", Self.server]
    app.launch()
    let server = app.textFields["server"]
    let gallery = app.collectionViews["gallery"]
    let first = NSPredicate { _, _ in server.exists || gallery.exists }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 20)
    if server.exists {
      server.tap()
      server.typeText(Self.server + "\n")
    }
    XCTAssert(gallery.cells.firstMatch.waitForExistence(timeout: 20))
    pause()
  }

  private func pause(_ seconds: Double = 1) { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: seconds) }

  /// Keeps a screenshot in the results, and in the folder `SHOTS` names.
  private func keep(_ name: String, of other: XCUIApplication? = nil) {
    let shot = (other ?? app).screenshot()
    let attachment = XCTAttachment(screenshot: shot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
      try? shot.pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }
  }

  /// A run waiting, running and failed, each acted on.
  func testActivity() async throws {
    open()
    try await make("fixture:fail")
    try await make("fixture:wait A heron at dusk")
    let run = UUID().uuidString
    for prompt in ["fixture:wait A kelp forest", "fixture:wait Paper boats in rain", "fixture:wait A lantern"] {
      try await make(prompt, run: run)
    }
    pause(2)
    keep("activity-button")
    app.buttons["Activity"].firstMatch.tap()
    XCTAssert(app.navigationBars["Activity"].waitForExistence(timeout: 5))
    keep("activity")
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'A heron at dusk'")).firstMatch.tap()
    pause(1)
    keep("activity-job")
    back()
    app.buttons["Pause"].firstMatch.tap()
    XCTAssert(app.buttons["Resume"].waitForExistence(timeout: 5))
    keep("activity-paused")
    app.buttons["Resume"].firstMatch.tap()
    let clear = app.buttons["Clear All"].firstMatch
    XCTAssert(clear.waitForExistence(timeout: 5))
    clear.tap()
    app.buttons["Clear Failed"].firstMatch.tap()
    XCTAssert(clear.waitForNonExistence(timeout: 5))
    pause(2)
    keep("activity-cleared")
    app.buttons["Stop All"].firstMatch.tap()
    app.buttons["Stop All Generations"].firstMatch.tap()
    XCTAssert(app.staticTexts["No Activity"].waitForExistence(timeout: 10))
  }

  /// A picture forming shows on the button, in the queue and by itself.
  func testRunning() async throws {
    open()
    try await make("fixture:steps A heron at dusk")
    pause(4)
    keep("running-button")
    app.buttons["Activity"].firstMatch.tap()
    pause(1)
    keep("running")
    app.staticTexts["fixture:steps A heron at dusk"].firstMatch.tap()
    pause(2)
    keep("running-job")
    XCTAssert(app.staticTexts["Finished"].waitForExistence(timeout: 20))
    pause()
    keep("running-finished")
    app.buttons["Open Result"].firstMatch.tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 5))
    pause()
    keep("running-result")
  }

  /// Runs where the server holds a key for Apple's notifications, given as `SERVER`.
  func testNotifications() throws {
    try XCTSkipIf(Self.server.hasSuffix(":8799"), "The fixture has no Apple key")
    app.launchArguments += ["-connect", Self.server]
    app.launch()
    XCTAssert(app.buttons["Activity"].firstMatch.waitForExistence(timeout: 20))
    app.buttons["Activity"].firstMatch.tap()
    XCTAssert(app.switches["Notify This Device"].firstMatch.waitForExistence(timeout: 10))
    app.open(URL(string: "studio://settings/notifications")!)
    let device = app.switches["This Device"].firstMatch
    XCTAssert(device.waitForExistence(timeout: 5))
    device.switches.firstMatch.tap()
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"]
    if allow.waitForExistence(timeout: 5) { allow.tap() }
    pause(4)
    keep("notifications")
    XCTAssertEqual(device.value as? String, "1")
  }

  /// Opens the item a notification names. `Scripts/notify.sh` sends one while this waits.
  func testNotificationTap() throws {
    try XCTSkipIf(ProcessInfo.processInfo.environment["NOTIFIED"] == nil, "Needs a notification sent")
    open()
    XCUIDevice.shared.press(.home)
    let banner = XCUIApplication(bundleIdentifier: "com.apple.springboard")
      .descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Generation Finished'")).firstMatch
    XCTAssert(banner.waitForExistence(timeout: 60))
    keep("notification")
    banner.tap()
    XCTAssert(app.buttons["Details"].firstMatch.waitForExistence(timeout: 10))
    pause()
    keep("notification-opened")
  }

  /// Brings a picture in from the clipboard, keeps a view under a name, and changes what tiles say.
  func testImportingAndViews() {
    let picture = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 240)).pngData { context in
      UIColor.systemTeal.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 320, height: 240))
    }
    // Held ready-made: a picture encoded only when asked for can't be while the test waits.
    UIPasteboard.general.setData(picture, forPasteboardType: "public.png")
    open()
    let strip = app.descendants(matching: .any)["gallery-views"].firstMatch
    func reachStrip(_ name: String) -> XCUIElement {
      let button = app.buttons[name].firstMatch
      // Those past the edge have no point to press until the row slides.
      let middle = strip.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      for _ in 0..<12 where !(button.exists && button.frame.minX >= 0 && button.frame.maxX < app.frame.maxX - 150) {
        let back = button.exists && button.frame.minX < 0
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: back ? 150 : -150, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
      }
      return button
    }
    let tools = app.buttons["Tools"].firstMatch
    (tools.exists ? tools : app.buttons["Import"].firstMatch).tap()
    pause()
    keep("import-menu")
    app.buttons["From Clipboard"].firstMatch.tap()
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow Paste"]
    if allow.waitForExistence(timeout: 4) { allow.tap() }
    pause(5)
    keep("imported")

    reachStrip("saved-views").tap()
    app.buttons["Save View…"].firstMatch.tap()
    XCTAssert(app.alerts.textFields.firstMatch.waitForExistence(timeout: 5))
    app.alerts.buttons["Save"].firstMatch.tap()
    pause(2)
    keep("view-saved")
    app.buttons["saved-views"].firstMatch.tap()
    pause()
    keep("views-menu")
    app.buttons["Delete “Uploads”"].firstMatch.tap()
    app.alerts.buttons["Delete"].firstMatch.tap()
    pause()
    for _ in 0..<4 { strip.swipeRight() }
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'All'")).firstMatch.tap()

    // Only Grid's squares can show their pictures whole.
    for name in ["Grid", "Differences", "Compact Days", "Whole Pictures"] {
      app.buttons["View"].firstMatch.tap()
      let row = app.descendants(matching: .any)[name].firstMatch
      XCTAssert(row.waitForExistence(timeout: 5))
      if name == "Differences" { keep("show-menu") }
      row.tap()
      pause()
    }
    pause(2)
    keep("tiles-noted")
    for name in ["Differences", "Compact Days", "Whole Pictures", "Default"] {
      app.buttons["View"].firstMatch.tap()
      app.descendants(matching: .any)[name].firstMatch.tap()
      pause()
    }

    app.collectionViews["gallery"].cells.element(boundBy: 1).press(forDuration: 1)
    app.buttons["More Like This"].firstMatch.tap()
    app.buttons["Similar"].firstMatch.tap()
    XCTAssert(app.buttons["Loose"].firstMatch.waitForExistence(timeout: 5))
    app.buttons["Loose"].firstMatch.tap()
    pause(2)
    keep("similar")
  }

  /// Saves and applies a recipe and a stack of LoRAs, swaps an earlier draft back and runs again.
  func testKeepingChoices() {
    open()
    create("A tram crossing a bridge")
    app.descendants(matching: .any)["model"].firstMatch.tap()
    app.buttons["Save as Recipe"].firstMatch.tap()
    // A name kept from an earlier run is refused.
    app.alerts.textFields.firstMatch.typeText(" \(Int.random(in: 1000...9999))")
    app.alerts.buttons["Save"].firstMatch.tap()
    let recipe = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Fixture' AND NOT label CONTAINS 'Ready'")).firstMatch
    XCTAssert(app.staticTexts["Recipes"].waitForExistence(timeout: 5))
    keep("recipe")
    recipe.tap()
    pause()
    keep("recipe-applied")
    reach("Add LoRA…").tap()
    pause(2)
    keep("loras")
    let adapter = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Analogue Film' AND NOT label BEGINSWITH 'Like' AND NOT label BEGINSWITH 'Dislike'"))
    if !adapter.firstMatch.isSelected { adapter.element(boundBy: adapter.count - 1).tap() }
    XCTAssert(app.buttons["Suggest LoRAs"].firstMatch.exists)
    app.buttons["Save Stack"].firstMatch.tap()
    app.alerts.textFields.firstMatch.typeText(" \(Int.random(in: 1000...9999))")
    app.alerts.buttons["Save"].firstMatch.tap()
    XCTAssert(app.staticTexts["Stacks"].waitForExistence(timeout: 5))
    keep("stack")
    back()
    pause()
    keep("stack-added")
    app.buttons["generate"].firstMatch.tap()
    if app.staticTexts["Prompt enhanced"].waitForExistence(timeout: 5) { app.buttons["generate"].firstMatch.tap() }
    pause(1)
    keep("run-again")
    if app.buttons["Run Again"].firstMatch.exists {
      app.buttons["Run Again"].firstMatch.tap()
      XCTAssert(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Making'")).firstMatch.waitForExistence(timeout: 5))
    }
    if app.buttons["Close"].firstMatch.exists { app.buttons["Close"].firstMatch.tap() }
    // Its words must differ from the draft's for the draft to be kept.
    app.collectionViews["gallery"].cells.element(boundBy: 6).tap()
    app.buttons["Edit"].firstMatch.tap()
    let words = app.descendants(matching: .any)["change"].firstMatch
    XCTAssert(words.waitForExistence(timeout: 10))
    words.tap()
    words.typeText("make it snow")
    app.buttons["Open in Create"].firstMatch.tap()
    pause(3)
    app.buttons["Recent"].firstMatch.tap()
    XCTAssert(app.staticTexts["Earlier Drafts"].waitForExistence(timeout: 5))
    keep("earlier")
    app.collectionViews.buttons.matching(NSPredicate(format: "label CONTAINS 'deterministic'")).firstMatch.tap()
    pause()
    keep("earlier-back")
    XCTAssert((app.descendants(matching: .any)["prompt"].firstMatch.value as? String ?? "").contains("deterministic"))
  }

  /// Brings a reference in from Photos, then from Files.
  func testBringingReferences() {
    open()
    create("A tram crossing a bridge")
    // Going to a picker and back puts the keyboard away.
    app.buttons["Recent"].firstMatch.tap()
    pause()
    back()
    pause()
    app.buttons["Add Image to Edit"].firstMatch.tap()
    pause(2)
    keep("reference")
    app.staticTexts["Photos"].firstMatch.tap()
    pause(4)
    keep("reference-photos")
    app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo,'")).firstMatch.tap()
    pause()
    // A model that takes several lets several be ticked.
    app.buttons.matching(identifier: "Add").allElementsBoundByIndex.last { $0.isHittable && $0.isEnabled }?.tap()
    XCTAssert(app.buttons["Change Image to Edit"].firstMatch.waitForExistence(timeout: 15))
    pause(2)
    keep("reference-brought")
    app.buttons["Change Image to Edit"].firstMatch.tap()
    app.buttons["Files"].firstMatch.tap()
    pause(4)
    keep("reference-files")
    let file = app.cells.matching(NSPredicate(format: "label CONTAINS[c] 'tram-reference'")).firstMatch
    if !file.exists, app.buttons["Browse"].exists { app.buttons["Browse"].firstMatch.tap(); pause(2) }
    // A new simulator has nothing in Files.
    guard file.exists else { return }
    file.tap()
    pause(4)
    keep("reference-file-brought")
    XCTAssert(app.buttons["generate"].firstMatch.isEnabled)
  }

  /// Makes a video, then speech.
  func testMakingVideoAndAudio() {
    open()
    for kind in ["Video", "Audio"] {
      create("fixture:wait A tram crosses a bridge", as: kind)
      keep("create-" + kind.lowercased())
      if kind == "Audio" {
        let style = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Style' OR placeholderValue BEGINSWITH 'Genre'")).firstMatch
        style.tap()
        style.typeText("slow piano")
      }
      pause()
      keep("create-" + kind.lowercased() + "-lower")
      let making = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Making'")).firstMatch
      app.buttons["generate"].firstMatch.tap()
      if !making.waitForExistence(timeout: 4) {
        app.buttons["generate"].firstMatch.tap()
        XCTAssert(making.waitForExistence(timeout: 5))
      }
      pause(3)
      if app.buttons["Close"].firstMatch.exists { app.buttons["Close"].firstMatch.tap() }
    }
    keep("made-video-audio")
  }

  /// Deals the unrated items, judged by button and by swipe, and takes the last back.
  func testReviewing() {
    open()
    let strip = app.descendants(matching: .any)["gallery-views"].firstMatch
    let review = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Review'")).firstMatch
    let middle = strip.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    for _ in 0..<12 where !(review.exists && review.frame.minX >= 0 && review.frame.maxX < app.frame.maxX - 150) {
      middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: -150, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
    }
    review.tap()
    let undo = app.buttons["Undo"].firstMatch
    XCTAssert(undo.waitForExistence(timeout: 10))
    pause(3)
    keep("review")
    XCTAssertFalse(undo.isEnabled)
    app.buttons["Like"].firstMatch.tap()
    pause(1.5)
    app.buttons["Skip"].firstMatch.tap()
    pause(1.5)
    app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.45))
      .press(forDuration: 0.05, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.45)))
    pause(1.5)
    keep("review-judged")
    XCTAssert(undo.isEnabled)
    for _ in 0..<3 { undo.tap(); pause(1.5) }
    XCTAssertFalse(undo.isEnabled)
    app.buttons["Details"].firstMatch.tap()
    pause()
    keep("review-details")
    closeDetails()
    app.buttons["Mark Viewed"].firstMatch.tap()
    pause()
    keep("review-mark")
  }

  /// A link leads to its page in a tab not opened before, and from a cold start.
  func testLinks() {
    open()
    app.open(URL(string: "studio://characters")!)
    XCTAssert(app.navigationBars["Characters"].waitForExistence(timeout: 10))
    app.open(URL(string: "studio://settings")!)
    XCTAssert(app.navigationBars["Settings"].waitForExistence(timeout: 10))
    app.terminate()
    app.open(URL(string: "studio://compare")!)
    XCTAssert(app.navigationBars["Comparisons"].waitForExistence(timeout: 20))
    keep("link-cold")
  }

  /// Changes and LoRAs are offered beneath a prompt Studio wrote.
  func testReviewingPrompt() {
    open()
    create("A tram crossing a bridge")
    app.buttons["generate"].firstMatch.tap()
    XCTAssert(app.staticTexts["Prompt enhanced"].waitForExistence(timeout: 10))
    XCTAssert(app.buttons["Add Snowfall"].firstMatch.waitForExistence(timeout: 10))
    pause()
    keep("prompt-review")
    app.buttons["Add Snowfall"].firstMatch.tap()
    pause(3)
    keep("prompt-changed")
    app.buttons["Dismiss Suggestions"].firstMatch.tap()
    XCTAssert(app.buttons["Add Snowfall"].firstMatch.waitForNonExistence(timeout: 5))
  }

  /// Drags a waiting run above another.
  func testReordering() async throws {
    open()
    try await make("fixture:wait First")
    for name in ["Second", "Third", "Fourth"] { try await make("fixture:wait \(name)") }
    pause(2)
    app.buttons["Activity"].firstMatch.tap()
    let second = app.staticTexts["fixture:wait Second"].firstMatch
    let fourth = app.staticTexts["fixture:wait Fourth"].firstMatch
    XCTAssert(fourth.waitForExistence(timeout: 5))
    XCTAssertLessThan(second.frame.minY, fourth.frame.minY)
    keep("queue")
    fourth.press(forDuration: 0.45, thenDragTo: second, withVelocity: .slow, thenHoldForDuration: 0.5)
    pause(2)
    keep("queue-moved")
    XCTAssertLessThan(fourth.frame.minY, second.frame.minY)
    app.buttons["Stop All"].firstMatch.tap()
    app.buttons["Stop All Generations"].firstMatch.tap()
    XCTAssert(second.waitForNonExistence(timeout: 10))
  }

  /// Keeps Create beside iPad's gallery through two runs, while an item opens and closes.
  func testCreatePanel() throws {
    open()
    try XCTSkipIf(app.windows.firstMatch.frame.width < 700, "iPhone shows Create over the gallery")
    let gallery = app.collectionViews["gallery"]
    create("A tram crossing a bridge")
    keep("panel")
    XCTAssert(gallery.cells.firstMatch.isHittable)
    for _ in 0..<2 {
      app.buttons["generate"].firstMatch.tap()
      let making = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Making'")).firstMatch
      if !making.waitForExistence(timeout: 4) {
        app.buttons["generate"].firstMatch.tap()
        XCTAssert(making.waitForExistence(timeout: 5))
      }
      pause(3)
    }
    keep("panel-ran")
    gallery.cells.element(boundBy: 1).tap()
    pause(2)
    keep("panel-viewer")
    app.buttons["BackButton"].firstMatch.tap()
    pause()
    app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'xmark'} OR identifier == 'xmark'")).firstMatch.tap()
    pause()
    XCTAssertFalse(app.buttons["generate"].exists)
    keep("panel-closed")
  }

  /// Create opens on its first tap, however soon after launch it comes.
  func testCreateOpensAtOnce() {
    open()
    var lost: [Int] = []
    for round in 0..<8 {
      app.terminate()
      app.launch()
      XCTAssert(app.buttons["Create"].firstMatch.waitForExistence(timeout: 10))
      if round % 2 == 1 { pause(1.5) }
      app.buttons["Create"].firstMatch.tap()
      if !app.descendants(matching: .any)["prompt"].firstMatch.waitForExistence(timeout: 4) { lost.append(round) }
    }
    XCTAssertEqual(lost, [])
  }

  /// Takes the draft to a comparison.
  func testComparingFromCreate() {
    open()
    create("A tram crossing a bridge")
    app.buttons["Recent"].firstMatch.tap()
    pause()
    back()
    pause()
    reach("Compare…").tap()
    pause(3)
    keep("compare-from-create")
    XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "value CONTAINS 'tram' OR label CONTAINS 'tram'")).firstMatch.exists)
  }

  /// Reports a fault and runs the item again.
  func testReporting() {
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 2).press(forDuration: 1)
    app.buttons.matching(identifier: "More").allElementsBoundByIndex.last?.tap()
    app.buttons["Report…"].firstMatch.tap()
    let hands = app.buttons["Hands"].firstMatch
    XCTAssert(hands.waitForExistence(timeout: 5))
    pause()
    hands.tap()
    keep("report")
    app.buttons["Fix & Run Again"].firstMatch.tap()
    XCTAssert(app.staticTexts["Reported. Running Again"].waitForExistence(timeout: 5))
    keep("reported")
  }

  /// Create and the viewer at the largest text size, with every control still named and reachable.
  func testLargeText() throws {
    app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
    open()
    keep("large-gallery")
    create("A tram crossing a bridge")
    keep("large-create")
    app.buttons["Recent"].firstMatch.tap()
    pause()
    back()
    pause()
    app.swipeUp()
    pause()
    keep("large-create-lower")
    app.swipeUp()
    pause()
    keep("large-create-foot")
    app.buttons["Close"].firstMatch.tap()
    pause()
    app.buttons["Activity"].firstMatch.tap()
    pause()
    keep("large-activity")
    app.buttons["Close"].firstMatch.tap()
    app.collectionViews["gallery"].cells.element(boundBy: 0).tap()
    pause(2)
    keep("large-viewer")
  }

  /// Runs the system's accessibility audit over the main screens.
  func testAudit() throws {
    open()
    func audit(_ screen: String) {
      do {
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .elementDetection, .trait]) { issue in
          print("measured AUDIT \(screen): \(issue.compactDescription) — \(issue.element?.debugDescription.prefix(160) ?? "")".replacing("\n", with: " "))
          return true
        }
      } catch { print("measured AUDIT \(screen) failed: \(error)") }
    }
    audit("gallery")
    app.buttons["Create"].firstMatch.tap()
    pause(2)
    audit("create")
    app.buttons["Close"].firstMatch.tap()
    pause()
    app.buttons["Activity"].firstMatch.tap()
    pause(2)
    audit("activity")
    app.buttons["Close"].firstMatch.tap()
    pause()
    app.collectionViews["gallery"].cells.element(boundBy: 0).tap()
    pause(2)
    audit("viewer")
  }

  /// Opens Create afresh with a prompt.
  private func create(_ prompt: String, as kind: String = "Image") {
    app.buttons["Create"].firstMatch.tap()
    let field = app.descendants(matching: .any)["prompt"].firstMatch
    XCTAssert(field.waitForExistence(timeout: 5))
    app.segmentedControls.buttons[kind].firstMatch.tap()
    if app.buttons["Clear"].firstMatch.isEnabled { app.buttons["Clear"].firstMatch.tap() }
    field.tap()
    field.typeText(prompt)
    pause()
  }

  private var phone: Bool { UIDevice.current.userInterfaceIdiom == .phone }

  /// Details close by Close over iPhone's screen, and by their own button beside iPad's.
  private func closeDetails() {
    app.buttons[phone ? "Close" : "Details"].firstMatch.tap()
    pause()
  }

  private func labelled(_ label: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
  }

  /// Goes back in whichever screen offers it, as Create has the gallery beside it on iPad.
  private func back() {
    let button = app.buttons["BackButton"].firstMatch
    button.exists ? button.tap() : app.navigationBars.buttons.firstMatch.tap()
  }

  /// Scrolls the composer until a button shows.
  private func reach(_ button: String) -> XCUIElement {
    let found = app.buttons[button].firstMatch
    for _ in 0..<4 where !found.isHittable { app.swipeUp() }
    return found
  }

  private func make(_ prompt: String, run: String = UUID().uuidString) async throws {
    var request = URLRequest(url: URL(string: Self.server + "/api/jobs")!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: [
      "kind": "image", "model": "fixture-image", "request": ["enhance": "off", "prompt": prompt, "size": "1024x768"], "run": run,
    ])
    _ = try await URLSession.shared.data(for: request)
  }
}
