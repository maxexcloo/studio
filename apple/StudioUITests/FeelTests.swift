import XCTest

/// What the iPhone's search, refresh and tab bar do as they are used.
@MainActor
final class FeelTests: XCTestCase {
  private let app = XCUIApplication()

  private func pause(_ seconds: Double = 1) { _ = XCTWaiter.wait(for: [XCTestExpectation()], timeout: seconds) }
  private func keep(_ name: String) {
    if let folder = ProcessInfo.processInfo.environment["SHOTS"] {
      try? app.screenshot().pngRepresentation.write(to: URL(filePath: folder).appending(path: "\(name).png"))
    }
  }
  private func open() {
    app.launchArguments = ["-connect", ProcessInfo.processInfo.environment["SERVER"] ?? "http://127.0.0.1:8799"]
    app.launch()
    XCTAssert(app.collectionViews["gallery"].cells.firstMatch.waitForExistence(timeout: 40))
    pause(3)
  }

  func testSearch() {
    open()
    for place in ["Gallery", "Chat", "Browse", "Library", "Dream"] {
      let tab = app.tabBars.buttons[place].firstMatch
      guard tab.exists else { print("FEEL no tab \(place)"); continue }
      tab.tap()
      pause(2)
      let search = app.buttons["Search"].firstMatch
      let field = app.searchFields.firstMatch
      if search.exists { search.tap() } else if field.exists { field.tap() } else { print("FEEL no search \(place)"); continue }
      pause(2)
      keep("search-\(place)")
      print("FEEL \(place) open:", app.buttons.allElementsBoundByIndex.filter(\.isHittable).map { "\($0.label)@\(Int($0.frame.midX)),\(Int($0.frame.midY))" })
      let close = app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'Cancel'}")).firstMatch
      print("FEEL \(place) close exists \(close.exists) hittable \(close.exists && close.isHittable)")
      if close.exists { close.tap() }
      pause(2)
      keep("search-\(place)-closed")
      print("FEEL \(place) keyboard after close \(app.keyboards.count), field \(field.exists)")
    }
  }

  func testRefresh() {
    open()
    let grid = app.collectionViews["gallery"]
    let from = grid.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
    from.press(forDuration: 0, thenDragTo: grid.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)), withVelocity: 400, thenHoldForDuration: 1)
    pause(2)
  }

  /// Closing once words are in the field, the list has moved and an item was opened.
  func testSearchUsed() {
    open()
    let close = app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'Cancel'}")).firstMatch
    app.buttons["Search"].firstMatch.tap()
    pause(2)
    keep("used-open")
    app.typeText("fixture")
    pause(2)
    app.swipeUp()
    pause()
    keep("used-scrolled")
    app.collectionViews["gallery"].cells.element(boundBy: 6).tap()
    pause(2)
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    pause(2)
    keep("used-back")
    print("FEEL used: close exists \(close.exists) hittable \(close.exists && close.isHittable)")
    if close.exists { close.tap() }
    pause(2)
    keep("used-closed")
    print("FEEL used: field after \(app.searchFields.firstMatch.exists)")
  }

  func testBrowse() {
    open()
    app.tabBars.buttons["Browse"].firstMatch.tap()
    pause(3)
    keep("browse")
    for site in ["Civitai", "Reddit"] {
      let row = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", site)).firstMatch
      if row.exists { row.tap() }
      pause(4)
      keep("browse-\(site)")
      app.buttons["Search"].firstMatch.tap()
      pause(2)
      keep("browse-\(site)-search")
      let close = app.buttons.matching(NSPredicate(format: "label IN {'close', 'Close', 'Cancel'}")).firstMatch
      print("FEEL \(site) close exists \(close.exists) hittable \(close.exists && close.isHittable)")
      if close.exists { close.tap() }
      pause(2)
      keep("browse-\(site)-closed")
      print("FEEL \(site) field after \(app.searchFields.firstMatch.exists) keyboard \(app.keyboards.count)")
    }
  }

  /// Swiping from place to place, and back.
  func testSwiping() {
    open()
    for step in 1...3 { app.swipeLeft(); pause(1.5); keep("swipe-\(step)") }
    for step in 4...6 { app.swipeRight(); pause(1.5); keep("swipe-\(step)") }
  }

  func testCreate() {
    open()
    keep("bar-Gallery")
    for place in ["Dream", "Chat", "Library"] {
      app.tabBars.buttons[place].firstMatch.tap()
      pause(2)
      keep("bar-\(place)")
    }
    app.tabBars.buttons["Create"].firstMatch.tap()
    pause(2)
    keep("create")
  }

  func testViewer() {
    open()
    app.collectionViews["gallery"].cells.element(boundBy: 4).tap()
    pause(3)
    app.navigationBars.buttons["BackButton"].firstMatch.tap()
    pause(3)
    app.collectionViews["gallery"].cells.element(boundBy: 4).tap()
    pause(3)
    app.swipeDown(velocity: .fast)
    pause(3)
  }
}
