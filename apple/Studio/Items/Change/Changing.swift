import Observation
import StudioKit
import SwiftUI

/// What a person can have made from an item, each opening the same sheet.
enum ChangeMode: String, Hashable, CaseIterable, Identifiable {
  case edit, animate, recreate

  var id: Self { self }

  func title(for kind: String) -> String {
    switch self {
    case .edit: "Edit"
    case .animate: kind == "video" ? "Extend" : "Animate"
    case .recreate: "Recreate"
    }
  }
}

/// What a person says for an item, or for several at once, to be changed, and the runs that makes.
@Observable
final class Changing {
  /// A change in a person's own words, or a template's.
  enum Ask: Equatable {
    case words(String)
    case template(LibraryTemplate)
  }

  /// A prompt the assistant wrote, to read and change before it runs.
  struct Proposal: Identifiable {
    let id = UUID()
    let item: StoreMedia
    var prompt: String
  }

  struct Ideas: Equatable {
    var steps: [ChatNextStep] = []
    var motion: [ChatNextStep] = []
    var writing = false
    var failed = false
  }

  let items: [StoreMedia]
  var mode: ChangeMode
  var words = ""
  /// How many of each item Recreate makes.
  var count: Int
  var proposals: [Proposal] = []
  private(set) var proposing = false
  private(set) var ideas: [ChangeMode: Ideas] = [:]

  /// Whether Run Again keeps each item's seed, for as long as the app runs.
  static var keepsSeed = false
  /// How many variations More Like This writes, for as long as the app runs.
  static var variations = 4
  /// The most a clip's motion is steered by at once.
  static let mostModifiers = 3

  @ObservationIgnored private let session: Session
  @ObservationIgnored private var asking: Task<Void, Never>?
  @ObservationIgnored private var asked: Ask?

  init(items: [StoreMedia], mode: ChangeMode, session: Session) {
    self.items = items
    self.mode = mode
    self.session = session
    count = items.count == 1 ? max(items[0].settings.count ?? 1, 1) : 1
  }

  private var catalogue: Catalogue { session.catalogue }
  private var writer: String { catalogue.writer }

  var first: StoreMedia { items[0] }
  var kind: String { first.kind }
  var alone: Bool { items.count == 1 }
  var writes: Bool { catalogue.writes }
  var reviews: Bool { alone && writes && (catalogue.preferences?.reviewFirst ?? true) }

  var modes: [ChangeMode] {
    ChangeMode.allCases.filter { mode in
      switch mode {
      case .edit: kind != "audio"
      case .animate: kind != "audio" && !movers.isEmpty
      case .recreate: true
      }
    }
  }

  // MARK: Models

  /// The image models that edit.
  var editors: [MediaModel] { catalogue.offered(.image, keeping: catalogue.preferences?.editModel ?? "").filter { $0.caps.edit == true } }

  /// The video models that animate these items: a picture as a frame or a reference, a clip on any.
  var movers: [MediaModel] {
    catalogue.offered(.video, keeping: catalogue.preferences?.videoModel ?? "")
      .filter { kind == "video" || $0.caps.startFrame == true || ($0.caps.videoReferences ?? 0) > 0 }
  }

  /// The editor an item uses when none is chosen: one of its own family, where its LoRAs carry over.
  func editor(for item: StoreMedia) -> MediaModel? {
    let family = catalogue.model(item.model)?.family
    return editors.first { $0.id == catalogue.preferences?.editModel }
      ?? Catalogue.first(editors.filter { $0.family == family }) ?? Catalogue.first(editors)
  }

  /// The video model that remakes a clip with a change: its own where it can.
  func clipEditor(for item: StoreMedia) -> MediaModel? {
    let takers = catalogue.offered(.video).filter { ($0.caps.videoClips ?? 0) > 0 }
    return takers.first { $0.id == item.model } ?? takers.first { $0.id == mover(for: item)?.id } ?? Catalogue.first(takers)
  }

