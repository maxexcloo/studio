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

  var body: some View {
    messages
      .overlay { Placeholder(thread: thread) }
      .overlay(alignment: .bottom) {
        VStack(spacing: 8) {
          NewestPill(thread: thread, scroll: scroll)
          KeepCharacter(box: thread.box, sheets: sheets)
        }
        .padding(.bottom, 10)
      }
      .safeAreaBar(edge: .bottom, spacing: 0) {
        MessageBox(thread: thread, box: thread.box, sent: { scroll.follow() })
          .frame(maxWidth: 760)
          .padding(.horizontal, 12)
          .padding(.bottom, 8)
          .frame(maxWidth: .infinity)
          .onFoot()
      }
      // Dropped anywhere on the chat: files, and pictures from Studio itself or another app.
      .dropDestination(for: ChatDrop.self) { dropped, _ in
        guard !thread.kept else { return false }
        thread.box.attach(dropped)
        return !dropped.isEmpty
      }
      .modifier(ThreadBar(thread: thread))
      .modifier(ThreadDialogs(thread: thread, sheets: sheets))
      .environment(sheets)
      .environment(\.chatThread, thread)
      .background { NameReader(thread: thread) }
      .background {
        Button("Copy Last Reply") { if let reply = thread.lastReply { session.copy("Reply", reply) } }.keyboardShortcut("c", modifiers: [.command, .shift]).hidden()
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
      .onChange(of: thread.empty, initial: true) { jump() }
  }

  private var messages: some View {
    GeometryReader { space in
      let width = min(space.size.width - 32, 736)
      if width > 0 { ThreadList(thread: thread, scroll: scroll, width: width, insets: space.safeAreaInsets).ignoresSafeArea(edges: .vertical) }
    }
  }

  /// Opens at the message a search matched, which shows itself for a moment.
  private func jump() {
    guard !thread.empty, let jump = store.jump, jump.chat == thread.id else { return }
    store.jump = nil
    let place = thread.place(of: jump.message) ?? jump.message
    Task {
      try? await Task.sleep(for: .milliseconds(50))
      scroll.show(place, centred: true)
      scroll.flash = place
      try? await Task.sleep(for: .seconds(1))
      withAnimation(.easeOut(duration: 1)) { scroll.flash = nil }
    }
  }
}

/// What shows while the thread has no messages.
private struct Placeholder: View {
  @Environment(ChatStore.self) private var store
  @Environment(\.chatOpener) private var open
  let thread: ChatThread

  var body: some View {
    switch thread.state {
    case .loading where thread.empty: ProgressView("Loading Chat")
    case .failed(let message): LoadFailure(message: message) { await thread.load() }
    case .missing:
      ContentUnavailableView {
        Label("Chat Not Found", systemImage: "bubble.left.and.exclamationmark.bubble.right")
      } actions: {
        Button("New Chat") { open?(.newChat(ChatStart())) }.buttonStyle(.bordered)
      }
    default:
      if thread.empty {
        if let problem = store.modelProblem {
          LoadFailure(message: problem) { await store.readModels() }
        } else if store.modelsRead, store.models.isEmpty {
          ContentUnavailableView("No Text Models", systemImage: "bubble.left.and.bubble.right")
        } else if !thread.running {
          Starters(box: thread.box)
        }
      }
    }
  }
}

/// The way to what came since, or back to the end.
private struct NewestPill: View {
  let thread: ChatThread
  let scroll: ThreadScroll

  var body: some View {
    // A stack, as nothing in a group would watch for what comes.
    ZStack {
      if let unread = thread.unread, unread.waited || scroll.away {
        Button("\(unread.count) New", systemImage: scroll.above ? "arrow.up" : "arrow.down") {
          if let place = thread.place(of: unread.first) { scroll.show(place) }
          thread.dismissUnread()
        }
      } else if scroll.away {
        Button("Newest", systemImage: "arrow.down") { scroll.follow() }
      }
    }
    .buttonStyle(.glass)
    .onChange(of: thread.unread?.first, initial: true) {
      scroll.watch(thread.unread?.first, waited: thread.unread?.waited == true) { thread.dismissUnread() }
    }
  }
}

