import CoreGraphics
import Foundation
import ImageIO
import Observation
import StudioKit

/// The character being made or edited. It outlives its sheet, so its pictures keep coming while the
/// sheet is closed; Cancel and saving end it.
@Observable
final class CharacterMaker {
  var making: Making?
  private(set) var cards: PromptsCharacterCards?
  /// The jobs making its pictures, and how each looks so far.
  private(set) var jobs: [Int: StoreJob] = [:]
  private(set) var previews: [Int: CGImage] = [:]
  private(set) var writing = false
  private(set) var saving = false
  private(set) var nameTaken = false

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var listening: UUID?
  @ObservationIgnored private var building = false
  /// The start the current appearance was written from, so changing it alone writes another.
  @ObservationIgnored private var written: (from: String, text: String)?
  /// What arrived about jobs while Studio was still answering which they are.
  @ObservationIgnored private var early: [Int: StoreJob] = [:]

  init(session: Session) { self.session = session }

  private var catalogue: Catalogue { session.catalogue }
  var writes: Bool { catalogue.writes }

  /// Start is what the text model writes from, so without one it goes straight to Details.
  var steps: [Making.Step] { writes && making?.id == nil ? Making.Step.allCases : [.details, .pictures] }
  var step: Making.Step { making.map { steps.contains($0.step) ? $0.step : .details } ?? .details }

  // MARK: Opening & ending

  /// Starts on what was asked for; the same one left unfinished stays as it was.
  func begin(_ start: CharacterStart) {
    if listening == nil { listening = session.listen { [weak self] in self?.receive($0) } }
    if cards == nil { Task { await readCards() } }
    nameTaken = false
    if let making, making.id == start.character?.id, start.source == nil || making.source == start.source,
      start.build == nil || making.words == start.build
    {
      return
    }
    var next = start.character.map(Making.init) ?? Making()
    if start.character == nil {
      next.start(from: start.source)
      next.words = start.build ?? ""
      if start.build != nil { next.step = .pictures }
    }
    making = next
    (jobs, previews, early, written) = ([:], [:], [:], nil)
    writing = false
    building = start.build != nil
    build()
  }

  /// Drops what was made; the pictures stay in the gallery.
  func end() {
    making = nil
    (jobs, previews, early, written) = ([:], [:], [:], nil)
    if let listening { session.unlisten(listening) }
    listening = nil
  }

  private func readCards() async {
    await session.perform { cards = try await session.send(API.getCharactersCards()) }
    build()
    advance()
  }

  /// Makes a character asked for by description alone, once the models are known.
  private func build() {
    guard building, cards != nil, !usable.isEmpty else { return }
    building = false
    // Without a text model the description itself is the appearance.
    if !writes { making?.appearance = making?.words ?? "" }
    makeEverything()
  }

  // MARK: Writing

  func go(to step: Making.Step) {
    guard var now = making, now.step != step else { return }
    let was = self.step
    let stale = now.appearance.trimmed.isEmpty || (now.appearance == written?.text && written?.from != start(now))
    now.step = step
    making = now
    guard was == .start, now.given, stale, !writing, writes else { return }
    Task { await writeFromStart(now) }
  }

  /// Writes the appearance, then makes every picture.
  func makeEverything() {
    guard var now = making else { return }
    let kept = !now.appearance.trimmed.isEmpty && (now.appearance != written?.text || written?.from == start(now))
    now.step = .pictures
    making = now
    guard writes, now.given, !kept else { return makeAll() }
    Task {
      if await writeFromStart(now), making?.run == now.run { makeAll() }
    }
  }

  private func start(_ making: Making) -> String { "\(making.source ?? 0):\(making.words.trimmed)" }

  @discardableResult private func writeFromStart(_ now: Making) async -> Bool {
    // An appearance written from the last start isn't the person's own, so it isn't kept.
    making?.appearance = ""
    var from = now
    from.appearance = ""
    guard let text = await write(from) else { return false }
    if making?.appearance.isEmpty == true {
      making?.appearance = text
      written = (start(now), text)
    }
    return true
  }

  /// Writes or improves the appearance from everything known of them.
  func improve() async {
    guard let now = making, let text = await write(now) else { return }
    making?.appearance = text
  }