  /// The model that animates an item: the one chosen, Studio's default, a clip's own, else the first ready.
  func mover(for item: StoreMedia) -> MediaModel? {
    let movers = movers
    return movers.first { $0.id == catalogue.preferences?.videoModel } ?? movers.first { $0.id == catalogue.work?.videoModel }
      ?? movers.first { $0.id == item.model && !$0.cloud && $0.runs } ?? Catalogue.first(movers)
  }

  /// The models an item can run on again besides its own.
  var others: [MediaModel] {
    guard let kind = GalleryQuery.Kind(rawValue: kind) else { return [] }
    let own = catalogue.model(first.model)
    return catalogue.offered(kind).filter {
      $0.runs && $0.id != first.model && (kind != .audio || (own != nil && $0.caps.audioKind == own?.caps.audioKind))
    }
  }

  var runsAsItIs: Bool { catalogue.model(first.model)?.runs ?? false }

  // MARK: Settings

  var seconds: Int { catalogue.preferences?.videoSeconds ?? catalogue.work?.videoSeconds ?? 0 }
  var modifiers: [String] {
    let known = Set(modifierTemplates.map(\.id))
    return (catalogue.preferences?.modifiers ?? []).filter(known.contains)
  }
  var modifierTemplates: [LibraryTemplate] { sorted((catalogue.templates["animate"] ?? []).filter { $0.modifier == true && $0.unreviewed != true }) }

  func toggle(modifier id: String) {
    let on = modifiers
    catalogue.save(StorePreferencesInput(modifiers: on.contains(id) ? on.filter { $0 != id } : on + [id]))
  }

  // MARK: Templates

  /// The templates that suit the mode, ungrouped ones first, then each group's.
  var templates: [(group: String, list: [LibraryTemplate])] {
    let all: [LibraryTemplate]
    switch mode {
    case .animate:
      // Without the assistant only a template with its own direction can run.
      all = (catalogue.templates["animate"] ?? []).filter { $0.modifier != true && (writes || $0.video?.isEmpty == false) }
    case .edit, .recreate:
      guard writes, changes else { return [] }
      all = (catalogue.templates["change"] ?? []).filter { $0.actions.isEmpty || $0.actions.contains(mode.rawValue) }
    }
    let groups = Dictionary(grouping: all.filter { $0.unreviewed != true }) { $0.group?.rawValue ?? "" }
    return groups.keys.sorted().map { ($0, sorted(groups[$0] ?? [])) }
  }

