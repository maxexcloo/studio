import StudioKit
import SwiftUI
import WebKit

/// One of Studio's own web pages, signed in as the app is.
struct StudioWebView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  let page: WebPage
  var query: [URLQueryItem] = []

  @State private var web: WebPageController?
  @State private var answer = ""

  var body: some View {
    Group {
      if let web {
        WebView(web.page)
          .overlay { standIn(web) }
          .webViewBackForwardNavigationGestures(.disabled)
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .navigationTitle(page.title)
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarVisibility(.hidden, for: .tabBar)
    #endif
    .toolbar {
      ToolbarItem {
        Button("Reload", systemImage: "arrow.clockwise") { web?.load() }
          .keyboardShortcut("r")
          .disabled(web == nil)
      }
    }
    .task {
      guard web == nil else { return }
      let made = await WebPageController(client: session.account.client, server: session.account.session.server, path: page.rawValue, query: query)
      made.follow = { openURL($0) }
      made.report = { session.problem = $0 }
      web = made
      made.load()
    }
    .onChange(of: web?.page.url) { leave() }
    .onAppear { router.immersed = true }
    .onDisappear {
      router.immersed = false
      web?.settle()
    }
    .modifier(WebAsking(web: web, answer: $answer))
  }

  @ViewBuilder private func standIn(_ web: WebPageController) -> some View {
    if let failure = web.failure {
      LoadFailure(message: failure) { web.load() }.background(.background)
    } else if !web.shown {
      ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(.background)
    }
  }

  /// A link in the page to a part of Studio the app has opens there.
  private func leave() {
    guard let path = web?.page.url?.path(), let route = Self.route(path) else { return }
    dismiss()
    if session.offers(route) { router.follow(route) }
  }

  private static func route(_ path: String) -> Route? {
    let parts = path.split(separator: "/").map(String.init)
    switch parts.first {
    case nil, "images": return .gallery(GalleryQuery())
    case "videos": return .gallery(GalleryQuery(kind: .video))
    case "audio": return .gallery(GalleryQuery(kind: .audio))
    case "settings" where parts.count > 1 && parts[1] == "notifications": return .notifications
    case "settings": return parts.count > 1 ? SettingsPage(rawValue: parts[1]).map(Route.settingsPage) ?? .settings : .settings
    case "chat": return .chats
    case "dream": return .dream
    case "compare": return .comparisons
    case "storyboard": return .storyboards
    case "browse": return .browse
    default: return nil
    }
  }
}

extension WebPage {
  var title: String {
    switch self {
    case .administration: "Administration"
    case .setup: "Set Up Studio"
    case .models: "Models"
    case .loras: "LoRAs"
    case .templates: "Templates"
    case .files: "Files"
    case .workers: "Workers"
    }
  }
}

extension WebPage {
  var symbol: String {
    switch self {
    case .administration: "gearshape.2"
    case .setup: "wand.and.stars"
    case .models: LibraryList.models.symbol
    case .loras: LibraryList.loras.symbol
    case .templates: "doc.text"
    case .files: "externaldrive"
    case .workers: "server.rack"
    }
  }
}

/// What a page asks of the person: its dialogs, its file pickers and where its downloads go.
private struct WebAsking: ViewModifier {
  let web: WebPageController?
  @Binding var answer: String

  func body(content: Content) -> some View {
    content
      .alert(
        web?.question?.message ?? "", isPresented: Binding { web?.question != nil } set: { if !$0 { web?.answer(nil) } },
        presenting: web?.question
      ) { question in
        if question.kind == .prompt { TextField("", text: $answer) }
        if question.kind != .alert { Button("Cancel", role: .cancel) { web?.answer(nil) } }
        Button("OK") { web?.answer(answer) }
      }
      .onChange(of: web?.question?.id) { answer = web?.question?.text ?? "" }
      .fileImporter(
        isPresented: Binding { web?.picking != nil } set: { if !$0 { web?.pickerClosed() } }, allowedContentTypes: [.item],
        allowsMultipleSelection: web?.picking?.several ?? false
      ) { result in
        web?.pick((try? result.get()) ?? [])
      } onCancellation: {
        web?.pick([])
      }
      .fileMover(isPresented: Binding { web?.downloaded != nil } set: { if !$0 { web?.downloaded = nil } }, file: web?.downloaded?.url) {
        _ in
      }
  }
}

/// A web page holding the app's session as its cookie, in a store of its own that nothing keeps.
@Observable
final class WebPageController {
  struct Question: Identifiable {
    enum Kind { case alert, confirm, prompt }
    let id = UUID()
    let kind: Kind
    let message: String
    var text = ""
    let reply: (String?) -> Void
  }

  struct Picking {
    let several: Bool
    let reply: ([URL]) -> Void
  }

  let page: WebKit.WebPage
  /// Whether the page has drawn anything yet.
  private(set) var shown = false
  private(set) var failure: String?
  private(set) var question: Question?
  private(set) var picking: Picking?
  var downloaded: ExportedFile?
  @ObservationIgnored var follow: (URL) -> Void = { _ in }
  @ObservationIgnored var report: (String) -> Void = { _ in }

  @ObservationIgnored private let client: StudioClient
  @ObservationIgnored private let address: URL

  init(client: StudioClient, server: StudioServer, path: String, query: [URLQueryItem]) async {
    self.client = client
    let plain = server.url.appending(path: path)
    address = query.isEmpty ? plain : plain.appending(queryItems: query)
    var configuration = WebKit.WebPage.Configuration()
    configuration.websiteDataStore = .nonPersistent()
    // Studio's pages fill the screen for it, without the web app around them.
    configuration.applicationNameForUserAgent = "StudioApp/1.0"
    if let cookie = client.cookie {
      await configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
    }
    configuration.userContentController.addUserScript(
      WKUserScript(source: Self.naming, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let delegate = Delegate()
    page = WebKit.WebPage(configuration: configuration, navigationDecider: delegate, dialogPresenter: delegate)
    delegate.controller = self
  }

  /// Remembers what a page's download links call their files, which a navigation doesn't say.
  private static let naming = """
    (() => {
      window.studioDownloads = {};
      const keep = (link) => { if (link?.download) window.studioDownloads[link.href] = link.download; };
      addEventListener("click", (event) => keep(event.target.closest?.("a[download]")), true);
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { keep(this); return click.call(this); };
    })();
    """

  func load() {
    failure = nil
    // Its own task, so the view being drawn again never stops the page part way.
    Task { await follow(page.load(URLRequest(url: page.url ?? address))) }
  }

  private func follow(_ events: some AsyncSequence<WebKit.WebPage.NavigationEvent, any Error>) async {
    do {
      for try await event in events where event == .committed { shown = true }
    } catch is CancellationError {
    } catch {
      if !shown || page.url == nil { failure = "Can't reach Studio. Try again in a moment." }
    }
  }

  func answer(_ text: String?) {
    let asked = question
    question = nil
    asked?.reply(text)
  }

  func pick(_ files: [URL]) {
    let asked = picking
    picking = nil
    asked?.reply(files)
  }

  /// The picker closes a moment before it says what was picked.
  func pickerClosed() {
    Task {
      try? await Task.sleep(for: .seconds(1))
      pick([])
    }
  }

  /// Answers what is still asked as the page goes, as the page waits for it.
  func settle() {
    answer(nil)
    pick([])
  }

  fileprivate func ask(_ kind: Question.Kind, _ message: String, text: String = "") async -> String? {
    await withCheckedContinuation { reply in
      question?.reply(nil)
      question = Question(kind: kind, message: message, text: text) { reply.resume(returning: $0) }
    }
  }

  fileprivate func files(several: Bool) async -> [URL] {
    let picked = await withCheckedContinuation { reply in
      picking?.reply([])
      picking = Picking(several: several) { reply.resume(returning: $0) }
    }
    // The page reads them from another process, so it is given copies it can reach.
    return await Self.copies(picked)
  }

  @concurrent private static func copies(_ files: [URL]) async -> [URL] {
    files.compactMap { file in
      let held = file.startAccessingSecurityScopedResource()
      defer { if held { file.stopAccessingSecurityScopedResource() } }
      let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
      let copy = folder.appending(path: file.lastPathComponent)
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: file, to: copy)
        return copy
      } catch {
        return nil
      }
    }
  }

  fileprivate func decide(_ action: WebKit.WebPage.NavigationAction) -> WKNavigationActionPolicy {
    guard let url = action.request.url else { return .cancel }
    if action.shouldPerformDownload {
      fetch(url, named: nil)
      return .cancel
    }
    guard ["http", "https"].contains(url.scheme) else {
      if ["about", "blob", "data"].contains(url.scheme) { return .allow }
      follow(url)
      return .cancel
    }
    guard client.server.owns(url) else {
      // A frame may show another site, though not another service on Studio's host: cookies ignore ports,
      // so it would be sent the session. A link or redirect to either opens outside.
      if let target = action.target, !target.isMainFrame { return url.host() == client.server.url.host() ? .cancel : .allow }
      follow(url)
      return .cancel
    }
    if action.target == nil {
      // A new window opens in this one, as there is no other.
      Task { _ = page.load(action.request) }
      return .cancel
    }
    return .allow
  }

  fileprivate func decide(_ response: URLResponse) -> WKNavigationResponsePolicy {
    let answer = response as? HTTPURLResponse
    guard answer?.value(forHTTPHeaderField: "Content-Disposition")?.hasPrefix("attachment") == true, let url = response.url else {
      return .allow
    }
    fetch(url, named: response.suggestedFilename)
    return .cancel
  }

  private func fetch(_ url: URL, named name: String?) {
    if url.scheme == "blob" || client.server.owns(url) {
      Task { await download(url, named: name) }
    } else {
      follow(url)
    }
  }

  private func download(_ url: URL, named name: String?) async {
    do {
      let file: URL
      let given = try? await page.callJavaScript(
        "return window.studioDownloads?.[url] ?? null", arguments: ["url": url.absoluteString]) as? String
      var suggested = name ?? (given?.isEmpty == false ? given?.replacing("/", with: "_") : nil)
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
        guard let text = try await page.callJavaScript(read, arguments: ["url": url.absoluteString]) as? String,
          let data = Data(base64Encoded: text)
        else { throw StudioError.unreachable }
        file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try data.write(to: file)
      } else {
        let saved = try await client.download(from: url)
        file = saved.file
        suggested = suggested ?? saved.name
      }
      downloaded = try ExportedFile(file, named: suggested ?? "Studio Download")
    } catch {
      report("Couldn't download the file.")
    }
  }

  private final class Delegate: WebKit.WebPage.NavigationDeciding, WebKit.WebPage.DialogPresenting {
    weak var controller: WebPageController?

    func decidePolicy(
      for action: WebKit.WebPage.NavigationAction, preferences: inout WebKit.WebPage.NavigationPreferences
    ) async -> WKNavigationActionPolicy {
      controller?.decide(action) ?? .cancel
    }

    func decidePolicy(for response: WebKit.WebPage.NavigationResponse) async -> WKNavigationResponsePolicy {
      controller?.decide(response.response) ?? .cancel
    }

    func handleJavaScriptAlert(message: String, initiatedBy frame: WebKit.WebPage.FrameInfo) async {
      _ = await controller?.ask(.alert, message)
    }

    func handleJavaScriptConfirm(message: String, initiatedBy frame: WebKit.WebPage.FrameInfo) async -> WebKit.WebPage.JavaScriptConfirmResult {
      await controller?.ask(.confirm, message) == nil ? .cancel : .ok
    }

    func handleJavaScriptPrompt(
      message: String, defaultText: String?, initiatedBy frame: WebKit.WebPage.FrameInfo
    ) async -> WebKit.WebPage.JavaScriptPromptResult {
      await controller?.ask(.prompt, message, text: defaultText ?? "").map { .ok($0) } ?? .cancel
    }

    func handleFileInputPrompt(
      parameters: WKOpenPanelParameters, initiatedBy frame: WebKit.WebPage.FrameInfo
    ) async -> WebKit.WebPage.FileInputPromptResult {
      let files = await controller?.files(several: parameters.allowsMultipleSelection) ?? []
      return files.isEmpty ? .cancel : .selected(files)
    }
  }
}
