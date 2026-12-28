import StudioKit
import SwiftUI

/// The chats, searchable, with their menus.
struct ChatListView: View {
  @Environment(Session.self) private var session
  @Environment(ChatStore.self) private var store
  @Environment(Router.self) private var router
  @Environment(\.chatsBeside) private var beside
  @Environment(\.chatOpener) private var open

  @State private var search = ""
  @State private var selection: Set<String>?
  /// The chat last pressed, or that the Mac's arrow keys are on.
  @State private var marked: String?
  @State private var deleting: [ChatConversation]?
  @State private var settings = false
  @FocusState private var searching: Bool

  var body: some View {
    let list = store.list
    List(selection: $marked.marking(unless: selection != nil)) {
      ForEach(list.groups) { group in
        Section {
          ForEach(group.chats) { row($0) }
        } header: {
          if !group.id.isEmpty { Text(group.id) }
        }
      }
    }
    #if os(iOS)
      .listStyle(.plain)
    #else
      .listStyle(.sidebar)
    #endif
    .rowKeys(on: selection == nil ? marked : nil) { id in
      if let chat = list.chats.first(where: { $0.id == id }) { press(chat) }
    } delete: { id in
      if let chat = list.chats.first(where: { $0.id == id }), chat.status != "running" { deleting = [chat] }
    }
    .accessibilityIdentifier("chats")
    .overlay { placeholder(list) }
    .keepsSwipes(selection != nil)
    .navigationTitle("Chat")
    // Beside a chat its buttons leave no room for a title.
    .toolbar(removing: beside ? .title : nil)
    .safeAreaBar(edge: .bottom) { if let selection { chosen(list.chats.filter { selection.contains($0.id) }) } }
    .searchable(text: $search, placement: placement, prompt: "Search Chats")
    .searchFocused($searching)
    .findable($searching)
    .refreshable { await list.reload() }
    .toolbar { toolbar(list) }
    .background { ReadMarks(list: list) }
    .background {
      Button("Search Chats") { searching = true }.keyboardShortcut("k").hidden()
    }
    .task(id: search) {
      guard search != list.query.search, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
      list.query.search = search
    }
    .task(id: list.query) { await list.load() }
    .modifier(DeletesChats(chats: $deleting) { failed in
      guard selection != nil else { return }
      selection = failed.isEmpty ? nil : Set(failed.map(\.id))
    })
    .sheet(isPresented: $settings) {
      NavigationStack {
        ChatSettingsView().toolbar { CloseButton() }
      }
      .environment(session).environment(store)
    }
  }

  private func row(_ entry: ChatList.Entry) -> some View {
    ChatListItem(
      entry: entry, selected: selection.map { $0.contains(entry.id) },
      press: { press(entry.chat) }, select: { selection = [entry.id] }, delete: { deleting = [entry.chat] }
    )
    .equatable()
  }

  private func press(_ chat: ChatConversation) {
    let last = marked
    marked = chat.id
    if let clicked = Set.clicked(chat.id, in: store.list.groups.flatMap { $0.chats.map(\.id) }, from: last, having: selection) { return selection = clicked }
    if selection != nil {
      if selection!.remove(chat.id) == nil { selection!.insert(chat.id) }
      return
    }
    store.jump = chat.match.map { (chat.id, $0.messageId) }
    open?(.chat(chat.id))
  }

  @ViewBuilder private func placeholder(_ list: ChatList) -> some View {
    if list.groups.isEmpty {
      switch list.state {
      case .loading: ProgressView()
      case .failed(let message): LoadFailure(message: message) { await list.reload() }
      case .ready:
        if list.query.search.isEmpty, list.query.filters == 0 {
          EmptyList(
            "No Chats", symbol: "bubble.left.and.bubble.right", about: "Ask for pictures, ideas or changes in your own words.",
            action: ("New Chat", { open?(.newChat(ChatStart())) }))
        } else {
          NoResults(search: search, clear: list.query.filters == 0 ? nil : { list.query = ChatList.Query(search: list.query.search, sort: list.query.sort) })
        }
      }
    }
  }

