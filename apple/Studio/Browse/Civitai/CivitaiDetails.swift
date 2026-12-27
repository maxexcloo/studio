import StudioKit
import SwiftUI

/// An image or video in the gallery's order: its name and tags, prompt, how it was made, where it is
/// from, its collections and file, then its comments.
struct CivitaiDetails: View {
  @Environment(Session.self) private var session
  let item: CivitaiItem

  @State private var made: CivitaiGeneration?
  @State private var reading = true
  @State private var used: [CivitaiUsedResource]?

  private var browse: BrowseStore { session.browse }
  private var civitai: CivitaiStore { browse.civitai }
  private var find: Find { .media(shown) }
  /// The item with what its own file says, where its post says nothing.
  private var shown: CivitaiItem {
    var item = item
    item.generation = made ?? item.generation
    return item
  }

  var body: some View {
    let shown = shown
    Section {
      Text(item.title).font(.headline)
      if !item.tags.isEmpty {
        TagCloud(names: item.tags.map(\.name).sorted { $0.localizedStandardCompare($1) == .orderedAscending }) { name in
          guard let tag = item.tags.first(where: { $0.name == name }) else { return }
          browse.open(.civitai(CivitaiQuery().only(tab) { $0.mediaTag = .init(id: tag.id, name: tag.name) }))
        }
      }
    }
    .task(id: civitai.reads) { await read() }
    if let prompt = shown.generation?.prompt, !prompt.isEmpty {
      PromptRows(prompt: prompt, negative: shown.generation?.negative)
    } else if !reading {
      Section("Prompt") { Text("Its post doesn't share a prompt.").foregroundStyle(.secondary) }
    }
    FactRows("Generation", generation(shown.generation))
    models(shown)
    if shown.generation?.prompt?.isEmpty == false { making(shown) }
    FactRows(title: "Origin", facts: [("Likes", find.likes.flatMap { $0 > 0 ? $0.formatted() : nil }), ("Rating", CivitaiTerms.ratings[CivitaiTerms.level(item.nsfwLevel)])]) {
      if !item.username.isEmpty { FactLink(name: "Creator", value: item.username) { browse.more(from: item.username, like: find) } }
      if let page = browse.page(find) { Link(destination: page) { LabeledContent("From", value: "Civitai") }.foregroundStyle(.primary) }
    }
    CollectionRows(find: find)
    FactRows(
      "File",
      [
        ("Dimensions", item.width > 0 ? "\(item.width) × \(item.height)" : nil),
        ("Length", item.duration.flatMap { $0 > 0 ? Duration.seconds($0).formatted(.time(pattern: .minuteSecond)) : nil }),
        ("Made", item.createdAt.flatMap(CivitaiTerms.date)?.formatted(date: .abbreviated, time: .shortened)),
      ])
    CivitaiComments(kind: "media", id: item.id)
  }

  private var tab: CivitaiQuery.Tab { item.video ? .videos : .images }

  private func read() async {
    made = await civitai.filled(item).generation
    reading = false
    used = (try? await civitai.resources(of: shown)) ?? []
  }

  private func generation(_ made: CivitaiGeneration?) -> [(name: String, value: String?)] {
    let named = made?.resources.contains { CivitaiTerms.type($0.type ?? "") == "Checkpoint" } == true
    return [
      ("Base Model", item.baseModel), ("Guidance", made?.guidance), ("Made With", made?.tool), ("Model", named ? nil : made?.model),
      ("Sampler", made?.sampler), ("Scheduler", made?.scheduler), ("Seed", made?.seed), ("Steps", made?.steps),
    ] + (made?.settings ?? []).map { ($0.name, $0.value) }
  }

  // MARK: Models & LoRAs

  @ViewBuilder private func models(_ item: CivitaiItem) -> some View {
    let resources = item.generation?.resources ?? []
    if !resources.isEmpty {
      Section("Models & LoRAs") {
        ForEach(Array(resources.enumerated()), id: \.offset) { _, resource in
          row(resource, used?.first { $0.ref == resource.versionId.flatMap { $0 > 0 ? String($0) : nil } ?? resource.hash })
        }
        let missing = missing
        if missing.count > 1 {
          AsyncButton("Install \(missing.count) Missing LoRAs") { for version in missing { await civitai.install(version) } }
        }
      }
    }
  }

  private func has(_ model: CivitaiUsedResource) -> Bool { civitai.lora(model.libraryId) != nil || civitai.serving(model.modelId) != nil }

  private var missing: [Int] {
    guard civitai.installs else { return [] }
    return Set((used ?? []).filter { CivitaiTerms.installable($0.type) && !has($0) && civitai.installing($0.versionId) == nil }.map(\.versionId)).sorted()
  }

