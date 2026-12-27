import SwiftUI

/// A reply's Markdown, a view for each block so a growing reply redraws only its last.
struct MarkdownView: View {
  let blocks: [MarkdownBlock]

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { BlockView(block: $1).equatable() }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct BlockView: View, Equatable {
  let block: MarkdownBlock

  nonisolated static func == (a: Self, b: Self) -> Bool { a.block == b.block }

  var body: some View {
    switch block {
    case .text(let text): Text(text).fixedSize(horizontal: false, vertical: true)
    case .heading(let text, let large):
      Text(text).font(large ? .title3.bold() : .headline).padding(.top, 4).accessibilityAddTraits(.isHeader)
    case .code(let code, let language): CodeView(code: code, language: language)
    case .maths(let maths):
      ScrollView(.horizontal) { Text(Maths.plain(maths)).font(.title3).fontDesign(.serif).fixedSize().padding(.vertical, 4) }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    case .quote(let blocks):
      MarkdownView(blocks: blocks)
        .foregroundStyle(.secondary)
        .padding(.leading, 12)
        .overlay(alignment: .leading) { Capsule().fill(.quaternary).frame(width: 3) }
    case .list(let items):
      Grid(alignment: .topLeading, horizontalSpacing: 8, verticalSpacing: 6) {
        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
          GridRow {
            Text(item.marker).monospacedDigit().foregroundStyle(.secondary).gridColumnAlignment(.trailing)
            MarkdownView(blocks: item.blocks)
          }
        }
      }
    case .table(let table): TableView(table: table)
    case .media(let ids): PictureRow(ids: ids, side: 160)
    case .rule: Divider()
    }
  }
}

private struct CodeView: View {
  let code: AttributedString
  let language: String?

  var body: some View {
    CodeCard(language: language, code: { String(code.characters) }) { Text(code).font(.callout.monospaced()).fixedSize() }
  }
}

/// Code with its language and Copy, scrolling sideways.
struct CodeCard<Code: View>: View {
  let language: String?
  let code: () -> String
  @ViewBuilder let text: Code

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack {
        Text(language ?? "").font(.caption).foregroundStyle(.secondary)
        Spacer()
        CopyButton(text: code)
      }
      .padding(.leading, 12)
      ScrollView(.horizontal) { text.padding([.horizontal, .bottom], 12) }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }
    .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 12))
  }
}

/// A table whose columns were measured as it was read, so a row that comes lays out no other.
private struct TableView: View {
  let table: MarkdownBlock.Table

  var body: some View {
    ScrollView(.horizontal) {
      VStack(alignment: .leading, spacing: 8) {
        TableRow(cells: table.header, widths: table.widths, trailing: table.trailing).equatable().bold()
        ForEach(table.rows.indices, id: \.self) { at in
          Divider()
          TableRow(cells: table.rows[at], widths: table.widths, trailing: table.trailing).equatable()
        }
      }
      .fixedSize()
      .font(.callout)
      .padding(.vertical, 4)
    }
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
  }
}

private struct TableRow: View, Equatable {
  let cells: [AttributedString]
  let widths: [Double]
  let trailing: Set<Int>

  var body: some View {
    HStack(alignment: .top, spacing: 16) {
      ForEach(cells.indices, id: \.self) { at in
        Text(cells[at]).fixedSize(horizontal: false, vertical: true).frame(width: widths[at], alignment: trailing.contains(at) ? .trailing : .leading)
      }
    }
  }
}

/// Copies words, with a tick once it has.
struct CopyButton: View {
  let text: () -> String
  @State private var copied = false

  var body: some View {
    Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
      Clipboard.copy(text())
      copied = true
    }
    .labelStyle(.iconOnly)
    .buttonStyle(MessageButton())
    .contentTransition(.symbolEffect(.replace))
    .sensoryFeedback(.success, trigger: copied) { $1 }
    .task(id: copied) {
      guard copied, (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
      copied = false
    }
  }
}

/// A small, quiet button beside a message, with a full-sized place to press.
struct MessageButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.footnote)
      .foregroundStyle(.secondary)
      .frame(minWidth: 36, minHeight: 36)
      .contentShape(.rect)
      .opacity(!enabled ? 0.35 : configuration.isPressed ? 0.5 : 1)
      #if os(iOS)
        .hoverEffect(.highlight)
      #endif
  }
}

enum Clipboard {
  static func copy(_ text: String) {
    #if os(iOS)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
  }
}

/// Lays views out in lines, each as wide as it asks to be.
struct FlowLayout: Layout {
  var spacing = 6.0
  var trailing = false

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let lines = lines(subviews, width: proposal.width ?? .infinity)
    return CGSize(
      width: lines.map(\.width).max() ?? 0, height: lines.reduce(0) { $0 + $1.height } + spacing * Double(max(lines.count - 1, 0)))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var y = bounds.minY
    for line in lines(subviews, width: bounds.width) {
      var x = trailing ? bounds.maxX - line.width : bounds.minX
      for (index, size) in line.items {
        subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
        x += size.width + spacing
      }
      y += line.height + spacing
    }
  }

  private func lines(_ subviews: Subviews, width: Double) -> [(items: [(Int, CGSize)], width: Double, height: Double)] {
    var lines: [(items: [(Int, CGSize)], width: Double, height: Double)] = []
    for index in subviews.indices {
      var size = subviews[index].sizeThatFits(.unspecified)
      if size.width > width { size = subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil)) }
      if let last = lines.last, last.width + spacing + size.width <= width + 0.5 {
        lines[lines.count - 1].items.append((index, size))
        lines[lines.count - 1].width += spacing + size.width
        lines[lines.count - 1].height = max(last.height, size.height)
      } else {
        lines.append(([(index, size)], size.width, size.height))
      }
    }
    return lines
  }
}
