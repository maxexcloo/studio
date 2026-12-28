import StudioKit
import SwiftUI

/// Why Dream made a card, notes for it to learn from, and what can be asked of it, above the shown
/// result's own details.
struct CardDetails: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let entry: DeckEntry
  let original: StoreMedia?
  let open: (StoreMedia) -> Void

  var body: some View {
    if let item = original ?? entry.media {
      DetailsView(item: item) {
        if original == nil {
          why
          CardNotes(card: entry.card)
        }
        Section {
          Button("Open", systemImage: "arrow.up.right") { open(item) }
          if original == nil { asks(item) }
          Button("Report…", systemImage: "flag") { router.sheet = .report(item.id) }
        }
      }
    } else {
      List {
        why
        CardNotes(card: entry.card)
        if !entry.card.prompt.isEmpty { Section("Prompt") { Text(entry.card.prompt).textSelection(.enabled) } }
      }
    }
  }

  private var why: some View {
    let card = entry.card, dream = session.dream
    return Section("Why Dream Made This") {
      if !card.reason.isEmpty { Text(card.reason) }
      LabeledContent("Source", value: card.sourceLabel)
      if card.sourceId == nil {
        let likes = card.inputs.fields["likes"]?.list.compactMap(\.text) ?? []
        if !likes.isEmpty { LabeledContent("Drawn From", value: likes.joined(separator: " · ")) }
      }
      if card.error != nil { LabeledContent("Failed", value: "Couldn't make every result.") }
      if entry.media == nil { LabeledContent("Model", value: dream.model(of: card, nil)) }
      if card.status == "decided", let reason = card.passReason.flatMap(DislikeReason.init) {
        LabeledContent("Set Aside", value: reason.title)
      }
      if let styles = card.inputs.fields["styles"]?.text, !styles.isEmpty { LabeledContent("Styles", value: styles) }
      if let review { LabeledContent("Dream's Review", value: review) }
      if let id = card.sourceId {
        Button("Drawn From", systemImage: "photo") { router.open(.item(ItemRoute(id: id))) }
      }
      if let project = dream.project(card.projectId) {
        Button(project.name, systemImage: "folder") { router.open(.dreamProject(project.id)) }
      }
      if ["explore", "taste"].contains(card.source), dream.tastes {
        Button("Open Taste", systemImage: "sparkles") { router.open(.taste) }
      }
    }
  }

  private var review: String? {
    guard let choice = entry.card.choices.first(where: { $0.mediaId == entry.media?.id }), let score = choice.aiScore else { return nil }
    return ["\(score)/10", choice.aiNote ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  // MARK: Asking

  @ViewBuilder private func asks(_ item: StoreMedia) -> some View {
    let card = entry.card
    if session.has(plugin: "chat") {
      Menu("Ask Chat", systemImage: "bubble.left") {
        Button("Chat About This") { chat(item) }
        Button("What Would Make It Better?") { chat(item, "What would make this card better?") }
        Button("Why This Card?") { chat(item, "Why did Dream show me this card?") }
      }
    }
    if item.kind == "image", card.format == "single" { VariationsButton(card: card, item: item) }
    SteerButton(card: card, item: item, title: "Steer Dream Toward This")
  }

  /// Opens a new chat with the card's details and up to four of its pictures, the one shown first.
  private func chat(_ item: StoreMedia, _ question: String = "") {
    let card = entry.card
    let pictures = ([item] + card.media.filter { $0.id != item.id }).filter { $0.kind == "image" }.prefix(4).map(\.id)
    router.open(
      .newChat(ChatStart(text: question, pictures: pictures, file: ("Dream card \(card.id)", card.described), sends: !question.isEmpty)))
  }
}

struct SteerButton: View {
  @Environment(Session.self) private var session
  let card: DreamCard
  let item: StoreMedia
  let title: String

  var body: some View {
    Once(title, systemImage: "sparkles", for: item.id, says: "Dream Will Make More Like This") {
      _ = try await session.send(API.postDreamCardsMore(id: card.id, body: DreamMemberFormInput(mediaId: item.id)))
    }
  }
}

struct VariationsButton: View {
  @Environment(Session.self) private var session
  let card: DreamCard
  let item: StoreMedia

  var body: some View {
    Once("4 Variations", systemImage: "square.stack", for: item.id, says: "4 Variations on the Way") {
      _ = try await session.send(API.postDreamCardsVariations(id: card.id, body: DreamVariationsFormInput(count: 4, mediaId: item.id)))
    }
  }
}

/// A button that says it was done for an item, and can't be pressed twice for it.
private struct Once: View {
  @Environment(Session.self) private var session
  let title: String
  let systemImage: String
  let item: Int
  /// Said once done, as a menu closes over its tick.
  let says: String
  let action: () async throws -> Void
  @State private var finished: Set<Int> = []

  private var done: Bool { finished.contains(item) }

  init(_ title: String, systemImage: String, for item: Int, says: String, action: @escaping () async throws -> Void) {
    (self.title, self.systemImage, self.item, self.says, self.action) = (title, systemImage, item, says, action)
  }

  var body: some View {
    AsyncButton {
      if await session.perform(action) {
        finished.insert(item)
        session.mention(says)
      }
    } label: {
      Label(title, systemImage: done ? "checkmark" : systemImage)
    }
    .disabled(done)
    .sensoryFeedback(.success, trigger: finished)
  }
}

extension DreamCard {
  /// What Chat learns of a card, in names that describe it to the model.
  fileprivate var described: String {
    func known(_ fields: [String: JSONValue?]) -> JSONValue { .object(fields.compactMapValues { $0 }) }
    let results = jobs.flatMap { job in
      job.media.map { item in
        let choice = choices.first { $0.mediaId == item.id }
        return known([
          "mediaId": .number(Double(item.id)), "kind": .string(item.kind), "model": .string(job.model),
          "personChoice": choice?.choice.map(JSONValue.string), "dreamReviewScore": choice?.aiScore.map { .number(Double($0)) },
          "dreamReviewNote": choice?.aiNote.map(JSONValue.string),
        ])
      }
    }
    let all = known([
      "dreamCard": .number(Double(id)), "kind": .string(kind), "format": .string(format), "ideaSource": .string(source),
      "comparisonQuestion": question.map(JSONValue.string), "prompt": .string(prompt), "whyShown": .string(reason),
      "howItWasMade": inputs, "dreamProject": projectId.map { .number(Double($0)) }, "personVerdict": verdict.map(JSONValue.string),
      "personPassReason": passReason.map(JSONValue.string), "personNotes": notes.map(JSONValue.string), "results": .array(results),
    ])
    return (try? JSONEncoder().encode(all)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }
}

/// Notes on a card, saved as they are written.
private struct CardNotes: View {
  @Environment(Session.self) private var session
  let card: DreamCard
  @State private var text: String
  @State private var saved: String

  init(card: DreamCard) {
    self.card = card
    _text = State(initialValue: card.notes ?? "")
    _saved = State(initialValue: card.notes ?? "")
  }

  var body: some View {
    Section("Card Notes") {
      TextField("Card Notes", text: $text, prompt: Text("Tell Dream what to change next time"), axis: .vertical)
        .labelsHidden()
        .accessibilityLabel("Card Notes")
        .lineLimit(2...8)
    }
    .task(id: text) {
      guard (try? await Task.sleep(for: .milliseconds(600))) != nil else { return }
      // Its own task, as leaving or typing on would stop one already on its way.
      Task { await save() }
    }
    // Leaving before the pause is up still keeps what was written.
    .onDisappear { Task { await save() } }
  }

  private func save() async {
    let (text, before) = (text, saved)
    guard text != before else { return }
    saved = text
    let sent = await session.perform { _ = try await session.send(API.putDreamCardsNotes(id: card.id, body: DreamNoteFormInput(text: text))) }
    if !sent, saved == text { saved = before }
  }
}
