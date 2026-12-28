import StudioKit
import SwiftUI

/// The picture a card shows, asked for once at the size of the whole window, so it is ready before
/// its card comes up and Full Screen shows it at once.
struct DeckPicture: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale

  let item: StoreMedia
  let stage: CGSize

  @State private var loaded: (request: ImageRequest, image: CGImage)?

  static func request(_ item: StoreMedia, stage: CGSize, scale: Double) -> ImageRequest {
    ImageRequest(
      media: item.shown.id, item.kind == "video" ? .poster : .display,
      pixels: CGSize(width: stage.width * scale, height: stage.height * scale), fill: false)
  }

  var body: some View {
    let request = Self.request(item, stage: stage, scale: scale)
    // The last size stays up while another decodes.
    let image = loaded?.request == request ? loaded?.image : session.account.images.cached(request) ?? loaded?.image
    Color.clear
      .overlay {
        if let image {
          Image(decorative: image, scale: scale).resizable().aspectRatio(contentMode: .fit)
        } else if let blur = item.thumbhash.flatMap(ThumbHash.image) {
          Image(decorative: blur, scale: 1).resizable().aspectRatio(item.ratio, contentMode: .fit)
        }
      }
      .clipped()
      .task(id: request) {
        guard loaded?.request != request, let image = try? await session.account.images.image(request) else { return }
        loaded = (request, image)
      }
  }
}

/// A card's result, whole at its own shape and as large as the screen allows, over its own colours.
struct CardFace: View {
  let entry: DeckEntry
  let stage: CGSize
  let clip: Clip?
  let original: Bool
  let originalClip: Clip?
  let full: Bool
  /// What the tabs take of the foot, which the picture stays clear of and its colours run under.
  let foot: Double
  /// What the bar takes of the top, which a character's pictures stay clear of.
  var head = 0.0

  var body: some View {
    ZStack {
      if let item = entry.media { result(item, clip) }
      // The original stays decoded over the result, so it shows at once.
      if entry.card.axis == nil, let parent = entry.card.parent {
        result(parent, originalClip)
          .background(full ? AnyShapeStyle(.black) : AnyShapeStyle(.background.secondary))
          .opacity(original ? 1 : 0)
      }
      if let character = entry.card.character {
        CharacterFace(character: character).padding(.top, head).padding(.bottom, foot)
      } else if entry.media == nil {
        NotFound(thing: "Result", symbol: "photo")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(full ? AnyShapeStyle(.black) : AnyShapeStyle(.background.secondary))
    .clipped()
  }

  private struct CharacterFace: View {
    @Environment(Router.self) private var router
    @Environment(\.zoomSpace) private var space
    let character: StoreCharacter

    /// All six at once, as large as the room lets them be.
    var body: some View {
      GeometryReader { room in
        let columns = room.size.width > room.size.height ? 3 : 2
        let rows = Double(6 / columns)
        let width = max(1, min((room.size.width - 32 - 8 * Double(columns - 1)) / Double(columns), (room.size.height - 16 - 8 * (rows - 1)) / rows * 3 / 4))
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(width), spacing: 8), count: columns), spacing: 8) {
          ForEach(CharacterRole.allCases) { role in
            let picture = character.pictures[role]
            CharacterPicture(id: picture, role: role, width: width)
              .opensViewer(picture ?? 0, in: space)
              // A tap rather than a button, which would hold on to the card's drag.
              .onTapGesture { if let picture { router.open(.item(ItemRoute(id: picture, ids: character.gallery))) } }
              .accessibilityAddTraits(.isButton)
          }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Pictures")
    }
  }

  private func result(_ item: StoreMedia, _ clip: Clip?) -> some View {
    ZStack {
      if !full, let blur = item.thumbhash.flatMap(ThumbHash.image) {
        Color.clear.overlay { Image(decorative: blur, scale: 1).resizable().aspectRatio(contentMode: .fill).opacity(0.55) }.clipped()
      }
      ZStack {
        DeckPicture(item: item, stage: stage)
        if let clip { ClipLayer(player: clip.player) }
      }
      .padding(.bottom, foot)
    }
  }
}
