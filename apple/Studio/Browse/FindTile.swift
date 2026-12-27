import StudioKit
import SwiftUI

/// What a tile says of a find beside its picture.
nonisolated struct FindMarks: Equatable {
  var liked = false
  var imported = false
  var busy = false
  /// Why its picture is blurred, if it is.
  var veil: String?
  /// What this Studio has of a model or makes of it: Installed, Works Here.
  var status: String?
  var good = false
}

/// A find in a grid: its picture or playing clip, with its marks and name over the corners.
struct FindTile: View, Equatable {
  @Environment(Session.self) private var session
  let find: Find
  let size: CGSize
  let marks: FindMarks
  let playing: Bool
  let badges: Bool
  let captions: Bool
  /// Whether a post of words says its own name, which a feed's card does under it.
  var headed = true
  var selected: Bool?

  nonisolated static func == (a: Self, b: Self) -> Bool {
    a.size == b.size && a.marks == b.marks && a.playing == b.playing && a.badges == b.badges && a.captions == b.captions
      && a.selected == b.selected && a.find == b.find
  }

  var body: some View {
    let pictures = find.pictures
    ZStack {
      if let picture = pictures.first {
        RemoteImage(address: picture.thumbnail, size: size)
          .overlay {
            if playing, marks.veil == nil, let clip = picture.clip, let asset = session.clip(clip) {
              ClipView(asset: asset)
            }
          }
          .blur(radius: marks.veil == nil ? 0 : 28, opaque: true)
        if captions { caption }
      } else {
        words
      }
      if let veil = marks.veil {
        Label(veil, systemImage: "eye.slash")
          .font(.caption.weight(.semibold))
          .padding(.horizontal, 10)
          .padding(.vertical, 6)
          .background(.ultraThinMaterial, in: .capsule)
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .overlay(alignment: .top) { if badges, selected == nil { corners(pictures) } }
    .overlay { if let selected { mark(selected) } }
    .contentShape(.rect)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(find.label)
    .accessibilityValue(value(pictures))
    .accessibilityAddTraits(selected == true ? [.isImage, .isButton, .isSelected] : [.isImage, .isButton])
  }

  private func corners(_ pictures: [FindPicture]) -> some View {
    HStack(spacing: 6) {
      if marks.busy { ProgressView().controlSize(.mini).tint(.white) }
      if marks.liked { Image(systemName: "hand.thumbsup.fill") }
      if marks.imported { Image(systemName: "checkmark.circle.fill") }
      if let status = marks.status {
        Text(status)
          .lineLimit(1)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(marks.good ? AnyShapeStyle(.green.opacity(0.85)) : AnyShapeStyle(.black.opacity(0.5)), in: .capsule)
      }
      Spacer(minLength: 0)
      if pictures.count > 1 { Label("\(pictures.count)", systemImage: "square.on.square").labelStyle(.titleAndIcon) }
      if let first = pictures.first, first.video {
        if let seconds = first.seconds, seconds > 0 {
          Text(Duration.seconds(seconds), format: .time(pattern: .minuteSecond)).monospacedDigit()
        } else {
          Image(systemName: "play.fill")
        }
      }
    }
    .font(.caption2.weight(.semibold))
    .foregroundStyle(.white)
    .shadow(color: .black.opacity(marks.status == nil ? 0.7 : 0.3), radius: 2, y: 0.5)
    .padding(8)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }

  private var caption: some View {
    VStack(alignment: .leading, spacing: 1) {
      if case .media = find {
        HStack(spacing: 4) {
          Text(find.byline).lineLimit(1)
          Spacer(minLength: 4)
          likes
        }
      } else {
        Text(find.title).fontWeight(.semibold).lineLimit(2)
        HStack(spacing: 4) {
          Text(find.byline).lineLimit(1)
          Spacer(minLength: 4)
          likes
        }
        .opacity(0.85)
      }
    }
    .font(.caption)
    .foregroundStyle(.white)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 8)
    .padding(.top, 24)
    .padding(.bottom, 8)
    .background(LinearGradient(colors: [.clear, .black.opacity(0.65)], startPoint: .top, endPoint: .bottom))
    .frame(maxHeight: .infinity, alignment: .bottom)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }

  @ViewBuilder private var likes: some View {
    if let likes = find.likes, likes > 0 {
      Label(likes.formatted(.number.notation(.compactName)), systemImage: find.site == .reddit ? "arrow.up" : "hand.thumbsup")
        .labelStyle(.titleAndIcon)
        .imageScale(.small)
        .monospacedDigit()
        .fixedSize()
    }
  }

  /// A post of words, or a model without samples.
  private var words: some View {
    VStack(alignment: .leading, spacing: 6) {
      if headed { Text(find.title).font(.subheadline.weight(.semibold)).lineLimit(4) }
      if case .post(let post) = find, let text = session.browse.excerpt(post) {
        Text(text).font(.caption).foregroundStyle(.secondary)
      }
      Spacer(minLength: 0)
      if headed { Text(find.byline).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
    }
    .multilineTextAlignment(.leading)
    .padding(12)
    .padding(.top, badges && headed ? 20 : 0)
    .frame(width: size.width, height: size.height, alignment: .topLeading)
    .background { if headed { Rectangle().fill(.quinary) } }
  }

  private func mark(_ on: Bool) -> some View {
    ZStack(alignment: .bottomTrailing) {
      Rectangle().fill(.black.opacity(on ? 0.3 : 0))
      Image(systemName: on ? "checkmark.circle.fill" : "circle")
        .font(.title3)
        .foregroundStyle(.white, on ? AnyShapeStyle(.tint) : AnyShapeStyle(.clear))
        .shadow(radius: 2)
        .padding(8)
    }
  }

  private func value(_ pictures: [FindPicture]) -> String {
    var parts: [String] = []
    if pictures.first?.video == true { parts.append("Video") }
    if pictures.count > 1 { parts.append("\(pictures.count) items") }
    if marks.liked { parts.append("Liked") }
    if marks.imported { parts.append("Imported") }
    if let status = marks.status { parts.append(status) }
    if let veil = marks.veil { parts.append(veil) }
    return parts.joined(separator: ", ")
  }
}
