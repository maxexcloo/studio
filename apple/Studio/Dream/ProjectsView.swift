import StudioKit
import SwiftUI

/// What Dream works towards: its projects, how each is going and its share of turns.
struct ProjectsView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  private enum Sort: String { case name, newest, oldest }

  @AppStorage("dream.projects.sort") private var sort = Sort.name
  @State private var search = ""
  @State private var enabled: Bool?
  @State private var suggesting = false
  @State private var editing: ProjectForm.Start?
  @State private var deleting: DreamProject?

  private var dream: Dream { session.dream }

  var body: some View {
    RemoteView(remote: dream.projects) { all in
      let shown = arranged(all)
      Form {
        ForEach(suggested, id: \.id) { proposal in
          Section {
            ProposalView(proposal: proposal, dream: dream)
          } header: {
            if proposal.id == suggested.first?.id { Text("Suggested") }
          }
        }
        ForEach(shown, id: \.id) { project in
          Section {
            ProjectRows(project: project) { editing = .project(project) } delete: { deleting = project }
          } header: {
            if !suggested.isEmpty, project.id == shown.first?.id { Text("Your Projects") }
          }
        }
      }
      .formStyle(.grouped)
      .overlay {
        if shown.isEmpty, suggested.isEmpty {
          if all.isEmpty {
            ContentUnavailableView {
              Label("No Projects", systemImage: "folder")
            } actions: {
              Button("New Project") { editing = .new }.buttonStyle(.bordered)
            }
          } else {
            ContentUnavailableView("No Matches", systemImage: "magnifyingglass")
          }
        }
      }
      .refreshable {
        await dream.projects.reload()
        await dream.inbox.reload()
      }
    }
    .navigationTitle("Projects")
    .searchable(text: $search, prompt: "Search Projects")
    .findable()
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .searchToolbarBehavior(.minimize)
    #endif
    .toolbar { toolbar }
    .follows(dream.inbox)
    .follows(dream.characters)
    .sheet(item: $editing) { ProjectForm(start: $0, dream: dream).environment(session).environment(router) }
    .deletes($deleting, dream)
    .notices(dream)
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      Menu("View", systemImage: "line.3.horizontal.decrease") {
        Picker("Sort", selection: $sort) {
          Text("Name").tag(Sort.name)
          Text("Newest First").tag(Sort.newest)
          Text("Oldest First").tag(Sort.oldest)
        }
        Picker("Status", selection: $enabled) {
          Text("Any Status").tag(Bool?.none)
          Text("Disabled").tag(Optional(false))
          Text("Enabled").tag(Optional(true))
        }
      }
      .badge(enabled == nil ? 0 : 1)
      Menu("Suggestions", systemImage: "sparkles") {
        Button("Suggest Now", systemImage: "sparkles") {
          suggesting = true
          Task {
            await dream.suggest()
            suggesting = false
          }
        }
        .disabled(suggesting)
        if dream.inbox.value?.isEmpty == false {
          Button {
            dream.clearSuggestions()
          } label: {
            Label("Clear Suggestions", systemImage: "xmark")
            Text("Changes to projects too.")
          }
        }
      }
      Button("New Project", systemImage: "plus") { editing = .new }
    }
  }

  private var suggested: [DreamProposal] {
    let find = search.trimmingCharacters(in: .whitespaces)
    return enabled != nil ? [] : dream.suggestedProjects.filter { find.isEmpty || "\($0.title) \($0.why ?? "")".localizedStandardContains(find) }
  }

  private func arranged(_ all: [DreamProject]) -> [DreamProject] {
    let find = search.trimmingCharacters(in: .whitespaces)
    return all.filter { project in
      (find.isEmpty || "\(project.name) \(project.brief.description)".localizedStandardContains(find))
        && (enabled == nil || project.enabled == enabled)
    }
    .sorted { a, b in
      switch sort {
      case .name: a.name.localizedStandardCompare(b.name) == .orderedAscending
      case .newest: a.id > b.id
      case .oldest: a.id < b.id
      }
    }
  }
}