  private func chosen(_ chats: [ChatConversation]) -> some View {
    let pinned = !chats.isEmpty && chats.allSatisfy { $0.pinned == true }
    return ActionBar {
      Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
        for chat in chats where (chat.pinned == true) == pinned { store.change(chat, ChatConversationEditInput(pinned: !pinned)) { $0.pinned = !pinned } }
        selection = nil
      }
      .disabled(chats.isEmpty)
    } share: {
    } delete: {
      Button(.delete, asks: true) { deleting = chats }.disabled(chats.isEmpty || chats.contains { $0.status == "running" })
    }
    .padding(.bottom, 8)
  }

  @ToolbarContentBuilder private func toolbar(_ list: ChatList) -> some ToolbarContent {
    if let selection {
      SelectionToolbar(
        things: "Chats", count: selection.count, all: !list.chats.isEmpty && list.chats.allSatisfy { selection.contains($0.id) },
        selectAll: { self.selection = Set(list.chats.map(\.id)) }, selectNone: { self.selection = [] }, done: { self.selection = nil })
    } else {
      ToolbarItemGroup(placement: extras) {
        Button("Settings", systemImage: "gear") { settings = true }
        Button(.select) { selection = [] }.disabled(list.groups.isEmpty)
      }
      ToolbarItemGroup(placement: .primaryAction) {
        Menu("View", systemImage: "line.3.horizontal.decrease") { options(list) }.badge(list.query.filters)
        Button(.newChat) { open?(.newChat(ChatStart())) }
          .keyboardShortcut("o", modifiers: [.command, .shift])
      }
    }
  }

  /// Over the chats rather than the open one.
  private var placement: SearchFieldPlacement {
    #if os(iOS)
      .automatic
    #else
      .sidebar
    #endif
  }

  /// Across from New Chat, clear of the last chats.
  private var extras: ToolbarItemPlacement {
    #if os(iOS)
      .topBarLeading
    #else
      .secondaryAction
    #endif
  }

  @ViewBuilder private func options(_ list: ChatList) -> some View {
    @Bindable var list = list
    Picker("Sort", systemImage: "arrow.up.arrow.down", selection: $list.query.sort) {
      ForEach(ChatList.Sort.allCases) { Text($0.title) }
    }
    .pickerStyle(.menu)
    Section {
      if list.facets?.hasMedia == true || list.query.media { Toggle("Has Media", systemImage: "photo", isOn: $list.query.media) }
      if list.facets?.hasPinned == true || list.query.pinned { Toggle("Pinned", systemImage: "pin", isOn: $list.query.pinned) }
      let used = store.models.filter { !$0.member && (list.facets?.models.contains($0.id) == true || $0.id == list.query.model) }
      if used.count > 1 || !list.query.model.isEmpty {
        Picker("Model", systemImage: "cpu", selection: $list.query.model) {
          Text("Any").tag("")
          ForEach(used) { Text($0.name).tag($0.id) }
        }
        .pickerStyle(.menu)
      }
    }
  }
}

/// Keeps the unread dots to the account's read marks, apart from the rows as every preference that changes
/// would draw them again.
private struct ReadMarks: View {
  @Environment(Session.self) private var session
  let list: ChatList

  var body: some View {
    Color.clear.onChange(of: session.catalogue.preferences?.chatRead, initial: true) { list.remark() }
  }
}

/// A chat to press, with its menu and swipes. One chat changing draws none of the others again.
private struct ChatListItem: View, Equatable {
  @Environment(ChatStore.self) private var store
  @Environment(\.chatsBeside) private var beside
  let entry: ChatList.Entry
  let selected: Bool?
  let press: () -> Void
  let select: () -> Void
  let delete: () -> Void

  nonisolated static func == (a: Self, b: Self) -> Bool { a.entry == b.entry && a.selected == b.selected }

  var body: some View {
    let chat = entry.chat
    Button(action: press) { ChatListRow(chat: chat, unread: entry.unread, selected: selected) }
      .buttonStyle(.plain)
      .listRowBackground(beside && selected == nil && store.current?.id == chat.id ? Rectangle().fill(.fill) : nil)
      .onAppear { store.list.reached(chat.id) }
      .contextMenu {
        if selected == nil {
          Button(.select, perform: select)
          ChatMenu(chat: chat)
        }
      }
      .swipeActions(edge: .leading) {
        PinButton(chat: chat).tint(.orange)
      }
      .swipeActions(edge: .trailing, allowsFullSwipe: false) {
        if chat.status != "running" {
          Button(.delete, perform: delete)
          Button("Rename", systemImage: "pencil") { store.asking = .rename(chat) }.tint(.indigo)
        }
      }
  }
}

