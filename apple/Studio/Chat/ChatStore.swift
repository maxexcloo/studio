import Foundation
import Observation
import StudioKit

/// A model that writes replies, as every picker lists it.
nonisolated struct ChatModel: Identifiable, Hashable, Sendable {
  let id: String
  let name: String
  let family: String
  let cloud: Bool
  let images: Bool
  let documents: Bool
  let reasoning: Bool
  /// A pool's member, which a picker leaves out.
  let member: Bool
  /// No administrator has reviewed it, so pickers leave it out unless it is the one chosen.
  let unreviewed: Bool
}

/// What every chat draws on: the models and tools, presets, servers, characters, projects and public
/// links, and the chats open lately.
@Observable
final class ChatStore {
  private(set) var models: [ChatModel] = []
  private(set) var modelsRead = false
  private(set) var modelProblem: String?
  private(set) var everyones: [StoreChatPreset] = []
  private(set) var tools: [String: ChatListedTool] = [:]
  private(set) var servers: [McpOutsideServer] = []
  private(set) var characters: [StoreCharacter] = []
  private(set) var projects: [DreamProject] = []
  /// The project each chat keeps to, by chat.
  private(set) var attached: [String: Int] = [:]
  /// The public links by chat; nothing until they have been read.
  private(set) var links: [String: SharesChatLink]?
  /// Whether this Studio has one account, with nobody else to offer things to.
  private(set) var singleUser = true
  /// What a chat's menu asks before it acts.
  var asking: ChatQuestion?
  /// The chat a wide window shows beside the list.
  var current: ChatThread?
  /// The message a search result opens its chat at.
  @ObservationIgnored var jump: (chat: String, message: Int)?

  let list: ChatList
  let work: ChatWork
  @ObservationIgnored let unsent: UnsentText
  @ObservationIgnored unowned let session: Session
  @ObservationIgnored private var fallback = ""
  @ObservationIgnored let pace = Pace()
  @ObservationIgnored private var threads: [String: ChatThread] = [:]
  @ObservationIgnored private var recent: [String] = []
  /// Addresses made since the app opened, which Studio may not be able to show again.
  @ObservationIgnored private var made: [String: String] = [:]
  @ObservationIgnored private var listening: UUID?

  init(session: Session) {
    self.session = session
    list = ChatList(session: session)
    work = ChatWork(session: session)
    unsent = UnsentText(session: session)
  }

  func start() {
    guard listening == nil else { return }
    listening = session.listen { [weak self] in self?.receive($0) }
    Task { await refresh() }
    unsent.saveAll()
  }

  func stop() {
    if let listening { session.unlisten(listening) }
    listening = nil
    unsent.clear()
  }

  // MARK: Reading

  func refresh() async {
    async let models: Void = readModels()
    async let presets: Void = readPresets()
    async let servers: Void = readServers()
    async let characters: Void = readCharacters()
    async let projects: Void = readProjects()
    async let links: Void = readLinks()
    async let deployment = try? session.send(API.getSettingsDeployment())
    if let tools = try? await session.send(API.getChatTools()) { self.tools = tools }
    if let deployment = await deployment { singleUser = deployment.singleUser }
    _ = await (models, presets, servers, characters, projects, links)
  }

  func readModels() async {
    do {
      let answer = try await session.send(API.getChatModels())
      let families = Dictionary(
        (try? await session.send(API.getModels()))?.data.compactMap { model in model.familyName.map { (model.id, $0) } } ?? [],
        uniquingKeysWith: { first, _ in first })
      models = answer.data.compactMap { card in
        let id = card["id"].string
        guard !id.isEmpty else { return nil }
        let reads = card["capabilities"]
        let cloud = card["cloud"].bool == true
        return ChatModel(
          id: id, name: card["name"].string.isEmpty ? id : card["name"].string,
          family: cloud ? "Cloud" : families[id] ?? "Other", cloud: cloud, images: reads["image"].bool == true,
          documents: reads["documents"].bool == true, reasoning: reads["reasoning"].bool == true,
          member: card["member"].bool == true, unreviewed: card["unreviewed"].bool == true)
      }
      fallback = answer.default
      modelProblem = nil
      modelsRead = true
    } catch is CancellationError {
    } catch {
      modelProblem = "Chat models are unavailable."
    }
  }

  private func readPresets() async {
    if let presets = try? await session.send(API.getChatPresets()) { everyones = presets }
  }

  private func readServers() async {
    guard session.has(plugin: "mcp") else { return servers = [] }
    if let servers = try? await session.send(API.getMcpServers()) { self.servers = servers }
  }

