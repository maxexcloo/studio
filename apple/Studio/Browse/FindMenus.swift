import StudioKit
import SwiftUI

/// What can be done with finds, a group at a time, for SwiftUI's menus and the native grid's.
struct FindRows {
  let session: Session
  let finds: [Find]
  var index = 0

  private var browse: BrowseStore { session.browse }
  private var find: Find { finds[0] }
  private var pictures: [FindPicture] { find.pictures }
  private var picture: FindPicture? { pictures.indices.contains(index) ? pictures[index] : nil }
  private var isModel: Bool { if case .model = find { true } else { false } }

  /// A find's whole menu, in one order on both sites: opening, making from it, rating, keeping it, then where it is from.
  func whole(select: (() -> Void)? = nil) -> [MenuGroup] {
    [
      MenuGroup(rows: (select.map { [.button("Select", "checkmark.circle", $0)] } ?? []) + making),
      MenuGroup(rows: ofModel),
      MenuGroup(rows: [
        MenuRow(title: "Like", symbol: "hand.thumbsup", does: .open(likes)),
        MenuRow(title: "Dislike", symbol: "hand.thumbsdown", does: .open([MenuGroup(rows: dislikes)])),
      ]),
      MenuGroup(rows: keeping),
      MenuGroup(rows: source),
    ].filter { !$0.rows.isEmpty }
  }

  // MARK: Making

  private var making: [MenuRow] {
    var rows: [MenuRow] = []
    if case .model(let model) = find { rows += installing(model) }
    guard let picture else { return rows }
    if !picture.video, !isModel { rows.append(make("Animate…", "film", browse.animate)) }
    if !isModel { rows.append(make("Edit…", "paintbrush", browse.edit)) }
    rows.append(make("Recreate…", "arrow.clockwise", browse.recreate))
    if !picture.video, !isModel { rows.append(make("Use as Reference…", "photo.badge.plus", browse.reference)) }
    if find.prompt != nil { rows.append(make("Use Prompt", "text.quote", browse.usePrompt)) }
    return rows
  }

  private func make(_ title: String, _ symbol: String, _ run: @escaping (Find, Int) async -> Void) -> MenuRow {
    .button(title, symbol) { [find, index] in Task { await run(find, index) } }
  }

  /// Installing or updating a model's newest version that runs here, or where it is in Library.
  private func installing(_ model: CivitaiModel) -> [MenuRow] {
    let civitai = browse.civitai
    guard let version = civitai.version(of: model, asked: nil) else { return [] }
    let old = civitai.older(than: version, of: model)
    if old == nil, let own = civitai.lora(version.libraryId) ?? civitai.installed(model.id) {
      guard session.administrator else { return [] }
      return [.button("Show in Library", "books.vertical") { [session] in session.router.open(.libraryItem(kind: "loras", id: own.id)) }]
    }
    guard civitai.canInstall(version, of: model), civitai.installing(version.id) == nil else { return [] }
    return [
      .button(old == nil ? "Install" : "Update", "arrow.down.circle") {
        Task { await civitai.install(version.id, replacing: old?.libraryId) }
      }
    ]
  }

  private var ofModel: [MenuRow] {
    guard case .model(let model) = find else { return [] }
    return [CivitaiQuery.Tab.images, .videos].map { tab in
      .button("More \(tab.title)", tab.symbol) { [browse] in
        browse.open(.civitai(CivitaiQuery().only(tab) { $0.model = .init(id: model.id, name: model.name) }))
      }
    }
  }

  // MARK: Rating

  /// Liked, each collection, a new one, then who and where to follow.
  var likes: [MenuGroup] {
    let lists: [MenuRow] = browse.collections(finds).map { .choice($0.name, on: $0.on, $0.toggle) }
    let main = MenuGroup(
      rows: [.choice("Liked", on: finds.allSatisfy(browse.liked)) { [browse, finds] in browse.toggleLike(finds) }] + lists
        + [.button("New Collection…", "plus") { [browse, finds] in browse.newCollection(finds, site: finds[0].site) }])
    let follows = finds.count == 1 ? follows : []
    return follows.isEmpty ? [main] : [main, MenuGroup(rows: follows)]
  }