extension View {
  fileprivate func deletes(_ project: Binding<DreamProject?>, _ dream: Dream, done: @escaping () -> Void = {}) -> some View {
    confirmationDialog(
      "Delete \(project.wrappedValue?.name ?? "")", isPresented: project.presence(), titleVisibility: .visible,
      presenting: project.wrappedValue
    ) { chosen in
      Button("Delete", role: .destructive) {
        dream.delete(chosen)
        done()
      }
    } message: { _ in
      Text("Dream stops making cards for it. Existing ones stay in your gallery.")
    }
  }
}

/// A project's own actions, held or right-clicked.
private struct ProjectMenu: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let project: DreamProject
  var open: (() -> Void)?
  let edit: () -> Void
  let delete: () -> Void

  var body: some View {
    Toggle(isOn: Binding { project.favoured } set: { on in session.dream.save(project) { $0.favoured = on } }) {
      Label("Higher Priority", systemImage: "arrow.up.circle")
      Text("Doubles its share of Dream.")
    }
    Section {
      Button("Edit", systemImage: "pencil", action: edit)
      if let open { Button("Open", systemImage: "arrow.up.right", action: open) }
      if project.unseen > 0 {
        Button("Show in Dream", systemImage: "moon.stars") { session.dream.show(project, in: router) }
      }
      Button("Show in Gallery", systemImage: "photo.on.rectangle") {
        router.open(.gallery(.dreamProject(project)))
      }
    }
    Section { Button("Delete", systemImage: "trash", role: .destructive, action: delete) }
  }
}

extension Dream {
  /// Narrows the deck to a project's cards, and goes there.
  fileprivate func show(_ project: DreamProject, in router: Router) {
    var view = deck.view
    view.clear()
    view.kind = ""
    view.project = String(project.id)
    deck.view = view
    if !router.single { router[.dream] = [] }
    router.go(.dream)
  }
}

extension GalleryQuery {
  /// What Dream made for a project.
  fileprivate static func dreamProject(_ project: DreamProject) -> Self {
    GalleryQuery(view: .source(origin: "dream", ref: String(project.id), name: project.name))
  }
}

extension DreamProject {
  /// How it is going; a share says nothing of a project that takes every turn or none.
  func stats(discarded: Bool = false) -> [(name: String, value: String)] {
    func some(_ count: Int) -> String { count > 0 ? count.formatted() : "–" }
    return [("Kept", some(stats.kept)), ("Liked", some(stats.liked))] + (discarded ? [("Discarded", some(stats.discarded))] : []) + [
      ("Missed Brief", some(stats.missed)),
      ("Brief Score", stats.review.map { "\($0.formatted(.number.precision(.fractionLength(1))))/10" } ?? "–"),
      ("Turns", enabled && stats.share < 1 ? stats.share.formatted(.percent.precision(.fractionLength(0))) : "–"),
    ]
  }
}

private struct ProjectStats: View {
  @Environment(\.dynamicTypeSize) private var type
  let stats: [(name: String, value: String)]

  var body: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 150 : 88), spacing: 12, alignment: .leading)], alignment: .leading, spacing: 12) {
      ForEach(stats, id: \.name) { stat in
        VStack(alignment: .leading, spacing: 1) {
          Text(stat.value).font(.headline).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
          Text(stat.name).font(.caption).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
      }
    }
  }
}

