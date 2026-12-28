import StudioKit
import SwiftUI

/// The deck's actions: making something from the result, then Undo and its verdicts.
struct DeckBar: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let motion: StackMotion
  let entry: DeckEntry?
  let original: StoreMedia?
  /// Verdicts wait while a new version of the card is made.
  let held: Bool
  let undo: () -> Void
  let judge: (Verdict, DislikeReason?) -> Void
  let rate: (GalleryQuery.Rating) -> Void
  let create: (ComposerStart) -> Void

  private var item: StoreMedia? { original ?? entry?.media }
  private var idle: Bool { entry == nil || (held && original == nil) }

  var body: some View {
    VStack(spacing: 4) {
      DeckTools(entry: entry, item: item, original: original != nil, held: held, judge: judge, create: create)
      // As the hand moves: Dislike to the left, Like in the middle, Accept to the right.
      BarRow {
        Button("Undo", systemImage: "arrow.uturn.backward", action: undo)
          .buttonStyle(BarButton())
          .disabled(!session.dream.deck.canUndo)
          .help("Undo (Z)")
        dislike
        Button("Like", systemImage: likes ? "hand.thumbsup.fill" : "hand.thumbsup") {
          original == nil ? judge(.like, nil) : rate(.star)
        }
        .buttonStyle(BarButton(light: .like, motion: motion, color: .green, on: likes))
        .disabled(idle)
        .help("Like (F)")
        Button("Accept", systemImage: "checkmark") { judge(.accept, nil) }
          .buttonStyle(BarButton(light: .accept, motion: motion, color: .orange))
          .disabled(idle || original != nil)
          .help("Accept (A)")
      }
      #if os(iOS)
        // With Create beside a narrow deck, Activity floats over the corner.
        .padding(.trailing, router.creating ? 72 : 0)
      #endif
    }
    .accessibilityElement(children: .contain)
  }

  private var likes: Bool {
    if let original { return original.liked }
    return entry.map { session.dream.deck.liked.contains($0.id) } ?? false
  }

  /// Dislikes at a press; held, it says why.
  private var dislike: some View {
    Menu {
      if original == nil {
        Section {
          ForEach(DislikeReason.allCases, id: \.self) { reason in Button(reason.title) { judge(.dislike, reason) } }
        }
      }
      Section {
        Button("Report…", systemImage: "flag") { if let item { router.sheet = .report(item.id) } }
      }
    } label: {
      Label("Dislike", systemImage: original?.disliked == true ? "hand.thumbsdown.fill" : "hand.thumbsdown")
    } primaryAction: {
      original == nil ? judge(.dislike, nil) : rate(.hide)
    }
    .menuOrder(.fixed)
    .buttonStyle(BarButton(light: .dislike, motion: motion, color: .red, on: original?.disliked == true))
    .disabled(idle)
    .accessibilityHint("Hold to say why")
    .help("Dislike (D)")
  }
}

/// What can be made of the result, and asked of Dream about it, in one row that scrolls where it must.
private struct DeckTools: View {
  @Environment(Session.self) private var session
  let entry: DeckEntry?
  let item: StoreMedia?
  @Environment(Router.self) private var router
  let original: Bool
  let held: Bool
  let judge: (Verdict, DislikeReason?) -> Void
  let create: (ComposerStart) -> Void

  var body: some View {
    SlidingRow { row }
    .opacity(item == nil ? 0 : 1)
    .disabled(item == nil)
    .accessibilityHidden(item == nil)
  }

  private var row: some View {
    HStack(spacing: 8) {
      Button(item?.kind == "video" ? "Extend" : "Animate", systemImage: "film") { if let item { create(.animate(item.id)) } }
      Button("Edit", systemImage: "paintbrush") { if let item { create(.edit(item.id)) } }
      Button("Recreate", systemImage: "arrow.clockwise") { if let item { create(.recreate(item.id)) } }
      if let entry, let item, !original {
        SteerButton(card: entry.card, item: item, title: "Steer Toward This")
        if item.kind == "image", entry.card.format == "single" { VariationsButton(card: entry.card, item: item) }
      }
      if let item, session.canUpscale(item) {
        ItemActionButton(action: .upscale, item: item)
          .menuStyle(.button)
      }
      if !original {
        Menu("Dislike Because", systemImage: "hand.thumbsdown") {
          ForEach(DislikeReason.allCases, id: \.self) { reason in Button(reason.title) { judge(.dislike, reason) } }
        }
        .menuStyle(.button)
        .disabled(held)
      }
      Button("Report…", systemImage: "flag") { if let item { router.sheet = .report(item.id) } }
    }
    .buttonStyle(PillButton())
    .fixedSize()
    .padding(.horizontal, 16)
  }
}

/// A row in the middle where it fits, and from its start, scrolling, where it doesn't.
private struct SlidingRow<Row: View>: View {
  @ViewBuilder let row: Row
  @State private var width = 0.0

  var body: some View {
    ScrollView(.horizontal) { row.frame(minWidth: width) }
      .scrollIndicators(.hidden)
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .fixedSize(horizontal: false, vertical: true)
      // Past this, large words would leave the card no room.
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
  }
}

