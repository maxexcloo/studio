import StudioKit
import SwiftUI

/// A comparison's prompts against its models, which scrolls both ways under the models' names. After a
/// scout round each model has a Keep switch, and Run Remaining makes the rest of those kept.
struct MatrixGrid<Cell: View>: View {
  let matrix: Matrix
  let size: CGSize
  /// Makes the rest of the models kept, or with none drops all that waits; absent where it can't.
  let resume: (([String]) async -> Void)?
  let name: (String) -> String
  @ViewBuilder let cell: (Side, _ width: Double) -> Cell

  @Environment(\.dynamicTypeSize) private var type
  @State private var dropped: Set<String> = []

  private let gap = 10.0
  private var waiting: [String] { matrix.models.filter { matrix.held[$0] != nil } }
  private var kept: [String] { waiting.filter { !dropped.contains($0) } }
  private var left: Int { kept.reduce(0) { $0 + (matrix.held[$1] ?? 0) } }

  private var column: Double {
    let count = Double(matrix.models.count)
    return max(150, (size.width - 24 - gap * (count - 1)) / count).rounded(.down)
  }

  var body: some View {
    ScrollView([.horizontal, .vertical]) {
      LazyVStack(alignment: .leading, spacing: 16, pinnedViews: .sectionHeaders) {
        Section {
          ForEach(matrix.rows) { row in
            VStack(alignment: .leading, spacing: 6) {
              Text("\(Text(row.name).fontWeight(.medium))  \(Text(row.prompt).foregroundStyle(.secondary))")
                .font(.footnote)
                .lineLimit(2)
                .frame(width: size.width - 24, alignment: .leading)
                .stays()
              HStack(alignment: .top, spacing: gap) {
                ForEach(Array(zip(matrix.models, row.cells)), id: \.0) { model, sides in
                  VStack(spacing: gap) { ForEach(sides) { cell($0, column) } }
                    .frame(width: column)
                    .opacity(dropped.contains(model) && sides.contains { $0.variant.status == "held" } ? 0.4 : 1)
                }
              }
            }
          }
        } header: {
          HStack(spacing: gap) { ForEach(matrix.models, id: \.self, content: heading) }
            .frame(minHeight: 44)
            .background { Rectangle().fill(.background).padding(.horizontal, -12) }
        }
      }
      .padding(.horizontal, 12)
      .padding(.bottom, 12)
    }
    .defaultScrollAnchor(.topLeading)
    .safeAreaInset(edge: .top, spacing: 0) { if resume != nil, !waiting.isEmpty { scouting } }
    .accessibilityIdentifier("matrix")
  }

  @ViewBuilder private func heading(_ model: String) -> some View {
    Group {
      if resume != nil, matrix.held[model] != nil {
        // Large names sit over their switches, which would leave them no width.
        let stack = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout())
        stack {
          Text(name(model)).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading).accessibilityHidden(true)
          Toggle("Keep \(name(model))", isOn: Binding { !dropped.contains(model) } set: { keep in
            if keep { dropped.remove(model) } else { dropped.insert(model) }
          })
          .labelsHidden()
          .toggleStyle(.switch)
          .controlSize(.mini)
        }
      } else {
        Text(name(model)).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .font(.subheadline.weight(.medium))
    .padding(.trailing, 2)
    .frame(width: column)
  }

  private var scouting: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Keep the models worth more images, then run the rest.").font(.subheadline)
      let row = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
      row {
        AsyncButton("Stop Here") { await resume?([]) }.buttonStyle(.bordered)
        if !type.isAccessibilitySize { Spacer() }
        AsyncButton(left > 0 ? "Run Remaining · \(count(left, "Image"))" : "Run Remaining") { await resume?(kept) }
          .prominent(glass: false)
          .disabled(left == 0)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.regularMaterial)
    // It stays over the pictures, so it leaves them room.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Scout Round")
  }
}

extension View {
  /// Holds a row's words in view while its pictures scroll sideways.
  fileprivate func stays() -> some View {
    visualEffect { content, space in
      content.offset(x: max(0, 12 - space.frame(in: .scrollView(axis: .horizontal)).minX))
    }
  }
}