  private func write(_ now: Making) async -> String? {
    writing = true
    defer { if making?.run == now.run { writing = false } }
    var pictures: [Int] = []
    for id in [now.source] + CharacterRole.allCases.map({ now.pictures[$0] }) {
      if let id, !pictures.contains(id) { pictures.append(id) }
    }
    let (name, appearance) = (now.name.trimmed, now.appearance.trimmed)
    let words = [
      now.words.trimmed, name.isEmpty ? "" : "Name: \(name)",
      appearance.isEmpty ? "" : "Current appearance, to improve: \(appearance)",
    ].filter { !$0.isEmpty }.joined(separator: "\n")
    var text: String?
    await session.perform {
      let said = try await session.send(
        API.postChatAssistant(
          body: ChatAssistantInputInput(
            action: "character", model: catalogue.writer, prompt: words, referenceIds: pictures)))
      // Another character may be open by now, and a name typed meanwhile stays.
      guard making?.run == now.run else { return }
      if making?.name.trimmed.isEmpty == true { making?.name = said.name ?? "" }
      text = said.text ?? ""
    }
    return text
  }

  // MARK: Making pictures

  /// The image models that can make them now.
  var usable: [MediaModel] { catalogue.offered(.image, keeping: making?.model ?? "").filter(\.runs) }

  private func takesPictures(_ model: MediaModel) -> Bool { model.caps.edit == true || (model.caps.references ?? 0) > 0 }

  private func card(_ role: CharacterRole) -> PromptsCard? { cards?.cards.first { $0.role == role.rawValue } }

  /// What makes a picture now: the model picked where it can, else an editor from a picture of them,
  /// else one that draws from their appearance.
  private func model(for role: CharacterRole) -> MediaModel? {
    guard let making, card(role) != nil else { return nil }
    let usable = usable
    let picked = usable.first { $0.id == making.model }
    let maker = usable.first { $0.id == catalogue.work?.imageModel } ?? Catalogue.first(usable)
    let written = making.appearance.trimmed.isEmpty ? nil : picked ?? maker
    if making.sources(for: role).isEmpty { return written }
    if let picked, takesPictures(picked) { return picked }
    let editors = usable.filter { $0.caps.edit == true }
    return editors.first { $0.id == catalogue.preferences?.editModel } ?? Catalogue.first(editors)
      ?? usable.first(where: takesPictures) ?? written
  }

  func can(_ role: CharacterRole) -> Bool { model(for: role) != nil }

  func job(_ role: CharacterRole) -> StoreJob? { making?.jobs[role].flatMap { jobs[$0] } }

  func running(_ role: CharacterRole) -> Bool {
    making?.jobs[role] != nil && !["failed", "done", "cancelled"].contains(job(role)?.status ?? "")
  }

  var busy: Bool { CharacterRole.allCases.contains(where: running) }

  var missing: [CharacterRole] {
    guard let making else { return [] }
    return CharacterRole.allCases.filter {
      making.pictures[$0] == nil && !making.queue.contains($0) && !running($0) && can($0)
    }
  }

  /// Makes every missing picture, each from those before it.
  func makeAll() {
    let next = missing
    making?.queue += next
    advance()
  }

  private func advance() {
    for role in making?.nextUp(running: running) ?? [] {
      if can(role) { make(role) } else { making?.track(role, nil) }
    }
  }

  func make(_ role: CharacterRole) {
    guard let now = making, let model = model(for: role), let card = card(role), let cards else { return }
    let sources = takesPictures(model) ? Array(now.sources(for: role).prefix(max(model.caps.references ?? 0, 1))) : []
    making?.track(role, 0)
    let request = StoreJobInputInput(
      count: 1, enhance: "off", enhanceAddOns: [],
      prompt: [now.appearance.trimmed, sources.isEmpty ? "" : cards.keep, card.prompt].filter { !$0.isEmpty }.joined(separator: "\n\n"),
      references: sources.isEmpty ? nil : sources.map { StoreReferenceInput(id: $0, role: ReferenceRole.reference.rawValue) },
      size: ModelProfile.size(card.aspect, pixels: ModelProfile.usualPixels(model.caps), model.caps))
    let name = now.name.trimmed
    Task {
      let made = await session.perform {
        let job = try await session.send(
          API.postJobs(
            body: HttpapiJobFormInput(
              action: sources.isEmpty ? nil : "edit", kind: "image", model: model.id, parentId: sources.first,
              provider: model.provider, request: request, run: now.run, title: name.isEmpty ? "New Character" : name)))
        guard making?.run == now.run else { return }
        making?.track(role, job.id)
        settle(early[job.id] ?? job)
        if making?.jobs.values.contains(0) == false { early = [:] }
      }
      if !made, making?.run == now.run { making?.track(role, nil) }
    }
  }

  func stop(_ role: CharacterRole) async {
    guard let id = making?.jobs[role], id > 0 else { return }
    await session.perform { settle(try await session.send(API.deleteJobs(id: id))) }
  }

