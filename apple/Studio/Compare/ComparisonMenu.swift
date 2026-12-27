import StudioKit
import SwiftUI

/// A comparison's own actions.
struct ComparisonMenu: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let model: ComparisonModel
  let first: StoreMedia?
  /// Keeps the winner's strength as its LoRA's own, where there is one to keep.
  let save: (() -> Void)?
  let rename: () -> Void
  let close: () -> Void

  var body: some View {
    if model.archived {
      Button("Restore", systemImage: "arrow.uturn.backward") { Task { await model.archive(false) } }
    } else {
      Section {
        if let save { Button("Save Default Strength…", systemImage: "square.and.arrow.down", action: save) }
        if let parent = model.comparison?.parentId {
          Button("Open Earlier Comparison", systemImage: "arrow.up.right") { router.open(.comparison(parent)) }
        }
        if let first {
          Button("Recreate in Composer…", systemImage: "arrow.trianglehead.2.clockwise") {
            router.sheet = .composer(.recreate(first.id))
          }
        }
      }
      Section {
        Button("Rename…", systemImage: "pencil", action: rename)
        if let comparison = model.comparison, let set = comparison.setId, comparison.variants.contains(where: { $0.jobId != nil }) {
          Button("Show in Gallery", systemImage: "photo.on.rectangle.angled") {
            router.open(.gallery(GalleryQuery(kind: model.kind, view: .run(id: set, name: model.title))))
          }
        }
      }
      Section {
        Button("Archive", systemImage: "archivebox") { Task { if await model.archive(true) { close() } } }
      }
    }
  }
}

/// The ways a comparison makes more: another variant, the same again, or again with changes.
struct RunAgain: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let model: ComparisonModel
  private var video: Bool { model.kind == .video }

  /// The models that can run and aren't here yet, by family.
  private var families: [(name: String, models: [MediaModel])] {
    let shown = Set(model.comparison?.variants.map(\.model) ?? [])
    let offered = session.catalogue.offered(model.kind).filter { $0.runs && !shown.contains($0.id) }
    return Dictionary(grouping: offered, by: \.family).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
      .map { ($0.key, $0.value) }
  }

  var body: some View {
    Menu("Add Variant", systemImage: "plus") { variants }.help("Add Variant")
    runs
  }

  @ViewBuilder private var runs: some View {
    Button("Compare Again", systemImage: "arrow.clockwise") { Task { await again() } }.keyboardShortcut("r").help("Compare Again")
    Button { Task { await change() } } label: { Label("With Changes…", systemImage: "slider.horizontal.3") }
      .accessibilityLabel("Compare with Changes")
      .help("Compare with Changes")
  }

  @ViewBuilder private var variants: some View {
    Button("New Seed", systemImage: "dice") { Task { await model.add() } }
    ForEach(families, id: \.name) { family in
      Section(family.name) { ForEach(family.models) { other in Button(other.name) { Task { await model.add(other) } } } }
    }
  }

  private func again() async {
    await session.perform {
      router.open(.comparison(try await session.send(API.postCompareComparisonsAgain(id: model.id)).id))
    }
  }

  /// A video comparison sets up its first variant alone.
  private func change() async {
    guard video else { return router.sheet = .comparison(.comparison(model.id)) }
    await session.perform {
      let run = try await session.send(API.getCompareComparisonsRecreate(id: model.id))
      router.sheet = .composer(.draft(.video, Draft(run)))
    }
  }
}

/// The same in a row under a narrow screen's title, by name where the names fit.
struct RunAgainRow: View {
  let model: ComparisonModel

  var body: some View {
    ViewThatFits(in: .horizontal) {
      row.labelStyle(.titleAndIcon)
      row.labelStyle(.titleOnly)
      row.labelStyle(.iconOnly)
    }
    .font(.footnote)
    .lineLimit(1)
    .buttonStyle(.bordered)
    .buttonBorderShape(.capsule)
    .menuStyle(.button)
    .tint(.primary)
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 12)
    .padding(.vertical, 4)
  }

  private var row: some View { HStack(spacing: 6) { RunAgain(model: model) }.fixedSize() }
}