/// A project in the list: its page, how it is going, its switches and what one does with it most.
private struct ProjectRows: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let project: DreamProject
  let edit: () -> Void
  let delete: () -> Void

  var body: some View {
    let badges = self.badges
    NavigationLink(value: Route.dreamProject(project.id)) {
      VStack(alignment: .leading, spacing: 8) {
        Text(project.name).font(.headline)
        if !badges.isEmpty { Flow { ForEach(badges, id: \.text) { TasteTag(text: $0.text, prominent: $0.prominent) } } }
        if !project.brief.description.isEmpty {
          Text(project.brief.description).font(.subheadline).foregroundStyle(.secondary).lineLimit(3)
        }
      }
    }
    .accessibilityLabel(project.name)
    .accessibilityValue((badges.map(\.text) + [project.brief.description]).filter { !$0.isEmpty }.joined(separator: ", "))
    .contextMenu { ProjectMenu(project: project, open: { router.open(.dreamProject(project.id)) }, edit: edit, delete: delete) }
    .swipeActions { Button("Delete", systemImage: "trash", role: .destructive, action: delete) }
    if !project.coverIds.isEmpty { ThumbStrip(ids: project.coverIds) }
    ProjectStats(stats: project.stats())
    Toggle("Enabled", isOn: Binding { project.enabled } set: { on in session.dream.save(project) { $0.enabled = on } })
    Toggle(isOn: Binding { project.favoured } set: { on in session.dream.save(project) { $0.favoured = on } }) {
      Text("Higher Priority")
      Text("Doubles its share of Dream.")
    }
    ViewThatFits(in: .horizontal) {
      actions.labelStyle(.titleAndIcon)
      actions.labelStyle(.titleOnly)
      actions.labelStyle(.iconOnly)
    }
  }

  private var actions: some View {
    HStack(spacing: 8) {
      Button("Edit", systemImage: "pencil", action: edit)
      Button("Gallery", systemImage: "photo.on.rectangle") { router.open(.gallery(.dreamProject(project))) }
        .accessibilityLabel("Show in Gallery")
      if project.unseen > 0 {
        Button("Review \(project.unseen) New", systemImage: "moon.stars") { session.dream.show(project, in: router) }
          .accessibilityLabel("Show in Dream")
      }
    }
    .buttonStyle(PillButton())
    .lineLimit(1)
  }

  private var badges: [(text: String, prominent: Bool)] {
    var out: [(String, Bool)] = []
    if !project.enabled { out.append(("Disabled", false)) }
    if project.noModel { out.append((ProjectWords.noModel, true)) }
    if project.favoured { out.append(("Higher Priority", false)) }
    if project.unseen > 0 { out.append(("\(project.unseen) New", true)) }
    let changes = session.dream.suggestedChanges(to: project.id).count
    if changes > 0 { out.append((counted(changes, "Suggestion"), true)) }
    return out + session.dream.limits(project.constraints).map { ($0, false) }
  }
}

