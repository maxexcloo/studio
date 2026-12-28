import StudioKit
import SwiftUI

/// Reddit's places, feeds and searches, and the posts the account liked.
struct RedditScreen: View {
  @Environment(Session.self) private var session
  @Environment(\.toolsInHeader) private var toolsInHeader
  @Environment(\.dynamicTypeSize) private var type
  private let root: Bool
  private let opens: String?

  @State private var chosen: RedditQuery?
  @State private var search = ""
  @State private var everywhere = false
  @State private var found: [RedditSubredditInfo] = []
  @State private var searching = false
  /// What the field last held that was acted on, so coming back to the screen changes nothing.
  @State private var acted: String
  @State private var filtering = false
  @State private var about = false
  @State private var selection: Set<Find.ID>?

  init(root: Bool = false, path: String? = nil, query: RedditQuery? = nil) {
    self.root = root
    opens = path
    _chosen = State(initialValue: query)
    let search = query.map { $0.liked ? $0.search : $0.listing.search } ?? ""
    _search = State(initialValue: search)
    _acted = State(initialValue: search)
  }

  private var browse: BrowseStore { session.browse }
  /// Whether Select fits in view beside the other tools.
  private var roomy: Bool {
    #if os(iOS)
      toolsInHeader
    #else
      true
    #endif
  }
  private var reddit: RedditStore { browse.reddit }
  private var query: RedditQuery { chosen ?? reddit.choices.query(opens ?? reddit.choices.home) }
  private var list: FindList { browse.list(.reddit(query)) }
  private var title: String { reddit.title(of: query) }
  /// The feed listed, if it is one.
  private var feed: RedditFeed? {
    query.source == .listing ? reddit.feeds.first { $0.place.lowercased() == query.listing.place.lowercased() } : nil
  }
  private var member: RedditListing.Member? { query.source == .listing ? query.listing.member : nil }

  var body: some View {
    let list = list
    FindGrid(list: list, selection: $selection) {
      header(list)
    } footer: {
      FindFooter(list: list)
    }
    .overlay { placeholder(list) }
    .selects($selection, in: list)
    .navigationTitle(title)
    .inlineTitle()
    .toolbar(removing: namesItself ? .title : nil)
    .toolbar { toolbar(list) }
    .searchable(text: $search, isPresented: $searching, prompt: query.liked ? "Search Liked" : "Search Reddit or Paste a Link")
    .findable()
    .searchSuggestions { if !query.liked { suggestions } }
    #if os(iOS)
      .searchToolbarBehavior(.minimize)
    #endif
    .onSubmit(of: .search) { submit(search, everywhere: everywhere) }
    .task(id: search) { await typed() }
    .task(id: query) { await list.load() }
    .task { browse.start(.reddit) }
    .onChange(of: reddit.feeds) { old, new in
      // The feed on screen shows its new subreddits.
      guard query.source == .listing, let was = old.first(where: { $0.place.lowercased() == query.listing.place.lowercased() }),
        let now = new.first(where: { $0.id == was.id }), now.place != was.place
      else { return }
      change { $0.listing.place = now.place }
    }
    .refreshable { await list.reload() }
    .choices(isPresented: $filtering) { RedditFilters().environment(session) }
    .sheet(isPresented: $about) { if let info = list.about { AboutPlace(info: info, title: title) } }
  }

  // MARK: Going

  private func change(_ edit: (inout RedditQuery) -> Void) {
    var next = query
    edit(&next)
    chosen = next
  }

  private func go(_ place: String) {
    search = ""
    var next = reddit.choices.query(place)
    next.kind = query.kind
    chosen = next
  }

