import StudioKit
import SwiftUI

/// The look a few pictures share, and a new prompt in it.
struct Moodboard: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  let ids: [Int]

  @State private var found: ChatMoodboard?
  @State private var failure: String?
  @State private var prompt = ""
  @State private var dreaming: ProjectForm.Start?

  static let sizes = 3...10

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ScrollView(.horizontal) {
            HStack(spacing: 6) {
              ForEach(ids, id: \.self) { MediaImage(id: $0, size: CGSize(width: 72, height: 72)).clipShape(.rect(cornerRadius: 10)) }
            }
          }
          .scrollIndicators(.hidden)
          .accessibilityHidden(true)
        }
        if let found {
          Section("What They Share") {
            Text(found.brief)
            Text(found.look).foregroundStyle(.secondary)
          }
          if !made(found).isEmpty { Section("Made With") { Text(made(found)) } }
          Section("New Prompt") { TextField("New Prompt", text: $prompt, axis: .vertical).labelsHidden().lineLimit(4...14) }
          if session.has(plugin: "dream") {
            Button("Dream From This…", systemImage: "moon.stars") {
              dreaming = .drafted(
                DreamProjectInputInput(
                  brief: DreamBriefInput(description: found.brief, loras: found.loras.map(\.name), styles: found.look),
                  constraints: DreamConstraintsInput(), enabled: true, name: found.name))
            }
          }
        } else if let failure {
          Section {
            Text(failure).foregroundStyle(.secondary)
            AsyncButton("Try Again", action: read)
          }
        } else {
          HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text("Finding the look…").foregroundStyle(.secondary)
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(found.map { $0.name.isEmpty ? "Moodboard" : $0.name } ?? "Moodboard")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark", role: .close) { dismiss() } } }
      .safeAreaBar(edge: .bottom) {
        HStack(spacing: 12) {
          Button {
            var query = GalleryQuery(kind: .image)
            query.similar = ids
            dismiss()
            router.open(.gallery(query))
          } label: {
            Text("Similar").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glass)
          Button { compose() } label: { Text("Open in Composer").frame(maxWidth: .infinity) }
            .prominent()
            .disabled(found == nil || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .controlSize(.large)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
      }
    }
    .task { if found == nil { await read() } }
    .sheet(item: $dreaming) { ProjectForm(start: $0, dream: session.dream) }
    #if os(macOS)
      .frame(width: 460, height: 560)
    #endif
  }

  private func made(_ found: ChatMoodboard) -> String {
    let loras = found.loras.map { "\(session.catalogue.loras[$0.name]?.name ?? $0.name) \($0.strength.formatted())" }
    return ([session.catalogue.model(found.model)?.name ?? ""] + loras).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func read() async {
    failure = nil
    do {
      let board = try await session.send(API.postChatAssistantMoodboard(body: ChatMoodboardRequestInput(ids: ids)))
      found = board
      prompt = board.prompt
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }

  private func compose() {
    guard let found else { return }
    var draft = Draft()
    draft.prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    draft.model = found.model
    draft.size = found.size ?? ""
    draft.loras = found.loras.map { Draft.Lora(name: $0.name, strength: $0.strength) }
    router.sheet = .composer(.draft(.image, draft))
  }
}
