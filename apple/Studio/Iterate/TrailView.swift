import StudioKit
import SwiftUI

/// An open session: its steps, newest at the bottom, over the field that makes the next.
struct TrailView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.accessibilityReduceMotion) private var still

  let id: String
  /// Which session shows beside the list.
  @Binding var open: String?

  @State private var model: TrailModel?
  @State private var width = 0.0
  @State private var position = ScrollPosition(edge: .bottom)
  /// Whether the reader has scrolled up from the newest step.
  @State private var away = false
  @State private var deletingStep: Step?
  @State private var deletingItem: StoreMedia?
  @State private var deleting = false
  @State private var renaming = false
  @State private var name = ""
  @FocusState private var typing: Bool

  private var store: IterateStore { session.iterate }
  private var trail: TrailSummary? { store.trail(id) }

  var body: some View {
    let steps = model?.steps ?? []
    ScrollView {
      LazyVStack(spacing: 20) {
        Color.clear.frame(height: 1).onScrollVisibilityChange { if $0 { model?.reachedStart() } }
        ForEach(steps) { step in
          StepView(
            step: step, width: width, ids: steps.flatMap { $0.items.map(\.id) },
            edit: { store.edit($0); typing = true }, vary: { store.vary($0); typing = true }, branch: branch,
            from: { go($0) }, delete: { deletingStep = step }, deleteItem: { deletingItem = $0 })
        }
      }
      .padding(.bottom, 16)
    }
    .scrollPosition($position)
    .defaultScrollAnchor(.bottom, for: .initialOffset)
    .defaultScrollAnchor(.top, for: .alignment)
    // Following the newest step, or as older ones load above, the end holds still; else the start does.
    .defaultScrollAnchor(.bottom, for: .sizeChanges)
    .scrollDismissesKeyboard(.interactively)
    .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height - $0.visibleRect.maxY > 80 + $0.contentInsets.bottom } action: { away = $1 }
    .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
    .accessibilityIdentifier("steps")
    .overlay { placeholder(steps) }
    .overlay(alignment: .bottom) {
      if away {
        Button { newest() } label: { Label("Newest", systemImage: "arrow.down") }
          .buttonStyle(.glass)
          .padding(.bottom, 8)
          .transition(.opacity)
      }
    }
    .animation(.snappy, value: away)
    .safeAreaBar(edge: .bottom) {
      PromptBar(typing: $typing, first: latest(steps).isEmpty) { model, count in
        let after = latest(steps)
        newest()
        Task { await store.send(to: id, after: after, on: model, count: count) }
      }
    }
    .navigationTitle(trail?.name ?? "New Session")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .toolbarVisibility(.hidden, for: .tabBar)
    #endif
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        if let trail {
          Menu("Iterate Actions", systemImage: "ellipsis") {
            TrailMenu(trail: trail, rename: { name = trail.name; renaming = true }, delete: { deleting = true })
          }
        }
      }
      if sizeClass == .compact, !steps.isEmpty {
        ToolbarItem(placement: .primaryAction) { Button("New Session", systemImage: "plus") { go(Trail.fresh()) } }
      }
    }
    .task {
      if model == nil { model = TrailModel(id: id, session: session) }
      await model?.load()
    }
    .onStudioEvent { model?.receive($0) }
    .onDisappear { store.settle() }
    .onChange(of: store.pending.first?.key) { newest() }
    .alert("Rename Session", isPresented: $renaming) {
      TextField("Title", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Rename") { if let trail { Task { await store.rename(trail, to: name) } } }
    }
    .confirmationDialog("Delete Iterate", isPresented: $deleting, titleVisibility: .visible) {
      Button("Delete", role: .destructive) {
        if sizeClass == .compact { dismiss() } else { open = Trail.fresh() }
        Task { await store.delete([id]) }
      }
    } message: {
      Text("Delete every picture in this iterate? This can't be undone.")
    }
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

  /// The prompt a change rewrites: the newest step's, or that of the one before steps that were
  /// varied, so varying again starts from the same prompt rather than from one of its variations.
  private func latest(_ steps: [Step]) -> String {
    let written = steps.filter { !$0.writing }
    return (written.last { !$0.varied } ?? written.last)?.prompt ?? ""
  }

  private func newest() {
    if still { position.scrollTo(edge: .bottom) } else { withAnimation(.snappy) { position.scrollTo(edge: .bottom) } }
  }

  private func branch(_ item: StoreMedia) { go(Trail.fresh(from: item.id)) }

  private func go(_ id: String) { if sizeClass == .compact { router.open(.trail(id)) } else { open = id } }
}