/// A small capsule with room around it to tap.
struct PillButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  var on = false
  #if os(iOS)
    private let height = 36.0
    private let target = 44.0
  #else
    private let height = 28.0
    private let target = 32.0
  #endif

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline)
      .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
      .padding(.horizontal, 12)
      .frame(minHeight: height)
      .background(on ? AnyShapeStyle(.tint.opacity(0.15)) : AnyShapeStyle(.quaternary), in: .capsule)
      .opacity(!enabled ? 0.35 : configuration.isPressed ? 0.6 : 1)
      .frame(minHeight: target)
      .contentShape(.rect)
  }
}

/// The verdicts, as wide as each other, across a phone and clear of Create in an iPad's corner.
struct BarRow<Buttons: View>: View {
  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var widest: Double { sizeClass == .compact ? 376 : 296 }
  #else
    private let widest = 296.0
  #endif
  @ViewBuilder let buttons: Buttons

  var body: some View {
    GlassEffectContainer(spacing: 8) { HStack(spacing: 8) { buttons } }
      .frame(maxWidth: widest)
      .padding(.horizontal, 16)
  }
}

/// A glass button, its name under its symbol, which lights as a card is pulled toward its verdict.
struct BarButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  var light: Verdict?
  var motion: StackMotion?
  var color = Color.primary
  var on = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .labelStyle(Stacked())
      .foregroundStyle(on ? AnyShapeStyle(color) : AnyShapeStyle(.primary))
      .opacity(enabled ? 1 : 0.35)
      .frame(maxWidth: .infinity).frame(height: 56)
      .background { if let light, let motion { PullLight(motion: motion, verdict: light, color: color) } }
      .contentShape(.capsule)
      .glassEffect(.regular.interactive(enabled), in: .capsule)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }

  private struct Stacked: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
      VStack(spacing: 4) {
        configuration.icon.font(.title3.weight(.medium)).frame(height: 24)
        configuration.title.font(.caption2.weight(.medium)).lineLimit(1).minimumScaleFactor(0.8)
      }
    }
  }
}

private struct PullLight: View {
  let motion: StackMotion
  let verdict: Verdict
  let color: Color

  var body: some View {
    Capsule().fill(color).opacity(motion.pull.map { $0.verdict == verdict ? $0.share * 0.7 : 0 } ?? 0)
  }
}

/// Dream's kinds, order, filters and settings. Everything else it holds is in the strip beneath.
struct DeckToolbar: ToolbarContent {
  @Environment(Router.self) private var router
  let dream: Dream
  let wide: Bool
  @Binding var over: DeckScreen.Over?

  var body: some ToolbarContent {
    ToolbarItem(placement: .navigation) {
      Button("Dream Settings", systemImage: "gear") { router.open(.dreamSettings) }
    }
    ToolbarItem(placement: kindPlacement) {
      KindPicker(kinds: [.image, .video], kind: kind).accessibilityIdentifier("dream-kind")
    }
    ToolbarItemGroup(placement: .primaryAction) {
      Menu("Sort", systemImage: "arrow.up.arrow.down") {
        Picker("Sort", selection: sort) {
          Text("Mixed").tag(DeckView.Sort.mixed)
          Text("Newest First").tag(DeckView.Sort.newest)
          Text("Oldest First").tag(DeckView.Sort.oldest)
        }
        .pickerStyle(.inline)
      }
      Button("Filters", systemImage: "line.3.horizontal.decrease") { over = .filters }
        .badge(dream.deck.view.filtered)
    }
  }

  /// An iPad's bar has the places in its middle.
  private var kindPlacement: ToolbarItemPlacement {
    #if os(iOS)
      wide ? .topBarLeading : .principal
    #else
      .principal
    #endif
  }

  private var kind: Binding<GalleryQuery.Kind> {
    Binding { GalleryQuery.Kind(rawValue: dream.deck.view.kind) ?? .image } set: { dream.deck.view.kind = $0.rawValue }
  }

  private var sort: Binding<DeckView.Sort> {
    Binding { dream.deck.view.sort } set: { sort in
      var view = dream.deck.view
      view.sort = sort
      if sort == .mixed { view.seed = DeckView.newSeed() }
      dream.deck.view = view
    }
  }
}

/// Where Dream leads, one tap away: what it is doing, this morning's picks, and what it works from.
struct DeckStrip: View {
  @Environment(Router.self) private var router
  let dream: Dream
  @Binding var over: DeckScreen.Over?

  var body: some View { SlidingRow { row } }

  private var row: some View {
    let picks = dream.morning.value?.cards.count { !dream.deck.isOff($0) } ?? 0
    return HStack(spacing: 8) {
      Button { over = .status } label: {
        Label(dream.state.value?.brief ?? "Status", systemImage: dream.state.value?.paused == true ? "pause.circle" : "gauge.with.dots.needle.50percent")
      }
      .accessibilityLabel("Status, \(dream.state.value?.summary ?? "")")
      if picks > 0 { pill("Morning Picks", "sunrise", picks) { over = .morning } }
      pill("Suggestions", "lightbulb", dream.suggestions) { router.open(.dreamSuggestions(project: nil)) }
      pill("Projects", "folder") { router.open(.dreamProjects) }
      if dream.tastes { pill("Taste", "sparkles") { router.open(.taste) } }
      pill("Discards", "archivebox") { router.open(.dreamDiscards) }
      if dream.deck.view.sort == .mixed { pill("Shuffle", "shuffle") { dream.deck.view.seed = DeckView.newSeed() } }
    }
    .buttonStyle(PillButton())
    .fixedSize()
    .padding(.horizontal, 16)
  }

