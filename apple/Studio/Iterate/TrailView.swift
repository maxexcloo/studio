import StudioKit
import SwiftUI

/// An open session: its steps, newest at the bottom, over the field that makes the next.
struct TrailView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.zoomSpace) private var space

  let id: String
  /// Which session shows beside the list, where it does.
  var open: Binding<String?>?

  @State private var model: TrailModel?
  @State private var away = false
  /// Each change goes to the newest step.
  @State private var jump = 0
  /// Where the pictures in view were as one opened, for the viewer to close back into.
  @State private var places: [(id: Int, frame: CGRect)] = []
  @State private var deletingStep: Step?
  @State private var deletingItem: StoreMedia?
  @State private var spot = CGRect.zero
  @State private var deleting = false
  @State private var renaming = false
  @State private var sent = 0
  @State private var name = ""
  @FocusState private var typing: Bool

  private var store: IterateStore { session.iterate }
  private var trail: TrailSummary? { store.trail(id) }

  var body: some View {
    let steps = model?.steps ?? []
    GeometryReader { whole in
      ZStack(alignment: .topLeading) {
        list(steps, insets: whole.safeAreaInsets)
        ForEach(places, id: \.id) { place in
          Color.clear
            .frame(width: place.frame.width, height: place.frame.height)
            .opensViewer(place.id, in: space)
            .offset(x: place.frame.minX, y: place.frame.minY)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
        asking
      }
      .ignoresSafeArea()
    }
    .overlay { placeholder(steps) }
    .overlay(alignment: .bottom) {
      if away {
        Button { jump += 1 } label: { Label("Newest", systemImage: "arrow.down") }
          .buttonStyle(.glass)
          .keyboardShortcut(.downArrow)
          .help("Newest")
          .padding(.bottom, 8)
          .transition(.opacity)
      }
    }
    .moves(with: away)
    .safeAreaBar(edge: .bottom) {
      PromptBar(typing: $typing, first: model?.latest.isEmpty ?? true, waits: store.writing(id)) { with, count in
        let after = model?.latest ?? ""
        sent += 1
        jump += 1
        Task { await store.send(to: id, after: after, on: with, count: count) }
      }
      .onFoot()
    }
    .navigationTitle(trail?.name ?? "New Session")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar {
      if let trail {
        ToolbarItemGroup(placement: .primaryAction) {
          TrailMenu(trail: trail, rename: { name = trail.name; renaming = true }, delete: { deleting = true }, spread: sizeClass != .compact,
            fresh: { go(Trail.fresh()) })
        }
      }
    }
    .toolbarTitleMenu {
      if let trail, trail.first != nil { Button(.rename, "Rename…") { name = trail.name; renaming = true } }
    }
    .menuBar { rows }
    .task {
      if model == nil { model = TrailModel(id: id, session: session) }
      await model?.load()
    }
    .onStudioEvent { model?.receive($0) }
    .onChange(of: store.changes) { model?.arrange() }
    .sensoryFeedback(.thrown, trigger: sent)
    .onAppear { store.opened(id) }
    .alert("Rename Session", isPresented: $renaming) {
      TextField("Title", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Rename") { if let trail { Task { await store.rename(trail, to: name) } } }
    }
    .confirmationDialog("Delete Session", isPresented: $deleting, titleVisibility: .visible) {
      Button("Delete", role: .destructive) {
        if let open { open.wrappedValue = Trail.fresh() } else { dismiss() }
        Task { await store.delete([id]) }
      }
    } message: {
      Text("Delete every picture in this session? This can't be undone.")
    }
  }

  private var rows: [MenuGroup] {
    var groups = [MenuGroup(rows: [.button("New Session", "plus") { go(Trail.fresh()) }])]
    guard let trail, trail.first != nil else { return groups }
    groups.append(
      MenuGroup(rows: [
        .button(trail.pinned ? "Unpin" : "Pin", trail.pinned ? "pin.slash" : "pin") { Task { await store.pin(trail) } },
        .button(.rename) { name = trail.name; renaming = true },
        .button(.showInGallery) {
          router.open(.gallery(GalleryQuery(view: .source(origin: "composer", ref: Trail.prefix + trail.id, name: trail.name))))
        },
      ]))
    if !store.writing(id) { groups.append(MenuGroup(rows: [.button(.delete) { deleting = true }])) }
    return groups
  }

  /// Asks before deleting, beside what goes.
  private var asking: some View {
    Color.clear
      .frame(width: spot.width, height: spot.height)
      .confirmationDialog("Delete Step", isPresented: $deletingStep.presence(), titleVisibility: .visible, presenting: deletingStep) { step in
        Button("Delete", role: .destructive) { Task { await store.delete(step) } }
      } message: { step in
        Text("\(step.items.isEmpty ? "" : "Delete this step's \(count(step.items.count, "item").lowercased())? ")This can't be undone.")
      }
      .confirmationDialog("Delete Item", isPresented: $deletingItem.presence(), titleVisibility: .visible, presenting: deletingItem) { item in
        Button("Delete", role: .destructive) { Task { await session.delete([item.id]) } }
      } message: { _ in
        Text("This can't be undone.")
      }
      .offset(x: spot.minX, y: spot.minY)
      .allowsHitTesting(false)
  }

  @ViewBuilder private func placeholder(_ steps: [Step]) -> some View {
    if steps.isEmpty {
      if let message = model?.failure {
        LoadFailure(message: message) { await model?.load() }
      } else if model?.loaded == true {
        ContentUnavailableView("No Steps", systemImage: "arrow.trianglehead.2.clockwise", description: Text("Describe an image, then change it step by step."))
      } else {
        ProgressView()
      }
    }
  }

  private func list(_ steps: [Step], insets: EdgeInsets) -> some View {
    StepList(
      steps: steps, session: session, insets: insets, compact: sizeClass == .compact, type: type, varies: !store.writer.isEmpty,
      animates: !session.catalogue.offered(.video).isEmpty,
      badges: session.catalogue.preferences?.tileBadges != .never,
      sources: Dictionary(steps.compactMap { $0.source.flatMap(store.trail).map { ($0.id, $0.name) } }) { first, _ in first },
      jump: jump, away: $away, place: { places = $0 },
      does: StepDoes(
        open: open, next: next, animate: { router.sheet = .change([$0.id], .animate) }, from: go, delete: { (deletingStep, spot) = ($0, $1) },
        deleteItem: { (deletingItem, spot) = ($0, $1) }, older: { model?.reachedStart() }))
  }

  private func next(_ next: StepNext, _ picture: StoreMedia?, _ prompt: String) {
    switch next {
    case .vary: store.vary(prompt)
    case .edit: store.edit(prompt)
    case .branch: return picture.map(branch) ?? ()
    }
    typing = true
  }

  private func open(_ item: StoreMedia) { router.open(.item(ItemRoute(id: item.id, ids: model?.ids ?? []))) }

  private func branch(_ item: StoreMedia) { go(Trail.fresh(from: item.id)) }

  private func go(_ id: String) { if let open { open.wrappedValue = id } else { router.open(.trail(id)) } }
}
