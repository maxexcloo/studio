import StudioKit
import SwiftUI

/// The deck's actions in one glass bar: what Dream is doing, Undo, the verdicts, and what to make of the result.
struct DeckBar: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let motion: StackMotion
  let entry: DeckEntry?
  let original: StoreMedia?
  /// Verdicts wait while a new version of the card is made.
  let held: Bool
  let status: () -> Void
  let undo: () -> Void
  let judge: (Verdict, DislikeReason?) -> Void
  let rate: (GalleryQuery.Rating) -> Void
  let create: (ChangeMode) -> Void

  private var item: StoreMedia? { original ?? entry?.media }
  private var idle: Bool { entry == nil || (held && original == nil) }

  var body: some View {
    // As the hand moves: Dislike to the left, Like in the middle, Accept to the right.
    ActionBar(spread: true) {
      StatusButton(dream: session.dream, open: status)
      Button(.undo, perform: undo)
        .disabled(!session.dream.deck.canUndo)
        .help("Undo (Z)")
      dislike
      Button("Like", systemImage: likes ? "hand.thumbsup.fill" : "hand.thumbsup") {
        original == nil ? judge(.like, nil) : rate(.star)
      }
      .buttonStyle(BarButton(light: .like, motion: motion, color: .green, on: likes))
      .disabled(idle)
      .accessibilityAddTraits(likes ? .isSelected : [])
      .help("Like (F)")
      Button("Accept", systemImage: "checkmark") { judge(.accept, nil) }
        .buttonStyle(BarButton(light: .accept, motion: motion, color: .orange))
        .disabled(idle || original != nil)
        .help("Accept (A)")
      make
    }
    .padding(.horizontal, 16)
    #if os(iOS)
      // With Create beside a narrow deck, Activity floats over the corner.
      .padding(.trailing, router.creating ? 72 : 0)
    #endif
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
        if let item = item ?? entry?.card.media.first { Button(.report, "Report…") { router.sheet = .report(item.id) } }
      }
    } label: {
      Label("Dislike", systemImage: original?.disliked == true ? "hand.thumbsdown.fill" : "hand.thumbsdown")
    } primaryAction: {
      original == nil ? judge(.dislike, nil) : rate(.hide)
    }
    .menuOrder(.fixed)
    .menuIndicator(.hidden)
    .buttonStyle(BarButton(light: .dislike, motion: motion, color: .red, on: original?.disliked == true))
    .disabled(idle)
    .accessibilityHint("Hold to say why")
    .help("Dislike (D)")
  }

  /// What can be made of the result, and asked of Dream about it.
  private var make: some View {
    Menu("Make", systemImage: "wand.and.sparkles") {
      if let entry, entry.card.character != nil {
        Section { EditFirstButton(card: entry.card) }
        Section {
          reasons
          if let face = entry.card.media.first { Button(.report, "Report…") { router.sheet = .report(face.id) } }
        }
      } else if let item {
        Section {
          Button(.edit) { create(.edit) }
          Button(.animate, StudioAction.animate.title(for: item)) { create(.animate) }
          Button(.recreate) { create(.recreate) }
          if session.canUpscale(item) { ItemActionButton(action: .upscale, item: item) }
        }
        if let entry, original == nil {
          Section {
            SteerButton(card: entry.card, item: item, title: "Steer Toward This")
            if item.kind == "image", entry.card.format == "single" { VariationsButton(card: entry.card, item: item) }
          }
        }
        Section {
          if original == nil { reasons }
          Button(.report, "Report…") { router.sheet = .report(item.id) }
        }
      }
    }
    .menuOrder(.fixed)
    .menuIndicator(.hidden)
    .disabled(item == nil && entry?.card.character == nil)
    .help("Make Something of It")
  }

  private var reasons: some View {
    Menu("Dislike Because", systemImage: StudioAction.dislike.symbol) {
      ForEach(DislikeReason.allCases, id: \.self) { reason in Button(reason.title) { judge(.dislike, reason) } }
    }
    .disabled(held)
  }
}

/// The verdicts of a deck that goes through what is unjudged, where Accept only skips: Gallery's and Browse's Review.
struct SkimBar: View {
  let motion: StackMotion
  let idle: Bool
  let canUndo: Bool
  let undo: () -> Void
  let judge: (Verdict) -> Void

  var body: some View {
    ActionBar(spread: true) {
      Button(.undo, perform: undo).disabled(!canUndo).help("Undo (Z)")
      ForEach([(Verdict.dislike, "D"), (.like, "F"), (.accept, "A")], id: \.0) { verdict, key in
        Button(verdict.title(skips: true), systemImage: verdict.symbol(skips: true)) { judge(verdict) }
          .buttonStyle(BarButton(light: verdict, motion: motion, color: verdict.color))
          .disabled(idle)
          .help("\(verdict.title(skips: true)) (\(key))")
      }
    }
    .padding(.horizontal, 16)
  }
}

/// What Dream is doing, with how much waits for an answer on its corner.
struct StatusButton: View {
  let dream: Dream
  let open: () -> Void

