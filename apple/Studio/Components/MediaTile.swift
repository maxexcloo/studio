import StudioKit
import SwiftUI

/// An item in a grid: its picture, with what it is marked over a corner.
struct MediaTile: View, Equatable {
  let item: StoreMedia
  let size: CGSize
  var selected: Bool?
  var note: TileNote?
  var badges = true
  var unviewed = false
  /// Shows the picture whole rather than filling its tile.
  var whole = false

  nonisolated static func == (a: Self, b: Self) -> Bool {
    a.size == b.size && a.selected == b.selected && a.note == b.note && a.badges == b.badges && a.unviewed == b.unviewed && a.whole == b.whole
      && a.item == b.item
  }

  var body: some View {
    picture
      .overlay(alignment: .bottomLeading) {
        VStack(alignment: .leading, spacing: -6) {
          if badges { mark }
          if let differs = note?.foot { Text(differs).lineLimit(1).badge() }
        }
      }
      .overlay(alignment: .bottomTrailing) { if badges { length } }
      .overlay(alignment: .topTrailing) {
        HStack(spacing: 0) {
          if unviewed, item.viewedAt == nil { Image(systemName: "circle.fill").font(.system(size: 9)).foregroundStyle(.blue).padding(6) }
          if badges { pile }
        }
      }
      .overlay {
        if let selected { SelectionMark(on: selected) }
      }
      .contentShape(.rect)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(item.label)
      .accessibilityValue(value)
      .accessibilityAddTraits(selected == true ? [.isImage, .isButton, .isSelected] : [.isImage, .isButton])
  }

  @ViewBuilder private var picture: some View {
    if item.kind == "audio" {
      Waveform(item: item, size: CGSize(width: size.width - 16, height: size.height / 3))
        .foregroundStyle(.secondary)
        .frame(width: size.width, height: size.height)
        .background(.quaternary)
        .overlay(alignment: .topLeading) {
          Text(item.label).font(.caption).lineLimit(2).padding(8)
        }
    } else {
      MediaImage(id: item.shown.id, hash: item.thumbhash, size: size, fill: !whole)
    }
  }

  @ViewBuilder private var mark: some View {
    if item.liked || item.disliked {
      Image(systemName: item.liked ? "hand.thumbsup.fill" : "hand.thumbsdown.fill")
        .badge()
    }
  }

  @ViewBuilder private var length: some View {
    if item.kind != "image", item.duration > 0 {
      Text(Duration.seconds(item.duration), format: .time(pattern: .minuteSecond))
        .monospacedDigit()
        .badge()
    }
  }

  @ViewBuilder private var pile: some View {
    if let stack = item.stack, stack > 1 {
      Label("\(stack)", systemImage: "square.stack")
        .labelStyle(.titleAndIcon)
        .badge()
    }
  }

  private var value: String {
    var parts: [String] = []
    if item.liked { parts.append("Liked") }
    if item.disliked { parts.append("Disliked") }
    if let stack = item.stack, stack > 1 { parts.append("\(stack) items") }
    return parts.joined(separator: ", ")
  }
}

private struct SelectionMark: View {
  let on: Bool

  var body: some View {
    ZStack(alignment: .bottomTrailing) {
      Rectangle().fill(.black.opacity(on ? 0.3 : 0))
      Image(systemName: on ? "checkmark.circle.fill" : "circle")
        .font(.title3)
        .foregroundStyle(.white, on ? AnyShapeStyle(.tint) : AnyShapeStyle(.clear))
        .shadow(radius: 2)
        .padding(6)
    }
  }
}

extension View {
  /// Small white text or a symbol over a picture's corner.
  fileprivate func badge() -> some View {
    font(.caption2.weight(.semibold))
      .foregroundStyle(.white)
      .shadow(color: .black.opacity(0.7), radius: 2, y: 0.5)
      .padding(6)
      .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }
}

/// Grey tiles where a list's first pictures will stand.
struct GreyTiles: View {
  private var sizing = GridSizing()

  var body: some View {
    GeometryReader { space in
      let gap = sizing.arrangement == .masonry ? 6.0 : 2
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: gap), count: sizing.columns(in: space.size.width)), spacing: gap) {
        ForEach(0..<40) { _ in
          Rectangle().fill(.quaternary).aspectRatio(1, contentMode: .fit).clipShape(.rect(cornerRadius: sizing.arrangement == .masonry ? 8 : 0))
        }
      }
      .padding(.horizontal, sizing.arrangement == .masonry ? 6 : 0)
      .padding(.top, 8)
    }
    .clipped()
    .allowsHitTesting(false)
    .accessibilityElement()
    .accessibilityLabel("Loading")
  }
}
