import CoreTransferable
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// A chat's menu, the same on its row and over its messages: its project, organising, its links and
/// export, what it made, then Delete.
struct ChatMenu: View {
  @Environment(ChatStore.self) private var store
  let chat: ChatConversation
  /// Whether a wide toolbar already shows its project, organising and links.
  var spread = false

  var body: some View {
    let running = chat.status == "running"
    if !spread {
      if store.keepsProjects { Section { ChatProject(chat: chat.id).pickerStyle(.menu) } }
      Section {
        PinButton(chat: chat)
        Button(.rename, "Rename…") { store.asking = .rename(chat) }.disabled(running)
      }
      Section { ChatSharing(chat: chat) }
    }
    Section {
      ChatGalleryButton(chat: chat, reviews: true)
      ChatGalleryButton(chat: chat)
    }
    Section { Button(.delete) { store.asking = .delete(chat) }.disabled(running) }
  }

}

/// The project a chat keeps to, and the way to it.
struct ChatProject: View {
  @Environment(ChatStore.self) private var store
  @Environment(Router.self) private var router
  let chat: String

  var body: some View {
    let project = store.attached[chat]
    Picker("Dream Project", systemImage: "folder", selection: Binding { project ?? 0 } set: { store.attach(chat, to: $0 == 0 ? nil : $0) }) {
      Text("None").tag(0)
      ForEach(store.projects, id: \.id) { Text($0.name).tag($0.id) }
    }
    Button("New Project…", systemImage: "plus") { store.asking = .project(chat) }
    if let project { Button("Open Dream Project", systemImage: "arrow.up.right") { router.open(.dreamProject(project)) } }
  }
}

/// Shows what a chat made, or with `reviews` goes through what isn't rated yet.
struct ChatGalleryButton: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let chat: ChatConversation
  var results = 0
  var reviews = false

  var body: some View {
    Button(reviews ? "Review Chat" : "Show in Gallery", systemImage: reviews ? "rectangle.stack" : "photo.on.rectangle.angled") {
      Task { await show() }
    }
    .accessibilityValue(results > 0 ? CallWords.count(results, "Result") : "")
  }

  /// Opens at the first kind the chat made, images before the others. Audio has no Review.
  private func show() async {
    var query = GalleryQuery(view: .source(origin: "chat", ref: chat.id, name: chat.title))
    for kind in reviews ? [.image, .video] : GalleryQuery.Kind.allCases {
      var asked = query
      asked.kind = kind
      if reviews { asked = asked.toReview() }
      guard let page = try? await session.send(asked.page(after: nil, limit: 1)) else { break }
      guard !page.items.isEmpty else { continue }
      query.kind = kind
      break
    }
    router.open(reviews ? .review(query) : .gallery(query))
  }
}

/// A chat's links and its export.
struct ChatSharing: View {
  @Environment(Session.self) private var session
  @Environment(ChatStore.self) private var store
  let chat: ChatConversation

  var body: some View {
    Button("Copy Chat Link", systemImage: "link") {
      session.copy("Link", session.account.client.server.url.appending(path: "chat/\(chat.id)").absoluteString)
    }
    ShareLink(item: ChatExport(chat: chat, session: session, store: store), preview: SharePreview(chat.title)) {
      Label("Export as Markdown", systemImage: "square.and.arrow.up")
    }
    if session.has(plugin: "shares"), let links = store.links {
      sharing(links[chat.id] != nil, unsaid: chat.status == "running" && (chat.preview ?? "").isEmpty)
    }
  }

  @ViewBuilder private func sharing(_ shared: Bool, unsaid: Bool) -> some View {
    if !shared {
      Button("Share…", systemImage: "globe") { store.asking = .share(chat) }.disabled(unsaid)
    } else {
      if let url = store.publicAddress(chat.id) {
        Button("Copy Public Link", systemImage: "globe") { session.copy("Link", url.absoluteString) }
      }
      Button("Update Link", systemImage: "arrow.clockwise") { Task { _ = await store.share(chat.id) } }.disabled(unsaid)
      Button(.revoke) { Task { await store.revoke(chat.id) } }
    }
  }
}

/// What a chat's menu asks before it acts.
enum ChatQuestion: Equatable {
  case rename(ChatConversation), share(ChatConversation), delete(ChatConversation)
  /// A new Dream project the chat, by its ID, will keep to.
  case project(String)
}

/// Asks what a chat's menu needs, once for wherever the menu was.
struct ChatQuestions: ViewModifier {
  @Environment(Session.self) private var session
  @Bindable var store: ChatStore
  @State private var title = ""