  /// A finished picture takes its place; a stopped one leaves what was there.
  private func settle(_ job: StoreJob) {
    guard let role = making?.jobs.first(where: { $0.value == job.id })?.key else { return }
    jobs[job.id] = job
    switch job.status {
    case "done":
      if let made = job.results.first?.id { making?.place(role, made) } else { making?.track(role, nil) }
      previews[job.id] = nil
    case "cancelled":
      making?.track(role, nil)
      previews[job.id] = nil
    default: break
    }
    advance()
  }

  private func receive(_ event: StudioEvent) {
    switch event {
    case .jobQueued(let job), .jobProgress(let job), .jobDone(let job), .jobFailed(let job), .jobFallback(let job),
      .jobCancelled(let job), .jobCancelling(let job):
      if making?.jobs.values.contains(0) == true { early[job.id] = job }
      settle(job)
    case .jobPartial(let partial):
      // /api/jobs/12/previews/0
      let parts = partial.url.split(separator: "/")
      if parts.count > 3, let id = Int(parts[2]), jobs[id] != nil, partial.index == 0 { preview(id) }
    case .mediaDeleted(let gone): making?.forget(gone.id)
    case .galleryPurged(let gone): gone.ids.forEach { making?.forget($0) }
    case .reset:
      for id in making?.jobs.values ?? [:].values where id > 0 {
        Task { if let job = try? await session.send(API.getJobs(id: id)) { settle(job) } }
      }
    default: break
    }
  }

  private func preview(_ id: Int) {
    Task {
      guard let data = try? await session.send(API.getJobsPreviews(id: String(id), index: "0")),
        let image = await Self.decode(data), jobs[id]?.status != "done"
      else { return }
      previews[id] = image
    }
  }

  @concurrent private static func decode(_ data: Data) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: 512,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }

  // MARK: Pictures from elsewhere

  /// Uses a picture as it is, and a video's last frame.
  func use(_ item: StoreMedia, for role: CharacterRole?) async {
    await session.perform {
      let id =
        item.kind == "video"
        ? try await session.send(
          API.postReferenceAssetsFromGallery(body: HttpapiReferenceFormInput(at: max(0, item.duration - 0.1), mediaId: item.id))
        ).id : item.id
      put(id, for: role)
    }
  }

  func upload(_ file: URL, for role: CharacterRole?) async {
    await session.perform {
      let held = file.startAccessingSecurityScopedResource()
      defer { if held { file.stopAccessingSecurityScopedResource() } }
      let result = try await session.send(API.postReferenceAssetsUpload(files: [UploadFile(file)])).first
      if let picture = result?.media, picture.kind == "image" {
        put(picture.id, for: role)
      } else {
        session.problem = result?.error ?? "Couldn't add the picture."
      }
    }
  }

  private func put(_ id: Int, for role: CharacterRole?) {
    if let role { making?.place(role, id) } else { making?.start(from: id) }
  }

  // MARK: Saving

  func nameChanged() { nameTaken = false }

  /// Saves the character and ends the making of it, or says why it couldn't.
  func save() async -> StoreCharacter? {
    guard let now = making, now.complete else { return nil }
    saving = true
    defer { saving = false }
    let (name, appearance, pictures) = (now.name.trimmed, now.appearance.trimmed, now.pictures)
    do {
      let saved: StoreCharacter
      if let id = now.id {
        let body = HttpapiCharacterFormInput(
          angle: pictures[.angle], appearance: appearance, body: pictures[.body], expressions: pictures[.expressions],
          face: pictures[.face], name: name, scene: pictures[.scene], turnaround: pictures[.turnaround])
        saved = try await session.send(API.putCharacters(id: id, body: body))
      } else {
        let body = HttpapiCharacterFieldsInput(
          angle: pictures[.angle], appearance: appearance, body: pictures[.body], expressions: pictures[.expressions],
          face: pictures[.face], name: name, scene: pictures[.scene], turnaround: pictures[.turnaround])
        saved = try await session.send(API.postCharacters(body: body))
      }
      session.tell(.characterSaved(saved))
      end()
      return saved
    } catch StudioError.refused(status: 409, _, _) {
      nameTaken = true
      making?.step = .details
    } catch is CancellationError {
    } catch {
      session.problem = error.localizedDescription
    }
    return nil
  }
}

/// What the character wizard opens on: a saved character to change, or a new one, from a picture when
/// given or made whole from a description. One left unfinished opens as it was.
struct CharacterStart: Hashable {
  var character: StoreCharacter?
  var source: Int?
  var build: String?
}
