import SwiftUI

/// Studio's page inside the platform's own tabs and bars.
struct Shell: View {
  let page: StudioPage

  var body: some View {
    #if os(iOS)
      Tabs(page: page)
    #else
      MacShell(page: page)
    #endif
  }
}

/// Stands in for the page where it couldn't be opened.
struct Unreachable: View {
  let page: StudioPage
  let offline: Bool

  var body: some View {
    ContentUnavailableView {
      Label(offline ? "You're Offline" : "Can't Reach Studio", systemImage: offline ? "wifi.slash" : "bolt.horizontal.circle")
    } description: {
      Text(offline ? "Studio opens again once you're back online." : "\(page.account.session.server.name) isn't answering. It may be restarting.")
    } actions: {
      Button("Try Again") { page.load() }.buttonStyle(.glassProminent)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color(page.look.background))
    // A server on its way back up is found without asking.
    .task(id: page.phase) {
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(5))
        guard !Task.isCancelled else { return }
        if await page.unreachable() == nil { return page.load() }
      }
    }
  }
}
