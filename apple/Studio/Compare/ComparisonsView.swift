import StudioKit
import SwiftUI

/// Every comparison, each as its newest picture over how many it holds.
struct ComparisonsView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @Environment(\.dynamicTypeSize) private var type

  @State private var kind = GalleryQuery.Kind.image
  @State private var width = 0.0
  /// The archived ones in place of those in use, read as they are asked for.
  @State private var archived = false
  @State private var archive: [CompareComparison]?
  @State private var cursor: String?
  @State private var problem: String?

  private let gap = 12.0
  private var list: MediaList { session.list(GalleryQuery(kind: kind, view: .comparisons)) }
  private var columns: Int { type.isAccessibilitySize ? max(1, Int(width / 340)) : max(2, Int(width / 200)) }
  private var side: Double { ((width - 32 - gap * Double(columns - 1)) / Double(columns)).rounded(.down) }

  var body: some View {
    let list = list
    // Measured around the scroll view, which is only as wide as what it holds.
    GeometryReader { space in
      grid(list).onChange(of: space.size.width, initial: true) { width = space.size.width }
    }
    .overlay {
      if archived {
        if let problem, archive == nil {
          LoadFailure(message: problem) { await readArchive() }
        } else if archive == nil {
          ProgressView()
        } else if kept.isEmpty, cursor == nil {
          ContentUnavailableView("Nothing Archived", systemImage: "archivebox")
        }
      } else if list.items.isEmpty {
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
    .navigationTitle(archived ? "Archived Comparisons" : "Comparisons")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Toggle("Archived", systemImage: archived ? "archivebox.fill" : "archivebox", isOn: $archived).help("Archived")
      }
      ToolbarItem(placement: .primaryAction) { Button("New Comparison…", systemImage: "plus", action: create).keyboardShortcut("n", modifiers: [.command, .option]) }
    }
    .task(id: kind) {
      // Kept from an earlier visit, it may lack comparisons made since.
      if list.state == .ready { await list.reload() } else { await list.load() }
    }
    .task(id: archived) { if archived { await readArchive() } }
    .onStudioEvent { event in
      if archived, case .compareChanged = event { Task { await readArchive() } }
    }
    .refreshable { if archived { await readArchive() } else { await list.reload() } }
  }

  /// The archived ones of the kind shown.
  private var kept: [CompareComparison] {
    (archive ?? []).filter { ($0.variants.first?.kind == "video") == (kind == .video) }
  }

  private func readArchive(more: Bool = false) async {
    do {
      let page = try await session.send(API.getCompareArchive(cursor: more ? cursor : nil))
      let known = Set(more ? (archive ?? []).map(\.id) : [])
      archive = (more ? archive ?? [] : []) + page.comparisons.filter { !known.contains($0.id) }
      cursor = page.nextCursor.isEmpty ? nil : page.nextCursor
      problem = nil
    } catch is CancellationError {
    } catch { problem = error.localizedDescription }
  }

  private func grid(_ list: MediaList) -> some View {
    ScrollView {
      if width > 0 {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: gap), count: columns), spacing: 20) {
          if archived {
            ForEach(kept, id: \.id) { comparison in
              Button { router.open(.comparison(comparison.id)) } label: { cell(comparison) }.buttonStyle(.plain).hovers()
            }
            if cursor != nil {
              if problem != nil {
                AsyncButton("Try Again") { await readArchive(more: true) }.buttonStyle(.bordered)
              } else {
                ProgressView().task(id: cursor) { await readArchive(more: true) }
              }
            }
          } else {
            ForEach(list.items) { item in
              Button { item.comparisonId.map { router.open(.comparison($0)) } } label: {
                cell(item, named: item.label, of: item.stack ?? 1, made: item.made)
              }
              .buttonStyle(.plain).hovers()
              .onAppear { list.reached(item.id) }
            }
          }
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
      }
    }
    .accessibilityIdentifier("comparisons")
  }

  private func cell(_ comparison: CompareComparison) -> some View {
    let results = comparison.variants.flatMap(\.media)
    let name = [comparison.title == "Comparison" ? "" : comparison.title, comparison.prompt, "Comparison"].first { !$0.isEmpty } ?? ""
    return cell(results.last, named: name, of: results.count, made: Date(milliseconds: comparison.createdAt))
  }

  private func cell(_ item: StoreMedia?, named name: String, of many: Int, made: Date) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Group {
        if let item {
          MediaImage(id: item.shown.id, hash: item.thumbhash, size: CGSize(width: side, height: side))
        } else {
          Rectangle().fill(.quaternary).frame(width: side, height: side)
        }
      }
      .clipShape(.rect(cornerRadius: 10))
      VStack(alignment: .leading, spacing: 1) {
        Text(name).fontWeight(.medium).lineLimit(type.isAccessibilitySize ? 3 : 1)
        Text("\(count(many, "Item")) · \(made.formatted(.relative(presentation: .named)))")
          .foregroundStyle(.secondary)
          .lineLimit(type.isAccessibilitySize ? 2 : 1)
      }
      .font(.footnote)
    }
    .frame(width: side)
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
  }

  private func create() { router.sheet = .comparison(.draft(Draft())) }
}
