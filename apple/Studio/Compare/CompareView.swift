import StudioKit
import SwiftUI

/// A comparison of variants, all in a grid or two split by a divider.
struct CompareView: View {
  enum Layout: String, CaseIterable, Identifiable {
    case grid, split
    var id: Self { self }
    var title: String { self == .grid ? "Grid" : "Split" }
    var symbol: String { self == .grid ? "square.grid.2x2" : "square.split.2x1" }
  }

  /// What picking a winner offers to do with it.
  private enum Next: Equatable {
    case strength(LoraStrength)
    case iterate(Int)
    case recreate(StoreMedia)
  }

  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.dynamicTypeSize) private var type
  /// Whether it has the keyboard, for picking and moving the divider by key.
  @FocusState private var keyed: Bool
  @ScaledMetric(relativeTo: .caption) private var label = 34.0
  @AppStorage("compare.layout") private var layout = Layout.grid
  @AppStorage("compare.muted") private var muted = false

  @State private var model: ComparisonModel
  @State private var control = SplitControl()
  @State private var tapped: String?
  @State private var against: String?
  @State private var details = false
  @State private var deleting: StoreMedia?
  @State private var next: Next?
  @State private var saving: LoraStrength?
  @State private var naming = false
  @State private var name = ""

  init(id: Int, session: Session) { _model = State(initialValue: ComparisonModel(id: id, session: session)) }

  // The one last tapped, else the winner's, else the first.
  private var chosen: Side? {
    model.sides.first { $0.id == tapped } ?? model.sides.first { $0.media != nil && $0.media?.id == model.comparison?.winnerId }
      ?? model.sides.first
  }
  private func split(_ side: Side) -> SplitSide { SplitSide(id: side.id, label: side.label, media: side.media) }
  private var done: [Side] { model.sides.filter { $0.media != nil } }
  private var split: Bool { layout == .split && done.count > 1 }
  /// The split's left side is the selected one, so the actions are for it.
  private var left: Side? { done.first { $0.id == chosen?.id } ?? done.first }
  private var right: Side? { done.first { $0.id == against && $0.id != left?.id } ?? done.first { $0.id != left?.id } }
  private var selected: Side? { split ? left : chosen }

  var body: some View {
    content
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .navigationTitle(model.title)
      .navigationSubtitle(model.summary)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(.hidden, for: .tabBar)
      #endif
      .toolbar { toolbar }
      .menuBar { rows }
      .overlay(alignment: .bottom) { offer }
      .safeAreaInset(edge: .top, spacing: 0) {
        if sizeClass == .compact, model.comparison != nil, !model.archived { RunAgainRow(model: model) }
      }
      .safeAreaBar(edge: .bottom) {
        // Its room is kept while the selected side is still being made, so the sides never shift.
        bar.frame(maxWidth: .infinity, minHeight: 60)
      }
      .animation(.snappy, value: next)
      .inspector(isPresented: $details) {
        if let item = selected?.media { DetailsView(item: item).presentationDetents([.medium, .large]) }
      }
      .confirmationDialog("Delete Item", isPresented: $deleting.presence(), titleVisibility: .visible, presenting: deleting) { item in
        Button("Delete", role: .destructive) { Task { await session.delete([item.id]) } }
      } message: { _ in
        Text("This can't be undone.")
      }
      .confirmationDialog("Save Default Strength", isPresented: $saving.presence(), titleVisibility: .visible, presenting: saving) { won in
        Button("Save") { Task { await save(won) } }
      } message: { won in
        Text("\(loraName(won)) starts at \(plain(won.strength)) for everyone wherever it is added.")
      }
      .alert("Rename Comparison", isPresented: $naming) {
        TextField("Title", text: $name)
        Button("Cancel", role: .cancel) {}
        Button("Rename") { Task { await model.rename(to: name) } }
      }
      .sensoryFeedback(.success, trigger: model.comparison?.winnerId) { $1 != nil }
      .task { await model.load() }
      .onStudioEvent { model.receive($0) }
      .onChange(of: session.catalogue.loaded) { model.rename() }
      .onChange(of: session.catalogue.loras.count) { model.rename() }
      .focusable()
      .focused($keyed)
      .focusEffectDisabled()
      .onAppear { keyed = true }
      .onChange(of: layout) { keyed = true }
      .onKeyPress(phases: .down, action: pressed)
      .arrows(arrows)
  }

  @ViewBuilder private var content: some View {
    switch model.state {
    case .loading where model.comparison == nil: ProgressView()
    case .failed(let message): LoadFailure(message: message) { await model.load() }
    case .gone:
      ContentUnavailableView("Comparison Not Found", systemImage: "rectangle.split.2x1")
    default:
      if layout == .split {
        if let left, let right {
          SplitView(
            sides: done.map(split), left: split(left), right: split(right), control: control, muted: muted) { side, onLeft in
            if onLeft { tapped = side.id } else { against = side.id }
          }
        } else {
          ContentUnavailableView("Split Needs Two Finished Sides", systemImage: Layout.split.symbol)
        }
      } else {
        // Found once, as each cell looking through every side again is slow to scroll.
        let picked = model.sides.count > 1 ? selected?.id : nil
        let winner = model.comparison?.winnerId
        GeometryReader { space in
          if let matrix = model.matrix {
            MatrixGrid(
              matrix: matrix, size: space.size, resume: model.archived ? nil : { await model.resume($0) },
              name: { session.catalogue.model($0)?.name ?? "Model" }
            ) { side, width in cell(side, width: width, named: false, selected: side.id == picked, winner: winner) }
          } else {
            grid(space.size, picked: picked, winner: winner)
          }
        }
      }
    }
  }

  private func grid(_ size: CGSize, picked: String?, winner: Int?) -> some View {
    let gap = 12.0
    let box = CGSize(width: size.width - 24, height: size.height - 16)
    let fit = fitted(model.sides.count, in: box, ratio: model.ratio, gap: gap, label: label + 4, least: type.isAccessibilitySize ? 300 : 150)
    return ScrollView {
      LazyVGrid(columns: Array(repeating: GridItem(.fixed(fit.width), spacing: gap), count: fit.columns), spacing: gap) {
        ForEach(model.sides) { cell($0, width: fit.width, selected: $0.id == picked, winner: winner) }
      }
      .frame(minWidth: size.width, minHeight: size.height)
    }
    .scrollBounceBehavior(.basedOnSize)
    .accessibilityIdentifier("comparison")
  }

  private func cell(_ side: Side, width: Double, named: Bool = true, selected: Bool, winner: Int?) -> some View {
    SideCell(
      side: side, model: model, width: width, label: named ? label : label / 2, named: named, selected: selected,
      winner: side.media != nil && side.media?.id == winner, muted: muted || !selected
    ) {
      if selected, let media = side.media { open(media) } else { tapped = side.id }
    }
    .contextMenu { if let media = side.media { itemMenu(media) } }
  }

  // MARK: Actions

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItem(placement: .primaryAction) {
      if sizeClass == .compact {
        let other = layout == .grid ? Layout.split : .grid
        Button(other.title, systemImage: other.symbol) { layout = other }
      } else {
        Picker("Layout", selection: $layout) { ForEach(Layout.allCases) { Text($0.title) } }
          .pickerStyle(.segmented)
          .fixedSize()
      }
    }
    if model.comparison != nil, !model.archived, sizeClass != .compact {
      ToolbarItemGroup(placement: .primaryAction) { RunAgain(model: model) }
    }
    if model.comparison != nil {
      if model.archived {
        ToolbarItem(placement: .primaryAction) { Button("Restore") { Task { await model.archive(false) } } }
      } else {
        let spread = sizeClass != .compact
        let save: (() -> Void)? = winning(model.comparison?.winnerId).map { won in { saving = won } }
        ToolbarItemGroup(placement: .primaryAction) {
          if spread { ComparisonOrganising(model: model, rename: rename) { dismiss() } }
          // Beside the wide toolbar it holds nothing until there is a result.
          if !spread || save != nil || done.first?.media != nil || model.comparison?.parentId != nil {
            Menu("Comparison", systemImage: "ellipsis") {
              ComparisonMenu(model: model, first: done.first?.media, spread: spread, save: save, rename: rename, close: { dismiss() })
            }
          }
        }
      }
    }
  }

  private func rename() {
    name = model.comparison?.title == "Comparison" ? "" : model.comparison?.title ?? ""
    naming = true
  }

  private var rows: [MenuGroup] {
    guard model.comparison != nil else { return [] }
    if model.archived { return [MenuGroup(rows: [.button("Restore", "arrow.uturn.backward") { Task { await model.archive(false) } }])] }
    var organising: [MenuRow] = [.button("Rename…", "pencil") { rename() }]
    if let results = model.gallery {
      organising.append(.button("Show in Gallery", "photo.on.rectangle.angled") { router.open(.gallery(results)) })
    }
    return [
      MenuGroup(rows: [
        .button("Compare Again", "arrow.clockwise") { Task { await model.again(in: session, router) } },
        .button("Compare with Changes…", "slider.horizontal.3") { Task { await model.change(in: session, router) } },
      ]),
      MenuGroup(rows: organising),
      MenuGroup(rows: [.button("Archive", "archivebox") { Task { if await model.archive(true) { dismiss() } } }]),
    ]
  }

  /// The selected side's own actions, with the pick given the emphasis.
  @ViewBuilder private var bar: some View {
    if let item = selected?.media {
      let winner = item.id == model.comparison?.winnerId
        HStack(spacing: 8) {
          if model.canPick {
            Button { pick(item) } label: {
              VStack(spacing: 3) {
                Image(systemName: winner ? "trophy.fill" : "trophy").font(.system(size: 19)).frame(height: 22)
                Text(winner ? "Clear Winner" : "Pick Winner").font(.caption2).lineLimit(1)
              }
              .padding(.horizontal, 12)
              .frame(minHeight: 52)
              .contentShape(.capsule)
              .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.white)
            .glassEffect(.regular.tint(Color(.accentFill)).interactive(), in: .capsule)
          }
          ItemBar(item: item, actions: [.like, .dislike, .edit, .animate, .recreate, .upscale, .share, .collect]) {
            if item.kind == "video" {
              Button(muted ? "Unmute" : "Mute", systemImage: muted ? "speaker.slash" : "speaker.wave.2") { muted.toggle() }
            }
            Button("Details", systemImage: "info.circle") { details.toggle() }
            Button("Open", systemImage: "arrow.up.left.and.arrow.down.right") { open(item) }
          }
        }
        .frame(maxWidth: 900)
        .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 12)
      .padding(.bottom, 4)
    }
  }

  private func itemMenu(_ item: StoreMedia) -> some View {
    ItemMenu(item: item, delete: { deleting = item }) {
      Button("Details", systemImage: "info.circle") {
        tapped = model.sides.first { $0.media?.id == item.id }?.id
        details = true
      }
      Button("Open", systemImage: "arrow.up.right") { open(item) }
    } making: {
    }
  }

  private func open(_ item: StoreMedia) {
    router.open(.item(ItemRoute(id: item.id, ids: model.results.map(\.id))))
  }

  /// Picking the winner again clears it. A new one offers to keep its LoRA's strength, else to carry on from it.
  private func pick(_ item: StoreMedia) {
    let clearing = item.id == model.comparison?.winnerId
    next = nil
    Task {
      guard await model.pick(clearing ? nil : item), !clearing else { return }
      next = winning(item.id).map(Next.strength) ?? (item.kind == "image" ? .iterate(item.id) : .recreate(item))
      AccessibilityNotification.Announcement("Winner Picked").post()
    }
  }

  /// The strength a side won at, for an administrator to save.
  private func winning(_ media: Int?) -> LoraStrength? {
    guard session.administrator, let won = model.comparison?.strength(of: media), session.catalogue.loras[won.name] != nil else { return nil }
    return won
  }

  private func loraName(_ won: LoraStrength) -> String { session.catalogue.loras[won.name]?.name ?? "The LoRA" }

  @ViewBuilder private var offer: some View {
    if let next {
      Button {
        self.next = nil
        switch next {
        case .strength(let won): saving = won
        case .iterate(let id): router.open(.trail(Trail.fresh(from: id)))
        case .recreate(let item):
          router.sheet = .composer(.recreate(item.id))
        }
      } label: {
        switch next {
        case .strength: Label("Save Default Strength…", systemImage: "square.and.arrow.down")
        case .iterate: Label("Continue in Iterate", systemImage: "arrow.trianglehead.2.clockwise")
        case .recreate: Label("Recreate in Composer…", systemImage: "arrow.clockwise")
        }
      }
      .buttonStyle(.glass)
      .padding(.bottom, 8)
      .transition(.opacity)
      .task(id: next) {
        guard (try? await Task.sleep(for: .seconds(8))) != nil else { return }
        self.next = nil
      }
    }
  }

  /// Saves a winning side's strength as its LoRA's default.
  private func save(_ won: LoraStrength) async {
    await session.perform {
      let record = try await session.send(API.getLibraryItems(kind: "loras", id: won.name))
      var changed = try JSONDecoder().decode(LibraryRecordFormInput.self, from: JSONEncoder().encode(record))
      changed.data = .object(record.data.fields.merging(["strength": .number(won.strength)]) { $1 })
      _ = try await session.send(API.putLibraryItems(kind: "loras", id: won.name, body: changed))
    }
  }

  // MARK: Keys

  private var arrows: [KeyboardShortcut: () -> Void] {
    [
      KeyboardShortcut(.leftArrow, modifiers: []): { if split { control.move(to: control.divider - 0.02) } },
      KeyboardShortcut(.rightArrow, modifiers: []): { if split { control.move(to: control.divider + 0.02) } },
      KeyboardShortcut(.escape, modifiers: []): { dismiss() },
    ]
  }

  private func pressed(_ key: KeyPress) -> KeyPress.Result {
    guard key.modifiers.subtracting([.shift, .numericPad]).isEmpty else { return .ignored }
    let step = key.modifiers.contains(.shift) ? 0.1 : 0.02
    switch key.characters {
    case "1"..."9":
      guard let number = Int(key.characters), model.canPick, model.sides.indices.contains(number - 1),
        let item = model.sides[number - 1].media
      else { return .ignored }
      pick(item)
    case "0":
      if split { control.fit() } else if model.canPick, let winner = model.results.first(where: { $0.id == model.comparison?.winnerId }) { pick(winner) }
    case "+", "=": control.zoom(by: 1.5)
    case "-": control.zoom(by: 1 / 1.5)
    default:
      switch key.key {
      case .leftArrow where split: control.move(to: control.divider - step)
      case .rightArrow where split: control.move(to: control.divider + step)
      case .home where split: control.move(to: 0)
      case .end where split: control.move(to: 1)
      case .escape: dismiss()
      default: return .ignored
      }
    }
    return .handled
  }
}
