import Foundation
import Observation
import StudioKit

/// A reply as it is written, apart from the messages before it so its words never touch their rows.
@Observable
final class StreamingReply {
  private(set) var blocks: [LiveBlock] = []
  fileprivate(set) var thinking = ""
  /// How long it thought, once its words began.
  fileprivate(set) var seconds: Int?
  /// The text its last block is in.
  @ObservationIgnored weak var pen: GrowingTextView?
  /// What shows, which `blocks` may be a few words behind.
  @ObservationIgnored private var written: [LiveBlock] = []

  var isEmpty: Bool { blocks.isEmpty && thinking.isEmpty }
  /// The lines its last block shows.
  var newest: [TextLine]? { written.last?.lines }

  /// Words go straight into the text they join, and SwiftUI hears of them once they need more room.
  fileprivate func write(_ next: [LiveBlock]) {
    guard next != written else { return }
    let joins = next.count == written.count && next.dropLast() == written.dropLast()
    let last = joins ? next.last.flatMap { last in written.last?.joined(by: last) == true ? last : nil } : nil
    written = next
    if let last {
      if pen?.write(last.lines) == true { return }
    } else {
      // The next words wait for a text of their own, as this one belongs to what came before.
      pen = nil
    }
    blocks = next
  }
}

/// One chat: its messages as rows, the reply being written, and what a person does in it.
@Observable
final class ChatThread {
  enum State: Equatable {
    case loading, ready, missing
    case failed(String)
  }

  /// "new" until Studio makes the chat for its first message.
  private(set) var id: String
  private(set) var conversation: ChatConversation? { didSet { settle() } }
  /// A reply is on its way, as the box and what follows the messages show it.
  private(set) var running = false
  /// The chat as its title and menu show it, without what each reply changes.
  private(set) var about: ChatConversation?
  private var replying: Bool { conversation?.status == "running" }
  /// Nothing in it can change now: a reply is being written, or Studio can't be reached.
  private(set) var locked = false
  private(set) var state: State
  private(set) var rows: [ChatRow] = [] { didSet { if rows.isEmpty != empty { empty = rows.isEmpty } } }
  private(set) var empty = true
  private(set) var queued: [ChatMessage] = []
  /// Shown from this device while Studio can't be reached, to read and not to change.
  private(set) var kept = false { didSet { settle() } }
  /// The items the chat has made, oldest first, as the viewer steps through them.
  private(set) var results: [Int] = []
  /// Replies that came since the chat was last read: the first, how many, and whether they were there as it opened.
  private(set) var unread: (first: Int, count: Int, waited: Bool)?
  /// The message whose text is being changed.
  var editing: Int?

  let reply = StreamingReply()
  let box: ChatBox
  @ObservationIgnored unowned let store: ChatStore
  private var session: Session { store.session }

  @ObservationIgnored private(set) var messages: [ChatMessage] = []
  @ObservationIgnored private let reader = ThreadReader()
  @ObservationIgnored private var runs: [String: StoreGallerySet] = [:]
  @ObservationIgnored private var thoughts: [Int: ChatReply.Thought] = [:]
  @ObservationIgnored private var names = CallNames()
  @ObservationIgnored private var draft = (text: "", thinking: "", turn: "", began: Date.now)
  @ObservationIgnored private var building: Task<Void, Never>?
  @ObservationIgnored private var stale = false
  @ObservationIgnored private var streaming: Task<Void, Never>?
  @ObservationIgnored private var grown = false
  /// The words of the reply shown last have a saved message on its way to take their place.
  @ObservationIgnored private var settling = false
  @ObservationIgnored private var settled: Int?
  /// The view the reply is being written in, and those finished replies keep. Below zero, clear of message IDs.
  @ObservationIgnored private var writing: Int?
  @ObservationIgnored private var places: [Int: Int] = [:]
  @ObservationIgnored private var loading: Task<Void, Never>?
  /// What came while the messages were being read, to go over them again.
  @ObservationIgnored private var missed: [StudioEvent]?
  @ObservationIgnored private var readTo: Int?
  /// The last message there was as the chat opened.
  @ObservationIgnored private var openedAt: Int?
  @ObservationIgnored private var opened = false
  @ObservationIgnored private var resultsTask: Task<Void, Never>?

  init(id: String, store: ChatStore) {
    self.id = id
    self.store = store
    state = .loading
    box = ChatBox(store: store)
    box.thread = self
  }

