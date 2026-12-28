import StudioKit
import SwiftUI

extension ItemMenuRows {
  /// What a chat leaves out of an item's menu: itself, and New Character…, whose own here can keep them in the chat.
  static let inChat: Set<String> = ["Chat About This", "New Character…"]
}

/// What can be done with one of a card's results, in view beneath them; everything else is under More.
struct ResultActions<Rows: View>: View {
  @Environment(ChatStore.self) private var store
  @Environment(\.messageWidth) private var messageWidth
  let id: Int?
  let all: [Int]
  /// The card's own rows, which More starts with.
  @ViewBuilder let rows: Rows

  var body: some View {
    let item = id.map(store.work.item)
    Group {
      if let item, let media = item.media, !item.gone {
        ItemActions(item: media, all: all, rows: rows)
      } else {
        Menu("More", systemImage: "ellipsis") { rows }.labelStyle(.iconOnly).padding(.leading, -8)
      }
    }
    .buttonStyle(MessageButton()).menuStyle(.button).menuIndicator(.hidden)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Result Actions")
  }
}

private struct ItemActions<Rows: View>: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(ChatStore.self) private var store
  @Environment(ThreadSheets.self) private var sheets
  @Environment(\.messageWidth) private var messageWidth
  let item: StoreMedia
  let all: [Int]
  let rows: Rows

  var body: some View {
    if messageWidth >= 600 {
      FlowLayout(spacing: 0) {
        ForEach([ItemAction.like, .dislike]) { ItemActionButton(action: $0, item: item) }.labelStyle(.iconOnly)
        making.labelStyle(BesideLabel())
        more
      }
      .padding(.horizontal, -8)
    } else {
      // More stays put while the rest scroll beneath the card's edge.
      HStack(spacing: 0) {
        ScrollView(.horizontal) {
          HStack(spacing: 0) {
            ForEach([ItemAction.like, .dislike]) { ItemActionButton(action: $0, item: item) }
            making
          }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .contentMargins(.leading, 4, for: .scrollContent)
        .padding(.leading, -12)
        more
      }
      .labelStyle(BarLabelStyle())
      .buttonStyle(BarButtonStyle())
      .padding(.trailing, -8)
    }
  }

  @ViewBuilder private var making: some View {
    if item.kind != "audio" {
      ItemActionButton(action: .edit, item: item)
      animate
    }
    ForEach([ItemAction.recreate, .iterate, .upscale, .collect, .share, .save].filter { $0.suits(item, in: session) }) { ItemActionButton(action: $0, item: item) }
  }

  private var more: some View {
    Menu("More", systemImage: "ellipsis") {
      ItemMenu(item: item, delete: { sheets.deletingItem = item.id }, without: ItemMenuRows.inChat) { rows } making: { NewCharacterButton(item: item) }
    }
    .labelStyle(.iconOnly)
    .buttonStyle(MessageButton())
  }

  /// Animates one in the composer, or several at once with the motion Studio writes for each.
  @ViewBuilder private var animate: some View {
    let title = item.kind == "video" ? "Extend" : "Animate"
    let images = all.compactMap { store.work.item($0).media }.filter { $0.kind == "image" }
    if images.count > 1, session.catalogue.writes, let model {
      let liked = images.filter(\.liked)
      Menu(title, systemImage: "film") {
        Button("\(title)…", systemImage: "film") { router.sheet = .change([item.id], .animate) }
        Section {
          Button("Animate All (\(images.count))", systemImage: "film.stack") { animate(images, on: model) }
          Button("Animate Liked (\(liked.count))", systemImage: "hand.thumbsup") { animate(liked, on: model) }.disabled(liked.isEmpty)
        }
      }
      .help(title)
    } else {
      ItemActionButton(action: .animate, item: item)
    }
  }

  private var model: MediaModel? {
    let models = session.catalogue.offered(.video)
    return models.first { $0.id == session.catalogue.preferences?.videoModel } ?? Catalogue.first(models)
  }

  private func animate(_ images: [StoreMedia], on model: MediaModel) {
    Task {
      await session.perform {
        let answer = try await session.send(
          API.postChatAnimate(
            body: ChatAnimateInputInput(generationModel: model.id, ids: images.map(\.id), model: session.catalogue.writer)))
        if let error = answer.prompts.compactMap(\.error).first { session.problem = error }
      }
    }
  }

}

/// An action's symbol beside its name.
private struct BesideLabel: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 4) {
      configuration.icon
      configuration.title
    }
    .padding(.horizontal, 6)
  }
}