  var body: some View {
    let state = dream.state.value
    let paused = state?.paused == true, waiting = dream.waitingAnswers
    Button(
      paused ? "Paused" : "Status",
      systemImage: paused ? "pause.circle" : state?.error.isEmpty == false ? "exclamationmark.triangle" : "gauge.with.dots.needle.50percent", action: open
    )
    .overlay(alignment: .topTrailing) {
      if waiting > 0 {
        Text(min(waiting, 99), format: .number)
          .font(.caption2.bold()).monospacedDigit().foregroundStyle(.white)
          .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
          .background(.red, in: .capsule)
          .padding(4)
          .allowsHitTesting(false)
          .dynamicTypeSize(...DynamicTypeSize.xxLarge)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isButton)
    .accessibilityAction { open() }
    .accessibilityLabel("Status, \(state?.summary ?? "")\(waiting > 0 ? ", \(waiting) Waiting" : "")")
  }
}

extension Dream {
  /// Morning's picks that are still to judge.
  var picks: Int { morning.value?.cards.count { !deck.isOff($0) && !$0.media.isEmpty } ?? 0 }

  /// What waits for an answer beside the cards.
  var waitingAnswers: Int { picks + suggestions + (avoiding == nil ? 0 : 1) }

  /// Something Taste suggests avoiding.
  var avoiding: TasteAsk? {
    guard tastes, let taste = taste.value else { return nil }
    return taste.asks.first { ask in ask.suggested == true && !taste.preferences.dislikes.refs.contains { $0.id == ask.phrase } }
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

/// Dream's kinds, order, filters and settings. Everything else it holds is under Status.
struct DeckToolbar: ToolbarContent {
  @Environment(Router.self) private var router
  let dream: Dream
  let wide: Bool
  /// With no card there is no bar beneath, so Status stands here, leading to settings too.
  let empty: Bool
  @Binding var over: DeckScreen.Over?

  var body: some ToolbarContent {
    ToolbarItem(placement: .navigation) {
      if empty {
        StatusButton(dream: dream) { over = .status }
      } else {
        Button("Dream Settings", systemImage: "gear") { router.open(.dreamSettings) }
      }
    }
    ToolbarItem(placement: kindPlacement) {
      KindPicker(kinds: [.image, .video], kind: kind).accessibilityIdentifier("dream-kind")
    }
    ToolbarItemGroup(placement: .primaryAction) {
      // One button, as an iPad's bar has room for no more beside its tabs.
      Button(.sortFilter) { over = .filters }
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
}

/// The deck's order and its filters: only what its ready cards differ by.
struct DeckFilters: View {
  @Environment(Session.self) private var session
  let deck: Deck

  private static let names = [
    "landscape": "Landscape", "portrait": "Portrait", "square": "Square", "pair": "Comparison", "set": "Series",
    "single": "Single", "characters": "Characters", "comparisons": "Comparisons", "ideas": "New Ideas", "likes": "From Your Likes",
    "projects": "Projects",
  ]
  private static let lengths = [("short", "Under 6 s"), ("medium", "6 to 11 s"), ("long", "11 to 19 s"), ("extended", "More Than 19 s")]

  var body: some View {
    @Bindable var deck = deck
    NavigationStack {
      Form {
        Picker("Sort", selection: sort) {
          Text("Mixed").tag(DeckView.Sort.mixed)
          Text("Newest First").tag(DeckView.Sort.newest)
          Text("Oldest First").tag(DeckView.Sort.oldest)
        }
        .pickerStyle(.inline)
        if deck.view.sort == .mixed {
          Button("Shuffle", systemImage: "shuffle") { deck.view.seed = DeckView.newSeed() }
        }
        if let facets = deck.facets {
          Section("Filters") {
            choose("Aspect Ratio", \.aspect, named(facets.aspects))
            choose("Family", \.family, facets.families.map { ($0, facets.familyNames[$0] ?? "") })
            choose("Format", \.format, named(facets.formats))
            choose("Length", \.length, Self.lengths.filter { facets.lengths.contains($0.0) || deck.view.length == $0.0 }, sorted: false)
            choose("LoRA", \.lora, facets.loras.map { ($0, session.catalogue.loras[$0]?.name ?? "") }, least: 1)
            choose("Made From", \.source, named(facets.sources))
            choose("Model", \.model, facets.models.map { ($0, session.dream.model($0, facets.modelNames[$0])) })
            choose("Project", \.project, facets.projects.map { (String($0), session.dream.project($0)?.name ?? "") }, least: 1)
          }
        } else {
          Section { ProgressView().frame(maxWidth: .infinity) }
        }
        if deck.view.filtered > 0 { Section { Button("Reset Filters") { deck.view.clear() } } }
      }
      .formStyle(.grouped)
      .drawerGround()
      .navigationTitle("Sort & Filter")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        CloseButton()
      }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 460)
    #endif
  }

  private var sort: Binding<DeckView.Sort> {
    Binding { deck.view.sort } set: { sort in
      var view = deck.view
      view.sort = sort
      if sort == .mixed { view.seed = DeckView.newSeed() }
      deck.view = view
    }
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
