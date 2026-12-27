import StudioKit
import SwiftUI

/// A picture that zooms: its tile first, then sharp for the screen, then whole once zoomed in.
struct ImagePage: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale
  let item: StoreMedia
  let showing: Bool
  let tap: () -> Void
  let zoom: () -> Void

  @State private var size = CGSize.zero
  @State private var image: CGImage?
  @State private var whole = false
  @State private var failed = false

  var body: some View {
    ZoomView(image: image, ratio: item.ratio, resets: !showing, tap: tap) {
      whole = true
      zoom()
    }
      .background {
        if image == nil, size != .zero {
          MediaImage(id: item.shown.id, hash: item.thumbhash, size: fitted)
        }
      }
      .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
      .task(id: Need(id: item.shown.id, size: size, whole: whole && showing)) { await load() }
      .onChange(of: showing) { if !showing { whole = false } }
      .overlay(alignment: .bottom) {
        if failed {
          Label("Can't load the full picture", systemImage: "wifi.exclamationmark")
            .font(.footnote)
            .padding(8)
            .background(.regularMaterial, in: .capsule)
            .padding(.bottom, 100)
        }
      }
      .accessibilityElement()
      .accessibilityLabel(item.label)
      .accessibilityAddTraits(.isImage)
      .accessibilityAction(.default, tap)
  }

  private struct Need: Equatable {
    let id: Int
    let size: CGSize
    let whole: Bool
  }

  private var fitted: CGSize {
    let width = min(size.width, size.height * item.ratio)
    return CGSize(width: width, height: width / item.ratio)
  }

  private func load() async {
    guard size != .zero else { return }
    let screen = CGSize(width: size.width * scale, height: size.height * scale)
    let request =
      whole && showing
      ? ImageRequest(
        media: item.shown.id, .file, pixels: CGSize(width: item.shown.width, height: item.shown.height), fill: false)
      : ImageRequest(media: item.shown.id, .display, pixels: screen, fill: false)
    if let ready = session.account.images.cached(request) {
      image = ready
      return
    }
    do {
      image = try await session.account.images.image(request)
      failed = false
    } catch is CancellationError {
    } catch {
      failed = image == nil
    }
  }
}
