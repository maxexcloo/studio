import StudioKit
import SwiftUI

/// The deck's actions: making something from the result, then Undo and its verdicts.
struct DeckBar: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.horizontalSizeClass) private var sizeClass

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
    GlassEffectContainer(spacing: 14) {
      HStack(spacing: 14) {
        if let item, item.kind != "audio" {
          if sizeClass == .compact {
            Menu("Create", systemImage: "wand.and.sparkles") { making(item) }
              .buttonStyle(BarButton())
          } else {
            HStack(spacing: 4) { making(item) }
              .labelStyle(.titleAndIcon)
              .buttonStyle(.glass)
              .controlSize(.large)
          }
          Spacer(minLength: 0).frame(maxWidth: 28)
        }
        Button("Undo", systemImage: "arrow.uturn.backward", action: undo)
          .buttonStyle(BarButton())
          .disabled(!session.dream.deck.canUndo)
          .help("Undo (Z)")
        Button("Like", systemImage: likes ? "hand.thumbsup.fill" : "hand.thumbsup") {
          original == nil ? judge(.like, nil) : rate(.star)
        }
        .buttonStyle(BarButton(light: .like, motion: motion, color: .green, on: likes))
        .disabled(idle)
        .help("Like (F)")
        dislike
        Button("Accept", systemImage: "checkmark") { judge(.accept, nil) }
          .buttonStyle(BarButton(light: .accept, motion: motion, color: .orange))
          .disabled(idle || original != nil)
          .help("Accept (A)")
      }
    }
    .padding(.horizontal, 16)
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

  @ViewBuilder private func making(_ item: StoreMedia) -> some View {
    Button(item.kind == "video" ? "Extend…" : "Animate…", systemImage: "film") { create(.animate(item.id)) }
    Button("Edit…", systemImage: "paintbrush") { create(.edit(item.id)) }
    Button("Recreate…", systemImage: "arrow.clockwise") { create(.recreate(item.id)) }
  }
}

/// A round glass button, which lights as a card is pulled toward its verdict.
private struct BarButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  var light: Verdict?
  var motion: StackMotion?
  var color = Color.accentColor
  var on = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .labelStyle(.iconOnly)
      .font(.title2.weight(.medium))
      .foregroundStyle(on ? AnyShapeStyle(color) : AnyShapeStyle(.primary))
      .opacity(enabled ? 1 : 0.35)
      .frame(width: 56, height: 56)
      .background { if let light, let motion { PullLight(motion: motion, verdict: light, color: color) } }
      .contentShape(.circle)
      .glassEffect(.regular.interactive(enabled), in: .circle)
  }
}

private struct PullLight: View {
  let motion: StackMotion
  let verdict: Verdict
  let color: Color

  var body: some View {
    Circle().fill(color).opacity(motion.pull.map { $0.verdict == verdict ? $0.share * 0.7 : 0 } ?? 0)
  }
}

/// Dream's title menu, filters and everything else it holds.
struct DeckToolbar: ToolbarContent {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let dream: Dream
  @Binding var over: DeckScreen.Over?

  var body: some ToolbarContent {
    ToolbarItem(placement: .principal) { KindMenu(deck: dream.deck) }
    ToolbarItemGroup(placement: .primaryAction) {
      Button("Filters", systemImage: "line.3.horizontal.decrease") { over = .filters }
        .badge(dream.deck.view.filtered)
      Menu("More", systemImage: "ellipsis") { more }
        .badge(dream.suggestions)
    }
  }

