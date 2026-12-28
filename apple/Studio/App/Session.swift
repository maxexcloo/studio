import Foundation
import Observation
import StudioKit
import SwiftUI

/// A signed-in account on one Studio: what every screen reads from and acts through.
@Observable
final class Session {
  @ObservationIgnored let account: StudioAccount
  /// The router of the window in front, which menus and actions open things in.
  private(set) var router = Router()
  /// What the Mac's Create window works from, new each time something opens it.
  var composing = (id: UUID(), start: ComposerStart.blank)
  /// Opens an item in a window of its own, where the device has windows.
  @ObservationIgnored var openWindow: ((Int) -> Void)?
  /// The models, LoRAs, templates and choices that making something draws on.
  @ObservationIgnored private(set) lazy var catalogue = Catalogue(session: self)
  @ObservationIgnored private(set) lazy var browse = BrowseStore(session: self)

  /// Dream's deck, projects and Taste, shared by their screens.
  @ObservationIgnored private(set) lazy var dream = Dream(session: self)

  /// Iterate's sessions, and the steps being made in them.
  @ObservationIgnored private(set) lazy var iterate = IterateStore(session: self)

  @ObservationIgnored private(set) lazy var library = Library(session: self)
  @ObservationIgnored private(set) lazy var maker = CharacterMaker(session: self)
  /// The chats, and what every chat draws on.
  @ObservationIgnored private(set) lazy var chat = ChatStore(session: self)

  @ObservationIgnored private(set) lazy var composer = Composer(session: self)
  @ObservationIgnored private(set) lazy var queue = Queue(session: self)

  @ObservationIgnored private(set) lazy var notifications = Notifications(session: self)

  private(set) var me: HttpapiMe?
  private(set) var offline = false
  /// What went wrong with something the person asked for, shown once.
  var problem: String?
  /// What was last said over any screen. One that could be taken back no longer can once another takes its place.
  private(set) var notice: Notice? { didSet { if oldValue?.id != notice?.id { oldValue?.lapsed?() } } }
  /// News that came while an Undo stood, which it would have taken away.
  @ObservationIgnored private var waiting: Notice?
  /// Items deleted but for their Undo, which no list shows.
  @ObservationIgnored private(set) var going: Set<Int> = []
  /// The item last brought in from outside Studio, which the gallery in front turns to.
  var brought: StoreMedia?
  /// The files being imported, and those that failed until they are cleared.
  var uploads: [Upload] = []

  @ObservationIgnored var ended: () -> Void = {}
  @ObservationIgnored private var listeners: [UUID: (StudioEvent) -> Void] = [:]
  @ObservationIgnored private var lists: [GalleryQuery: MediaList] = [:]
  @ObservationIgnored private var recent: [GalleryQuery] = []
  @ObservationIgnored private var refreshing: Task<Void, Never>?
  @ObservationIgnored private var reading: Task<Void, Never>?
  /// A read failed for want of a connection, so what it was for is still missing.
  @ObservationIgnored private var missed = false
  /// The reset being told only makes up for reads that failed, so a list that has what it asked for keeps its place.
  @ObservationIgnored private(set) var rereading = false

  init(account: StudioAccount) {
    self.account = account
    // The account as last seen opens the app before Studio answers, and while it can't.
    me = UserDefaults.standard.data(forKey: "me").flatMap { try? JSONDecoder().decode(HttpapiMe.self, from: $0) }
  }

  var problemShown: Binding<Bool> {
    Binding { self.problem != nil } set: { if !$0 { self.problem = nil } }
  }

  /// The places this Studio has: one whose plugins are off never shows.
  var places: [Place] { Place.tabs.filter(has) }

  func has(_ place: Place) -> Bool { place.plugins.isEmpty || place.plugins.contains(where: has(plugin:)) }

  var administrator: Bool { me?.role == "administrator" }

  func has(plugin: String) -> Bool { me?.enabledPlugins.contains(plugin) ?? false }

  func offers(_ route: Route) -> Bool { route.plugin.map(has) ?? true }

  func start() {
    refreshAccount()
    catalogue.start()
    if has(plugin: "chat") { chat.start() }
    queue.start()
    queue.refresh()
  }

  func stop() {
    refreshing?.cancel()
    reading?.cancel()
    notice = nil
    uploads.forEach(stop)
    catalogue.stop()
    chat.stop()
    queue.stop()
    listeners = [:]
    UserDefaults.standard.removeObject(forKey: "me")
  }

  // MARK: Asking Studio

  func send<R>(_ request: StudioRequest<R>) async throws -> R {
    do {
      let answer = try await account.client.send(request)
      offline = false
      return answer
    } catch let error as StudioError {
      note(error)
      throw error
    }
  }

  /// Runs something the person asked for, saying so if it fails.
  @discardableResult
  func perform(_ work: () async throws -> Void) async -> Bool {
    do {
      try await work()
      return true
    } catch is CancellationError {
      return false
    } catch {
      problem = error.localizedDescription
      return false
    }
  }

  /// Says what was done, with at most one way on from it.
  func say(_ text: String, _ kind: Notice.Kind = .done, action: String = "", run: (() -> Void)? = nil) {
    let next = Notice(text: text, kind: kind, action: run.map { (action, $0) })
    if notice?.undoes != nil, kind == .finished || kind == .failed { waiting = next } else { notice = next }
  }

  /// Says what was done with Undo beside it, which Edit's Undo names too.
  func say(_ text: String, undoes: String, undo: @escaping () -> Void) {
    notice = Notice(text: text, action: ("Undo", undo), undoes: undoes)
  }

  /// Hides something at once but does the work only once Undo has gone. Should the app close first, nothing has been lost.
  func hold(_ text: String, undoes: String, undo: @escaping () -> Void, then work: @escaping () -> Void) {
    notice = Notice(text: text, action: ("Undo", undo), undoes: undoes, lapsed: work)
  }

