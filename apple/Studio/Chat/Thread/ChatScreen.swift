import StudioKit
import SwiftUI

extension EnvironmentValues {
  /// Opens a chat: in place beside the list where there is room, else on top of it.
  @Entry var chatOpener: ChatOpener?
  /// How wide messages are.
  @Entry var messageWidth = 0.0
}

struct ChatOpener: Equatable {
  let router: Router
  let beside: Bool

  static func == (a: Self, b: Self) -> Bool { a.router === b.router && a.beside == b.beside }

  func callAsFunction(_ route: Route) {
    if beside { router[.chat] = [route] } else { router.open(route) }
  }
}

/// An open chat, or a new one, which stays as it is when its first message makes it one.
struct ChatScreen: View {
  @Environment(ChatStore.self) private var store
  let route: Route
  @State private var thread: ChatThread?

  var body: some View {
    ZStack {
      if let thread { ThreadView(thread: thread).id(ObjectIdentifier(thread)) }
    }
    .onChange(of: route, initial: true) { find() }
  }

  private func find() {
    switch route {
    case .chat(let id) where id != "new":
      if thread?.id != id { thread = store.thread(id) }
    case .newChat(let start): thread = ChatThread(start, store: store)
    default: thread = ChatThread(ChatStart(), store: store)
    }
  }
}

private struct ThreadView: View {
  @Environment(ChatStore.self) private var store
  @Environment(Session.self) private var session
  @Environment(\.chatsBeside) private var beside
  let thread: ChatThread

  @State private var sheets = ThreadSheets()
  @State private var scroll = ThreadScroll()
  @State private var flash: Int?

  var body: some View {
    ScrollViewReader { proxy in screen(proxy) }
  }

  private func screen(_ proxy: ScrollViewProxy) -> some View {
    messages
      .overlay { placeholder }
      .overlay(alignment: .bottom) { NewestPill(thread: thread, scroll: scroll, proxy: proxy).padding(.bottom, 10) }
      .safeAreaBar(edge: .bottom, spacing: 0) {
        MessageBox(thread: thread, box: thread.box, sent: { scroll.follow(proxy) })
          .frame(maxWidth: 760)
          .padding(.horizontal, 12)
          .padding(.bottom, 8)
          .frame(maxWidth: .infinity)
      }
      .modifier(ThreadBar(thread: thread))
      .modifier(ThreadDialogs(thread: thread, sheets: sheets))
      .environment(sheets)
      .environment(\.chatThread, thread)
      .background { NameReader(thread: thread) }
      .background {
        Button("Copy Last Reply") { thread.lastReply.map(Clipboard.copy) }.keyboardShortcut("c", modifiers: [.command, .shift]).hidden()
      }
      .task {
        await thread.load()
        thread.box.sendIfAsked()
      }
      .onAppear {
        thread.open()
        store.current = thread
      }
      .onDisappear { thread.close() }
      .onChange(of: thread.isEmpty, initial: true) { jump(proxy) }
  }

  private var messages: some View {
    GeometryReader { space in
      let width = min(space.size.width - 32, 736)
      if width > 0 { list(width: width, room: space.size.width).environment(\.messageWidth, width) }
    }
  }

  private func list(width: Double, room: Double) -> some View {
    ScrollView {
      VStack(spacing: 0) {
        EarlierRows(thread: thread, flash: flash)
        LatestRows(thread: thread, flash: flash)
        Color.clear.frame(height: 12).id(ThreadScroll.end)
      }
      .frame(width: width)
      .padding(.top, 12)
      // As wide as the screen from the start, so opening at the end doesn't move it sideways.
      .frame(width: room)
    }
    .accessibilityIdentifier("messages")
    .modifier(FollowsEnd(scroll: scroll))
    .scrollDismissesKeyboard(.interactively)
  }

  /// Opens at the message a search matched, which shows itself for a moment.
  private func jump(_ proxy: ScrollViewProxy) {
    guard !thread.isEmpty, let jump = store.jump, jump.chat == thread.id else { return }
    store.jump = nil
    let row = thread.place(of: jump.message) ?? jump.message
    scroll.following = false
    Task {
      try? await Task.sleep(for: .milliseconds(50))
      proxy.scrollTo(row, anchor: .center)
      flash = row
      try? await Task.sleep(for: .seconds(1))
      withAnimation(.easeOut(duration: 1)) { flash = nil }
    }
  }

