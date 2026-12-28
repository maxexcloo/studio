import StudioKit
import SwiftUI

/// New Storyboard and Edit Storyboard: its title, the story its shots tell and who it is about.
struct StoryboardForm: View {
  @Environment(Session.self) private var session

  var editing: StoryboardStoryboard?
  /// Asks to delete it, once the form has closed.
  var delete: (() -> Void)?
  let saved: (StoryboardStoryboard) -> Void

  @State private var title = ""
  @State private var brief = ""
  @FocusState private var inBrief: Bool
  @State private var characters: Set<Int> = []

  // A new one may leave its title to the text model; it needs something to be known by.
  private var ready: Bool { !title.blank || (editing == nil && !brief.blank) }

  init(editing: StoryboardStoryboard? = nil, delete: (() -> Void)? = nil, saved: @escaping (StoryboardStoryboard) -> Void) {
    self.editing = editing
    self.delete = delete
    self.saved = saved
    _title = State(initialValue: editing?.title ?? "")
    _brief = State(initialValue: editing?.brief ?? "")
    _characters = State(initialValue: Set(editing?.characters.map(\.id) ?? []))
  }

  var body: some View {
    FormSheet(title: editing == nil ? "New Storyboard" : "Edit Storyboard", action: editing == nil ? "Create" : "Save", ready: ready, needs: "Add a title or a brief.",
      edited: title != (editing?.title ?? "") || brief != (editing?.brief ?? "")
        || characters != Set(editing?.characters.map(\.id) ?? []), delete: delete
    ) {
      let cast = characters.sorted()
      let next =
        if let editing {
          try await session.send(
            API.patchStoryboardStoryboards(id: editing.id, body: StoryboardEditFormInput(brief: brief, characters: cast, title: title)))
        } else {
          try await session.send(API.postStoryboardStoryboards(body: StoryboardCreateFormInput(brief: brief, characters: cast, title: title)))
        }
      saved(next)
    } content: {
      Section { TextField("Title", text: $title).submitLabel(.next).onSubmit { inBrief = true } }
      Section("Brief") {
        TextField("Brief", text: $brief, prompt: Text("The story or idea the shots tell"), axis: .vertical).labelsHidden().lineLimit(5...14)
          .focused($inBrief)
          .accessibilityIdentifier("brief")
      }
      Cast(all: $0, chosen: $characters)
    }
  }
}

/// New Shot and Edit Shot; the prompt is text for generation models.
struct ShotForm: View {
  @Environment(Session.self) private var session

  let storyboard: Int
  var editing: StoryboardShot?
  /// Asks to delete it, once the form has closed.
  var delete: (() -> Void)?
  let saved: (StoryboardStoryboard) -> Void

  @State private var prompt = ""
  @State private var camera = ""
  @State private var seconds = 5
  @State private var characters: Set<Int> = []

  init(storyboard: Int, editing: StoryboardShot? = nil, delete: (() -> Void)? = nil, saved: @escaping (StoryboardStoryboard) -> Void) {
    self.storyboard = storyboard
    self.editing = editing
    self.delete = delete
    self.saved = saved
    _prompt = State(initialValue: editing?.prompt ?? "")
    _camera = State(initialValue: editing?.camera ?? "")
    _seconds = State(initialValue: editing?.seconds ?? 5)
    _characters = State(initialValue: Set(editing?.characters.map(\.id) ?? []))
  }

  var body: some View {
    FormSheet(title: editing == nil ? "New Shot" : "Edit Shot", action: editing == nil ? "Add" : "Save", ready: !prompt.blank, needs: "Write a prompt for the shot.",
      edited: prompt != (editing?.prompt ?? "") || camera != (editing?.camera ?? "")
        || seconds != (editing?.seconds ?? 5) || characters != Set(editing?.characters.map(\.id) ?? []), delete: delete
    ) {
      let cast = characters.sorted()
      let next =
        if let editing {
          try await session.send(
            API.patchStoryboardStoryboardsShots(
              id: storyboard, shot: editing.id,
              body: StoryboardShotFormInput(camera: camera, characters: cast, prompt: prompt, seconds: seconds)))
        } else {
          try await session.send(
            API.postStoryboardStoryboardsShots(
              id: storyboard,
              body: StoryboardShotsFormInput(
                shots: [StoryboardShotInputInput(camera: camera, characters: cast, prompt: prompt, seconds: seconds)])))
        }
      saved(next)
    } content: {
      Section("Prompt") {
        TextField("Prompt", text: $prompt, prompt: Text("What the shot shows and what happens in it"), axis: .vertical)
          .labelsHidden()
          .lineLimit(4...12)
          .accessibilityIdentifier("shot-prompt")
      }
      Section("Camera") { TextField("Camera", text: $camera, prompt: Text("Slow push in, medium close-up")).labelsHidden() }
      Section {
        Stepper(value: $seconds, in: 1...60) { LabeledContent("Length", value: "\(seconds) sec") }
      }
      Cast(all: $0, chosen: $characters)
    }
  }
}

/// How many shots the text model writes from the brief, in place of any there are.
struct WriteShots: View {
  @Environment(\.dismiss) private var dismiss
  let replacing: Int
  let write: (Int) -> Void

  @State private var shots = 6

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Stepper(value: $shots, in: 1...20) { LabeledContent("Shots", value: shots, format: .number) }
        } footer: {
          if replacing > 0 {
            Text(replacing == 1 ? "The shot here now is deleted for good." : "The \(replacing) shots here now are deleted for good.")
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Write Shots")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(replacing > 0 ? "Replace" : "Write", role: replacing > 0 ? .destructive : nil) {
            dismiss()
            write(shots)
          }
        }
      }
      .cancels(unsaved: false)
    }
    .presentationSizing(.form)
    #if os(macOS)
      .frame(width: 360, height: 200)
    #endif
  }
}

/// A form over the screen that stays, with what Studio said, until its change is saved.
private struct FormSheet<Fields: View>: View {
  @Environment(\.dismiss) private var dismiss
  let title: String
  let action: String
  let ready: Bool
  /// What it still lacks while it can't be saved.
  let needs: String
  /// Whether it holds words not yet saved, which a tap outside the form must not lose.
  let edited: Bool
  let delete: (() -> Void)?
  let save: () async throws -> Void
  /// The form's fields, given the saved characters.
  @ViewBuilder let content: ([StoreCharacter]) -> Fields

  @Environment(Session.self) private var session
  @State private var characters: [StoreCharacter] = []
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Form {
        if let failure { Text(failure).foregroundStyle(.red) }
        content(characters)
        if !ready { Section {} footer: { Text(needs) } }
        if let delete {
          Section {
            Button(.delete) {
              dismiss()
              delete()
            }
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton(action) {
            do {
              failure = nil
              try await save()
              dismiss()
            } catch {
              failure = error.localizedDescription
            }
          }
          .disabled(!ready)
        }
      }
      .cancels(unsaved: edited)
    }
    .task { characters = (try? await session.send(API.getCharacters())) ?? [] }
    #if os(macOS)
      .frame(width: 460, height: 480)
    #endif
  }
}

/// Which saved characters a storyboard or a shot shows; nothing while none are saved.
private struct Cast: View {
  let all: [StoreCharacter]
  @Binding var chosen: Set<Int>

  var body: some View {
    if !all.isEmpty {
      Section("Characters") {
        ForEach(all, id: \.id) { character in
          CheckRow(title: character.name, on: chosen.contains(character.id)) {
            if chosen.remove(character.id) == nil { chosen.insert(character.id) }
          }
        }
      }
    }
  }
}

extension String {
  fileprivate var blank: Bool { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}