/// One project: its switches, brief, limits, sources, changes and results.
struct ProjectView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  let id: Int

  @State private var chats: [DreamAttachedChat] = []
  @State private var sources: [DreamSource] = []
  @State private var changes: [DreamProjectChange] = []
  @State private var results = Pages<DreamCard>()
  @State private var editing: ProjectForm.Start?
  @State private var deleting: DreamProject?

  private var dream: Dream { session.dream }

  var body: some View {
    RemoteView(remote: dream.projects) { all in
      if let project = all.first(where: { $0.id == id }) {
        page(project)
      } else {
        ContentUnavailableView("Project Not Found", systemImage: "folder")
      }
    }
    .navigationTitle(dream.project(id)?.name ?? "Project")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar {
      if let project = dream.project(id) {
        ToolbarItemGroup(placement: .primaryAction) {
          if project.unseen > 0 {
            Button("Show in Dream", systemImage: "moon.stars") { dream.show(project, in: router) }.badge(project.unseen)
          }
          Button("Edit") { editing = .project(project) }
        }
      }
    }
    .follows(dream.inbox)
    .follows(dream.characters)
    .task(id: dream.projectChanges) { await load() }
    .sheet(item: $editing) { ProjectForm(start: $0, dream: dream).environment(session).environment(router) }
    .deletes($deleting, dream) { dismiss() }
    .notices(dream)
  }

  private func page(_ project: DreamProject) -> some View {
    Form {
      ForEach(dream.suggestedChanges(to: id), id: \.id) { proposal in
        Section {
          ProposalView(proposal: proposal, dream: dream)
        } header: {
          if proposal.id == dream.suggestedChanges(to: id).first?.id { Text("Suggestions") }
        }
      }
      Section { ProjectStats(stats: project.stats(discarded: true)) }
      Section("Settings") {
        toggle(project, "Enabled", nil, \.enabled)
        toggle(project, "Add & Try by Itself", "Installs what's added and tries it first.", \.tries)
        if dream.tastes { toggle(project, "Contribute to Taste", "Future ratings shape your account's Taste too.", \.teaches) }
        toggle(project, "Higher Priority", "Doubles its share of project turns.", \.favoured)
      }
      if !chats.isEmpty {
        Section("Chats") {
          Preview(items: chats, id: \.chatId) { chat in
            HStack {
              Button(chat.title) { router.open(.chat(chat.chatId)) }.lineLimit(2)
              Spacer()
              Button("Remove") { remove(chat) }.buttonStyle(.bordered).controlSize(.small).fixedSize()
                .accessibilityHint("Detaches this chat from the project.")
            }
            .buttonStyle(.borderless)
          }
        }
      }
      brief(project)
      tags("Cast", dream.cast(project.cast))
      tags("Generation Limits", (project.noModel ? [ProjectWords.noModel] : []) + dream.limits(project.constraints))
      if !sources.isEmpty {
        Section("Sources") { Preview(items: sources, id: \.id) { SourceRow(source: $0, remove: remove) } }
      }
      if !changes.isEmpty {
        Section("Changes") {
          let steps = Array(changes.enumerated())
          Preview(items: steps, id: \.element.version) { index, change in
            // What a change left is what the next one began from.
            ChangeRow(change: change, after: index == 0 ? project.brief : changes[index - 1].before.brief) { await undo() }
          }
        }
      }
      Section {
        ProjectResults(results: results) { await load() }
      } header: {
        HStack {
          Text("Results")
          Spacer()
          if !results.items.isEmpty { Button("Show in Gallery") { router.open(.gallery(.dreamProject(project))) }.font(.subheadline) }
        }
      }
      .listRowInsets(EdgeInsets())
      .listRowBackground(Color.clear)
      Section { Button("Delete Project…", role: .destructive) { deleting = project } }
    }
    .formStyle(.grouped)
    .refreshable {
      await dream.projects.reload()
      await load()
    }
  }

  private func toggle(_ project: DreamProject, _ title: String, _ hint: String?, _ path: WritableKeyPath<DreamProject, Bool>) -> some View {
    Toggle(isOn: Binding { project[keyPath: path] } set: { on in dream.save(project) { $0[keyPath: path] = on } }) {
      Text(title)
      if let hint { Text(hint) }
    }
  }

  @ViewBuilder private func brief(_ project: DreamProject) -> some View {
    let parts = [
      ("Description", project.brief.description), ("Styles", project.brief.styles ?? ""), ("Avoid", project.brief.avoid ?? ""),
      ("Preferred LoRAs", project.brief.loras.map { dream.lora($0) }.joined(separator: ", ")),
      ("Animate Template", project.animationTheme.map(dream.templateName) ?? ""),
    ].filter { !$0.1.isEmpty }
    Section("Creative Brief") {
      if parts.isEmpty { Text("No Brief").foregroundStyle(.secondary) }
      ForEach(parts, id: \.0) { name, text in
        VStack(alignment: .leading, spacing: 4) {
          Text(name).font(.caption).foregroundStyle(.secondary)
          Text(text).textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
      }
    }
  }

  @ViewBuilder private func tags(_ title: String, _ words: [String]) -> some View {
    if !words.isEmpty { Section(title) { Flow { ForEach(words, id: \.self) { TasteTag(text: $0) } } } }
  }

  private func load() async {
    async let sources = session.send(API.getDreamProjectsSources(id: id))
    async let changes = session.send(API.getDreamProjectsChanges(id: id))
    if session.has(plugin: "chat"), let all = try? await session.send(API.getDreamChats()) {
      chats = all.chats.filter { $0.projectId == id }
    }
    if let sources = try? await sources { self.sources = sources.sources }
    if let changes = try? await changes { self.changes = changes.changes }
    let (id, session) = (id, session)
    await results.load { cursor in
      let page = try await session.send(API.getDreamProjectsResults(id: id, cursor: cursor))
      return (page.cards, page.nextCursor)
    }
  }

  private func remove(_ chat: DreamAttachedChat) {
    withAnimation { chats.removeAll { $0.chatId == chat.chatId } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteDreamChats(chat: chat.chatId)) }) { await load() }
    }
  }

  private func remove(_ source: DreamSource) {
    withAnimation { sources.removeAll { $0.id == source.id } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteDreamProjectsSources(id: id, source: source.id)) }) { await load() }
    }
  }

  private func undo() async {
    await session.perform { _ = try await session.send(API.postDreamProjectsUndo(id: id)) }
    dream.projects.changed()
    await load()
  }
}

