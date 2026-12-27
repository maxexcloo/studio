import StudioKit
import SwiftUI

/// An item's title and notes.
struct NotesEditor: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let id: Int

  @State private var item: StoreMedia?
  @State private var title = ""
  @State private var notes = ""

  var body: some View {
    NavigationStack {
      Form {
        TextField("Title", text: $title)
        TextField("Notes", text: $notes, axis: .vertical)
          .lineLimit(4...12)
      }
      .formStyle(.grouped)
      .disabled(item == nil)
      .navigationTitle("Title & Notes")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            if let item { session.describe(item, title: title, notes: notes) }
            dismiss()
          }
          .disabled(item == nil)
        }
      }
      .task {
        let read = await session.perform {
          let item = try await session.send(API.getMedia(id: id))
          (title, notes, self.item) = (item.title, item.notes, item)
        }
        if !read { dismiss() }
      }
    }
    .presentationDetents([.medium, .large])
    #if os(macOS)
      .frame(width: 420, height: 300)
    #endif
  }
}
