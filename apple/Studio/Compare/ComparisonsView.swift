import StudioKit
import SwiftUI

/// Every comparison, each as its newest picture over how many it holds.
struct ComparisonsView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var kind = GalleryQuery.Kind.image
  @State private var width = 0.0

  private let gap = 12.0
  private var list: MediaList { session.list(GalleryQuery(kind: kind, view: .comparisons)) }
  private var columns: Int { max(2, Int(width / 200)) }
  private var side: Double { ((width - 32 - gap * Double(columns - 1)) / Double(columns)).rounded(.down) }

  var body: some View {
    let list = list
    // Measured around the scroll view, which is only as wide as what it holds.
    GeometryReader { space in
      grid(list).onChange(of: space.size.width, initial: true) { width = space.size.width }
    }
    .overlay {
      if list.items.isEmpty {
        switch list.state {
        case .loading: ProgressView()
        case .failed(let message): LoadFailure(message: message) { await list.reload() }
        case .ready:
          ContentUnavailableView {
            Label("No Comparisons", systemImage: "rectangle.split.2x1")
          } actions: {
            Button("New Comparison…", action: create)
          }
        }
      }
    }
    .safeAreaBar(edge: .top) {
      Picker("Kind", selection: $kind) {
        Text("Images").tag(GalleryQuery.Kind.image)
        Text("Videos").tag(GalleryQuery.Kind.video)
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      .frame(maxWidth: 320)
      .padding(.horizontal)
      .padding(.vertical, 6)
    }
    .navigationTitle("Comparisons")
    .toolbar {
      ToolbarItem(placement: .primaryAction) { Button("New Comparison…", systemImage: "plus", action: create) }
    }
    .task(id: kind) {
      // Kept from an earlier visit, it may lack comparisons made since.
      if list.state == .ready { await list.reload() } else { await list.load() }
    }
    .refreshable { await list.reload() }
  }

  private func grid(_ list: MediaList) -> some View {
    ScrollView {
      if width > 0 {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: gap), count: columns), spacing: 20) {
          ForEach(list.items) { item in
            Button { item.comparisonId.map { router.open(.comparison($0)) } } label: { cell(item) }
              .buttonStyle(.plain)
              .onAppear { list.reached(item.id) }
          }
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
      }
    }
    .accessibilityIdentifier("comparisons")
  }

  private func cell(_ item: StoreMedia) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      MediaImage(id: item.shown.id, hash: item.thumbhash, size: CGSize(width: side, height: side))
        .clipShape(.rect(cornerRadius: 10))
      VStack(alignment: .leading, spacing: 1) {
        Text(item.label).fontWeight(.medium).lineLimit(1)
        Text("\(count(item.stack ?? 1, "Item")) · \(item.made.formatted(.relative(presentation: .named)))")
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }
      .font(.footnote)
    }
    .frame(width: side)
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
  }

  private func create() { router.sheet = .comparison(.draft(Draft())) }
}
