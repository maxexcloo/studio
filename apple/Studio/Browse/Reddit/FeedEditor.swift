import StudioKit
import SwiftUI

/// A feed's name and subreddits, new or being changed.
struct FeedEditor: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let start: FeedStart

  @State private var name: String
  @State private var names: [String]
  @State private var typed = ""
  @State private var search = ""
  @State private var problem: String?
  @State private var picked: Set<String> = []
  @State private var standing: [String: String] = [:]
  @State private var checking: Task<Void, Never>?

  private static let most = 100

  init(start: FeedStart) {
    self.start = start
    _name = State(initialValue: start.name)
    _names = State(initialValue: start.subreddits)
  }

  private var reddit: RedditStore { session.browse.reddit }
  private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var taken: Bool { reddit.feeds.contains { $0.id != start.id && $0.name.caseInsensitiveCompare(trimmed) == .orderedSame } }

  var body: some View {
    let shown = names.filter { search.isEmpty || $0.localizedCaseInsensitiveContains(search) }
    NavigationStack {
      Form {
        Section {
          TextField("Name", text: $name)
          if taken { Text("“\(trimmed)” is already there.").foregroundStyle(.red) }
        }
        Section {
          HStack {
            TextField("Names, r/ links or a+b", text: $typed).plainEntry().onSubmit(add).accessibilityLabel("Add Subreddits")
            Button("Add", action: add).disabled(typed.trimmingCharacters(in: .whitespaces).isEmpty)
          }
          if let problem { Text(problem).foregroundStyle(.red) }
        } header: {
          Text("Add Subreddits")
        }
        Section {
          if names.count > 12 { TextField("Search Subreddits", text: $search).plainEntry() }
          ForEach(shown, id: \.self) { name in
            Toggle(isOn: Binding { picked.contains(name) } set: { if $0 { picked.insert(name) } else { picked.remove(name) } }) {
              HStack {
                Text("r/\(name)")
                Spacer()
                if let status = standing[name] { Text(status).font(.caption).foregroundStyle(status == "Available" ? AnyShapeStyle(.secondary) : AnyShapeStyle(.orange)) }
              }
            }
            #if os(iOS)
              .toggleStyle(PickStyle())
            #endif
            .swipeActions { Button("Remove", role: .destructive) { remove([name]) } }
          }
          if !names.isEmpty {
            if checking == nil {
              Button("Check Availability", systemImage: "checkmark.shield") { check() }
            } else {
              LabeledContent("Checking \(standing.count) of \(names.count)…") { Button("Stop") { stop() } }
            }
          }
        } header: {
          HStack {
            Text(BrowseStore.count(names.count, "Subreddit"))
            Spacer()
            if !picked.isEmpty { pickedMenu }
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(start.id == nil ? "New Feed" : "Edit Feed")
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save", action: save).disabled(trimmed.isEmpty || taken || names.isEmpty)
        }
      }
      .onDisappear(perform: stop)
    }
    .sheetSize()
  }

  private var pickedMenu: some View {
    Menu("\(picked.count) Selected") {
      let others = reddit.feeds.filter { $0.id != start.id && $0.user == nil }
      if !others.isEmpty {
        Menu("Copy to Feed") { ForEach(others, id: \.id) { feed in Button(feed.name) { send(to: feed, moving: false) } } }
        Menu("Move to Feed") { ForEach(others, id: \.id) { feed in Button(feed.name) { send(to: feed, moving: true) } } }
      }
      Button("Remove", role: .destructive) { remove(picked) }
    }
    .font(.footnote)
  }

  private func add() {
    let (new, invalid) = RedditFeeds.names(in: typed)
    if let invalid { return problem = "Not a subreddit: \(invalid)" }
    let all = names + new.filter { !names.contains($0) }
    if all.count > Self.most { return problem = "A feed holds up to \(Self.most)" }
    (names, typed, problem) = (all, "", nil)
  }

  private func remove(_ gone: Set<String>) {
    names.removeAll(where: gone.contains)
    picked.subtract(gone)
  }

  private func send(to feed: RedditFeed, moving: Bool) {
    let sent = names.filter(picked.contains)
    let next = feed.subreddits + sent.filter { !feed.subreddits.contains($0) }
    guard next.count <= Self.most else { return problem = "A feed holds up to \(Self.most)" }
    reddit.save(
      reddit.feedInputs.map { input in
        var input = input
        if input.id == feed.id { input.subreddits = next }
        return input
      })
    if moving { remove(picked) } else { picked = [] }
  }

  /// Asks after each subreddit, two at a time, as Reddit limits how often it answers.
  private func check() {
    standing = [:]
    let names = names, session = session
    checking = Task {
      await withTaskGroup(of: (String, String)?.self) { group in
        var left = names.makeIterator()
        func start() {
          guard let name = left.next() else { return }
          group.addTask {
            guard let answer = try? await session.send(API.getRedditSubredditsStatus(name: name)) else { return (name, "Not Checked") }
            return (name, answer.status == "unknown" ? "Not Checked" : answer.status.capitalized)
          }
        }
        for _ in 0..<2 { start() }
        for await answer in group {
          if Task.isCancelled { break }
          if let answer { standing[answer.0] = answer.1 }
          start()
        }
      }
      checking = nil
    }
  }

  private func stop() {
    checking?.cancel()
    checking = nil
  }

  private func save() {
    var feeds = reddit.feedInputs
    if let id = start.id, let index = feeds.firstIndex(where: { $0.id == id }) {
      (feeds[index].name, feeds[index].subreddits) = (trimmed, names)
    } else {
      feeds.append(RedditFeedInput(id: RedditFeeds.id(for: trimmed, among: feeds.map(\.id)), name: trimmed, subreddits: names, user: nil))
    }
    reddit.save(feeds)
    dismiss()
    if start.id == nil { session.browse.open(.reddit(reddit.choices.query("/r/" + names.joined(separator: "+")))) }
  }
}

/// A row chosen among several.
private struct PickStyle: ToggleStyle {
  func makeBody(configuration: Configuration) -> some View {
    Button { configuration.isOn.toggle() } label: {
      HStack {
        Image(systemName: configuration.isOn ? "checkmark.circle.fill" : "circle").foregroundStyle(configuration.isOn ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
        configuration.label
      }
    }
    .foregroundStyle(.primary)
    .accessibilityAddTraits(configuration.isOn ? .isSelected : [])
  }
}

/// Every feed as text, to share or add to.
struct FeedsView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss

  @State private var text = ""
  @State private var problem: String?

  var body: some View {
    let reddit = session.browse.reddit
    let own = RedditFeeds.text(reddit.feedInputs)
    NavigationStack {
      Form {
        Section {
          TextField("Name: a+b+c", text: $text, axis: .vertical).lineLimit(4...12).plainEntry().monospaced()
          Button("Import") {
            let (feeds, read) = RedditFeeds.adding(text, to: reddit.feedInputs)
            guard read > 0 else { return problem = "No feeds in that text." }
            reddit.save(feeds)
            session.browse.notice = Notice(text: "Imported \(BrowseStore.count(read, "feed"))")
            dismiss()
          }
          .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } header: {
          Text("Import")
        } footer: {
          Text(problem ?? "One feed per line. Existing feeds gain any new subreddits.")
        }
        if !own.isEmpty {
          Section("Export") {
            Text(own).monospaced().font(.footnote).textSelection(.enabled)
            Button("Copy", systemImage: "doc.on.doc") { copy(own) }
            ShareLink(item: own)
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Import & Export")
      .inlineTitle()
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .sheetSize()
  }
}
