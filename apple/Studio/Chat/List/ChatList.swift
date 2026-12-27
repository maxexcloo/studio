import Foundation
import Observation
import StudioKit

/// The chats: every one, or those a search and filters keep, page by page and current.
@Observable
final class ChatList {
  enum Sort: String, CaseIterable, Identifiable {
    case active = "", activeReverse, newest, oldest, name, nameReverse

    var id: Self { self }

    var title: String {
      switch self {
      case .active: "Recently Active"
      case .activeReverse: "Least Recently Active"
      case .newest: "Newest First"
      case .oldest: "Oldest First"
      case .name: "Name A–Z"
      case .nameReverse: "Name Z–A"
      }
    }
  }

  struct Query: Equatable {
    var search = ""
    var sort = Sort.active
    var media = false
    var pinned = false
    var model = ""

    var filters: Int { (media ? 1 : 0) + (pinned ? 1 : 0) + (model.isEmpty ? 0 : 1) }
    var plain: Bool { self == Query() }
  }

  struct Group: Identifiable {
    let id: String
    var chats: [ChatConversation]
  }

  enum State: Equatable {
    case loading, ready
    case failed(String)
  }

  var query = Query() { didSet { if query != oldValue { saveQuery() } } }
  private(set) var groups: [Group] = []
  private(set) var facets: ChatConversationFacets?
  private(set) var state = State.loading
  private(set) var chats: [ChatConversation] = []
  /// Read marks made here that the account's own have yet to catch up with.
  private var marks: [String: Int] = [:]

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var after = ""
  @ObservationIgnored private var shown: Query?
  @ObservationIgnored private var more: Task<Void, Never>?

  init(session: Session) {
    self.session = session
    let saved = UserDefaults.standard.dictionary(forKey: "chat.list") ?? [:]
    query.sort = (saved["sort"] as? String).flatMap(Sort.init) ?? .active
    query.media = saved["media"] as? Bool ?? false
    query.pinned = saved["pinned"] as? Bool ?? false
    query.model = saved["model"] as? String ?? ""
  }

  private func saveQuery() {
    UserDefaults.standard.set(
      ["sort": query.sort.rawValue, "media": query.media, "pinned": query.pinned, "model": query.model], forKey: "chat.list")
  }

  // MARK: Reading

  func load() async {
    let query = query
    if shown != query {
      more?.cancel()
      more = nil
      if chats.isEmpty, query.plain {
        // What the device last saw stands in until Studio answers, and while it can't.
        let kept = await session.account.cache.chats().map(\.conversation)
        if chats.isEmpty { show(kept) }
      }
    }
    await reload()
  }

  func reload() async {
    let query = query
    do {
      let page = try await session.send(request(query, after: nil))
      guard query == self.query else { return }
      shown = query
      after = page.nextAfter
      if let facets = page.facets { self.facets = facets }
      show(page.items)
      state = .ready
    } catch is CancellationError {
    } catch {
      if shown != query, !query.plain { show([]) }
      state = chats.isEmpty ? .failed(error.localizedDescription) : .ready
    }
  }

  /// Reads the next page once the list shows a chat near its end.
  func reached(_ id: String) {
    guard more == nil, !after.isEmpty, chats.suffix(15).contains(where: { $0.id == id }) else { return }
    let (query, from) = (query, after)
    more = Task {
      defer { more = nil }
      guard let page = try? await session.send(request(query, after: from)), !Task.isCancelled, query == self.query else { return }
      after = page.nextAfter
      let known = Set(chats.map(\.id))
      show(chats + page.items.filter { !known.contains($0.id) })
    }
  }

  private func request(_ query: Query, after: String?) -> StudioRequest<ChatConversationPage> {
    let search = query.search.trimmingCharacters(in: .whitespaces)
    return API.getChatConversations(
      after: after, media: query.media ? "true" : nil, model: query.model.isEmpty ? nil : query.model,
      pinned: query.pinned ? "true" : nil, q: search.isEmpty ? nil : search, sort: query.sort == .active ? nil : query.sort.rawValue)
  }

  // MARK: Showing

  /// Gathers the chats under Pinned, then by when they last changed where that is the order.
  func show(_ next: [ChatConversation]) {
    chats = next
    let calendar = Calendar.current
    let today = calendar.startOfDay(for: .now)
    func start(_ days: Int) -> Int { Int((calendar.date(byAdding: .day, value: -days, to: today) ?? today).timeIntervalSince1970 * 1000) }
    let starts = [("Today", start(0)), ("Yesterday", start(1)), ("Previous 7 Days", start(7))]
    var groups: [Group] = []
    func add(_ chat: ChatConversation, to id: String) {
      if let at = groups.firstIndex(where: { $0.id == id }) { groups[at].chats.append(chat) } else { groups.append(Group(id: id, chats: [chat])) }
    }
    for chat in next where chat.pinned == true { add(chat, to: "Pinned") }
    for chat in next where chat.pinned != true {
      add(chat, to: query.sort == .active ? starts.first { chat.updatedAt >= $0.1 }?.0 ?? "Earlier" : "")
    }
    self.groups = groups
  }

  func remove(_ ids: [String]) { show(chats.filter { !ids.contains($0.id) }) }

  /// Whether a chat changed since it was last read on any of the account's devices.
  func unread(_ chat: ChatConversation) -> Bool {
    let preferences = session.catalogue.preferences
    let since = [preferences?.chatRead[chat.id]?.at ?? preferences?.chatReadFrom, marks[chat.id]].compactMap(\.self).max()
    return since.map { chat.updatedAt > $0 } ?? false
  }

  func markRead(_ chat: ChatConversation, message: Int) {
    guard let preferences = session.catalogue.preferences else { return }
    let read = preferences.chatRead[chat.id]
    guard read?.at != chat.updatedAt || read?.message != message, marks[chat.id] ?? 0 < chat.updatedAt || read == nil else { return }
    marks[chat.id] = chat.updatedAt
    let change = StorePreferencesInput(
      chatRead: [chat.id: StoreChatReadInput(at: chat.updatedAt, message: message)],
      chatReadFrom: preferences.chatReadFrom == nil ? Int(Date.now.timeIntervalSince1970 * 1000) : nil)
    Task { _ = try? await session.send(API.patchPreferences(body: change)) }
  }

  // MARK: Events

  func receive(_ event: StudioEvent) {
    switch event {
    case .chatConversationChanged(let chat):
      // The list leaves out chats with nothing said yet.
      let listed = chat.preview?.isEmpty == false || chat.cover != nil
      if query.plain {
        let others = chats.filter { $0.id != chat.id }
        guard listed else { return show(others) }
        let at = others.firstIndex { $0.updatedAt <= chat.updatedAt } ?? others.count
        show(Array(others[..<at]) + [chat] + others[at...])
      } else {
        // A search or filter decides what it holds, so a change only updates what is there.
        show(chats.flatMap { each -> [ChatConversation] in
          guard each.id == chat.id else { return [each] }
          var next = chat
          next.match = each.match
          return listed ? [next] : []
        })
      }
    case .chatConversationDeleted(let removed): remove([removed.id])
    case .chatTurn(let turn):
      show(chats.map { chat in
        guard chat.id == turn.conversationId, chat.turn == turn.turn else { return chat }
        var chat = chat
        (chat.status, chat.error) = (turn.status, turn.error)
        return chat
      })
    case .reset: Task { await reload() }
    default: break
    }
  }
}
