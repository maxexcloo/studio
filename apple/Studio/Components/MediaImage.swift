import StudioKit
import SwiftUI

/// An item's picture at the size it shows, over its ThumbHash until it arrives.
struct MediaImage: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale

  let id: Int
  var variant = ImageRequest.Variant.thumb
  var hash: String?
  let size: CGSize
  var fill = true

  @State private var loaded: (request: ImageRequest, image: CGImage)?

  private var request: ImageRequest {
    ImageRequest(media: id, variant, pixels: CGSize(width: size.width * scale, height: size.height * scale), fill: fill)
  }

  var body: some View {
    let request = request
    // One already in memory shows at once, so going back never flashes.
    let image = loaded?.request == request ? loaded?.image : session.account.images.cached(request)
    ZStack {
      if let image = image ?? session.account.images.standIn(request) {
        Image(decorative: image, scale: scale)
          .resizable()
          .aspectRatio(contentMode: fill ? .fill : .fit)
          .transition(.opacity)
      } else if let hash, let blur = ThumbHash.image(hash) {
        Image(decorative: blur, scale: 1)
          .resizable()
          .aspectRatio(contentMode: fill ? .fill : .fit)
      } else {
        Rectangle().fill(.quaternary)
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .task(id: request) {
      guard image == nil, let image = try? await session.account.images.image(request) else { return }
      // It fades in over its blur; one in memory already never comes this way.
      withAnimation(.easeOut(duration: 0.2)) { loaded = (request, image) }
    }
  }
}
