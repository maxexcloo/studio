import StudioKit
import SwiftUI

struct BrowseRoutes: View {
  @Environment(Session.self) private var session
  let route: Route

  var body: some View {
    // A link followed while a page of its kind is open takes that page's place, which would keep the old one's state.
    screen.id(route).browseStage()
  }

  @ViewBuilder private var screen: some View {
    switch route {
    case .civitai: CivitaiScreen(root: false)
    case .reddit(let path):
      switch RedditLink("https://www.reddit.com\(path)") {
      case .post(let id, let subreddit): PostView(id: id, subreddit: subreddit)
      case .place(let place, let sort, let period, let search):
        RedditScreen(query: session.browse.reddit.choices.query(place, sort: sort, period: period, search: search))
      default: RedditScreen(path: path)
      }
    case .find(.list(.civitai(let query))): CivitaiScreen(query: query)
    case .find(.list(.reddit(let query))): RedditScreen(query: query)
    case .find(.viewer(let query, let id, let index)): FindViewer(query: query, id: id, index: index)
    case .find(.review(let query)): ReviewDeck(query: query)
    case .find(.model(let id, let version)): ModelView(id: id, version: version)
    case .find(.post(let id, let subreddit)): PostView(id: id, subreddit: subreddit)
    default: BrowseHome()
    }
  }
}

/// The site last browsed, of those whose plugin is on.
private struct BrowseHome: View {
  @Environment(Session.self) private var session
  @AppStorage("browse.site") private var site = Site.civitai

  var body: some View {
    switch session.sites.contains(site) ? site : session.sites.first {
    case .civitai: CivitaiScreen(root: true)
    case .reddit: RedditScreen(root: true)
    case nil: ContentUnavailableView("Nothing to Browse", systemImage: "safari")
    }
  }
}

/// Moves between the sites, where more than one is on, at the top of the menu of places.
struct SitePicker: View {
  @Environment(Session.self) private var session
  @AppStorage("browse.site") private var site = Site.civitai

  var body: some View {
    if session.sites.count > 1 {
      Picker("Site", selection: $site) { ForEach(session.sites) { Text($0.title) } }.pickerStyle(.inline).labelsHidden()
    }
  }
}

extension View {
  /// Shows what Browse says and asks over a screen of its.
  func browseStage() -> some View { modifier(BrowseStage()) }
}

/// Browse's sheets, questions and notices, over whichever of its screens is on top.
private struct BrowseStage: ViewModifier {
  @Environment(Session.self) private var session
  @State private var showing = false
  @State private var name = ""

  /// Something the store asks for, only while this screen is the one showing.
  private func here<Value>(_ value: Binding<Value?>) -> Binding<Value?> {
    Binding { showing ? value.wrappedValue : nil } set: { if showing { value.wrappedValue = $0 } }
  }

  func body(content: Content) -> some View {
    @Bindable var browse = session.browse
    let naming = here($browse.naming), confirming = here($browse.confirming)
    content
      .onAppear { showing = true }
      .onDisappear { showing = false }
      .overlay(alignment: .bottom) {
        if showing, let notice = browse.notice { NoticeBar(notice: notice).padding(.bottom, 12) }
      }
      .animation(.snappy, value: browse.notice)
      .sheet(item: here($browse.sheet)) { sheet in
        BrowseSheetView(sheet: sheet)
          .environment(session)
          .environment(session.router)
      }
      .alert(naming.wrappedValue?.title ?? "", isPresented: naming.presence(), presenting: naming.wrappedValue) { request in
        TextField("Name", text: $name)
        Button("Cancel", role: .cancel) {}
        Button(request.action) {
          let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
          Task { await request.run(name) }
        }
        .disabled(refusal(request) != nil || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      } message: { request in
        if let refusal = refusal(request) { Text(refusal) }
      }
      .onChange(of: browse.naming?.id) { name = browse.naming?.initial ?? "" }
      .confirmationDialog(
        confirming.wrappedValue?.title ?? "", isPresented: confirming.presence(), titleVisibility: .visible,
        presenting: confirming.wrappedValue
      ) { question in
        Button(question.action, role: .destructive) { Task { await question.run() } }
      } message: { question in
        Text(question.message)
      }
  }

  /// Why a name can't be used, if it can't.
  private func refusal(_ request: NameRequest) -> String? {
    let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines)
    let same = request.taken.first { $0.caseInsensitiveCompare(wanted) == .orderedSame && $0 != request.initial }
    return same.map { "“\($0)” is already there." }
  }
}