  func readCharacters() async {
    if let characters = try? await session.send(API.getCharacters()) { self.characters = characters }
  }

  private func readProjects() async {
    guard session.has(plugin: "dream") else { return (projects, attached) = ([], [:]) }
    async let projects = session.send(API.getDreamProjects())
    async let chats = session.send(API.getDreamChats())
    if let projects = try? await projects { self.projects = projects.projects }
    if let chats = try? await chats {
      attached = Dictionary(chats.chats.map { ($0.chatId, $0.projectId) }, uniquingKeysWith: { _, last in last })
    }
  }

  private func readLinks() async {
    guard session.has(plugin: "shares") else { return links = nil }
    if let links = try? await session.send(API.getSharesChats()) {
      self.links = Dictionary(links.map { ($0.chatId, $0) }, uniquingKeysWith: { _, last in last })
    }
  }

  // MARK: Models

  func model(_ id: String?) -> ChatModel? { id.flatMap { id in models.first { $0.id == id } } }

  /// The models a picker offers: reviewed ones, and the one already chosen.
  func offered(keeping kept: String) -> [ChatModel] {
    models.filter { !$0.member && (!$0.unreviewed || $0.id == kept) }
  }

  /// The model a chat answers on: its own, else the last picked, else Studio's, else the first listed.
  func model(for conversation: ChatConversation?) -> ChatModel? {
    model(conversation?.model) ?? model(session.catalogue.preferences?.chatModel) ?? model(fallback)
      ?? models.first { !$0.member }
  }

  /// The models picked lately on this device, newest first.
  private(set) var recentModels = UserDefaults.standard.stringArray(forKey: "chat.models") ?? []

  func remember(model id: String) {
    recentModels = Array(([id] + recentModels.filter { $0 != id }).prefix(5))
    UserDefaults.standard.set(recentModels, forKey: "chat.models")
    if session.catalogue.preferences?.chatModel != id { session.catalogue.save(StorePreferencesInput(chatModel: id)) }
  }

  /// Names for what the calls in a chat hold by ID.
  var names: CallNames {
    var names = CallNames()
    for model in session.catalogue.models.values.joined() { names.models[model.id] = model.name }
    for model in models { names.models[model.id] = model.name }
    names.loras = session.catalogue.loras.mapValues(\.name)
    names.tools = tools.mapValues(\.title)
    names.makers = Set(tools.values.filter { $0.rerun == true }.map(\.name))
    return names
  }

  // MARK: Presets

