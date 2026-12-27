import XCTest

/// Walks the Library, Characters, Share Links and Settings against the Studio `Scripts/fixture.sh` runs.
@MainActor
final class LibraryTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws { continueAfterFailure = false }

  func testLibrary() {
    open("Library")
    keep("library")
    tap("LoRAs")
    XCTAssert(app.staticTexts["Analogue Film"].firstMatch.waitForExistence(timeout: 10))
    keep("loras")
    app.staticTexts["Analogue Film"].firstMatch.tap()
    pause()
    keep("lora")
    XCTAssert(app.buttons.matching(NSPredicate(format: "label IN {'Like', 'Undo Like'}")).firstMatch.waitForExistence(timeout: 5))
    app.buttons["Test…"].firstMatch.tap()
    XCTAssert(app.buttons["Compare · 5"].waitForExistence(timeout: 5))
    pause()
    keep("strengths")
    app.buttons["Cancel"].firstMatch.tap()
    back()
    back()
    tap("Models")
    XCTAssert(app.staticTexts["Fixture Image"].firstMatch.waitForExistence(timeout: 10))
    keep("models")
    app.staticTexts["Fixture Image"].firstMatch.tap()
    pause()
    keep("model")
    back()
    back()
    tap("Stacks")
    pause()
    keep("stacks")
  }

  func testCharacter() {
    open("Library")
    tap("Characters")
    XCTAssert(app.staticTexts["Mara"].firstMatch.waitForExistence(timeout: 10))
    pause()
    keep("characters")
    app.buttons["New Character"].firstMatch.tap()
    pause()
    keep("wizard-first")
    app.buttons["Details"].firstMatch.tap()
    let name = app.descendants(matching: .any)["character-name"].firstMatch
    XCTAssert(name.waitForExistence(timeout: 5))
    name.tap()
    name.typeText("Test \(Int.random(in: 1000...9999))")
    let appearance = app.descendants(matching: .any)["character-appearance"].firstMatch
    appearance.tap()
    appearance.typeText("a tall woman with red hair")
    keep("wizard-details")
    app.buttons["Pictures"].firstMatch.tap()
    let all = app.buttons["Make All"].firstMatch
    XCTAssert(all.waitForExistence(timeout: 5))
    keep("wizard-pictures")
    all.tap()
    pause()
    keep("wizard-making")
    let create = app.buttons["Create"].firstMatch
    let ready = NSPredicate { _, _ in create.isEnabled && !all.exists }
    wait(for: [XCTNSPredicateExpectation(predicate: ready, object: nil)], timeout: 60)
    keep("wizard-made")
    create.tap()
    pause()
    keep("characters-after")
  }

  /// What changes something: a strength test, a like, a collection renamed and a picture chosen.
  func testActions() {
    open("Library")
    tap("Edit")
    pause()
    keep("collections-editing")
    tap("Rename…")
    let name = app.alerts.textFields.firstMatch
    XCTAssert(name.waitForExistence(timeout: 5))
    name.typeText("!")
    tap("Rename")
    pause()
    tap("Done")
    app.swipeDown()
    tap("Characters")
    XCTAssert(app.staticTexts["Mara"].firstMatch.waitForExistence(timeout: 10))
    app.staticTexts["Mara"].firstMatch.tap()
    tap("Pictures")
    tap("Choose Face")
    pause()
    keep("chooser")
    app.buttons["chooser-picture"].firstMatch.tap()
    pause()
    keep("chosen")
    tap("Cancel")
    pause()
    back()
    tap("LoRAs")
    app.staticTexts["Analogue Film"].firstMatch.tap()
    let like = app.buttons.matching(NSPredicate(format: "label IN {'Like', 'Undo Like'}")).firstMatch
    XCTAssert(like.waitForExistence(timeout: 5))
    let was = like.label
    like.tap()
    pause()
    XCTAssertNotEqual(like.label, was)
    tap("Test…")
    tap("Compare · 5")
    pause()
    keep("strengths-after")
  }

  /// A LoRA and a character each open the composer holding them.
  func testUsing() {
    open("Library")
    tap("LoRAs")
    app.staticTexts["Analogue Film"].firstMatch.tap()
    tap("Use in Composer")
    pause()
    keep("composer-lora")
    XCTAssert(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Analogue Film'")).firstMatch.exists)
    app.launch()
    app.buttons["Library"].firstMatch.tap()
    tap("Characters")
    tap("Use in Composer")
    pause()
    keep("composer-character")
  }

  /// A character's new chat keeps it, and a shared chat opens from its link.
  func testChats() {
    open("Library")
    tap("Characters")
    XCTAssert(app.staticTexts["Mara"].firstMatch.waitForExistence(timeout: 10))
    app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Chat' AND NOT identifier CONTAINS 'tab'")).allElementsBoundByIndex.last?.tap()
    pause()
    keep("character-chat")
    app.launch()
    app.buttons["Library"].firstMatch.tap()
    tap("Share Links")
    XCTAssert(app.buttons["Revoke…"].firstMatch.waitForExistence(timeout: 10))
    app.buttons.matching(NSPredicate(format: "label CONTAINS 'Shared '")).firstMatch.tap()
    pause()
    keep("shared-chat")
  }

  func testSettings() {
    open("Settings")
    keep("settings")
    for page in ["Appearance", "Chat", "Models", "Stats"] {
      // Chat is a tab too, so the row is found in the list.
      app.collectionViews.buttons[page].firstMatch.tap()
      pause()
      keep("settings-\(page.lowercased())")
      back()
    }
    app.buttons.matching(NSPredicate(format: "label CONTAINS '127.0.0.1'")).firstMatch.tap()
    pause()
    keep("settings-account")
  }

  /// Against a Studio with passwords, MCP and Civitai on, whose stand-in accepts any key.
  func testAccount() throws {
    let given = ProcessInfo.processInfo.environment
    guard let password = given["PASSWORD"], let username = given["USERNAME"] else { throw XCTSkip("No account given") }
    app.launch()
    let server = app.textFields["server"]
    let gallery = app.descendants(matching: .any)["gallery"].firstMatch
    wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in server.exists || gallery.exists }, object: nil)], timeout: 20)
    if gallery.exists {
      openSettings()
      app.swipeUp()
      let out = app.buttons.matching(NSPredicate(format: "label IN {'Sign Out', 'Disconnect'}")).firstMatch
      XCTAssert(out.waitForExistence(timeout: 5))
      out.tap()
      XCTAssert(server.waitForExistence(timeout: 10))
    }
    connect(server)
    let name = app.textFields["Username"].firstMatch
    XCTAssert(name.waitForExistence(timeout: 10))
    name.tap()
    name.typeText(username)
    let secret = app.secureTextFields["Password"].firstMatch
    secret.tap()
    secret.typeText(password + "\n")
    XCTAssert(app.buttons["Library"].firstMatch.waitForExistence(timeout: 20))
    pause()
    openSettings()
    keep("account-\(username)-settings")
    tap("MCP")
    tap("New Token…")
    let label = app.alerts.textFields.firstMatch
    XCTAssert(label.waitForExistence(timeout: 5))
    label.typeText("Walk")
    app.alerts.buttons["Create Token"].firstMatch.tap()
    XCTAssert(app.staticTexts["Hidden Token"].firstMatch.waitForExistence(timeout: 10))
    keep("account-\(username)-token")
    tap("Done")
    pause()
    keep("account-\(username)-mcp")
    back()
    tap("Connections")
    // Connected already where the walk has been before.
    if app.buttons["Connect…"].firstMatch.waitForExistence(timeout: 5) {
      tap("Connect…")
      let key = app.alerts.secureTextFields.firstMatch
      XCTAssert(key.waitForExistence(timeout: 5))
      key.typeText("fixture")
      app.alerts.buttons["Connect"].firstMatch.tap()
    }
    XCTAssert(app.staticTexts["fixture-person"].firstMatch.waitForExistence(timeout: 10))
    keep("account-\(username)-connections")
    back()
    app.buttons.matching(NSPredicate(format: "label CONTAINS '127.0.0.1'")).firstMatch.tap()
    pause()
    keep("account-\(username)-account")
    app.swipeUp()
    keep("account-\(username)-sessions")
    app.buttons.matching(identifier: "Change…").firstMatch.tap()
    let current = app.secureTextFields["Current Password"].firstMatch
    XCTAssert(current.waitForExistence(timeout: 5))
    current.tap()
    current.typeText("wrong")
    for field in ["At least 8 characters", "Confirm New Password"] {
      let box = app.secureTextFields[field].firstMatch
      box.tap()
      box.typeText("not a password")
    }
    tap("Save")
    pause()
    keep("account-\(username)-refused")
    XCTAssert(current.exists, "A wrong password keeps the person signed in")
  }

  func testShares() {
    open("Library")
    tap("Share Links")
    let revoke = app.buttons["Revoke…"].firstMatch
    XCTAssert(revoke.waitForExistence(timeout: 10))
    keep("shares")
    let before = app.buttons.matching(identifier: "Revoke…").count
    tap("Update")
    pause()
    revoke.tap()
    tap("Revoke Link")
    pause()
    XCTAssertEqual(app.buttons.matching(identifier: "Revoke…").count, before - 1)
    keep("shares-after")
  }

  /// Scrolls the long lists, which a build with MEASURE counts the frames of.
  func testScrolling() {
    open("Library")
    tap("LoRAs")
    pause()
    for _ in 0..<4 { app.swipeUp(velocity: .fast) }
    for _ in 0..<4 { app.swipeDown(velocity: .fast) }
    pause()
    back()
    tap("Characters")
    pause()
    for _ in 0..<4 { app.swipeUp(velocity: .fast) }
    for _ in 0..<4 { app.swipeDown(velocity: .fast) }
    pause()
  }

  func testAdministration() {
    open("Settings")
    app.swipeUp()
    tap("Administration")
    XCTAssert(app.webViews.firstMatch.waitForExistence(timeout: 15))
    XCTAssert(app.webViews.buttons.firstMatch.waitForExistence(timeout: 20))
    pause()
    keep("administration")
  }

  // MARK: Getting about

  private func open(_ place: String) {
    app.launch()
    let server = app.textFields["server"]
    let gallery = app.descendants(matching: .any)["gallery"].firstMatch
    wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in server.exists || gallery.exists }, object: nil)], timeout: 20)
    if server.exists {
      connect(server)
      XCTAssert(gallery.waitForExistence(timeout: 20))
    }
    if place == "Settings" { return openSettings() }
    let tab = app.buttons[place].firstMatch
    XCTAssert(tab.waitForExistence(timeout: 5))
    tab.tap()
    pause()
  }

  private func connect(_ server: XCUIElement) {
    // The last address stays in the field.
    server.tap()
    let last = (server.value as? String) ?? ""
    let address = ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"
    server.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: last.count) + address + "\n")
  }

  /// The account button on an iPhone, behind the toolbar's overflow where an iPad has no room for it.
  private func openSettings() {
    let account = app.buttons["Account"].firstMatch
    if !account.waitForExistence(timeout: 5) { app.buttons["More"].firstMatch.tap() }
    tap("Account")
    let settings = app.buttons["Settings"].firstMatch
    if !settings.waitForExistence(timeout: 5) { account.tap() }
    tap("Settings")
    pause()
  }

  private func tap(_ label: String) {
    let button = app.buttons[label].firstMatch
    // Further down a list than larger text leaves room for.
    if !button.waitForExistence(timeout: 2) { app.swipeUp() }
    if !button.waitForExistence(timeout: 8) {
      keep("missing")
      XCTFail(label)
    }
    button.tap()
  }

  private func back() {
    let button = app.navigationBars.buttons.firstMatch
    XCTAssert(button.waitForExistence(timeout: 5), "Back")
    button.tap()
    pause()
  }

  private func pause() { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: 1) }

  private func keep(_ name: String) {
    guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
    try? app.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
  }
}