/// What happened, with a way back or on; it goes by itself once read.
private struct NoticeBar: View {
  @Environment(Session.self) private var session
  @Environment(\.accessibilityVoiceOverEnabled) private var speaks
  @Environment(\.accessibilityReduceMotion) private var calm
  let notice: Notice

  var body: some View {
    HStack(spacing: 10) {
      if notice.working { ProgressView().controlSize(.small) }
      Text(notice.text).lineLimit(2)
      if let action = notice.action {
        Button(action.title) {
          session.browse.notice = nil
          action.run()
        }
        .fontWeight(.semibold)
        .buttonStyle(.borderless)
      }
    }
    .font(.subheadline)
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .glassEffect(.regular.interactive(), in: .capsule)
    .padding(.horizontal, 16)
    .transition(calm ? .opacity : .move(edge: .bottom).combined(with: .opacity))
    .gesture(DragGesture(minimumDistance: 10).onEnded { if $0.translation.height > 0 { session.browse.notice = nil } })
    .accessibilityIdentifier("notice")
    .task(id: notice.id) {
      AccessibilityNotification.Announcement(notice.text).post()
      guard !notice.working, (try? await Task.sleep(for: .seconds(speaks ? 10 : notice.action == nil ? 3 : 6))) != nil else { return }
      if session.browse.notice?.id == notice.id { session.browse.notice = nil }
    }
  }
}

private struct BrowseSheetView: View {
  @Environment(Session.self) private var session
  let sheet: BrowseSheet

  var body: some View {
    switch sheet {
    case .character(let find, let index): FindCharacterPicker(find: find, index: index)
    case .clone(let item): CloneView(item: item)
    case .project(let start, let finds):
      ProjectForm(start: start, dream: session.dream, created: { made in Task { await session.browse.add(finds, to: made) } })
    case .hidden(let site): HiddenView(site: site)
    case .feed(let start): FeedEditor(start: start)
    case .feeds: FeedsView()
    case .userComments(let name): UserComments(name: name)
    }
  }
}

/// What the account hid from a site, each to show again.
struct HiddenView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let site: Site

  @State private var search = ""

  var body: some View {
    let hides = session.browse.hides(site)
    let shown = hides.items.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }
    NavigationStack {
      List(shown, id: \.hideable) { thing in
        HStack(spacing: 12) {
          if let thumbnail = thing.thumbnail, !thumbnail.isEmpty {
            RemoteImage(address: thumbnail, size: CGSize(width: 44, height: 44)).clipShape(.rect(cornerRadius: 8))
          } else {
            Image(systemName: thing.kind == "subreddit" ? "number" : "person").frame(width: 44, height: 44)
              .background(.quaternary, in: .rect(cornerRadius: 8))
          }
          Text(thing.name).lineLimit(2)
          Spacer()
          Button("Show") { hides.show([thing.hideable]) }.buttonStyle(.bordered)
        }
        .accessibilityElement(children: .combine)
        .swipeActions { Button("Show", systemImage: "eye") { hides.show([thing.hideable]) }.tint(.accentColor) }
      }
      .overlay {
        if hides.items.isEmpty {
          ContentUnavailableView("Nothing Hidden", systemImage: "eye")
        } else if shown.isEmpty {
          ContentUnavailableView.search(text: search)
        }
      }
      .searchable(text: $search, prompt: "Search Hidden")
      .navigationTitle("Hidden")
      .inlineTitle()
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .sheetSize()
  }
}