  /// The account's presets with everyone's, whose place one of its own takes by having the same name.
  var presets: [ChatPreset] {
    let own = session.catalogue.preferences?.chatPresets ?? []
    return (own.map { ChatPreset(saved: $0) }
      + everyones.filter { shared in !own.contains { $0.name.lowercased() == shared.name.lowercased() } }
      .map { ChatPreset(saved: $0, everyone: true) })
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// Saves a preset in place of the one named `old`, or offers it to everyone.
  func save(_ preset: StoreChatPresetInput, replacing old: String? = nil, everyone: Bool) async -> Bool {
    if everyone {
      return await session.perform {
        everyones = try await session.send(
          API.putChatPresets(
            body: ChatPresetFormInput(
              instructions: preset.instructions, model: preset.model, name: preset.name, servers: preset.servers,
              thinking: preset.thinking, uncensored: preset.uncensored, variety: preset.variety)))
      }
    }
    let name = (old ?? preset.name).lowercased()
    let own = (session.catalogue.preferences?.chatPresets ?? []).filter { $0.name.lowercased() != name }.map(\.input)
    session.catalogue.save(StorePreferencesInput(chatPresets: own + [preset]))
    return true
  }

  func deletePreset(_ name: String) {
    let own = (session.catalogue.preferences?.chatPresets ?? []).filter { $0.name != name }.map(\.input)
    session.catalogue.save(StorePreferencesInput(chatPresets: own))
  }

  // MARK: Projects

  /// Whether chats can keep to a Dream project.
  var keepsProjects: Bool { session.has(plugin: "dream") }

  func attach(_ chat: String, to project: DreamProject) {
    projects.removeAll { $0.id == project.id }
    projects.append(project)
    attach(chat, to: project.id)
  }

  /// A new project's brief from what was asked for in a chat, its latest requests first.
  func brief(of chat: String) async throws -> String {
    let page = try await session.send(API.getChatConversations(id: chat))
    let asked = page.messages.filter { $0.role == "user" }.compactMap(\.content).filter { !$0.isEmpty }
    let instructions = page.conversation.instructions ?? ""
    return try await session.write(
      "brief",
      from: [
        "Carry on this chat: \(page.conversation.title)", instructions.isEmpty ? "" : "Its instructions: \(instructions)",
        "What was asked for, latest first:\n" + asked.reversed().map { "- \($0.prefix(1000))" }.joined(separator: "\n"),
      ].filter { !$0.isEmpty }.joined(separator: "\n\n"))
  }

  func attach(_ chat: String, to project: Int?) {
    let before = attached[chat]
    attached[chat] = project
    Task {
      let done = await session.perform {
        if let project {
          _ = try await session.send(API.putDreamChats(chat: chat, body: DreamChatAttachmentInput(projectId: project)))
        } else {
          _ = try await session.send(API.deleteDreamChats(chat: chat))
        }
      }
      if !done { attached[chat] = before }
    }
  }

  // MARK: Public links

  func publicAddress(_ chat: String) -> URL? {
    links?[chat].flatMap { ($0.url ?? made["\(chat):\($0.createdAt)"]).flatMap(URL.init(string:)) }
  }

  /// Makes a chat's public page, or brings the one it has up to date.
  func share(_ chat: String) async -> URL? {
    var url: URL?
    await session.perform {
      let link = try await session.send(API.postSharesChats(chat: chat))
      if let address = link.url { made["\(chat):\(link.createdAt)"] = address }
      links = (links ?? [:]).merging([chat: link]) { $1 }
      url = link.url.flatMap(URL.init(string:))
    }
    return url
  }

  func revoke(_ chat: String) async {
    await session.perform {
      _ = try await session.send(API.deleteSharesChats(chat: chat))
      links?[chat] = nil
    }
  }

  // MARK: Servers

  /// Shows a server as Studio answers it changed.
  @discardableResult
  func change(_ request: StudioRequest<McpOutsideServer>) async -> Bool {
    await session.perform {
      let server = try await session.send(request)
      if let at = servers.firstIndex(where: { $0.id == server.id }) { servers[at] = server } else { servers.append(server) }
    }
  }

  func remove(server id: String) async {
    await session.perform {
      _ = try await session.send(API.deleteMcpServers(id: id))
      servers.removeAll { $0.id == id }
    }
  }

  // MARK: Chats

  /// A chat, kept while it is among the last few used so going back finds it as it was.
  func thread(_ id: String) -> ChatThread {
    let thread = threads[id] ?? ChatThread(id: id, store: self)
    keep(thread, as: id)
    return thread
  }

  /// Keeps a new chat's thread under the ID Studio gave it.
  func keep(_ thread: ChatThread, as id: String) {
    threads[id] = thread
    recent.removeAll { $0 == id }
    recent.append(id)
    while recent.count > 6 { threads[recent.removeFirst()] = nil }
  }

  /// Changes a chat at once, and puts it back if Studio refuses.
  func change(_ conversation: ChatConversation, _ edit: ChatConversationEditInput, _ show: (inout ChatConversation) -> Void) {
    var next = conversation
    show(&next)
    session.tell(.chatConversationChanged(next))
    Task {
      let done = await session.perform {
        session.tell(.chatConversationChanged(try await session.send(API.putChatConversations(id: conversation.id, body: edit))))
      }
      if !done { session.tell(.chatConversationChanged(conversation)) }
    }
  }

  /// Deletes chats, each leaving at once and coming back if its own delete fails; those that failed return.
  func delete(_ chats: [ChatConversation]) async -> [ChatConversation] {
    list.remove(chats.map(\.id))
    var failed: [ChatConversation] = []
    for chat in chats {
      if await !session.perform({ _ = try await session.send(API.deleteChatConversations(id: chat.id)) }) {
        failed.append(chat)
        session.tell(.chatConversationChanged(chat))
      }
    }
    return failed
  }

  private func receive(_ event: StudioEvent) {
    work.receive(event)
    for thread in threads.values { thread.receive(event) }
    if let current, threads[current.id] !== current { current.receive(event) }
    switch event {
    case .chatDelta, .chatThinking, .chatMessage: break
    default: pace { [list] in list.receive(event) }
    }
    switch event {
    case .chatConversationDeleted(let removed): threads[removed.id] = nil
    case .chatTurn(let turn) where turn.status != "running":
      // A reply's end moves the chat's last change without saying so, which would leave it unread.
      Task {
        let last = threads[turn.conversationId]?.last ?? Int(Int32.max)
        guard let page = try? await session.send(API.getChatConversations(id: turn.conversationId, after: String(last))) else { return }
        session.tell(.chatConversationChanged(page.conversation))
      }
    case .chatPresetsChanged: Task { await readPresets() }
    case .mcpServerChanged: Task { await readServers() }
    case .characterSaved(let character):
      if let at = characters.firstIndex(where: { $0.id == character.id }) { characters[at] = character } else { characters.append(character) }
    case .characterDeleted(let removed): characters.removeAll { $0.id == removed.id }
    case .dreamProject: Task { await readProjects() }
    case .sharesChatChanged: Task { await readLinks() }
    case .modelLoading, .libraryFleetChanged: Task { await readModels() }
    case .accountChanged, .groupChanged, .groupDefault, .reset:
      Task { await refresh() }
      unsent.saveAll()
    default: break
    }
  }
}

/// Makes changes that much of the screen watches one at a time, some frames apart. A reply's end changes the
/// messages, the box, the toolbar and the list, which together take longer than a frame to draw.
final class Pace {
  private var waiting: [() -> Void] = []
  private var going = false

