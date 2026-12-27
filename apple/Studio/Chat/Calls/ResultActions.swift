import StudioKit
import SwiftUI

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
    FlowLayout(spacing: messageWidth < 500 ? 4 : 0) {
      if let item, let media = item.media, !item.gone {
        ItemActions(item: media, all: all, rows: rows)
      } else {
        Menu("More", systemImage: "ellipsis") { rows }.labelStyle(.iconOnly).menuIndicator(.hidden).fixedSize()
      }
    }
    .buttonStyle(MessageButton())
    .padding(.horizontal, -8)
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
    let named = messageWidth >= 500
    Group {
      Button("Like", systemImage: item.liked ? "hand.thumbsup.fill" : "hand.thumbsup") { session.rate(item, .star) }
        .accessibilityAddTraits(item.liked ? .isSelected : [])
      Button("Dislike", systemImage: item.disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown") { session.rate(item, .hide) }
        .accessibilityAddTraits(item.disliked ? .isSelected : [])
    }
    .labelStyle(.iconOnly)
    .sensoryFeedback(.selection, trigger: item.verdict)
    Group {
      if item.kind != "audio" {
        animate
        Button("Edit", systemImage: "paintbrush") { create(.edit(item.id)) }
      }
      Button("Recreate", systemImage: "arrow.clockwise") { create(.recreate(item.id)) }
      ShareLink(item: MediaFile(item: item, client: session.account.client), preview: SharePreview(item.label)) {
        Label("Share", systemImage: "square.and.arrow.up")
      }
    }
    .labelStyle(ActionLabel(named: named))
    Menu("More", systemImage: "ellipsis") {
      Section { rows }
      ItemMenu(item: item, delete: { sheets.deletingItem = item.id })
    }
    .labelStyle(.iconOnly).menuIndicator(.hidden).fixedSize()
  }

  /// Animates one in the composer, or several at once with the motion Studio writes for each.
  @ViewBuilder private var animate: some View {
    let title = item.kind == "video" ? "Extend" : "Animate"
    let images = all.compactMap { store.work.item($0).media }.filter { $0.kind == "image" }
    if images.count > 1, session.catalogue.writes, let model {
      let liked = images.filter(\.liked)
      Menu(title, systemImage: "film") {
        Button("\(title)…", systemImage: "film") { create(.animate(item.id)) }
        Section {
          Button("Animate All (\(images.count))", systemImage: "film.stack") { animate(images, on: model) }
          Button("Animate Liked (\(liked.count))", systemImage: "hand.thumbsup") { animate(liked, on: model) }.disabled(liked.isEmpty)
        }
      }
      .menuIndicator(.hidden).fixedSize()
    } else {
      Button(title, systemImage: "film") { create(.animate(item.id)) }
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

  private func create(_ start: ComposerStart) { router.sheet = .composer(start) }
}

/// An action's symbol, with its name where there is room.
private struct ActionLabel: LabelStyle {
  let named: Bool

  func makeBody(configuration: Configuration) -> some View {
    if named {
      HStack(spacing: 4) {
        configuration.icon
        configuration.title
      }
      .padding(.horizontal, 6)
    } else {
      Label(configuration).labelStyle(.iconOnly)
    }
  }
}