  func body(content: Content) -> some View {
    content
      .alert("Rename Chat", isPresented: shown { if case .rename = $0 { true } else { false } }, presenting: store.asking) { question in
        if case .rename(let chat) = question {
          TextField("Title", text: $title)
          Button("Cancel", role: .cancel) {}
          Button("Rename") {
            let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !title.isEmpty { store.change(chat, ChatConversationEditInput(title: title)) { $0.title = title } }
          }
        }
      }
      .alert("Share Chat", isPresented: shown { if case .share = $0 { true } else { false } }, presenting: store.asking) { question in
        if case .share(let chat) = question {
          Button("Cancel", role: .cancel) {}
          Button("Share & Copy Link") { Task { if let url = await store.share(chat.id) { session.copy("Link", url.absoluteString) } } }
        }
      } message: { _ in
        Text(
          "Anyone with the link can read this chat without signing in: its title, the messages so far, and the pictures and videos attached to them or made in them. Your name, file names, the model's thinking, tool details and other versions aren't shown. Later messages, pictures and videos join only when you choose Update Link, and Revoke Link takes the page down."
        )
      }
      .modifier(
        DeletesChats(
          chats: Binding { if case .delete(let chat) = store.asking { [chat] } else { nil } } set: { if $0 == nil { store.asking = nil } }))
      .sheet(isPresented: shown { if case .project = $0 { true } else { false } }) {
        if case .project(let chat) = store.asking {
          ProjectForm(
            start: .drafted(.plain(), write: session.catalogue.writes ? { .plain("", DreamBriefInput(description: try await store.brief(of: chat))) } : nil),
            dream: session.dream
          ) { store.attach(chat, to: $0) }
          .environment(session)
        }
      }
      .onChange(of: store.asking) { if case .rename(let chat) = store.asking { title = chat.title } }
  }

  private func shown(_ matches: @escaping (ChatQuestion) -> Bool) -> Binding<Bool> {
    Binding { store.asking.map(matches) ?? false } set: { if !$0 { store.asking = nil } }
  }
}

/// A chat as a Markdown file, written only once something takes it: each message under who wrote it,
/// and what it made as links.
nonisolated struct ChatExport: Transferable, Sendable {
  let chat: ChatConversation
  let client: StudioClient
  let names: [String: String]

  @MainActor init(chat: ChatConversation, session: Session, store: ChatStore) {
    self.chat = chat
    client = session.account.client
    names = Dictionary(store.models.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
  }

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: UTType("net.daringfireball.markdown") ?? .plainText) { export in
      let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let file = folder.appending(path: export.name)
      try await export.markdown().write(to: file, atomically: true, encoding: .utf8)
      return SentTransferredFile(file)
    }
    .suggestedFileName { $0.name }
  }

  var name: String {
    let title = chat.title.replacing(/[\\\/:*?"<>|]+/, with: " ").trimmingCharacters(in: .whitespaces)
    return "\(title.isEmpty ? "Chat" : title).md"
  }

  @concurrent private func markdown() async throws -> String {
    var messages: [ChatMessage] = []
    var after: Int? = nil
    repeat {
      let page = try await client.send(API.getChatConversations(id: chat.id, after: after.map(String.init)))
      messages += page.messages
      after = page.nextAfter == 0 ? nil : page.nextAfter
    } while after != nil
    let made = try await client.send(API.getMedia(ids: "true", origin: ["chat"], originRef: chat.id)).ids
    return Self.markdown(chat, messages, made: !made.isEmpty, names: names, origin: client.server.url.absoluteString)
  }

  static func markdown(_ chat: ChatConversation, _ messages: [ChatMessage], made: Bool, names: [String: String], origin: String) -> String {
    let origin = origin.hasSuffix("/") ? String(origin.dropLast()) : origin
    var out = ["# \(chat.title)"]
    if made { out.append("Pictures and videos it made: \(origin)/images?origin=chat&origin-ref=\(chat.id)") }
    var speaker = ""
    for message in messages where (message.queue ?? "").isEmpty {
      let tool = message.role == "tool"
      let items = tool
        ? JSONValue(json: message.content).map { CallOutcome($0).items } ?? []
        : message.images.map { CallOutcome.Item(id: $0, kind: "image") }
      let text = tool ? "" : (message.content ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty, items.isEmpty { continue }
      if !tool {
        let model = message.stats?.model ?? chat.model
        let who = message.role == "user" ? "You" : names[model] ?? (model.isEmpty ? "Assistant" : model)
        if who != speaker { out.append("## \(who)") }
        speaker = who
      }
      if !text.isEmpty { out.append(text) }
      if !items.isEmpty {
        out.append(
          items.map { item in
            let page = ["video": "videos", "audio": "audio"][item.kind] ?? "images"
            return "- [\(item.kind.capitalized) \(item.id)](\(origin)/\(page)/\(item.id))"
          }.joined(separator: "\n"))
      }
    }
    return out.joined(separator: "\n\n") + "\n"
  }
}
