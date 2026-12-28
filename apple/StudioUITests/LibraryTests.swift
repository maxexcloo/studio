import UIKit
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
    // Create is a tab too, so the wizard's own is found in its bar.
    let create = app.navigationBars.buttons["Create"].firstMatch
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
    choose("Mara")
    tap("Edit")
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

  /// A character's picture from Photos and from Files, and what the bar does with a character.
  func testCharacterWork() {
    open("Library")
    tap("Characters")
    tap("New Character")
    pause()
    for way in ["From Photos…", "From Files…"] {
      tap("Upload Picture")
      tap(way)
      pause(3)
      keep(way == "From Photos…" ? "upload-photos" : "upload-files")
      if way == "From Photos…" {
        app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo,'")).firstMatch.tap()
      } else {
        let file = app.cells.matching(NSPredicate(format: "label CONTAINS 'walk'")).firstMatch
        if !file.exists, app.buttons["Browse"].exists { last("Browse").tap() }
        let here = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'On My'")).firstMatch
        if !file.waitForExistence(timeout: 3), here.exists { here.tap() }
        // A new simulator has nothing in Files.
        guard file.waitForExistence(timeout: 5) else {
          last("Cancel").tap()
          pause()
          continue
        }
        file.tap()
      }
      let gone = app.buttons["Remove Picture"].firstMatch
      XCTAssert(gone.waitForExistence(timeout: 15), way)
      keep(way == "From Photos…" ? "uploaded-photo" : "uploaded-file")
      gone.tap()
    }
    app.buttons["Cancel"].firstMatch.tap()
    pause()
    choose("Mara")
    tap("New Storyboard")
    pause(2)
    keep("character-storyboard")
    XCTAssertFalse(app.navigationBars["Characters"].exists)
    back()
    choose("Otis")
    // In it already where the walk has been before.
    if !app.buttons["In Taste Cast"].exists { tap("Add to Taste Cast") }
    XCTAssert(app.buttons["In Taste Cast"].waitForExistence(timeout: 5))
    choose("June")
    confirm("Delete") {
      app.buttons["Delete"].firstMatch.tap()
      pause()
      keep("character-delete")
    }
    pause(2)
    XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'June'")).firstMatch.exists)
  }

  /// A picture dragged from Files beside Studio, for an iPad set to Windowed Apps.
  func testDragging() throws {
    guard ProcessInfo.processInfo.environment["DRAGGING"] != nil else { throw XCTSkip("Needs a picture named walk in Files") }
    let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
    settings.launch()
    let page = settings.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Multitasking'")).firstMatch
    guard page.waitForExistence(timeout: 10) else { throw XCTSkip("Only an iPad shows two apps") }
    page.tap()
    pause()
    keep("drag-settings")
    settings.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Windowed'")).firstMatch.tap()
    pause()
    settings.terminate()
    open("Library")
    tap("Characters")
    tap("New Character")
    pause()
    let files = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
    files.activate()
    pause(3)
    keep("drag-files")
    let window = files.windows.firstMatch
    let corner = window.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 1)).withOffset(CGVector(dx: -4, dy: -4))
    corner.press(forDuration: 0.3, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.6)))
    pause(2)
    keep("drag-beside")
    let file = files.cells.matching(NSPredicate(format: "label CONTAINS 'walk'")).firstMatch
    if !file.exists { files.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'On My'")).firstMatch.tap() }
    XCTAssert(file.waitForExistence(timeout: 5))
    let target = app.buttons["Upload Picture"].firstMatch
    file.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).press(
      forDuration: 1.2, thenDragTo: target.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)), withVelocity: .slow,
      thenHoldForDuration: 1)
    keep("drag-dropped")
    XCTAssert(app.buttons["Remove Picture"].firstMatch.waitForExistence(timeout: 15))
    keep("drag-uploaded")
  }

  /// A collection and a stack deleted, the stack brought back, and an item's link made and revoked.
  func testDeleting() {
    open("Library")
    tap("Edit")
    let before = app.buttons.matching(identifier: "Delete…").count
    app.buttons.matching(identifier: "Delete…").element(boundBy: 1).tap()
    pause()
    last("Delete").tap()
    pause(2)
    XCTAssertEqual(app.buttons.matching(identifier: "Delete…").count, before - 1)
    app.swipeDown()
    tap("Stacks")
    XCTAssert(app.staticTexts["Painted"].firstMatch.waitForExistence(timeout: 5))
    last("Delete").tap()
    let undo = app.buttons["Undo"].firstMatch
    XCTAssert(undo.waitForExistence(timeout: 4))
    keep("stack-deleted")
    undo.tap()
    pause()
    XCTAssert(app.staticTexts["Painted"].firstMatch.exists)
    open("Gallery")
    app.collectionViews["gallery"].cells.element(boundBy: 2).tap()
    tap("More")
    tap("Share Links")
    tap("New Link")
    let revoke = app.buttons["Revoke Link…"].firstMatch
    XCTAssert(revoke.waitForExistence(timeout: 10))
    keep("item-links")
    tap("Copy Link")
    revoke.tap()
    tap("Revoke Link")
    pause(2)
    XCTAssertFalse(app.buttons["Revoke Link…"].exists)
  }

  /// Rows leave and return at once where Reduce Motion is on.
  func testReducedMotion() throws {
    guard UIAccessibility.isReduceMotionEnabled else { throw XCTSkip("Reduce Motion is off") }
    open("Library")
    tap("Stacks")
    XCTAssert(app.staticTexts["Painted"].firstMatch.waitForExistence(timeout: 5))
    pause()
    last("Delete").tap()
    let undo = app.buttons["Undo"].firstMatch
    XCTAssert(undo.waitForExistence(timeout: 4))
    keep("calm-deleted")
    undo.tap()
    XCTAssert(app.staticTexts["Painted"].firstMatch.waitForExistence(timeout: 4))
    pause()
    keep("calm-restored")
  }

  /// Apple's own check of names, touch areas and text sizes on each screen.
  func testAccessibility() throws {
    continueAfterFailure = true
    func check(_ name: String) throws {
      pause(2)
      try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .trait, .elementDetection, .textClipped]) { issue in
        print("LS \(name): \(issue.compactDescription) — \(issue.element?.label ?? "?") \(issue.element?.frame ?? .zero)")
        return true
      }
    }
    open("Library")
    try check("library")
    for list in ["Models", "LoRAs", "Stacks", "Share Links"] {
      tap(list)
      try check(list)
      if list == "LoRAs" {
        app.staticTexts["Analogue Film"].firstMatch.tap()
        try check("LoRA")
        back()
      }
      back()
    }
    tap("Characters")
    try check("characters")
    tap("New Character")
    try check("wizard start")
    tap("Pictures")
    try check("wizard pictures")
    tap("Cancel")
    open("Settings")
    try check("settings")
    for page in ["Appearance", "Models", "Stats"] {
      app.collectionViews.buttons[page].firstMatch.tap()
      try check(page)
      back()
    }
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
    let shared = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Chat · Shared '")).firstMatch
    XCTAssert(shared.waitForExistence(timeout: 10))
    shared.tap()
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
      if page == "Appearance" {
        // The main buttons follow a chosen accent.
        tap("Orange")
        pause(2)
        keep("accent-orange-buttons")
        app.buttons["Create"].firstMatch.tap()
        pause()
        keep("accent-orange")
        app.launch()
        openSettings()
        app.collectionViews.buttons[page].firstMatch.tap()
        tap("System")
        pause()
      }
      back()
    }
    app.swipeDown()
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
    createToken("account-\(username)-token")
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

  /// A token rotated and revoked, another device signed out, the gallery exported and the password changed.
  func testAccountWork() throws {
    guard let password = ProcessInfo.processInfo.environment["PASSWORD"] else { throw XCTSkip("No account given") }
    open("Settings")
    tap("MCP")
    createToken("token-new")
    pause()
    keep("tokens")
    let tokens = app.buttons.matching(identifier: "Revoke…").count
    tap("Rotate…")
    tap("Rotate")
    XCTAssert(app.staticTexts["Hidden Token"].firstMatch.waitForExistence(timeout: 10))
    tap("Done")
    pause()
    tap("Revoke…")
    tap("Revoke")
    pause(2)
    XCTAssertEqual(app.buttons.matching(identifier: "Revoke…").count, tokens - 1)
    back()
    app.buttons.matching(NSPredicate(format: "label CONTAINS '127.0.0.1'")).firstMatch.tap()
    pause(2)
    app.swipeUp()
    let out = app.buttons.matching(identifier: "Sign Out")
    let devices = out.count
    XCTAssertGreaterThan(devices, 1)
    keep("devices")
    confirm("Sign Out") { out.element(boundBy: 1).tap() }
    pause(2)
    XCTAssertEqual(out.count, devices - 1)
    tap("Change…")
    for (field, words) in [
      ("Current Password", password), ("At least 8 characters", password + "x"), ("Confirm New Password", password + "x"),
    ] {
      let box = app.secureTextFields[field].firstMatch
      XCTAssert(box.waitForExistence(timeout: 5))
      box.tap()
      box.typeText(words)
    }
    tap("Save")
    pause(2)
    XCTAssertFalse(app.secureTextFields["Current Password"].exists)
    app.swipeUp()
    tap("Export Gallery")
    pause(4)
    keep("export")
    let save = app.buttons.matching(NSPredicate(format: "label IN {'Move', 'Save', 'Export'}")).firstMatch
    XCTAssert(save.waitForExistence(timeout: 10))
  }

  func testShares() {
    open("Library")
    tap("Share Links")
    let links = app.buttons.matching(NSPredicate(format: "label CONTAINS ' · Shared '"))
    let chat = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Chat · Shared '")).firstMatch
    XCTAssert(chat.waitForExistence(timeout: 10))
    keep("shares")
    let before = links.count
    chat.press(forDuration: 1)
    tap("Update Link")
    pause()
    chat.press(forDuration: 1)
    tap("Revoke Link…")
    tap("Revoke Link")
    pause()
    XCTAssertEqual(links.count, before - 1)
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
      signIn()
      XCTAssert(gallery.waitForExistence(timeout: 20))
    }
    if place == "Settings" { return openSettings() }
    let tab = app.buttons[place].firstMatch
    XCTAssert(tab.waitForExistence(timeout: 5))
    tab.tap()
    pause()
  }

  /// Signs in where the server asks for a password.
  private func signIn() {
    let given = ProcessInfo.processInfo.environment
    let name = app.textFields["Username"].firstMatch
    guard let password = given["PASSWORD"], let username = given["USERNAME"], name.waitForExistence(timeout: 6) else { return }
    name.tap()
    name.typeText(username)
    let secret = app.secureTextFields["Password"].firstMatch
    secret.tap()
    secret.typeText(password + "\n")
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

  private func createToken(_ shot: String) {
    tap("New Token…")
    let label = app.alerts.textFields.firstMatch
    XCTAssert(label.waitForExistence(timeout: 5))
    label.typeText("Walk")
    app.alerts.buttons["Create Token"].firstMatch.tap()
    XCTAssert(app.staticTexts["Hidden Token"].firstMatch.waitForExistence(timeout: 10))
    keep(shot)
    tap("Done")
  }

  private func back() {
    let button = app.navigationBars.buttons.firstMatch
    XCTAssert(button.waitForExistence(timeout: 5), "Back")
    button.tap()
    pause()
  }

  private func pause(_ seconds: Double = 1) { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: seconds) }

  /// The last button of a name, such as a dialog's over the one that asked it.
  private func last(_ label: String) -> XCUIElement {
    let all = app.buttons.matching(identifier: label)
    return all.element(boundBy: max(0, all.count - 1))
  }

  /// Presses a dialog's own button, which wasn't there before `asking` opened it.
  private func confirm(_ label: String, asking: () -> Void) {
    let all = app.buttons.matching(identifier: label)
    let before = all.allElementsBoundByIndex.map(\.frame)
    asking()
    pause()
    (all.allElementsBoundByIndex.first { !before.contains($0.frame) } ?? last(label)).tap()
  }

  /// Chooses a character for the bar, unless it already is.
  private func choose(_ name: String) {
    let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    XCTAssert(card.waitForExistence(timeout: 10))
    if !card.isSelected { card.tap() }
    pause()
  }

  private func keep(_ name: String) {
    guard let folder = ProcessInfo.processInfo.environment["SHOTS"] else { return }
    try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
  }
}
