import Foundation
import Observation
import StudioKit

/// The composer's drafts, one for each kind of output, kept on this device until sent or cleared, and
/// what turning one into a run needs.
@Observable
final class Composer {
  var kind: GalleryQuery.Kind {
    willSet { if newValue != kind { settleTyping() } }
    didSet { if kind != oldValue { changed() } }
  }
  private var drafts: [String: Draft]
  /// The last few drafts others took the place of, newest first, to swap back from Recent.
  private var shelf: [String: [Draft]]
  /// What last ran since the app opened, to run once more as it was.
  private(set) var last: HttpapiJobFormInput?
  private(set) var review: Review?
  @ObservationIgnored private var reviewing: Task<Void, Never>?
  /// The draft something replaced, for Undo.
  private(set) var replaced: (kind: GalleryQuery.Kind, draft: Draft, why: String)?
  /// What the assistant is doing.
  private(set) var busy: String?
  private(set) var sending = false
  /// Why the last run was refused, until the draft changes.
  private(set) var failure: String?
  /// How long the draft would take, and wait.
  private(set) var estimate: HttpapiEstimate?
  var uploads = 0
  /// The reference being dragged to another place.
  @ObservationIgnored var dragged: ReferenceSlot?

  @ObservationIgnored unowned let session: Session
  @ObservationIgnored private var asking: Task<Void, Never>?
  @ObservationIgnored private var saving: Task<Void, Never>?
  /// The prompt Enhance wrote and showed, which runs as it reads.
  @ObservationIgnored private var reviewed: String?

  private static let place = URL.applicationSupportDirectory.appending(path: "drafts.json")
  /// The Recent lists cleared but for Undo, each by its field and output.
  var cleared: Set<String> = [] {
    didSet { if keeps { UserDefaults.standard.set(cleared.sorted(), forKey: Self.clearing) } }
  }
  private static let clearing = "clearedRecents"

  /// Drops the drafts of an account no longer used here, whose references name its own items.
  static func forget() {
    try? FileManager.default.removeItem(at: place)
    UserDefaults.standard.removeObject(forKey: clearing)
  }

  static let mostLoras = 8
  private static let taken = "Draft replaced"

  private nonisolated struct Kept: Codable {
    var drafts: [String: Draft] = [:]
    var shelf: [String: [Draft]] = [:]
  }

  /// Whether its drafts stay on this device. Iterate's next step doesn't.
  @ObservationIgnored private let keeps: Bool

  init(session: Session, keeps: Bool = true) {
    self.session = session
    self.keeps = keeps
    let data = keeps ? try? Data(contentsOf: Self.place) : nil
    let kept = data.flatMap { try? JSONDecoder().decode(Kept.self, from: $0) } ?? Kept()
    drafts = kept.drafts
    shelf = kept.shelf
    kind = .image
    cleared = Set(keeps ? UserDefaults.standard.stringArray(forKey: Self.clearing) ?? [] : [])
    // What was cleared as the app closed, before its Undo had passed.
    for place in cleared {
      Task {
        await forgetRecent(place)
        cleared.remove(place)
      }
    }
  }

  func forgetRecent(_ place: String) async {
    let parts = place.split(separator: " ").map(String.init)
    await session.perform { _ = try await session.send(API.deletePrompts(field: parts[0], kind: parts[1])) }
  }

  var draft: Draft {
    get {
      // Read even while one is typed, so what draws the draft hears of its next change.
      let kept = drafts[kind.rawValue] ?? Draft()
      return typed ?? kept
    }
    set {
      let same = newValue == draft
      let now = draft
      if newValue.prompt != now.prompt || newValue.negative != now.negative || newValue.instructions != now.instructions { rewrites += 1 }
      typed = nil
      if drafts[kind.rawValue] ?? Draft() != newValue { drafts[kind.rawValue] = newValue }
      if !same { changed() }
    }
  }

  /// Counts words put in place other than by typing, which their field then shows.
  private(set) var rewrites = 0
  /// The draft as typed. It holds each letter at once, but nothing drawn from the draft hears of it until
  /// something else changes, as redrawing all of Create takes longer than a frame.
  @ObservationIgnored private var typed: Draft?