  @ViewBuilder private func row(_ resource: CivitaiResource, _ model: CivitaiUsedResource?) -> some View {
    let type = CivitaiTerms.type(model?.type ?? resource.type ?? "Model")
    let has = model.map(has) ?? false
    let installs = civitai.installs && !has && model.map { CivitaiTerms.installable($0.type) } == true
    let fallback = !has && type == "Checkpoint" ? civitai.takers(model?.baseModel ?? item.baseModel ?? "").first?.name : nil
    let status = has ? "Installed" : fallback.map { "Runs on \($0)" } ?? (!installs && model != nil ? "Not Served Here" : nil)
    let name = model?.name ?? resource.name.flatMap { $0.isEmpty ? nil : $0 } ?? (used == nil ? "Loading…" : type == "Checkpoint" ? item.baseModel ?? "" : "Not Listed by Civitai")
    HStack {
      Button {
        if let model { session.router.open(.find(.model(model.modelId, version: model.versionId))) }
      } label: {
        VStack(alignment: .leading, spacing: 2) {
          HStack {
            Text(name).lineLimit(2)
            if let weight = resource.weight, weight != 0 {
              Text(weight, format: .number.precision(.fractionLength(0...2))).foregroundStyle(.secondary).monospacedDigit()
            }
          }
          Text([type, model?.version, model?.baseModel, status].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · "))
            .font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .disabled(model == nil)
      .foregroundStyle(.primary)
      if let model {
        if let progress = civitai.installing(model.versionId) {
          Text(progress).font(.caption).foregroundStyle(.secondary).monospacedDigit()
        } else if installs {
          AsyncButton("Install") { await civitai.install(model.versionId) }.controlSize(.small)
        }
      }
    }
    .buttonStyle(.borderless)
  }

  private func making(_ item: CivitaiItem) -> some View {
    Section {
      ForEach(civitai.runs.filter { $0.media == item.id }, id: \.id) { run in
        LabeledContent {
          AsyncButton(run.error == nil ? "Cancel" : "Dismiss") { await civitai.cancel(run) }
        } label: {
          Text(run.error ?? (run.loras.count > 1 ? "Starts once its LoRAs install" : "Starts once its LoRA installs"))
            .foregroundStyle(run.error == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(.red))
        }
      }
      Button("Recreate in Composer", systemImage: "arrow.clockwise") { Task { await browse.usePrompt(.media(item)) } }
      Button("Clone…", systemImage: "plus.square.on.square") { browse.sheet = .clone(item) }
    }
  }
}

extension CivitaiGeneration {
  /// What an item's own file says, beside its post's list of models, which names Civitai's versions.
  init?(_ post: CivitaiGeneration?, file: MediaAIMetadata) {
    let coder = JSONEncoder()
    guard case .object(var fields)? = (try? coder.encode(file)).flatMap({ try? JSONDecoder().decode(JSONValue.self, from: $0) }) else { return nil }
    if let post, !post.resources.isEmpty, let data = try? coder.encode(post.resources), let list = try? JSONDecoder().decode(JSONValue.self, from: data) {
      fields["resources"] = list
    }
    fields["settings"] = .array([])
    guard let data = try? coder.encode(fields), let made = try? JSONDecoder().decode(Self.self, from: data) else { return nil }
    self = made
  }
}

extension CivitaiTerms {
  static func date(_ text: String) -> Date? {
    (try? Date(text, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true))) ?? (try? Date(text, strategy: .iso8601))
  }
}

/// Tags that each list more like it.
struct TagCloud: View {
  let names: [String]
  let open: (String) -> Void

  @State private var all = false

  var body: some View {
    FlowLayout(spacing: 6) {
      ForEach(all ? names : Array(names.prefix(12)), id: \.self) { name in
        Button(name) { open(name) }.lineLimit(1)
      }
      if names.count > 12 { Button(all ? "Show Less" : "Show \(names.count - 12) More") { all.toggle() }.buttonStyle(.borderless) }
    }
    .buttonStyle(.bordered)
    .buttonBorderShape(.capsule)
    .controlSize(.small)
  }
}

/// The collections something liked is in, with a note of its own.
struct CollectionRows: View {
  @Environment(Session.self) private var session
  let find: Find

  @State private var note = ""
  @FocusState private var writing: Bool

  var body: some View {
    let browse = session.browse
    if browse.liked(find) {
      Section("Collections") {
        ForEach(browse.collections([find]), id: \.name) { list in
          Toggle(list.name, isOn: Binding { list.on } set: { _ in list.toggle() })
        }
        Button("New Collection…", systemImage: "plus") { browse.newCollection([find], site: find.site) }
        if find.site == .civitai {
          TextField("Note", text: $note, axis: .vertical)
            .focused($writing)
            .onAppear { note = browse.civitai.likes[find.key]?.note ?? "" }
            .onChange(of: writing) { if !writing { save() } }
            .onDisappear(perform: save)
        }
      }
    }
  }

  private func save() {
    let civitai = session.browse.civitai
    guard let like = civitai.likes[find.key], (like.note ?? "") != note else { return }
    civitai.note(note, on: find)
  }
}

/// What people said of a model, image or video, a page at a time; nothing where nobody did.
struct CivitaiComments: View {
  @Environment(Session.self) private var session
  let kind: String
  let id: Int

  @State private var comments: [(comment: CivitaiComment, text: AttributedString)] = []
  @State private var next: String?
  @State private var reading = true
  @State private var failed = false

  var body: some View {
    Section {
      ForEach(Array(comments.enumerated()), id: \.offset) { _, item in
        let comment = item.comment
        CommentRow(
          author: comment.author, created: comment.created, depth: comment.depth,
          score: comment.likes.flatMap { $0 > 0 ? ($0, "hand.thumbsup", "Likes") : nil }, text: item.text
        ) {}
      }
      if failed {
        LabeledContent("Couldn't load comments.") { AsyncButton("Try Again") { await read() } }
      } else if reading {
        // A section without rows never starts its task.
        ProgressView().frame(maxWidth: .infinity).task { await read() }
      } else if next != nil {
        AsyncButton("Show More") { await read() }
      }
    } header: {
      if !comments.isEmpty || failed { Text("Comments") }
    }
  }

  private func read() async {
    do {
      let page = try await session.send(API.getCivitaiComments(cursor: next, id: String(id), kind: kind))
      let texts = await PlainHTML.all(markdown: page.items.map(\.body))
      comments += zip(page.items, texts).map { ($0, $1) }
      next = page.cursor.flatMap { $0.isEmpty ? nil : $0 }
      (reading, failed) = (false, false)
    } catch {
      if !Task.isCancelled { failed = true }
    }
  }
}
