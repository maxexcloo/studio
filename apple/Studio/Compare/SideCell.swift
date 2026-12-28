import StudioKit
import SwiftUI

/// One side: its result, or its progress or failure, named above it. A tap selects it, and a tap on
/// the selected side opens it.
struct SideCell: View {
  @Environment(\.zoomSpace) private var space
  @Environment(\.accessibilityReduceMotion) private var still

  let side: Side
  let model: ComparisonModel
  let width: Double
  /// The height of its name and facts, the same for every side so their pictures line up.
  let label: Double
  /// Whether it names itself, rather than its row and column naming it.
  var named = true
  let selected: Bool
  let winner: Bool
  let muted: Bool
  let press: () -> Void

  private var size: CGSize { CGSize(width: width, height: (width / model.ratio).rounded(.down)) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      heading.frame(width: width, height: label, alignment: .bottomLeading).padding(.bottom, 4)
      box
        .frame(width: size.width, height: size.height)
        .moves(with: side.media?.id)
        .overlay { if selected { Rectangle().stroke(.tint, lineWidth: 2).padding(-3) } }
    }
    .frame(width: width)
  }

  private var heading: some View {
    HStack(alignment: .firstTextBaseline, spacing: 4) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
          if named { Text(side.label).fontWeight(selected ? .semibold : .medium).lineLimit(side.facts == nil ? 2 : 1) }
          if winner { Image(systemName: "trophy.fill").foregroundStyle(.yellow).accessibilityLabel("Winner") }
        }
        if named, let facts = side.facts { Text(facts).foregroundStyle(.secondary).lineLimit(1) }
      }
      Spacer(minLength: 0)
      if let time = side.media?.runTime, time > 0 {
        Text(elapsed(time)).monospacedDigit().foregroundStyle(.secondary).lineLimit(1).fixedSize()
          .accessibilityLabel("Made in \(elapsed(time))")
      }
    }
    .font(.caption)
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }

  @ViewBuilder private var box: some View {
    if let media = side.media {
      Button(action: press) {
        ZStack {
          picture(media)
          if media.kind == "video", !still { LoopingClip(id: media.id, muted: muted).frame(size: fitted(media)) }
        }
        .frame(width: size.width, height: size.height)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .hovers()
      .opensViewer(media.id, in: space)
      .accessibilityLabel(selected ? "Open \(side.label)" : "Select \(side.label)")
      .accessibilityAddTraits(selected ? [.isImage, .isSelected] : .isImage)
    } else {
      SideProgress(side: side, model: model)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.quaternary)
        .contentShape(.rect)
        .onTapGesture(perform: press)
        // Its row and column name it to the eye alone, and a tap is no button.
        .accessibilityElement(children: .contain)
        .accessibilityLabel(side.label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityAction(named: "Select \(side.label)", press)
    }
  }

  private func picture(_ media: StoreMedia) -> some View {
    MediaImage(
      id: media.shown.id, variant: media.kind == "video" ? .poster : width > 170 ? .display : .thumb, hash: media.thumbhash,
      size: fitted(media))
  }

  private func fitted(_ media: StoreMedia) -> CGSize {
    let width = min(size.width, size.height * media.ratio)
    return CGSize(width: width, height: width / media.ratio)
  }
}

extension View {
  fileprivate func frame(size: CGSize) -> some View { frame(width: size.width, height: size.height) }

  /// Lights up under an iPad's pointer.
  func hovers() -> some View {
    #if os(iOS)
      hoverEffect(.highlight)
    #else
      self
    #endif
  }
}

/// A side still to come: how far along it is, or why it isn't coming and Retry.
private struct SideProgress: View {
  let side: Side
  let model: ComparisonModel

  var body: some View {
    let variant = side.variant
    if let id = variant.jobId {
      let job = model.jobs.job(id, status: variant.status, progress: variant.progress, error: variant.error)
      status(job.status, progress: job.progress, error: job.error ?? variant.error, preview: job.previews.values.first)
    } else {
      status(variant.status, progress: 0, error: variant.error, preview: nil)
    }
  }

  /// Why it failed, in Studio's own words.
  private func reason(_ error: String?) -> String {
    var variant = side.variant
    variant.error = error
    return variant.reason
  }

  @ViewBuilder private func status(_ status: String, progress: Int, error: String?, preview: CGImage?) -> some View {
    ZStack {
      if let preview {
        Color.clear.overlay { Image(decorative: preview, scale: 1).resizable().interpolation(.high).scaledToFill() }.clipped()
      }
      VStack(spacing: 10) {
        switch status {
        case "failed", "cancelled", "cleared":
          Text(status == "failed" ? reason(error) : status == "cancelled" ? "Stopped" : "Cleared From Activity")
            .lineLimit(4)
          if !model.archived {
            AsyncButton(action: { await model.retry(side) }) { Label("Retry", systemImage: "arrow.counterclockwise") }
              .buttonStyle(.bordered)
              .controlSize(.small)
          }
        case "held":
          Text("Waits for Your Pick").foregroundStyle(.secondary)
        case "running":
          Text("Running · \(progress)%").monospacedDigit().contentTransition(.numericText(value: Double(progress))).moves(with: progress)
          ProgressView(value: Double(progress), total: 100).frame(maxWidth: 140).moves(with: progress).accessibilityHidden(true)
        case "cancelling":
          Text("Stopping").foregroundStyle(.secondary)
        default:
          Text("Waiting").foregroundStyle(.secondary)
        }
      }
      .padding(8)
      .background(preview == nil ? AnyShapeStyle(.clear) : AnyShapeStyle(.regularMaterial), in: .rect(cornerRadius: 10))
    }
    .font(.footnote)
    .multilineTextAlignment(.center)
  }
}