  /// A chat not yet started, holding what it was opened with.
  init(_ start: ChatStart, store: ChatStore) {
    id = "new"
    self.store = store
    state = .ready
    box = ChatBox(store: store)
    box.thread = self
    box.begin(start)
  }

  var isNew: Bool { id == "new" }
  /// Where a message, or the first shown after it, is drawn.
  func place(of message: Int) -> Int? { rows.first { $0.id >= message }?.place }
  var title: String { about?.title ?? (isNew ? "New Chat" : "") }
  var model: ChatModel? { store.model(for: about) }

  /// Much of the screen watches these, so each is set only as it changes, and in a frame of its own.
  private func settle() {
    store.pace { [self] in if running != replying { running = replying } }
    store.pace { [self] in if (replying || kept) != locked { locked = replying || kept } }
    guard var about = conversation else { return }
    (about.updatedAt, about.status, about.waiting, about.unsent) = (0, "", nil, nil)
    (about.turn, about.preview, about.next, about.error) = (nil, nil, [], nil)
    if self.about == nil { self.about = about } else { store.pace { [self] in if about != self.about { self.about = about } } }
  }

  // MARK: Reading

  func load() async {
    guard !isNew else { return }
    if loading == nil {
      loading = Task {
        await read()
        loading = nil
      }
    }
    await loading?.value
  }

  private func read() async {
    let id = id
    if state != .ready, let copy = await session.account.cache.chat(id), state != .ready {
      show(copy, messages: copy.messages)
      kept = true
    }
    missed = []
    do {
      let first = try await session.send(API.getChatConversations(id: id))
      var all = first.messages
      var after = first.nextAfter
      while after != 0 {
        let page = try await session.send(API.getChatConversations(id: id, after: String(after)))
        all += page.messages
        after = page.nextAfter
      }
      kept = false
      if let draft = first.draft, draft.turn == first.conversation.turn {
        self.draft = (draft.text, draft.thinking, draft.turn, .now)
        grow()
      }
      show(first, messages: all)
      let events = missed ?? []
      missed = nil
      for event in events { receive(event) }
      keep()
      readResults()
    } catch is CancellationError {
      missed = nil
    } catch StudioError.refused(404, _, _) {
      missed = nil
      vanish()
    } catch {
      missed = nil
      if state != .ready { state = .failed(error.localizedDescription) }
    }
  }

  private func show(_ page: ChatThreadPage, messages: [ChatMessage]) {
    conversation = page.conversation
    self.messages = messages
    box.offer(page.conversation.unsent)
    build()
  }

  /// The chat as this device keeps it, to open without a connection.
  private func keep() {
    guard let conversation, !isNew, !kept else { return }
    let (cache, messages) = (session.account.cache, messages)
    Task { await cache.save(conversation, messages: messages) }
  }

  /// What the chat has made, and each reply's run in the gallery.
  private func readResults() {
    resultsTask?.cancel()
    let id = id
    resultsTask = Task {
      async let made = session.send(API.getMedia(ids: "true", origin: ["chat"], originRef: id))
      async let sets = session.send(API.getSets(origin: ["chat"], originRef: id))
      if let made = try? await made, !Task.isCancelled { results = made.ids.sorted() }
      if let sets = try? await sets, !Task.isCancelled {
        let next = Dictionary(
          sets.items.compactMap { set in set.run.map { (String($0.dropFirst(id.count + 1)), set) } }, uniquingKeysWith: { first, _ in first })
        if next != runs {
          runs = next
          build()
        }
      }
    }
  }

  /// The chat was deleted, here or on another device.
  private func vanish() {
    state = .missing
    messages = []
    (rows, queued, unread) = ([], [], nil)
  }

  func use(_ names: CallNames) {
    guard names != self.names else { return }
    self.names = names
    if !messages.isEmpty { build() }
  }

  /// Reads the messages into rows off the main actor, one pass at a time.
  private func build() {
    stale = true
    guard building == nil else { return }
    building = Task {
      while stale {
        stale = false
        let settles = settling
        let reading = await reader.read(
          ThreadReader.Source(
            messages: messages, running: replying, contextFrom: conversation?.contextFrom, runs: runs, thoughts: thoughts, names: names))
        if state == .missing { break }
        for job in reading.jobs { _ = store.work.job(job) }
        if queued != reading.queued { queued = reading.queued }
        // The saved message takes the place of the words streamed for it in the same frame.
        if settles {
          settling = false
          if let writing, let settled { places[settled] = writing }
          (writing, settled) = (nil, nil)
          if !draft.text.isEmpty || !draft.thinking.isEmpty { grow() }
        }
        var next = reading.rows
        for at in next.indices { if let place = places[next[at].id] { next[at].place = place } }
        if let writing { next.append(.writing(writing)) }
        if rows != next { rows = next }
        if settles { clearReply() }
        if state != .ready { state = .ready }
        markRead()
      }
      building = nil
    }
  }

