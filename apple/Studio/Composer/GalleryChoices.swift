import StudioKit
import SwiftUI

/// The gallery to choose from, for Create's references and what Chat attaches: searched, sorted and filtered one way,
/// with each choice numbered in the order it was made.
struct GalleryChoices<Above: View>: View {
  @Environment(Session.self) private var session
  let kinds: [GalleryQuery.Kind]
  @Binding var query: GalleryQuery
  /// The IDs chosen, in order.
  let chosen: [Int]
  /// Whether another can be.
  var full = false
  let choose: (StoreMedia) -> Void
  /// What stands over the items and scrolls with them.
  @ViewBuilder let above: Above

  @State private var search = ""

  var body: some View {
    let list = session.list(query)
    ScrollView {
      above
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 104, maximum: 160), spacing: 3)], spacing: 3) {
        ForEach(list.items) { item in
          let at = chosen.firstIndex(of: item.id)
          Button { choose(item) } label: { tile(item, at) }
            .buttonStyle(.plain)
            .disabled(at == nil && full)
            .accessibilityLabel(item.label)
            .accessibilityIdentifier("reference")
            .accessibilityAddTraits(at == nil ? [] : .isSelected)
            .contextMenu {
              Button(at == nil ? "Choose" : "Remove", systemImage: at == nil ? "checkmark" : "minus.circle") { choose(item) }
            } preview: {
              if item.kind != "audio" {
                MediaImage(id: item.shown.id, variant: .display, hash: item.thumbhash, size: CGSize(width: 340, height: 340 / max(item.ratio, 0.4)), fill: false)
              } else {
                Text(item.label).padding()
              }
            }
            .onAppear { list.reached(item.id) }
        }
      }
      if list.items.isEmpty { nothing(list).frame(minHeight: 240) }
    }
    .safeAreaBar(edge: .top) {
      if kinds.count > 1 {
        Picker("Kind", selection: $query.kind) { ForEach(kinds, id: \.self) { Text($0.title).tag($0) } }
          .pickerStyle(.segmented)
          .labelsHidden()
          .frame(maxWidth: 320)
          .padding(.horizontal, 16)
          .padding(.bottom, 8)
      }
    }
    .searchable(text: $search, prompt: "Search \(query.kind.title)")
    .toolbar {
      ToolbarItem(placement: .primaryAction) { Menu(.sortFilter) { options }.badge(filters) }
    }
    .onChange(of: query.sort) { if query.sort == .shuffle { query.seed = Int.random(in: 1..<1_000_000) } }
    .task(id: query) { await session.list(query).load() }
    .task(id: search) {
      guard search != query.search, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
      query.search = search
    }
  }

  private var filters: Int { (query.view == .uploads ? 1 : 0) + (query.rating == nil ? 0 : 1) }

  @ViewBuilder private func nothing(_ list: MediaList) -> some View {
    switch list.state {
    case .loading: ProgressView()
    case .failed(let message): LoadFailure(message: message) { await list.reload() }
    case .ready:
      if query.search.isEmpty, filters == 0 {
        EmptyList("No \(query.kind.title)", symbol: query.kind.symbol)
      } else {
        NoResults(search: query.search, clear: filters == 0 ? nil : { (query.view, query.rating) = (.all, nil) })
      }
    }
  }

  @ViewBuilder private var options: some View {
    // Best First is for looking through results, not finding one to use.
    Picker("Sort", systemImage: "arrow.up.arrow.down", selection: $query.sort) {
      ForEach(GalleryQuery.Sort.allCases.filter { $0 != .best }) { Text($0.title) }
    }
    .pickerStyle(.menu)
    Section {
      Picker("Rating", systemImage: "hand.thumbsup", selection: $query.rating) {
        Text("Any").tag(GalleryQuery.Rating?.none)
        ForEach(GalleryQuery.Rating.allCases) { Text($0.title).tag(GalleryQuery.Rating?.some($0)) }
      }
      .pickerStyle(.menu)
      Toggle("Uploads", systemImage: "square.and.arrow.down", isOn: Binding { query.view == .uploads } set: { query.view = $0 ? .uploads : .all })
    }
  }

  private func tile(_ item: StoreMedia, _ at: Int?) -> some View {
    GeometryReader { space in MediaTile(item: item, size: space.size).equatable() }
      .aspectRatio(1, contentMode: .fit)
      .overlay(alignment: .topTrailing) {
        if let at {
          Text(at + 1, format: .number)
            .font(.footnote.bold())
            .foregroundStyle(.white)
            .frame(minWidth: 24, minHeight: 24)
            .background(.tint, in: .circle)
            .padding(6)
        }
      }
      .overlay { if at != nil { Rectangle().strokeBorder(.tint, lineWidth: 3) } }
      .contentShape(.rect)
  }
}