  var follows: [MenuRow] {
    if find.site == .civitai {
      let civitai = browse.civitai
      return find.creator.map { creator in [follow(creator, civitai.follows(creator)) { civitai.toggleFollow(creator) }] } ?? []
    }
    let reddit = browse.reddit
    let members = [find.subreddit.map(RedditListing.Member.subreddit), find.creator.map(RedditListing.Member.user)].compactMap(\.self)
    return members.map { member in follow(member.label, reddit.follows(member)) { reddit.toggleFollow(member) } }
  }

  private func follow(_ name: String, _ following: Bool, _ toggle: @escaping () -> Void) -> MenuRow {
    .button("\(following ? "Unfollow" : "Follow") \(name)", following ? "person.badge.minus" : "person.badge.plus", toggle)
  }

  /// Hiding a find, then who made it or its subreddit.
  var dislikes: [MenuRow] { hiding(find.hideables) }

  /// Hiding who made it or its subreddit, where another button hides the find itself.
  var dislikesOthers: [MenuRow] { hiding(find.hideables.filter { $0.role != .item }) }

  private func hiding(_ things: [Hideable]) -> [MenuRow] {
    let hides = browse.hides(find.site)
    return things.map { thing in
      let hidden = hides.hides(thing)
      return .button("\(hidden ? "Show" : "Hide") \(thing.role == .item ? "This" : thing.name)", hidden ? "eye" : "eye.slash") {
        hides.toggle([thing])
      }
    }
  }

  // MARK: Keeping

  /// Its subreddit in a feed, itself in a project, on a character or in the gallery.
  var keeping: [MenuRow] {
    var rows: [MenuRow] = []
    if let subreddit = find.subreddit {
      rows.append(MenuRow(title: "Add Subreddit to Feed", symbol: "text.badge.plus", does: .open(Self.feeds(subreddit, session))))
    }
    if picture?.video == false, !isModel {
      rows.append(.button("Add to Character…", "person.crop.square") { [browse, find, index] in browse.sheet = .character(find, index: index) })
    }
    if session.has(plugin: "dream"), !(pictures.isEmpty && find.site == .reddit) {
      rows.append(MenuRow(title: "Add to Dream Project", symbol: "folder.badge.plus", does: .open(projects)))
    }
    return rows + imports
  }

  private var imports: [MenuRow] {
    guard !pictures.isEmpty else { return [] }
    let (browse, find, index) = (browse, find, index)
    var rows: [MenuRow] = []
    if let id = browse.imported(find, index) {
      rows.append(.button("Show in Gallery", "photo.on.rectangle") { [session] in session.router.open(.item(ItemRoute(id: id))) })
    } else {
      rows.append(.button("Import", "square.and.arrow.down") { Task { await browse.importOne(find, index) } })
    }
    if several {
      if browse.allImported(find), pictures.count > 1 {
        rows.append(.button("Show Run", "square.stack") { Task { await browse.showRun(of: find) } })
      } else {
        rows.append(.button("Import All", "square.and.arrow.down.on.square") { Task { await browse.importAll(find) } })
      }
    }
    return rows
  }

  private var several: Bool {
    switch find {
    case .model: true
    case .media(let item): item.postId != nil
    case .post(let post): post.media.count > 1
    }
  }

  /// Dream's projects, A–Z, to add finds to.
  var projects: [MenuGroup] {
    let (browse, finds) = (browse, finds)
    return [
      MenuGroup(rows: browse.projects.map { project in .button(project.name) { Task { await browse.add(finds, to: project) } } }),
      MenuGroup(rows: [.button("New Project…", "plus") { browse.newProject(finds) }]),
    ].filter { !$0.rows.isEmpty }
  }

