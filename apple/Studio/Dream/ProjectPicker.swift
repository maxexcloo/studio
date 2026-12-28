import StudioKit
import SwiftUI

/// Adds items to a Dream project as its sources, or to a new one whose brief they write.
struct ProjectPicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let ids: [Int]

  @State private var items: [StoreMedia] = []
  /// What each project has taken, so trying again after a failure adds only the rest.
  @State private var added: [Int: Set<Int>] = [:]
  @State private var starting: ProjectForm.Start?

  private var dream: Dream { session.dream }

  var body: some View {
    NavigationStack {
      RemoteView(remote: dream.projects) { projects in
        List {
          Button("New Project…", systemImage: "plus") { starting = start }
          ForEach(projects.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, id: \.id) { project in
            AsyncButton {
              await add(to: project)
            } label: {
              Label(project.name, systemImage: "folder").frame(maxWidth: .infinity, alignment: .leading)
            }
            .foregroundStyle(.primary)
          }
        }
        .disabled(items.isEmpty)
        .drawerGround()
      }
      .navigationTitle("Add to Dream Project")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
      }
      .sheet(item: $starting) { start in
        ProjectForm(start: start, dream: dream, created: { made in Task { await add(to: made) } }).environment(session)
      }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 380, height: 420)
    #endif
    .task {
      await session.perform {
        // Studio gives a hundred at a time.
        var found: [StoreMedia] = []
        for start in stride(from: 0, to: ids.count, by: 100) {
          let some = ids[start..<min(start + 100, ids.count)].map(String.init)
          found += try await session.send(API.getMedia(id: some, limit: "100")).items
        }
        items = found
      }
    }
  }

  private var start: ProjectForm.Start {
    let title = String((items.first?.title ?? "").prefix(100))
    guard session.catalogue.writes else { return .drafted(.plain(title, DreamBriefInput(description: title))) }
    let (session, items) = (session, items)
    return .drafted(.plain()) {
      let pictures = items.filter { $0.kind == "image" }.map(\.id)
      // Enough pictures are read for the look they share, else their prompts say it.
      if pictures.count >= 3 {
        let found = try await session.send(API.postChatAssistantMoodboard(body: ChatMoodboardRequestInput(ids: Array(pictures.prefix(10)))))
        return .plain(found.name, DreamBriefInput(description: found.brief, loras: found.loras.map(\.name), styles: found.look))
      }
      return .plain("", DreamBriefInput(description: try await session.brief(like: items.map(\.prompt))))
    }
  }

  private func add(to project: DreamProject) async {
    let added = await session.perform {
      for item in items where added[project.id]?.contains(item.id) != true {
        _ = try await session.send(
          API.postDreamProjectsSources(
            id: project.id, body: DreamSourceInputInput(kind: item.kind == "video" ? "video" : "image", media: [item.id], site: "gallery", title: item.title)))
        self.added[project.id, default: []].insert(item.id)
      }
    }
    dream.projects.changed()
    if added {
      session.say("Added to \(project.name)")
      session.finished(with: ids)
      dismiss()
    }
  }
}
