import StudioKit
import SwiftUI

/// What is wrong with an item: Studio learns from it, and can run it again asking for the fix.
struct ReportView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let id: Int

  @State private var item: StoreMedia?
  @State private var chosen: Set<String> = []
  @State private var other = ""
  @State private var sees = false
  @State private var looking = false
  @State private var found: String?

  private static let elsewise = "Other Issue"

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ForEach(reasons, id: \.name) { reason in choice(reason.name) }
          choice(Self.elsewise)
          if chosen.contains(Self.elsewise) { TextField("Issue", text: $other, prompt: Text("Describe the issue"), axis: .vertical).labelsHidden() }
        } header: {
          Text("What's wrong with \(item.map { $0.title.isEmpty ? "this \($0.kind)" : $0.title } ?? "it")?").textCase(nil)
        } footer: {
          Text("Studio learns from reports and can fix it on another run.")
        }
        if sees, item?.kind == "image" {
          Section {
            Button("Inspect Image", systemImage: "eye") { Task { await look() } }.disabled(looking)
          } footer: {
            HStack {
              if looking { ProgressView().controlSize(.small) }
              Text(found ?? "A vision model can look for the issue.")
            }
          }
        }
      }
      .formStyle(.grouped)
      .disabled(item == nil)
      .safeAreaBar(edge: .bottom) {
        HStack(spacing: 12) {
          Button { send(fixing: false) } label: { Text("Report Only").frame(maxWidth: .infinity) }.buttonStyle(.glass)
          Button { send(fixing: true) } label: { Text("Fix & Run Again").frame(maxWidth: .infinity) }
            .prominent()
            .disabled(item?.prompt.isEmpty != false)
        }
        .controlSize(.large)
        .disabled(issue().isEmpty)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
      }
      .navigationTitle("Report")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } } }
      .task {
        if !(await session.perform { item = try await session.send(API.getMedia(id: id)) }) { return dismiss() }
        if item?.kind == "image", session.has(plugin: "chat") { sees = (try? await session.send(API.getChatModels()))?.vision == true }
      }
    }
    #if os(macOS)
      .frame(width: 440, height: 520)
    #endif
  }

  private func choice(_ name: String) -> some View {
    let on = chosen.contains(name)
    return Button {
      if on { chosen.remove(name) } else { chosen.insert(name) }
    } label: {
      HStack {
        Text(name)
        Spacer()
        if on { Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold) }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// Each kind's reasons, and the fix each asks for when run again (American English, for the model).
  private var reasons: [(name: String, fix: String)] {
    let picture = [
      ("Anatomy", "correct anatomy and proportions"), ("Artefacts", "clean, free of artifacts and noise"),
      ("Face", "a natural, well-formed face"), ("Hands", "natural hands with five fingers"),
      ("Pose", "people posed and placed as a real body could be"), ("Wrong Subject", "exactly the subject described"),
    ]
    let own =
      switch item?.kind {
      case "audio":
        [
          ("Cut Off", "a complete ending without abrupt cuts"), ("Lyrics", "lyrics sung clearly and correctly"),
          ("Noise", "clean audio without noise or distortion"), ("Voice", "a clear, natural voice"),
          ("Wrong Style", "exactly the style described"),
        ]
      case "video": picture + [("Flicker", "stable frames without flicker"), ("Motion", "smooth, natural motion")]
      default: picture + [("Text", "legible, correctly spelled text")]
      }
    return own.sorted { $0.0 < $1.0 }.map { (name: $0.0, fix: $0.1) }
  }

  /// What is chosen, by name or as the fixes asked for, and Other Issue in its own words.
  private func issue(asFixes: Bool = false) -> String {
    let named = reasons.filter { chosen.contains($0.name) }.map { asFixes ? $0.fix : $0.name }
    let own = chosen.contains(Self.elsewise) ? other.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    return (named + [own]).filter { !$0.isEmpty }.joined(separator: ", ")
  }

  private func look() async {
    looking = true
    defer { looking = false }
    await session.perform {
      let seen = try await session.send(API.postChatAssistantInspect(body: ChatInspectRequestInput(mediaId: id)))
      found = seen.issue ?? seen.reason
      guard let issue = seen.issue, !issue.isEmpty else { return }
      // A finding that isn't one of the reasons is reported in its own words.
      if reasons.contains(where: { $0.name == issue }) {
        chosen.insert(issue)
      } else {
        other = issue
        chosen.insert(Self.elsewise)
      }
    }
  }

  private func send(fixing: Bool) {
    guard let item else { return }
    let (said, fix) = (issue(), issue(asFixes: true))
    Task {
      await session.perform {
        let reported = try await session.send(API.postMediaReport(id: item.id, body: HttpapiReportFormInput(issue: said)))
        session.tell(.mediaUpdated(reported))
        if fixing { await session.again(item, asking: fix) } else { session.notice = "Reported" }
      }
    }
    dismiss()
  }
}

extension Session {
  /// Runs an item once more on its own model, asking for a fix. A picture or clip keeps its seed, so the fix
  /// changes only what was reported.
  func again(_ item: StoreMedia, asking fix: String) async {
    guard let model = catalogue.model(item.model), let kind = GalleryQuery.Kind(rawValue: item.kind) else {
      return problem = "This item's model isn't here any more. Recreate it on another."
    }
    var draft = Draft(settings: item.settings, prompt: item.prompt, model: item.model, kind: kind)
    draft.count = 1
    draft.enhance = Composer.off
    if kind != .audio {
      // A video's sound is described last, so the fix goes before it.
      if let sound = draft.prompt.range(of: "\noverall_soundscape:") {
        draft.prompt = "\(draft.prompt[..<sound.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)) \(fix)\(draft.prompt[sound.lowerBound...])"
      } else {
        draft.prompt += ", \(fix)"
      }
    } else if model.caps.instructions == true {
      draft.instructions = [draft.instructions, fix].filter { !$0.isEmpty }.joined(separator: ", ")
    } else {
      draft.seed = nil
    }
    let request = draft.request(on: model, count: 1, seconds: draft.seconds)
    await submit(
      HttpapiJobFormInput(
        action: "recreate", kind: item.kind, model: model.id, parentId: item.id, provider: model.provider, request: request),
      saying: "Reported. Running Again")
  }
}
