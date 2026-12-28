import StudioKit
import SwiftUI

extension EnvironmentValues {
  /// Whether a bar's buttons share its width, as a deck's few do, rather than each taking what it needs.
  @Entry fileprivate var spread = false
}

/// The bar at the foot of what it acts on: Share fixed at its start, Delete at its end, and the rest between them,
/// scrolling under a faded edge where they don't fit.
struct ActionBar<Share: View, Buttons: View, Delete: View>: View {
  /// Off for bars that scroll with what they are about, where the system would draw each one's glass again every frame.
  var glass = true
  /// For a deck's few buttons, as wide as each other.
  var spread = false
  @ViewBuilder var buttons: Buttons
  @ViewBuilder var share: Share
  @ViewBuilder var delete: Delete

  #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    // Clear of Create in an iPad's corner.
    private var widest: Double { sizeClass == .compact ? 440 : 312 }
  #else
    private let widest = 360.0
  #endif

  var body: some View {
    HStack(spacing: 0) {
      share
      if spread {
        buttons
      } else {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 0) { buttons }
          ScrollView(.horizontal) { HStack(spacing: 0) { buttons } }
            .scrollIndicators(.hidden)
            .mask { Faded() }
        }
      }
      delete
    }
    .padding(.horizontal, 6)
    .frame(maxWidth: spread ? widest : nil)
    .environment(\.spread, spread)
    .buttonStyle(BarButton())
    .menuStyle(.button)
    .menuIndicator(.hidden)
    .background { if !glass { Capsule().fill(.quaternary) } }
    .glassEffect(glass ? .regular : .identity, in: .capsule)
    .onFoot(glass)
    .accessibilityElement(children: .contain)
  }

  private struct Faded: View {
    var body: some View {
      HStack(spacing: 0) {
        LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing).frame(width: 12)
        Color.black
        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing).frame(width: 24)
      }
    }
  }
}

extension ActionBar where Share == EmptyView, Delete == EmptyView {
  init(glass: Bool = true, spread: Bool = false, @ViewBuilder buttons: () -> Buttons) {
    self.init(glass: glass, spread: spread, buttons: buttons) {} delete: {}
  }
}

extension ActionBar where Share == EmptyView {
  init(glass: Bool = true, @ViewBuilder buttons: () -> Buttons, @ViewBuilder delete: () -> Delete) {
    self.init(glass: glass, buttons: buttons, share: {}, delete: delete)
  }
}

/// A button of an `ActionBar`, its name under its symbol. In a deck it lights as a card is pulled toward its verdict.
struct BarButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  @Environment(\.spread) private var spread
  var light: Verdict?
  var motion: StackMotion?
  var color = Color.primary
  var on = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .labelStyle(Stacked())
      .foregroundStyle(on ? AnyShapeStyle(color) : AnyShapeStyle(.primary))
      .opacity(!enabled ? 0.35 : configuration.isPressed ? 0.5 : 1)
      .padding(.horizontal, spread ? 0 : 8)
      .frame(minWidth: spread ? nil : 58, maxWidth: spread ? .infinity : nil, minHeight: 56)
      .background { if let light, let motion { PullLight(motion: motion, verdict: light, color: color).padding(.vertical, 4) } }
      .contentShape(.rect)
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  private struct Stacked: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
      VStack(spacing: 4) {
        configuration.icon.font(.title3).frame(height: 24)
        configuration.title.font(.caption2).lineLimit(1).minimumScaleFactor(0.8)
      }
    }
  }
}

private struct PullLight: View {
  let motion: StackMotion
  let verdict: Verdict
  let color: Color

  var body: some View {
    Capsule().fill(color).opacity(motion.pull.map { $0.verdict == verdict ? $0.share * 0.7 : 0 } ?? 0)
  }
}
