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
  @State private var following = true
  @State private var away = false
  @State private var position = ScrollPosition(edge: .bottom)
  @State private var flash: Int?

  var body: some View {
    messages
      .overlay { placeholder }
      .safeAreaBar(edge: .bottom, spacing: 0) {
        MessageBox(thread: thread, box: thread.box, sent: follow)
          .overlay(alignment: .top) { pill.fixedSize().alignmentGuide(.top) { $0[.bottom] + 10 } }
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
      .onChange(of: thread.rows.isEmpty, initial: true) { jump() }
  }

  private var messages: some View {
    GeometryReader { space in
      let width = min(space.size.width - 32, 736)
      if width > 0 { scroll(width: width, room: space.size.width).environment(\.messageWidth, width) }
    }
  }

  private func scroll(width: Double, room: Double) -> some View {
    ScrollView {
      LazyVStack(spacing: 20) {
        ForEach(thread.rows) { row in
          ChatRowView(row: row).equatable()
            .background(.tint.opacity(flash == row.id ? 0.15 : 0), in: .rect(cornerRadius: 12))
        }
        ThreadTail(thread: thread)
      }
      .scrollTargetLayout()
      .frame(width: width)
      .padding(.vertical, 12)
      // As wide as the screen from the start, so opening at the end doesn't move it sideways.
      .frame(width: room)
    }
    .accessibilityIdentifier("messages")
    .scrollPosition($position)
    .defaultScrollAnchor(.bottom, for: .initialOffset)
    .defaultScrollAnchor(.top, for: .alignment)
    // At the end, new words push the rest up; anywhere else, what is being read stays put.
    .defaultScrollAnchor(following ? .bottom : .top, for: .sizeChanges)
    .scrollDismissesKeyboard(.interactively)
    .onScrollGeometryChange(for: Distance.self) { geometry in
      let left = geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY
      return Distance(end: left < 60, far: left > geometry.containerSize.height / 2)
    } action: { _, now in
      if now.end { following = true }
      away = now.far
    }
    .onScrollPhaseChange { _, phase, context in
      // Only a person's scroll leaves the end, as a reply growing beneath it also moves it.
      let geometry = context.geometry
      let left = geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY
      if phase == .interacting { following = false } else if phase == .idle { following = left < 60 }
    }
  }

  private struct Distance: Equatable {
    let end: Bool
    let far: Bool
  }

  private func follow() {
    following = true
    withAnimation(.snappy) { position.scrollTo(edge: .bottom) }
  }

  /// Opens at the message a search matched, which shows itself for a moment.
  private func jump() {
    guard !thread.rows.isEmpty, let jump = store.jump, jump.chat == thread.id else { return }
    store.jump = nil
    let row = thread.rows.first { $0.id >= jump.message }?.id ?? jump.message
    following = false
    Task {
      try? await Task.sleep(for: .milliseconds(50))
      position.scrollTo(id: row, anchor: .center)
      flash = row
      try? await Task.sleep(for: .seconds(1))
      withAnimation(.easeOut(duration: 1)) { flash = nil }
    }
  }

  @ViewBuilder private var pill: some View {
    if let unread = thread.unread, away {
      Button("\(unread.count) New", systemImage: "arrow.down") {
        following = false
        withAnimation(.snappy) { position.scrollTo(id: unread.first, anchor: .top) }
        thread.dismissUnread()
      }
      .buttonStyle(.glass)
    } else if away {
      Button("Newest", systemImage: "arrow.down", action: follow).buttonStyle(.glass)
    }
  }

  @ViewBuilder private var placeholder: some View {
    switch thread.state {
    case .loading where thread.rows.isEmpty: ProgressView("Loading Chat")
    case .failed(let message): LoadFailure(message: message) { await thread.load() }
    case .missing: ContentUnavailableView("Chat Not Found", systemImage: "bubble.left.and.exclamationmark.bubble.right")
    default:
      if let problem = store.modelProblem, thread.rows.isEmpty {
        LoadFailure(message: problem) { await store.readModels() }
      } else if store.modelsRead, store.models.isEmpty {
        ContentUnavailableView("No Text Models", systemImage: "bubble.left.and.bubble.right")
      } else if thread.rows.isEmpty, !thread.running {
        ContentUnavailableView("No Messages", systemImage: "bubble.left.and.bubble.right")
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

/// What follows the messages: the reply being written, those queued behind it, and a failure.
private struct ThreadTail: View {
  let thread: ChatThread

  var body: some View {
    let reply = thread.reply
    if !reply.isEmpty {
      VStack(alignment: .leading, spacing: 10) {
        if !reply.thinking.isEmpty { ThoughtView(text: reply.thinking, seconds: reply.seconds) }
        MarkdownView(blocks: reply.blocks)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityIdentifier("streaming")
    } else if thread.running {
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
        if thread.kept {
          ToolbarItem(placement: .status) { Label("Offline Copy", systemImage: "icloud.slash").font(.caption).foregroundStyle(.secondary) }
        }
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
        ModelPicker(title: "Regenerate With", chosen: message.stats?.model ?? "") { model in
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
