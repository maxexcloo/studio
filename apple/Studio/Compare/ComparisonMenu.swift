import StudioKit
import SwiftUI

/// A comparison's own actions.
struct ComparisonMenu: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let model: ComparisonModel
  let first: StoreMedia?
  /// Whether a wide toolbar already shows what organises it.
  var spread = false
  /// Keeps the winner's strength as its LoRA's own, where there is one to keep.
  let save: (() -> Void)?
  let rename: () -> Void

  var body: some View {
    Section {
      if let save { Button("Save Default Strength…", systemImage: "square.and.arrow.down", action: save) }
      if let parent = model.comparison?.parentId {
        Button("Open Earlier Comparison", systemImage: "arrow.up.right") { router.open(.comparison(parent)) }
      }
      if let first {
        Button("Recreate in Create…", systemImage: "arrow.trianglehead.2.clockwise") {
          router.sheet = .composer(.recreate(first.id))
        }
      }
    }
    if !spread { Section { ComparisonOrganising(model: model, rename: rename) } }
  }
}

/// A comparison's name and results.
struct ComparisonOrganising: View {
  @Environment(Router.self) private var router
  let model: ComparisonModel
  let rename: () -> Void

  var body: some View {
    Button(.rename, "Rename…", perform: rename).help("Rename")
    if let results = model.gallery {
      Button(.showInGallery) { router.open(.gallery(results)) }.help("Show in Gallery")
    }
  }
}

struct ArchiveButton: View {
  let model: ComparisonModel
  let close: () -> Void

  var body: some View {
    Button("Archive", systemImage: "archivebox") { Task { if await model.archive(true) { close() } } }.help("Archive")
  }
}

extension ComparisonModel {
  /// What it made, once any of it ran.
  var gallery: GalleryQuery? {
    guard let comparison, let set = comparison.setId, comparison.variants.contains(where: { $0.jobId != nil }) else { return nil }
    return GalleryQuery(kind: kind, view: .run(id: set, name: title))
  }

  func again(in session: Session, _ router: Router) async {
    await session.perform {
      router.open(.comparison(try await session.send(API.postCompareComparisonsAgain(id: id)).id))
    }
  }

  /// A video comparison sets up its first variant alone.
  func change(in session: Session, _ router: Router) async {
    guard kind == .video else { return router.sheet = .comparison(.comparison(id)) }
    await session.perform {
      let run = try await session.send(API.getCompareComparisonsRecreate(id: id))
      router.sheet = .composer(.draft(.video, Draft(run)))
    }
  }
}

/// The ways a comparison makes more: another variant, the same again, or again with changes.
struct RunAgain: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let model: ComparisonModel

  /// The models that can run and aren't here yet, by family.
  private var families: [(name: String, models: [MediaModel])] {
    let shown = Set(model.comparison?.variants.map(\.model) ?? [])
    let offered = session.catalogue.offered(model.kind).filter { $0.runs && !shown.contains($0.id) }
    return Dictionary(grouping: offered, by: \.family).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
      .map { ($0.key, $0.value) }
  }

  var body: some View {
    // A side that was uploaded has no model to run.
    let models = model.comparison?.variants.map(\.model) ?? []
    if models.first?.isEmpty == false { Menu("Add Variant", systemImage: "plus") { variants }.help("Add Variant") }
    if !models.contains("") {
      Button("Compare Again", systemImage: "arrow.clockwise") { Task { await model.again(in: session, router) } }.keyboardShortcut("r").help("Compare Again")
    }
    Button { Task { await model.change(in: session, router) } } label: { Label("With Changes…", systemImage: "slider.horizontal.3") }
      .accessibilityLabel("Compare with Changes")
      .help("Compare with Changes")
  }

  @ViewBuilder private var variants: some View {
    Button("New Seed", systemImage: "dice") { Task { await model.add() } }
    ForEach(families, id: \.name) { family in
      Section(family.name) { ForEach(family.models) { other in Button(other.name) { Task { await model.add(other) } } } }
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
