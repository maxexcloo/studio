import Observation
import StudioKit
import WebKit

/// Draws what the web app says for one platform: its bars, menus and questions.
protocol PageShell: AnyObject {
  func show(_ state: Host.State)
  func painted()
  func menu(_ menu: Host.Menu)
  func ask(_ question: Host.Question) async -> Bool
  func note(_ notice: Host.Notice)
  func save(_ file: URL)
  func answer(_ kind: StudioPage.Dialog, _ message: String, text: String) async -> String?
}

/// Studio's web app in one web view, which stays up for as long as someone is signed in.
@Observable
final class StudioPage: NSObject {
  enum Dialog { case alert, confirm, prompt }
  enum Phase: Equatable {
    case opening, shown
    /// It couldn't be opened, and why.
    case failed(offline: Bool)
  }

  let client: StudioClient
  private(set) var phase = Phase.opening
  private(set) var look = Look.kept
  private(set) var state = StudioPage.last
  /// Whether this server's web app says nothing to the app, being older than what it says: it then keeps its own
  /// bars, over the whole screen, and the app keeps to what needs no word from it.
  private(set) var plain = UserDefaults.standard.bool(forKey: "plain") {
    didSet { UserDefaults.standard.set(plain, forKey: "plain") }
  }
  /// Why the server isn't answering, once it has been a moment. What is open stays usable meanwhile.
  private(set) var lost: Host.Connection.Status?
  @ObservationIgnored private var losing: Task<Void, Never>?
  /// How much larger than drawn the page shows, for larger text.
  @ObservationIgnored private(set) var zoom = 1.0
  /// What a finger last touched that has a menu.
  @ObservationIgnored private(set) var touch: Host.Touch?
  @ObservationIgnored let view: StudioWebView
  @ObservationIgnored weak var shell: PageShell?
  @ObservationIgnored var ended: () -> Void = {}
  @ObservationIgnored private var pending: String?
  @ObservationIgnored private let store: UUID
  @ObservationIgnored private var address: NSKeyValueObservation?

  /// The bars as they last were, for a launch to draw at once.
  private static var last: Host.State {
    UserDefaults.standard.data(forKey: "state").flatMap { try? JSONDecoder().decode(Host.State.self, from: $0) } ?? Host.State()
  }
  /// The page as it last was, shown until the page itself has drawn, for each size and scheme it was seen at.
  nonisolated private static let pictures = URL.cachesDirectory.appending(path: "Pages")
  nonisolated static func picture(_ size: CGSize, dark: Bool) -> URL {
    pictures.appending(path: "\(Int(size.width))x\(Int(size.height))\(dark ? " dark" : "").jpg")
  }

  init(session: StudioSession) {
    client = StudioClient(session)
    store = Self.store(for: session.description)
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: store)
    configuration.applicationNameForUserAgent = "StudioWeb/1.0"
    #if DEBUG
      // `-plainly YES` has the web app take this for a browser, as one on an older server does.
      if UserDefaults.standard.bool(forKey: "plainly") { configuration.applicationNameForUserAgent = nil }
    #endif
    configuration.mediaTypesRequiringUserActionForPlayback = []
    #if os(iOS)
      configuration.allowsInlineMediaPlayback = true
      configuration.allowsPictureInPictureMediaPlayback = true
      configuration.dataDetectorTypes = []
    #endif
    configuration.preferences.isElementFullscreenEnabled = true
    view = StudioWebView(frame: .zero, configuration: configuration)
    super.init()
    let scripts = configuration.userContentController
    scripts.addUserScript(WKUserScript(source: Self.naming, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    scripts.addScriptMessageHandler(Bridge(self), contentWorld: .page, name: "studio")
    view.navigationDelegate = self
    view.uiDelegate = self
    view.allowsLinkPreview = false
    paint()
    // A web app that says nothing still shows its sign-in page once its session ends.
    address = view.observe(\.url) { [weak self] view, _ in
      MainActor.assumeIsolated { if view.url?.path() == "/sign-in" { self?.ended() } }
    }
    #if DEBUG
      view.isInspectable = true
    #endif
  }

  func start() {
    // Asked for while the web view's own store takes in the session.
    fetching = newest()
    Task {
      if let cookie = client.cookie {
        await view.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
      }
      load()
    }
  }

  /// Opens the server's own page where it answers at once, else the one kept on this device, whose scripts are kept
  /// beside it. A kept page whose parts have gone gives way to the server's.
  func load(kept: Bool = true) {
    phase = .opening
    overdue?.cancel()
    overdue = nil
    let newest = fetching ?? newest()
    fetching = nil
    guard kept, let shell = Document(at: Self.document) else {
      view.load(URLRequest(url: client.server.url.appending(path: place)))
      return
    }
    opened = nil
    Task {
      guard let next = await newest.value, next.body != opened?.body else { return }
      if phase == .opening { open(next) } else { outdated = true }
    }
    Task {
      try? await Task.sleep(for: .seconds(0.3))
      if opened == nil, phase == .opening { open(shell) }
    }
    // Kept here, it opens without its server, which it would then wait for without a word.
    Task {
      if let why = await unreachable(), phase == .opening { phase = .failed(offline: why.code == .notConnectedToInternet) }
    }
    overdue = Task {
      try? await Task.sleep(for: .seconds(6))
      if !Task.isCancelled, phase == .opening { load(kept: false) }
    }
  }
  @ObservationIgnored private var overdue: Task<Void, Never>?
  @ObservationIgnored private var fetching: Task<Document?, Never>?
  /// The document last opened here rather than by the web view.
  @ObservationIgnored private var opened: Document?

  private func open(_ document: Document) {
    opened = document
    let request = URLRequest(url: client.server.url.appending(path: place))
    let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: document.headers)!
    view.loadSimulatedRequest(request, response: response, responseData: document.body)
  }

