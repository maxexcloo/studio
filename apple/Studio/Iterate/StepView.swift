import StudioKit
import SwiftUI

/// One step: the change that wrote it, the prompt it ran with its progress, then its results and a
/// tile for each still to come.
struct StepView: View, Equatable {
  @Environment(Session.self) private var session
  @Environment(\.zoomSpace) private var space
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.dynamicTypeSize) private var type

  let step: Step
  let width: Double
  let open: (StoreMedia) -> Void
  let edit: (String) -> Void
  let vary: (String) -> Void
  let branch: (StoreMedia) -> Void
  let from: (String) -> Void
  let delete: () -> Void
  let deleteItem: (StoreMedia) -> Void

  @State private var whole = false

  // What it calls stays the same for as long as its session is open.
  nonisolated static func == (a: Self, b: Self) -> Bool { a.step == b.step && a.width == b.width }

  private let gap = 2.0
  private var compact: Bool { sizeClass == .compact }
  private var columns: Int { compact ? 2 : max(2, min(4, Int(width / 180))) }
  private var margin: Double { compact ? 0 : 16 }
  private var tile: CGSize {
    let side = max(1, ((width - margin * 2 - gap * Double(columns - 1)) / Double(columns)).rounded(.down))
    return CGSize(width: side, height: compact ? side : (side / step.ratio).rounded(.down))
  }
  private var source: TrailSummary? { step.source.flatMap(session.iterate.trail) }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      heading.padding(.horizontal, 16)
      if width > 0 {
        Tiles(columns: columns, tile: tile, gap: gap) {
          ForEach(step.items, content: made)
          ForEach(step.waiting) { slot in WaitingTile(slot: slot, job: slot.job.flatMap { step.job($0) }, size: tile) }
        }
        .padding(.horizontal, margin)
      }
      // A step still being written has only the change typed, not yet a prompt or a job to stop.
      if !step.items.isEmpty || !step.jobs.isEmpty, !step.isSeed || !step.prompt.isEmpty { actions.padding(.horizontal, 16) }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(step.heading)
  }

  private var heading: some View {
    HStack(alignment: .top, spacing: 8) {
      VStack(alignment: .leading, spacing: 2) {
        if let source {
          Button { from(source.id) } label: { Label("From \(source.name)", systemImage: "arrow.turn.left.up").lineLimit(1) }
            .buttonStyle(.borderless)
            .font(.footnote)
        }
        let change = step.varied ? "" : step.change ?? ""
        if !change.isEmpty || !step.status.isEmpty {
          HStack(spacing: 6) {
            Text(change).lineLimit(1)
            Spacer(minLength: 0)
            if !step.waiting.isEmpty { ProgressView().controlSize(.mini) }
            Text(step.status).monospacedDigit().foregroundStyle(step.status == "Failed" ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
          }
          .font(.footnote)
          .foregroundStyle(.secondary)
        }
        Text(step.heading)
          .font(.subheadline.weight(.medium))
          .lineLimit(whole ? nil : 2)
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(.rect)
          .onTapGesture { withAnimation(.snappy) { whole.toggle() } }
          .accessibilityAddTraits(.isHeader)
        if step.status == "Failed", let error = step.jobs.lazy.compactMap(\.error).first, !error.isEmpty {
          Text(error).font(.footnote).foregroundStyle(.red)
        }
      }
    }
  }

  /// What the step can have done next, in view under its results.
  private var actions: some View {
    HStack(spacing: 8) {
      // A scroll view in every step costs frames, so only where the buttons may not fit.
      if compact || type > .xLarge {
        ScrollView(.horizontal) { nexts }.scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      } else {
        nexts
        Spacer(minLength: 0)
      }
      if !step.isSeed {
        Button("Delete Step", systemImage: "trash", action: delete).labelStyle(.iconOnly).help("Delete Step")
      }
    }
    .buttonStyle(StepButtonStyle())
  }

  private var nexts: some View {
    HStack(spacing: 8) {
      if !step.prompt.isEmpty, !step.varied {
        if !session.iterate.writer.isEmpty {
          Button("Vary", systemImage: "shuffle") { vary(step.prompt) }
        }
        Button("Edit Prompt", systemImage: "pencil") { edit(step.prompt) }
      }
      if let picture = step.picture {
        Button("Continue From Here", systemImage: "arrow.triangle.branch") { branch(picture) }
      }
    }
  }

  @ViewBuilder private func prompts(_ prompt: String) -> some View {
    Button { edit(prompt) } label: {
      Label("Edit Prompt", systemImage: "pencil")
      Text("Runs your rewritten prompt.")
    }
    if !session.iterate.writer.isEmpty {
      Button { vary(prompt) } label: {
        Label("Vary", systemImage: "shuffle")
        Text("Several takes on one change.")
      }
    }
  }

  private func made(_ item: StoreMedia) -> some View {
    Button { open(item) } label: {
      MediaTile(item: item, size: tile).equatable().opacity(item.disliked ? 0.4 : 1)
    }
    .buttonStyle(.plain)
    .opensViewer(item.id, in: space)
    .contextMenu {
      ItemMenu(item: item, delete: { deleteItem(item) }) {
      } making: {
        if item.kind == "image", !item.prompt.isEmpty { prompts(item.prompt) }
      }
    }
    .draggable(MediaFile(item: item, client: session.account.client))
  }
}

/// Tiles of one size in rows. Their size is known, so nothing is measured as steps scroll in.
private struct Tiles: Layout {
  let columns: Int
  let tile: CGSize
  let gap: Double

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let rows = Double((subviews.count + columns - 1) / columns)
    return CGSize(
      width: tile.width * Double(columns) + gap * Double(columns - 1), height: max(0, tile.height * rows + gap * (rows - 1)))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    for (at, view) in subviews.enumerated() {
      view.place(
        at: CGPoint(
          x: bounds.minX + Double(at % columns) * (tile.width + gap), y: bounds.minY + Double(at / columns) * (tile.height + gap)),
        proposal: ProposedViewSize(tile))
    }
  }
}

/// A quiet capsule, drawn without a system control for each of a long session's steps.
private struct StepButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline)
      .lineLimit(1)
      .padding(.horizontal, 12)
      .frame(minHeight: 32)
      .background(.quaternary, in: .capsule)
      .contentShape(.rect)
      .opacity(configuration.isPressed ? 0.5 : 1)
  }
}

nonisolated extension Step {
  fileprivate func job(_ id: Int) -> StoreJob? { jobs.first { $0.id == id } }
}

/// A result still to come: Radiance's picture of it so far, soft, and how far along it is.
private struct WaitingTile: View {
  @Environment(Session.self) private var session
  let slot: Slot
  let job: StoreJob?
  let size: CGSize

  var body: some View {
    let live = job.map { session.iterate.live.job($0.id, status: $0.status, progress: $0.progress, error: $0.error) }
    ZStack {
      Rectangle().fill(.quaternary)
      if let preview = live?.previews[slot.index] {
        Image(decorative: preview, scale: 1).resizable().scaledToFill().blur(radius: 6)
      }
      if let live, live.status == "running" {
        ProgressView(value: Double(live.progress), total: 100).frame(maxWidth: size.width * 0.6)
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .accessibilityElement()
    .accessibilityLabel("Generating")
    .accessibilityValue(live.map { "\($0.progress)%" } ?? "")
  }
}