/// A chat's newest picture, title, last line or the line a search matched, and when it changed.
private struct ChatListRow: View {
  @Environment(\.dynamicTypeSize) private var type
  let chat: ChatConversation
  let unread: Bool
  let selected: Bool?

  var body: some View {
    HStack(spacing: 12) {
      ZStack {
        if let cover = chat.cover {
          MediaImage(id: cover, size: CGSize(width: 44, height: 44))
        } else {
          Rectangle().fill(.quaternary).overlay { Image(systemName: "bubble.left").foregroundStyle(.secondary) }
        }
      }
      .frame(width: 44, height: 44).clipShape(.rect(cornerRadius: 10)).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(chat.title).fontWeight(unread ? .semibold : .medium).lineLimit(type.isAccessibilitySize ? 3 : 1)
          if unread { Circle().fill(.tint).frame(width: 8, height: 8).accessibilityLabel("Unread") }
          Spacer(minLength: 0)
          Text(when).font(.footnote).monospacedDigit().foregroundStyle(.secondary)
        }
        if chat.status == "running" {
          Text(chat.waiting?.isEmpty == false ? chat.waiting! : "Replying…").font(.subheadline).lineLimit(type.isAccessibilitySize ? 2 : 1)
        } else {
          Text(line).font(.subheadline).foregroundStyle(.secondary).lineLimit(type.isAccessibilitySize ? 2 : 1)
        }
      }
      if let selected {
        Image(systemName: selected ? "checkmark.circle.fill" : "circle").foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
      }
    }
    .padding(.vertical, 2)
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(selected == true ? [.isButton, .isSelected] : .isButton)
  }

  private var when: String {
    let date = Date(timeIntervalSince1970: Double(chat.updatedAt) / 1000)
    let calendar = Calendar.current
    if calendar.isDateInToday(date) || calendar.isDateInYesterday(date) { return date.formatted(date: .omitted, time: .shortened) }
    return date.formatted(calendar.isDate(date, equalTo: .now, toGranularity: .year) ? .dateTime.day().month() : .dateTime.day().month().year())
  }

  /// The first line with words, without its Markdown and with maths as it reads.
  private var line: String {
    Markdown.withPlainMaths(chat.match?.line ?? chat.preview ?? "").split(separator: "\n").lazy
      .map { $0.drop { "#>*- \t".contains($0) }.filter { !"*`".contains($0) }.trimmingCharacters(in: .whitespaces) }
      .first { !$0.isEmpty } ?? ""
  }
}

struct PinButton: View {
  @Environment(ChatStore.self) private var store
  let chat: ChatConversation

  var body: some View {
    let pinned = chat.pinned == true
    Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
      store.change(chat, ChatConversationEditInput(pinned: !pinned)) { $0.pinned = !pinned }
    }
  }
}

/// Asks before deleting chats, and tells which couldn't be.
struct DeletesChats: ViewModifier {
  @Environment(ChatStore.self) private var store
  @Environment(Router.self) private var router
  @Binding var chats: [ChatConversation]?
  var done: ([ChatConversation]) -> Void = { _ in }

  func body(content: Content) -> some View {
    content.confirmationDialog(
      chats?.count == 1 ? "Delete \(chats?[0].title ?? "")" : "Delete \(chats?.count ?? 0) Chats",
      isPresented: $chats.presence(), titleVisibility: .visible, presenting: chats
    ) { chats in
      Button("Delete", role: .destructive) {
        // One open now leaves the screen with it.
        router[.chat].removeAll { route in chats.contains { route == .chat($0.id) } }
        if chats.contains(where: { $0.id == store.current?.id }) {
          store.current = nil
          if case .newChat = router[.chat].first { router[.chat] = [] }
        }
        Task { done(await store.delete(chats)) }
      }
    } message: { chats in
      Text(
        chats.count == 1
          ? "The chat and its messages are deleted. Results it made stay in your gallery."
          : "The chats and their messages are deleted. Results they made stay in your gallery.")
    }
  }
}
