import StudioKit
import SwiftUI

struct ChatRoutes: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let route: Route

  var body: some View {
    Group {
      if route == .chats { ChatListView() } else { ChatScreen(route: route) }
    }
    .environment(session.chat)
    .modifier(OpensChat())
  }
}

extension EnvironmentValues {
  /// Whether the chats show beside the open one.
  @Entry var chatsBeside = false
}

/// Opens chats on top of where the person is, unless the chats show beside the open one.
private struct OpensChat: ViewModifier {
  @Environment(Router.self) private var router
  @Environment(\.chatsBeside) private var beside

  func body(content: Content) -> some View {
    content.environment(\.chatOpener, ChatOpener(router: router, beside: beside))
  }
}

/// Chat's place: the chats beside the open one where there is room, else one on top of the other. Both
/// keep the same path, so a window changes size without losing its place.
struct ChatPlace: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
  #else
    @State private var sidebar = 0.0
  #endif

  private var wide: Bool {
    #if os(iOS)
      sizeClass == .regular
    #else
      true
    #endif
  }

  var body: some View {
    @Bindable var router = router
    Group {
      if wide {
        NavigationSplitView {
          ChatRoutes(route: .chats).navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 420)
        } detail: {
          NavigationStack(path: $router[.chat].dropping(root)) {
            RouteView(route: root).navigationDestination(for: Route.self) { RouteView(route: $0) }
          }
          #if os(macOS)
            // macOS keeps this clear of the app's own sidebar a second time.
            .padding(.leading, -sidebar)
          #endif
        }
        .navigationSplitViewStyle(.balanced)
        #if os(macOS)
          .onGeometryChange(for: Double.self) { $0.frame(in: .global).minX } action: { sidebar = $0 }
        #endif
        .environment(\.chatsBeside, true)
      } else {
        NavigationStack(path: $router[.chat]) {
          ChatRoutes(route: .chats).showsActivity().navigationDestination(for: Route.self) { RouteView(route: $0) }
        }
      }
    }
    .modifier(ChatQuestions(store: session.chat))
    .environment(session.chat)
    .onChange(of: session.chat.current?.id) { adopt() }
    .onChange(of: wide) {
      adopt()
      if !wide, router[.chat] == [blank] { router[.chat] = [] }
    }
    // Beside the list there is always a chat, at its own address so Create keeps clear of its box.
    .onChange(of: wide && router[.chat].isEmpty, initial: true) { _, bare in if bare { router[.chat] = [blank] } }
  }

  /// The chat beside the list: the one opened, or a new one.
  private var root: Route {
    switch router[.chat].first {
    case .chat(let id): .chat(id)
    case .newChat(let start): .newChat(start)
    default: .newChat(ChatStart())
    }
  }

  private var blank: Route { .newChat(ChatStart()) }

  /// A new chat beside the list takes its own address once Studio has made it.
  private func adopt() {
    guard wide, let thread = session.chat.current, !thread.isNew else { return }
    switch router[.chat].first {
    case .newChat: router[.chat][0] = .chat(thread.id)
    case nil: router[.chat] = [.chat(thread.id)]
    default: break
    }
  }
}

extension Binding where Value == [Route] {
  /// The path beyond the chat that is the root of it.
  fileprivate func dropping(_ root: Route) -> Self {
    Self {
      let path = wrappedValue
      return path.first == root ? Array(path.dropFirst()) : path
    } set: { wrappedValue = [root] + $0 }
  }
}
