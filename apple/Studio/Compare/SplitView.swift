import AVFoundation
import StudioKit
import SwiftUI

/// A picture or clip under a divider, by the name it goes by there.
struct SplitSide: Identifiable, Equatable {
  let id: String
  let label: String
  var media: StoreMedia?
}

/// Two sides over each other under a divider, with a row that names each and picks it from the rest.
struct SplitView: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.accessibilityReduceMotion) private var still

  let sides: [SplitSide]
  let left: SplitSide
  let right: SplitSide
  let control: SplitControl
  let muted: Bool
  let choose: (_ side: SplitSide, _ onLeft: Bool) -> Void

  @State private var size = CGSize.zero
  @State private var images: [Int: CGImage] = [:]
  @State private var whole = false
  @State private var clips: ClipPair?

  var body: some View {
    VStack(spacing: 4) {
      HStack(spacing: 12) {
        picker("Left Side", left, other: right, onLeft: true)
          .frame(maxWidth: .infinity, alignment: .leading)
        if sizeClass != .compact { ZoomControls(control: control) }
        picker("Right Side", right, other: left, onLeft: false)
          .frame(maxWidth: .infinity, alignment: .trailing)
      }
      .padding(.horizontal)
      .frame(minHeight: 44)
      SplitCanvas(left: half(left, clips?.left), right: half(right, clips?.right), control: control) { whole = true }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        .accessibilityElement()
        .accessibilityLabel("Divider")
        .accessibilityValue("\(left.label) \(Int((control.divider * 100).rounded()))%, \(right.label)")
        .accessibilityAdjustableAction { control.move(to: control.divider + ($0 == .increment ? 0.1 : -0.1)) }
        .accessibilityIdentifier("split")
    }
    .task(id: Need(id: left.media?.shown.id, size: size, whole: whole)) { await load(left) }
    .task(id: Need(id: right.media?.shown.id, size: size, whole: whole)) { await load(right) }
    .task(id: [left.id, right.id]) { play() }
    .onDisappear { clips?.stop(); clips = nil }
    .onChange(of: muted) { clips?.left.isMuted = muted }
  }

  private struct Need: Equatable {
    let id: Int?
    let size: CGSize
    let whole: Bool
  }

  @ViewBuilder private func picker(_ title: String, _ side: SplitSide, other: SplitSide, onLeft: Bool) -> some View {
    if sides.count > 2 {
      Menu {
        Picker(title, selection: Binding { side.id } set: { id in sides.first { $0.id == id }.map { choose($0, onLeft) } }) {
          ForEach(sides.filter { $0.id != other.id }) { Text($0.label).tag($0.id) }
        }
        .pickerStyle(.inline)
        .labelsHidden()
      } label: {
        HStack(spacing: 4) {
          Text(side.label).lineLimit(1)
          Image(systemName: "chevron.up.chevron.down").font(.caption2).foregroundStyle(.secondary)
        }
        .frame(minHeight: 44)
        .contentShape(.rect)
      }
      .menuStyle(.button)
      .buttonStyle(.plain)
      .font(.subheadline.weight(.medium))
      .accessibilityLabel(title)
      .accessibilityValue(side.label)
    } else {
      Text(side.label).lineLimit(1).font(.subheadline.weight(.medium))
    }
  }

  private func half(_ side: SplitSide, _ player: AVPlayer?) -> SplitHalf {
    guard let media = side.media else { return SplitHalf(ratio: 1) }
    return SplitHalf(image: images[media.shown.id] ?? media.thumbhash.flatMap(ThumbHash.image), player: player, ratio: media.ratio)
  }

  private func load(_ side: SplitSide) async {
    guard let media = side.media, size != .zero else { return }
    let screen = CGSize(width: size.width * scale, height: size.height * scale)
    let video = media.kind == "video"
    var requests = [ImageRequest(media: media.shown.id, video ? .poster : .display, pixels: screen, fill: false)]
    if whole, !video {
      requests.append(
        ImageRequest(
          media: media.shown.id, .file, pixels: CGSize(width: media.shown.width, height: media.shown.height), fill: false))
    }
    for request in requests {
      guard let image = try? await session.account.images.image(request), !Task.isCancelled else { continue }
      images[media.shown.id] = image
      // Only the two on screen are worth holding.
      images = images.filter { [left.media?.shown.id, right.media?.shown.id].contains($0.key) }
    }
  }

  private func play() {
    clips?.stop()
    clips = nil
    guard !still, let one = left.media, let two = right.media, one.kind == "video", two.kind == "video" else { return }
    clips = ClipPair(left: one.id, right: two.id, session: session)
    clips?.left.isMuted = muted
    clips?.play()
  }
}

/// Zoom Out, the zoom and Zoom In. The percentage changes on every frame of a zoom, so it is drawn over
/// room of its own: one that took part in layout would measure the whole window each time.
private struct ZoomControls: View {
  let control: SplitControl

  var body: some View {
    HStack(spacing: 4) {
      ZoomStep(title: "Zoom Out", symbol: "minus.magnifyingglass", off: { control.percent <= 100 }) { control.zoom(by: 1 / 1.5) }
        .help("Zoom Out (−)")
      Button { control.fit() } label: {
        Color.clear.frame(width: 56, height: 28).overlay { Percent(control: control) }.contentShape(.rect)
      }
      .accessibilityLabel("Fit")
      .help("Fit (0)")
      ZoomStep(title: "Zoom In", symbol: "plus.magnifyingglass", off: { control.percent >= Int(SplitControl.most * 100) }) {
        control.zoom(by: 1.5)
      }
      .help("Zoom In (+)")
    }
    .buttonStyle(.plain)
  }
}

private struct Percent: View {
  let control: SplitControl

  var body: some View { Text("\(control.percent)%").monospacedDigit().fixedSize() }
}

private struct ZoomStep: View {
  let title: String
  let symbol: String
  let off: () -> Bool
  let press: () -> Void

  var body: some View {
    Button(action: press) { Label(title, systemImage: symbol).labelStyle(.iconOnly).frame(width: 28, height: 28).contentShape(.rect) }
      .disabled(off())
  }
}