  // MARK: Streaming

  private func stream(_ part: WritableKeyPath<(text: String, thinking: String, turn: String, began: Date), String>, _ text: ChatStreamedText) {
    if draft.turn != text.turn { draft = ("", "", text.turn, .now) }
    draft[keyPath: part] += text.text
    grow()
  }

  /// Shows the reply so far; words that come while it is read wait for the next pass.
  private func grow() {
    grown = true
    guard streaming == nil, !settling else { return }
    streaming = Task {
      while grown, !settling {
        grown = false
        let draft = draft
        let blocks = await reader.grow(draft.text, turn: draft.turn)
        guard !settling, self.draft.turn == draft.turn, self.draft.text.hasPrefix(draft.text) else { continue }
        reply.write(blocks)
        if reply.thinking != draft.thinking { reply.thinking = draft.thinking }
        if !draft.text.isEmpty, !draft.thinking.isEmpty, reply.seconds == nil { reply.seconds = Self.seconds(since: draft.began) }
        if writing == nil, !reply.isEmpty {
          let place = min(places.values.min() ?? 0, 0) - 1
          writing = place
          rows.append(.writing(place))
        }
        // As often as words are read smoothly; each pass lays the end of the chat out again.
        try? await Task.sleep(for: .milliseconds(50))
      }
      streaming = nil
    }
  }

  private static func seconds(since began: Date) -> Int { max(1, Int(Date.now.timeIntervalSince(began).rounded())) }

  private func clearReply() {
    reply.write([])
    if !reply.thinking.isEmpty { reply.thinking = "" }
    if reply.seconds != nil { reply.seconds = nil }
  }

  private func endDraft() {
    draft = ("", "", draft.turn, .now)
    settling = true
  }

  // MARK: Read marks

  /// The person looks at the chat: it is read as far as it goes, after noting what came since.
  func open() {
    guard !isNew else { return }
    opened = true
    readTo = session.catalogue.preferences?.chatRead[id]?.message
    openedAt = nil
    markRead()
  }

  func close() { opened = false }

  func dismissUnread() {
    readTo = messages.last?.id
    if unread != nil { unread = nil }
  }

  private func markRead() {
    guard opened, !kept, let conversation, state == .ready else { return }
    let openedAt = openedAt ?? messages.last?.id ?? 0
    self.openedAt = openedAt
    if let readTo {
      let fresh = messages.filter { $0.role == "assistant" && $0.content?.isEmpty == false && $0.id > readTo }
      let next = fresh.first.map { (first: $0.id, count: fresh.count, waited: $0.id <= openedAt) }
      if next?.first != unread?.first || next?.count != unread?.count { unread = next }
    }
    store.list.markRead(conversation, message: messages.last?.id ?? 0)
  }

  // MARK: Events

  func receive(_ event: StudioEvent) {
    missed?.append(event)
    switch event {
    case .chatDelta(let text) where text.conversationId == id: stream(\.text, text)
    case .chatThinking(let text) where text.conversationId == id: stream(\.thinking, text)
    case .chatMessage(let new) where new.conversationId == id: receive(new.message)
    case .chatConversationChanged(let changed) where changed.id == id:
      conversation = changed
      build()
    case .chatDraftDropped(let dropped) where dropped.conversationId == id:
      // Studio starts the reply again, on the same turn.
      draft = ("", "", draft.turn, .now)
      clearReply()
    case .chatTurn(let turn) where turn.conversationId == id:
      if turn.status != "running" { endDraft() }
      if conversation?.turn == turn.turn {
        conversation?.status = turn.status
        conversation?.error = turn.error
      }
      build()
      if turn.status != "running" {
        keep()
        readResults()
      }
    case .chatMessagesDeleted(let removed) where removed.conversationId == id:
      messages.removeAll { removed.ids.contains($0.id) }
      build()
      keep()
    case .chatMessagesRemoved(let removed) where removed.conversationId == id:
      messages.removeAll { $0.id > removed.after && ($0.queue ?? "").isEmpty }
      build()
    case .chatConversationDeleted(let removed) where removed.id == id: vanish()
    case .characterDeleted(let removed): conversation?.characters.removeAll { $0 == removed.id }
    case .reset: Task { await load() }
    default: break
    }
  }

