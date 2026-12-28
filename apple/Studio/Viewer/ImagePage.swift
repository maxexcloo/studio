import StudioKit
import SwiftUI

/// A picture that zooms: its tile first, then sharp for the screen, then whole once zoomed in.
struct ImagePage: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale
  let item: StoreMedia
  let showing: Bool
  var keys: PageKeys?
  let tap: () -> Void
  let zoom: () -> Void

  @State private var size = CGSize.zero
  /// The picture read, and whose: the Mac shows one item after another in the same page.
  @State private var read: (item: Int, image: CGImage)?
  /// The item zoomed in on, and the one whose picture couldn't be read.
  @State private var zoomed: Int?
  @State private var failure: Int?
  @State private var tries = 0

  private var image: CGImage? { read?.item == item.id ? read?.image : nil }
  private var whole: Bool { zoomed == item.id }

  var body: some View {
    ZoomView(id: item.id, image: image, ratio: item.ratio, resets: !showing, keys: keys, tap: tap) {
      zoomed = item.id
      zoom()
    }
      .background {
        if image == nil, size != .zero {
          MediaImage(id: item.shown.id, hash: item.thumbhash, size: fitted)
        }
      }
      .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
      .task(id: Need(item: item.id, id: item.shown.id, size: size, whole: whole && showing, tries: tries)) { await load() }
      .onChange(of: showing) { if !showing { zoomed = nil } }
      .overlay(alignment: .bottom) {
        if failure == item.id {
          HStack(spacing: 12) {
            Label("Couldn't Load the Image", systemImage: "photo.badge.exclamationmark")
            Button("Try Again") {
              failure = nil
              tries += 1
            }
            .fontWeight(.semibold)
            .hitArea()
          }
          .font(.subheadline)
          .padding(.horizontal, 16)
          .glassEffect(.regular.interactive(), in: .capsule)
          .padding(.bottom, 120)
        }
      }
      .accessibilityElement(children: failure == item.id ? .contain : .ignore)
      .accessibilityLabel(item.label)
      .accessibilityAddTraits(.isImage)
      .accessibilityAction(.default, tap)
  }

  private struct Need: Equatable {
    let item, id: Int
    let size: CGSize
    let whole: Bool
    let tries: Int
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
      read = (item.id, ready)
      return
    }
    do {
      read = (item.id, try await session.account.images.image(request))
      failure = nil
    } catch is CancellationError {
    } catch {
      if image == nil { failure = item.id }
    }
  }
}
