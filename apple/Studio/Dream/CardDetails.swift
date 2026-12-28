import StudioKit
import SwiftUI

/// Why Dream made a card and what can be asked of it, above the shown
/// result's own details.
struct CardDetails: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let entry: DeckEntry
  let original: StoreMedia?
  let open: (StoreMedia) -> Void

  var body: some View {
    if let character = entry.card.character {
      List {
        why
        Section("Appearance") {
          Text(character.appearance).textSelection(.enabled)
          Button(.copy, "Copy Appearance") { session.copy("Appearance", character.appearance) }
        }
        Section {
          EditFirstButton(card: entry.card)
          if let face = entry.card.media.first {
            chats(face)
            Button(.report, StudioAction.report.menuTitle) { router.sheet = .report(face.id) }
          }
        }
      }
    } else if let item = original ?? entry.media {
      DetailsView(item: item) {
        if original == nil {
          why
        }
        Section {
          Button("Open", systemImage: "arrow.up.right") { open(item) }
          if original == nil { asks(item) }
          Button(.report, "Report…") { router.sheet = .report(item.id) }
        }
      }
    } else {
      List {
        why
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
      if entry.media == nil, card.character == nil { LabeledContent("Model", value: dream.model(of: card, nil)) }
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
    chats(item)
    if item.kind == "image", card.format == "single" { VariationsButton(card: card, item: item) }
    SteerButton(card: card, item: item, title: "Steer Dream Toward This")
  }

  @ViewBuilder private func chats(_ item: StoreMedia) -> some View {
    if session.has(plugin: "chat") {
      Menu("Ask Chat", systemImage: StudioAction.chat.symbol) {
        Button("Chat About This") { chat(item) }
        Button("What Would Make It Better?") { chat(item, "What would make this card better?") }
        Button("Why This Card?") { chat(item, "Why did Dream show me this card?") }
      }
    }
  }

  /// Opens a new chat with the card's details and up to four of its pictures, the one shown first.
  private func chat(_ item: StoreMedia, _ question: String = "") {
    let card = entry.card
    let pictures = ([item] + card.media.filter { $0.id != item.id }).filter { $0.kind == "image" }.prefix(4).map(\.id)
    router.open(
      .newChat(ChatStart(text: question, pictures: pictures, file: ("Dream card \(card.id)", card.described), sends: !question.isEmpty)))
  }
}

/// Opens a character card in the wizard, to change before keeping them.
struct EditFirstButton: View {
  @Environment(Router.self) private var router
  let card: DreamCard

  var body: some View {
    Button(.change, "Edit First…") { router.sheet = .character(CharacterStart(character: card.character, card: card.id)) }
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
        session.say(says)
      }
    } label: {
      Label(title, systemImage: done ? "checkmark" : systemImage)
    }
    .disabled(done)
    .sensoryFeedback(.finished, trigger: finished)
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
      "personPassReason": passReason.map(JSONValue.string), "results": .array(results),
    ])
    return (try? JSONEncoder().encode(all)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }
}