  /// Says work was sent to Studio, opens it in Activity, and says once it has come.
  func began(_ text: String, _ jobs: [StoreJob] = []) {
    queue.await(jobs)
    say(text, action: "View") { [self] in
      if jobs.count == 1 { router.show(job: jobs[0].id, in: queue) } else { router.sheet = .activity }
    }
  }

  /// Something done with several items, which ends their selection.
  struct Finished: Equatable {
    let id = UUID()
    let items: Set<Int>
  }
  private(set) var finished: Finished?

  func finished(with items: [Int]) { finished = Finished(items: Set(items)) }

  /// Copies words, saying what they were.
  func copy(_ thing: String, _ text: String) {
    #if os(iOS)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
    say("\(thing) Copied")
  }

  /// Does what a notice offers, which leaves nothing to lapse.
  func act(on notice: Notice) {
    if self.notice?.id == notice.id {
      self.notice?.lapsed = nil
      settle()
    }
    notice.action?.run()
  }

  /// Takes a notice away, unless another has its place already.
  func quiet(_ notice: Notice) { if self.notice?.id == notice.id { settle() } }

  private func settle() {
    notice = waiting
    waiting = nil
  }

  /// Deletes an item, which leaves every list at once and Studio once Undo has gone.
  func delete(_ item: StoreMedia) {
    let what = item.kind == "video" ? "Video" : item.kind == "audio" ? "Audio" : "Image"
    going.insert(item.id)
    lists.values.forEach { $0.hide(item.id) }
    let back = { [self] in
      going.remove(item.id)
      lists.values.forEach { $0.unhide(item.id) }
    }
    hold("\(what) Deleted", undoes: "Delete \(what)", undo: back) { [self] in
      Task { if await delete([item.id]) { going.remove(item.id) } else { back() } }
    }
  }

  /// Takes the router of the window that came to the front.
  func front(_ router: Router) { if self.router !== router { self.router = router } }

  /// Queues work, saying what began. Returns the job, or nothing if Studio refused it.
  @discardableResult
  func submit(_ job: HttpapiJobFormInput, saying notice: String) async -> StoreJob? {
    var queued: StoreJob?
    if await perform({ queued = try await send(API.postJobs(body: job)) }) { began(notice, queued.map { [$0] } ?? []) }
    return queued
  }

  private func note(_ error: StudioError) {
    switch error {
    case .offline, .unreachable: (offline, missed) = (true, true)
    default: if error.isSignedOut { ended() }
    }
  }

  private func refreshAccount() {
    refreshing?.cancel()
    refreshing = Task {
      guard let me = try? await send(API.getMe()), !Task.isCancelled else { return }
      self.me = me
      UserDefaults.standard.set(try? JSONEncoder().encode(me), forKey: "me")
      if has(plugin: "chat") { chat.start() }
      await notifications.refresh()
    }
  }

  /// Waits for the account to be read, as a new one's plugins aren't known until then.
  func known() async {
    while me == nil, let reading = refreshing {
      await reading.value
      if reading == refreshing { return }
    }
  }

  // MARK: Live updates

  func listen(_ listener: @escaping (StudioEvent) -> Void) -> UUID {
    let id = UUID()
    listeners[id] = listener
    return id
  }

  /// Tells every open screen of a change before Studio's own event brings it.
  func tell(_ event: StudioEvent) { listeners.values.forEach { $0(event) } }

  func unlisten(_ id: UUID) { listeners[id] = nil }

  /// Reads Studio's changes once for every window, pausing in the background, where Studio sends notifications instead.
  func live(paused: Bool) {
    guard paused == (reading != nil) else { return }
    reading?.cancel()
    reading = nil
    guard !paused else { return }
    reading = Task { [weak self, events = account.events] in
      do {
        for try await update in events.updates() { self?.receive(update) }
      } catch {
        self?.ended()
      }
    }
  }

  private func receive(_ update: EventStream.Update) {
    switch update {
    case .opened:
      offline = false
      // What changed while the events were lost comes from reading the queue again.
      queue.refresh()
      if missed {
        missed = false
        refreshAccount()
        rereading = true
        tell(.reset)
        rereading = false
      }
    case .lost:
      offline = true
    case .event(let event):
      switch event {
      case .accountChanged, .groupChanged, .groupDefault, .reset: refreshAccount()
      default: break
      }
      tell(event)
      let cache = account.cache
      Task { await cache.apply(event) }
      switch event {
      case .mediaDeleted(let gone): Task { await Spotlight.forget([gone.id]) }
      case .galleryPurged(let gone): Task { await Spotlight.forget(gone.ids) }
      default: break
      }
    }
  }

  // MARK: Lists of items

  /// The list a query names, kept while it is among the last few used so going back finds it as it was.
  func list(_ query: GalleryQuery) -> MediaList {
    recent.removeAll { $0 == query }
    recent.append(query)
    if let list = lists[query] { return list }
    while recent.count > 8 {
      if let old = lists.removeValue(forKey: recent.removeFirst()) { old.close() }
    }
    let list = MediaList(query: query, session: self)
    lists[query] = list
    return list
  }
}

extension View {
  /// Follows Studio's events while the view shows.
  func onStudioEvent(_ perform: @escaping (StudioEvent) -> Void) -> some View {
    modifier(Listening(perform: perform))
  }
}

private struct Listening: ViewModifier {
  @Environment(Session.self) private var session
  let perform: (StudioEvent) -> Void

  func body(content: Content) -> some View {
    content.task {
      let id = session.listen(perform)
      defer { session.unlisten(id) }
      try? await Task.sleep(for: .seconds(Int32.max))
    }
  }
}