  func callAsFunction(_ change: @escaping () -> Void) {
    waiting.append(change)
    guard !going else { return }
    going = true
    Task {
      while !waiting.isEmpty {
        // Many at once would leave the last one long behind.
        if waiting.count > 8 {
          let all = waiting
          waiting = []
          for change in all { change() }
        } else {
          waiting.removeFirst()()
        }
        try? await Task.sleep(for: .milliseconds(25))
      }
      going = false
    }
  }
}

/// Text typed and not yet sent, by chat ("new" for one not started): kept on this device at once, and
/// on the account as soon as it takes it.
final class UnsentText {
  private unowned let session: Session
  private var waiting: [String: String]
  private var saving: Task<Void, Never>?

  init(session: Session) {
    self.session = session
    waiting = UserDefaults.standard.dictionary(forKey: Self.key) as? [String: String] ?? [:]
  }

  nonisolated static let key = "chat.unsent"
  private static let disk = DispatchQueue(label: "chat.unsent")

  /// Text the account has yet to take, which is newer than the account's own.
  subscript(chat: String) -> String? { waiting[chat] }

  func keep(_ text: String, for chat: String) {
    waiting[chat] = text
    store()
  }

  /// Saves one at a time with the newest text, so an older one never lands last. A failed one waits.
  func save(_ chat: String) {
    let before = saving
    saving = Task {
      await before?.value
      guard let text = waiting[chat] else { return }
      do {
        if chat == "new" {
          _ = try await session.send(API.patchPreferences(body: StorePreferencesInput(chatDraft: text)))
        } else {
          _ = try await session.send(API.putChatConversationsDraft(id: chat, body: ChatUnsentMessageInput(unsent: text)))
        }
      } catch StudioError.refused(let status, _, _) where status == 404 {
        // A deleted chat has nowhere to keep it.
      } catch {
        return
      }
      if waiting[chat] == text { waiting[chat] = nil }
      store()
    }
  }

  func saveAll() { waiting.keys.forEach(save) }

  func clear() {
    waiting = [:]
    store()
  }

  /// Writes off the main thread, in order, as every letter typed does this.
  private func store() {
    Self.disk.async { [waiting] in UserDefaults.standard.set(waiting, forKey: Self.key) }
  }
}

/// A saved setup to start a chat from: the account's own, or one offered to everyone.
nonisolated struct ChatPreset: Identifiable, Equatable {
  let saved: StoreChatPreset
  var everyone = false

  var name: String { saved.name }
  var id: String { name }
  var setup: ChatSetup {
    ChatSetup(
      model: saved.model, thinking: saved.thinking ?? "", instructions: saved.instructions ?? "",
      variety: saved.variety ?? "", servers: saved.servers)
  }
}

/// How a chat is set up, which a preset saves and picking one sets.
nonisolated struct ChatSetup: Equatable {
  var model = ""
  var thinking = ""
  var instructions = ""
  var variety = ""
  var servers: [String] = []

  func matches(_ other: Self) -> Bool {
    model == other.model && thinking == other.thinking && variety == other.variety
      && Set(servers) == Set(other.servers)
      && instructions.trimmingCharacters(in: .whitespacesAndNewlines) == other.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

nonisolated extension StoreChatPreset {
  var input: StoreChatPresetInput {
    StoreChatPresetInput(
      instructions: instructions, model: model, name: name, servers: servers, thinking: thinking,
      uncensored: uncensored, variety: variety)
  }
}