  @ViewBuilder private var placeholder: some View {
    switch thread.state {
    case .loading where thread.isEmpty: ProgressView("Loading Chat")
    case .failed(let message): LoadFailure(message: message) { await thread.load() }
    case .missing: ContentUnavailableView("Chat Not Found", systemImage: "bubble.left.and.exclamationmark.bubble.right")
    default:
      if let problem = store.modelProblem, thread.isEmpty {
        LoadFailure(message: problem) { await store.readModels() }
      } else if store.modelsRead, store.models.isEmpty {
        ContentUnavailableView("No Text Models", systemImage: "bubble.left.and.bubble.right")
      } else if thread.isEmpty, !thread.running {
        ContentUnavailableView("No Messages", systemImage: "bubble.left.and.bubble.right")
      }
    }
  }
}

/// The messages before the newest reply, built as they are scrolled to.
private struct EarlierRows: View {
  let thread: ChatThread
  let flash: Int?

  var body: some View {
    LazyVStack(spacing: 20) { ThreadRows(rows: thread.earlier, flash: flash) }
  }
}

/// The newest reply and what follows it, outside the lazy stack so that growing lays out nothing else.
private struct LatestRows: View {
  let thread: ChatThread
  let flash: Int?

  var body: some View {
    VStack(spacing: 20) {
      ThreadRows(rows: thread.latest, flash: flash)
      ThreadTail(thread: thread)
    }
    .padding(.top, 20)
  }
}

private struct ThreadRows: View {
  let rows: [ChatRow]
  let flash: Int?

  var body: some View {
    ForEach(rows, id: \.place) { row in
      ChatRowView(row: row).equatable().background(.tint.opacity(flash == row.place ? 0.15 : 0), in: .rect(cornerRadius: 12))
    }
  }
}

/// Where the thread is scrolled to, as little as its parts need: a scroll sets these only as they change,
/// and only what reads one draws again.
@Observable
private final class ThreadScroll {
  /// The foot of the thread.
  static let end = "end"
  /// At the end, so new words push the rest up.
  var following = true
  /// Far enough from the end to offer a way back.
  var away = false

  func follow(_ proxy: ScrollViewProxy) {
    following = true
    withAnimation(.snappy) { proxy.scrollTo(Self.end, anchor: .bottom) }
  }
}

/// Opens at the end and stays there as it grows; anywhere else, what is being read stays put.
private struct FollowsEnd: ViewModifier {
  let scroll: ThreadScroll

  func body(content: Content) -> some View {
    ScrollViewReader { proxy in
      content
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
        .defaultScrollAnchor(scroll.following ? .bottom : .top, for: .sizeChanges)
        .onScrollGeometryChange(for: Distance.self) { geometry in
          let left = Self.left(geometry)
          return Distance(end: left < 60, far: left > geometry.containerSize.height / 2)
        } action: { _, now in
          if now.end {
            if !scroll.following { scroll.following = true }
          } else if scroll.following {
            // A chat that only now outgrows the screen has no end to have held on to.
            proxy.scrollTo(ThreadScroll.end, anchor: .bottom)
          }
          if scroll.away != now.far { scroll.away = now.far }
        }
        .onScrollPhaseChange { _, phase, context in
          // Only a person's scroll leaves the end, as a reply growing beneath it also moves it.
          if phase == .interacting { scroll.following = false } else if phase == .idle { scroll.following = Self.left(context.geometry) < 60 }
        }
    }
  }

  private static func left(_ geometry: ScrollGeometry) -> Double {
    geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY
  }

  private struct Distance: Equatable {
    let end: Bool
    let far: Bool
  }
}

/// The way to what came since, or back to the end.
private struct NewestPill: View {
  let thread: ChatThread
  let scroll: ThreadScroll
  let proxy: ScrollViewProxy