/// Offers to keep a character made from one of the chat's results, for a while.
private struct KeepCharacter: View {
  let box: ChatBox
  let sheets: ThreadSheets

  var body: some View {
    if let made = sheets.cast, !box.kept.contains(made.id), box.kept.count < CharacterPicker.most {
      Button("Keep \(made.name) in Chat", systemImage: "person.crop.circle.badge.plus") {
        box.kept.append(made.id)
        sheets.cast = nil
      }
      .buttonStyle(.glass)
      .task(id: made.id) {
        guard (try? await Task.sleep(for: .seconds(10))) != nil else { return }
        sheets.cast = nil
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
struct ThreadTail: View {
  @Environment(ChatStore.self) private var store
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
    // Why nothing can be sent, which an empty chat says in place of its messages.
    if !thread.empty, !thread.kept {
      if let problem = store.modelProblem {
        FailedReply(error: problem) { await store.readModels() }
      } else if store.modelsRead, store.models.isEmpty {
        Text("No Text Models").font(.subheadline).foregroundStyle(.secondary)
      }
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
      #endif
      .toolbar {
        if let chat = thread.about {
          if beside {
            ToolbarItemGroup(placement: .primaryAction) {
              if store.keepsProjects { Menu("Dream Project", systemImage: "folder") { ChatProject(chat: chat.id).pickerStyle(.inline) } }
              PinButton(chat: chat)
              Button(.rename) { store.asking = .rename(chat) }.modifier(LockedWith(thread: thread)).help("Rename")
            }
            ToolbarSpacer(.fixed, placement: .primaryAction)
          }
          ToolbarItemGroup(placement: .primaryAction) {
            if !thread.results.isEmpty { ChatGalleryButton(chat: chat, results: thread.results.count) }
            if beside { Menu(.share) { ChatSharing(chat: chat) } }
            Menu("Chat Actions", systemImage: "ellipsis") { ThreadMenu(thread: thread, beside: beside) }
          }
        }
        if !beside, !thread.isNew {
          ToolbarSpacer(.fixed, placement: .primaryAction)
          ToolbarItem(placement: .primaryAction) {
            Button(.newChat) { open?(.newChat(ChatStart())) }
              .keyboardShortcut("o", modifiers: [.command, .shift])
          }
        }
      }
      .toolbarTitleMenu {
        if let chat = thread.about {
          Button(.rename, "Rename…") { store.asking = .rename(chat) }.modifier(LockedWith(thread: thread))
          if store.keepsProjects { ChatProject(chat: chat.id).pickerStyle(.menu) }
        }
      }
      .menuBar { rows }
  }
}

extension ThreadBar {
  private var rows: [MenuGroup] {
    var groups = [MenuGroup(rows: [.button(.newChat) { open?(.newChat(ChatStart())) }])]
    guard let chat = thread.conversation else { return groups }
    let pinned = chat.pinned == true
    var organising: [MenuRow] = [
      .button(pinned ? "Unpin" : "Pin", pinned ? "pin.slash" : "pin") { store.change(chat, ChatConversationEditInput(pinned: !pinned)) { $0.pinned = !pinned } }
    ]
    if !thread.locked { organising.append(.button(.rename) { store.asking = .rename(chat) }) }
    groups.append(MenuGroup(rows: organising))
    if !thread.locked { groups.append(MenuGroup(rows: [.button(.delete) { store.asking = .delete(chat) }])) }
    return groups
  }
}

/// Holds a toolbar button while a reply is written, without drawing the toolbar again.
private struct LockedWith: ViewModifier {
  let thread: ChatThread

  func body(content: Content) -> some View { content.disabled(thread.locked) }
}

/// Its menu, which a reply's start and end change on their own.
private struct ThreadMenu: View {
  let thread: ChatThread
  let beside: Bool

  var body: some View {
    if let chat = thread.conversation { ChatMenu(chat: chat, spread: beside) }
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
      .sheet(isPresented: $sheets.castingFrom.presence()) {
        if let from = sheets.castingFrom {
          CharacterWizard(start: CharacterStart(source: from)) { sheets.cast = $0 }.environment(session)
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
