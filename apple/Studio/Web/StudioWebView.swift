import StudioKit
import SwiftUI
import WebKit

/// One of Studio's own web pages, signed in as the app is.
struct StudioWebView: View {
  @Environment(Session.self) private var session
  let page: WebPage

  @State private var web: WebPageController?

  var body: some View {
    Group {
      if let web {
        WebView(web.page)
          .overlay {
            if web.page.isLoading && web.page.url == nil { ProgressView() }
          }
      } else {
        ProgressView()
      }
    }
    .navigationTitle(page == .administration ? "Administration" : "Set Up Studio")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarVisibility(.hidden, for: .tabBar)
    #endif
    .task {
      guard web == nil else { return }
      web = await WebPageController(client: session.account.client, server: session.account.session.server, path: page.rawValue)
    }
  }
}

/// A web page holding the app's session as its cookie, in a store of its own that nothing keeps.
@Observable
final class WebPageController {
  let page: WebKit.WebPage

  init(client: StudioClient, server: StudioServer, path: String) async {
    var configuration = WebKit.WebPage.Configuration()
    configuration.websiteDataStore = .nonPersistent()
    if let cookie = client.cookie {
      await configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
    }
    page = WebKit.WebPage(configuration: configuration)
    page.load(URLRequest(url: server.url.appending(path: path)))
  }
}
