import StudioKit
import SwiftUI

/// Adds items to a Dream project as its sources, or to a new one.
struct ProjectPicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let ids: [Int]

  @State private var items: [StoreMedia] = []
  /// What each project has taken, so trying again after a failure adds only the rest.
  @State private var added: [Int: Set<Int>] = [:]
  @State private var naming = false
  @State private var name = ""

  private var dream: Dream { session.dream }

  var body: some View {
    NavigationStack {
      RemoteView(remote: dream.projects) { projects in
        List {
          Button("New Project…", systemImage: "plus") { naming = true }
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
      }
      .navigationTitle("Add to Project")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
      }
      .alert("New Project", isPresented: $naming) {
        TextField("Name", text: $name)
        Button("Cancel", role: .cancel) {}
        Button("Create") { Task { await create() } }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
      }
    }
    .presentationDetents([.medium, .large])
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
      name = String((items.first?.title ?? "").prefix(100))
    }
  }

  private func create() async {
    let name = name.trimmingCharacters(in: .whitespaces)
    let about = items.first.flatMap { $0.title.isEmpty ? nil : $0.title } ?? name
    var made: DreamProject?
    await session.perform {
      made = try await session.send(
        API.postDreamProjects(body: DreamProjectInputInput(brief: DreamBriefInput(description: about, loras: []), constraints: DreamConstraintsInput(), enabled: true, name: name)))
    }
    if let made { await add(to: made) }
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
      session.mention("Added to \(project.name)")
      dismiss()
    }
  }
}
