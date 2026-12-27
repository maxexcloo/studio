import StudioKit
import SwiftUI

/// Picks one picture from the gallery or uploads. A video gives its last frame.
struct PictureChooser: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let title: String
  let pick: (StoreMedia) -> Void

  @State private var query = GalleryQuery()
  @State private var words = ""

  private var list: MediaList { session.list(query) }

  var body: some View {
    NavigationStack {
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 100, maximum: 160), spacing: 2)], spacing: 2) {
          ForEach(list.items) { item in
            Button {
              pick(item)
              dismiss()
            } label: {
              Cover(id: item.shown.id, hash: item.thumbhash)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(item.label)
            .accessibilityHint(item.prompt)
            .accessibilityIdentifier("chooser-picture")
            .onAppear { list.reached(item.id) }
          }
        }
      }
      .overlay {
        switch list.state {
        case .loading where list.items.isEmpty: ProgressView()
        case .failed(let message): LoadFailure(message: message) { await list.reload() }
        case .ready where list.items.isEmpty:
          ContentUnavailableView(query.narrowed ? "No Matches" : "No Pictures", systemImage: "photo.on.rectangle")
        default: EmptyView()
        }
      }
      .task(id: query) { await list.load() }
      .task(id: words) {
        guard words != query.search else { return }
        try? await Task.sleep(for: .milliseconds(300))
        if !Task.isCancelled { query.search = words }
      }
      .safeAreaBar(edge: .top) {
        Picker("Show", selection: $query.view) {
          ForEach([GalleryScope.all, .liked, .uploads, .imported], id: \.self) { Text($0.title) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .padding(.horizontal)
        .padding(.vertical, 6)
      }
      .searchable(text: $words, prompt: "Search Pictures")
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .primaryAction) {
          Picker("Type", selection: $query.kind) {
            ForEach([GalleryQuery.Kind.image, .video]) { Label($0.title, systemImage: $0.symbol).tag($0) }
          }
          .pickerStyle(.segmented)
        }
      }
    }
    #if os(macOS)
      .frame(width: 640, height: 560)
    #endif
  }
}