extension DreamProject {
  fileprivate var tries: Bool {
    get { !tryOff }
    set { tryOff = !newValue }
  }
  fileprivate var teaches: Bool {
    get { !localTaste }
    set { localTaste = !newValue }
  }
}

private struct SourceRow: View {
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  let source: DreamSource
  let remove: (DreamSource) -> Void

  private static let sites = ["civitai": "Civitai", "gallery": "Gallery", "reddit": "Reddit"]

  var body: some View {
    HStack(spacing: 12) {
      Button(action: open) {
        HStack(spacing: 12) {
          cover.frame(width: 48, height: 48).clipShape(.rect(cornerRadius: 8))
          VStack(alignment: .leading, spacing: 2) {
            Text(source.title.isEmpty ? site : source.title).lineLimit(2)
            Text([site, source.note].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(2)
          }
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      Spacer(minLength: 0)
      Button("Remove") { remove(source) }.buttonStyle(PillButton())
        .accessibilityHint("Removes this source; imported items stay.")
    }
  }

  private var site: String { Self.sites[source.site] ?? source.site }

  @ViewBuilder private var cover: some View {
    if let id = source.media.first {
      MediaImage(id: id, size: CGSize(width: 48, height: 48))
    } else if let url = source.picture.flatMap(URL.init(string:)) {
      AsyncImage(url: url) { $0.resizable().aspectRatio(contentMode: .fill) } placeholder: { Rectangle().fill(.quaternary) }
    } else {
      Rectangle().fill(.quaternary).overlay { Image(systemName: "link").foregroundStyle(.secondary) }
    }
  }

  private func open() {
    if let id = source.media.first {
      router.open(.item(ItemRoute(id: id, ids: source.media)))
    } else if let url = source.link.flatMap(URL.init(string:)) {
      openURL(url)
    }
  }
}

/// A change to a project, with its brief's words as it changed them.
private struct ChangeRow: View {
  let change: DreamProjectChange
  let after: DreamBrief
  let undo: () async -> Void

  private static let by = ["chat": "Chat", "dream": "Dream", "you": "You"]
  private static let fields = [
    "animationTheme": "Animate Template", "archived": "Deleted", "brief": "Creative Brief", "cast": "Cast",
    "constraints": "Generation Limits", "enabled": "Status", "favoured": "Higher Priority", "localTaste": "Contribute to Taste",
    "name": "Name", "tryOff": "Add & Try by Itself",
  ]

  var body: some View {
    HStack(alignment: .top) {
      VStack(alignment: .leading, spacing: 4) {
        Text(what).font(.subheadline.weight(.medium))
        Text(who).font(.caption).foregroundStyle(.secondary)
        if let why = change.why, !why.isEmpty { Text(why).font(.subheadline).foregroundStyle(.secondary) }
        ForEach(texts) { text in
          VStack(alignment: .leading, spacing: 1) {
            Text(text.label).font(.caption).foregroundStyle(.secondary)
            Text(text.marked).font(.subheadline)
          }
          .padding(.top, 4)
        }
      }
      Spacer(minLength: 8)
      if change.undoable { AsyncButton("Undo", action: undo).buttonStyle(PillButton()) }
    }
  }

  private var what: String {
    if change.created == true { return "Created" }
    let names = change.fields.map { Self.fields[$0] ?? $0 }.joined(separator: ", ")
    return names.isEmpty ? "Changed" : names
  }

  private var who: String {
    [change.undone == true ? "Undone" : "", Self.by[change.by] ?? change.by, Date(milliseconds: change.at).ago]
      .filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private var texts: [TextChange] {
    guard change.created != true, change.undone != true else { return [] }
    let before = change.before.brief
    return [
      TextChange("Brief", before.description, after.description), TextChange("Styles", before.styles, after.styles),
      TextChange("Avoid", before.avoid, after.avoid),
    ].filter { $0.before != $0.after }
  }
}

/// What Dream made for a project, with its own score of each.
private struct ProjectResults: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let results: Pages<DreamCard>
  let retry: () async -> Void

  var body: some View {
    let items = results.items.flatMap(\.media)
    let scores = Dictionary(results.items.flatMap(\.choices).compactMap { choice in choice.aiScore.map { (choice.mediaId, $0) } }) { $1 }
    if items.isEmpty {
      if results.loading { ProgressView().frame(maxWidth: .infinity).padding() } else if let failure = results.failure {
        LoadFailure(message: failure, retry: retry)
      } else {
        ContentUnavailableView("No Results", systemImage: "photo")
      }
    } else {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 104, maximum: 180), spacing: 2)], spacing: 2) {
        ForEach(items) { item in
          Button { router.open(.item(ItemRoute(id: item.id, ids: around(item.id, in: items)))) } label: {
            Color.clear.aspectRatio(1, contentMode: .fit)
              .overlay { GeometryReader { MediaTile(item: item, size: $0.size, badges: false).equatable() } }
              .overlay(alignment: .topLeading) {
                if let score = scores[item.id] {
                  Text("\(score)/10").font(.caption2.bold()).foregroundStyle(.white).shadow(radius: 2).padding(8)
                    .accessibilityLabel("Dream scored it \(score) of 10")
                }
              }
          }
          .buttonStyle(.plain)
          .overlay(alignment: .topTrailing) {
            if item.kind != "image", item.duration > 0 {
              Text(Duration.seconds(item.duration), format: .time(pattern: .minuteSecond))
                .font(.caption2.bold()).monospacedDigit().foregroundStyle(.white).shadow(radius: 2).padding(8)
            }
          }
          .overlay(alignment: .bottomTrailing) {
            HStack(spacing: 0) {
              rate(item, "Like", "hand.thumbsup", item.liked, .star)
              rate(item, "Dislike", "hand.thumbsdown", item.disliked, .hide)
            }
          }
        }
      }
      .onStudioEvent { event in
        switch event {
        case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item):
          results.edit { card in
            for job in card.jobs.indices {
              if let at = card.jobs[job].media.firstIndex(where: { $0.id == item.id }) { card.jobs[job].media[at] = item }
            }
          }
        case .mediaDeleted(let gone):
          results.edit { card in
            for job in card.jobs.indices { card.jobs[job].media.removeAll { $0.id == gone.id } }
          }
        default: break
        }
      }
      // Asked for, as a grid in a form draws all it has, which would read every page at once.
      if results.more {
        AsyncButton("Show More") { await results.next() }.frame(maxWidth: .infinity).padding(.vertical, 8)
      }
    }
  }

  /// The items about one, as many as the viewer opens among.
  private func around(_ id: Int, in items: [StoreMedia]) -> [Int] {
    let at = items.firstIndex { $0.id == id } ?? 0
    return items[max(0, at - 40)..<min(items.count, at + 60)].map(\.id)
  }

  private func rate(_ item: StoreMedia, _ title: String, _ symbol: String, _ on: Bool, _ rating: GalleryQuery.Rating) -> some View {
    Button { session.rate(item, rating) } label: {
      Image(systemName: on ? symbol + ".fill" : symbol).foregroundStyle(.white).shadow(radius: 2).frame(width: 44, height: 44).contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(title) \(item.label)")
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}
