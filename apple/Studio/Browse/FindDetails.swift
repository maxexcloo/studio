import StudioKit
import SwiftUI

/// Everything about a find beside its picture.
struct FindDetails: View {
  let find: Find
  var index = 0

  var body: some View {
    List {
      switch find {
      case .media(let item): CivitaiDetails(item: item).id(item.id)
      case .post(let post): PostDetails(post: post, index: index).id(post.id)
      case .model(let model): Section { Text(model.name).font(.headline) }
      }
    }
    .scrollDismissesKeyboard(.immediately)
    #if os(iOS)
      .listStyle(.insetGrouped)
    #endif
  }
}

/// Named values under a heading, which goes when none is known.
struct FactRows<Extra: View>: View {
  let title: String
  let facts: [(name: String, value: String?)]
  @ViewBuilder var extra: Extra

  var body: some View {
    let known = facts.compactMap { fact in fact.value.flatMap { $0.isEmpty ? nil : (name: fact.name, value: $0) } }
    if !known.isEmpty || Extra.self != EmptyView.self {
      Section(title) {
        ForEach(known, id: \.name) { LabeledContent($0.name, value: $0.value).textSelection(.enabled) }
        extra
      }
    }
  }
}

extension FactRows where Extra == EmptyView {
  init(_ title: String, _ facts: [(name: String, value: String?)]) { self.init(title: title, facts: facts) {} }
}

/// A prompt to read and copy, and what it asks to leave out.
struct PromptRows: View {
  @Environment(Session.self) private var session
  let prompt: String
  var negative: String?

  var body: some View {
    Section("Prompt") {
      LongText(text: AttributedString(prompt))
      Button(.copy, "Copy Prompt") { session.copy("Prompt", prompt) }
    }
    if let negative, !negative.isEmpty { Section("Negative Prompt") { LongText(text: AttributedString(negative)) } }
  }
}

/// Text that folds when it runs long.
struct LongText: View {
  let text: AttributedString
  var lines = 8

  @State private var open = false

  var body: some View {
    let long = text.characters.count > lines * 60
    Text(text).lineLimit(open || !long ? nil : lines).textSelection(.enabled)
    if long { Button(open ? "Show Less" : "Show More") { withAnimation { open.toggle() } } }
  }
}

/// A row that leads somewhere, named with where.
struct FactLink: View {
  let name: String
  let value: String
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      LabeledContent(name) {
        HStack(spacing: 4) {
          Text(value)
          Image(systemName: "chevron.forward").font(.caption2.bold()).foregroundStyle(.tertiary).accessibilityHidden(true)
        }
      }
    }
    .foregroundStyle(.primary)
  }
}

/// A comment, set in under what it answers.
struct CommentRow<Extra: View>: View {
  let author: String
  let created: Int
  let depth: Int
  var score: (count: Int, symbol: String, name: String)?
  var original = false
  let text: AttributedString
  @ViewBuilder var extra: Extra

  var body: some View {
    HStack(spacing: 10) {
      if depth > 0 { Capsule().fill(.quaternary).frame(width: 2) }
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(author).fontWeight(.medium).lineLimit(1)
          if original { Text("OP").fontWeight(.bold).foregroundStyle(.secondary) }
          Text(Date(timeIntervalSince1970: Double(created)), format: .relative(presentation: .named))
          if let score {
            Text("\(Image(systemName: score.symbol)) \(score.count.formatted(.number.notation(.compactName)))")
              .accessibilityLabel("\(score.count) \(score.name)")
          }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        Text(text).font(.subheadline).textSelection(.enabled)
        extra
      }
    }
    .padding(.leading, Double(min(depth, 5)) * 12)
    .accessibilityElement(children: .combine)
  }
}