  /// The page's own document, with the headers it came with.
  private struct Document: Codable {
    let headers: [String: String]
    let body: Data

    init?(at file: URL) {
      guard let data = try? Data(contentsOf: file), let kept = try? PropertyListDecoder().decode(Self.self, from: data) else { return nil }
      self = kept
    }

    init(headers: [String: String], body: Data) { (self.headers, self.body) = (headers, body) }
  }
  private static let document = URL.cachesDirectory.appending(path: "document.plist")

  /// The server's own document, kept for a launch without it.
  private func newest() -> Task<Document?, Never> {
    let address = client.server.url
    return Task {
      guard let (body, response) = try? await URLSession.shared.data(for: URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData)),
        let answer = response as? HTTPURLResponse, answer.statusCode == 200, answer.mimeType == "text/html"
      else { return nil }
      let headers = answer.allHeaderFields.reduce(into: [String: String]()) { kept, field in
        // The body is kept as decoded, so what described it on the way no longer holds.
        guard let name = field.key as? String, let value = field.value as? String,
          ["content-security-policy", "content-type", "permissions-policy", "referrer-policy"].contains(name.lowercased())
        else { return }
        kept[name] = value
      }
      let document = Document(headers: headers, body: body)
      try? PropertyListEncoder().encode(document).write(to: Self.document)
      return document
    }
  }

  /// A newer version came too late for this launch.
  @ObservationIgnored private var outdated = false

  /// Takes up a newer version while no one is looking, where nothing is open to lose.
  func renew() {
    guard outdated, phase == .shown, state.cover == .none, state.stack.isEmpty else { return }
    outdated = false
    load()
  }

  func reload() {
    place = view.url?.path() ?? place
    load()
  }

  /// Where it was left, as the web app's own address for it.
  private var place: String {
    get { UserDefaults.standard.string(forKey: "place") ?? "" }
    set { UserDefaults.standard.set(newValue, forKey: "place") }
  }

  /// Keeps where it is and how it looks for the next launch.
  func keep() {
    guard phase == .shown else { return }
    place = view.url?.path() ?? ""
    guard state.cover == .none, view.window != nil else { return }
    #if os(iOS)
      let file = Self.picture(view.bounds.size, dark: view.traitCollection.userInterfaceStyle == .dark)
      view.takeSnapshot(with: nil) { image, _ in
        guard let image else { return }
        Task.detached {
          try? FileManager.default.createDirectory(at: Self.pictures, withIntermediateDirectories: true)
          try? image.jpegData(compressionQuality: 0.7)?.write(to: file, options: .completeFileProtection)
        }
      }
    #endif
  }

  /// Why the server can't be reached, where it can't.
  func unreachable() async -> URLError? {
    let ping = URLRequest(url: client.server.url.appending(path: "api/ping"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
    do {
      let answer = try await URLSession.shared.data(for: ping).1 as? HTTPURLResponse
      return answer?.statusCode == 200 ? nil : URLError(.badServerResponse)
    } catch { return error as? URLError ?? URLError(.unknown) }
  }

  func forget() async {
    for key in ["place", "plain", "state", "theme"] { UserDefaults.standard.removeObject(forKey: key) }
    for file in [Self.document, Self.pictures] { try? FileManager.default.removeItem(at: file) }
    view.removeFromSuperview()
    view.configuration.userContentController.removeAllScriptMessageHandlers()
    await view.configuration.websiteDataStore.removeData(
      ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
  }

  /// A store for each account, so one's pages are never another's.
  private static func store(for account: String) -> UUID {
    let key = "store \(account)"
    if let kept = UserDefaults.standard.string(forKey: key).flatMap(UUID.init) { return kept }
    let made = UUID()
    UserDefaults.standard.set(made.uuidString, forKey: key)
    return made
  }

  // MARK: What the shell asks of the page

  func press(_ item: Host.Item) { call("press", item.id) }
  func press(_ id: String) { call("press", id) }
  func search(_ id: String, _ text: String) { call("search", id, text) }
  func go(to place: String) { call("place", place) }
  func open(_ path: String) {
    guard phase == .shown else { return pending = path }
    guard plain else { return call("open", path) }
    if let url = URL(string: path, relativeTo: client.server.url) { view.load(URLRequest(url: url)) }
  }
  func back() { call("back") }
  func act() { call("act") }
  func refresh() { call("state") }
  func pick(_ menu: String, _ row: Int) { call("pick", menu, row) }
  func rows(of menu: String) async -> [Host.Row] { await rows("menu", [menu]) }
  /// The menu for what is held.
  func held() async -> Host.Held? {
    let answer = try? await view.callAsyncJavaScript("return JSON.stringify(await studioHost.hold())", contentWorld: .page)
    let held = (answer as? String).flatMap { try? JSONDecoder().decode(Host.Held.self, from: Data($0.utf8)) }
    return held.map { Host.Held(id: $0.id, rows: Standard.arranged($0.rows)) }
  }
  func rows(of menu: String, under row: Int) async -> [Host.Row] { await rows("rows", [menu, row]) }

  private func rows(_ name: String, _ arguments: [Any]) async -> [Host.Row] {
    let answer = try? await view.callAsyncJavaScript(
      "return JSON.stringify((await studioHost[name](...values)) ?? [])", arguments: ["name": name, "values": arguments],
      contentWorld: .page)
    guard let text = answer as? String else { return [] }
    return Standard.arranged((try? JSONDecoder().decode([Host.Row].self, from: Data(text.utf8))) ?? [])
  }

  private func call(_ name: String, _ arguments: Any...) {
    view.callAsyncJavaScript(
      "studioHost[name](...values)", arguments: ["name": name, "values": arguments], in: nil, in: .page)
  }

  /// How far the bars reach in, which the page keeps clear of from its first paint on.
  func inset(top: CGFloat, tabs: CGFloat, zoom: Double = 1) {
    if self.zoom != zoom {
      self.zoom = zoom
      view.pageZoom = zoom
    }
    let style = "--app-top:\((top / zoom).rounded())px;--app-tabs:\((tabs / zoom).rounded())px"
    guard style != insets else { return }
    insets = style
    let source = """
      for (const set of "\(style)".split(";")) {
        const [name, value] = set.split(":");
        document.documentElement.style.setProperty(name, value);
      }
      """
    let scripts = view.configuration.userContentController
    scripts.removeAllUserScripts()
    for text in [Self.naming, source] {
      scripts.addUserScript(WKUserScript(source: text, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    view.evaluateJavaScript(source)
  }
  @ObservationIgnored private var insets = ""

  /// Where something the page says is, in the web view.
  func points(_ rect: Host.Rect) -> CGRect { rect.cg.applying(CGAffineTransform(scaleX: zoom, y: zoom)) }

  /// Opens a part of Studio by its address there or `studio-web://` and its path.
  func follow(_ url: URL) {
    if url.scheme == "studio-web" {
      open("/" + [url.host(), url.path().split(separator: "/").joined(separator: "/")].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: "/"))
    } else if client.server.owns(url) {
      open(url.path() + (url.query().map { "?\($0)" } ?? ""))
    }
  }

  // MARK: What the page says

  fileprivate func hear(_ type: String, _ body: Any) async -> Any? {
    switch type {
    case "state":
      guard let next = Host.decode(Host.State.self, body) else { break }
      if plain { plain = false }
      state = next
      #if os(macOS)
        // Quitting doesn't go to the background first.
        place = view.url?.path() ?? place
      #endif
      UserDefaults.standard.set(try? JSONEncoder().encode(next), forKey: "state")
      shell?.show(next)
    case "theme":
      guard let theme = Host.decode(Host.Theme.self, body) else { break }
      UserDefaults.standard.set(try? JSONEncoder().encode(theme), forKey: "theme")
      look = Look(theme)
      paint()
    case "plain":
      plain = true
      state = Host.State()
      shown()
    case "ready": shown()
    case "stale": if phase == .opening, overdue != nil { load(kept: false) }
    case "painted": shell?.painted()
    case "menu":
      if let menu = Host.decode(Host.Menu.self, body) {
        shell?.menu(Host.Menu(id: menu.id, rect: menu.rect, rows: Standard.arranged(menu.rows)))
      }
    case "ask": if let question = Host.decode(Host.Question.self, body) { return await shell?.ask(question) ?? false }
    case "notice":
      // While the server is gone, that it couldn't refresh goes without saying.
      if let notice = Host.decode(Host.Notice.self, body), lost == nil || notice.id != "refresh-failed" { shell?.note(notice) }
    case "connection": if let connection = Host.decode(Host.Connection.self, body) { heard(connection.status) }
    case "touch": touch = Host.decode(Host.Touch.self, body)
    case "signedOut": ended()
    default: break
    }
    return nil
  }

  /// A drop shorter than a moment, as when waking, isn't worth a word.
  private func heard(_ status: Host.Connection.Status) {
    losing?.cancel()
    guard status != .live else { return lost = nil }
    if lost != nil { return lost = status }
    losing = Task {
      try? await Task.sleep(for: .seconds(2))
      if !Task.isCancelled { lost = status }
    }
  }

  private func shown() {
    phase = .shown
    overdue?.cancel()
    // Its pictures have come by then, for a launch after one that never went to the background.
    Task {
      try? await Task.sleep(for: .seconds(3))
      keep()
    }
    if let path = pending { open(path) }
    pending = nil
  }

  private func paint() {
    view.underPageBackgroundColor = look.background
    #if os(iOS)
      view.isOpaque = false
      view.backgroundColor = look.background
      view.scrollView.backgroundColor = look.background
    #endif
  }

  /// Remembers what a page's download links call their files, which a navigation doesn't say.
  private static let naming = """
    (() => {
      // A kept page whose own scripts have gone from the server.
      addEventListener("error", (event) => {
        if (event.target.matches?.('script[src], link:is([rel="modulepreload"], [rel="stylesheet"])'))
          webkit.messageHandlers.studio.postMessage({ type: "stale" });
      }, true);
      // The app stands for an installed one, so nothing offers to install it.
      Object.defineProperty(navigator, "standalone", { value: true });
      addEventListener("DOMContentLoaded", () => {
        if (!document.documentElement.hasAttribute("data-hosted")) webkit.messageHandlers.studio.postMessage({ type: "plain" });
      });
      window.studioDownloads = {};
      const keep = (link) => { if (link?.download) window.studioDownloads[link.href] = link.download; };
      addEventListener("click", (event) => keep(event.target.closest?.("a[download]")), true);
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { keep(this); return click.call(this); };
    })();
    """
}

/// Holds the page weakly, as the web view it belongs to holds its handlers.
private final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
  weak var page: StudioPage?
  init(_ page: StudioPage) { self.page = page }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) async -> (Any?, String?) {
    guard message.frameInfo.isMainFrame, let sent = message.body as? [String: Any], let type = sent["type"] as? String else {
      return (nil, nil)
    }
    return (await page?.hear(type, sent["body"] ?? [:]), nil)
  }
}

extension StudioPage: WKNavigationDelegate {
  func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    guard let url = action.request.url else { return .cancel }
    if action.shouldPerformDownload {
      fetch(url, named: nil)
      return .cancel
    }
    guard ["http", "https"].contains(url.scheme) else {
      if ["about", "blob", "data"].contains(url.scheme) { return .allow }
      openOutside(url)
      return .cancel
    }
    guard client.server.owns(url) else {
      // A frame may show another site, though not another service on Studio's host: cookies ignore ports,
      // so it would be sent the session. A link or redirect to either opens outside.
      if let target = action.targetFrame, !target.isMainFrame {
        return url.host() == client.server.url.host() ? .cancel : .allow
      }
      openOutside(url)
      return .cancel
    }
    if action.targetFrame == nil {
      open(url.path() + (url.query().map { "?\($0)" } ?? ""))
      return .cancel
    }
    return .allow
  }

  func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
    let answer = response.response as? HTTPURLResponse
    if answer?.value(forHTTPHeaderField: "Content-Disposition")?.hasPrefix("attachment") == true, let url = answer?.url {
      fetch(url, named: response.response.suggestedFilename)
      return .cancel
    }
    if response.isForMainFrame, let status = answer?.statusCode, status >= 500 {
      phase = .failed(offline: false)
      return .cancel
    }
    return .allow
  }

  func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    let code = (error as? URLError)?.code
    if code == .cancelled || (error as NSError).domain == "WebKitErrorDomain" { return }
    phase = .failed(offline: code == .notConnectedToInternet)
  }

  func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
    place = web.url?.path() ?? place
    load()
  }

  private func openOutside(_ url: URL) {
    #if os(iOS)
      UIApplication.shared.open(url)
    #else
      NSWorkspace.shared.open(url)
    #endif
  }

  private func fetch(_ url: URL, named name: String?) {
    guard url.scheme == "blob" || client.server.owns(url) else { return openOutside(url) }
    Task { await download(url, named: name) }
  }

  private func download(_ url: URL, named name: String?) async {
    do {
      let given = try? await view.callAsyncJavaScript(
        "return window.studioDownloads?.[url] ?? null", arguments: ["url": url.absoluteString], contentWorld: .page) as? String
      var suggested = name ?? (given?.isEmpty == false ? given?.replacing("/", with: "_") : nil)
      let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      if url.scheme == "blob" {
        // Made by the page and only readable in it.
        let read = """
          const blob = await (await fetch(url)).blob();
          return await new Promise((done) => {
            const reader = new FileReader();
            reader.onload = () => done(reader.result.split(",")[1]);
            reader.readAsDataURL(blob);
          });
          """
        guard let text = try await view.callAsyncJavaScript(read, arguments: ["url": url.absoluteString], contentWorld: .page) as? String,
          let data = Data(base64Encoded: text)
        else { throw StudioError.unreachable }
        let file = folder.appending(path: suggested ?? "Studio Download")
        try data.write(to: file)
        shell?.save(file)
      } else {
        let saved = try await client.download(from: url)
        suggested = suggested ?? saved.name
        let file = folder.appending(path: suggested ?? "Studio Download")
        try FileManager.default.moveItem(at: saved.file, to: file)
        shell?.save(file)
      }
    } catch {
      shell?.note(Host.Notice(id: "download", message: "Couldn't download the file.", kind: "error"))
    }
  }
}

extension StudioPage: WKUIDelegate {
  func webView(_ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
    _ = await shell?.answer(.alert, message, text: "")
  }

  func webView(_ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
    await shell?.answer(.confirm, message, text: "") != nil
  }

  func webView(
    _ web: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo
  ) async -> String? {
    await shell?.answer(.prompt, prompt, text: defaultText ?? "")
  }

  func webView(
    _ web: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType
  ) async -> WKPermissionDecision {
    frame.isMainFrame ? .grant : .deny
  }

  #if os(macOS)
    func webView(
      _ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo
    ) async -> [URL]? {
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = parameters.allowsMultipleSelection
      panel.canChooseDirectories = parameters.allowsDirectories
      return await panel.begin() == .OK ? panel.urls : nil
    }
  #endif
}

/// The web view itself: the bars over it are the page's business, so WebKit hears only of the device's own edges.
final class StudioWebView: WKWebView {
  #if os(iOS)
    override var safeAreaInsets: UIEdgeInsets { window?.safeAreaInsets ?? super.safeAreaInsets }
    /// Studio's composers sit on the keyboard, with no row of form buttons between.
    override var inputAccessoryView: UIView? { nil }
  #endif
}
