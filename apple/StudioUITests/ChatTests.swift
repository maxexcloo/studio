import XCTest

/// Uses Chat against a Studio on `SERVER` with the fake Radiance.
@MainActor
final class ChatTests: XCTestCase {
  private let app = XCUIApplication()

  override func setUp() async throws { continueAfterFailure = false }

  func testReplies() {
    openChats()
    keep("chat-list")
    openChat("Every Kind of Reply")
    keep("chat-end")
    for at in 1...6 {
      app.scrollViews["messages"].swipeDown()
      pause()
      keep("chat-up-\(at)")
    }
  }

  func testSending() {
    openChats()
    app.buttons["New Chat"].firstMatch.tap()
    pause()
    keep("chat-new")
    send("fixture:reply A **bold** start")
    // A reply just written is a text view, whose words are its value.
    XCTAssert(app.textViews.matching(NSPredicate(format: "value == 'A bold start'")).firstMatch.waitForExistence(timeout: 10))
    pause()
    keep("chat-sent")
    send("fixture:hold Still writing")
    XCTAssert(app.buttons["Stop"].firstMatch.waitForExistence(timeout: 10))
    send("Then this")
    XCTAssert(app.buttons["Steer"].waitForExistence(timeout: 10))
    keep("chat-queued")
    app.buttons["Remove"].tap()
    app.buttons["Stop"].firstMatch.tap()
    XCTAssert(app.staticTexts["Stopped"].firstMatch.waitForExistence(timeout: 10))
    pause()
    keep("chat-stopped")
  }

  // MARK: Steps

  private func openChats() {
    app.launch()
    let server = app.textFields["server"]
    // A sidebar's rows are cells.
    let chat = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label == 'Chat' AND elementType IN %@", [XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.cell.rawValue])).firstMatch
    let first = NSPredicate { _, _ in server.exists || chat.exists }
    wait(for: [XCTNSPredicateExpectation(predicate: first, object: nil)], timeout: 20)
    if server.exists {
      server.tap()
      server.typeText((ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799") + "\n")
    }
    XCTAssert(chat.waitForExistence(timeout: 20))
    chat.tap()
    XCTAssert(app.descendants(matching: .any)["chats"].buttons.firstMatch.waitForExistence(timeout: 20))
    pause()
  }

  private func openChat(_ title: String) {
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    for _ in 0..<5 where !row.isHittable { app.descendants(matching: .any)["chats"].firstMatch.swipeUp(velocity: 500) }
    row.tap()
    XCTAssert(app.scrollViews["messages"].waitForExistence(timeout: 10))
    pause(2)
  }

  private func send(_ text: String) {
    let box = app.descendants(matching: .any)["message"].firstMatch
    box.tap()
    box.typeText(text)
    app.buttons["send"].tap()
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
