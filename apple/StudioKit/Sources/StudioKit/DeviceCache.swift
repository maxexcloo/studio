import Foundation

/// The items and chats seen lately, to open without a connection. They are copies to look at, not to change.
public actor DeviceCache {
  private let itemFiles: FileStore
  private let chatFiles: FileStore
  private let jobFiles: FileStore
  /// The last event taken, which the next waits for: two changing one chat at once would lose the first's change.
  private var last: Task<Void, Never>?

  init(directory: URL) {
    itemFiles = FileStore(directory: directory.appending(path: "items", directoryHint: .isDirectory), limit: 8 << 20)
    chatFiles = FileStore(directory: directory.appending(path: "chats", directoryHint: .isDirectory), limit: 32 << 20)
    jobFiles = FileStore(directory: directory.appending(path: "jobs", directoryHint: .isDirectory), limit: 4 << 20)
  }

  public func save(_ items: [StoreMedia]) async {
    for item in items { await write(item, to: String(item.id), in: itemFiles) }
  }

  /// The items kept, newest first.
  public func items() async -> [StoreMedia] {
    await itemFiles.all().compactMap { read($0) as StoreMedia? }.sorted { ($0.createdAt, $0.id) > ($1.createdAt, $1.id) }
  }

  public func item(_ id: Int) -> StoreMedia? {
    itemFiles.read(String(id)).flatMap { read($0) }
  }

  public func save(_ chat: ChatThreadPage) async {
    await write(chat, to: fileName(chat.conversation.id), in: chatFiles)
  }

  /// A chat with every message, however many pages it was read in.
  public func save(_ conversation: ChatConversation, messages: [ChatMessage]) async {
    await save(ChatThreadPage(conversation: conversation, draft: nil, messages: messages, nextAfter: 0))
  }

  /// Finished runs, so a chat shows what its calls made.
  public func save(_ jobs: [StoreJob]) async {
    for job in jobs { await write(job, to: String(job.id), in: jobFiles) }
  }

  public func jobs(_ ids: [Int]) -> [StoreJob] {
    ids.compactMap { id in jobFiles.read(String(id)).flatMap { read($0) } }
  }

  /// The chats kept, the latest changed first.
  public func chats() async -> [ChatThreadPage] {
    await chatFiles.all().compactMap { read($0) as ChatThreadPage? }
      .sorted { $0.conversation.updatedAt > $1.conversation.updatedAt }
  }

  public func chat(_ id: String) -> ChatThreadPage? {
    chatFiles.read(fileName(id)).flatMap { read($0) }
  }

  /// Drops what an event deleted and updates what it changed, if it is kept. Each waits for the one before, whose
  /// change it would otherwise write over.
  public func apply(_ event: StudioEvent) async {
    let before = last
    let taking = Task {
      await before?.value
      await take(event)
    }
    last = taking
    await taking.value
  }

  private func take(_ event: StudioEvent) async {
    switch event {
    case .mediaDeleted(let removed): await itemFiles.remove(String(removed.id))
    case .galleryPurged(let removed): for id in removed.ids { await itemFiles.remove(String(id)) }
    case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item):
      if itemFiles.read(String(item.id)) != nil { await save([item]) }
    case .chatConversationDeleted(let removed): await chatFiles.remove(fileName(removed.id))
    case .chatConversationChanged(let conversation): await change(conversation.id) { $0.conversation = conversation }
    case .chatTurn(let turn):
      await change(turn.conversationId) { chat in
        guard chat.conversation.turn == turn.turn else { return }
        (chat.conversation.status, chat.conversation.error) = (turn.status, turn.error)
      }
    case .chatMessage(let new):
      await change(new.conversationId) { chat in
        if let place = chat.messages.firstIndex(where: { $0.id == new.message.id }) {
          chat.messages[place] = new.message
        } else {
          chat.messages.append(new.message)
        }
      }
    case .chatMessagesDeleted(let removed):
      await change(removed.conversationId) { chat in chat.messages.removeAll { removed.ids.contains($0.id) } }
    case .chatMessagesRemoved(let removed):
      await change(removed.conversationId) { chat in chat.messages.removeAll { $0.id > removed.after && $0.queue?.isEmpty != false } }
    default: break
    }
  }

  func close() async {
    await itemFiles.close()
    await chatFiles.close()
    await jobFiles.close()
  }

  private func change(_ id: String, _ edit: (inout ChatThreadPage) -> Void) async {
    guard var chat = chat(id) else { return }
    edit(&chat)
    await save(chat)
  }

  private func write(_ value: some Encodable, to name: String, in files: FileStore) async {
    if let data = try? JSONEncoder().encode(value) { await files.write(data, to: name) }
  }

  /// Nothing, for a copy an older app wrote in a shape this one can't read.
  private func read<Value: Decodable>(_ data: Data) -> Value? {
    try? JSONDecoder().decode(Value.self, from: data)
  }
}
