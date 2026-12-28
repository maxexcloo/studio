import XCTest

/// Uses Browse against a Studio whose Civitai and Reddit are stand-ins, as `Scripts/fixture-browse.sh` runs.
@MainActor
final class BrowseTests: XCTestCase {
  private let app = XCUIApplication()
  private var tiles: XCUIElementQuery { app.descendants(matching: .any).matching(identifier: "find") }

  override func setUp() async throws { continueAfterFailure = false }

  func testCivitai() {
    open("Civitai")
    keep("civitai-models")
    options("Filters…")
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
    pause()
    tiles.element(boundBy: 0).tap()
    pause(2)
    keep("tapped")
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

  func testKeeping() {
    open("Civitai")
    app.segmentedControls.buttons["Images"].tap()
    pause(2)
    let hidden = tiles.element(boundBy: 3).label
    menu(3, "Dislike", "Hide This")
    pause()
    app.buttons["places"].firstMatch.tap()
    app.buttons["Hidden"].firstMatch.tap()
    pause()
    keep("hidden")
    XCTAssert(app.cells.firstMatch.waitForExistence(timeout: 5), "\(hidden) isn't in Hidden")
    app.cells.firstMatch.swipeLeft()
    pause()
    keep("hidden-swiped")
    app.buttons["Show"].firstMatch.tap()
    app.buttons["Done"].firstMatch.tap()
    pause()
    let name = "Set \(Int(Date.now.timeIntervalSince1970) % 100_000)"
    menu(1, "Like", "New Collection…")
    answer(name, "Create")
    pause(2)
    menu(1, "Like", nil)
    XCTAssert(app.buttons[name].waitForExistence(timeout: 5), "No \(name) in Like")
    keep("collections")
    for _ in 0..<3 where app.buttons["Animate…"].exists || app.buttons["New Collection…"].exists {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)).tap()
      pause()
    }
    menu(1, "Add to Dream Project", "New Project…")
    let form = app.navigationBars["New Project"]
    XCTAssert(form.waitForExistence(timeout: 5))
    pause(2)
    app.buttons["Cancel"].firstMatch.tap()
    pause()
    keep("project")
    menu(1, "Add to Character…", nil)
    pause(2)
    keep("character")
  }

  /// With Browse among iPhone's tabs, Library opens from Gallery and from the account's menu.
  func testFoldedLibrary() throws {
    try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "iPad has room for every place")
    open("Civitai")
    XCTAssertFalse(app.tabBars.buttons["Library"].exists)
    app.tabBars.buttons["Gallery"].firstMatch.tap()
    let account = app.buttons["Account"].firstMatch
    XCTAssert(account.waitForExistence(timeout: 10))
    account.tap()
    pause()
    // The menu's row stands after the one among Gallery's views.
    app.buttons.matching(identifier: "Library").allElementsBoundByIndex.last { $0.isHittable }?.tap()
    let library = app.navigationBars["Library"]
    XCTAssert(library.waitForExistence(timeout: 10))
    keep("folded-library")
    back()
    let views = app.scrollViews["gallery-views"]
    let chip = views.buttons["Library"]
    XCTAssert(chip.waitForExistence(timeout: 5))
    for _ in 0..<16 where chip.frame.maxX > views.frame.maxX - 20 {
      views.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5))
        .press(forDuration: 0.05, thenDragTo: views.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0.1)
    }
    chip.tap()
    XCTAssert(library.waitForExistence(timeout: 10))
  }

  /// Opens a tile's menu and chooses from it, or from the menu within.
  private func menu(_ index: Int, _ first: String, _ second: String?) {
    tiles.element(boundBy: index).press(forDuration: 1)
    let row = app.buttons[first].firstMatch
    XCTAssert(row.waitForExistence(timeout: 5), "No \(first) in the menu")
    if !row.isHittable { app.swipeUp() }
    row.tap()
    pause()
    if let second { app.buttons[second].firstMatch.tap() }
  }

  private func answer(_ text: String, _ action: String) {
    let alert = app.alerts.firstMatch
    XCTAssert(alert.waitForExistence(timeout: 5), "Nothing asks a name")
    let field = alert.textFields.firstMatch
    if let old = field.value as? String, old != field.placeholderValue { field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count)) }
    field.typeText(text)
    alert.buttons[action].tap()
  }

  func testLooks() {
    open("Civitai")
    app.segmentedControls.buttons["Videos"].tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    tiles.firstMatch.tap()
    pause(3)
    keep("video-viewer")
    back()
    open("Reddit")
    app.segmentedControls.buttons["All"].tap()
    pause(2)
    options("Feed")
    pause(2)
    keep("feed")
    app.swipeUp()
    pause(3)
    keep("feed-scrolled")
    options("Default")
    pause()
    app.buttons["places"].firstMatch.tap()
    pause()
    app.buttons["Hidden"].firstMatch.tap()
    pause()
    keep("hidden")
  }

  func testReddit() {
    open("Reddit")
    app.segmentedControls.buttons["Media"].tap()
    pause()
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

  /// Studio's own addresses and Library open what they name here.
  func testLinks() {
    open("Civitai")
    for (address, name) in [("civitai/models/101", "link-model"), ("reddit/r/pics/top?t=week", "link-place")] {
      XCUIDevice.shared.system.open(URL(string: "studio://browse/\(address)")!)
      pause(3)
      keep(name)
    }
    XCUIDevice.shared.system.open(URL(string: "studio://library")!)
    pause(2)
    app.staticTexts["LoRAs"].firstMatch.tap()
    pause(2)
    keep("link-library")
    app.buttons["Browse Civitai"].firstMatch.tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    pause()
    keep("link-loras")
  }

  func testSavedSearch() {
    open("Civitai")
    let name = "Saved \(Int(Date.now.timeIntervalSince1970))"
    for _ in 0..<5 where offers("Delete Search…") { deleteSearch() }
    place("Saved Searches", "Save Search…")
    let field = app.alerts.textFields.firstMatch
    field.tap()
    if let old = field.value as? String { field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count)) }
    field.typeText(name)
    app.alerts.buttons["Save"].tap()
    pause()
    place("Saved Searches", name)
    keep("search-saved")
    place("Rename Search…")
    pause()
    field.typeText(" Again")
    app.alerts.buttons["Rename"].tap()
    pause()
    place("Saved Searches")
    keep("search-renamed")
    XCTAssert(app.buttons["\(name) Again"].exists)
    app.buttons["\(name) Again"].firstMatch.tap()
    pause()
    deleteSearch()
    place("Saved Searches")
    XCTAssertFalse(app.buttons["\(name) Again"].exists)
  }

  private func deleteSearch() {
    place("Delete Search…")
    pause()
    keep("search-deleting")
    app.buttons["Delete"].firstMatch.tap()
    pause()
  }

  func testFeedsAndComments() {
    open("Reddit")
    place("Import & Export…")
    keep("feeds")
    app.buttons["Done"].firstMatch.tap()
    pause()
    app.buttons["Search"].firstMatch.tap()
    app.typeText("u/alice\n")
    pause(3)
    keep("user")
    place("Comments")
    XCTAssert(app.buttons["Done"].firstMatch.waitForExistence(timeout: 10))
    pause()
    keep("user-comments")
    app.buttons["Done"].firstMatch.tap()
    pause()
    // Coming back from a post keeps the search.
    app.buttons["Search"].firstMatch.tap()
    app.typeText("r/pics\n")
    pause(3)
    app.buttons["Search"].firstMatch.tap()
    app.typeText("ridge\n")
    pause(3)
    keep("place-search")
    XCTAssert(app.buttons["Remove Search: ridge"].exists)
    tiles.firstMatch.tap()
    pause(2)
    back()
    pause(2)
    keep("place-search-back")
    XCTAssert(app.buttons["Remove Search: ridge"].exists)
  }

  /// The deck's end, where nothing read so far matches.
  func testReviewEnd() {
    open("Civitai")
    app.segmentedControls.buttons["Images"].tap()
    app.buttons["Search"].firstMatch.tap()
    app.typeText("nothing like it\n")
    pause(3)
    keep("no-matches")
    app.buttons["Review"].firstMatch.tap()
    XCTAssert(app.staticTexts["All Caught Up"].waitForExistence(timeout: 20))
    keep("review-end")
    back()
    pause(2)
    keep("review-left")
    app.buttons["Clear Search & Filters"].firstMatch.tap()
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
  }

  /// Every kind of Civitai link opens what it names, and a creator can be followed from there.
  func testPastedLinks() {
    open("Civitai")
    for (link, name) in [
      ("models/102?modelVersionId=1021", "paste-version-of-model"), ("api/download/models/1021", "paste-version"), ("images/1007", "paste-image"),
      ("tag/landscape", "paste-tag"), ("user/marlow", "paste-creator"),
    ] {
      search("https://civitai.com/\(link)")
      keep(name)
      if name != "paste-creator" { back() }
      pause(2)
    }
    XCTAssert(app.buttons["places"].firstMatch.value as? String == "4 models", "Nothing says how many models marlow has")
    // Followed or not by a run before.
    let follow = app.buttons["Follow marlow"].firstMatch, unfollow = app.buttons["Unfollow marlow"].firstMatch
    if unfollow.exists { unfollow.tap() }
    XCTAssert(follow.waitForExistence(timeout: 5))
    follow.tap()
    XCTAssert(unfollow.waitForExistence(timeout: 5))
    place("Following")
    XCTAssert(tiles.firstMatch.waitForExistence(timeout: 20))
    keep("following")
  }

  /// A LoRA installs to its end, then a newer version replaces it.
  func testInstall() {
    let model = ProcessInfo.processInfo.environment["MODEL"] ?? "102"
    open("Civitai")
    search("https://civitai.com/models/\(model)?modelVersionId=\(model)1")
    app.buttons["Install"].firstMatch.tap()
    pause(0.5)
    keep("install-started")
    let own = app.buttons["Show in Library"].firstMatch
    XCTAssert(own.waitForExistence(timeout: 60), "It never installed")
    keep("installed")
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Version'")).firstMatch.tap()
    pause()
    keep("versions")
    app.buttons.matching(NSPredicate(format: "label CONTAINS 'v2'")).firstMatch.tap()
    pause()
    if !app.buttons["Update"].exists { back() }
    keep("update-offered")
    app.buttons["Update"].firstMatch.tap()
    XCTAssert(own.waitForExistence(timeout: 60), "It never updated")
    keep("updated")
    own.tap()
    pause(2)
    keep("installed-in-library")
  }

  /// A collection is made, renamed, holds a note on what is in it, and is deleted.
  func testCollection() {
    open("Civitai")
    app.segmentedControls.buttons["Images"].tap()
    XCTAssert(tiles.element(boundBy: 2).waitForExistence(timeout: 20))
    let name = "Kept \(Int(Date.now.timeIntervalSince1970) % 100_000)"
    menu(2, "Like", "New Collection…")
    answer(name, "Create")
    pause(2)
    place("Collections", name)
    pause()
    place("Rename Collection…")
    answer(name + " Again", "Rename")
    pause()
    keep("collection-renamed")
    tiles.firstMatch.tap()
    pause(2)
    app.buttons["Details"].firstMatch.tap()
    let note = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == 'Note'")).firstMatch
    for _ in 0..<6 where !(note.exists && note.isHittable) { scrollDetails() }
    note.tap()
    note.typeText("For \(name)")
    keep("collection-note")
    for _ in 0..<4 { scrollDetails() }
    XCTAssert(app.staticTexts["Comments"].waitForExistence(timeout: 5), "No comments")
    keep("civitai-comments")
    closeDetails()
    back()
    pause()
    place("Delete Collection…")
    pause()
    app.buttons["Delete"].firstMatch.tap()
    pause()
    place("Collections")
    keep("collection-deleted")
    XCTAssertFalse(app.buttons[name + " Again"].exists)
  }

  /// All of a post imports at once, and hiding leaves the rest where it was.
  func testImportAll() {
    open("Reddit")
    app.segmentedControls.buttons["Media"].tap()
    pause(2)
    app.swipeUp()
    pause(2)
    let several = tiles.allElementsBoundByIndex.first { $0.isHittable && "\($0.value ?? "")".contains("pictures") }
    keep("before-import")
    (several ?? tiles.element(boundBy: 4)).press(forDuration: 1)
    let all = app.buttons["Import All"].firstMatch
    XCTAssert(all.waitForExistence(timeout: 5))
    all.tap()
    pause(4)
    keep("imported-all")
    let shown = tiles.allElementsBoundByIndex.filter(\.isHittable)
    let (first, last) = (shown[1], shown[shown.count - 1])
    let (kept, at) = (first.label, first.frame.minY)
    last.press(forDuration: 1)
    app.buttons["Dislike"].firstMatch.tap()
    pause()
    app.buttons["Hide This"].firstMatch.tap()
    pause(2)
    keep("hidden-in-place")
    XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'find' AND label == %@", kept)).firstMatch.frame.minY, at, accuracy: 2)
  }

  /// A feed comes in as text, changes and goes, and a place is followed.
  func testFeedText() {
    open("Reddit")
    let name = "Text \(Int(Date.now.timeIntervalSince1970) % 100_000)"
    place("Import & Export…")
    let field = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == 'Name: a+b+c'")).firstMatch
    field.tap()
    field.typeText("\(name): pics+analog")
    app.buttons["Import"].firstMatch.tap()
    pause(2)
    keep("feed-imported")
    place(name)
    pause(2)
    place("Edit Feed…")
    pause()
    keep("feed-editing")
    app.cells.containing(NSPredicate(format: "label CONTAINS 'analog'")).firstMatch.swipeLeft()
    app.buttons["Remove"].firstMatch.tap()
    app.buttons["Save"].firstMatch.tap()
    pause(2)
    keep("feed-edited")
    XCTAssert(offers("Edit Feed…"), "It left the feed")
    place("Delete Feed")
    pause()
    keep("feed-deleted")
    XCTAssert(app.buttons["Undo"].exists)
    search("r/pics")
    let follow = app.buttons["Follow"].firstMatch, unfollow = app.buttons["Unfollow"].firstMatch
    if unfollow.exists { unfollow.tap() }
    follow.tap()
    XCTAssert(unfollow.waitForExistence(timeout: 5))
    unfollow.tap()
    XCTAssert(follow.waitForExistence(timeout: 5))
    app.buttons["Search"].firstMatch.tap()
    app.typeText("ridge")
    pause(2)
    app.buttons["“ridge” in All of Reddit"].firstMatch.tap()
    pause(3)
    keep("all-of-reddit")
    XCTAssert(tiles.firstMatch.exists)
  }

  /// The viewer and the deck work from a keyboard.
  func testKeys() {
    open("Civitai")
    app.segmentedControls.buttons["Images"].tap()
    pause(2)
    tiles.firstMatch.tap()
    pause(3)
    for (key, name) in [(XCUIKeyboardKey.rightArrow, "keys-next"), (.init(rawValue: "i"), "keys-details"), (.init(rawValue: "i"), "keys-details-closed"), (.escape, "keys-left")] {
      app.typeKey(key, modifierFlags: [])
      pause(2)
      keep(name)
    }
    XCTAssert(app.segmentedControls.buttons["Images"].isHittable, "Escape didn't go back")
    app.buttons["Review"].firstMatch.tap()
    pause(3)
    keep("keys-deck")
    for (key, name) in [(XCUIKeyboardKey.rightArrow, "keys-skipped"), (.init(rawValue: "f"), "keys-liked"), (.init(rawValue: "z"), "keys-undone")] {
      app.typeKey(key, modifierFlags: [])
      pause(1.5)
      keep(name)
    }
  }

  #if os(iOS)
    /// What Apple's own audit finds on each screen, kept to read rather than failing on.
    func testAudit() throws {
      var found: [String] = []
      func audit(_ screen: String) throws {
        try app.performAccessibilityAudit { issue in
          found.append("\(screen): \(issue.compactDescription) | \(issue.element?.debugDescription.split(separator: "\n").first ?? "")")
          return true
        }
      }
      open("Civitai")
      try audit("models")
      tiles.firstMatch.tap()
      pause(2)
      try audit("model")
      back()
      app.segmentedControls.buttons["Images"].tap()
      pause(2)
      try audit("images")
      app.buttons["Review"].firstMatch.tap()
      pause(3)
      try audit("review")
      back()
      pause()
      tiles.firstMatch.tap()
      pause(2)
      try audit("viewer")
      app.buttons["Details"].firstMatch.tap()
      pause(2)
      try audit("details")
      open("Reddit")
      app.segmentedControls.buttons["Posts"].tap()
      pause(2)
      try audit("cards")
      tiles.firstMatch.tap()
      pause(2)
      try audit("post")
      let report = XCTAttachment(string: found.joined(separator: "\n"))
      report.lifetime = .keepAlways
      add(report)
      if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
        try found.joined(separator: "\n").write(to: URL(filePath: folder).appending(path: "audit.txt"), atomically: true, encoding: .utf8)
      }
    }
  #endif

  // MARK: Helpers

  private func search(_ text: String) {
    app.buttons["Search"].firstMatch.tap()
    app.typeText(text + "\n")
    pause(3)
  }

  /// Chooses something in the menu of places.
  private func place(_ names: String...) {
    for name in ["places"] + names {
      app.buttons[name].firstMatch.tap()
      pause()
    }
  }

  /// Chooses something in the menu of order, filters and layout.
  private func options(_ name: String) {
    app.buttons["sort-filter"].firstMatch.tap()
    pause()
    app.buttons[name].firstMatch.tap()
  }

  /// Whether the menu of places has something, closing it again.
  private func offers(_ name: String) -> Bool {
    app.buttons["places"].firstMatch.tap()
    pause()
    let found = app.buttons[name].firstMatch.exists
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.9)).tap()
    pause()
    return found
  }

  private func open(_ site: String) {
    // Each test starts at the site's front, not where the last one left it.
    app.launchArguments = ["-browse.site", site.lowercased(), "-browse.civitai", "none"]
    app.launch()
    #if os(iOS)
      if ProcessInfo.processInfo.environment["LANDSCAPE"] != nil { XCUIDevice.shared.orientation = .landscapeLeft }
    #endif
    let server = app.textFields["server"]
    // A tab, or a row of the sidebar.
    let browse = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Browse'")).firstMatch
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
  /// Details sit beside the picture on iPad and over it on iPhone, where a keyboard may cover the lower half.
  private func scrollDetails() {
    let window = app.windows.firstMatch
    let from = app.keyboards.firstMatch.exists ? 0.5 : 0.8
    window.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: from)).press(forDuration: 0.05, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: from - 0.35)))
  }

  private func closeDetails() {
    app.buttons[UIDevice.current.userInterfaceIdiom == .phone ? "Done" : "Details"].firstMatch.tap()
    pause()
  }

  private func back() {
    let button = app.buttons["BackButton"].firstMatch
    button.exists ? button.tap() : app.navigationBars.buttons.firstMatch.tap()
  }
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