  private func typed() async {
    guard search != acted else { return }
    acted = search
    let words = search.trimmingCharacters(in: .whitespacesAndNewlines)
    if query.liked {
      guard words != query.search, (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
      return change { $0.search = words }
    }
    if words.isEmpty {
      if !query.listing.search.isEmpty { change { $0.listing.search = "" } }
      found = []
      return
    }
    // Subreddits are looked up once typing rests.
    let name = words.replacing(/^(?i)\/?r\//, with: "")
    guard words != query.listing.search, name.wholeMatch(of: /[\w ]{2,40}/) != nil else { return found = [] }
    guard (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
    let answer = try? await session.send(API.getRedditSubreddits(q: name)).items
    if !Task.isCancelled { found = Array((answer ?? []).prefix(8)) }
  }

  /// Opens what a pasted link names, or searches for the words.
  private func submit(_ text: String, everywhere: Bool) {
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if query.liked { return change { $0.search = words } }
    switch RedditLink(words, redlib: reddit.redlib) {
    case .post(let id, let subreddit):
      search = ""
      closeSearch()
      session.router.open(.find(.post(id: id, subreddit: subreddit)))
    case .share(let subreddit, let code):
      search = ""
      closeSearch()
      Task {
        await session.perform {
          let post = try await session.send(API.getRedditShare(code: code, subreddit: subreddit))
          session.router.open(.find(.post(id: post.id, subreddit: post.subreddit)))
        }
      }
    case .place(let place, let sort, let period, let words):
      var next = reddit.choices.query(place, sort: sort, period: period, search: words)
      next.kind = query.kind
      search = words
      chosen = next
      closeSearch()
    case nil:
      guard !words.isEmpty else { return }
      search = words
      change {
        $0.listing.search = words
        $0.listing.everywhere = everywhere || !$0.listing.searchable
      }
      closeSearch()
    }
  }

  /// Closes the field on iPhone and iPad, where it covers the listing's tools or takes the next tap; what it searched for shows above the tiles.
  private func closeSearch() {
    #if os(iOS)
      (acted, search) = ("", "")
      searching = false
    #endif
  }

  // MARK: Searching

  @ViewBuilder private var suggestions: some View {
    let words = search.trimmingCharacters(in: .whitespacesAndNewlines)
    if words.isEmpty {
      ForEach(reddit.choices.recent, id: \.self) { place in
        Button { go(place) } label: { Label(reddit.title(of: place), systemImage: "clock") }
      }
    } else if words != query.listing.search {
      if let link = RedditLink(words, redlib: reddit.redlib) {
        Button { submit(words, everywhere: false) } label: {
          Label(name(of: link), systemImage: "link")
        }
      } else {
        if query.listing.searchable {
          Button { submit(words, everywhere: false) } label: { Label("“\(words)” in \(title)", systemImage: "magnifyingglass") }
        }
        Button { submit(words, everywhere: true) } label: { Label("“\(words)” in All of Reddit", systemImage: "globe") }
        ForEach(jumps(words), id: \.place) { jump in
          Button { go(jump.place) } label: { Label(jump.name, systemImage: jump.symbol) }
        }
      }
      ForEach(found, id: \.name) { info in
        Button { go("/r/\(info.name)") } label: {
          LabeledContent {
            if info.members > 0 { Text(info.members, format: .number.notation(.compactName)) }
          } label: {
            Label("r/\(info.name)", systemImage: "number")
          }
        }
      }
    }
  }

  private func name(of link: RedditLink) -> String {
    if case .place(let place, _, _, let words) = link { return words.isEmpty ? reddit.title(of: place) : "“\(words)” in \(reddit.title(of: place))" }
    return "Open Post"
  }

  /// Feeds, and subreddits and users followed, that a few letters name.
  private func jumps(_ words: String) -> [(name: String, place: String, symbol: String)] {
    let all =
      reddit.places.map { ($0.name, $0.place, "list.bullet") }
      + reddit.subreddits.map { ("r/\($0)", RedditListing.Member.subreddit($0).path, "number") }
      + reddit.users.map { ("u/\($0)", RedditListing.Member.user($0).path, "person") }
    return all.filter { $0.0.localizedCaseInsensitiveContains(words) }.prefix(4).map { (name: $0.0, place: $0.1, symbol: $0.2) }
  }

  // MARK: Header

  private func header(_ list: FindList) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if placesAbove { goPlaces.padding(.horizontal, 12) }
      if case .post = query.source {} else {
        ListingHeader(root: root) {
          Picker("Kind", selection: Binding { query.kind } set: { kind in
            reddit.choices.kind = kind
            change { $0.kind = kind }
          }) { ForEach(RedditQuery.Kind.allCases) { Text($0.title) } }
        } tools: {
          tools
        }
      }
      if hasOwn { PlaceActions { own } }
      if query.source == .listing, !query.listing.search.isEmpty {
        HStack(spacing: 8) {
          FilterChip(label: "Search: \(query.listing.search)") {
            search = ""
            change { $0.listing.search = "" }
          }
          if query.listing.searchable {
            Menu {
              Picker("Search In", selection: Binding { query.listing.everywhere } set: { on in change { $0.listing.everywhere = on } }) {
                Text(title).tag(false)
                Text("All of Reddit").tag(true)
              }
              .pickerStyle(.inline)
            } label: {
              Label(query.listing.everywhere ? "All of Reddit" : title, systemImage: "scope").font(.subheadline).lineLimit(1)
            }
          }
        }
        .padding(.horizontal, 12)
      } else if let info = list.about {
        Button { about = true } label: {
          HStack(spacing: 10) {
            if let icon = info.icon, !icon.isEmpty {
              RemoteImage(address: icon, size: CGSize(width: 32, height: 32)).clipShape(.circle).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 1) {
              Text(info.count).font(.caption).foregroundStyle(.secondary).monospacedDigit()
              if !info.description.isEmpty { Text(info.description).font(.caption).lineLimit(1) }
            }
            Spacer()
            Image(systemName: "info.circle").foregroundStyle(.secondary)
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("About \(title)")
        .padding(.horizontal, 16)
      }
      if list.searched {
        Text("Found by search, as this profile lists no posts.").font(.caption).foregroundStyle(.secondary).padding(.horizontal, 16)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 8)
  }

  @ViewBuilder private func placeholder(_ list: FindList) -> some View {
    if list.items.isEmpty {
      switch list.state {
      case .loading: ProgressView()
      case .failed(let message): LoadFailure(message: message) { await list.reload() }
      case .paused:
        ContentUnavailableView {
          Label("No Matches So Far", systemImage: "magnifyingglass")
        } description: {
          Text("Searched \(list.read.formatted())")
        } actions: {
          Button("Search More") { list.more() }.buttonStyle(.bordered)
        }
      case .ready, .done:
        ContentUnavailableView {
          Label(empty(list), systemImage: query.kind.symbol)
        } actions: {
          if list.read > 0, query.kind != .all { Button("Show All Kinds") { change { $0.kind = .all } }.buttonStyle(.bordered) }
        }
      }
    }
  }

  private func empty(_ list: FindList) -> String {
    if query.liked {
      return !query.search.isEmpty ? "No Matches" : reddit.likes.isEmpty ? "No Liked Posts" : query.kind == .all ? "Empty Collection" : "No \(query.kind.title)"
    }
    if !query.listing.search.isEmpty || list.read > 0 { return "No Matches" }
    if case .user = member { return "Hidden Profile" }
    return "No Posts"
  }

  // MARK: Toolbar

  @ToolbarContentBuilder private func toolbar(_ list: FindList) -> some ToolbarContent {
    if selection != nil {
      FindSelectionBar(list: list, selection: $selection)
    } else {
      if !placesAbove { ToolbarItem(placement: .principal) { goPlaces } }
      ToolbarItemGroup(placement: .primaryAction) {
        if !toolsInHeader { tools.labelStyle(.toolbar) }
        Menu("View", systemImage: "ellipsis") {
          if !roomy { Button("Select", systemImage: "checkmark.circle") { selection = [] }.disabled(list.items.isEmpty) }
          Section { FindArrangementMenu() }
          goTo
        }
        .accessibilityIdentifier("view-menu")
      }
    }
  }

  /// Whether the places menu sits above the tiles: large type, or a back button on iPhone, leaves the toolbar no room for it.
  private var placesAbove: Bool {
    #if os(iOS)
      type.isAccessibilitySize || !root && !toolsInHeader
    #else
      type.isAccessibilitySize
    #endif
  }

  /// Whether the places menu shows the title in full.
  private var namesItself: Bool {
    #if os(iOS)
      placesAbove
    #else
      true
    #endif
  }

  /// Goes elsewhere, from the title or above the tiles.
  private var goPlaces: some View {
    Menu { places } label: { PlacesLabel(title: title) }.accessibilityIdentifier("places")
  }

  /// What is done to a listing most.
  @ViewBuilder private var tools: some View {
    Button("Filters", systemImage: "line.3.horizontal.decrease") { filtering = true }.badge(reddit.choices.filters)
    Menu("Sort", systemImage: "arrow.up.arrow.down") { sorts }
    if query.kind != .posts, !query.liked {
      Button("Review", systemImage: "rectangle.stack") { session.router.open(.find(.review(.reddit(query)))) }
    }
    if roomy { Button("Select", systemImage: "checkmark.circle") { selection = [] }.disabled(list.items.isEmpty) }
  }

  @ViewBuilder private var sorts: some View {
    if query.liked {
      Picker("Sort", selection: Binding { query.likedSort } set: { sort in change { $0.likedSort = sort } }) {
        ForEach(RedditQuery.LikedSort.allCases) { Text($0.name) }
      }
      .pickerStyle(.inline)
    } else if !query.listing.search.isEmpty {
      ForEach([RedditListing.SearchSort.relevance, .hot, .top, .new, .comments]) { sort in
        if sort == .top {
          times("Top", on: query.listing.searchSort == .top, now: query.listing.searchPeriod) { order(search: .top, $0) }
        } else {
          Toggle(sort == .comments ? "Most Comments" : sort.rawValue.capitalized, isOn: Binding { query.listing.searchSort == sort } set: { _ in order(search: sort, .all) })
        }
      }
    } else {
      let user = if case .user = member { true } else { false }
      ForEach([RedditListing.Sort.hot, .new, .top, .rising, .controversial].filter { !(user && $0 == .rising) }) { sort in
        let on = query.listing.sort == sort || (user && sort == .hot && query.listing.sort == .rising)
        if sort.timed {
          times(sort.rawValue.capitalized, on: on, now: query.listing.period) { order(sort, $0) }
        } else {
          Toggle(sort.rawValue.capitalized, isOn: Binding { on } set: { _ in order(sort, query.listing.period) })
        }
      }
    }
  }

  private func times(_ name: String, on: Bool, now: RedditListing.Period, choose: @escaping (RedditListing.Period) -> Void) -> some View {
    Menu {
      ForEach(RedditListing.Period.allCases) { period in
        Toggle(period.title, isOn: Binding { on && now == period } set: { _ in choose(period) })
      }
    } label: {
      if on { Label("\(name) – \(now.title)", systemImage: "checkmark") } else { Text(name) }
    }
  }

  /// Each kind of place keeps the order it was last given.
  private func order(_ sort: RedditListing.Sort, _ period: RedditListing.Period) {
    reddit.choices[query.listing.place] = .init(sort: sort, period: period)
    change { ($0.listing.sort, $0.listing.period) = (sort, period) }
  }

  private func order(search sort: RedditListing.SearchSort, _ period: RedditListing.Period) {
    (reddit.choices.searchSort, reddit.choices.searchPeriod) = (sort, period)
    change { ($0.listing.searchSort, $0.listing.searchPeriod) = (sort, period) }
  }

  // MARK: Places

  @ViewBuilder private var places: some View {
    Section { ForEach(["", "/r/popular", "/r/all"], id: \.self) { place($0) } }
    let feeds = reddit.places
    Section {
      ForEach(feeds, id: \.id) { place($0.place) }
      if reddit.subreddits.count == 1 { place("/r/\(reddit.subreddits[0])") }
      Button("New Feed…", systemImage: "plus") { browse.sheet = .feed(FeedStart()) }
    }
    if reddit.subreddits.count > 1 {
      Menu("Subreddits", systemImage: "number") { ForEach(reddit.subreddits, id: \.self) { place(RedditListing.Member.subreddit($0).path) } }
    }
    if !reddit.users.isEmpty {
      Menu("Users", systemImage: "person.2") { ForEach(reddit.users, id: \.self) { place(RedditListing.Member.user($0).path) } }
    }
    Menu("Liked", systemImage: "hand.thumbsup") {
      liked("All Liked", nil)
      if reddit.likes.values.contains(where: { $0.lists.contains(RedditStore.liked) }), !reddit.collections.isEmpty {
        liked("In No Collection", RedditStore.liked)
      }
      ForEach(reddit.collections, id: \.self) { liked($0, $0) }
    }
    Section {
      Button("Hidden", systemImage: "eye.slash") { browse.sheet = .hidden(.reddit) }
      Button("Import & Export…", systemImage: "arrow.up.arrow.down.square") { browse.sheet = .feeds }
    }
  }

  private func place(_ place: String) -> some View {
    Toggle(reddit.title(of: place), isOn: Binding { query.source == .listing && query.listing.place.lowercased() == place.lowercased() } set: { _ in go(place) })
  }

  private func liked(_ name: String, _ collection: String?) -> some View {
    Toggle(name, isOn: Binding { query.source == .liked(collection: collection) } set: { _ in show(collection) })
  }

  private func show(_ collection: String?) {
    search = ""
    var next = RedditQuery()
    next.source = .liked(collection: collection)
    next.kind = .all
    chosen = next
  }

  /// What the place itself can have done.
  private var hasOwn: Bool {
    if case .liked(let name?) = query.source { return name != RedditStore.liked }
    guard query.source == .listing, query.listing.search.isEmpty else { return false }
    return member != nil || feed != nil || query.listing.place.contains("+")
  }

  /// Where Reddit opens, and the place on Reddit itself.
  @ViewBuilder private var goTo: some View {
    if query.source == .listing, query.listing.search.isEmpty {
      let place = query.listing.place
      Section {
        if hasOwn {
          Toggle("Open First", systemImage: "house", isOn: Binding { reddit.choices.home == place } set: { reddit.choices.home = $0 ? place : "" })
        }
        if let url = reddit.url(place.isEmpty ? "/" : place) { Link(destination: url) { Label("Open on Reddit", systemImage: "arrow.up.right.square") } }
      }
    }
  }

  @ViewBuilder private var own: some View {
    if case .liked(let name?) = query.source, name != RedditStore.liked {
      Section {
        Button("Rename Collection…", systemImage: "pencil") {
          browse.naming = NameRequest(title: "Rename Collection", action: "Rename", initial: name, taken: reddit.collections) {
            if await reddit.rename(collection: name, to: $0) { show($0) }
          }
        }
        Button("Delete Collection…", systemImage: "trash", role: .destructive) {
          browse.confirming = Confirmation(
            title: "Delete Collection", message: "“\(name)” is deleted; what is in it stays liked.", action: "Delete"
          ) { if await reddit.delete(collection: name) { show(nil) } }
        }
      }
    }
    if query.source == .listing, query.listing.search.isEmpty {
      let place = query.listing.place
      Section {
        if let member {
          let follows = reddit.follows(member)
          Button(follows ? "Unfollow" : "Follow", systemImage: follows ? "person.badge.minus" : "person.badge.plus") { reddit.toggleFollow(member) }
          switch member {
          case .subreddit(let name): Menu("Add to Feed", systemImage: "text.badge.plus") { MenuGroups(groups: FindRows.feeds(name, session)) }
          case .user(let name): Button("Comments", systemImage: "bubble.left.and.bubble.right") { browse.sheet = .userComments(name) }
          }
        }
        if let feed, feed.user == nil {
          Button("Edit Feed…", systemImage: "slider.horizontal.3") {
            browse.sheet = .feed(FeedStart(id: feed.id, name: feed.name, subreddits: feed.subreddits))
          }
          Button("Rename Feed…", systemImage: "pencil") { rename(feed) }
          Button("Copy as Multireddit", systemImage: "doc.on.doc") { copy(feed.subreddits.joined(separator: "+")) }
        } else if feed == nil, place.contains("+"), !reddit.places.contains(where: { $0.place == place }) {
          Button("Save as Feed…", systemImage: "text.badge.plus") {
            browse.sheet = .feed(FeedStart(subreddits: place.dropFirst(3).split(separator: "+").map(String.init)))
          }
        }
      }
      if let feed {
        Button("Delete Feed", systemImage: "trash", role: .destructive) {
          let before = reddit.feedInputs
          reddit.save(before.filter { $0.id != feed.id })
          go("")
          browse.notice = Notice(text: "Deleted \(feed.name)", action: ("Undo", { reddit.save(before) }))
        }
      }
    }
  }

  private func rename(_ feed: RedditFeed) {
    browse.naming = NameRequest(title: "Rename Feed", action: "Rename", initial: feed.name, taken: reddit.feeds.map(\.name)) { name in
      reddit.save(
        reddit.feedInputs.map { input in
          var input = input
          if input.id == feed.id { input.name = name }
          return input
        })
    }
  }
}

extension RedditChoices {
  /// How many choices leave posts out or cover them, past the usual.
  var filters: Int { [nsfw != .show, spoilers != .blur, hidesImported].count(where: \.self) }
}

extension RedditSubredditInfo {
  /// How many follow it, or a user's karma.
  var count: String {
    if let karma { return "\(karma.formatted(.number.notation(.compactName))) karma" }
    return members > 0 ? "\(members.formatted(.number.notation(.compactName))) members" : ""
  }
}

private struct RedditFilters: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    @Bindable var reddit = session.browse.reddit
    NavigationStack {
      Form {
        veil("NSFW", $reddit.choices.nsfw)
        veil("Spoilers", $reddit.choices.spoilers)
        Toggle("Hide Imported", isOn: $reddit.choices.hidesImported)
      }
      .formStyle(.grouped)
      .navigationTitle("Filters")
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Use Default") {
            let usual = RedditChoices()
            (reddit.choices.nsfw, reddit.choices.spoilers, reddit.choices.hidesImported) = (usual.nsfw, usual.spoilers, usual.hidesImported)
          }
          .disabled(reddit.choices.filters == 0)
        }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    .sheetSize()
  }

  private func veil(_ title: String, _ value: Binding<RedditChoices.Veil>) -> some View {
    Section(title) {
      Picker(title, selection: value) { ForEach(RedditChoices.Veil.allCases) { Text($0.title) } }.pickerStyle(.segmented).labelsHidden()
    }
  }
}

private struct AboutPlace: View {
  @Environment(\.dismiss) private var dismiss
  let info: RedditSubredditInfo
  let title: String

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          if !info.count.isEmpty { Text(info.count).foregroundStyle(.secondary) }
          Text(PlainHTML.markdown(info.description)).textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
      }
      .navigationTitle(title)
      .inlineTitle()
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .sheetSize()
  }
}