  func type(_ words: String, in field: WritableKeyPath<Draft, String> = \.prompt) {
    var next = draft
    let before = next[keyPath: field]
    guard words != before else { return }
    next[keyPath: field] = words
    // Whether there are words at all decides what can be done, so that shows at once.
    if words.isEmpty != before.isEmpty || words.allSatisfy(\.isWhitespace) != before.allSatisfy(\.isWhitespace) { return draft = next }
    typed = next
    if field == \.prompt, review != nil { endReview() }
    changed()
  }

  private func settleTyping() {
    guard typed != nil else { return }
    let whole = draft
    typed = nil
    drafts[kind.rawValue] = whole
    changed()
  }

  private func changed() {
    if failure != nil { failure = nil }
    guard keeps else { return }
    saving?.cancel()
    saving = Task {
      guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
      let kept = Kept(drafts: drafts.merging([kind.rawValue: draft]) { $1 }, shelf: shelf)
      let place = Self.place
      await Task.detached(priority: .utility) {
        try? FileManager.default.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(kept).write(to: place, options: .atomic)
      }.value
    }
  }

  /// Puts another draft in place, with Undo for the one it replaces.
  func replace(with next: Draft, in kind: GalleryQuery.Kind? = nil, why: String) {
    if let kind { self.kind = kind }
    guard next != draft else { return }
    if why == Self.taken, draft.prompt != next.prompt { shelve(draft) }
    replaced = draft.isEmpty ? nil : (self.kind, draft, why)
    draft = next
  }

  func undo() {
    guard let replaced else { return }
    kind = replaced.kind
    draft = replaced.draft
    self.replaced = nil
    reviewed = nil
  }

  func settle() {
    settleTyping()
    replaced = nil
  }

  /// Earlier drafts for this output.
  var earlier: [Draft] { shelf[kind.rawValue] ?? [] }

  /// Swaps the draft with one from the shelf, which takes its place there.
  func swap(_ earlier: Draft) {
    let now = draft
    shelf[kind.rawValue]?.removeAll { $0.prompt == earlier.prompt }
    shelve(now)
    draft = earlier
    replaced = nil
  }

  private func shelve(_ old: Draft) {
    guard !old.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
    shelf[kind.rawValue] = Array(([old] + earlier.filter { $0.prompt != old.prompt }).prefix(5))
  }

  // MARK: The model and what it makes

  private var catalogue: Catalogue { session.catalogue }

  var models: [MediaModel] { catalogue.offered(kind, keeping: draft.model) }

  /// The model picked, else Studio's default for the output, else the first ready.
  var model: MediaModel? {
    let list = models
    let standard = kind == .image ? catalogue.work?.imageModel : kind == .video ? catalogue.work?.videoModel : nil
    return list.first { $0.id == draft.model } ?? list.first { $0.id == standard } ?? Catalogue.first(list)
  }

  var caps: QueueCapabilities? { model?.caps }

  /// How many images a run makes. A cloud model makes one unless asked for more, as each is paid for.
  var count: Int {
    let asked = draft.count
    return model?.cloud == true ? min(max(asked, 1), 8) : asked > 0 ? asked : max(catalogue.work?.imageCount ?? 1, 1)
  }

  var mostImages: Int { model?.cloud == true ? 8 : 100 }

  /// The Studio default video length where the model allows it, else 0 for the model's own.
  private var standardSeconds: Int {
    guard let caps, let own = catalogue.work?.videoSeconds else { return 0 }
    return ModelProfile.lengths(caps).choices.contains(own) ? own : 0
  }

  /// The length made unasked.
  var usualSeconds: Int {
    guard kind == .video, let caps else { return 0 }
    return standardSeconds > 0 ? standardSeconds : ModelProfile.lengths(caps).usual
  }

  /// The length a run makes, and 0 where an audio model ends the clip itself.
  var seconds: Int {
    draft.seconds > 0 ? draft.seconds : usualSeconds
  }

  var slots: [ReferenceSlot] { caps?.slots(media: draft.media) ?? [] }

  var editing: Bool {
    guard let caps, caps.kind != "video", caps.edit == true else { return false }
    return !draft.sent(to: caps).isEmpty
  }

