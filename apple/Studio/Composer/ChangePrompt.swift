import SwiftUI

/// Says what to change in the prompt, with the prompt beneath to read. Its words stay until they are used.
struct ChangePrompt: View {
  @Environment(\.dismiss) private var dismiss
  @Bindable var composer: Composer
  @FocusState private var writing: Bool

  var body: some View {
    Form {
      Section {
        TextField("Change", text: $composer.wanted, prompt: Text("Make it a winter scene at dusk"), axis: .vertical)
          .labelsHidden()
          .lineLimit(3...8)
          .focused($writing)
          .accessibilityLabel("Change")
          .accessibilityIdentifier("change")
      } footer: {
        Text("Say what to change, and Studio rewrites the prompt.")
      }
      Section("Prompt") { Text(composer.draft.prompt).foregroundStyle(.secondary).textSelection(.enabled) }
    }
    .formStyle(.grouped)
    .scrollDismissesKeyboard(.interactively)
    .navigationTitle("Change Prompt")
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button("Change") {
          composer.change(composer.wanted)
          composer.wanted = ""
          dismiss()
        }
        .disabled(composer.wanted.trimmed.isEmpty)
        .keyboardShortcut(.return, modifiers: .command)
      }
    }
    .onAppear { writing = true }
  }
}
