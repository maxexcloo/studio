import XCTest

/// Signing in by hand, against fixtures that ask for it: passwords at `TEST_RUNNER_PASSWORDS` with no account
/// yet, single sign-on at `TEST_RUNNER_SIGN_ON`.
@MainActor
final class SignInTests: XCTestCase {
  private let app = XCUIApplication()

  private func open(_ variable: String) throws {
    continueAfterFailure = false
    let server = try XCTUnwrap(ProcessInfo.processInfo.environment[variable].flatMap { $0.isEmpty ? nil : $0 }, "Set TEST_RUNNER_\(variable)")
    app.launchArguments = ["-forget", "YES"]
    app.launch()
    let field = app.textFields["server"]
    XCTAssert(field.waitForExistence(timeout: 10))
    field.tap()
    field.press(forDuration: 1)
    if app.menuItems["Select All"].waitForExistence(timeout: 1) { app.menuItems["Select All"].tap() }
    field.typeText(server + "\n")
  }

  func testSignsInWithAPassword() throws {
    try open("PASSWORDS")
    let name = app.textFields["Username"]
    XCTAssert(name.waitForExistence(timeout: 5))
    name.tap()
    name.typeText("fixture\n")
    let password = app.secureTextFields["Password"]
    password.tap()
    // iOS offers a password of its own in the keyboard's place, and drops what is typed until its close button,
    // which is outside the app's reach but by where it is, is pressed.
    if !app.keyboards.keys["q"].waitForExistence(timeout: 3) {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.925, dy: 0.597)).tap()
      XCTAssert(app.keyboards.keys["q"].waitForExistence(timeout: 3))
    }
    password.typeText("fixture-pass")
    let again = app.secureTextFields["Confirm Password"]
    if again.exists {
      again.tap()
      again.typeText("fixture-pass")
    }
    app.typeText("\n")
    XCTAssert(app.webViews.firstMatch.waitForExistence(timeout: 10))
  }

  func testSignsInWithSingleSignOn() throws {
    try open("SIGN_ON")
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let go = springboard.buttons["Continue"]
    if go.waitForExistence(timeout: 5) { go.tap() }
    XCTAssert(app.webViews.firstMatch.waitForExistence(timeout: 10))
  }
}