  /// The feeds a subreddit is in, each turned on or off, and a new one.
  static func feeds(_ subreddit: String, _ session: Session) -> [MenuGroup] {
    let browse = session.browse
    let name = subreddit.lowercased()
    let feeds = browse.reddit.feeds.filter { $0.user == nil }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    return [
      MenuGroup(rows: feeds.map { feed in
        let on = feed.subreddits.contains(name)
        // Delete Feed takes away the last.
        if on, feed.subreddits.count == 1 { return MenuRow(title: feed.name, checked: true, does: .nothing) }
        return .choice(feed.name, on: on) { browse.reddit.toggle(name, in: feed) }
      }),
      MenuGroup(rows: [.button("New Feed…", "plus") { browse.sheet = .feed(FeedStart(subreddits: [name])) }]),
    ].filter { !$0.rows.isEmpty }
  }

  // MARK: Where it is from

  /// More like it, the post it came in, then its page on its site.
  var source: [MenuRow] {
    let (browse, find) = (browse, find)
    var rows: [MenuRow] = []
    if let subreddit = find.subreddit {
      rows.append(.button("More from r/\(subreddit)", "number") { browse.open(.reddit(browse.reddit.choices.query("/r/\(subreddit)"))) })
    }
    if let creator = find.creator {
      rows.append(.button("More from \(find.site == .reddit ? "u/" : "")\(creator)", "person") { browse.more(from: creator, like: find) })
    }
    if case .media(let item) = find, let post = item.postId {
      rows.append(.button("Whole Post", "square.on.square") {
        browse.open(.civitai(CivitaiQuery().only(item.video ? .videos : .images) {
          $0.post = .init(id: post, name: item.username.isEmpty ? "Post" : "\(item.username)'s Post")
        }))
      })
    }
    if let page = browse.page(find) {
      rows.append(.button("Open on \(find.site.title)", "arrow.up.right.square") { openPage(page) })
      rows.append(.button("Share…", "square.and.arrow.up") { sharePage(page) })
    }
    return rows
  }
}

/// A find's whole menu.
struct FindMenu: View {
  @Environment(Session.self) private var session
  let find: Find
  var index = 0
  var select: (() -> Void)?

  var body: some View { MenuGroups(groups: FindRows(session: session, finds: [find], index: index).whole(select: select)) }
}

/// The collections and projects a find can go in, each a menu in view.
struct FindKeeping: View {
  @Environment(Session.self) private var session
  let find: Find

  var body: some View {
    Menu("Collect", systemImage: "folder.badge.plus") { MenuGroups(groups: FindRows(session: session, finds: [find]).likes) }
      .help("Add to Collection")
    if session.has(plugin: "dream"), !(find.pictures.isEmpty && find.site == .reddit) {
      Menu("Project", systemImage: "moon.stars") { MenuGroups(groups: FindRows(session: session, finds: [find]).projects) }
        .help("Add to Dream Project")
    }
  }
}

private func openPage(_ page: URL) {
  #if os(iOS)
    UIApplication.shared.open(page)
  #else
    NSWorkspace.shared.open(page)
  #endif
}

/// The system's share sheet, from a menu no view of ours holds.
private func sharePage(_ page: URL) {
  #if os(iOS)
    openShareSheet(for: [page])
  #else
    guard let view = NSApp.keyWindow?.contentView else { return }
    let at = view.window.map { view.convert($0.mouseLocationOutsideOfEventStream, from: nil) } ?? .zero
    NSSharingServicePicker(items: [page]).show(relativeTo: CGRect(origin: at, size: CGSize(width: 1, height: 1)), of: view, preferredEdge: .minY)
  #endif
}

#if os(iOS)
  /// The share sheet over whatever is open, and what follows once it closes.
  func openShareSheet(for urls: [URL], closed: @escaping () -> Void = {}) {
    guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return closed() }
    var top = window.rootViewController
    while let next = top?.presentedViewController { top = next }
    let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
    // An app picked from it closes the sheet only once it has taken the files.
    sheet.completionWithItemsHandler = { activity, completed, _, _ in if completed || activity == nil { closed() } }
    sheet.popoverPresentationController?.sourceView = window
    sheet.popoverPresentationController?.sourceRect = CGRect(x: window.bounds.midX, y: window.bounds.midY, width: 1, height: 1)
    sheet.popoverPresentationController?.permittedArrowDirections = []
    top?.present(sheet, animated: true)
  }
#endif