  var body: some View {
    if scroll.away {
      if let unread = thread.unread {
        Button("\(unread.count) New", systemImage: "arrow.down") {
          scroll.following = false
          withAnimation(.snappy) { proxy.scrollTo(thread.place(of: unread.first), anchor: .top) }
          thread.dismissUnread()
        }
        .buttonStyle(.glass)
      } else {
        Button("Newest", systemImage: "arrow.down") { scroll.follow(proxy) }.buttonStyle(.glass)
      }
    }
  }
}

/// Follows names for what the calls hold apart from the messages, as they change with the catalogue.
private struct NameReader: View {
  @Environment(ChatStore.self) private var store
  let thread: ChatThread

  var body: some View {
    let names = store.names
    Color.clear.onChange(of: names, initial: true) { thread.use(names) }
  }
}

/// What follows the messages: a sign that a reply is coming, messages queued behind it, and a failure.
private struct ThreadTail: View {
  let thread: ChatThread

  var body: some View {
    if thread.running, thread.reply.isEmpty {
      let waiting = thread.conversation?.waiting ?? ""
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(waiting.isEmpty ? "Replying…" : waiting).font(.subheadline).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    ForEach(thread.queued, id: \.id) { QueuedView(message: $0, thread: thread) }
    if thread.conversation?.status == "failed", let error = thread.conversation?.error, !error.isEmpty {
      FailedReply(error: error) { await thread.regenerate(carryingOn: true) }
    }
    if let failure = thread.box.failure {
      FailedReply(error: failure.message) { await thread.box.send(steering: failure.steered) }
    }
  }
}

/// The chat's title and menu, and New Chat where the list doesn't already offer it.
private struct ThreadBar: ViewModifier {
  @Environment(ChatStore.self) private var store
  @Environment(\.chatsBeside) private var beside
  @Environment(\.chatOpener) private var open
  let thread: ChatThread

  func body(content: Content) -> some View {
    content
      .navigationTitle(thread.title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(beside ? .automatic : .hidden, for: .tabBar)
      #endif
      .toolbar {
        ToolbarItemGroup(placement: .primaryAction) {
          if let chat = thread.conversation {
            if beside { PinButton(chat: chat) }
            if !thread.results.isEmpty { ChatGalleryButton(chat: chat, results: thread.results.count) }
            if beside { Menu("Share", systemImage: "square.and.arrow.up") { ChatSharing(chat: chat) } }
            Menu("Chat Actions", systemImage: "ellipsis") { ChatMenu(chat: chat, pins: !beside, shares: !beside) }
          }
          if !beside, !thread.isNew {
            Button("New Chat", systemImage: "square.and.pencil") { open?(.newChat(ChatStart())) }
          }
        }
      }
  }
}

private struct ThreadDialogs: ViewModifier {
  @Environment(Session.self) private var session
  let thread: ChatThread
  @Bindable var sheets: ThreadSheets

  func body(content: Content) -> some View {
    content
      .confirmationDialog("Delete Message", isPresented: $sheets.deleting.presence(), titleVisibility: .visible, presenting: sheets.deleting) { message in
        Button("Delete", role: .destructive) { thread.delete(message) }
      } message: { message in
        Text(message.role == "user" ? "The message and its reply are deleted." : "The reply is deleted.")
      }
      .confirmationDialog("Delete Item", isPresented: $sheets.deletingItem.presence(), titleVisibility: .visible, presenting: sheets.deletingItem) { id in
        Button("Delete", role: .destructive) { Task { await session.delete([id]) } }
      } message: { _ in
        Text("This can't be undone.")
      }
      .sheet(item: $sheets.regenerating) { message in
        ChatModelPicker(title: "Regenerate With", chosen: message.stats?.model ?? "") { model in
          Task { await thread.regenerate(message: message.id, on: model) }
        }
      }
      .sheet(item: $sheets.selecting) { SelectText(text: $0.text) }
  }
}

nonisolated extension ChatMessage: @retroactive Identifiable {}

/// A message's words to select from, as a touch on the message itself opens its menu.
private struct SelectText: View {
  @Environment(\.dismiss) private var dismiss
  let text: String

  var body: some View {
    NavigationStack {
      ScrollView {
        Text(text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding()
      }
      .navigationTitle("Select Text")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
  }
}
