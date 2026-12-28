import StudioKit
import SwiftUI

/// What an item is and how it was made.
struct DetailsView<Leading: View>: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let item: StoreMedia
  /// Sections of the screen's own, above the item's.
  @ViewBuilder var leading: Leading

  @State private var found = Made()

  /// What was found of the item in view, never the last one's while its own is on the way.
  private var made: Made { found.id == item.id ? found : Made() }

  var body: some View {
    // A list's copy of an item lacks its file size and timing.
    let known = ItemFacts(item: made.whole ?? item)
    List {
      leading
      about
      if !item.prompt.isEmpty {
        Section(item.kind == "audio" ? "Lyrics & Style" : "Prompt") {
          Text(item.prompt).textSelection(.enabled)
          Button(.copy, "Copy Prompt") { session.copy("Prompt", item.prompt) }
        }
      }
      if let negative = item.settings.negative, !negative.isEmpty {
        Section("Negative Prompt") { Text(negative).textSelection(.enabled) }
      }
      if let sent { SentPrompt(sent: sent, negative: item.settings.sentNegative).id(item.id) }
      if !item.model.isEmpty {
        Section("Generation") {
          LabeledContent("Model") {
            if let name = item.plainModel {
              HStack {
                Button(name) { gallery { $0.models = [item.model] } }.help("Show in Gallery")
                record("models", item.model, name)
              }
            } else {
              stored(item.model)
            }
          }
          if session.administrator {
            if let served = item.settings.served, !served.isEmpty, served != item.model {
              LabeledContent("Ran On", value: session.catalogue.model(served)?.name ?? served)
            }
            if let fallback = item.fallback, !fallback.isEmpty { LabeledContent("Fallback", value: fallback) }
          }
          facts(known.settings)
        }
      }
      if !item.settings.loras.isEmpty {
        Section("LoRAs") {
          ForEach(item.settings.loras, id: \.name) { lora in
            LabeledContent {
              Text(lora.strength, format: .number.precision(.fractionLength(0...2)))
            } label: {
              if let name = item.loraNames[lora.name] {
                HStack {
                  Button(name) { gallery { $0.loras = [lora.name] } }.help("Show in Gallery")
                  if session.library.usesLoras { record("loras", lora.name, name) }
                }
              } else {
                stored(lora.name)
              }
              if let words = session.catalogue.loras[lora.name]?.triggers, !words.isEmpty {
                Text("Trigger Words: \(words.joined(separator: ", "))").textSelection(.enabled)
              }
            }
          }
        }
      }
      if session.administrator, let embedded { Embedded(facts: embedded.facts, used: embedded.used).id(item.id) }
      family
      Section("File") { facts(known.file) }
      if session.administrator, !known.timing.isEmpty { Section("Timing") { facts(known.timing) } }
    }
    .buttonStyle(.borderless)
    .task(id: item.id) {
      // Turning through items asks only about the one stopped at.
      guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
      let made = await Made(item, session)
      if !Task.isCancelled { found = made }
    }
  }

  /// The ID of what nothing names any more, set so that it never reads as a name.
  private func stored(_ id: String) -> some View { Text(id).monospaced().foregroundStyle(.secondary) }

  /// Opens a model or LoRA's own page in the Library.
  private func record(_ kind: String, _ id: String, _ name: String) -> some View {
    Button("About \(name)", systemImage: "info.circle") { router.open(.libraryItem(kind: kind, id: id)) }
      .labelStyle(.iconOnly)
      .help("Open in Library")
  }

  // MARK: Words

  @ViewBuilder private var about: some View {
    let bare = item.title.isEmpty && item.notes.isEmpty && item.caption.isEmpty && item.tags.isEmpty
    Section {
      if !item.title.isEmpty { Text(item.title).font(.headline).textSelection(.enabled) }
      if !item.notes.isEmpty { Text(item.notes).textSelection(.enabled) }
      if !item.caption.isEmpty { Text(item.caption).foregroundStyle(.secondary).textSelection(.enabled) }
      if !item.tags.isEmpty {
        Flow {
          ForEach(item.tags.sorted { $0.localizedStandardCompare($1) == .orderedAscending }, id: \.self) { tag in
            Button(tag) { gallery { $0.tags = [tag] } }.chip().controlSize(.small)
          }
        }
      }
      Button(bare ? "Add Title & Notes…" : "Title & Notes…", systemImage: "square.and.pencil") { router.sheet = .notes(item.id) }
    }
  }

  /// The prompt as the model was sent it, where that differs from the one kept.
  private var sent: String? {
    let sent = item.settings.sent?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !sent.isEmpty, sent != item.prompt.trimmingCharacters(in: .whitespacesAndNewlines) { return sent }
    return item.settings.sentNegative?.isEmpty == false ? item.prompt : nil
  }

  /// What an import's post or file says made it, beyond its prompt and seed.
  private var embedded: (facts: [ItemFacts.Fact], used: [ItemFacts.Fact])? {
    guard let source = item.sourceMetadata, let tool = source["metadata"].text else { return nil }
    let made = source["generation"]
    var facts: [ItemFacts.Fact] = [("Made With", tool)]
    for (name, value) in [
      ("Model", source["model_name"]), ("Guidance", made["guidance"]), ("Sampler", made["sampler"]), ("Scheduler", made["scheduler"]),
      ("Steps", made["steps"]),
    ] { if let text = value.text ?? value.number?.formatted(), !text.isEmpty { facts.append((name, text)) } }
    for setting in made["settings"].list {
      if let name = setting["name"].text, let value = setting["value"].text ?? setting["value"].number?.formatted() { facts.append((name, value)) }
    }
    let used = made["resources"].list.compactMap { resource -> ItemFacts.Fact? in
      guard let name = resource["name"].text else { return nil }
      let about = [resource["version"].text, resource["baseModel"].text, resource["weight"].number.map { $0.formatted() }]
      return (name, about.compactMap { $0 }.joined(separator: " · "))
    }
    return (facts, used)
  }

  // MARK: Family

  /// Its versions from the original with what each changed, then where it came from and what it went into.
  private var family: some View {
    Section(made.versions.count > 1 ? "Versions · \(made.versions.count)" : "Origin") {
      if made.versions.count > 1 {
        Thumbs(items: made.versions.map(\.item), current: item.id) { index, _ in index == 0 ? "Original" : "Version \(index)" }
        ForEach(made.steps(to: item), id: \.name) { step in
          Button { if step.item.id != item.id { open(step.item.id, among: made.versions.map(\.item.id)) } } label: {
            HStack(spacing: 12) {
              MediaImage(id: step.item.shown.id, hash: step.item.thumbhash, size: CGSize(width: 40, height: 40)).clipShape(.rect(cornerRadius: 6))
              VStack(alignment: .leading, spacing: 2) {
                Text(step.name).foregroundStyle(.primary)
                Text(step.note).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
              }
              Spacer(minLength: 0)
              if step.item.id == item.id { Image(systemName: "checkmark").foregroundStyle(.tint).accessibilityLabel("Shown") }
            }
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
        }
      }
      from
      if let run = item.setId {
        LeadRow(name: "Run", title: item.origin == "chat" ? "Results From This Run" : "Show Run") {
          show(.run(id: run, name: item.setTitle.flatMap { $0.isEmpty ? nil : $0 } ?? "Run"))
        }
        if let title = item.setTitle, !title.isEmpty { Text(title).font(.footnote) }
        if let notes = item.setNotes, !notes.isEmpty { Text(notes).font(.footnote).foregroundStyle(.secondary) }
        Button("Run Title & Notes…", systemImage: "square.and.pencil") { router.sheet = .runNotes(item.id) }
      }
      if session.has(plugin: "chat"), item.origin == "chat", let chat = item.originRef {
        LeadRow(name: "Chat", title: "Results From This Chat") { show(.source(origin: "chat", ref: chat, name: item.originDetail ?? "Chat")) }
      }
      if session.has(plugin: "compare"), let comparison = item.comparisonId {
        LeadRow(name: "Comparison", title: "Open Comparison") { router.open(.comparison(comparison)) }
      }
      if !made.sources.isEmpty {
        VStack(alignment: .leading) {
          Text("Made From")
          Thumbs(items: made.sources.map(\.item)) { index, _ in made.sources[index].role }
        }
      }
      if !made.uses.isEmpty {
        VStack(alignment: .leading) {
          Text("Used In")
          Thumbs(items: made.uses) { index, _ in "Result \(index + 1)" }
        }
      }
    }
  }

  @ViewBuilder private var from: some View {
    let ref = item.originRef ?? ""
    let name = item.originName
    if ref.hasPrefix(Trail.prefix) {
      LeadRow(name: "From", title: name) { router.open(.trail(String(ref.dropFirst(Trail.prefix.count)))) }
    } else if item.origin == "chat", !ref.isEmpty, session.has(plugin: "chat") {
      LeadRow(name: "From", title: name) { router.open(.chat(ref)) }
    } else if item.origin == "dream", let project = Int(ref), session.has(plugin: "dream") {
      LeadRow(name: "From", title: name) { router.open(.dreamProject(project)) }
    } else {
      LabeledContent("From") {
        if let page = URL(string: ref), ["http", "https"].contains(page.scheme) {
          SourceLink(name, to: page)
        } else {
          Text([name, item.originDetail ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
        }
      }
    }
  }

  private func open(_ id: Int, among ids: [Int]) { router.open(.item(ItemRoute(id: id, ids: ids))) }

  private func show(_ scope: GalleryScope) { gallery { $0.view = scope } }

  /// The gallery, of this item's kind and narrowed to what it names.
  private func gallery(_ narrow: (inout GalleryQuery) -> Void) {
    var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? .image)
    narrow(&query)
    router.open(.gallery(query))
  }

  private func facts(_ facts: [ItemFacts.Fact]) -> some View {
    ForEach(facts, id: \.name) { LabeledContent($0.name, value: $0.value).monospacedDigit() }
  }
}

extension DetailsView where Leading == EmptyView {
  init(item: StoreMedia) { self.init(item: item) {} }
}


/// A named fact that opens what it names from anywhere in its row.
private struct LeadRow: View {
  let name: String
  let title: String
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      LabeledContent(name) { Text(title).foregroundStyle(.tint) }.contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// The prompt sent to the model, folded away until asked for.
private struct SentPrompt: View {
  @Environment(Session.self) private var session
  let sent: String
  let negative: String?
  @State private var open = false

  var body: some View {
    Section {
      DisclosureGroup("Sent Prompt", isExpanded: $open) {
        Text(sent).textSelection(.enabled)
        if let negative, !negative.isEmpty { Text("Negative: \(negative)").foregroundStyle(.secondary).textSelection(.enabled) }
        Button(.copy, "Copy Sent Prompt") { session.copy("Prompt", sent) }
      }
    }
  }
}

/// How another tool made an import, folded away until asked for.
private struct Embedded: View {
  let facts: [ItemFacts.Fact]
  let used: [ItemFacts.Fact]
  @State private var open = false

  var body: some View {
    Section {
      DisclosureGroup("Embedded Metadata", isExpanded: $open) {
        ForEach(Array((facts + used).enumerated()), id: \.offset) { _, fact in LabeledContent(fact.name, value: fact.value) }
      }
    }
  }
}

/// Everything related to an item: its family, what it took and what took it.
private struct Made {
  var id: Int?
  var whole: StoreMedia?
  var versions: [(item: StoreMedia, note: String)] = []
  var sources: [(item: StoreMedia, role: String)] = []
  var uses: [StoreMedia] = []

  init() {}

  init(_ item: StoreMedia, _ session: Session) async {
    id = item.id
    let references = item.settings.references
    async let whole = session.send(API.getMedia(id: item.id))
    async let family = session.send(API.getMediaVersions(id: item.id))
    async let uses = session.send(API.getMediaDerived(id: item.id))
    versions = StoreMedia.tree((try? await family) ?? [])
    self.uses = (try? await uses) ?? []
    self.whole = try? await whole
    guard !references.isEmpty else { return }
    // A deleted reference drops out rather than showing a broken picture.
    let found = (try? await session.send(API.getMedia(id: references.map { String($0.id) }, limit: String(references.count))))?.items ?? []
    sources = references.compactMap { reference in
      found.first { $0.id == reference.id }.map { ($0, Self.roles[reference.role] ?? "Reference") }
    }
  }

  private static let roles = ["audio": "Sound", "end": "End Frame", "song": "Song", "start": "Start Frame", "video": "Clip"]

  /// The way from the original through the parent to the item.
  func steps(to item: StoreMedia) -> [(name: String, item: StoreMedia, note: String)] {
    guard let root = versions.first else { return [] }
    let original = (name: "Original", item: root.item, note: root.note)
    guard let here = versions.first(where: { $0.item.id == item.id }), here.item.id != root.item.id else { return [original] }
    let parent = versions.first { $0.item.id == here.item.parentId && $0.item.id != root.item.id }
    return [original] + (parent.map { [("Parent", $0.item, $0.note)] } ?? []) + [("This", here.item, here.note)]
  }
}

/// Small pictures in a row that slides, the one shown ringed and in sight.
private struct Thumbs: View {
  @Environment(Router.self) private var router
  let items: [StoreMedia]
  var current: Int?
  let name: (Int, StoreMedia) -> String

  var body: some View {
    ScrollViewReader { row in
      ScrollView(.horizontal) {
        HStack(spacing: 6) {
          ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
            Button {
              if item.id != current { router.open(.item(ItemRoute(id: item.id, ids: items.map(\.id)))) }
            } label: {
              MediaImage(id: item.shown.id, hash: item.thumbhash, size: CGSize(width: 56, height: 56))
                .clipShape(.thumbnail)
                .overlay { if item.id == current { RoundedRectangle(cornerRadius: 8).strokeBorder(.tint, lineWidth: 3) } }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(name(index, item))
            .accessibilityAddTraits(item.id == current ? .isSelected : [])
          }
        }
      }
      .scrollIndicators(.hidden)
      .onChange(of: current, initial: true) { if let current { row.scrollTo(current) } }
    }
  }
}