  private func receive(_ message: ChatMessage) {
    if message.role == "assistant" {
      if !draft.thinking.isEmpty {
        thoughts[message.id] = ChatReply.Thought(text: draft.thinking, seconds: reply.seconds ?? Self.seconds(since: draft.began))
      }
      settled = message.id
      endDraft()
    }
    if let at = messages.firstIndex(where: { $0.id == message.id }) { messages[at] = message } else { messages.append(message) }
    build()
  }

  // MARK: Doing

  /// The newest message the person sent, for ↑ to edit.
  var lastSaid: ChatMessage? { messages.last { $0.role == "user" && ($0.queue ?? "").isEmpty } }
  var last: Int? { messages.last?.id }
  var lastReply: String? { messages.last { $0.role == "assistant" && $0.content?.isEmpty == false }?.content }

  /// A whole reply's words, over every message of its turn.
  func words(ofTurn turn: String) -> String {
    messages.filter { $0.turn == turn && $0.role == "assistant" }.compactMap(\.content).filter { !$0.isEmpty }.joined(separator: "\n\n")
  }

  func stop() { act { API.postChatConversationsStop(id: $0) } }

  func regenerate(message: Int? = nil, on model: String? = nil, carryingOn: Bool = false) async {
    await answer(
      API.postChatConversationsRegenerate(
        id: id, body: ChatRegenerateRequestInput(continue: carryingOn ? true : nil, messageId: message, model: model ?? self.model?.id)))
  }

  func show(version: Int) async { await answer(API.postChatConversationsMessagesVersion(id: id, messageId: version)) }
  func steer(_ message: ChatMessage) async { await answer(API.postChatConversationsMessagesSteer(id: id, messageId: message.id)) }

  func delete(_ message: ChatMessage) {
    let id = id
    act { _ in API.deleteChatConversationsMessages(id: id, messageId: message.id) }
  }

  func edit(_ message: ChatMessage, to text: String) async -> Bool {
    await answer(
      API.putChatConversationsMessages(
        id: id, messageId: message.id,
        body: ChatEditedMessageInput(content: text, files: message.files.map(\.id), images: message.images, model: model?.id, timeZone: TimeZone.current.identifier)))
  }

  /// Copies the chat up to a message into a new one, whose ID it returns.
  func fork(at message: Int) async -> String? {
    var made: String?
    await session.perform {
      made = try await session.send(API.postChatConversationsFork(id: id, body: ChatForkRequestInput(messageId: message))).id
      // Studio doesn't announce a fork, so the chats beside it ask.
      Task { await store.list.reload() }
    }
    return made
  }

  func allow(_ call: ChatCall, always: Bool) async -> Bool {
    await answer(API.postChatConversationsCallsAllow(id: id, callId: call.id, body: ChatAllowRequestInput(always: always)))
  }

  /// Runs a call again as the person's own, with any arguments they changed.
  func run(_ call: ChatCall, with arguments: JSONValue? = nil) async throws {
    let answer = try await session.send(
      API.postChatConversationsCallsRun(id: id, callId: call.id, body: ChatRunRequestInput(arguments: arguments)))
    receive(.chatConversationChanged(answer))
  }

  /// Sends words of the app's own, such as Don't Allow.
  func say(_ text: String) async -> Bool {
    await answer(API.postChatConversationsMessages(id: id, body: ChatNewMessageInput(content: text, timeZone: TimeZone.current.identifier)))
  }

  func send(_ message: ChatNewMessageInput) async throws {
    receive(.chatConversationChanged(try await session.send(API.postChatConversationsMessages(id: id, body: message))))
  }

  /// Takes the chat Studio made for the first message, keeping everything on screen as it is.
  func adopt(_ made: ChatConversation) {
    id = made.id
    conversation = made
    store.keep(self, as: made.id)
    opened = true
  }

  @discardableResult
  private func answer(_ request: StudioRequest<ChatConversation>) async -> Bool {
    await session.perform { receive(.chatConversationChanged(try await session.send(request))) }
  }

  private func act(_ request: @escaping (String) -> StudioRequest<Nothing>) {
    Task { await session.perform { _ = try await session.send(request(id)) } }
  }
}