  var action: String {
    if kind == .video { return "Generate Video" }
    if kind == .audio { return caps?.audioKind == "music" ? "Generate Music" : "Generate Speech" }
    if editing { return count > 1 ? "Edit · \(count) Images" : "Edit Image" }
    return count > 1 ? "Generate \(count) Images" : "Generate Image"
  }

  /// Why Generate can't run yet, most useful first.
  var blocker: String? {
    guard let model else { return catalogue.loaded ? "No model makes this here." : catalogue.problem ?? "Loading models…" }
    let blank = draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    if kind == .audio {
      if blank { return model.caps.audioKind == "music" ? "Write the lyrics." : "Write the text to speak." }
      if model.caps.instructionsRequired == true, draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return model.caps.audioKind == "music" ? "\(model.name) needs a style." : "\(model.name) needs instructions."
      }
    } else if blank, draft.sent(to: model.caps).isEmpty {
      return "Write a prompt or add a reference."
    }
    if !model.runs { return "\(model.name) \(model.status == .failed ? "failed to start" : "is offline")." }
    if uploads > 0 { return "Wait for the reference upload to finish." }
    if busy != nil { return "Wait for the assistant to finish." }
    return nil
  }

  /// What Change Prompt has been asked for so far.
  var wanted = ""
  /// Words typed to change items, by the items, until they are used.
  @ObservationIgnored var saying: [[Int]: String] = [:]

  // MARK: Opening from elsewhere

  func open(_ start: ComposerStart) async {
    switch start {
    case .blank: return
    case .draft(let kind, let draft): replace(with: draft, in: kind, why: Self.taken)
    case .animate(let id, let words): await open(id) { try await self.animate($0, saying: words) }
    case .edit(let id, let words): await open(id) { try await self.edit($0, saying: words) }
    case .mask(let id, let words): await open(id) { try await self.edit($0, saying: words) }
    case .loras(let id): await open(id) { self.takeLoras(of: $0) }
    case .recreate(let id, let words):
      wanted = words
      await open(id) { self.recreate($0) }
    case .reference(let id, let words):
      await open(id) { try await self.refer(to: $0) }
      if draft.prompt.trimmed.isEmpty, !words.isEmpty { draft.prompt = words }
    case .character(let character):
      await ready()
      kind = .image
      if !holds(character) { toggle(character) }
    }
  }

  private func open(_ id: Int, _ use: (StoreMedia) async throws -> Void) async {
    await session.perform { try await use(try await session.send(API.getMedia(id: id))) }
  }

  private func animate(_ item: StoreMedia, saying words: String) async throws {
    await ready()
    let list = catalogue.offered(.video)
    let chosen = catalogue.preferences?.videoModel ?? catalogue.work?.videoModel
    var next = Draft()
    next.parent = item.id
    if item.kind == "video" {
      // A clip continues on its own model from its last frame.
      let model = list.first { $0.id == item.model && !$0.cloud && $0.runs } ?? list.first { $0.id == chosen } ?? Catalogue.first(list)
      next.model = model?.id ?? ""
      next.prompt = item.prompt
      let frame = try await session.send(
        API.postReferenceAssetsFromGallery(body: HttpapiReferenceFormInput(at: max(0, item.duration - 0.05), mediaId: item.id)))
      next.fill(ReferenceSlot(role: .start, index: 0, title: ""), with: frame.id)
    } else {
      next.model = list.first { $0.id == chosen && $0.caps.startFrame == true }?.id
        ?? Catalogue.first(list.filter { $0.caps.startFrame == true })?.id ?? ""
      next.fill(ReferenceSlot(role: .start, index: 0, title: ""), with: item.shown.id)
    }
    if !words.isEmpty { next.prompt = words }
    replace(with: next, in: .video, why: Self.taken)
  }

  private func edit(_ item: StoreMedia, saying words: String) async throws {
    await ready()
    var next = Draft()
    next.parent = item.id
    if item.kind == "video" {
      next.prompt = words
      let list = catalogue.offered(.video).filter { ($0.caps.videoClips ?? 0) > 0 }
      next.model = (list.first { $0.id == item.model } ?? Catalogue.first(list))?.id ?? ""
      next.media = true
      next.fill(ReferenceSlot(role: .video, index: 0, title: ""), with: item.id)
      replace(with: next, in: .video, why: Self.taken)
      return
    }
    next.prompt = words
    let editors = catalogue.offered(.image).filter { $0.caps.edit == true }
    let family = catalogue.model(item.model)?.family
    let editor =
      editors.first { $0.id == catalogue.preferences?.editModel } ?? Catalogue.first(editors.filter { $0.family == family })
      ?? Catalogue.first(editors)
    next.model = editor?.id ?? ""
    // The source's LoRAs carry over to an editor of its family.
    if let editor, editor.family == family {
      next.loras = item.settings.loras.map { Draft.Lora(name: $0.name, strength: $0.strength, triggers: $0.triggers.isEmpty ? nil : $0.triggers) }
    }
    next.fill(ReferenceSlot(role: .reference, index: 0, title: ""), with: item.shown.id)
    replace(with: next, in: .image, why: Self.taken)
  }

  private func recreate(_ item: StoreMedia) {
    let kind = GalleryQuery.Kind(rawValue: item.kind) ?? .image
    var next = Draft(settings: item.settings, prompt: item.prompt, model: item.model, kind: kind)
    next.parent = item.id
    // A new run, not the same picture again.
    next.seed = nil
    replace(with: next, in: kind, why: Self.taken)
  }

  /// Puts an item's LoRAs in the draft, which keeps the rest of its own.
  private func takeLoras(of item: StoreMedia) {
    kind = item.kind == "video" ? .video : .image
    var next = draft
    let taken = Draft(settings: item.settings, prompt: "", model: item.model, kind: kind).loras
    next.loras = next.loras.filter { lora in !taken.contains { $0.name == lora.name } } + taken
    if caps?.loras != true, let model = models.first(where: { $0.id == item.model }) { next.move(to: model) }
    replace(with: next, why: "LoRAs added")
  }

  /// Adds an item to the first place the draft's model has for it.
  func refer(to item: StoreMedia) async throws {
    let role: ReferenceRole = item.kind == "image" ? (kind == .video ? .start : .reference) : item.kind == "video" ? .video : .song
    try await put(item, in: place(for: item.kind) ?? ReferenceSlot(role: role, index: 0, title: ""))
  }

  /// The first free place for a kind of item, one made for it before one it can stand in for.
  func freePlace(for kind: String) -> ReferenceSlot? {
    let free = slots.filter { draft.reference($0) == nil }
    return free.first { $0.role.kind == kind } ?? free.first { $0.role.takes.contains(kind) }
  }

  private func place(for kind: String) -> ReferenceSlot? {
    freePlace(for: kind) ?? slots.last { $0.role.kind == kind } ?? slots.last { $0.role.takes.contains(kind) }
  }

  /// Puts an item in a place. A video gives a picture's place its last frame.
  func put(_ item: StoreMedia, in slot: ReferenceSlot) async throws {
    guard slot.role.kind == "image", item.kind == "video" else { return draft.fill(slot, with: item.shown.id) }
    let frame = try await session.send(
      API.postReferenceAssetsFromGallery(body: HttpapiReferenceFormInput(at: max(0, item.duration - 0.05), mediaId: item.id)))
    draft.fill(slot, with: frame.id)
  }

  func clearReferences() {
    var next = draft
    (next.references, next.mask) = ([], nil)
    replace(with: next, why: "References cleared")
  }

  /// The model the draft asks for has gone, so another stands in.
  var missesModel: Bool { catalogue.loaded && !draft.model.isEmpty && !models.contains { $0.id == draft.model } }

  // MARK: LoRAs

  var enabledLoras: Int { draft.loras.count(where: \.enabled) }
  var takesLoras: Bool { caps?.loras == true && model?.cloud == false && session.library.usesLoras }
  var loraCrowd: Bool { model.map { catalogue.crowds(draft.loras.filter(\.enabled).map(\.name), on: $0) } ?? false }

  func clearLoras() {
    var next = draft
    next.loras = []
    replace(with: next, why: "LoRAs cleared")
  }

  /// Turns them all on, as far as a run takes, or all off.
  func enableLoras(_ on: Bool) {
    var next = draft
    for at in next.loras.indices { next.loras[at].enabled = on && at < Self.mostLoras }
    draft = next
  }

  /// Puts a LoRA where another was, at its own strength.
  func swap(lora name: String, for lora: LoraInfo) {
    guard let at = draft.loras.firstIndex(where: { $0.name == name }), !draft.loras.contains(where: { $0.name == lora.id }) else { return }
    draft.loras[at] = Draft.Lora(name: lora.id, strength: lora.strength, enabled: draft.loras[at].enabled)
  }

  // MARK: Recent

  func pinPrompt(negative: Bool = false) async {
    let text = negative ? draft.negative : draft.prompt
    guard !text.trimmed.isEmpty else { return }
    await session.perform {
      _ = try await session.send(
        API.postPrompts(field: negative ? "negative" : "prompt", kind: kind.rawValue, body: HttpapiPromptLikeInput(prompt: text)))
      session.say("Prompt Pinned")
    }
  }

  /// Waits a moment for the models, which an app just opened may still be reading.
  private func ready() async {
    for _ in 0..<50 where !catalogue.loaded { try? await Task.sleep(for: .milliseconds(100)) }
  }

  /// Where in its song a video begins, in whole seconds, while it has one.
  var songStart: (now: Int, last: Int, fps: Int)? {
    guard let fps = caps?.length?.fps, fps > 0, draft.reference(ReferenceSlot(role: .song, index: 0, title: "")) != nil else { return nil }
    let frames = Int(fps.rounded())
    let last = max(0, seconds - 1)
    return (min((draft.guideFrame ?? 0) / frames, last), last, frames)
  }

  /// The model a mask is painted for: the draft's where it paints, else the first ready that does.
  var painter: MediaModel? {
    model?.caps.inpaint == true ? model : Catalogue.first(models.filter { $0.caps.inpaint == true && $0.runs })
  }

  /// Keeps a painted mask, on a model that takes one.
  func paint(_ mask: String) {
    if let painter, painter.id != model?.id { draft.move(to: painter) }
    draft.mask = mask
  }

  // MARK: Characters

  /// Puts a character's words and its two best pictures in the draft, or takes them out.
  func toggle(_ character: StoreCharacter) {
    var next = draft
    let words = character.appearance.trimmingCharacters(in: .whitespacesAndNewlines)
    let pictures = [character.face, character.turnaround, character.body, character.angle].compactMap { $0 }.prefix(2)
    let role = ReferenceRole.reference
    if holds(character) {
      next.prompt = next.prompt.replacingOccurrences(of: words, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
      let all = character.pictures.values
      next.references.removeAll { $0.role == role && all.contains($0.item) }
    } else {
      next.prompt = "\(words)\n\n\(next.prompt)".trimmingCharacters(in: .whitespacesAndNewlines)
      if caps?.choosesReferences == true, next.references.isEmpty { next.media = true }
      let taken = Set(next.references.filter { $0.role == role }.map(\.index))
      var free = (0...).lazy.filter { !taken.contains($0) }.makeIterator()
      for id in pictures { next.references.append(Draft.Reference(item: id, role: role, index: free.next()!)) }
    }
    draft = next
  }

  func holds(_ character: StoreCharacter) -> Bool {
    let words = character.appearance.trimmed
    return words.isEmpty ? character.pictures.values.contains(where: holds(picture:)) : draft.prompt.contains(words)
  }

  func holds(picture id: Int) -> Bool { draft.references.contains { $0.role == .reference && $0.item == id } }

  /// Whether every place for a picture is taken.
  var picturesFull: Bool {
    let places = slots.filter { $0.role == .reference }
    return places.allSatisfy { draft.reference($0) != nil }
  }

  /// Adds one of a character's pictures, or takes it out and closes the gap.
  func toggle(picture id: Int) {
    var next = draft
    if holds(picture: id) {
      if next.reference(ReferenceSlot(role: .reference, index: 0, title: ""))?.item == id { next.mask = nil }
      next.references.removeAll { $0.role == .reference && $0.item == id }
      let kept = next.references.indices.filter { next.references[$0].role == .reference }.sorted { next.references[$0].index < next.references[$1].index }
      for (index, at) in kept.enumerated() { next.references[at].index = index }
    } else if let slot = slots.first(where: { $0.role == .reference && draft.reference($0) == nil }) {
      next.fill(slot, with: id)
    }
    draft = next
  }

  /// Why the model works from a character's words alone.
  var charactersNote: String? {
    guard let caps else { return nil }
    if caps.choosesReferences, !draft.media, !draft.references.isEmpty { return "With frames, this model uses their description, not their pictures." }
    let most = caps.kind == "video" ? caps.videoReferences : caps.references
    return (most ?? 0) > 0 ? nil : "This model uses their description, not their pictures."
  }

  // MARK: Enhancing

  static let off = "off"
  static let guides = "guides"
  static let negativeAddOn = "negative"

  struct Level: Identifiable {
    let id: String
    let name: String
    let hint: String
  }

  var levels: [Level] {
    let own = [
      Level(id: Self.off, name: "Off", hint: "Sends as typed."),
      Level(id: "improve:tidy", name: "Tidy", hint: "Cleans up wording, adds nothing."),
      Level(id: "improve:enhance", name: "Enhance", hint: "Makes what's there specific."),
      Level(id: "improve:creative", name: "Creative", hint: "Builds a vivid scene."),
    ]
    return own + styles(modifiers: false).filter { style in !own.contains { $0.id == style.id } }
  }

  var addOns: [Level] {
    [Level(id: Self.guides, name: "Follow Guides", hint: "Follows the model's guide.")]
      + (caps?.negative == true ? [Level(id: Self.negativeAddOn, name: "Negative Prompt", hint: "Writes what to keep out.")] : [])
      + styles(modifiers: true)
  }

  private func styles(modifiers: Bool) -> [Level] {
    (catalogue.templates["improve"] ?? [])
      .filter { ($0.modifier ?? false) == modifiers && $0.unreviewed != true }
      .map { Level(id: $0.id, name: $0.name, hint: $0.description) }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  private static let usualLevel = "improve:enhance"

  /// The level Enhance rewrites the prompt at; one that has gone counts as off.
  var level: String {
    let id = draft.enhance ?? (catalogue.preferences?.enhance).flatMap { $0.isEmpty ? nil : $0 } ?? Self.usualLevel
    return id == Self.off || (catalogue.templates["improve"] ?? []).contains { $0.id == id } ? id : Self.off
  }

  /// The add-ons on: the draft's, the account's, or Studio's own for the level.
  var addOnsOn: [String] {
    let on = draft.addOns ?? catalogue.preferences?.enhanceAddOns
      ?? (level == Self.off ? [Self.guides] : [Self.guides, Self.negativeAddOn, "improve:fix"])
    return on.filter { id in id == Self.guides || id == Self.negativeAddOn || (catalogue.templates["improve"] ?? []).contains { $0.id == id } }
  }

  func toggle(addOn id: String) {
    let on = addOnsOn
    draft.addOns = on.contains(id) ? on.filter { $0 != id } : on + [id]
  }

  var reviewsFirst: Bool { catalogue.preferences?.reviewFirst ?? true }

  private var writes: Bool { level != Self.off || addOnsOn.contains { $0 != Self.guides } }

  // MARK: The assistant

  func stop() {
    asking?.cancel()
    busy = nil
  }

  private func ask(_ status: String, _ work: @escaping () async throws -> Void) {
    asking?.cancel()
    busy = status
    asking = Task {
      await session.perform(work)
      if !Task.isCancelled { busy = nil }
    }
  }

  private func input(_ action: String) -> ChatAssistantInputInput {
    var input = ChatAssistantInputInput(action: action, model: catalogue.writer)
    input.generationModel = model?.id
    input.prompt = draft.prompt
    input.loras = draft.loras.filter(\.enabled).map(\.name)
    input.referenceIds = pictures
    return input
  }

  /// The pictures the model is sent, for a writer to look at.
  private var pictures: [Int] { caps.map { draft.sent(to: $0).filter { $0.role.kind == "image" }.map(\.item) } ?? [] }

  /// The change templates that suit the draft.
  var changes: [LibraryTemplate] {
    guard kind != .audio else { return [] }
    let mode = pictures.isEmpty ? "recreate" : "edit"
    return (catalogue.templates["change"] ?? []).filter { $0.unreviewed != true && ($0.actions.isEmpty || $0.actions.contains(mode)) }
  }

  func change(_ words: String? = nil, template: String? = nil) {
    var body = input("ask-change")
    body.change = words
    body.templateId = template
    if kind != .video { body.mode = pictures.isEmpty ? .recreate : .edit }
    ask("Changing Prompt…") { [self] in
      let out = try await session.send(API.postChatAssistant(body: body))
      let read = reviewed == draft.prompt
      var next = draft
      if let text = out.patch["prompt"]?.text { next.prompt = text }
      if let text = out.patch["negative_prompt"]?.text { next.negative = text }
      if let seed = out.patch["seed"]?.number { next.seed = UInt64(seed) }
      if let sampler = out.patch["sampler"]?.text { next.sampler = sampler }
      replace(with: next, why: "Prompt changed")
      // One asked for without a review runs at once, as Enhance does.
      if !reviewsFirst, keeps {
        reviewed = next.prompt
        busy = nil
        _ = await generate(reviewing: false)
      } else if read {
        reviewed = next.prompt
        review(next.prompt)
      }
    }
  }

  /// Adds the LoRAs the assistant thinks suit the prompt.
  func suggestLoras() {
    let body = input("loras")
    ask("Finding LoRAs…") { [self] in
      let picks = try await session.send(API.postChatAssistant(body: body)).loras
      let room = max(0, Self.mostLoras - draft.loras.filter(\.enabled).count)
      let fresh = picks.filter { pick in !draft.loras.contains { $0.name == pick.name } }.prefix(room)
      guard !fresh.isEmpty else {
        session.say("No New LoRAs Fit This Prompt")
        return
      }
      var next = draft
      next.loras += fresh.map { Draft.Lora(name: $0.name, strength: $0.strength) }
      replace(with: next, why: fresh.count == 1 ? "LoRA added" : "LoRAs added")
    }
  }

  func writeNegative() {
    let body = input("negative")
    ask("Writing Negative…") { [self] in
      guard let text = try await session.send(API.postChatAssistant(body: body)).text else { return }
      var next = draft
      next.negative = text.trimmingCharacters(in: .whitespacesAndNewlines)
      replace(with: next, why: "Negative prompt written")
    }
  }

  /// Rewrites the prompt at the level chosen and shows it, with Undo.
  func enhanceNow() {
    ask("Enhancing Prompt…") { [self] in try await enhance() }
  }

  private func enhance() async throws {
    var body = input("rewrite")
    body.templateId = level == Self.off ? Self.usualLevel : level
    body.addOns = addOnsOn.filter { $0 != Self.negativeAddOn || (caps?.negative == true && draft.negative.isEmpty) }
    let out = try await session.send(API.postChatAssistant(body: body))
    guard let text = out.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
    var next = draft
    next.prompt = text
    if let negative = out.negative, !negative.isEmpty { next.negative = negative }
    replace(with: next, why: "Prompt enhanced")
    reviewed = text
    if catalogue.preferences?.reviewFirst ?? true { review(text) }
  }

  /// What the assistant would still do to a prompt it wrote, offered beneath it.
  struct Review {
    let prompt: String
    var changes: [ChatNextStep] = []
    var loras: [ChatLoraPick] = []
    var reading = 2
  }

  /// Reads changes and LoRAs that suit the prompt, holding nothing up; either failing just offers less.
  private func review(_ prompt: String) {
    reviewing?.cancel()
    review = Review(prompt: prompt)
    let (changes, loras, fits) = (input("suggest"), input("loras"), caps?.loras == true ? model?.id : nil)
    reviewing = Task {
      async let steps = (try? await session.send(API.postChatAssistant(body: changes)))?.steps ?? []
      var picks: [ChatLoraPick] = []
      if let fits, let usable = try? await catalogue.loras(for: fits), draft.loras.count < usable.count {
        picks = ((try? await session.send(API.postChatAssistant(body: loras)))?.loras ?? []).filter { usable.contains($0.name) }
      }
      guard !Task.isCancelled else { return }
      review?.loras = picks
      review?.reading -= 1
      let written = await steps
      guard !Task.isCancelled else { return }
      review?.changes = written
      review?.reading -= 1
    }
  }

  func endReview() {
    reviewing?.cancel()
    review = nil
  }

  func toggle(lora pick: ChatLoraPick) {
    if draft.loras.contains(where: { $0.name == pick.name }) {
      draft.loras.removeAll { $0.name == pick.name }
    } else if draft.loras.filter(\.enabled).count < Self.mostLoras {
      draft.loras.append(Draft.Lora(name: pick.name, strength: pick.strength))
    }
  }

  /// Prompt ideas for an empty prompt, from Taste, or changes for a written one.
  func suggestions(besides offered: [String]) async throws -> [(label: String, brief: String, text: String)] {
    if draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      guard session.has(plugin: "taste") else { return [] }
      let body = TastePromptsFormInput(
        generationModel: model?.id, model: catalogue.writer, offered: offered, referenceIds: pictures)
      return try await session.send(API.postTastePrompts(body: body)).ideas.map { ($0.label, $0.brief ?? "", $0.prompt) }
    }
    var body = input("suggest")
    body.offered = offered
    return try await session.send(API.postChatAssistant(body: body)).steps.map { ($0.label, $0.brief ?? "", $0.request) }
  }

  // MARK: Running

  private func job() async throws -> HttpapiJobFormInput? {
    guard let model else { return nil }
    var draft = draft
    if !session.library.usesLoras { draft.loras = [] }
    if model.caps.loras == true, draft.loras.contains(where: \.enabled) {
      // LoRAs the model can't use stay in the draft, for one that can.
      let fit = try await catalogue.loras(for: model.id)
      draft.loras.removeAll { !fit.contains($0.name) }
    }
    draft.enhance = level
    draft.addOns = addOnsOn
    if reviewed == draft.prompt || !catalogue.writes {
      draft.enhance = Self.off
      draft.addOns = addOnsOn.filter { $0 == Self.guides }
    }
    if draft.upscale {
      draft.upscaleModel = draft.upscaleModel ?? catalogue.preferences?.upscaleEngine ?? catalogue.upscalers.first?.id
      draft.upscaleSize = draft.upscaleSize ?? UpscaleSize(catalogue.preferences?.upscaleSize).key
    }
    let request = draft.request(on: model, count: count, seconds: draft.seconds > 0 ? draft.seconds : standardSeconds)
    return HttpapiJobFormInput(
      action: draft.parent == nil ? nil : "recreate", kind: kind.rawValue, model: model.id, parentId: draft.parent,
      provider: model.provider, request: request)
  }

  /// Queues the draft. With Check Prompt First on, the enhanced prompt shows first and the next run sends it.
  func generate(reviewing: Bool = true) async -> Bool {
    guard !sending, blocker == nil else { return false }
    sending = true
    failure = nil
    defer { sending = false }
    do {
      if reviewing, reviewsFirst, catalogue.writes, writes, reviewed != draft.prompt, kind != .audio {
        busy = "Enhancing Prompt…"
        defer { busy = nil }
        try await enhance()
        return false
      }
      guard let job = try await job() else { return false }
      try await run(job)
      replaced = nil
      if let failed = draft.replaces {
        draft.replaces = nil
        if session.queue[failed]?.failed == true { session.queue.cancel(failed) }
      }
      return true
    } catch is CancellationError {
      return false
    } catch {
      failure = error.localizedDescription
      return false
    }
  }

  /// Runs what last ran once more, whatever the draft holds by now.
  func again() async {
    guard !sending, let last else { return }
    sending = true
    defer { sending = false }
    await session.perform { try await run(last) }
  }

  private func run(_ job: HttpapiJobFormInput) async throws {
    let made = try await session.send(API.postJobs(body: job))
    last = job
    let count = job.request.count ?? 1
    session.began(
      job.kind == "image" ? (count > 1 ? "Making \(count) Images" : "Making an Image") : job.kind == "video" ? "Making a Video" : "Making Audio",
      [made])
  }

  /// What an estimate depends on, so it is asked for again only when that changes.
  var estimated: [String] {
    [model?.id ?? "", draft.size, String(count), String(seconds), String(draft.steps ?? 0), String(slots.count), String(blocker == nil)]
  }

  func readEstimate() async {
    guard blocker == nil, (try? await Task.sleep(for: .milliseconds(400))) != nil, let job = try? await job() else {
      estimate = nil
      return
    }
    if let next = try? await session.send(API.postEstimate(body: job)) { estimate = next }
  }
}
