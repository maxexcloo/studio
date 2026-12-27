import StudioKit
import SwiftUI

/// An item and its upscales, any two of them under one divider.
struct UpscaleCompare: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let id: Int

  @State private var sides: [SplitSide] = []
  @State private var left = ""
  @State private var right = ""
  @State private var control = SplitControl()
  @State private var failure: String?

  var body: some View {
    NavigationStack {
      Group {
        if let one = sides.first(where: { $0.id == left }), let two = sides.first(where: { $0.id == right }) {
          SplitView(sides: sides, left: one, right: two, control: control, muted: true) { side, onLeft in
            if onLeft { left = side.id } else { right = side.id }
          }
        } else if let failure {
          LoadFailure(message: failure, retry: load)
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .navigationTitle("Compare Upscale")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
      .task { await load() }
    }
    #if os(macOS)
      .frame(minWidth: 760, idealWidth: 1000, minHeight: 560, idealHeight: 760)
    #endif
  }

  private func load() async {
    do {
      failure = nil
      let upscales = try await session.send(API.getMediaUpscales(id: id))
      let items = try await session.send(API.getMedia(id: ([id] + upscales.map(\.id)).map(String.init), limit: "100")).items
      guard var original = items.first(where: { $0.id == id }) else { return }
      let shown = original.upscaleId ?? upscales.first?.id
      // The original itself, not the upscale that stands in for it.
      original.upscaleId = nil
      sides = [SplitSide(id: "\(id)", label: "Original · \(original.width) × \(original.height)", media: original)]
      for upscale in upscales {
        var media = items.first { $0.id == upscale.id } ?? original
        if media.id == id { (media.upscaleId, media.upscaleWidth, media.upscaleHeight) = (upscale.id, upscale.width, upscale.height) }
        sides.append(SplitSide(id: "\(upscale.id)", label: "\(upscale.modelName) · \(upscale.width) × \(upscale.height)", media: media))
      }
      left = "\(id)"
      right = shown.map(String.init) ?? ""
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }
}
