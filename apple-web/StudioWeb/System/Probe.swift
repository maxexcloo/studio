#if DEBUG && (os(macOS) || targetEnvironment(simulator))
  import Foundation

  /// Runs what a script on the Mac leaves in `do.js`, in the folder `-probe` names, in the page, as nothing can tap a
  /// simulator from a terminal: `xcrun simctl spawn booted notifyutil -p com.excloo.studio.web.probe`. Its answer goes to `done.txt`.
  /// A first line the shell knows, such as `tab chat`, is the app's own instead. The Mac app, which is sandboxed, is
  /// given its own container's temporary folder.
  enum Probe {
    private static let folder = UserDefaults.standard.string(forKey: "probe").map { URL(filePath: $0) }

    static func listen(_ page: StudioPage, own: @escaping (String) -> String?) {
      guard folder != nil else { return }
      (Self.page, Self.own) = (page, own)
      let name = "com.excloo.studio.web.probe" as CFString
      CFNotificationCenterAddObserver(
        CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in Task { @MainActor in await Probe.run() } }, name, nil,
        .deliverImmediately)
    }
    private static weak var page: StudioPage?
    private static var own: (String) -> String? = { _ in nil }

    private static func run() async {
      guard let page, let folder, let text = try? String(contentsOf: folder.appending(path: "do.js"), encoding: .utf8) else { return }
      let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
      var answer = "\(page.phase) \(page.state)"
      if line.hasPrefix("press ") {
        let item = page.state.items.first { $0.label == line.dropFirst(6) }
        if let item { page.press(item) }
        answer = item == nil ? "none" : "ok"
      } else if let done = own(line) {
        answer = done
      } else if line != "state" {
        do { answer = "\(try await page.view.callAsyncJavaScript(text, contentWorld: .page) ?? "nil")" } catch { answer = "\(error)" }
      }
      try? answer.write(to: folder.appending(path: "done.txt"), atomically: true, encoding: .utf8)
    }
  }
#endif