  private func sorted(_ list: [LibraryTemplate]) -> [LibraryTemplate] {
    list.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// Whether the items can take a described change in this mode.
  var changes: Bool {
    switch mode {
    case .edit: kind == "video" ? clipEditor(for: first) != nil : !editors.isEmpty
    case .animate: !movers.isEmpty
    case .recreate: kind != "audio" && items.contains { !$0.prompt.isEmpty }
    }
  }

  // MARK: Suggestions

  /// The direction a person gave for an item, which steers its suggestions, edits and motion. Kept on this device.
  var guide: String {
    get { alone ? (UserDefaults.standard.dictionary(forKey: "guidance") as? [String: String])?[String(first.id)] ?? "" : "" }
    set {
      var all = UserDefaults.standard.dictionary(forKey: "guidance") as? [String: String] ?? [:]
      let words = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
      all[String(first.id)] = words.isEmpty ? nil : words
      // The oldest items' go first.
      for id in all.keys.compactMap(Int.init).sorted(by: >).dropFirst(200) { all[String(id)] = nil }
      UserDefaults.standard.set(all, forKey: "guidance")
      ideas = [:]
    }
  }

  private var context: String? { guide.isEmpty ? nil : guide }

  /// A video's only suggestions are Recreate's.
  var suggests: Bool { alone && writes && (kind == "image" || (kind == "video" && mode == .recreate)) }

  private func asked(_ mode: ChangeMode) -> String { kind == "image" ? mode.rawValue : "" }

  func list(_ mode: ChangeMode) -> [ChatNextStep] { (mode == .animate ? ideas[mode]?.motion : ideas[mode]?.steps) ?? [] }

  /// Reads the mode's suggestions, which Studio writes in the background and then sends.
  func suggest() async {
    guard suggests, ideas[mode] == nil else { return }
    let mode = mode
    ideas[mode] = Ideas(writing: true)
    do {
      let mode = asked(mode)
      switch try await session.send(API.getChatNextSteps(id: String(first.id), context: context, mode: mode.isEmpty ? nil : mode)) {
      case .ready(let draft): ideas[self.mode(mode)] = Ideas(steps: draft.steps, motion: draft.motion)
      case .pending: break
      }
    } catch is CancellationError {
      ideas[mode] = nil
    } catch {
      ideas[mode] = Ideas(failed: true)
    }
  }

  private func mode(_ asked: String) -> ChangeMode { ChangeMode(rawValue: asked) ?? .recreate }

  func receive(_ event: StudioEvent) {
    guard case .chatNextSteps(let written) = event, written.mediaId == first.id, (written.context ?? "") == guide else { return }
    ideas[mode(written.mode)] = Ideas(steps: written.steps, motion: written.motion, failed: written.error?.isEmpty == false)
  }

  func refresh() async {
    let mode = mode
    let before = ideas[mode] ?? Ideas()
    ideas[mode] = Ideas(steps: before.steps, motion: before.motion, writing: true)
    var body = ChatAssistantInputInput(action: "next-steps", model: writer)
    body.context = context
    body.mediaId = first.id
    body.mode = kind == "image" ? ChatChangeAction(rawValue: mode.rawValue) : nil
    body.offered = list(mode).map(\.label)
    let done = await session.perform {
      let draft = try await session.send(API.postChatAssistant(body: body))
      ideas[mode] = Ideas(steps: draft.steps, motion: draft.motion)
    }
    if !done { ideas[mode] = before }
  }

  // MARK: Changing

  /// Runs a change. Returns whether the sheet is done with; when not, its proposals wait to be read.
  func run(_ ask: Ask) -> Bool {
    if !writes {
      runPlain(ask)
      return true
    }
    // A clip's change is always read first, as it takes long to make.
    if alone, reviews || (kind == "video" && mode == .recreate) {
      propose(ask)
      return false
    }
    let (mode, items) = (mode, items)
    if mode == .animate {
      session.began("Writing Motion…")
      Task { await animate(items, body(ask)) }
    } else {
      session.began(mode == .edit ? "Writing Edit…" : "Writing Change…")
      Task {
        var jobs: [StoreJob] = []
        for item in items { jobs += await change(item, ask, mode) }
        began(jobs)
      }
    }
    return true
  }

  /// The assistant writes a change and queues it.
  private func change(_ item: StoreMedia, _ ask: Ask, _ mode: ChangeMode) async -> [StoreJob] {
    var body = ChatEditInputInput(id: item.id)
    body.mode = mode.rawValue
    body.model = writer
    body.context = context
    if mode == .recreate { body.count = count } else { body.generationModel = (item.kind == "video" ? clipEditor(for: item) : editor(for: item))?.id }
    switch ask {
    case .words(let words): body.change = words
    case .template(let template): body.template = template.id
    }
    var made: [StoreJob] = []
    await session.perform { made = try await session.send(API.postChatEdit(body: body)).jobs }
    return made
  }

  /// Says once what was sent, however many items it was asked of.
  private func began(_ jobs: [StoreJob]) {
    guard let first = jobs.first else { return }
    let count = jobs.reduce(0) { $0 + max($1.requestSummary?.count ?? 1, 1) }
    session.began(
      first.kind == "audio" ? "Making Audio" : first.kind == "video" ? (count == 1 ? "Making a Video" : "Making \(count) Videos")
        : count == 1 ? "Making an Image" : "Making \(count) Images", jobs)
    session.finished(with: items.map(\.id))
  }

  private func body(_ ask: Ask? = nil, prompt: String? = nil) -> ChatAnimateInputInput {
    var body = ChatAnimateInputInput(generationModel: mover(for: first)?.id ?? "", ids: items.map(\.id))
    body.context = context
    body.model = writer
    body.modifiers = modifiers
    body.seconds = seconds > 0 ? Double(seconds) : nil
    body.prompt = prompt
    switch ask {
    case .words(let words)?: (body.instruction, body.theme) = (words, "custom")
    case .template(let template)?: body.theme = template.id
    case nil: break
    }
    return body
  }

  private func animate(_ items: [StoreMedia], _ body: ChatAnimateInputInput) async {
    await session.perform {
      let made = try await session.send(API.postChatAnimate(body: body))
      let failed = made.prompts.compactMap(\.error).filter { !$0.isEmpty }
      if let first = failed.first { session.problem = failed.count == 1 ? first : "\(failed.count) items couldn't be animated. \(first)" }
      began(made.jobs)
    }
  }

  /// Has the assistant write the same change afresh.
  func writeAgain() { if let asked { propose(asked) } }

  func addProposal() { proposals.append(Proposal(item: first, prompt: "")) }

  private func propose(_ ask: Ask) {
    asking?.cancel()
    asked = ask
    proposing = true
    proposals = []
    let item = first
    asking = Task {
      let done = await session.perform {
        var prompts: [String]
        if mode == .animate {
          let written = try await session.send(API.postChatAnimatePrompts(body: body(ask))).prompts
          if let problem = written.compactMap(\.error).first(where: { !$0.isEmpty }) { throw Refusal(problem) }
          prompts = written.compactMap(\.prompt)
        } else {
          var body = ChatAssistantInputInput(action: "ask-change", model: writer)
          let model = mode == .edit ? (kind == "video" ? clipEditor(for: item) : editor(for: item))?.id : item.model
          body.context = context
          body.mediaId = item.id
          body.generationModel = model
          body.mode = mode == .edit ? .edit : .recreate
          body.prompt = item.prompt
          if mode == .recreate, count > 1 { body.variants = count }
          switch ask {
          case .words(let words): body.change = words
          case .template(let template): body.templateId = template.id
          }
          let draft = try await session.send(API.postChatAssistant(body: body))
          prompts = draft.variations
          if prompts.isEmpty, let text = draft.patch["prompt"]?.text { prompts = [text] }
        }
        prompts = prompts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard let one = prompts.first, prompts.count > 1 || one != item.prompt.trimmingCharacters(in: .whitespacesAndNewlines) else {
          throw Refusal("That change doesn't alter what the \(item.kind) shows.")
        }
        guard !Task.isCancelled else { return }
        proposals = prompts.map { Proposal(item: item, prompt: $0) }
      }
      if !Task.isCancelled { proposing = false }
      if !done { proposals = [] }
    }
  }

  func stop() {
    asking?.cancel()
    proposing = false
    proposals = []
  }

  /// Runs the proposals exactly as they read.
  func runProposals() {
    let (mode, prompts) = (mode, proposals.map { $0.prompt.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
    let item = first
    Task {
      switch mode {
      case .animate: for prompt in prompts { await animate([item], body(prompt: prompt)) }
      case .edit: await submit(prompts.compactMap { editJob(item, $0) })
      case .recreate:
        await submit(prompts.compactMap { againJob(item, prompt: $0, count: prompts.count > 1 ? 1 : count, keepsSeed: true) })
      }
    }
  }

  /// Without the assistant, the words are the prompt, or join it; each line is a run of its own.
  private func runPlain(_ ask: Ask) {
    let text: String
    switch ask {
    case .words(let words): text = words
    case .template(let template): text = template.video ?? ""
    }
    let lines = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    var jobs: [HttpapiJobFormInput] = []
    for item in items {
      for line in lines {
        let job: HttpapiJobFormInput? =
          switch mode {
          case .edit: editJob(item, line)
          case .animate: motionJob(item, line)
          case .recreate: againJob(item, prompt: item.prompt.adding(line), count: count, keepsSeed: false)
          }
        if let job { jobs.append(job) }
      }
    }
    Task { await submit(jobs) }
  }

  // MARK: Runs

  private func editJob(_ item: StoreMedia, _ prompt: String) -> HttpapiJobFormInput? {
    guard let model = item.kind == "video" ? clipEditor(for: item) : editor(for: item) else { return nil }
    var draft = Draft()
    draft.prompt = prompt
    draft.enhance = Composer.off
    if item.kind == "video" { draft.media = true }
    draft.fill(ReferenceSlot(role: item.kind == "video" ? .video : .reference, index: 0, title: ""), with: item.id)
    if model.family == catalogue.model(item.model)?.family {
      draft.loras = Draft(settings: item.settings, prompt: "", model: "", kind: .image).loras
    }
    return job(draft, "edit", on: model, for: item, count: 1)
  }

  private func motionJob(_ item: StoreMedia, _ words: String) -> HttpapiJobFormInput? {
    guard let model = mover(for: item) else { return nil }
    var draft = Draft()
    draft.prompt = "\(words.lowercased()), \(item.prompt)"
    draft.seconds = seconds
    draft.fill(ReferenceSlot(role: .start, index: 0, title: ""), with: item.id)
    return job(draft, "animate", on: model, for: item, count: 1)
  }

  /// An item run again. Another model takes only its words, shape and negative prompt, as the rest was tuned for its own.
  private func againJob(
    _ item: StoreMedia, prompt: String? = nil, on other: MediaModel? = nil, count: Int, keepsSeed: Bool
  ) -> HttpapiJobFormInput? {
    guard let kind = GalleryQuery.Kind(rawValue: item.kind), let model = other ?? catalogue.model(item.model) else { return nil }
    var draft = Draft(settings: item.settings, prompt: prompt ?? item.prompt, model: item.model, kind: kind)
    if model.id != item.model {
      draft.move(to: model)
      draft.seconds = Int((item.settings.seconds ?? 0).rounded())
      (draft.loras, draft.voice) = ([], "")
    }
    if !keepsSeed { draft.seed = nil }
    if prompt != nil { draft.enhance = Composer.off }
    return job(draft, "recreate", on: model, for: item, count: count)
  }

  private func job(_ draft: Draft, _ action: String, on model: MediaModel, for item: StoreMedia, count: Int) -> HttpapiJobFormInput {
    HttpapiJobFormInput(
      action: action, kind: model.caps.kind, model: model.id, parentId: item.id, provider: model.provider,
      request: draft.request(on: model, count: count, seconds: draft.seconds))
  }

  private func submit(_ jobs: [HttpapiJobFormInput]) async {
    guard !jobs.isEmpty else { return session.problem = "No model here can make this. Open it in Create to choose one." }
    var made: [StoreJob] = []
    await session.perform { for job in jobs { made.append(try await session.send(API.postJobs(body: job))) } }
    began(made)
  }

  /// Runs each item once more as it was made, on its own model or another.
  func again(on models: [MediaModel?] = [nil]) {
    let jobs = models.flatMap { model in
      items.filter { !$0.prompt.isEmpty }.compactMap { againJob($0, on: model, count: count, keepsSeed: Self.keepsSeed) }
    }
    Task { await submit(jobs) }
  }

  /// Runs each item's words on a recipe's model and settings.
  func run(with recipe: LibraryRecipe) {
    let (id, settings) = recipe.closest.map { ($0.model, $0.settings) } ?? (recipe.model, recipe.settings)
    guard let model = catalogue.model(id), let kind = GalleryQuery.Kind(rawValue: kind) else { return }
    let jobs = items.filter { !$0.prompt.isEmpty }.map { item in
      let own = Draft(settings: item.settings, prompt: item.prompt, model: item.model, kind: kind)
      var draft = Draft(settings: settings, prompt: item.prompt, model: id, kind: kind)
      (draft.negative, draft.instructions, draft.references, draft.media) = (own.negative, own.instructions, own.references, own.media)
      return job(draft, "recreate", on: model, for: item, count: count)
    }
    Task { await submit(jobs) }
  }

  /// Writes variations of each item's prompt and runs them.
  func more(on models: [MediaModel?] = [nil]) {
    session.began("Writing Variations")
    Task {
      var made: [StoreJob] = []
      for model in models {
        for item in items where !item.prompt.isEmpty {
          await session.perform {
            var body = ChatMoreInputInput(id: item.id, model: writer)
            body.count = Self.variations
            body.generationModel = model?.id
            made += try await session.send(API.postChatMore(body: body))
          }
        }
      }
      guard !made.isEmpty else { return }
      session.began(made.count == 1 ? "Making a Variation" : "Making \(made.count) Variations", made)
      session.finished(with: items.map(\.id))
    }
  }

  // MARK: Clips

  func remake(_ edit: String) {
    session.began("Making a New Version")
    Task {
      for item in items {
        await session.perform { _ = try await session.send(API.postMediaVideoEdit(id: item.id, body: HttpapiVideoEditFormInput(edit: edit))) }
      }
    }
  }

  /// Saves the last frame of each clip, or the one it is paused on, as an image.
  func saveFrame(at time: Double?) {
    Task {
      for item in items {
        await session.perform {
          _ = try await session.send(
            API.postMediaFrames(id: item.id, body: HttpapiFrameFormInput(at: time ?? max(0, item.duration - 0.01))))
          session.say("Frame Saved as an Image")
        }
      }
    }
  }

  // MARK: Recreating without a prompt

  /// Whether the assistant can describe an item Studio has no prompt for.
  var describes: Bool { alone && writes && kind != "audio" && first.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

  /// Has the assistant write a prompt from what an item shows, then opens Create on it.
  func describe(as kind: GalleryQuery.Kind, referring: Bool) async -> ComposerStart? {
    let wanted = kind == .video ? catalogue.work?.videoModel : catalogue.work?.imageModel
    let offered = catalogue.offered(kind)
    guard let model = offered.first(where: { $0.id == wanted }) ?? Catalogue.first(offered) else { return nil }
    let item = first
    var written: ChatRecreation?
    proposing = true
    defer { proposing = false }
    let done = await session.perform {
      let (events, feed) = AsyncStream.makeStream(of: ChatRecreation.self)
      let listening = session.listen { event in
        if case .chatRecreation(let made) = event, made.mediaId == item.id, made.model == model.id { feed.yield(made) }
      }
      defer { session.unlisten(listening) }
      switch try await session.send(API.getChatRecreate(id: String(item.id), model: model.id)) {
      case .ready(let made): written = made
      case .pending: for await made in events { written = made; break }
      }
      try Task.checkCancellation()
      if let problem = written?.error, !problem.isEmpty { throw Refusal(problem) }
    }
    guard done, let written, let prompt = written.prompt else { return nil }
    var draft = Draft()
    draft.parent = item.id
    draft.model = model.id
    draft.prompt = prompt
    draft.negative = written.negative ?? ""
    draft.size = written.size ?? ""
    draft.seconds = kind == .video ? Int((written.seconds ?? 0).rounded()) : 0
    draft.loras = written.loras.map { Draft.Lora(name: $0.name, strength: $0.strength) }
    if referring {
      var picture = item.id
      if item.kind == "video" {
        let made = await session.perform {
          picture = try await session.send(API.postReferenceAssetsFromGallery(body: HttpapiReferenceFormInput(at: 0, mediaId: item.id))).id
        }
        guard made else { return nil }
      }
      draft.fill(ReferenceSlot(role: kind == .video ? .start : .reference, index: 0, title: ""), with: picture)
    }
    return .draft(kind, draft)
  }
}

/// Why a change can't go ahead, in words for a person.
struct Refusal: LocalizedError {
  let errorDescription: String?
  init(_ reason: String) { errorDescription = reason }
}

extension String {
  /// A prompt with a change added: ahead of a video's description of its sound, else at its end.
  func adding(_ change: String) -> String {
    guard let sound = range(of: "\noverall_soundscape:") else { return "\(self), \(change)" }
    return "\(self[..<sound.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)) \(change)\(self[sound.lowerBound...])"
  }
}