  @ViewBuilder private var more: some View {
    if let state = dream.state.value {
      Section(state.pending > 0 ? "\(state.summary) · \(state.pending) on the Way" : state.summary) {
        Button("Status", systemImage: "gauge.with.dots.needle.50percent") { over = .status }
        if !state.locked.contains("paused") {
          Button(state.paused ? "Resume" : "Pause", systemImage: state.paused ? "play" : "pause") { dream.pause(!state.paused) }
        }
      }
    }
    Picker("Sort", systemImage: "arrow.up.arrow.down", selection: sort) {
      Text("Mixed").tag(DeckView.Sort.mixed)
      Text("Newest First").tag(DeckView.Sort.newest)
      Text("Oldest First").tag(DeckView.Sort.oldest)
    }
    .pickerStyle(.menu)
    if dream.deck.view.sort == .mixed {
      Button("Shuffle", systemImage: "shuffle") { dream.deck.view.seed = DeckView.newSeed() }
    }
    Section {
      Button("Discards", systemImage: "archivebox") { router.open(.dreamDiscards) }
      if let morning = dream.morning.value, morning.cards.contains(where: { !dream.deck.isOff($0) }) {
        Button("Morning Picks", systemImage: "sunrise") { over = .morning }
      }
      Button("Projects", systemImage: "folder") { router.open(.dreamProjects) }
      Button { router.open(.dreamSuggestions(project: nil)) } label: {
        Label("Suggestions", systemImage: "lightbulb")
        if dream.suggestions > 0 { Text(counted(dream.suggestions, "Suggestion")) }
      }
      if dream.tastes { Button("Taste", systemImage: "sparkles") { router.open(.taste) } }
    }
    Section { Button("Settings", systemImage: "gear") { router.open(.dreamSettings) } }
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

/// Images or Videos under the title, each with how many are ready.
private struct KindMenu: View {
  let deck: Deck

  var body: some View {
    Menu {
      ForEach([("image", "Images"), ("video", "Videos")], id: \.0) { kind, title in
        Toggle(isOn: Binding { deck.view.kind == kind } set: { _ in deck.view.kind = kind }) {
          Text(title)
          Text(deck.ready(kind), format: .number)
        }
      }
    } label: {
      HStack(spacing: 5) {
        Text(title).font(.headline)
        if let total = deck.total {
          Text(total, format: .number).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
            .contentTransition(.numericText(value: Double(total)))
        }
        Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
      }
      .foregroundStyle(.primary)
      .fixedSize()
    }
    .accessibilityIdentifier("dream-kind")
  }

  private var title: String {
    deck.view.kind.isEmpty ? "Images & Videos" : deck.view.kind == "video" ? "Videos" : "Images"
  }
}

/// One line over the deck: this morning's picks, or something Taste suggests avoiding.
struct DeckBanner: View {
  let dream: Dream
  let open: () -> Void
  @AppStorage("dream.morning.dismissed") private var dismissed = 0

  var body: some View {
    Group {
      if let morning = dream.morning.value, picks(morning) > 0, dismissed != morning.builtAt {
        row("Morning Picks", "\(picks(morning))", "sunrise") {
          Button("Dismiss") { withAnimation { dismissed = morning.builtAt } }
          Button("Open", action: open).buttonStyle(.bordered).buttonBorderShape(.capsule)
        }
      } else if dream.tastes, let ask = suggested {
        row("Avoid “\(ask.phrase)” everywhere? You often dislike it.", nil, "hand.raised") {
          Button("Dismiss") { withAnimation { dream.dismiss(ask) } }
          Button("Confirm") {
            withAnimation { dream.save { $0.dislikes.refs.append(TasteRef(kind: "words", id: ask.phrase, never: true)) } }
          }
          .buttonStyle(.bordered).buttonBorderShape(.capsule)
        }
      }
    }
    .frame(maxWidth: 1100)
  }

  private func picks(_ morning: DreamMorning) -> Int { morning.cards.count { !dream.deck.isOff($0) } }

  private var suggested: TasteAsk? {
    guard let taste = dream.taste.value else { return nil }
    return taste.asks.first { ask in ask.suggested == true && !taste.preferences.dislikes.refs.contains { $0.id == ask.phrase } }
  }

  private func row<Actions: View>(_ title: String, _ count: String?, _ symbol: String, @ViewBuilder actions: () -> Actions) -> some View {
    HStack(spacing: 10) {
      Image(systemName: symbol).foregroundStyle(.tint)
      Text(title).font(.subheadline).lineLimit(2)
      if let count { Text(count).font(.subheadline).foregroundStyle(.secondary).monospacedDigit() }
      Spacer(minLength: 4)
      actions().font(.subheadline).controlSize(.small)
    }
    .padding(.horizontal, 20)
    .padding(.top, 6)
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
