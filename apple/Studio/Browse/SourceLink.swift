import StudioKit
import SwiftUI

/// A link to a page on the web, which opens in Browse where that has it.
struct SourceLink: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  let title: String
  let symbol: String?
  let page: URL

  init(_ title: String, symbol: String? = nil, to page: URL) {
    self.title = title
    self.symbol = symbol
    self.page = page
  }

  var body: some View {
    Button {
      if let route = session.found(page) { router.open(route) } else { openURL(page) }
    } label: {
      if let symbol { Label(title, systemImage: symbol) } else { Text(title) }
    }
    .accessibilityHint(session.found(page) == nil ? "Opens its page on the web." : "Opens its page in Browse.")
  }
}

extension Session {
  /// Browse's own page of a model or post on the web, while its plugin is on.
  fileprivate func found(_ page: URL) -> Route? {
    let route: Route? =
      if case .model(let id, let version) = CivitaiLink(page.absoluteString) {
        .find(.model(id, version: version))
      } else if case .post(let id, let subreddit) = RedditLink(page.absoluteString, redlib: browse.reddit.redlib) {
        .find(.post(id: id, subreddit: subreddit))
      } else {
        nil
      }
    return route.flatMap { offers($0) ? $0 : nil }
  }
}
