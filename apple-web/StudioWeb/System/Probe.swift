#if DEBUG && os(iOS) && targetEnvironment(simulator)
  import UIKit

  /// Runs what a script on the Mac leaves in `do.js`, in the folder `-probe` names, in the page, as nothing can tap a
  /// simulator from a terminal: `xcrun simctl spawn booted notifyutil -p com.excloo.studio.web.probe`. Its answer goes to `done.txt`.
  /// A first line of `tab chat`, `back` or `press Label` is the app's own instead.
  enum Probe {
    private static let folder = UserDefaults.standard.string(forKey: "probe").map { URL(filePath: $0) }

    static func listen(_ shell: TabsController) {
      guard folder != nil else { return }
      Self.shell = shell
      let name = "com.excloo.studio.web.probe" as CFString
      CFNotificationCenterAddObserver(
        CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in Task { @MainActor in await Probe.run() } }, name, nil,
        .deliverImmediately)
    }
    private static weak var shell: TabsController?

    private static func run() async {
      guard let shell, let folder, let text = try? String(contentsOf: folder.appending(path: "do.js"), encoding: .utf8) else { return }
      let words = text.split(separator: " ", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      var answer = "ok"
      switch words.first {
      case "tab": shell.select(words[1])
      case "back": (shell.selectedTab?.viewController as? UINavigationController)?.popViewController(animated: true)
      case "views":
        var view: UIView? = shell.page.view
        answer = "\(shell.page.phase) \(shell.state)\n"
        while let next = view {
          answer += "\(type(of: next)) \(next.frame) \(next.alpha) \(next.isHidden) \(next.next.map { "\(type(of: $0))" } ?? "")\n"
          view = next.superview
        }
      case "press":
        if let item = shell.page.state.items.first(where: { $0.label == words[1] }) { shell.page.press(item) } else { answer = "none" }
      default:
        do { answer = "\(try await shell.page.view.callAsyncJavaScript(text, contentWorld: .page) ?? "nil")" } catch { answer = "\(error)" }
      }
      try? answer.write(to: folder.appending(path: "done.txt"), atomically: true, encoding: .utf8)
    }
  }
#endif
