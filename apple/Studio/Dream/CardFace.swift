import StudioKit
import SwiftUI

/// The picture a card shows, asked for once at the size of the whole window, so it is ready before
/// its card comes up and Full Screen shows it at once.
struct DeckPicture: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale

  let item: StoreMedia
  let stage: CGSize
  let fill: Bool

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
          Image(decorative: image, scale: scale).resizable().aspectRatio(contentMode: fill ? .fill : .fit)
        } else if let blur = item.thumbhash.flatMap(ThumbHash.image) {
          Image(decorative: blur, scale: 1).resizable().aspectRatio(item.ratio, contentMode: fill ? .fill : .fit)
        }
      }
      .clipped()
      .task(id: request) {
        guard loaded?.request != request, let image = try? await session.account.images.image(request) else { return }
        loaded = (request, image)
      }
  }
}

/// A card's result, filling the card where its shape is close and whole inside it otherwise.
struct CardFace: View {
  let entry: DeckEntry
  let stage: CGSize
  let clip: Clip?
  let original: Bool
  let originalClip: Clip?
  let full: Bool

  @State private var box = CGSize.zero

  var body: some View {
    ZStack {
      if let item = entry.media { result(item, clip) }
      // The original stays decoded over the result, so it shows at once.
      if entry.card.axis == nil, let parent = entry.card.parent {
        result(parent, originalClip)
          .background(full ? AnyShapeStyle(.black) : AnyShapeStyle(.background.secondary))
          .opacity(original ? 1 : 0)
      }
      if entry.media == nil {
        ContentUnavailableView("This Result Has Gone", systemImage: "photo")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { box = $0 }
    .background(full ? AnyShapeStyle(.black) : AnyShapeStyle(.background.secondary))
    .clipShape(.rect(cornerRadius: full ? 0 : 22))
  }

  private func result(_ item: StoreMedia, _ clip: Clip?) -> some View {
    let fill = fills(item)
    return ZStack {
      // Its own colours fill what it leaves.
      if !fill, !full, let blur = item.thumbhash.flatMap(ThumbHash.image) {
        Color.clear.overlay { Image(decorative: blur, scale: 1).resizable().aspectRatio(contentMode: .fill).opacity(0.55) }.clipped()
      }
      DeckPicture(item: item, stage: stage, fill: fill)
      if let clip { ClipLayer(player: clip.player, fill: fill) }
    }
  }

  /// Whether cropping hides no more than a little of it.
  private func fills(_ item: StoreMedia) -> Bool {
    guard box.height > 0, !full else { return false }
    let ratio = item.ratio, shape = box.width / box.height
    return 1 - min(ratio / shape, shape / ratio) <= 0.15
  }
}
