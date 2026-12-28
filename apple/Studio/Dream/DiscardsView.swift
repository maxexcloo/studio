import StudioKit
import SwiftUI

/// What the deck discarded, each of which can still be accepted.
struct DiscardsView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var space
  @AppStorage("grid.columns") private var chosen = 0
  @AppStorage("grid.whole") private var whole = false
  @AppStorage("dream.discards.kind") private var kind = ""

  private struct Discard: Identifiable, Equatable {
    let item: StoreMedia
    let reason: DislikeReason?
    var id: Int { item.id }
  }

  @State private var discards = Pages<Discard>()
  @State private var selection: Set<Int>?
  @State private var deleting = false
  @State private var width = 0.0

  private var dream: Dream { session.dream }
  /// Less those accepted since, here or in the viewer.
  private var shown: [Discard] { discards.items.filter { dream.discarded.contains($0.id) } }

  var body: some View {
    let columns = GridOptions.columns(chosen, width: width)
    let side = max(1, (width - 2 * Double(columns - 1)) / Double(columns))
    let shown = shown
    ScrollView {
      Picker("Show", selection: $kind) {
        Text("All").tag("")
        Text("Images").tag("image")
        Text("Videos").tag("video")
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      .frame(maxWidth: 420)
      .padding(.horizontal)
      .padding(.vertical, 8)
      if width > 0 {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: 2), count: columns), spacing: 2) {
          ForEach(shown) { tile($0, side) }
          if discards.more { ProgressView().task(id: discards.items.count) { await discards.next() } }
        }
      }
    }
    .frame(maxWidth: .infinity)
    .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
    .overlay {
      if shown.isEmpty {
        if let failure = discards.failure {
          LoadFailure(message: failure, retry: load)
        } else if discards.loading {
          ProgressView()
        } else {
          ContentUnavailableView("No Discards", systemImage: "archivebox")
        }
      }
    }
    .navigationTitle("Discards")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar { toolbar }
    .refreshable { await load() }
    .task(id: "\(kind) \(dream.pastChanges)") { await load() }
    .sheet(isPresented: $deleting) { DeleteDiscards(unreviewed: unreviewed) { await delete(unreviewed: $0) } }
  }

  private var unreviewed: Int { shown.count { $0.reason != nil && $0.item.viewedAt == nil } }

  private func tile(_ discard: Discard, _ side: Double) -> some View {
    Button {
      if selection != nil {
        selection!.formSymmetricDifference([discard.id])
      } else {
        router.open(.item(ItemRoute(id: discard.id, ids: around(discard.id))))
      }
    } label: {
      let preferences = session.catalogue.preferences
      let titled = preferences?.tileCaptions != .never && !discard.item.title.isEmpty
      MediaTile(
        item: discard.item, size: CGSize(width: side, height: side), selected: selection.map { $0.contains(discard.id) },
        note: titled ? TileNote(title: discard.item.title) : nil, badges: preferences?.tileBadges != .never, whole: whole)
        .equatable()
        .overlay(alignment: accepts(side) ? .topLeading : .top) {
          if let reason = discard.reason {
            Text(reason.title).font(.caption2.weight(.semibold)).foregroundStyle(.white).padding(.horizontal, 8).padding(.vertical, 4)
              .background(.black.opacity(0.55), in: .capsule).padding(8)
          }
        }
    }
    .buttonStyle(.plain)
    .overlay(alignment: .topTrailing) {
      if accepts(side) {
        Button("Accept \(discard.item.label)", systemImage: "checkmark") { accept([discard.id]) }
          .labelStyle(.iconOnly).font(.subheadline.bold()).foregroundStyle(.white)
          .frame(width: 32, height: 32).background(.black.opacity(0.55), in: .circle)
          .frame(width: 44, height: 44).contentShape(.rect)
          .buttonStyle(.plain)
          .help("Accept")
      }
    }
    .opensViewer(discard.id, in: space)
    .contextMenu {
      Button("Accept", systemImage: "checkmark") { accept([discard.id]) }
      Button("Select", systemImage: "checkmark.circle") { selection = [discard.id] }
    }
    .accessibilityHint(discard.reason?.title ?? "")
  }

  /// Whether a tile has room for its own Accept; smaller ones are accepted by selecting them.
  private func accepts(_ side: Double) -> Bool { selection == nil && side >= 140 }

  /// The items about one, as many as the viewer opens among.
  private func around(_ id: Int) -> [Int] {
    let ids = shown.map(\.id)
    let at = ids.firstIndex(of: id) ?? 0
    return Array(ids[max(0, at - 40)..<min(ids.count, at + 60)])
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    if let selection {
      ToolbarItem(placement: .cancellationAction) { Button("Done") { self.selection = nil } }
      ToolbarItem(placement: .principal) { Text(selection.isEmpty ? "Select Items" : "\(selection.count) Selected").font(.headline) }
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Select All") { self.selection = Set(shown.map(\.id)) }
        Button("Accept", systemImage: "checkmark") {
          accept(Array(selection))
          self.selection = nil
        }
        .disabled(selection.isEmpty)
      }
    } else {
      ToolbarItemGroup(placement: .primaryAction) {
        Menu("View", systemImage: "square.grid.2x2") { GridOptions() }
        Button("Select") { selection = [] }.disabled(shown.isEmpty)
        Button("Delete All…", systemImage: "trash", role: .destructive) { deleting = true }.disabled(shown.isEmpty)
      }
    }
  }

  private func load() async {
    let (session, kind) = (session, kind)
    await discards.load(kind) { cursor in
      let page = try await session.send(API.getDreamPast(choice: "discarded", cursor: cursor, kind: kind.isEmpty ? nil : kind))
      guard !page.results.isEmpty else { return ([], page.nextCursor) }
      let ids = page.results.map(\.mediaId)
      let items = try await session.send(API.getMedia(id: ids.map(String.init), limit: String(ids.count))).items
      session.dream.discarded.formUnion(ids)
      let byID = Dictionary(items.map { ($0.id, $0) }) { $1 }
      return (page.results.compactMap { past in
        byID[past.mediaId].map { Discard(item: $0, reason: past.reason.flatMap(DislikeReason.init)) }
      }, page.nextCursor)
    }
  }

  private func accept(_ ids: [Int]) { withAnimation { dream.accept(ids) } }

  private func delete(unreviewed: Bool) async {
    await session.perform { _ = try await session.send(API.deleteDreamDiscarded(all: unreviewed ? "true" : nil)) }
    await load()
  }
}

/// Confirms Delete All, which can take what Dream set aside unseen with it.
private struct DeleteDiscards: View {
  @Environment(\.dismiss) private var dismiss
  let unreviewed: Int
  let delete: (Bool) async -> Void
  @State private var all = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(
            unreviewed > 0
              ? "Reviewed discards are permanently deleted. Kept results and unreviewed results set aside by Dream stay."
              : "Discarded results are permanently deleted. Kept ones stay.")
        }
        if unreviewed > 0 {
          Toggle(isOn: $all) {
            Text("Also Delete Unreviewed")
            Text("\(unreviewed) set aside by Dream have not been reviewed yet.")
          }
        }
        Section {
          Button("Delete", role: .destructive) {
            dismiss()
            Task { await delete(all) }
          }
          .frame(maxWidth: .infinity)
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Delete All Discards")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
    }
    .presentationDetents([.medium])
    #if os(macOS)
      .frame(width: 420, height: 280)
    #endif
  }
}