/// Puts a picture on a character: one of its pictures, or the face of a new one.
struct FindCharacterPicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let find: Find
  let index: Int

  private enum Part: String, CaseIterable, Identifiable {
    case face = "Face", body = "Full Body", turnaround = "Turnaround", angle = "Three-Quarter", expressions = "Expressions", scene = "Scene"
    var id: Self { self }
    var key: WritableKeyPath<HttpapiCharacterFormInput, Int?> {
      switch self {
      case .face: \.face
      case .body: \.body
      case .turnaround: \.turnaround
      case .angle: \.angle
      case .expressions: \.expressions
      case .scene: \.scene
      }
    }
  }

  @State private var characters: [StoreCharacter]?
  @State private var failure: String?
  @State private var part = Part.face
  @State private var name = ""
  @State private var appearance = ""

  var body: some View {
    NavigationStack {
      Form {
        Section {
          HStack(spacing: 12) {
            RemoteImage(address: find.pictures[index].thumbnail, size: CGSize(width: 72, height: 72)).clipShape(.rect(cornerRadius: 10))
              .accessibilityHidden(true)
            Picker("Use as", selection: $part) { ForEach(Part.allCases) { Text($0.rawValue) } }
          }
        }
        if let characters, !characters.isEmpty {
          Section("Characters") {
            ForEach(characters, id: \.id) { character in
              AsyncButton { await add(to: character) } label: { Text(character.name) }.foregroundStyle(.primary)
            }
          }
        }
        Section("New Character") {
          TextField("Name", text: $name)
          TextField("Appearance", text: $appearance, axis: .vertical).lineLimit(2...6)
          AsyncButton("Create") { await create() }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        if let failure { Section { Text(failure).foregroundStyle(.red) } }
      }
      .formStyle(.grouped)
      .navigationTitle("Add to Character")
      .inlineTitle()
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
      .task {
        do { characters = try await session.send(API.getCharacters()) } catch { failure = error.localizedDescription }
      }
    }
    .sheetSize()
  }

  private func add(to character: StoreCharacter) async {
    await save(character.name) { picture in
      var form = HttpapiCharacterFormInput(
        angle: character.angle, appearance: character.appearance, body: character.body, expressions: character.expressions,
        face: character.face, name: character.name, scene: character.scene, turnaround: character.turnaround)
      form[keyPath: part.key] = picture
      _ = try await session.send(API.putCharacters(id: character.id, body: form))
    }
  }

  private func create() async {
    await save(name) { picture in
      var form = HttpapiCharacterFormInput(appearance: appearance, name: name)
      form[keyPath: part.key] = picture
      _ = try await session.send(
        API.postCharacters(
          body: HttpapiCharacterFieldsInput(
            angle: form.angle, appearance: form.appearance, body: form.body, expressions: form.expressions, face: form.face,
            name: form.name, scene: form.scene, turnaround: form.turnaround)))
    }
  }

  private func save(_ name: String, _ work: (Int) async throws -> Void) async {
    do {
      try await work(session.browse.take(find, index).id)
      session.browse.notice = Notice(text: "Added to \(name)", action: ("Open", { session.router.open(.characters) }))
      dismiss()
    } catch {
      failure = error.localizedDescription
    }
  }
}

extension View {
  func inlineTitle() -> some View {
    #if os(iOS)
      navigationBarTitleDisplayMode(.inline)
    #else
      self
    #endif
  }

  /// A sheet's height on iPhone, and its size on a Mac, which gives none.
  func sheetSize() -> some View {
    #if os(iOS)
      presentationDetents([.medium, .large])
    #else
      frame(width: 460, height: 560)
    #endif
  }
}
