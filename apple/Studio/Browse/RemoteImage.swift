import StudioKit
import SwiftUI

/// A site's picture at the size it shows, by its address.
struct RemoteImage: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale

  let address: String
  let size: CGSize
  var fill = true

  @State private var loaded: (address: String, image: CGImage)?
  @State private var failed = false

  private var request: ImageRequest {
    ImageRequest(address: address, pixels: CGSize(width: size.width * scale, height: size.height * scale), fill: fill)
  }

  var body: some View {
    let request = request
    // The copy for another size stays until this one is ready, so a resize never flashes.
    let image = session.account.images.cached(request) ?? (loaded?.address == address ? loaded?.image : nil)
    ZStack {
      Rectangle().fill(.quaternary)
      if let image {
        Image(decorative: image, scale: scale)
          .resizable()
          .aspectRatio(contentMode: fill ? .fill : .fit)
      } else if failed {
        Image(systemName: "photo.badge.exclamationmark").foregroundStyle(.secondary).font(.title2)
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .task(id: request) {
      do {
        loaded = (address, try await session.account.images.image(request))
        failed = false
      } catch is CancellationError {
      } catch {
        failed = true
      }
    }
  }
}
