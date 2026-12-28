import StudioKit
import SwiftUI

/// Every storyboard, the latest changed first.
struct StoryboardsView: View {
  @Environment(\.dynamicTypeSize) private var type
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var all: [StoryboardSummary]?
  @State private var failure: String?
  @State private var search = ""
  @State private var creating = false
  @State private var deleting: StoryboardSummary?

  private var shown: [StoryboardSummary] {
    (all ?? []).filter { search.isEmpty || "\($0.title) \($0.brief)".localizedStandardContains(search) }
  }

  var body: some View {
    List(shown, id: \.id) { storyboard in
      NavigationLink(value: Route.storyboard(storyboard.id)) {
        HStack(spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            Text(storyboardName(storyboard.title, storyboard.brief)).lineLimit(type.isAccessibilitySize ? 3 : 1)
            Text("\(storyboardLength(storyboard.shots, storyboard.seconds)) · \(changed(storyboard))")
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
          Button("Delete", systemImage: "trash") { deleting = storyboard }
            .labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(.secondary).help("Delete Storyboard")
        }
      }
      .swipeActions { Button("Delete", systemImage: "trash") { deleting = storyboard }.tint(.red) }
      .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { deleting = storyboard } }
    }
    .accessibilityIdentifier("storyboards")
    .overlay { placeholder }
    .navigationTitle("Storyboards")
    .searchable(text: $search, prompt: "Search Storyboards")
    .findable()
    .toolbar {
      ToolbarItem(placement: .primaryAction) { Button("New Storyboard", systemImage: "plus") { creating = true }.keyboardShortcut("n", modifiers: [.command, .option]) }
    }
    .sheet(isPresented: $creating) { StoryboardForm { router.open(.storyboard($0.id)) } }
    .confirmationDialog("Delete Storyboard", isPresented: $deleting.presence(), titleVisibility: .visible, presenting: deleting) { storyboard in
      Button("Delete", role: .destructive) { Task { await delete(storyboard) } }
    } message: { storyboard in
      Text("\(storyboardName(storyboard.title, storyboard.brief)) and its shots are deleted for good.")
    }
    .task { await load() }
    .refreshable { await load() }
    .onStudioEvent { event in
      switch event {
      case .storyboardChanged, .reset: Task { await load() }
      default: break
      }
    }
  }

  @ViewBuilder private var placeholder: some View {
    if let failure, all == nil {
      LoadFailure(message: failure, retry: load)
    } else if all == nil {
      ProgressView()
    } else if shown.isEmpty {
      if search.isEmpty {
        ContentUnavailableView {
          Label("No Storyboards", systemImage: "rectangle.3.group")
        } actions: {
          Button("New Storyboard") { creating = true }
        }
      } else {
        ContentUnavailableView.search(text: search)
      }
    }
  }

  private func changed(_ storyboard: StoryboardSummary) -> String {
    Date(timeIntervalSince1970: Double(storyboard.updatedAt) / 1000).formatted(.relative(presentation: .named))
  }

  private func load() async {
    do {
      let next = try await session.send(API.getStoryboardStoryboards())
      if next != all { withAnimation(all == nil ? nil : .default) { all = next } }
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func delete(_ storyboard: StoryboardSummary) async {
    let before = all
    withAnimation { all?.removeAll { $0.id == storyboard.id } }
    if await !session.perform({ _ = try await session.send(API.deleteStoryboardStoryboards(id: storyboard.id)) }) { all = before }
  }
}

/// What a storyboard is called: its title, else the start of its brief.
func storyboardName(_ title: String, _ brief: String) -> String {
  if !title.isEmpty { return title }
  return brief.split(separator: "\n").first.map(String.init) ?? "Untitled Storyboard"
}

/// How many shots there are and how long they run, such as "6 Shots · 0:32".
func storyboardLength(_ shots: Int, _ seconds: Int) -> String {
  shots == 0 ? "No Shots" : "\(count(shots, "Shot")) · \(Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)))"
}