  private func pill(_ title: String, _ symbol: String, _ count: Int = 0, _ open: @escaping () -> Void) -> some View {
    Button(action: open) {
      HStack(spacing: 4) {
        Label(title, systemImage: symbol)
        if count > 0 { Text(count, format: .number).foregroundStyle(.secondary).fontWeight(.semibold).monospacedDigit() }
      }
    }
    .accessibilityLabel(count > 0 ? "\(title), \(count)" : title)
  }
}

/// Something Taste suggests avoiding, asked once over the deck.
struct AvoidBanner: View {
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.dynamicTypeSize) private var type
  let dream: Dream

  var body: some View {
    if dream.tastes, let ask = suggested {
      let row = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
      row {
        Text("Avoid “\(ask.phrase)” everywhere? You often dislike it.").font(.subheadline)
          .lineLimit(type.isAccessibilitySize ? nil : 3)
          .frame(maxWidth: .infinity, alignment: .leading)
        HStack(spacing: 8) {
          Button("Dismiss") { withAnimation(calm ? nil : .default) { dream.dismiss(ask) } }
          Button("Confirm") {
            withAnimation(calm ? nil : .default) { dream.save { $0.dislikes.refs.append(TasteRef(kind: "words", id: ask.phrase, never: true)) } }
          }
        }
        .buttonStyle(PillButton())
        .fixedSize()
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 8)
      .frame(maxWidth: 1100)
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
  }

  private var suggested: TasteAsk? {
    guard let taste = dream.taste.value else { return nil }
    return taste.asks.first { ask in ask.suggested == true && !taste.preferences.dislikes.refs.contains { $0.id == ask.phrase } }
  }
}

/// The deck's filters: only what its ready cards differ by.
struct DeckFilters: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let deck: Deck

  private static let names = [
    "landscape": "Landscape", "portrait": "Portrait", "square": "Square", "pair": "Comparison", "set": "Series",
    "single": "Single", "comparisons": "Comparisons", "ideas": "New Ideas", "likes": "From Your Likes",
    "projects": "Projects",
  ]
  private static let lengths = [("short", "Under 6 s"), ("medium", "6 to 11 s"), ("long", "11 to 19 s"), ("extended", "More Than 19 s")]

  var body: some View {
    @Bindable var deck = deck
    NavigationStack {
      Form {
        if let facets = deck.facets {
          choose("Aspect Ratio", \.aspect, named(facets.aspects))
          choose("Family", \.family, facets.families.map { ($0, facets.familyNames[$0] ?? "") })
          choose("Format", \.format, named(facets.formats))
          choose("Length", \.length, Self.lengths.filter { facets.lengths.contains($0.0) || deck.view.length == $0.0 }, sorted: false)
          choose("LoRA", \.lora, facets.loras.map { ($0, session.catalogue.loras[$0]?.name ?? "") }, least: 1)
          choose("Made From", \.source, named(facets.sources))
          choose("Model", \.model, facets.models.map { ($0, session.dream.model($0, facets.modelNames[$0])) })
          choose("Project", \.project, facets.projects.map { (String($0), session.dream.project($0)?.name ?? "") }, least: 1)
          if (facets.setAside ?? 0) > 0 || deck.view.setAside {
            Picker("Status", selection: $deck.view.setAside) {
              Text("Ready").tag(false)
              Text("Set Aside").tag(true)
            }
          }
        }
      }
      .formStyle(.grouped)
      .overlay { if deck.facets == nil { ProgressView() } }
      .navigationTitle("Filters")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Reset") { deck.view.clear() }.disabled(deck.view.filtered == 0) }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    .presentationDetents([.medium, .large])
    #if os(macOS)
      .frame(width: 420, height: 460)
    #endif
  }

  private func named(_ values: [String]) -> [(String, String)] { values.map { ($0, Self.names[$0] ?? $0) } }

  /// One filter, hidden while there is nothing to choose between.
  @ViewBuilder private func choose(
    _ title: String, _ path: WritableKeyPath<DeckView, String>, _ options: [(String, String)], least: Int = 2, sorted: Bool = true
  ) -> some View {
    let chosen = deck.view[keyPath: path]
    let known = options.filter { !$0.1.isEmpty }
    if known.count >= least || !chosen.isEmpty {
      Picker(title, selection: Binding { chosen } set: { deck.view[keyPath: path] = $0 }) {
        Text("Any").tag("")
        ForEach(sorted ? known.sorted { $0.1.localizedStandardCompare($1.1) == .orderedAscending } : known, id: \.0) {
          Text($0.1).tag($0.0)
        }
      }
    }
  }
}
